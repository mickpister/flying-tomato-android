import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base58 } from "@scure/base";
import { verifyEdStrict } from "./nodeid.mjs";
import { publishForum, pullForum, type ForumPost, type ForumWire } from "./directory";
import { TOMATO_FEE_RECIPIENT, TOMATO_SOL_FEE } from "./uniswap";
import { chainById } from "./chains";
import { broadcastCall, spendKey, transferSolana, type WalletRecord } from "./wallets";

export const THREAD_LAMPORTS = 50_000_000n;

export type ThreadQuote = { solUsd: number; ethUsd: number; ethWei: bigint; text: string };

const SEEN_TX_KEY = "tomato.forum.seenTx.v1";

export type ProveOpts = {
  attempts?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  checkReplay?: boolean;
};

function loadSeenTx(): Set<string> {
  const out = new Set<string>();
  try {
    if (typeof localStorage !== "undefined") {
      const raw = JSON.parse(localStorage.getItem(SEEN_TX_KEY) || "[]") as unknown;
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (typeof item === "string" && item) out.add(item);
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return out;
}

const seenTx = loadSeenTx();

function persistSeenTx(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SEEN_TX_KEY, JSON.stringify([...seenTx].slice(-500)));
    }
  } catch {
    // ignore storage errors
  }
}

export function hasSeenTx(tx: string): boolean {
  const key = tx.trim();
  if (!key) return false;
  if (seenTx.has(key)) return true;
  const fromDisk = loadSeenTx();
  if (fromDisk.has(key)) {
    seenTx.add(key);
    return true;
  }
  return false;
}

export function markSeenTx(tx: string): void {
  const key = tx.trim();
  if (!key) return;
  seenTx.add(key);
  persistSeenTx();
}

export function clearSeenTx(): void {
  seenTx.clear();
  try {
    if (typeof localStorage !== "undefined") localStorage.removeItem(SEEN_TX_KEY);
  } catch {
    // ignore
  }
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ethText(wei: bigint): string {
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n).toString().padStart(18, "0").slice(0, 6).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

export async function threadQuote(): Promise<ThreadQuote> {
  const response = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=solana,ethereum&vs_currencies=usd");
  if (!response.ok) throw new Error("The price feed did not answer.");
  const json = (await response.json()) as { solana?: { usd?: number }; ethereum?: { usd?: number } };
  const solUsd = Number(json.solana?.usd);
  const ethUsd = Number(json.ethereum?.usd);
  if (!Number.isFinite(solUsd) || !Number.isFinite(ethUsd) || solUsd <= 0 || ethUsd <= 0) {
    throw new Error("The price feed did not answer.");
  }
  const eth = (0.05 * solUsd) / ethUsd;
  const ethWei = BigInt(Math.round(eth * 1e18));
  try {
    localStorage.setItem("tomato.thread.quote", JSON.stringify({ solUsd, ethUsd, ethWei: ethWei.toString(), at: Date.now() }));
  } catch {
    // The quote is still shown.
  }
  return {
    solUsd,
    ethUsd,
    ethWei,
    text: `0.05 SOL, or ${ethText(ethWei)} ETH at the live rate ($${solUsd.toFixed(2)} SOL, $${ethUsd.toFixed(2)} ETH).`,
  };
}

async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!response.ok) throw new Error(`${url} returned ${response.status}.`);
  const json = (await response.json()) as { result?: unknown; error?: { message?: string } };
  if (json.error) throw new Error(json.error.message ?? `${url} refused ${method}.`);
  return json.result;
}

type ParsedIx = { program?: string; parsed?: { type?: string; info?: { source?: string; destination?: string; lamports?: number | string } } };

type SolAccountKey = string | { pubkey?: string; signer?: boolean; writable?: boolean };

type SolTxResult = {
  meta?: {
    err?: unknown;
    preBalances?: number[];
    postBalances?: number[];
    loadedAddresses?: { writable?: string[]; readonly?: string[] };
    innerInstructions?: { instructions?: ParsedIx[] }[];
  };
  transaction?: {
    message?: {
      accountKeys?: SolAccountKey[];
      instructions?: ParsedIx[];
    };
  };
};

function verifySolTxPayload(tx: SolTxResult, payer: string, min: bigint): boolean {
  const rawKeys = tx.transaction?.message?.accountKeys ?? [];
  const keys: string[] = [
    ...rawKeys.map((item) => (typeof item === "string" ? item : item?.pubkey ?? "")),
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ];
  const pre = tx.meta?.preBalances;
  const post = tx.meta?.postBalances;
  const hasBalances = Array.isArray(pre) && Array.isArray(post) && keys.length > 0 && pre.length === post.length;

  let balanceDeltaOk = false;
  if (hasBalances) {
    const destIdx = keys.indexOf(TOMATO_SOL_FEE);
    if (destIdx < 0 || destIdx >= pre.length) return false;
    const delta = BigInt(post[destIdx] ?? 0) - BigInt(pre[destIdx] ?? 0);
    if (delta < min) return false;
    balanceDeltaOk = true;
  }

  const lists = [
    tx.transaction?.message?.instructions ?? [],
    ...(tx.meta?.innerInstructions ?? []).flatMap((item) => item.instructions ?? []),
  ];
  let matchedTransfer = false;
  for (const list of lists) {
    for (const ix of Array.isArray(list) ? list : [list]) {
      const info = ix.parsed?.info;
      if (
        ix.program === "system" &&
        ix.parsed?.type === "transfer" &&
        info?.destination === TOMATO_SOL_FEE &&
        (!payer || info.source === payer) &&
        BigInt(info.lamports ?? 0) >= min
      ) {
        matchedTransfer = true;
        break;
      }
    }
    if (matchedTransfer) break;
  }

  if (hasBalances) {
    if (matchedTransfer) return true;
    if (!balanceDeltaOk) return false;
    if (!payer) return true;
    // Also accept if payer is a transaction signer/account whose balance decreased by at least min.
    const payerIdx = keys.indexOf(payer);
    if (payerIdx >= 0 && payerIdx < pre.length) {
      const paid = BigInt(pre[payerIdx] ?? 0) - BigInt(post[payerIdx] ?? 0);
      if (paid >= min) return true;
    }
    return false;
  }

  return matchedTransfer;
}

export async function proveSol(signature: string, payer: string, min = THREAD_LAMPORTS, opts?: ProveOpts): Promise<void> {
  const sig = signature.trim();
  if (!sig) throw new Error("Enter a Solana transaction signature.");
  const checkReplay = opts?.checkReplay !== false;
  if (checkReplay && hasSeenTx(sig)) {
    throw new Error("That Solana transaction has already been used.");
  }
  const info = chainById("sol");
  const attempts = Math.max(1, opts?.attempts ?? 12);
  const initialDelayMs = Math.max(0, opts?.initialDelayMs ?? 1000);
  const maxDelayMs = Math.max(initialDelayMs, opts?.maxDelayMs ?? 3000);
  let saw = false;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    for (const url of info.endpoints) {
      try {
        const tx = (await rpc(url, "getTransaction", [
          sig,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
        ])) as SolTxResult | null;
        if (!tx) continue;
        saw = true;
        if (tx.meta?.err) throw new Error("The Solana payment failed on chain.");
        if (verifySolTxPayload(tx, payer, min)) {
          if (checkReplay) markSeenTx(sig);
          return;
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("The Solana payment")) throw err;
      }
    }
    if (saw) break;
    if (attempt + 1 < attempts) {
      const delay = Math.min(maxDelayMs, Math.round(initialDelayMs * Math.pow(1.25, attempt)));
      await sleep(delay);
    }
  }
  if (!saw) throw new Error("The Solana payment is not on chain yet.");
  throw new Error(
    min > THREAD_LAMPORTS
      ? "That signature does not pay 0.1 SOL to the network address."
      : "That signature does not pay 0.05 SOL to the network address.",
  );
}

export async function proveEth(hash: string, payer: string, wei: bigint, opts?: ProveOpts): Promise<void> {
  const cleanHash = hash.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(cleanHash)) throw new Error("Enter a valid Ethereum transaction hash.");
  const replayKey = cleanHash.toLowerCase();
  const checkReplay = opts?.checkReplay !== false;
  if (checkReplay && hasSeenTx(replayKey)) {
    throw new Error("That Ethereum transaction has already been used.");
  }
  const info = chainById("eth");
  const attempts = Math.max(1, opts?.attempts ?? 12);
  const initialDelayMs = Math.max(0, opts?.initialDelayMs ?? 1500);
  const maxDelayMs = Math.max(initialDelayMs, opts?.maxDelayMs ?? 4000);
  let sawConfirmed = false;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    for (const url of info.endpoints) {
      try {
        const receipt = (await rpc(url, "eth_getTransactionReceipt", [cleanHash])) as { status?: string } | null;
        // Never accept unconfirmed mempool transactions; require a confirmed receipt.
        if (!receipt) continue;
        if (receipt.status !== "0x1") throw new Error("The Ethereum payment failed on chain.");
        const tx = (await rpc(url, "eth_getTransactionByHash", [cleanHash])) as {
          from?: string;
          to?: string;
          value?: string;
        } | null;
        if (!tx) continue;
        sawConfirmed = true;
        const value = BigInt(tx.value ?? "0x0");
        if (
          tx.to?.toLowerCase() === TOMATO_FEE_RECIPIENT.toLowerCase() &&
          (!payer || tx.from?.toLowerCase() === payer.toLowerCase()) &&
          value >= wei
        ) {
          if (checkReplay) markSeenTx(replayKey);
          return;
        }
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("The Ethereum payment")) throw err;
      }
    }
    if (sawConfirmed) break;
    if (attempt + 1 < attempts) {
      const delay = Math.min(maxDelayMs, Math.round(initialDelayMs * Math.pow(1.25, attempt)));
      await sleep(delay);
    }
  }
  if (!sawConfirmed) throw new Error("The Ethereum payment is not confirmed on chain yet.");
  throw new Error("That transaction does not pay the live Ethereum equivalent to the network address.");
}

export function adminMessage(handle: string, title: string, body: string): Uint8Array {
  return utf8ToBytes(`flying-tomato-admin-v1\n${handle}\n${title}\n${body}`);
}

export function proveAdmin(handle: string, title: string, body: string, sigHex: string): void {
  const ok = verifyEdStrict(hexToBytes(sigHex), adminMessage(handle, title, body), base58.decode(TOMATO_SOL_FEE));
  if (!ok) throw new Error("The admin signature does not match the network Solana address.");
}

function rememberedWei(): bigint {
  try {
    const saved = JSON.parse(localStorage.getItem("tomato.thread.quote") || "null") as { ethWei?: string } | null;
    if (saved?.ethWei) return BigInt(saved.ethWei);
  } catch {
    // no saved quote
  }
  return 0n;
}

export async function acceptPost(post: ForumPost, used: Set<string>, floor = 0n): Promise<boolean> {
  if (used.has(post.chain === "admin" ? post.id : post.tx)) return false;
  try {
    if (post.chain === "admin") proveAdmin(post.handle, post.title, post.body, post.adminSig ?? "");
    else if (post.chain === "sol") await proveSol(post.tx, post.payer, THREAD_LAMPORTS, { attempts: 1, checkReplay: false });
    else if (post.chain === "eth") {
      const wei = BigInt(post.wei ?? "0");
      if (floor > 0n && wei * 100n < floor * 90n) return false;
      await proveEth(post.tx, post.payer, wei, { attempts: 1, checkReplay: false });
    } else return false;
    used.add(post.chain === "admin" ? post.id : post.tx);
    return true;
  } catch {
    return false;
  }
}

export async function loadThreads(): Promise<ForumPost[]> {
  const rows = await pullForum();
  let floor = rememberedWei();
  try {
    floor = (await threadQuote()).ethWei;
  } catch {
    // A saved quote still rejects a payment that is far under the last rate.
  }
  const used = new Set<string>();
  const kept: ForumPost[] = [];
  for (const row of rows) {
    if (seenTx.has(row.tx) && row.chain !== "admin") continue;
    if (await acceptPost(row, used, floor)) kept.push(row);
  }
  return kept;
}

export async function publishChecked(edSecretHex: string, card: ForumWire): Promise<void> {
  if (card.chain === "admin") proveAdmin(card.handle, card.title, card.body, card.adminSig ?? "");
  if (card.chain === "sol") await proveSol(card.tx, card.payer);
  if (card.chain === "eth") {
    const quote = await threadQuote();
    const wei = BigInt(card.wei ?? "0");
    if (wei * 100n < quote.ethWei * 90n) throw new Error("That Ethereum payment is under the live 0.05 SOL equivalent.");
    await proveEth(card.tx, card.payer, wei);
  }
  await publishForum(edSecretHex, card);
}

export function adminSign(mnemonic: string, keyring: string, record: WalletRecord, handle: string, title: string, body: string): string {
  if (record.address !== TOMATO_SOL_FEE) throw new Error("Only the network Solana address posts without paying.");
  const secret = spendKey(mnemonic, keyring, record);
  try {
    return bytesToHex(ed25519.sign(adminMessage(handle, title, body), secret));
  } finally {
    secret.fill(0);
  }
}
export async function payInternalSol(mnemonic: string, keyring: string, record: WalletRecord): Promise<string> {
  const sig = await transferSolana(mnemonic, keyring, record, TOMATO_SOL_FEE, THREAD_LAMPORTS);
  await proveSol(sig, record.address);
  return sig;
}

export async function payInternalEth(mnemonic: string, keyring: string, record: WalletRecord, wei: bigint): Promise<string> {
  const note = await broadcastCall(mnemonic, keyring, record, TOMATO_FEE_RECIPIENT, new Uint8Array(), wei, 21_000n);
  const hash = note.match(/Hash (0x[0-9a-fA-F]+)/)?.[1];
  if (!hash) throw new Error("The Ethereum payment did not return a hash.");
  await proveEth(hash, record.address, wei);
  return hash;
}

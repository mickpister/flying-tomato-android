import { x25519 } from "@noble/curves/ed25519.js";
import { hsalsa, xsalsa20poly1305 } from "@noble/ciphers/salsa.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base58 } from "@scure/base";
import { TOMATO_FEE_RECIPIENT, TOMATO_SOL_FEE } from "./uniswap";
import { unsignedSolTransfer } from "./wallets";
import { THREAD_LAMPORTS } from "./forum";
import { noteParty } from "./alerts";

const KEY = "tomato.linked.wallets.v1";
const SESSION = "tomato.phantom.session.v1";

export type Linked = { phantom?: string; metamask?: string };

type PhantomProvider = {
  isPhantom?: boolean;
  publicKey?: { toString(): string };
  connect: () => Promise<{ publicKey: { toString(): string } }>;
  signMessage: (message: Uint8Array, display?: string) => Promise<{ signature: Uint8Array }>;
  signAndSendTransaction: (tx: { serialize: () => Uint8Array }) => Promise<{ signature: { toString?: () => string } | string }>;
};

type EthereumProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

type Pending = {
  secret: string;
  public: string;
  kind: "connect" | "pay" | "send";
  theirPublic?: string;
  session?: string;
  lamports?: string;
  to?: string;
};

function ours(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { isFlyingTomato?: boolean }).isFlyingTomato);
}

function providerPhantom(): PhantomProvider | null {
  const win = window as unknown as { solana?: PhantomProvider; phantom?: { solana?: PhantomProvider } };
  const found = [win.phantom?.solana, win.solana];
  for (const item of found) {
    if (item?.connect && item.isPhantom && !ours(item)) return item;
  }
  return null;
}

function providerEth(): EthereumProvider | null {
  const eth = (window as unknown as { ethereum?: EthereumProvider & { isFlyingTomato?: boolean } }).ethereum;
  if (!eth?.request || ours(eth)) return null;
  return eth;
}

export function readLinked(): Linked {
  try {
    return (JSON.parse(localStorage.getItem(KEY) || "{}") as Linked) ?? {};
  } catch {
    return {};
  }
}

function writeLinked(next: Linked) {
  const prev = readLinked();
  localStorage.setItem(KEY, JSON.stringify(next));
  if (next.phantom && next.phantom !== prev.phantom) noteParty({ kind: "phantom", name: "Phantom", address: next.phantom });
  if (next.metamask && next.metamask !== prev.metamask) noteParty({ kind: "metamask", name: "MetaMask", address: next.metamask });
}

export function unlink(kind: "phantom" | "metamask") {
  const next = { ...readLinked() };
  delete next[kind];
  localStorage.setItem(KEY, JSON.stringify(next));
}

function boxKey(theirPublic: Uint8Array, mySecret: Uint8Array): Uint8Array {
  const shared = x25519.getSharedSecret(mySecret, theirPublic);
  const copy = new Uint8Array(32);
  const key = new Uint32Array(8);
  try {
    if (shared.every((b) => b === 0)) throw new Error("Refused small-order X25519 key in external wallet bridge.");
    const sigma = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
    copy.set(shared.subarray(0, 32));
    new Uint8Array(key.buffer).set(copy);
    const nonce = new Uint32Array(4);
    const out = new Uint32Array(8);
    hsalsa(sigma, key, nonce, out);
    return new Uint8Array(out.buffer).slice(0, 32);
  } finally {
    shared.fill(0);
    copy.fill(0);
    key.fill(0);
  }
}

function openBox(data: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array {
  const opened = xsalsa20poly1305(key, nonce).decrypt(data);
  if (!opened) throw new Error("Phantom did not open.");
  return opened;
}

function sealBox(plain: Uint8Array, nonce: Uint8Array, key: Uint8Array): Uint8Array {
  return xsalsa20poly1305(key, nonce).encrypt(plain);
}

function savePending(pending: Pending) {
  sessionStorage.setItem(SESSION, JSON.stringify(pending));
}

function readPending(): Pending | null {
  try {
    return JSON.parse(sessionStorage.getItem(SESSION) || "null") as Pending | null;
  } catch {
    return null;
  }
}

function freshKeys(): { secret: Uint8Array; pub: Uint8Array } {
  const secret = x25519.utils.randomSecretKey();
  return { secret, pub: x25519.getPublicKey(secret) };
}

export function isAdminAddress(address: string): boolean {
  return address === TOMATO_SOL_FEE;
}

function openOutside(url: string) {
  const bridge = (window as unknown as { Tomato?: { openExternal?: (next: string) => void } }).Tomato;
  if (bridge?.openExternal) {
    bridge.openExternal(url);
    return;
  }
  window.location.href = url;
}

export async function connectPhantom(): Promise<string> {
  const injected = providerPhantom();
  if (injected) {
    const got = await injected.connect();
    const address = got.publicKey.toString();
    writeLinked({ ...readLinked(), phantom: address });
    return address;
  }
  const keys = freshKeys();
  savePending({ secret: bytesToHex(keys.secret), public: bytesToHex(keys.pub), kind: "connect" });
  const params = new URLSearchParams({
    app_url: "https://flyingtomato.app",
    dapp_encryption_public_key: base58.encode(keys.pub),
    redirect_link: "flyingtomato://phantom",
    cluster: "mainnet-beta",
  });
  openOutside(`https://phantom.app/ul/v1/connect?${params.toString()}`);
  return "";
}

export async function connectMetaMask(): Promise<string> {
  const injected = providerEth();
  if (!injected) {
    openOutside("https://metamask.app.link/dapp/flyingtomato.app");
    throw new Error("MetaMask is not open inside this screen. Open Flying Tomato from the MetaMask browser, then connect again.");
  }
  const accounts = (await injected.request({ method: "eth_requestAccounts" })) as string[];
  const address = accounts[0];
  if (!address) throw new Error("MetaMask did not return an address.");
  const message = utf8ToBytes(`flying-tomato-link\n${address}`);
  await injected.request({ method: "personal_sign", params: [`0x${bytesToHex(message)}`, address] });
  writeLinked({ ...readLinked(), metamask: address });
  return address;
}

export async function signAdminPhantom(message: Uint8Array): Promise<string> {
  const injected = providerPhantom();
  if (!injected) throw new Error("Connect the network Phantom wallet in this screen first.");
  const signed = await injected.signMessage(message, "utf8");
  return bytesToHex(signed.signature);
}

async function sendPhantom(tx: Uint8Array): Promise<string> {
  const injected = providerPhantom();
  if (injected) {
    const result = await injected.signAndSendTransaction({ serialize: () => tx });
    const signature = typeof result.signature === "string" ? result.signature : result.signature.toString?.() ?? "";
    if (!signature) throw new Error("Phantom did not return a signature.");
    return signature;
  }
  const pending = readPending();
  if (!pending?.session || !pending.theirPublic) throw new Error("Connect Phantom first.");
  const secret = hexToBytes(pending.secret);
  const their = base58.decode(pending.theirPublic);
  const nonce = x25519.utils.randomSecretKey().subarray(0, 24);
  const payload = utf8ToBytes(JSON.stringify({ transaction: base58.encode(tx), session: pending.session }));
  const sealed = sealBox(payload, nonce, boxKey(their, secret));
  const params = new URLSearchParams({
    dapp_encryption_public_key: base58.encode(hexToBytes(pending.public)),
    nonce: base58.encode(nonce),
    redirect_link: "flyingtomato://phantom",
    payload: base58.encode(sealed),
  });
  savePending({ ...pending, kind: "pay" });
  openOutside(`https://phantom.app/ul/v1/signAndSendTransaction?${params.toString()}`);
  return "";
}

export function hasInjectedPhantom(): boolean {
  return typeof window !== "undefined" && providerPhantom() !== null;
}

export function hasInjectedMetaMask(): boolean {
  return typeof window !== "undefined" && providerEth() !== null;
}

/** The network address is a wallet. Phantom builds the transaction and gets the blockhash. This phone does not. */
export function openNetworkSolanaPay(lamports: bigint, message: string) {
  const whole = lamports / 1_000_000_000n;
  const frac = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  const amount = frac ? `${whole}.${frac}` : String(whole);
  const params = new URLSearchParams({ amount, label: "Flying Tomato", message });
  openOutside(`solana:${TOMATO_SOL_FEE}?${params.toString()}`);
}

export async function phantomPay(payer: string, lamports: bigint): Promise<{ signature: string; payer: string }> {
  let activePayer = payer.trim();
  const injected = providerPhantom();
  if (!activePayer && injected) {
    const got = await injected.connect();
    activePayer = got.publicKey.toString();
    writeLinked({ ...readLinked(), phantom: activePayer });
  }
  if (!activePayer) {
    throw new Error("Connect Phantom first, or paste your confirmed transaction signature below.");
  }
  const tx = await unsignedSolTransfer(base58.decode(activePayer), TOMATO_SOL_FEE, lamports);
  const signature = await sendPhantom(tx);
  return { signature, payer: activePayer };
}

export async function phantomPayThread(payer: string): Promise<string> {
  const { signature } = await phantomPay(payer, THREAD_LAMPORTS);
  return signature;
}

export async function phantomSend(payer: string, to: string, lamports: bigint): Promise<string> {
  let activePayer = payer.trim();
  const injected = providerPhantom();
  if (!activePayer && injected) {
    const got = await injected.connect();
    activePayer = got.publicKey.toString();
    writeLinked({ ...readLinked(), phantom: activePayer });
  }
  if (!activePayer) throw new Error("Connect Phantom first.");
  const tx = await unsignedSolTransfer(base58.decode(activePayer), to, lamports);
  return sendPhantom(tx);
}

export function openMetaMaskSend(wei: bigint) {
  openOutside(`https://metamask.app.link/send/${TOMATO_FEE_RECIPIENT}@1?value=${wei.toString()}`);
}

export async function metaMaskPayWithPayer(from: string, wei: bigint): Promise<{ hash: string; payer: string }> {
  const injected = providerEth();
  if (!injected) throw new Error("Connect MetaMask in this screen first.");
  let activeFrom = from.trim();
  if (!activeFrom) {
    const accounts = (await injected.request({ method: "eth_requestAccounts" })) as string[];
    activeFrom = accounts[0] ?? "";
    if (activeFrom) writeLinked({ ...readLinked(), metamask: activeFrom });
  }
  if (!activeFrom) throw new Error("MetaMask did not return an address.");
  const hash = (await injected.request({
    method: "eth_sendTransaction",
    params: [{ from: activeFrom, to: TOMATO_FEE_RECIPIENT, value: `0x${wei.toString(16)}`, data: "0x" }],
  })) as string;
  if (!hash?.startsWith("0x")) throw new Error("MetaMask did not return a transaction.");
  return { hash, payer: activeFrom };
}

export async function metaMaskPay(from: string, wei: bigint): Promise<string> {
  const { hash } = await metaMaskPayWithPayer(from, wei);
  return hash;
}

export async function metaMaskSend(from: string, to: string, wei: bigint): Promise<string> {
  const injected = providerEth();
  if (!injected) throw new Error("Connect MetaMask in this screen first.");
  let activeFrom = from.trim();
  if (!activeFrom) {
    const accounts = (await injected.request({ method: "eth_requestAccounts" })) as string[];
    activeFrom = accounts[0] ?? "";
  }
  if (!activeFrom) throw new Error("MetaMask did not return an address.");
  const hash = (await injected.request({
    method: "eth_sendTransaction",
    params: [{ from: activeFrom, to, value: `0x${wei.toString(16)}`, data: "0x" }],
  })) as string;
  if (!hash?.startsWith("0x")) throw new Error("MetaMask did not return a transaction.");
  return hash;
}

export async function finishPhantomRedirect(raw: string): Promise<string> {
  const url = new URL(raw);
  const pending = readPending();
  if (!pending) throw new Error("Phantom returned, but this phone was not waiting.");
  const error = url.searchParams.get("errorMessage") || url.searchParams.get("errorCode");
  if (error) throw new Error(error);
  const data = base58.decode(url.searchParams.get("data") || "");
  const nonce = base58.decode(url.searchParams.get("nonce") || "");
  const their = base58.decode(url.searchParams.get("phantom_encryption_public_key") || pending.theirPublic || "");
  const opened = JSON.parse(new TextDecoder().decode(openBox(data, nonce, boxKey(their, hexToBytes(pending.secret))))) as {
    public_key?: string;
    session?: string;
    signature?: string;
  };
  if (opened.public_key) {
    writeLinked({ ...readLinked(), phantom: opened.public_key });
    savePending({ ...pending, theirPublic: base58.encode(their), session: opened.session, kind: "connect" });
    return opened.public_key;
  }
  if (opened.signature) return opened.signature;
  throw new Error("Phantom did not return an address.");
}

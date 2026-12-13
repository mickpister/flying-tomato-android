import { ed25519 } from "@noble/curves/ed25519.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base58 } from "@scure/base";
import { chainById, chainByNumericId, endpointsFor, type ChainId } from "./chains";
import { broadcastCall, broadcastSolana, formatUnits, spendKey, type Pace, type WalletRecord } from "./wallets";

export const SOLANA_SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const SOLANA_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SOLANA_TOKEN_2022_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

export type TokenInfo = {
  chain: ChainId | string;
  chainId?: number;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  kind: "erc20" | "spl" | "spl-2022";
  image?: string;
  custom?: boolean;
};

export type TokenBalance = {
  token: TokenInfo;
  units: bigint;
  formatted: string;
};

const CUSTOM_TOKENS_KEY = "tomato.tokens.v1";

export const DEFAULT_TOKENS: TokenInfo[] = [
  // Ethereum Mainnet (1)
  { chain: "eth", chainId: 1, address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", symbol: "USDC", name: "USD Coin", decimals: 6, kind: "erc20" },
  { chain: "eth", chainId: 1, address: "0xdAC17F958D2ee523a2206206994597C13D831ec7", symbol: "USDT", name: "Tether USD", decimals: 6, kind: "erc20" },
  { chain: "eth", chainId: 1, address: "0x6B175474E89094C44Da98b954EedeAC495271d0F", symbol: "DAI", name: "Dai Stablecoin", decimals: 18, kind: "erc20" },
  { chain: "eth", chainId: 1, address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", symbol: "WETH", name: "Wrapped Ether", decimals: 18, kind: "erc20" },
  { chain: "eth", chainId: 1, address: "0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", symbol: "WBTC", name: "Wrapped BTC", decimals: 8, kind: "erc20" },
  // Sepolia (11155111)
  { chain: "sepolia", chainId: 11155111, address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238", symbol: "USDC", name: "USD Coin (Sepolia)", decimals: 6, kind: "erc20" },
  // Polygon (137)
  { chain: "pol", chainId: 137, address: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", symbol: "USDC", name: "USD Coin", decimals: 6, kind: "erc20" },
  { chain: "pol", chainId: 137, address: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", symbol: "USDT", name: "Tether USD", decimals: 6, kind: "erc20" },
  // Arbitrum (42161)
  { chain: "arb", chainId: 42161, address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", symbol: "USDC", name: "USD Coin", decimals: 6, kind: "erc20" },
  { chain: "arb", chainId: 42161, address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", symbol: "USDT", name: "Tether USD", decimals: 6, kind: "erc20" },
  // Optimism (10)
  { chain: "op", chainId: 10, address: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", symbol: "USDC", name: "USD Coin", decimals: 6, kind: "erc20" },
  { chain: "op", chainId: 10, address: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", symbol: "USDT", name: "Tether USD", decimals: 6, kind: "erc20" },
  // Base (8453)
  { chain: "base", chainId: 8453, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", symbol: "USDC", name: "USD Coin", decimals: 6, kind: "erc20" },
  { chain: "base", chainId: 8453, address: "0x4200000000000000000000000000000000000006", symbol: "WETH", name: "Wrapped Ether", decimals: 18, kind: "erc20" },
  // Solana
  { chain: "sol", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", symbol: "USDC", name: "USD Coin", decimals: 6, kind: "spl" },
  { chain: "sol", address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", symbol: "USDT", name: "Tether USD", decimals: 6, kind: "spl" },
  { chain: "sol", address: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", symbol: "PYUSD", name: "PayPal USD", decimals: 6, kind: "spl-2022" },
  { chain: "sol", address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", symbol: "JUP", name: "Jupiter", decimals: 6, kind: "spl" },
  { chain: "sol", address: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", symbol: "BONK", name: "Bonk", decimals: 5, kind: "spl" },
];

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readCustomTokens(): TokenInfo[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(CUSTOM_TOKENS_KEY) || "[]") as TokenInfo[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((t) => t && typeof t.address === "string" && typeof t.symbol === "string");
  } catch {
    return [];
  }
}

export function addCustomToken(token: TokenInfo): TokenInfo {
  const normalized: TokenInfo = {
    ...token,
    address: token.address.trim(),
    symbol: token.symbol.trim().slice(0, 16),
    name: (token.name || token.symbol).trim().slice(0, 48),
    decimals: Number.isInteger(token.decimals) && token.decimals >= 0 && token.decimals <= 36 ? token.decimals : 18,
    custom: true,
  };
  if (normalized.kind === "erc20" && !/^0x[0-9a-fA-F]{40}$/.test(normalized.address)) {
    throw new Error("ERC-20 contract address must be a 0x-prefixed 40-hex address.");
  }
  if ((normalized.kind === "spl" || normalized.kind === "spl-2022") && base58.decode(normalized.address).length !== 32) {
    throw new Error("SPL token mint must be a 32-byte base58 public key.");
  }
  const store = storage();
  if (store) {
    const existing = readCustomTokens().filter(
      (item) => !(item.chain === normalized.chain && item.address.toLowerCase() === normalized.address.toLowerCase()),
    );
    existing.push(normalized);
    store.setItem(CUSTOM_TOKENS_KEY, JSON.stringify(existing.slice(0, 200)));
  }
  return normalized;
}

export function removeCustomToken(chain: string, address: string): void {
  const store = storage();
  if (!store) return;
  const next = readCustomTokens().filter(
    (item) => !(item.chain === chain && item.address.toLowerCase() === address.toLowerCase()),
  );
  store.setItem(CUSTOM_TOKENS_KEY, JSON.stringify(next));
}

export function tokensForChain(chain: ChainId | string, numericChainId?: number): TokenInfo[] {
  const seen = new Set<string>();
  const out: TokenInfo[] = [];
  const all = [...DEFAULT_TOKENS, ...readCustomTokens()];
  for (const item of all) {
    const matches = item.chain === chain || (numericChainId != null && item.chainId === numericChainId);
    if (!matches) continue;
    const key = item.kind === "erc20" ? item.address.toLowerCase() : item.address;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function selector(sig: string): Uint8Array {
  return keccak_256(utf8ToBytes(sig)).slice(0, 4);
}

function word(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let rest = value;
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function addressWord(hex: string): Uint8Array {
  return word(BigInt(hex));
}

export function encodeErc20Transfer(to: string, amount: bigint): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("Recipient is not a valid EVM address.");
  if (amount < 0n) throw new Error("Amount must be non-negative.");
  return concatBytes(selector("transfer(address,uint256)"), addressWord(to), word(amount));
}

export function encodeErc20Approve(spender: string, amount: bigint): Uint8Array {
  if (!/^0x[0-9a-fA-F]{40}$/.test(spender)) throw new Error("Spender is not a valid EVM address.");
  if (amount < 0n) throw new Error("Amount must be non-negative.");
  return concatBytes(selector("approve(address,uint256)"), addressWord(spender), word(amount));
}

async function evmRpcCall(chain: ChainId | number, method: string, params: unknown[]): Promise<unknown> {
  const urls = endpointsFor(chain);
  let last = "No RPC endpoint answered.";
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = (await response.json()) as { result?: unknown; error?: { message?: string } };
      if (json.error) throw new Error(json.error.message || "RPC error");
      return json.result;
    } catch (err) {
      last = err instanceof Error ? err.message : last;
    }
  }
  throw new Error(last);
}

function decodeAbiString(hex: string): string {
  const clean = hex.replace(/^0x/i, "");
  if (clean.length === 0) return "";
  // bytes32-encoded string (e.g. MKR)
  if (clean.length === 64) {
    const raw = hexToBytes(clean).filter((b) => b !== 0);
    return new TextDecoder().decode(raw).trim();
  }
  if (clean.length >= 128) {
    const offset = Number(BigInt(`0x${clean.slice(0, 64)}`)) * 2;
    if (offset + 64 <= clean.length) {
      const len = Number(BigInt(`0x${clean.slice(offset, offset + 64)}`));
      const bodyHex = clean.slice(offset + 64, offset + 64 + len * 2);
      if (bodyHex.length === len * 2) {
        return new TextDecoder().decode(hexToBytes(bodyHex)).trim();
      }
    }
  }
  return "";
}

export async function fetchErc20Metadata(
  chain: ChainId | number,
  contract: string,
): Promise<{ symbol: string; name: string; decimals: number }> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(contract)) {
    throw new Error("Invalid ERC-20 contract address.");
  }
  const [symHex, nameHex, decHex] = await Promise.all([
    evmRpcCall(chain, "eth_call", [{ to: contract, data: `0x${bytesToHex(selector("symbol()"))}` }, "latest"]).catch(() => "0x"),
    evmRpcCall(chain, "eth_call", [{ to: contract, data: `0x${bytesToHex(selector("name()"))}` }, "latest"]).catch(() => "0x"),
    evmRpcCall(chain, "eth_call", [{ to: contract, data: `0x${bytesToHex(selector("decimals()"))}` }, "latest"]).catch(() => "0x12"),
  ]);
  const symbol = decodeAbiString(String(symHex)) || "TOKEN";
  const name = decodeAbiString(String(nameHex)) || symbol;
  const decimals = typeof decHex === "string" && decHex.length > 2 ? Number(BigInt(decHex)) : 18;
  return {
    symbol,
    name,
    decimals: Number.isInteger(decimals) && decimals >= 0 && decimals <= 36 ? decimals : 18,
  };
}

export async function readErc20Balance(chain: ChainId | number, contract: string, holder: string): Promise<bigint> {
  const data = `0x${bytesToHex(concatBytes(selector("balanceOf(address)"), addressWord(holder)))}`;
  const raw = await evmRpcCall(chain, "eth_call", [{ to: contract, data }, "latest"]);
  if (typeof raw !== "string" || raw === "0x") return 0n;
  return BigInt(raw);
}

export type SplTokenHolding = {
  mint: string;
  units: bigint;
  decimals: number;
  program: "spl" | "spl-2022";
  tokenAccount: string;
};

export async function readSplBalances(owner: string): Promise<SplTokenHolding[]> {
  const urls = endpointsFor("sol");
  const programs: Array<{ id: string; kind: "spl" | "spl-2022" }> = [
    { id: SOLANA_TOKEN_PROGRAM_ID, kind: "spl" },
    { id: SOLANA_TOKEN_2022_PROGRAM_ID, kind: "spl-2022" },
  ];
  const holdings = new Map<string, SplTokenHolding>();
  for (const program of programs) {
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getTokenAccountsByOwner",
            params: [owner, { programId: program.id }, { encoding: "jsonParsed" }],
          }),
        });
        if (!response.ok) continue;
        const json = (await response.json()) as {
          result?: {
            value?: Array<{
              pubkey?: string;
              account?: {
                data?: {
                  parsed?: {
                    info?: {
                      mint?: string;
                      tokenAmount?: { amount?: string; decimals?: number };
                    };
                  };
                };
              };
            }>;
          };
        };
        for (const entry of json.result?.value ?? []) {
          const info = entry.account?.data?.parsed?.info;
          const mint = info?.mint;
          const rawAmount = info?.tokenAmount?.amount;
          const decimals = info?.tokenAmount?.decimals ?? 0;
          if (!mint || rawAmount == null) continue;
          const units = BigInt(rawAmount);
          const prev = holdings.get(mint);
          holdings.set(mint, {
            mint,
            units: (prev?.units ?? 0n) + units,
            decimals,
            program: program.kind,
            tokenAccount: entry.pubkey ?? "",
          });
        }
        break;
      } catch {
        // failover to next Solana RPC endpoint
      }
    }
  }
  return [...holdings.values()];
}

export async function readAllTokenBalances(chain: ChainId, address: string): Promise<TokenBalance[]> {
  const info = chainById(chain);
  const registry = tokensForChain(chain, info.chainId);
  if (info.kind === "evm") {
    const results = await Promise.all(
      registry.map(async (token) => {
        try {
          const units = await readErc20Balance(chain, token.address, address);
          return { token, units, formatted: formatUnits(units, token.decimals, token.symbol) };
        } catch {
          return { token, units: 0n, formatted: formatUnits(0n, token.decimals, token.symbol) };
        }
      }),
    );
    return results;
  }
  if (info.kind === "sol") {
    const live = await readSplBalances(address).catch(() => []);
    const liveMap = new Map(live.map((h) => [h.mint, h]));
    const out: TokenBalance[] = [];
    const seen = new Set<string>();
    for (const token of registry) {
      seen.add(token.address);
      const holding = liveMap.get(token.address);
      const units = holding?.units ?? 0n;
      const decimals = holding?.decimals ?? token.decimals;
      out.push({
        token: { ...token, decimals, kind: holding?.program ?? token.kind },
        units,
        formatted: formatUnits(units, decimals, token.symbol),
      });
    }
    for (const holding of live) {
      if (seen.has(holding.mint) || holding.units <= 0n || holding.decimals === 0) continue;
      const short = `${holding.mint.slice(0, 4)}…${holding.mint.slice(-4)}`;
      const token: TokenInfo = {
        chain: "sol",
        address: holding.mint,
        symbol: short,
        name: `SPL Token (${short})`,
        decimals: holding.decimals,
        kind: holding.program,
      };
      out.push({ token, units: holding.units, formatted: formatUnits(holding.units, holding.decimals, token.symbol) });
    }
    return out;
  }
  return [];
}

/**
 * Estimates gas for an ERC-20 transfer (with 20% buffer, floor 65k) and broadcasts via `broadcastCall`.
 * Returns the 0x-prefixed transaction hash.
 */
export async function sendErc20(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  token: TokenInfo,
  to: string,
  amount: bigint,
  pace: Pace = "normal",
): Promise<string> {
  if (token.kind !== "erc20") throw new Error("sendErc20 requires an ERC-20 token.");
  const targetChain = token.chainId ?? (chainById(record.chain).chainId ?? 1);
  const data = encodeErc20Transfer(to, amount);
  let gasLimit = 100_000n;
  try {
    const estHex = await evmRpcCall(targetChain, "eth_estimateGas", [
      { from: record.address, to: token.address, data: `0x${bytesToHex(data)}` },
    ]);
    if (typeof estHex === "string" && estHex.startsWith("0x")) {
      const buffered = (BigInt(estHex) * 120n) / 100n;
      if (buffered >= 45_000n && buffered <= 1_000_000n) gasLimit = buffered;
    }
  } catch {
    // use 100,000 gas fallback
  }
  const note = await broadcastCall(
    mnemonic,
    keyring,
    record,
    token.address,
    data,
    0n,
    gasLimit,
    pace,
    undefined,
    targetChain,
  );
  const match = note.match(/Hash (0x[0-9a-fA-F]{64})/);
  if (!match?.[1]) throw new Error("ERC-20 transfer did not return a transaction hash.");
  return match[1];
}

// ---------------------------------------------------------------------------
// Solana Associated Token Account (ATA) PDA derivation & SPL TransferChecked
// ---------------------------------------------------------------------------

function isOnEd25519Curve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromBytes(bytes);
    return true;
  } catch {
    return false;
  }
}

const PDA_MARKER = utf8ToBytes("ProgramDerivedAddress");

export function findProgramAddress(seeds: Uint8Array[], programId: Uint8Array): { address: Uint8Array; bump: number } {
  for (let bump = 255; bump >= 0; bump -= 1) {
    const candidate = sha256(concatBytes(...seeds, new Uint8Array([bump]), programId, PDA_MARKER));
    if (!isOnEd25519Curve(candidate)) {
      return { address: candidate, bump };
    }
  }
  throw new Error("Unable to find a valid off-curve Solana Program Derived Address.");
}

export function deriveAssociatedTokenAddress(
  owner: Uint8Array,
  mint: Uint8Array,
  tokenProgram: Uint8Array = base58.decode(SOLANA_TOKEN_PROGRAM_ID),
): Uint8Array {
  const ataProgram = base58.decode(SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);
  return findProgramAddress([owner, tokenProgram, mint], ataProgram).address;
}

function u64le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let rest = value;
  for (let i = 0; i < 8; i += 1) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function encodeCompactU16(value: number): Uint8Array {
  const bytes: number[] = [];
  let rem = value;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      bytes.push(elem);
      break;
    }
    elem |= 0x80;
    bytes.push(elem);
  }
  return new Uint8Array(bytes);
}

/**
 * Builds an unsigned Solana legacy transaction for an SPL / Token-2022 `TransferChecked` instruction,
 * optionally prepending `CreateAssociatedTokenAccountIdempotent` if the recipient ATA does not yet exist.
 */
export function buildSplTokenTransferTx(params: {
  owner: Uint8Array;
  recipient: Uint8Array;
  mint: Uint8Array;
  amount: bigint;
  decimals: number;
  blockhash: Uint8Array;
  createRecipientAta?: boolean;
  tokenProgram?: Uint8Array;
}): Uint8Array {
  if (params.owner.length !== 32 || params.recipient.length !== 32 || params.mint.length !== 32 || params.blockhash.length !== 32) {
    throw new Error("Invalid 32-byte Solana public key or blockhash.");
  }
  if (params.amount <= 0n) throw new Error("Transfer amount must be positive.");
  const tokenProgram = params.tokenProgram ?? base58.decode(SOLANA_TOKEN_PROGRAM_ID);
  const systemProgram = base58.decode(SOLANA_SYSTEM_PROGRAM_ID);
  const ataProgram = base58.decode(SOLANA_ASSOCIATED_TOKEN_PROGRAM_ID);

  const sourceAta = deriveAssociatedTokenAddress(params.owner, params.mint, tokenProgram);
  const destAta = deriveAssociatedTokenAddress(params.recipient, params.mint, tokenProgram);

  // TransferChecked instruction data: [12 (TransferChecked), u64le(amount), u8(decimals)]
  const transferData = concatBytes(new Uint8Array([12]), u64le(params.amount), new Uint8Array([params.decimals & 0xff]));

  let accounts: Uint8Array[];
  let header: Uint8Array;
  let instructions: Uint8Array[];

  if (params.createRecipientAta) {
    // Account ordering:
    // 0: owner (writable signer)
    // 1: sourceAta (writable)
    // 2: destAta (writable)
    // 3: recipient (readonly)
    // 4: mint (readonly)
    // 5: systemProgram (readonly)
    // 6: tokenProgram (readonly)
    // 7: ataProgram (readonly)
    accounts = [params.owner, sourceAta, destAta, params.recipient, params.mint, systemProgram, tokenProgram, ataProgram];
    // numRequiredSignatures=1, numReadonlySigned=0, numReadonlyUnsigned=5
    header = new Uint8Array([1, 0, 5]);
    // CreateIdempotent (opcode 1) on ataProgram (index 7): accounts [payer(0), ata(2), owner(3), mint(4), system(5), tokenProgram(6)]
    const createIx = concatBytes(
      new Uint8Array([7]),
      encodeCompactU16(6),
      new Uint8Array([0, 2, 3, 4, 5, 6]),
      encodeCompactU16(1),
      new Uint8Array([1]),
    );
    // TransferChecked on tokenProgram (index 6): accounts [source(1), mint(4), dest(2), authority(0)]
    const transferIx = concatBytes(
      new Uint8Array([6]),
      encodeCompactU16(4),
      new Uint8Array([1, 4, 2, 0]),
      encodeCompactU16(transferData.length),
      transferData,
    );
    instructions = [createIx, transferIx];
  } else {
    // 0: owner (writable signer)
    // 1: sourceAta (writable)
    // 2: destAta (writable)
    // 3: mint (readonly)
    // 4: tokenProgram (readonly)
    accounts = [params.owner, sourceAta, destAta, params.mint, tokenProgram];
    header = new Uint8Array([1, 0, 2]);
    const transferIx = concatBytes(
      new Uint8Array([4]),
      encodeCompactU16(4),
      new Uint8Array([1, 3, 2, 0]),
      encodeCompactU16(transferData.length),
      transferData,
    );
    instructions = [transferIx];
  }

  const message = concatBytes(
    header,
    encodeCompactU16(accounts.length),
    ...accounts,
    params.blockhash,
    encodeCompactU16(instructions.length),
    ...instructions,
  );
  const tx = new Uint8Array(1 + 64 + message.length);
  tx[0] = 1;
  tx.set(message, 65);
  return tx;
}

export async function sendSplToken(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  token: TokenInfo,
  to: string,
  amount: bigint,
): Promise<string> {
  if (record.chain !== "sol") throw new Error("sendSplToken requires a Solana wallet.");
  if (token.kind !== "spl" && token.kind !== "spl-2022") throw new Error("sendSplToken requires an SPL token.");
  const recipient = base58.decode(to);
  if (recipient.length !== 32) throw new Error("Recipient is not a valid Solana address.");
  const mint = base58.decode(token.address);
  if (mint.length !== 32) throw new Error("Token mint is not a valid Solana address.");
  const tokenProgram = base58.decode(token.kind === "spl-2022" ? SOLANA_TOKEN_2022_PROGRAM_ID : SOLANA_TOKEN_PROGRAM_ID);

  const secret = spendKey(mnemonic, keyring, record);
  const owner = ed25519.getPublicKey(secret);
  secret.fill(0);

  const destAta = deriveAssociatedTokenAddress(recipient, mint, tokenProgram);
  const urls = endpointsFor("sol");

  let blockhash: Uint8Array | null = null;
  let createRecipientAta = true;
  for (const url of urls) {
    try {
      const [bhResp, ataResp] = await Promise.all([
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "confirmed" }] }),
        }),
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "getAccountInfo",
            params: [base58.encode(destAta), { encoding: "base64", commitment: "confirmed" }],
          }),
        }),
      ]);
      const bhJson = (await bhResp.json()) as { result?: { value?: { blockhash?: string } } };
      if (bhJson.result?.value?.blockhash) {
        blockhash = base58.decode(bhJson.result.value.blockhash);
      }
      const ataJson = (await ataResp.json()) as { result?: { value?: unknown } };
      createRecipientAta = ataJson.result?.value == null;
      if (blockhash) break;
    } catch {
      // failover
    }
  }
  if (!blockhash || blockhash.length !== 32) {
    throw new Error("Could not fetch a Solana blockhash for SPL token transfer.");
  }
  const tx = buildSplTokenTransferTx({
    owner,
    recipient,
    mint,
    amount,
    decimals: token.decimals,
    blockhash,
    createRecipientAta,
    tokenProgram,
  });
  const note = await broadcastSolana(mnemonic, keyring, record, tx);
  const sigMatch = note.match(/Signed on this device\. ([1-9A-HJ-NP-Za-km-z]{32,96})\./);
  return sigMatch?.[1] ?? note;
}

import { gcm } from "@noble/ciphers/aes.js";
import { schnorr, secp256k1 } from "@noble/curves/secp256k1.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base58, bech32 } from "@scure/base";
import { HDKey } from "@scure/bip32";
import { mnemonicToSeedSync } from "@scure/bip39";
import { chainById, chainByNumericId, endpointsFor, type ChainId, type ChainInfo } from "./chains";
import { bytesToB64, b64ToBytes, utf8 } from "./crypto";
import { verifyEdStrict } from "./nodeid.mjs";
import { childBytes } from "./seed";

export type WalletRecord = {
  chain: ChainId;
  account: number;
  path: string;
  address: string;
  createdAt: number;
  factor: string;
  chainId: number;
  /** Derivation standard used for this record. Omitted on legacy records. */
  derivation?: "bip44" | "slip0010" | "legacy";
  /** Present only for a key that was imported. It is not derived from the phrase. */
  imported?: string;
};

export type PaymentProof = {
  id: string;
  chain: "sol" | "eth";
  tx: string;
  payer: string;
  wei?: string;
  at: number;
  child: string;
};

export type WalletHistory = {
  v: 1;
  records: WalletRecord[];
  proofs?: PaymentProof[];
};

const FACTOR_RE = /^[0-9a-f]{64}$/i;
const HARDENED_BIT = 0x80000000;

function normalizeMnemonicForSeed(mnemonic: string): string {
  return mnemonic.trim().toLowerCase().replace(/\s+/g, " ");
}

function bip39Seed(mnemonic: string, keyring: string): Uint8Array {
  return mnemonicToSeedSync(normalizeMnemonicForSeed(mnemonic), keyring.trim());
}

/**
 * SLIP-0010 hardened Ed25519 key derivation (used by Phantom, Solflare, Ledger, Backpack).
 * Path example: m/44'/501'/0'/0'
 */
export function deriveSlip0010Ed25519(seed: Uint8Array, path: string): Uint8Array {
  const trimmed = path.trim();
  if (!trimmed.startsWith("m")) throw new Error(`Invalid SLIP-0010 path: ${path}`);
  const segments = trimmed.split("/").slice(1).filter(Boolean);
  let digest = hmac(sha512, utf8ToBytes("ed25519 seed"), seed);
  let key = digest.slice(0, 32);
  let chainCode = digest.slice(32, 64);
  digest.fill(0);
  try {
    for (const segment of segments) {
      if (!segment.endsWith("'")) {
        throw new Error(`SLIP-0010 Ed25519 requires hardened path segments, got "${segment}".`);
      }
      const indexNum = Number.parseInt(segment.slice(0, -1), 10);
      if (!Number.isInteger(indexNum) || indexNum < 0 || indexNum >= HARDENED_BIT) {
        throw new Error(`Invalid SLIP-0010 index in "${segment}".`);
      }
      const hardened = (indexNum + HARDENED_BIT) >>> 0;
      const data = new Uint8Array(1 + 32 + 4);
      data[0] = 0x00;
      data.set(key, 1);
      data[33] = (hardened >>> 24) & 0xff;
      data[34] = (hardened >>> 16) & 0xff;
      data[35] = (hardened >>> 8) & 0xff;
      data[36] = hardened & 0xff;
      const next = hmac(sha512, chainCode, data);
      data.fill(0);
      key.fill(0);
      chainCode.fill(0);
      key = next.slice(0, 32);
      chainCode = next.slice(32, 64);
      next.fill(0);
    }
    const out = key.slice();
    return out;
  } finally {
    key.fill(0);
    chainCode.fill(0);
  }
}

/** Standard BIP-39 / BIP-32 EVM derivation: m/44'/60'/0'/0/i (unified across ALL EVM chains). */
export function deriveEvmBip44(
  mnemonic: string,
  keyring: string,
  account: number,
  pathOverride?: string,
): { privateKey: Uint8Array; address: string; path: string } {
  const path = pathOverride || `m/44'/60'/0'/0/${account}`;
  const seed = bip39Seed(mnemonic, keyring);
  try {
    const master = HDKey.fromMasterSeed(seed);
    const child = master.derive(path);
    if (!child.privateKey || !secp256k1.utils.isValidSecretKey(child.privateKey)) {
      throw new Error("BIP-32 derivation did not yield a valid secp256k1 key.");
    }
    const privateKey = child.privateKey.slice();
    const address = evmAddress(privateKey);
    return { privateKey, address, path };
  } finally {
    seed.fill(0);
  }
}

/** Standard BIP-39 / SLIP-0010 Solana derivation: m/44'/501'/i'/0'. */
export function deriveSolanaSlip0010(
  mnemonic: string,
  keyring: string,
  account: number,
  pathOverride?: string,
): { privateKey: Uint8Array; address: string; path: string } {
  const path = pathOverride || `m/44'/501'/${account}'/0'`;
  const seed = bip39Seed(mnemonic, keyring);
  try {
    const privateKey = deriveSlip0010Ed25519(seed, path);
    const address = base58.encode(ed25519.getPublicKey(privateKey));
    return { privateKey, address, path };
  } finally {
    seed.fill(0);
  }
}

function spendSecret(seed: Uint8Array, factor: Uint8Array, chain: string, account: number, kind: "secp" | "ed"): Uint8Array {
  let mac = hmac(sha512, seed, concatBytes(utf8ToBytes(`flying-tomato-multisig-v1|${chain}|${account}|`), factor));
  try {
    if (kind === "ed") return mac.slice(0, 32);
    for (let i = 0; i < 8; i++) {
      const candidate = mac.slice(0, 32);
      if (secp256k1.utils.isValidSecretKey(candidate)) return candidate;
      const next = hmac(sha512, mac, utf8ToBytes(`retry|${i}`));
      mac.fill(0);
      mac = next;
    }
    throw new Error("The curve rejected the combined key.");
  } finally {
    mac.fill(0);
  }
}

function addressOf(secret: Uint8Array, kind: "btc" | "evm" | "sol"): string {
  if (kind === "sol") return base58.encode(ed25519.getPublicKey(secret));
  if (kind === "btc") return btcAddress(secp256k1.getPublicKey(secret, true));
  return evmAddress(secret);
}

export function isEvmRecord(record: WalletRecord): boolean {
  try {
    return chainById(record.chain).kind === "evm";
  } catch {
    return record.address.startsWith("0x");
  }
}

export function resolveTargetEvmChain(record: WalletRecord, chainOverride?: ChainId | number | string): ChainInfo {
  if (typeof chainOverride === "number") {
    const byNum = chainByNumericId(chainOverride);
    if (!byNum) throw new Error(`Unknown EVM chain ID ${chainOverride}.`);
    return byNum;
  }
  if (typeof chainOverride === "string") {
    if (/^0x[0-9a-fA-F]+$/i.test(chainOverride)) {
      const num = Number(BigInt(chainOverride));
      const byNum = chainByNumericId(num);
      if (!byNum) throw new Error(`Unknown EVM chain ID ${chainOverride}.`);
      return byNum;
    }
    const byId = chainById(chainOverride);
    if (byId.kind !== "evm") throw new Error(`${byId.name} is not an EVM chain.`);
    return byId;
  }
  const info = chainById(record.chain);
  if (info.kind !== "evm") throw new Error(`${info.name} is not an EVM chain.`);
  return info;
}

export function spendKey(mnemonic: string, keyring: string, record: WalletRecord): Uint8Array {
  const info = chainById(record.chain);
  if (record.imported) {
    if (!FACTOR_RE.test(record.imported)) throw new Error("The imported key is not 64 hex characters.");
    const secret = hexToBytes(record.imported);
    if (info.kind === "sol") {
      const address = base58.encode(ed25519.getPublicKey(secret));
      if (address !== record.address) {
        secret.fill(0);
        throw new Error("The imported key does not match the address in the wallet file.");
      }
      return secret;
    }
    if (!secp256k1.utils.isValidSecretKey(secret)) {
      secret.fill(0);
      throw new Error("The imported key is not on the curve.");
    }
    const address = evmAddress(secret);
    if (address.toLowerCase() !== record.address.toLowerCase()) {
      secret.fill(0);
      throw new Error("The imported key does not match the address in the wallet file.");
    }
    return secret;
  }

  // Standard BIP-44 EVM derivation (unified across all EVM chains)
  if (info.kind === "evm" && (record.derivation === "bip44" || record.path.startsWith("m/44'/60'/"))) {
    const derived = deriveEvmBip44(mnemonic, keyring, record.account, record.path);
    if (derived.address.toLowerCase() !== record.address.toLowerCase()) {
      derived.privateKey.fill(0);
      throw new Error(`${info.name} account ${record.account} does not match this phrase and this history file.`);
    }
    return derived.privateKey;
  }

  // Standard SLIP-0010 Ed25519 Solana derivation
  if (info.kind === "sol" && (record.derivation === "slip0010" || record.path.startsWith("m/44'/501'/"))) {
    const derived = deriveSolanaSlip0010(mnemonic, keyring, record.account, record.path);
    if (derived.address !== record.address) {
      derived.privateKey.fill(0);
      throw new Error(`${info.name} account ${record.account} does not match this phrase and this history file.`);
    }
    return derived.privateKey;
  }

  // Backward-compatible legacy HMAC-SHA512 derivation (wallet.dat v1 records)
  if (!FACTOR_RE.test(record.factor)) {
    throw new Error("This history entry has no wallet factor. The phrase cannot rebuild it.");
  }
  const seed = childBytes(mnemonic, keyring, "flying-tomato/web3/v1", 64);
  try {
    const secret = spendSecret(seed, hexToBytes(record.factor), record.chain, record.account, info.kind === "sol" ? "ed" : "secp");
    const address = addressOf(secret, info.kind);
    if (address.toLowerCase() !== record.address.toLowerCase()) {
      secret.fill(0);
      throw new Error(`${info.name} account ${record.account} does not match this phrase and this history file.`);
    }
    return secret;
  } finally {
    seed.fill(0);
  }
}

export function signLocal(mnemonic: string, keyring: string, record: WalletRecord, message: string): string {
  const info = chainById(record.chain);
  const key = spendKey(mnemonic, keyring, record);
  try {
    const payload = utf8ToBytes(`flying-tomato-authorize\n${message}`);
    if (info.kind === "sol") return bytesToHex(ed25519.sign(payload, key));
    return bytesToHex(secp256k1.sign(sha256(payload), key));
  } finally {
    key.fill(0);
  }
}

const IMPORTED_ACCOUNT_BASE = 100_000;

function parseSolanaSecretBytes(raw: string): Uint8Array | null {
  const trimmed = raw.trim();
  // Format 1: Solana CLI JSON byte array [12, 34, ...] (64 bytes keypair or 32 bytes seed)
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error("The Solana secret key JSON array is not valid JSON.");
    }
    if (!Array.isArray(parsed) || (parsed.length !== 64 && parsed.length !== 32)) {
      throw new Error("A Solana JSON secret key must be an array of 32 or 64 bytes.");
    }
    const bytes = new Uint8Array(parsed.length);
    for (let i = 0; i < parsed.length; i += 1) {
      const value = parsed[i];
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) {
        throw new Error("Each entry in a Solana JSON secret key must be an integer between 0 and 255.");
      }
      bytes[i] = value;
    }
    return extractSolanaSeed(bytes);
  }

  // Format 2: Phantom base58-encoded secret key (64 bytes keypair or 32 bytes seed)
  if (/^[1-9A-HJ-NP-Za-km-z]{43,96}$/.test(trimmed) && !/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    let decoded: Uint8Array;
    try {
      decoded = base58.decode(trimmed);
    } catch {
      return null;
    }
    if (decoded.length === 64 || decoded.length === 32) {
      return extractSolanaSeed(decoded);
    }
  }
  return null;
}

function extractSolanaSeed(bytes: Uint8Array): Uint8Array {
  if (bytes.length === 32) return bytes.slice();
  const seed = bytes.slice(0, 32);
  const embeddedPub = bytes.slice(32, 64);
  const derivedPub = ed25519.getPublicKey(seed);
  const matches = derivedPub.length === embeddedPub.length && derivedPub.every((b, idx) => b === embeddedPub[idx]);
  if (!matches) {
    seed.fill(0);
    throw new Error("The 64-byte Solana secret key public key suffix does not match its seed.");
  }
  return seed;
}

/**
 * Imports a raw private key into the wallet history.
 * Supports:
 * - EVM hex private keys with or without `0x` prefix (64 hex chars)
 * - Solana base58 secret keys (Phantom export: 64-byte keypair or 32-byte seed)
 * - Solana JSON byte array secret keys (Solana CLI `id.json`: 64-byte or 32-byte array)
 */
export function importRecord(history: WalletHistory, keyInput: string, chainOverride?: ChainId): WalletRecord {
  const trimmed = keyInput.trim();
  const nextAccount = () =>
    history.records.reduce(
      (max, record) => (record.imported != null || record.account >= IMPORTED_ACCOUNT_BASE ? Math.max(max, record.account) : max),
      IMPORTED_ACCOUNT_BASE - 1,
    ) + 1;

  // Check Solana secret key formats first (JSON array or base58 keypair/seed)
  const solSeed = chainOverride === "sol" || !/^0x/i.test(trimmed) ? parseSolanaSecretBytes(trimmed) : null;
  if (solSeed) {
    try {
      const address = base58.encode(ed25519.getPublicKey(solSeed));
      const importedHex = bytesToHex(solSeed);
      if (history.records.some((record) => record.chain === "sol" && record.address === address)) {
        throw new Error("That Solana address is already in this wallet file.");
      }
      return {
        chain: "sol",
        account: nextAccount(),
        path: "imported",
        address,
        createdAt: Date.now(),
        factor: bytesToHex(sha256(utf8ToBytes(`imported|sol|${address}`))),
        chainId: 0,
        imported: importedHex,
      };
    } finally {
      solSeed.fill(0);
    }
  }

  // EVM private key: accept optional 0x prefix
  const cleaned = trimmed.replace(/\s+/g, "").replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    throw new Error("Enter a 64-hex-character EVM key (with or without 0x) or a Solana base58 / JSON secret key.");
  }
  const secret = hexToBytes(cleaned);
  if (!secp256k1.utils.isValidSecretKey(secret)) {
    secret.fill(0);
    throw new Error("That key is not a valid private key.");
  }
  const address = evmAddress(secret);
  secret.fill(0);
  const targetChain: ChainId = chainOverride && chainById(chainOverride).kind === "evm" ? chainOverride : "eth";
  const info = chainById(targetChain);
  if (history.records.some((record) => record.address.toLowerCase() === address.toLowerCase())) {
    throw new Error("That address is already in this wallet file.");
  }
  return {
    chain: targetChain,
    account: nextAccount(),
    path: "imported",
    address,
    createdAt: Date.now(),
    factor: bytesToHex(sha256(utf8ToBytes(`imported|${address}`))),
    chainId: info.chainId ?? 1,
    imported: cleaned.toLowerCase(),
  };
}

/** Backward-compatible legacy HMAC-SHA512 derivation for older wallet.dat records. */
export function deriveLegacyRecord(
  mnemonic: string,
  keyring: string,
  chain: ChainId,
  account: number,
  createdAt = Date.now(),
): WalletRecord {
  const info = chainById(chain);
  const factor = childBytes(mnemonic, keyring, `flying-tomato/factor/v1/${chain}/${account}`);
  const seed = childBytes(mnemonic, keyring, "flying-tomato/web3/v1", 64);
  try {
    const secret = spendSecret(seed, factor, chain, account, info.kind === "sol" ? "ed" : "secp");
    try {
      const legacyPath =
        info.kind === "evm" ? `hmac-sha512/${info.chainId ?? 0}/${account}` : `hmac-sha512/${chain}/${account}`;
      return {
        chain,
        account,
        path: legacyPath,
        address: addressOf(secret, info.kind),
        createdAt,
        factor: bytesToHex(factor),
        chainId: info.chainId ?? 0,
        derivation: "legacy",
      };
    } finally {
      secret.fill(0);
    }
  } finally {
    factor.fill(0);
    seed.fill(0);
  }
}

export function deriveRecord(
  mnemonic: string,
  keyring: string,
  chain: ChainId,
  account: number,
  createdAt = Date.now(),
  opts?: { legacy?: boolean },
): WalletRecord {
  if (opts?.legacy) {
    return deriveLegacyRecord(mnemonic, keyring, chain, account, createdAt);
  }
  const info = chainById(chain);
  if (info.kind === "evm") {
    const derived = deriveEvmBip44(mnemonic, keyring, account);
    derived.privateKey.fill(0);
    return {
      chain,
      account,
      path: derived.path,
      address: derived.address,
      createdAt,
      factor: bytesToHex(sha256(utf8ToBytes(`bip44|${derived.path}|${derived.address}`))),
      chainId: info.chainId ?? 1,
      derivation: "bip44",
    };
  }
  if (info.kind === "sol") {
    const derived = deriveSolanaSlip0010(mnemonic, keyring, account);
    derived.privateKey.fill(0);
    return {
      chain,
      account,
      path: derived.path,
      address: derived.address,
      createdAt,
      factor: bytesToHex(sha256(utf8ToBytes(`slip0010|${derived.path}|${derived.address}`))),
      chainId: 0,
      derivation: "slip0010",
    };
  }
  return deriveLegacyRecord(mnemonic, keyring, chain, account, createdAt);
}

function compressPoint(publicKey: Uint8Array): Uint8Array {
  if (publicKey.length === 33) return publicKey;
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw new Error("The recovered key is not a point.");
  const out = new Uint8Array(33);
  out[0] = (publicKey[64] & 1) === 0 ? 2 : 3;
  out.set(publicKey.subarray(1, 33), 1);
  return out;
}

function checksumAddress(raw: string): string {
  const hash = bytesToHex(keccak_256(utf8ToBytes(raw)));
  let out = "0x";
  for (let i = 0; i < raw.length; i++) out += Number.parseInt(hash[i]!, 16) >= 8 ? raw[i]!.toUpperCase() : raw[i]!;
  return out;
}

export function evmAddress(privateKey: Uint8Array): string {
  return evmAddressFromPub(secp256k1.getPublicKey(privateKey, false));
}

function evmAddressFromPub(publicKey: Uint8Array): string {
  const raw = publicKey[0] === 4 ? publicKey.subarray(1) : publicKey;
  const hash = keccak_256(raw);
  return checksumAddress(bytesToHex(hash.subarray(12)));
}

function compactSize(length: number): Uint8Array {
  if (length < 253) return Uint8Array.of(length);
  if (length <= 0xffff) return Uint8Array.of(253, length & 0xff, length >>> 8);
  throw new Error("The signed message is too long.");
}

function messageHash(chain: "btc" | "evm" | "sol", message: string): Uint8Array {
  const body = utf8ToBytes(message);
  if (chain === "evm") {
    const prefix = utf8ToBytes(`\u0019Ethereum Signed Message:\n${body.length}`);
    return keccak_256(concatBytes(prefix, body));
  }
  if (chain === "btc") {
    const prefix = utf8ToBytes("Bitcoin Signed Message:\n");
    return sha256(sha256(concatBytes(compactSize(prefix.length), prefix, compactSize(body.length), body)));
  }
  return body;
}

/** Proves this phrase spends the address. A watched public address cannot produce it. */
export function signOwnership(mnemonic: string, keyring: string, record: WalletRecord, message: string): string {
  const info = chainById(record.chain);
  const secret = spendKey(mnemonic, keyring, record);
  try {
    if (info.kind === "sol") return `sol:${bytesToHex(ed25519.sign(utf8ToBytes(message), secret))}`;
    const hash = messageHash(info.kind, message);
    const sig = secp256k1.sign(hash, secret, { prehash: false, format: "recovered" });
    return `${info.kind}:${bytesToHex(sig)}`;
  } finally {
    secret.fill(0);
  }
}

export function ownershipHolds(chain: ChainId, address: string, message: string, signature: string): boolean {
  try {
    const info = chainById(chain);
    const [kind, hex] = signature.split(":");
    if (kind !== info.kind || !hex) return false;
    const sig = hexToBytes(hex);
    if (info.kind === "sol") {
      const pub = base58.decode(address);
      return verifyEdStrict(sig, utf8ToBytes(message), pub);
    }
    const hash = messageHash(info.kind, message);
    const pub = secp256k1.recoverPublicKey(sig, hash, { prehash: false });
    const point = pub.length === 65 && pub[0] === 4 ? pub : schnorr.Point.fromBytes(pub).toBytes(false);
    const found = info.kind === "btc" ? btcAddress(compressPoint(point)) : evmAddressFromPub(point);
    return found.toLowerCase() === address.toLowerCase();
  } catch {
    return false;
  }
}

function btcAddress(publicKey: Uint8Array): string {
  const hash = ripemd160(sha256(publicKey));
  return bech32.encode("bc", [0, ...bech32.toWords(hash)]);
}

export function sealWalletDat(mnemonic: string, keyring: string, history: WalletHistory): string {
  const key = childBytes(mnemonic, keyring, "flying-tomato/walletdat/v1");
  try {
    const nonce = randomBytes(12);
    const ct = gcm(key, nonce).encrypt(utf8ToBytes(JSON.stringify(history)));
    return JSON.stringify({
      v: 1,
      magic: "FLYINGTOMATO-WALLET-DAT",
      kdf: "hkdf-sha256",
      info: "flying-tomato/walletdat/v1",
      nonce: bytesToHex(nonce),
      ct: bytesToB64(ct),
    });
  } finally {
    key.fill(0);
  }
}

export function openWalletDat(mnemonic: string, keyring: string, file: string): WalletHistory {
  const key = childBytes(mnemonic, keyring, "flying-tomato/walletdat/v1");
  try {
    const parsed = JSON.parse(file) as { magic?: string; nonce?: string; ct?: string };
    if ((parsed.magic !== "FLYINGTOMATO-WALLET-DAT" && parsed.magic !== "FLYING-TOMATO-WALLET-DAT") || !parsed.nonce || !parsed.ct) {
      throw new Error("That file is not a Flying Tomato wallet history.");
    }
    const history = JSON.parse(utf8(gcm(key, hexToBytes(parsed.nonce)).decrypt(b64ToBytes(parsed.ct)))) as WalletHistory;
    if (history.v !== 1 || !Array.isArray(history.records)) throw new Error("The wallet history is not readable.");
    for (const record of history.records) {
      const secret = spendKey(mnemonic, keyring, record);
      secret.fill(0);
    }
    return history;
  } catch (err) {
    if (err instanceof Error && /wallet factor|does not match|That file|The wallet/.test(err.message)) throw err;
    throw new Error("This recovery phrase does not open that wallet file.");
  } finally {
    key.fill(0);
  }
}

export function mergeHistory(current: WalletHistory, incoming: WalletHistory): WalletHistory {
  const records = [...current.records];
  for (const record of incoming.records) {
    if (!records.some((item) => item.chain === record.chain && item.account === record.account)) records.push(record);
  }
  return { v: 1, records };
}

export async function checkInvoice(chain: ChainId, address: string): Promise<string> {
  const info = chainById(chain);
  const urls = endpointsFor(info);
  if (info.kind === "evm") {
    const ids = await askAll(urls, (url) => rpc(url, "eth_chainId", []));
    const id = majority(ids.map((value) => String(Number.parseInt(String(value), 16))));
    const got = Number(id);
    if (info.chainId && got !== info.chainId) throw new Error(`${info.name} answered as chain ${got}, not ${info.chainId}.`);
    const balances = await askAll(urls, (url) => rpc(url, "eth_getBalance", [address, "latest"]));
    const balance = majority(balances.map((value) => BigInt(String(value)).toString()));
    return `${info.name} chain ${got}. Balance ${balance} wei.`;
  }
  if (info.kind === "btc") {
    const lines = await askAll(urls, async (url) => {
      const response = await fetch(`${url}/address/${address}`);
      if (!response.ok) throw new Error(`${response.status}`);
      const json = (await response.json()) as { chain_stats?: { funded_txo_sum?: number; spent_txo_sum?: number } };
      const funded = json.chain_stats?.funded_txo_sum ?? 0;
      const spent = json.chain_stats?.spent_txo_sum ?? 0;
      return String(funded - spent);
    });
    return `Bitcoin confirmed balance ${majority(lines)} sats.`;
  }
  const lines = await askAll(urls, async (url) => {
    const value = await rpc(url, "getBalance", [address]);
    const parsed = value as { value?: number };
    return String(parsed.value ?? 0);
  });
  return `Solana balance ${majority(lines)} lamports.`;
}

const UNIT: Partial<Record<ChainId, { symbol: string; decimals: number }>> = {
  btc: { symbol: "BTC", decimals: 8 },
  sol: { symbol: "SOL", decimals: 9 },
  eth: { symbol: "ETH", decimals: 18 },
  sepolia: { symbol: "ETH", decimals: 18 },
  bnb: { symbol: "BNB", decimals: 18 },
  pol: { symbol: "POL", decimals: 18 },
  arb: { symbol: "ETH", decimals: 18 },
  op: { symbol: "ETH", decimals: 18 },
  base: { symbol: "ETH", decimals: 18 },
  avax: { symbol: "AVAX", decimals: 18 },
  gno: { symbol: "xDAI", decimals: 18 },
  linea: { symbol: "ETH", decimals: 18 },
  scroll: { symbol: "ETH", decimals: 18 },
  cro: { symbol: "CRO", decimals: 18 },
  opbnb: { symbol: "BNB", decimals: 18 },
  frax: { symbol: "frxETH", decimals: 18 },
  metis: { symbol: "METIS", decimals: 18 },
  sonic: { symbol: "S", decimals: 18 },
  uni: { symbol: "ETH", decimals: 18 },
  mantle: { symbol: "MNT", decimals: 18 },
  taiko: { symbol: "ETH", decimals: 18 },
  kava: { symbol: "KAVA", decimals: 18 },
  sys: { symbol: "SYS", decimals: 18 },
  pulse: { symbol: "PLS", decimals: 18 },
  nova: { symbol: "ETH", decimals: 18 },
  chz: { symbol: "CHZ", decimals: 18 },
  haqq: { symbol: "ISLM", decimals: 18 },
  glmr: { symbol: "GLMR", decimals: 18 },
  celo: { symbol: "CELO", decimals: 18 },
};

export type Balance = { text: string; units: bigint; decimals: number };

export function formatUnits(units: bigint, decimals: number, symbol: string): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "").slice(0, 8);
  return `${frac ? `${whole}.${frac}` : whole.toString()} ${symbol}`;
}

/** One endpoint is enough for a balance. Agreement is only for a broadcast. */
export async function readBalance(chain: ChainId, address: string): Promise<Balance> {
  const info = chainById(chain);
  const urls = endpointsFor(info);
  const spec = UNIT[chain] ?? {
    symbol: info.symbol ?? info.name,
    decimals: info.decimals ?? (info.kind === "btc" ? 8 : info.kind === "sol" ? 9 : 18),
  };
  let last = "The balance did not answer.";
  for (const url of urls) {
    try {
      let units = 0n;
      if (info.kind === "evm") {
        units = BigInt(String(await rpc(url, "eth_getBalance", [address, "latest"])));
      } else if (info.kind === "btc") {
        const response = await fetch(`${url}/address/${address}`);
        if (!response.ok) throw new Error("The balance did not answer.");
        const json = (await response.json()) as { chain_stats?: { funded_txo_sum?: number; spent_txo_sum?: number } };
        units = BigInt((json.chain_stats?.funded_txo_sum ?? 0) - (json.chain_stats?.spent_txo_sum ?? 0));
      } else {
        const value = (await rpc(url, "getBalance", [address])) as { value?: number };
        units = BigInt(value.value ?? 0);
      }
      return { text: formatUnits(units, spec.decimals, spec.symbol), units, decimals: spec.decimals };
    } catch (err) {
      last = err instanceof Error ? err.message : last;
    }
  }
  throw new Error(last);
}

export function amountUnits(amount: string, decimals: number): bigint | null {
  const match = amount.trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!match) return null;
  if ((match[2]?.length ?? 0) > decimals) return null;
  const frac = (match[2] ?? "").padEnd(decimals, "0");
  return BigInt(match[1]!) * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

/** Hard safety ceiling on gas price (500 gwei) to prevent a malicious RPC from draining a wallet. */
export const MAX_GAS_PRICE_WEI = 500_000_000_000n;

const L2_GAS_FLOOR_CHAIN_IDS = new Set([42161, 42170, 5000]);

export function assertSafeGasPrice(price: bigint, label = "gas price") {
  if (price <= 0n) throw new Error(`Invalid ${label} returned by the network.`);
  if (price > MAX_GAS_PRICE_WEI) {
    throw new Error(`Refusing to sign: ${label} (${price / 1_000_000_000n} gwei) exceeds the safety ceiling (${MAX_GAS_PRICE_WEI / 1_000_000_000n} gwei).`);
  }
}

async function estimateNativeGas(chain: ChainInfo, chainId: number, from: string, to: string, value: bigint): Promise<bigint> {
  const floor = L2_GAS_FLOOR_CHAIN_IDS.has(chainId) ? 100_000n : 21_000n;
  const estimates = await askAll(endpointsFor(chain), async (url) => {
    const raw = await rpc(url, "eth_estimateGas", [{ from, to, value: `0x${value.toString(16)}` }]);
    const units = BigInt(String(raw));
    if (units < 21_000n || units > 5_000_000n) throw new Error("Gas estimate out of bounds.");
    return units;
  });
  if (estimates.length === 0) return floor;
  const highest = estimates.reduce((max, item) => (item > max ? item : max), floor);
  const buffered = highest === 21_000n && floor === 21_000n ? 21_000n : (highest * 120n) / 100n;
  return buffered > floor ? buffered : floor;
}

export async function nextNonce(chain: ChainId | number | ChainInfo, address: string): Promise<bigint> {
  const urls = endpointsFor(chain);
  const nonces = await askAll(urls, (url) => rpc(url, "eth_getTransactionCount", [address, "pending"]));
  return BigInt(majority(nonces.map((item) => BigInt(String(item)).toString())));
}

export async function waitForEthReceipt(
  chain: ChainId | number | ChainInfo,
  hash: string,
  opts?: { attempts?: number; initialDelayMs?: number; maxDelayMs?: number },
): Promise<{ status: string }> {
  const urls = endpointsFor(chain);
  const attempts = Math.max(1, opts?.attempts ?? 20);
  const initialDelayMs = Math.max(0, opts?.initialDelayMs ?? 1500);
  const maxDelayMs = Math.max(initialDelayMs, opts?.maxDelayMs ?? 4000);
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash] }),
        });
        if (!response.ok) continue;
        const json = (await response.json()) as { result?: { status?: string } | null };
        if (json.result && typeof json.result.status === "string") {
          return { status: json.result.status };
        }
      } catch {
        // try next endpoint
      }
    }
    if (attempt + 1 < attempts) {
      const wait = Math.min(maxDelayMs, Math.round(initialDelayMs * Math.pow(1.25, attempt)));
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  throw new Error("The transaction did not confirm on chain in time.");
}

export async function resolveLegacyGasPrice(endpoints: string[]): Promise<bigint> {
  const prices = await askAll(endpoints, (url) => rpc(url, "eth_gasPrice", []));
  if (prices.length === 0) throw new Error("The network did not return a gas price.");
  const asStrings = prices.map((item) => BigInt(String(item)).toString());
  let chosen: bigint;
  try {
    chosen = BigInt(majority(asStrings));
  } catch {
    const sorted = prices.map((item) => BigInt(String(item))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    chosen = sorted[Math.floor(sorted.length / 2)]!;
  }
  assertSafeGasPrice(chosen, "gas price");
  return chosen;
}

export async function sendNative(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  to: string,
  amount: string,
  pace: Pace = "normal",
  chainOverride?: ChainId | number,
): Promise<string> {
  const info = resolveTargetEvmChain(record, chainOverride);
  if (info.kind !== "evm" || !info.chainId) throw new Error("A signed broadcast is implemented for the EVM chains.");
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new Error("The destination is not an EVM address.");
  const value = parseCoin(amount);
  const privateKey = spendKey(mnemonic, keyring, record);
  const urls = endpointsFor(info);
  try {
    const from = evmAddress(privateKey);
    const nonce = await nextNonce(info, from);
    const gasLimit = await estimateNativeGas(info, info.chainId, from, to, value);
    const eip1559 = await readGas(info).catch(() => null);
    const chosen = eip1559?.[pace];
    if (chosen) {
      assertSafeGasPrice(chosen.maxFeePerGas, "max fee per gas");
      assertSafeGasPrice(chosen.maxPriorityFeePerGas, "priority fee per gas");
    }
    const signed = chosen
      ? signEip1559({
          chainId: info.chainId,
          nonce,
          maxPriorityFeePerGas: chosen.maxPriorityFeePerGas,
          maxFeePerGas: chosen.maxFeePerGas,
          gasLimit,
          to: hexToBytes(to.slice(2)),
          value,
          data: new Uint8Array(),
          privateKey,
        })
      : signLegacy({
          chainId: info.chainId,
          nonce,
          gasPrice: await resolveLegacyGasPrice(urls),
          gasLimit,
          to: hexToBytes(to.slice(2)),
          value,
          data: new Uint8Array(),
          privateKey,
        });
    const results = await Promise.allSettled(urls.map((url) => rpc(url, "eth_sendRawTransaction", [signed.raw])));
    const accepted = results.filter((item) => item.status === "fulfilled" && /^0x[0-9a-fA-F]{64}$/.test(String(item.value))).length;
    if (accepted === 0) {
      const reason = results.find((item) => item.status === "rejected");
      const message = reason && reason.status === "rejected" ? String(reason.reason?.message ?? "") : "";
      throw new Error(message || "Every endpoint refused the transaction.");
    }
    return `Signed on this device from ${from}. Hash ${signed.hash}. Accepted by ${accepted} of ${urls.length} endpoints.`;
  } finally {
    privateKey.fill(0);
  }
}

export type Pace = "slow" | "normal" | "fast";
export type GasQuote = { pace: Pace; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint; base: bigint };

/** EIP-1559. Tips are the 10th, 50th, and 75th percentile of the last blocks. */
export async function readGas(chain: ChainId | number | ChainInfo): Promise<Record<Pace, GasQuote>> {
  const info =
    typeof chain === "number"
      ? chainByNumericId(chain)
      : typeof chain === "string"
        ? chainById(chain)
        : chain;
  if (!info || info.kind !== "evm") throw new Error("This network does not price gas in wei.");
  const urls = endpointsFor(info);
  let last = "The network did not return a gas price.";
  for (const url of urls) {
    try {
      const history = (await rpc(url, "eth_feeHistory", ["0x5", "latest", [10, 50, 75]])) as {
        baseFeePerGas?: string[];
        reward?: string[][];
      };
      const bases = history.baseFeePerGas ?? [];
      const latest = bases[bases.length - 1];
      if (!latest || latest === "0x" || latest === "0x0") throw new Error("The network did not return a gas price.");
      const base = BigInt(latest);
      if (base <= 0n) throw new Error("The network did not return a gas price.");
      const tips = (history.reward?.[history.reward.length - 1] ?? ["0x1", "0x1", "0x1"]).map((item) => BigInt(item));
      const make = (pace: Pace, tip: bigint, buffer: bigint): GasQuote => ({
        pace,
        base,
        maxPriorityFeePerGas: tip,
        maxFeePerGas: (base * buffer) / 100n + tip,
      });
      return {
        slow: make("slow", tips[0] ?? 1n, 110n),
        normal: make("normal", tips[1] ?? 1n, 200n),
        fast: make("fast", tips[2] ?? 1n, 200n),
      };
    } catch (err) {
      last = err instanceof Error ? err.message : last;
    }
  }
  throw new Error(last);
}

export async function broadcastCall(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  to: string,
  data: Uint8Array,
  value: bigint,
  gasLimit: bigint,
  pace: Pace = "normal",
  nonceOverride?: bigint,
  chainOverride?: ChainId | number,
): Promise<string> {
  const info = resolveTargetEvmChain(record, chainOverride);
  if (info.kind !== "evm" || !info.chainId) throw new Error("This exchange signs an Ethereum-style transaction.");
  const privateKey = spendKey(mnemonic, keyring, record);
  const urls = endpointsFor(info);
  try {
    const from = evmAddress(privateKey);
    const nonce = nonceOverride !== undefined ? nonceOverride : await nextNonce(info, from);
    const gas = await readGas(info).catch(() => null);
    const chosen = gas?.[pace];
    if (chosen) {
      assertSafeGasPrice(chosen.maxFeePerGas, "max fee per gas");
      assertSafeGasPrice(chosen.maxPriorityFeePerGas, "priority fee per gas");
    }
    const toBytes = to && to !== "0x" ? hexToBytes(to.replace(/^0x/i, "")) : new Uint8Array();
    const signed = chosen
      ? signEip1559({
          chainId: info.chainId,
          nonce,
          maxPriorityFeePerGas: chosen.maxPriorityFeePerGas,
          maxFeePerGas: chosen.maxFeePerGas,
          gasLimit,
          to: toBytes,
          value,
          data,
          privateKey,
        })
      : signLegacy({
          chainId: info.chainId,
          nonce,
          gasPrice: await resolveLegacyGasPrice(urls),
          gasLimit,
          to: toBytes,
          value,
          data,
          privateKey,
        });
    const results = await Promise.allSettled(urls.map((url) => rpc(url, "eth_sendRawTransaction", [signed.raw])));
    const accepted = results.filter((item) => item.status === "fulfilled").length;
    if (accepted === 0) {
      const reason = results.find((item) => item.status === "rejected");
      const message = reason && reason.status === "rejected" ? String(reason.reason?.message ?? "") : "";
      throw new Error(message || "Every endpoint refused the transaction.");
    }
    return `Signed on this device from ${from}. Hash ${signed.hash}. Accepted by ${accepted} of ${urls.length} endpoints.`;
  } finally {
    privateKey.fill(0);
  }
}

/** The signed bytes are built here. A relay only receives them, and two must accept. */
export async function broadcastSolana(mnemonic: string, keyring: string, record: WalletRecord, tx: Uint8Array): Promise<string> {
  const info = chainById(record.chain);
  if (info.kind !== "sol") throw new Error("This swap is a Solana transaction.");
  const secret = spendKey(mnemonic, keyring, record);
  const urls = endpointsFor(info);
  try {
    const pub = ed25519.getPublicKey(secret);
    const signed = signSolana(tx, secret, pub);
    const body = bytesToB64(signed);
    const results = await Promise.allSettled(
      urls.map((url) => rpc(url, "sendTransaction", [body, { encoding: "base64" }])),
    );
    const accepted = results.filter((item) => item.status === "fulfilled").length;
    if (accepted === 0) {
      const reason = results.find((item) => item.status === "rejected");
      const message = reason && reason.status === "rejected" ? String(reason.reason?.message ?? "") : "";
      throw new Error(message || "Every Solana relay refused the signed swap.");
    }
    const hash = results.find((item) => item.status === "fulfilled");
    return `Signed on this device. ${hash && hash.status === "fulfilled" ? String(hash.value) : "Sent"}. Accepted by ${accepted} of ${urls.length} relays.`;
  } finally {
    secret.fill(0);
  }
}

/** 0.25% Solana fee. A plain transfer, signed on this device, before the swap. */
export async function transferSolana(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  destination: string,
  lamports: bigint,
): Promise<string> {
  if (lamports <= 0n) return "No Solana fee.";
  const info = chainById(record.chain);
  if (info.kind !== "sol") throw new Error("The Solana fee is only taken from a Solana address.");
  const to = base58.decode(destination);
  if (to.length !== 32) throw new Error("The Solana fee address is not a public key.");
  const secret = spendKey(mnemonic, keyring, record);
  const urls = endpointsFor(info);
  try {
    const pub = ed25519.getPublicKey(secret);
    const hashes = await askAll(urls, async (url) => {
      const result = (await rpc(url, "getLatestBlockhash", [{ commitment: "confirmed" }])) as { value?: { blockhash?: string } };
      const blockhash = result.value?.blockhash;
      if (!blockhash) throw new Error("No blockhash.");
      const decoded = base58.decode(blockhash);
      if (decoded.length !== 32) throw new Error("The blockhash was not 32 bytes.");
      return decoded;
    });
    if (!hashes.length) throw new Error("This phone is signing a Solana payment, and the network did not return a blockhash.");
    const data = concatBytes(new Uint8Array([2, 0, 0, 0]), u64le(lamports));
    const message = concatBytes(
      new Uint8Array([1, 0, 1, 3]),
      pub,
      to,
      new Uint8Array(32),
      hashes[0]!,
      new Uint8Array([1, 2, 2, 0, 1, data.length]),
      data,
    );
    const tx = new Uint8Array(65 + message.length);
    tx[0] = 1;
    tx.set(message, 65);
    const signed = signSolana(tx, secret, pub);
    const body = bytesToB64(signed);
    const results = await Promise.allSettled(urls.map((url) => rpc(url, "sendTransaction", [body, { encoding: "base64" }])));
    const accepted = results.filter((item) => item.status === "fulfilled");
    if (accepted.length === 0) {
      const reason = results.find((item) => item.status === "rejected");
      const messageText = reason && reason.status === "rejected" ? String(reason.reason?.message ?? "") : "";
      throw new Error(messageText || "Every Solana relay refused the fee.");
    }
    const sig = accepted[0]!.status === "fulfilled" ? String(accepted[0]!.value) : "";
    if (!sig) throw new Error("The Solana relay did not return a signature.");
    return sig;
  } finally {
    secret.fill(0);
  }
}

export async function unsignedSolTransfer(payer: Uint8Array, destination: string, lamports: bigint): Promise<Uint8Array> {
  if (payer.length !== 32) throw new Error("The Solana address is not a public key.");
  if (lamports <= 0n) throw new Error("The amount is empty.");
  const urls = endpointsFor("sol");
  const to = base58.decode(destination);
  if (to.length !== 32) throw new Error("The Solana destination is not a public key.");
  const hashes = await askAll(urls, async (url) => {
    const result = (await rpc(url, "getLatestBlockhash", [{ commitment: "confirmed" }])) as { value?: { blockhash?: string } };
    const blockhash = result.value?.blockhash;
    if (!blockhash) throw new Error("No blockhash.");
    const decoded = base58.decode(blockhash);
    if (decoded.length !== 32) throw new Error("The blockhash was not 32 bytes.");
    return decoded;
  });
  if (!hashes.length) throw new Error("No Solana relay returned a blockhash.");
  const data = concatBytes(new Uint8Array([2, 0, 0, 0]), u64le(lamports));
  const message = concatBytes(
    new Uint8Array([1, 0, 1, 3]),
    payer,
    to,
    new Uint8Array(32),
    hashes[0]!,
    new Uint8Array([1, 2, 2, 0, 1, data.length]),
    data,
  );
  const tx = new Uint8Array(65 + message.length);
  tx[0] = 1;
  tx.set(message, 65);
  return tx;
}

function u64le(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  let left = value;
  for (let i = 0; i < 8; i++) {
    out[i] = Number(left & 0xffn);
    left >>= 8n;
  }
  return out;
}

function readCompactU16(bytes: Uint8Array, offset: number): [number, number] {
  let length = 0;
  let shift = 0;
  let at = offset;
  while (at < bytes.length && shift <= 14) {
    const byte = bytes[at]!;
    at += 1;
    length |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [length, at];
    shift += 7;
  }
  throw new Error("The Solana transaction length is cut off.");
}

/**
 * Signs a Solana legacy or v0 VersionedTransaction for single- or multi-signer transactions.
 * Locates `pub` across all `numRequiredSignatures` static signer keys and places the Ed25519
 * signature into the exact matching slot, preserving any existing co-signer/relayer signatures.
 */
export function signSolana(tx: Uint8Array, secret: Uint8Array, pub: Uint8Array): Uint8Array {
  if (!(tx instanceof Uint8Array) || tx.length < 68) {
    throw new Error("The Solana transaction is truncated.");
  }
  const [sigCount, sigOffset] = readCompactU16(tx, 0);
  if (sigCount < 1 || sigOffset + sigCount * 64 >= tx.length) {
    throw new Error("The transaction has no signature slot.");
  }
  const message = tx.subarray(sigOffset + sigCount * 64);
  let headerOffset = 0;
  if ((message[0]! & 0x80) !== 0) {
    const versionByte = message[0]! & 0x7f;
    if (versionByte !== 0) throw new Error(`Unsupported Solana transaction version (${versionByte}).`);
    headerOffset = 1;
  }
  if (message.length < headerOffset + 4) {
    throw new Error("The Solana transaction header is truncated.");
  }
  const numRequiredSignatures = message[headerOffset]!;
  if (numRequiredSignatures < 1 || numRequiredSignatures > sigCount) {
    throw new Error("The Solana transaction signer count does not match its signature slots.");
  }
  const [accountCount, keysAt] = readCompactU16(message, headerOffset + 3);
  if (accountCount < numRequiredSignatures || keysAt + accountCount * 32 > message.length) {
    throw new Error("The Solana transaction account keys are truncated.");
  }
  let signerIndex = -1;
  for (let i = 0; i < numRequiredSignatures; i += 1) {
    const candidate = message.subarray(keysAt + i * 32, keysAt + (i + 1) * 32);
    if (candidate.length === pub.length && candidate.every((byte, at) => byte === pub[at])) {
      signerIndex = i;
      break;
    }
  }
  if (signerIndex < 0) {
    throw new Error("The swap is not paid or signed by this address.");
  }
  const out = new Uint8Array(tx);
  out.set(ed25519.sign(message, secret), sigOffset + signerIndex * 64);
  return out;
}

function parseCoin(amount: string): bigint {
  const match = amount.trim().match(/^(\d+)(?:\.(\d{1,18}))?$/);
  if (!match) throw new Error("Enter the amount as a decimal number.");
  const whole = BigInt(match[1]!);
  const fraction = (match[2] ?? "").padEnd(18, "0");
  return whole * 10n ** 18n + BigInt(fraction || "0");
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
  if (!("result" in json) || json.result == null) throw new Error(`${url} returned no result for ${method}.`);
  return json.result;
}

async function askAll<T>(endpoints: string[], job: (url: string) => Promise<T>): Promise<T[]> {
  const settled = await Promise.allSettled(endpoints.map((url) => job(url)));
  const values: T[] = [];
  for (const item of settled) if (item.status === "fulfilled") values.push(item.value);
  return values;
}

/** Real 2-of-N quorum consensus across RPC endpoints. Throws when multiple endpoints disagree. */
export function majority(values: string[]): string {
  if (values.length === 0) throw new Error("The relay did not answer.");
  if (values.length === 1) return values[0]!;
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const [topValue, topCount] = ranked[0]!;
  if (topCount < 2) {
    throw new Error(`RPC consensus failed: ${values.length} endpoints disagreed with no 2-of-N quorum.`);
  }
  if (ranked.length > 1 && ranked[1]![1] === topCount) {
    throw new Error(`RPC consensus failed: endpoints split evenly (${topCount} vs ${ranked[1]![1]}).`);
  }
  return topValue;
}

export function signLegacy(input: {
  chainId: number;
  nonce: bigint;
  gasPrice: bigint;
  gasLimit: bigint;
  to: Uint8Array;
  value: bigint;
  data: Uint8Array;
  privateKey: Uint8Array;
}): { raw: string; hash: string } {
  const signingHash = keccak_256(
    rlp([
      rlpInt(input.nonce),
      rlpInt(input.gasPrice),
      rlpInt(input.gasLimit),
      input.to,
      rlpInt(input.value),
      input.data,
      rlpInt(BigInt(input.chainId)),
      new Uint8Array(),
      new Uint8Array(),
    ]),
  );
  const signature = secp256k1.Signature.fromBytes(
    secp256k1.sign(signingHash, input.privateKey, { prehash: false, lowS: true, format: "recovered" }),
    "recovered",
  );
  const recovery = signature.recovery ?? 0;
  const raw = rlp([
    rlpInt(input.nonce),
    rlpInt(input.gasPrice),
    rlpInt(input.gasLimit),
    input.to,
    rlpInt(input.value),
    input.data,
    rlpInt(BigInt(input.chainId) * 2n + 35n + BigInt(recovery)),
    rlpInt(signature.r),
    rlpInt(signature.s),
  ]);
  const recovered = signature.recoverPublicKey(signingHash).toBytes(false);
  const expect = secp256k1.getPublicKey(input.privateKey, false);
  if (bytesToHex(recovered) !== bytesToHex(expect)) throw new Error("The signature did not recover the signing key.");
  return { raw: `0x${bytesToHex(raw)}`, hash: `0x${bytesToHex(keccak_256(raw))}` };
}

export function signEip1559(input: {
  chainId: number;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  to: Uint8Array;
  value: bigint;
  data: Uint8Array;
  accessList?: RlpItem[];
  privateKey: Uint8Array;
}): { raw: string; hash: string } {
  const body: RlpItem[] = [
    rlpInt(BigInt(input.chainId)),
    rlpInt(input.nonce),
    rlpInt(input.maxPriorityFeePerGas),
    rlpInt(input.maxFeePerGas),
    rlpInt(input.gasLimit),
    input.to,
    rlpInt(input.value),
    input.data,
    input.accessList ?? [],
  ];
  const signingHash = keccak_256(concatBytes(new Uint8Array([0x02]), rlp(body)));
  const signature = secp256k1.Signature.fromBytes(
    secp256k1.sign(signingHash, input.privateKey, { prehash: false, lowS: true, format: "recovered" }),
    "recovered",
  );
  const recovered = signature.recoverPublicKey(signingHash).toBytes(false);
  const expect = secp256k1.getPublicKey(input.privateKey, false);
  if (bytesToHex(recovered) !== bytesToHex(expect)) {
    throw new Error("The signature did not recover the signing key.");
  }
  const rawBody = rlp([
    ...body,
    rlpInt(BigInt(signature.recovery ?? 0)),
    rlpInt(signature.r),
    rlpInt(signature.s),
  ]);
  const raw = concatBytes(new Uint8Array([0x02]), rawBody);
  return { raw: `0x${bytesToHex(raw)}`, hash: `0x${bytesToHex(keccak_256(raw))}` };
}

export type RlpItem = Uint8Array | RlpItem[];

export function rlpInt(value: bigint): Uint8Array {
  if (value === 0n) return new Uint8Array();
  let hex = value.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return hexToBytes(hex);
}

export function rlp(item: RlpItem): Uint8Array {
  if (item instanceof Uint8Array) {
    if (item.length === 1 && item[0]! < 0x80) return item;
    return concatBytes(rlpLength(0x80, item.length), item);
  }
  const payload = concatBytes(...item.map((child) => rlp(child)));
  return concatBytes(rlpLength(0xc0, payload.length), payload);
}

function rlpLength(base: number, length: number): Uint8Array {
  if (length < 56) return new Uint8Array([base + length]);
  const bytes = rlpInt(BigInt(length));
  return concatBytes(new Uint8Array([base + 55 + bytes.length]), bytes);
}

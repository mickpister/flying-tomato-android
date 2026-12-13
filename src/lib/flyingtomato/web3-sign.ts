import { ed25519 } from "@noble/curves/ed25519.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base58 } from "@scure/base";
import { endpointsFor, type ChainId } from "./chains";
import {
  assertSafeGasPrice,
  evmAddress,
  isEvmRecord,
  nextNonce,
  readGas,
  resolveLegacyGasPrice,
  resolveTargetEvmChain,
  signEip1559,
  signLegacy,
  spendKey,
  transferSolana,
  type Pace,
  type WalletRecord,
} from "./wallets";

export type Web3Request =
  | { method: "connect"; chain: "eth" | "sol" }
  | { method: "personal_sign"; message: string }
  | { method: "signTypedData_v4"; typedData: string }
  | { method: "eth_sendTransaction"; to?: string | null; value?: string; data?: string }
  | { method: "sol_signMessage"; message: string }
  | { method: "sol_signAndSend"; to: string; lamports: string };

export type EthTxInput = {
  to?: string | null;
  value?: string;
  data?: string;
  gas?: string;
  gasLimit?: string;
  gasPrice?: string;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  nonce?: string;
  chainId?: number | string;
  pace?: Pace;
};

export type SignedEthTxResult = {
  raw: string;
  hash: string;
  chainId: number;
  nonce: bigint;
  gasLimit: bigint;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  gasPrice?: bigint;
};

type Field = { name: string; type: string };
type TypeMap = Record<string, Field[]>;

const DOMAIN_FIELDS: Field[] = [
  { name: "name", type: "string" },
  { name: "version", type: "string" },
  { name: "chainId", type: "uint256" },
  { name: "verifyingContract", type: "address" },
  { name: "salt", type: "bytes32" },
];

/** Only treats 0x + even hex characters as raw hex bytes; everything else is UTF-8 text. */
export function decodePersonalMessage(hexOrUtf8: string): Uint8Array {
  if (/^0x([0-9a-fA-F]{2})*$/i.test(hexOrUtf8)) {
    const body = hexOrUtf8.slice(2);
    return body.length === 0 ? new Uint8Array() : hexToBytes(body);
  }
  return utf8ToBytes(hexOrUtf8);
}

function messageBytes(hexOrUtf8: string): Uint8Array {
  return decodePersonalMessage(hexOrUtf8);
}

function signDigest(digest: Uint8Array, key: Uint8Array): string {
  const recovered = secp256k1.sign(digest, key, {
    prehash: false,
    lowS: true,
    format: "recovered",
  });
  if (recovered.length !== 65) throw new Error("The signature was not 65 bytes.");
  const out = new Uint8Array(65);
  out.set(recovered.subarray(1), 0);
  out[64] = 27 + recovered[0]!;
  return `0x${bytesToHex(out)}`;
}

export function signPersonal(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  hexOrUtf8Message: string,
): string {
  if (!isEvmRecord(record)) throw new Error("personal_sign is only for an EVM wallet.");
  const key = spendKey(mnemonic, keyring, record);
  try {
    const body = messageBytes(hexOrUtf8Message);
    const prefix = utf8ToBytes(`\x19Ethereum Signed Message:\n${body.length}`);
    return signDigest(keccak_256(concatBytes(prefix, body)), key);
  } finally {
    key.fill(0);
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} is not an object.`);
  }
  return value as Record<string, unknown>;
}

function readTypes(value: unknown): TypeMap {
  const source = asRecord(value, "types");
  const types: TypeMap = {};
  for (const [name, fields] of Object.entries(source)) {
    if (!Array.isArray(fields)) throw new Error(`Type ${name} is not a field list.`);
    types[name] = fields.map((field) => {
      const item = asRecord(field, `Type ${name}`);
      if (typeof item.name !== "string" || typeof item.type !== "string") {
        throw new Error(`Type ${name} has a bad field.`);
      }
      return { name: item.name, type: item.type };
    });
  }
  return types;
}

function withDomain(types: TypeMap, domain: Record<string, unknown>): TypeMap {
  if (types.EIP712Domain) return types;
  return {
    ...types,
    EIP712Domain: DOMAIN_FIELDS.filter((field) => domain[field.name] != null),
  };
}

function baseType(type: string): string {
  return type.replace(/\[[0-9]*\]/g, "");
}

function isAtomic(type: string): boolean {
  if (type === "address" || type === "bool" || type === "string" || type === "bytes") return true;
  const bytes = type.match(/^bytes(\d+)$/);
  if (bytes) {
    const width = Number(bytes[1]);
    return width >= 1 && width <= 32;
  }
  const integer = type.match(/^u?int(\d*)$/);
  if (!integer) return false;
  const bits = integer[1] ? Number(integer[1]) : 256;
  return bits >= 8 && bits <= 256 && bits % 8 === 0;
}

function findTypeDependencies(
  primaryType: string,
  types: TypeMap,
  results: string[] = [],
): string[] {
  const name = baseType(primaryType);
  if (results.includes(name) || types[name] === undefined) {
    if (types[name] === undefined && !isAtomic(name) && name.length > 0) {
      throw new Error(`No type definition specified: ${name}.`);
    }
    return results;
  }
  results.push(name);
  for (const field of types[name]!) findTypeDependencies(field.type, types, results);
  return results;
}

function encodeType(primaryType: string, types: TypeMap): string {
  const deps = findTypeDependencies(primaryType, types).filter((type) => type !== primaryType);
  deps.sort();
  deps.unshift(primaryType);
  let result = "";
  for (const type of deps) {
    const children = types[type];
    if (!children) throw new Error(`No type definition specified: ${type}.`);
    result += `${type}(${children.map((child) => `${child.type} ${child.name}`).join(",")})`;
  }
  return result;
}

function wordUint(value: bigint, bits = 256): Uint8Array {
  if (value < 0n || value >= 1n << BigInt(bits)) throw new Error(`uint${bits} is out of range.`);
  const hex = value.toString(16).padStart(64, "0");
  return hexToBytes(hex);
}

function wordInt(value: bigint, bits: number): Uint8Array {
  const min = -(1n << BigInt(bits - 1));
  const max = (1n << BigInt(bits - 1)) - 1n;
  if (value < min || value > max) throw new Error(`int${bits} is out of range.`);
  return wordUint(value < 0n ? (1n << 256n) + value : value, 256);
}

function asBigint(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("Pass large integers as strings.");
    return BigInt(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^0x[0-9a-fA-F]+$/i.test(trimmed) || /^-?\d+$/.test(trimmed)) return BigInt(trimmed);
  }
  throw new Error("Expected an integer.");
}

function parseHexBytes(value: unknown, label: string): Uint8Array {
  if (typeof value !== "string") throw new Error(`${label} is not hex.`);
  const body = value.trim().replace(/^0x/i, "");
  if (body.length === 0) return new Uint8Array();
  if (!/^[0-9a-fA-F]+$/.test(body) || body.length % 2 !== 0)
    throw new Error(`${label} is not hex.`);
  return hexToBytes(body);
}

function encodeField(type: string, value: unknown, types: TypeMap): Uint8Array {
  const array = type.match(/^(.*)\[(\d*)\]$/);
  if (array) {
    if (!Array.isArray(value)) throw new Error(`${type} is not an array.`);
    const expected = array[2] ? Number(array[2]) : null;
    if (expected != null && value.length !== expected)
      throw new Error(`${type} has the wrong length.`);
    const parts = value.map((item) => encodeField(array[1]!, item, types));
    return keccak_256(parts.length === 0 ? new Uint8Array() : concatBytes(...parts));
  }
  if (types[type]) {
    return hashStruct(type, asRecord(value, type), types);
  }
  if (type === "string") {
    if (typeof value !== "string") throw new Error("string is not text.");
    return keccak_256(utf8ToBytes(value));
  }
  if (type === "bytes") return keccak_256(parseHexBytes(value, "bytes"));
  const bytes = type.match(/^bytes(\d+)$/);
  if (bytes) {
    const width = Number(bytes[1]);
    const raw = parseHexBytes(value, type);
    if (raw.length !== width) throw new Error(`${type} is not ${width} bytes.`);
    const out = new Uint8Array(32);
    out.set(raw, 0);
    return out;
  }
  if (type === "bool") {
    if (value === true || value === 1 || value === "1" || value === "true") return wordUint(1n);
    if (value === false || value === 0 || value === "0" || value === "false") return wordUint(0n);
    throw new Error("bool is not true or false.");
  }
  if (type === "address") {
    if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
      throw new Error("address is not 20 bytes.");
    }
    const out = new Uint8Array(32);
    out.set(hexToBytes(value.slice(2)), 12);
    return out;
  }
  const integer = type.match(/^(u?)int(\d*)$/);
  if (integer) {
    const bits = integer[2] ? Number(integer[2]) : 256;
    return integer[1] === "u" ? wordUint(asBigint(value), bits) : wordInt(asBigint(value), bits);
  }
  throw new Error(`Unsupported type ${type}.`);
}

function encodeData(
  primaryType: string,
  data: Record<string, unknown>,
  types: TypeMap,
): Uint8Array {
  const fields = types[primaryType];
  if (!fields) throw new Error(`No type definition specified: ${primaryType}.`);
  let encoded = keccak_256(utf8ToBytes(encodeType(primaryType, types)));
  for (const field of fields) {
    if (data[field.name] == null) throw new Error(`Missing ${primaryType}.${field.name}.`);
    encoded = concatBytes(encoded, encodeField(field.type, data[field.name], types));
  }
  return encoded;
}

function hashStruct(
  primaryType: string,
  data: Record<string, unknown>,
  types: TypeMap,
): Uint8Array {
  return keccak_256(encodeData(primaryType, data, types));
}

function typedDigest(typedJson: string, expectedChainId?: number | bigint): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(typedJson);
  } catch {
    throw new Error("The typed data is not JSON.");
  }
  const body = asRecord(parsed, "The typed data");
  if (typeof body.primaryType !== "string" || body.primaryType.length === 0) {
    throw new Error("The typed data has no primaryType.");
  }
  const domain = asRecord(body.domain, "domain");
  if (domain.chainId != null && expectedChainId != null) {
    const domainChainId = asBigint(domain.chainId);
    const activeChainId = BigInt(expectedChainId);
    if (domainChainId !== activeChainId) {
      throw new Error(
        `EIP-712 domain.chainId (${domainChainId}) does not match active chain ID (${activeChainId}).`,
      );
    }
  }
  const message = asRecord(body.message, "message");
  const types = withDomain(readTypes(body.types), domain);
  if (!types[body.primaryType])
    throw new Error(`No type definition specified: ${body.primaryType}.`);
  return keccak_256(
    concatBytes(
      new Uint8Array([0x19, 0x01]),
      hashStruct("EIP712Domain", domain, types),
      hashStruct(body.primaryType, message, types),
    ),
  );
}

export function signTypedV4(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  typedJson: string,
  expectedChainId?: number | bigint,
): string {
  if (!isEvmRecord(record)) throw new Error("signTypedData_v4 is only for an EVM wallet.");
  const activeChainId = expectedChainId ?? (record.chainId || 1);
  const digest = typedDigest(typedJson, activeChainId);
  const key = spendKey(mnemonic, keyring, record);
  try {
    return signDigest(digest, key);
  } finally {
    key.fill(0);
  }
}

export const signTypedV3 = signTypedV4;

export function signSolanaMessage(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  message: Uint8Array,
): Uint8Array {
  if (record.chain !== "sol") throw new Error("This signature is only for a Solana wallet.");
  const key = spendKey(mnemonic, keyring, record);
  try {
    return ed25519.sign(message, key);
  } finally {
    key.fill(0);
  }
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

export type ParsedSolanaTransaction = {
  version: "legacy" | "v0";
  sigCount: number;
  sigOffset: number;
  numRequiredSignatures: number;
  message: Uint8Array;
  feePayer: string;
  signerKeys: string[];
  accountCount: number;
};

/** Parses both Solana legacy transactions and v0 Versioned Transactions (leading 0x80 version bit). */
export function parseSolanaTransaction(raw: Uint8Array): ParsedSolanaTransaction {
  if (!(raw instanceof Uint8Array) || raw.length < 68) {
    throw new Error("The Solana transaction is truncated.");
  }
  const [sigCount, sigOffset] = readCompactU16(raw, 0);
  if (sigCount < 1 || sigOffset + sigCount * 64 >= raw.length) {
    throw new Error("The transaction has no signature slot.");
  }
  const message = raw.subarray(sigOffset + sigCount * 64);
  const hasVersionBit = (message[0]! & 0x80) !== 0;
  let version: "legacy" | "v0" = "legacy";
  let headerOffset = 0;
  if (hasVersionBit) {
    const versionByte = message[0]! & 0x7f;
    if (versionByte !== 0) {
      throw new Error(`Unsupported Solana transaction version (${versionByte}).`);
    }
    version = "v0";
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
  const signerKeys: string[] = [];
  for (let i = 0; i < numRequiredSignatures; i += 1) {
    signerKeys.push(base58.encode(message.subarray(keysAt + i * 32, keysAt + (i + 1) * 32)));
  }
  const feePayer = signerKeys[0]!;
  return { version, sigCount, sigOffset, numRequiredSignatures, message, feePayer, signerKeys, accountCount };
}

/**
 * Signs a Solana legacy or v0 transaction. Searches ALL `numRequiredSignatures` static signer keys
 * so partial-signed / relayer-paid transactions (where our wallet is signer index 1, 2, etc.) sign
 * cleanly into their exact slot while preserving other signatures.
 */
export function signSolanaTransaction(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  raw: Uint8Array,
): Uint8Array {
  if (record.chain !== "sol") throw new Error("This signature is only for a Solana wallet.");
  const parsed = parseSolanaTransaction(raw);
  const signerIndex = parsed.signerKeys.findIndex((addr) => addr === record.address);
  if (signerIndex < 0) {
    throw new Error("This transaction does not require a signature from the Solana address on this phone.");
  }
  const key = spendKey(mnemonic, keyring, record);
  try {
    const signature = ed25519.sign(parsed.message, key);
    const out = raw.slice();
    out.set(signature, parsed.sigOffset + signerIndex * 64);
    return out;
  } finally {
    key.fill(0);
  }
}

function parseOptionalHexQuantity(value: string | undefined, label: string): bigint | undefined {
  if (value == null) return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "0x" || trimmed === "0X") return 0n;
  if (/^0x[0-9a-fA-F]+$/i.test(trimmed)) return BigInt(trimmed);
  if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
  throw new Error(`${label} is not a valid hex quantity.`);
}

function callGasFallback(data: Uint8Array, isDeploy: boolean): bigint {
  if (data.length === 0 && !isDeploy) return 21_000n;
  let gas = isDeploy ? 53_000n : 21_000n;
  for (const byte of data) gas += byte === 0 ? 4n : 16n;
  return gas + 100_000n;
}

async function rpcFirst(urls: string[], method: string, params: unknown[]): Promise<unknown> {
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
      if (json.error) throw new Error(json.error.message || `${method} failed.`);
      return json.result;
    } catch (err) {
      last = err instanceof Error ? err.message : last;
    }
  }
  throw new Error(last);
}

/**
 * Signs an EVM transaction (EIP-1559 or legacy) for any active chainId.
 * - Uses `eth_estimateGas` + 20% safety buffer when `tx.gas` / `tx.gasLimit` is omitted
 * - Honors `tx.gas`, `maxFeePerGas`, `maxPriorityFeePerGas`, `gasPrice`, `nonce`, `chainId`
 * - Handles `value: "0x"` / omitted value and contract deployments (`!tx.to`)
 */
export async function signEthTransaction(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  tx: EthTxInput,
): Promise<SignedEthTxResult> {
  if (!isEvmRecord(record)) throw new Error("signEthTransaction requires an EVM wallet.");
  const targetChain = resolveTargetEvmChain(record, tx.chainId);
  if (!targetChain.chainId) throw new Error("Target chain has no numeric EVM chainId.");
  const urls = endpointsFor(targetChain);

  const isDeploy = tx.to == null || tx.to.trim() === "" || tx.to.trim() === "0x";
  if (!isDeploy && !/^0x[0-9a-fA-F]{40}$/.test(tx.to!.trim())) {
    throw new Error("The destination is not an Ethereum address.");
  }
  const toBytes = isDeploy ? new Uint8Array() : hexToBytes(tx.to!.trim().slice(2));
  const value = parseOptionalHexQuantity(tx.value, "value") ?? 0n;
  const data =
    tx.data == null || tx.data === "" || /^0x$/i.test(tx.data)
      ? new Uint8Array()
      : parseHexBytes(tx.data, "data");

  const privateKey = spendKey(mnemonic, keyring, record);
  try {
    const from = evmAddress(privateKey);
    const explicitNonce = parseOptionalHexQuantity(tx.nonce, "nonce");
    const nonce = explicitNonce !== undefined ? explicitNonce : await nextNonce(targetChain, from);

    const explicitGas = parseOptionalHexQuantity(tx.gas ?? tx.gasLimit, "gas");
    let gasLimit: bigint;
    if (explicitGas !== undefined && explicitGas > 0n) {
      gasLimit = explicitGas;
    } else {
      const estimateObj: Record<string, string> = {
        from,
        value: `0x${value.toString(16)}`,
      };
      if (!isDeploy) estimateObj.to = tx.to!.trim();
      if (data.length > 0) estimateObj.data = `0x${bytesToHex(data)}`;
      try {
        const estimatedHex = await rpcFirst(urls, "eth_estimateGas", [estimateObj]);
        const est = BigInt(String(estimatedHex));
        if (est >= 21_000n && est <= 30_000_000n) {
          gasLimit = (est * 120n) / 100n;
          if (gasLimit < 21_000n) gasLimit = 21_000n;
        } else {
          gasLimit = callGasFallback(data, isDeploy);
        }
      } catch {
        gasLimit = callGasFallback(data, isDeploy);
      }
    }

    const explicitMaxFee = parseOptionalHexQuantity(tx.maxFeePerGas, "maxFeePerGas");
    const explicitTip = parseOptionalHexQuantity(tx.maxPriorityFeePerGas, "maxPriorityFeePerGas");
    const explicitGasPrice = parseOptionalHexQuantity(tx.gasPrice, "gasPrice");

    // Legacy path ONLY if caller explicitly passed gasPrice without EIP-1559 fee fields
    if (explicitGasPrice !== undefined && explicitMaxFee === undefined && explicitTip === undefined) {
      assertSafeGasPrice(explicitGasPrice, "gas price");
      const signed = signLegacy({
        chainId: targetChain.chainId,
        nonce,
        gasPrice: explicitGasPrice,
        gasLimit,
        to: toBytes,
        value,
        data,
        privateKey,
      });
      return { raw: signed.raw, hash: signed.hash, chainId: targetChain.chainId, nonce, gasLimit, gasPrice: explicitGasPrice };
    }

    let maxFeePerGas = explicitMaxFee;
    let maxPriorityFeePerGas = explicitTip;
    if (maxFeePerGas === undefined || maxPriorityFeePerGas === undefined) {
      const live = await readGas(targetChain).catch(() => null);
      const paceQuote = live?.[tx.pace ?? "normal"];
      if (paceQuote) {
        if (maxPriorityFeePerGas === undefined) maxPriorityFeePerGas = paceQuote.maxPriorityFeePerGas;
        if (maxFeePerGas === undefined) maxFeePerGas = paceQuote.maxFeePerGas;
      }
    }

    if (maxFeePerGas !== undefined && maxPriorityFeePerGas !== undefined) {
      if (maxFeePerGas < maxPriorityFeePerGas) maxFeePerGas = maxPriorityFeePerGas;
      assertSafeGasPrice(maxFeePerGas, "max fee per gas");
      assertSafeGasPrice(maxPriorityFeePerGas, "priority fee per gas");
      const signed = signEip1559({
        chainId: targetChain.chainId,
        nonce,
        maxPriorityFeePerGas,
        maxFeePerGas,
        gasLimit,
        to: toBytes,
        value,
        data,
        privateKey,
      });
      return {
        raw: signed.raw,
        hash: signed.hash,
        chainId: targetChain.chainId,
        nonce,
        gasLimit,
        maxFeePerGas,
        maxPriorityFeePerGas,
      };
    }

    // Fallback to legacy gas price when network doesn't support eth_feeHistory
    const gasPrice = await resolveLegacyGasPrice(urls);
    const signed = signLegacy({
      chainId: targetChain.chainId,
      nonce,
      gasPrice,
      gasLimit,
      to: toBytes,
      value,
      data,
      privateKey,
    });
    return { raw: signed.raw, hash: signed.hash, chainId: targetChain.chainId, nonce, gasLimit, gasPrice };
  } finally {
    privateKey.fill(0);
  }
}

export async function sendEth(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  tx: EthTxInput,
): Promise<string> {
  const signed = await signEthTransaction(mnemonic, keyring, record, tx);
  const targetChain = resolveTargetEvmChain(record, tx.chainId);
  const urls = endpointsFor(targetChain);
  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [signed.raw] }),
      });
      if (!response.ok) throw new Error(`${url} returned ${response.status}.`);
      const json = (await response.json()) as { result?: string; error?: { message?: string } };
      if (json.error || !json.result) throw new Error(json.error?.message || "RPC rejected transaction.");
      return json.result;
    }),
  );
  const accepted = results.find((item) => item.status === "fulfilled");
  if (!accepted || accepted.status !== "fulfilled") {
    const firstErr = results.find((item) => item.status === "rejected");
    const msg = firstErr && firstErr.status === "rejected" ? String(firstErr.reason?.message ?? "") : "";
    throw new Error(msg || "Every endpoint refused the transaction.");
  }
  return signed.hash;
}

export async function sendSol(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  to: string,
  lamports: bigint,
): Promise<string> {
  if (record.chain !== "sol") throw new Error("sendSol requires a Solana wallet.");
  const key = spendKey(mnemonic, keyring, record);
  try {
    const signature = await transferSolana(mnemonic, keyring, record, to, lamports);
    if (!signature || signature === "No Solana fee.") {
      throw new Error("transferSolana did not return a signature.");
    }
    return signature;
  } finally {
    key.fill(0);
  }
}

export type { ChainId };

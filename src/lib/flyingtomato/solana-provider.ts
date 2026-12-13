import { base58 } from "@scure/base";
import { endpointsFor } from "./chains";
import { bytesToB64 } from "./crypto";

export type SolanaApprove = (request: { method: string; params?: unknown }) => Promise<unknown>;

export type SolanaPublicKey = {
  toBytes(): Uint8Array;
  toString(): string;
  toBase58(): string;
  equals(other: SolanaPublicKey | string): boolean;
};

export type SolanaConnectOptions = {
  onlyIfTrusted?: boolean;
};

export type SolanaSendOptions = {
  skipPreflight?: boolean;
  preflightCommitment?: "processed" | "confirmed" | "finalized";
  maxRetries?: number;
  minContextSlot?: number;
};

export type WireTx =
  | Uint8Array
  | {
      serialize(config?: { requireAllSignatures?: boolean; verifySignatures?: boolean }): Uint8Array;
      addSignature?(pubkey: unknown, signature: Uint8Array): void;
      signatures?: unknown[];
      version?: "legacy" | 0;
    };

export type SignedTx = {
  serialize(): Uint8Array;
  version: "legacy" | 0;
  signatures: Uint8Array[];
};

export type SolanaEventName = "connect" | "disconnect" | "accountChanged";

type Listener = (...args: any[]) => void;

export type SolanaProvider = {
  readonly isPhantom: true;
  readonly isFlyingTomato: true;
  readonly isConnected: boolean;
  readonly publicKey: SolanaPublicKey | null;
  connect(options?: SolanaConnectOptions): Promise<{ publicKey: SolanaPublicKey }>;
  disconnect(): Promise<void>;
  signMessage(message: Uint8Array, display?: "utf8" | "hex"): Promise<{ signature: Uint8Array; publicKey: SolanaPublicKey | null }>;
  signTransaction<T extends WireTx>(tx: T): Promise<SignedTx>;
  signAllTransactions<T extends WireTx>(txs: T[]): Promise<SignedTx[]>;
  signAndSendTransaction(tx: WireTx, sendOptions?: SolanaSendOptions): Promise<{ signature: string; publicKey: SolanaPublicKey | null }>;
  on(event: SolanaEventName, handler: Listener): void;
  once(event: SolanaEventName, handler: Listener): void;
  addListener(event: SolanaEventName, handler: Listener): void;
  removeListener(event: SolanaEventName, handler: Listener): void;
  off(event: SolanaEventName, handler: Listener): void;
  setAccount(address: string | null): void;
};

function requireText(value: unknown, message: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(message);
  return value;
}

function txBytes(tx: WireTx): Uint8Array {
  if (tx instanceof Uint8Array) return tx;
  try {
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
  } catch {
    return tx.serialize();
  }
}

function readCompactU16(raw: Uint8Array, offset: number): [number, number] {
  let length = 0;
  let shift = 0;
  let at = offset;
  while (at < raw.length && shift <= 14) {
    const byte = raw[at]!;
    at += 1;
    length |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [length, at];
    shift += 7;
  }
  return [0, at];
}

function detectVersion(raw: Uint8Array): "legacy" | 0 {
  if (raw.length < 66) return "legacy";
  const [length, at] = readCompactU16(raw, 0);
  const messageStart = at + length * 64;
  if (messageStart < raw.length && (raw[messageStart]! & 0x80) !== 0) return 0;
  return "legacy";
}

function extractSignatures(raw: Uint8Array): Uint8Array[] {
  const [count, offset] = readCompactU16(raw, 0);
  const sigs: Uint8Array[] = [];
  for (let i = 0; i < count; i += 1) {
    const start = offset + i * 64;
    if (start + 64 <= raw.length) sigs.push(raw.slice(start, start + 64));
  }
  return sigs;
}

function wrapSignedTx(original: WireTx, signedBytes: Uint8Array, activePublicKey: SolanaPublicKey | null): SignedTx {
  const version = detectVersion(signedBytes);
  const signatures = extractSignatures(signedBytes);

  // If the dApp passed a mutable @solana/web3.js Transaction with addSignature(), attach our signature cleanly.
  if (!(original instanceof Uint8Array) && typeof original.addSignature === "function" && activePublicKey && signatures[0]) {
    try {
      const nonZero = signatures.find((sig) => sig.some((b) => b !== 0));
      if (nonZero) original.addSignature(activePublicKey, nonZero);
    } catch {
      // Ignore if Transaction uses a custom PublicKey class; serialized bytes below remain authoritative.
    }
  }

  return {
    version,
    signatures,
    serialize(): Uint8Array {
      return signedBytes.slice();
    },
  };
}

export function publicKeyOf(address: string): SolanaPublicKey {
  const bytes = base58.decode(address);
  return {
    toBytes(): Uint8Array {
      return bytes.slice();
    },
    toString(): string {
      return address;
    },
    toBase58(): string {
      return address;
    },
    equals(other: SolanaPublicKey | string): boolean {
      const target = typeof other === "string" ? other : other.toBase58();
      return target === address;
    },
  };
}

/**
 * Broadcasts a signed Solana transaction using base64 encoding (modern RPC standard,
 * not deprecated base58) with sendOptions forwarding and automatic failover across endpoints.
 */
export async function broadcastSolanaRaw(
  signed: Uint8Array,
  sendOptions?: SolanaSendOptions,
): Promise<string> {
  const urls = endpointsFor("sol");
  const encoded = bytesToB64(signed);
  const rpcOptions: Record<string, unknown> = { encoding: "base64" };
  if (sendOptions?.skipPreflight !== undefined) rpcOptions.skipPreflight = sendOptions.skipPreflight;
  if (sendOptions?.preflightCommitment) rpcOptions.preflightCommitment = sendOptions.preflightCommitment;
  if (sendOptions?.maxRetries !== undefined) rpcOptions.maxRetries = sendOptions.maxRetries;
  if (sendOptions?.minContextSlot !== undefined) rpcOptions.minContextSlot = sendOptions.minContextSlot;

  let lastError = "Solana did not accept the transaction.";
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "sendTransaction",
          params: [encoded, rpcOptions],
        }),
      });
      if (!response.ok) {
        lastError = `Solana RPC failed with HTTP ${response.status}.`;
        continue;
      }
      const body = (await response.json()) as { result?: string; error?: { message?: string } };
      if (body.result && typeof body.result === "string") return body.result;
      lastError = body.error?.message || lastError;
    } catch (err) {
      lastError = err instanceof Error ? err.message : lastError;
    }
  }
  throw new Error(lastError);
}

export function createSolanaProvider(approve: SolanaApprove): SolanaProvider {
  let publicKey: SolanaPublicKey | null = null;
  let isConnected = false;
  const listeners = new Map<SolanaEventName, Listener[]>();

  function on(event: SolanaEventName, handler: Listener) {
    const list = listeners.get(event) ?? [];
    list.push(handler);
    listeners.set(event, list);
  }

  function once(event: SolanaEventName, handler: Listener) {
    const wrapped: Listener = (...args: unknown[]) => {
      off(event, wrapped);
      handler(...args);
    };
    on(event, wrapped);
  }

  function off(event: SolanaEventName, handler: Listener) {
    const list = listeners.get(event);
    if (!list) return;
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }

  function emit(event: SolanaEventName, ...args: unknown[]) {
    const list = listeners.get(event);
    if (!list) return;
    for (const handler of [...list]) handler(...args);
  }

  async function connect(options?: SolanaConnectOptions) {
    const address = requireText(
      await approve({
        method: "connect",
        params: { onlyIfTrusted: Boolean(options?.onlyIfTrusted) },
      }),
      "Flying Tomato did not return a Solana address.",
    );
    const key = publicKeyOf(address);
    publicKey = key;
    isConnected = true;
    emit("connect", key);
    return { publicKey: key };
  }

  async function disconnect() {
    const wasConnected = isConnected || publicKey !== null;
    publicKey = null;
    isConnected = false;
    if (wasConnected) emit("disconnect");
  }

  async function signMessage(message: Uint8Array, display: "utf8" | "hex" = "utf8") {
    const encoded = requireText(
      await approve({
        method: "signMessage",
        params: { message: base58.encode(message), display },
      }),
      "Flying Tomato did not return a signature.",
    );
    return { signature: base58.decode(encoded), publicKey };
  }

  async function signTransaction<T extends WireTx>(tx: T): Promise<SignedTx> {
    const raw = txBytes(tx);
    const encoded = requireText(
      await approve({
        method: "signTransaction",
        params: { tx: base58.encode(raw), version: detectVersion(raw) },
      }),
      "Flying Tomato did not return a transaction.",
    );
    return wrapSignedTx(tx, base58.decode(encoded), publicKey);
  }

  async function signAllTransactions<T extends WireTx>(txs: T[]): Promise<SignedTx[]> {
    if (!Array.isArray(txs) || txs.length === 0) return [];
    const serialized = txs.map((tx) => {
      const raw = txBytes(tx);
      return { raw, encoded: base58.encode(raw), version: detectVersion(raw) };
    });
    const result = await approve({
      method: "signAllTransactions",
      params: {
        txs: serialized.map((item) => item.encoded),
        versions: serialized.map((item) => item.version),
      },
    });
    if (!Array.isArray(result) || result.length !== txs.length) {
      throw new Error("Flying Tomato did not return all signed transactions.");
    }
    return result.map((encoded, index) => {
      const text = requireText(encoded, "Flying Tomato returned an invalid signed transaction.");
      return wrapSignedTx(txs[index]!, base58.decode(text), publicKey);
    });
  }

  async function signAndSendTransaction(tx: WireTx, sendOptions?: SolanaSendOptions) {
    const raw = txBytes(tx);
    const signature = requireText(
      await approve({
        method: "signAndSendTransaction",
        params: {
          tx: base58.encode(raw),
          version: detectVersion(raw),
          ...(sendOptions ? { sendOptions } : {}),
        },
      }),
      "Flying Tomato did not return a signature.",
    );
    return { signature, publicKey };
  }

  function setAccount(address: string | null) {
    if (!address) {
      const wasConnected = isConnected || publicKey !== null;
      publicKey = null;
      isConnected = false;
      if (wasConnected) {
        emit("accountChanged", null);
        emit("disconnect");
      }
      return;
    }
    const next = publicKeyOf(address);
    const changed = publicKey?.toBase58() !== address;
    publicKey = next;
    isConnected = true;
    if (changed) emit("accountChanged", next);
  }

  return {
    isPhantom: true as const,
    isFlyingTomato: true as const,
    get isConnected() {
      return isConnected;
    },
    get publicKey() {
      return publicKey;
    },
    connect,
    disconnect,
    signMessage,
    signTransaction,
    signAllTransactions,
    signAndSendTransaction,
    on,
    once,
    addListener: on,
    removeListener: off,
    off,
    setAccount,
  };
}

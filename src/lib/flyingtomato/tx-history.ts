import { hexToBytes } from "@noble/hashes/utils.js";
import { chainById, chainByNumericId, endpointsFor, type ChainId } from "./chains";
import { assertSafeGasPrice, readGas, signEip1559, spendKey, type WalletRecord } from "./wallets";

export type TxStatus = "pending" | "confirmed" | "failed" | "replaced" | "cancelled";

export type TxRecord = {
  id: string;
  hash: string;
  chain: ChainId | string;
  chainId?: number;
  kind: "evm" | "sol";
  from: string;
  to: string;
  value: string;
  symbol: string;
  method?: string;
  nonce?: number;
  maxFeePerGas?: string;
  maxPriorityFeePerGas?: string;
  gasLimit?: string;
  data?: string;
  rawValueWei?: string;
  status: TxStatus;
  createdAt: number;
  confirmedAt?: number;
  replacedBy?: string;
  origin?: string;
};

const HISTORY_KEY = "tomato.tx.history.v1";
const MAX_ENTRIES = 200;

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function writeAll(items: TxRecord[]) {
  const store = storage();
  if (!store) return;
  store.setItem(HISTORY_KEY, JSON.stringify(items.slice(0, MAX_ENTRIES)));
}

export function readTxHistory(filter?: { chain?: string; address?: string }): TxRecord[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(HISTORY_KEY) || "[]") as TxRecord[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => {
      if (!item || typeof item.hash !== "string") return false;
      if (filter?.chain && item.chain !== filter.chain) return false;
      if (filter?.address && item.from.toLowerCase() !== filter.address.toLowerCase()) return false;
      return true;
    });
  } catch {
    return [];
  }
}

export function recordTx(
  entry: Omit<TxRecord, "id" | "createdAt" | "status"> & { status?: TxStatus; createdAt?: number },
): TxRecord {
  const next: TxRecord = {
    ...entry,
    id: `${entry.chain}:${entry.hash}`,
    status: entry.status ?? "pending",
    createdAt: entry.createdAt ?? Date.now(),
  };
  const all = readTxHistory().filter((item) => item.hash.toLowerCase() !== next.hash.toLowerCase());
  all.unshift(next);
  writeAll(all);
  return next;
}

export function updateTxStatus(
  hash: string,
  patch: Partial<Pick<TxRecord, "status" | "confirmedAt" | "replacedBy">>,
): TxRecord | null {
  const all = readTxHistory();
  let updated: TxRecord | null = null;
  const next = all.map((item) => {
    if (item.hash.toLowerCase() !== hash.toLowerCase()) return item;
    updated = { ...item, ...patch };
    return updated;
  });
  if (updated) writeAll(next);
  return updated;
}

export function clearTxHistory(): void {
  const store = storage();
  if (!store) return;
  store.removeItem(HISTORY_KEY);
}

export async function pollTxReceipt(tx: TxRecord): Promise<TxStatus> {
  if (tx.status !== "pending") return tx.status;
  if (tx.kind === "evm") {
    const urls = tx.chainId != null ? endpointsFor(tx.chainId) : endpointsFor(tx.chain);
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [tx.hash] }),
        });
        if (!response.ok) continue;
        const json = (await response.json()) as { result?: { status?: string } | null };
        if (json.result && typeof json.result.status === "string") {
          const status: TxStatus = json.result.status === "0x1" ? "confirmed" : "failed";
          updateTxStatus(tx.hash, { status, confirmedAt: Date.now() });
          return status;
        }
      } catch {
        // try next endpoint
      }
    }
    return "pending";
  }

  // Solana receipt check via getSignatureStatuses
  const urls = endpointsFor("sol");
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getSignatureStatuses",
          params: [[tx.hash], { searchTransactionHistory: true }],
        }),
      });
      if (!response.ok) continue;
      const json = (await response.json()) as {
        result?: {
          value?: Array<{ err?: unknown; confirmationStatus?: string } | null>;
        };
      };
      const entry = json.result?.value?.[0];
      if (!entry) continue;
      if (entry.err) {
        updateTxStatus(tx.hash, { status: "failed", confirmedAt: Date.now() });
        return "failed";
      }
      if (entry.confirmationStatus === "confirmed" || entry.confirmationStatus === "finalized") {
        updateTxStatus(tx.hash, { status: "confirmed", confirmedAt: Date.now() });
        return "confirmed";
      }
    } catch {
      // try next endpoint
    }
  }
  return "pending";
}

export async function pollPendingTxs(): Promise<TxRecord[]> {
  const pending = readTxHistory().filter((item) => item.status === "pending");
  await Promise.all(pending.map((tx) => pollTxReceipt(tx).catch(() => tx.status)));
  return readTxHistory();
}

function parseBigintOrZero(raw?: string): bigint {
  if (!raw) return 0n;
  try {
    return BigInt(raw);
  } catch {
    return 0n;
  }
}

async function broadcastRbf(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  original: TxRecord,
  mode: "speedup" | "cancel",
  bumpBps = 12000,
): Promise<TxRecord> {
  if (original.kind !== "evm") throw new Error("RBF speed-up/cancel is only supported for EVM transactions.");
  if (original.nonce == null) throw new Error("Cannot replace transaction without a recorded nonce.");
  const effectiveBump = BigInt(Math.max(11500, bumpBps));
  const chainInfo =
    original.chainId != null ? chainByNumericId(original.chainId) : chainById(original.chain);
  if (!chainInfo || !chainInfo.chainId) throw new Error("Unknown EVM chain for replacement.");
  const urls = endpointsFor(chainInfo);

  const liveGas = await readGas(chainInfo).catch(() => null);
  const prevMax = parseBigintOrZero(original.maxFeePerGas);
  const prevTip = parseBigintOrZero(original.maxPriorityFeePerGas);
  const bumpedMax = prevMax > 0n ? (prevMax * effectiveBump) / 10000n + 1n : 0n;
  const bumpedTip = prevTip > 0n ? (prevTip * effectiveBump) / 10000n + 1n : 0n;

  const maxPriorityFeePerGas =
    liveGas && liveGas.fast.maxPriorityFeePerGas > bumpedTip ? liveGas.fast.maxPriorityFeePerGas : bumpedTip || 2_000_000_000n;
  const maxFeePerGas =
    liveGas && liveGas.fast.maxFeePerGas > bumpedMax
      ? liveGas.fast.maxFeePerGas
      : bumpedMax > maxPriorityFeePerGas
        ? bumpedMax
        : maxPriorityFeePerGas + 1_000_000_000n;

  assertSafeGasPrice(maxFeePerGas, "replacement max fee per gas");
  assertSafeGasPrice(maxPriorityFeePerGas, "replacement priority fee per gas");

  const isCancel = mode === "cancel";
  const toAddr = isCancel ? record.address : original.to;
  const toBytes = toAddr && toAddr !== "0x" ? hexToBytes(toAddr.replace(/^0x/i, "")) : new Uint8Array();
  const value = isCancel ? 0n : parseBigintOrZero(original.rawValueWei);
  const data = isCancel || !original.data || original.data === "0x" ? new Uint8Array() : hexToBytes(original.data.replace(/^0x/i, ""));
  const gasLimit = isCancel ? 21_000n : parseBigintOrZero(original.gasLimit) || 100_000n;

  const privateKey = spendKey(mnemonic, keyring, record);
  try {
    const signed = signEip1559({
      chainId: chainInfo.chainId,
      nonce: BigInt(original.nonce),
      maxPriorityFeePerGas,
      maxFeePerGas,
      gasLimit,
      to: toBytes,
      value,
      data,
      privateKey,
    });
    const results = await Promise.allSettled(
      urls.map(async (url) => {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [signed.raw] }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = (await res.json()) as { result?: string; error?: { message?: string } };
        if (json.error || !json.result) throw new Error(json.error?.message || "RPC rejected replacement.");
        return json.result;
      }),
    );
    const ok = results.some((r) => r.status === "fulfilled");
    if (!ok) {
      const firstErr = results.find((r) => r.status === "rejected");
      const msg = firstErr && firstErr.status === "rejected" ? String(firstErr.reason?.message ?? "") : "";
      throw new Error(msg || "Every RPC endpoint rejected the RBF replacement transaction.");
    }

    updateTxStatus(original.hash, {
      status: isCancel ? "cancelled" : "replaced",
      replacedBy: signed.hash,
    });
    return recordTx({
      hash: signed.hash,
      chain: original.chain,
      chainId: chainInfo.chainId,
      kind: "evm",
      from: record.address,
      to: toAddr,
      value: isCancel ? `0 ${original.symbol} (cancel)` : `${original.value} (speed-up)`,
      symbol: original.symbol,
      method: isCancel ? "rbf_cancel" : "rbf_speedup",
      nonce: original.nonce,
      maxFeePerGas: maxFeePerGas.toString(),
      maxPriorityFeePerGas: maxPriorityFeePerGas.toString(),
      gasLimit: gasLimit.toString(),
      data: isCancel ? "0x" : original.data,
      rawValueWei: value.toString(),
      origin: original.origin,
    });
  } finally {
    privateKey.fill(0);
  }
}

export function speedUpEthTx(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  original: TxRecord,
  bumpBps = 12000,
): Promise<TxRecord> {
  return broadcastRbf(mnemonic, keyring, record, original, "speedup", bumpBps);
}

export function cancelEthTx(
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
  original: TxRecord,
  bumpBps = 12000,
): Promise<TxRecord> {
  return broadcastRbf(mnemonic, keyring, record, original, "cancel", bumpBps);
}

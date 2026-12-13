import { useEffect, useState } from "react";
import { base58 } from "@scure/base";
import { hexToBytes } from "@noble/hashes/utils.js";
import { decodeCalldata, decodeSolanaTransaction, decodeTypedData } from "@/lib/flyingtomato/tx-decode";
import { decodePersonalMessage } from "@/lib/flyingtomato/web3-sign";
import type { Pace } from "@/lib/flyingtomato/wallets";
import { Button, Card } from "./ui";

export type Web3ApproveRequest = {
  method: string;
  detail: string;
  origin?: string;
  chain?: string;
  params?: unknown;
  queued?: number;
};

type DecodedSummary = {
  rows: { label: string; value: string; mono?: boolean; warn?: boolean }[];
  warning?: string;
  showPace?: boolean;
  fallback?: string;
};

function formatWeiToEth(rawValue?: string): string {
  if (!rawValue || rawValue === "0x" || rawValue === "0x0") return "0 ETH";
  try {
    const wei = BigInt(rawValue);
    const whole = wei / 10n ** 18n;
    const frac = (wei % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "").slice(0, 6);
    return `${frac ? `${whole}.${frac}` : whole.toString()} ETH`;
  } catch {
    return rawValue;
  }
}

function truncateText(text: string, max = 180): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function decodeSolBytes(encoded: string): Uint8Array {
  const clean = encoded.trim();
  if (/^0x([0-9a-fA-F]{2})+$/i.test(clean)) return hexToBytes(clean.slice(2));
  return base58.decode(clean);
}

function decodeRequest(request: Web3ApproveRequest): DecodedSummary {
  const name = request.method.trim().toLowerCase();
  const rows: DecodedSummary["rows"] = [];
  if (request.origin) rows.push({ label: "Origin", value: request.origin });
  if (request.chain) rows.push({ label: "Chain", value: request.chain });
  rows.push({ label: "Method", value: request.method, mono: true });

  const params = request.params;

  if (name === "eth_sendtransaction" || name === "eth_signtransaction") {
    const tx = (Array.isArray(params) ? params[0] : params) as
      | { to?: string; value?: string; data?: string; gas?: string; nonce?: string; maxFeePerGas?: string }
      | undefined;
    rows.push({
      label: "Recipient (to)",
      value: tx?.to && tx.to !== "0x" ? tx.to : "(Contract deployment)",
      mono: Boolean(tx?.to),
      warn: !tx?.to,
    });
    rows.push({ label: "Value", value: formatWeiToEth(tx?.value) });
    if (tx?.gas) rows.push({ label: "Gas limit", value: `${BigInt(tx.gas).toString()} units` });
    if (tx?.nonce) rows.push({ label: "Nonce", value: BigInt(tx.nonce).toString() });

    let warning: string | undefined;
    if (tx?.data && tx.data !== "0x" && tx.data.length > 2) {
      const decoded = decodeCalldata(tx.data);
      if (decoded) {
        warning = decoded.warning;
        rows.push({ label: "Decoded call", value: decoded.summary, warn: decoded.risk === "high" });
        for (const field of decoded.fields) {
          rows.push({ label: field.label, value: field.value, mono: field.mono, warn: field.warn });
        }
      } else {
        const byteLen = Math.floor(tx.data.replace(/^0x/i, "").length / 2);
        rows.push({
          label: "Contract call",
          value: `Selector ${tx.data.slice(0, 10)} (${byteLen} bytes) · ${truncateText(tx.data, 66)}`,
          mono: true,
          warn: true,
        });
      }
    } else {
      rows.push({ label: "Calldata", value: "None (plain transfer)" });
    }
    return { rows, warning, showPace: true };
  }

  if (name === "personal_sign" || name === "eth_sign") {
    const list = Array.isArray(params) ? params.map(String) : [];
    const rawMsg =
      list.length >= 2 && /^0x[0-9a-fA-F]{40}$/.test(list[0]!) && !/^0x[0-9a-fA-F]{40}$/.test(list[1]!)
        ? list[1]!
        : list[0] ?? "";
    if (rawMsg) {
      try {
        const decoded = new TextDecoder().decode(decodePersonalMessage(rawMsg));
        rows.push({ label: "Message", value: truncateText(decoded, 240) });
      } catch {
        rows.push({ label: "Message (hex)", value: truncateText(rawMsg, 160), mono: true });
      }
    }
    return { rows };
  }

  if (name === "eth_signtypeddata_v4" || name === "eth_signtypeddata_v3") {
    const list = Array.isArray(params) ? params : [];
    const raw =
      list.find((item) => typeof item === "string" && item.includes("primaryType")) ??
      list.find((item) => item && typeof item === "object" && "primaryType" in item) ??
      list[1] ??
      list[0];
    try {
      const decoded = decodeTypedData(typeof raw === "string" ? raw : (raw as Record<string, unknown>));
      for (const field of decoded.fields) {
        rows.push({ label: field.label, value: field.value, mono: field.mono, warn: field.warn });
      }
      return { rows, warning: decoded.warning };
    } catch {
      return { rows, fallback: request.detail };
    }
  }

  if (name === "wallet_addethereumchain") {
    const spec = (Array.isArray(params) ? params[0] : params) as
      | { chainId?: string; chainName?: string; rpcUrls?: string[]; nativeCurrency?: { symbol?: string } }
      | undefined;
    if (spec?.chainName) rows.push({ label: "Network name", value: spec.chainName });
    if (spec?.chainId) {
      try {
        rows.push({ label: "Chain ID", value: `${BigInt(spec.chainId).toString()} (${spec.chainId})`, mono: true });
      } catch {
        rows.push({ label: "Chain ID", value: spec.chainId, mono: true });
      }
    }
    if (spec?.nativeCurrency?.symbol) rows.push({ label: "Currency", value: spec.nativeCurrency.symbol });
    if (spec?.rpcUrls?.[0]) rows.push({ label: "RPC URL", value: spec.rpcUrls[0], mono: true });
    return { rows };
  }

  if (name === "wallet_watchasset") {
    const obj = (Array.isArray(params) ? params[0] : params) as
      | { options?: { address?: string; symbol?: string; decimals?: number } }
      | undefined;
    if (obj?.options?.symbol) rows.push({ label: "Token symbol", value: obj.options.symbol });
    if (obj?.options?.address) rows.push({ label: "Token contract", value: obj.options.address, mono: true });
    if (obj?.options?.decimals != null) rows.push({ label: "Decimals", value: String(obj.options.decimals) });
    return { rows };
  }

  if (name === "signmessage") {
    const encoded = typeof params === "object" && params && "message" in params ? String((params as { message: unknown }).message) : "";
    if (encoded) {
      try {
        const decoded = new TextDecoder().decode(decodeSolBytes(encoded));
        rows.push({ label: "Solana message", value: truncateText(decoded, 240) });
      } catch {
        rows.push({ label: "Solana message", value: truncateText(encoded, 160), mono: true });
      }
    }
    return { rows };
  }

  if (name === "signalltransactions") {
    const txs =
      typeof params === "object" && params && "txs" in params && Array.isArray((params as { txs: unknown }).txs)
        ? ((params as { txs: unknown[] }).txs.map(String))
        : [];
    rows.push({ label: "Batch size", value: `${txs.length} Solana transaction${txs.length === 1 ? "" : "s"}` });
    let warning: string | undefined;
    txs.slice(0, 3).forEach((encoded, idx) => {
      try {
        const parsed = decodeSolanaTransaction(decodeSolBytes(encoded));
        rows.push({
          label: `Tx #${idx + 1} (${parsed.version})`,
          value: parsed.summary,
          warn: parsed.risk !== "low",
        });
        if (parsed.warning && !warning) warning = parsed.warning;
      } catch {
        rows.push({ label: `Tx #${idx + 1}`, value: truncateText(encoded, 80), mono: true, warn: true });
      }
    });
    if (txs.length > 3) rows.push({ label: "More", value: `+${txs.length - 3} additional transactions` });
    return { rows, warning };
  }

  if (name === "signtransaction" || name === "signandsendtransaction") {
    const encoded = typeof params === "object" && params && "tx" in params ? String((params as { tx: unknown }).tx) : "";
    if (encoded) {
      try {
        const parsed = decodeSolanaTransaction(decodeSolBytes(encoded));
        rows.push({ label: "Solana format", value: parsed.version === "v0" ? "Versioned (v0)" : "Legacy" });
        rows.push({ label: "Summary", value: parsed.summary });
        rows.push({ label: "Fee payer", value: parsed.feePayer, mono: true });
        rows.push({ label: "Signers / Accounts", value: `${parsed.numRequiredSignatures} signer(s) · ${parsed.accountCount} accounts` });
        if (parsed.programs.length) rows.push({ label: "Programs", value: parsed.programs.join(", ") });
        return { rows, warning: parsed.warning };
      } catch {
        rows.push({ label: "Transaction", value: truncateText(encoded, 120), mono: true, warn: true });
      }
    }
    return { rows };
  }

  return { rows, fallback: request.detail };
}

export function Web3Approve({
  request,
  onYes,
  onNo,
}: {
  request: Web3ApproveRequest | null;
  onYes: (opts?: { pace?: Pace }) => void;
  onNo: () => void;
}) {
  const [pace, setPace] = useState<Pace>("normal");

  useEffect(() => {
    setPace("normal");
  }, [request?.method, request?.detail]);

  if (!request) return null;
  const decoded = decodeRequest(request);
  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <p className="text-base text-fg">{asked(request.method)}</p>
        {request.queued && request.queued > 1 ? (
          <span className="rounded-full bg-bg px-2 py-0.5 text-[11px] text-muted">1 of {request.queued}</span>
        ) : null}
      </div>
      {decoded.warning ? (
        <div className="mt-2 rounded-xl border border-clay bg-clay/10 px-3 py-2 text-xs font-medium text-clay">
          {decoded.warning}
        </div>
      ) : null}
      <div className="mt-3 grid max-h-56 gap-1.5 overflow-auto rounded-xl bg-bg p-3 text-xs">
        {decoded.rows.map((row, index) => (
          <div key={`${row.label}-${index}`} className="grid gap-0.5">
            <span className="text-[11px] text-muted">{row.label}</span>
            <span
              className={`break-all leading-relaxed ${row.mono ? "font-mono text-[11px]" : ""} ${row.warn ? "text-clay" : "text-fg"}`}
            >
              {row.value}
            </span>
          </div>
        ))}
        {decoded.fallback?.trim() ? (
          <p className="mt-1 max-h-24 overflow-auto break-words font-mono text-[11px] leading-relaxed text-muted">
            {decoded.fallback}
          </p>
        ) : null}
      </div>
      {decoded.showPace ? (
        <div className="mt-3">
          <span className="text-[11px] text-muted">Gas speed</span>
          <div className="mt-1 grid grid-cols-3 gap-2">
            {(["slow", "normal", "fast"] as const).map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setPace(item)}
                className={`min-h-9 rounded-full px-2 text-xs capitalize ${pace === item ? "bg-fg text-bg" : "bg-raised text-fg"}`}
              >
                {item}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={() => onYes(decoded.showPace ? { pace } : undefined)}>Approve</Button>
        <Button variant="quiet" onClick={onNo}>
          Reject
        </Button>
      </div>
    </Card>
  );
}

function asked(method: string): string {
  const name = method.trim().toLowerCase();
  if (name === "wallet_addethereumchain") return "This site wants to add a custom EVM network.";
  if (name === "wallet_watchasset") return "This site wants to add a token to your wallet.";
  if (name.includes("typed")) return "This site wants you to sign structured EIP-712 typed data.";
  if (name === "personal_sign" || name === "eth_sign" || name === "sign" || (name.includes("sign") && !name.includes("transaction"))) {
    return "This site wants you to sign a message.";
  }
  if (
    name === "connect" ||
    name === "eth_requestaccounts" ||
    name === "wallet_requestpermissions" ||
    name.includes("requestaccounts") ||
    name.includes("permission")
  ) {
    return "This site wants to connect to your wallet address.";
  }
  if (name === "signalltransactions") return "This site wants you to sign a batch of Solana transactions.";
  if (
    name === "pay" ||
    name === "eth_sendtransaction" ||
    name === "eth_signtransaction" ||
    name === "wallet_sendcalls" ||
    name.includes("transaction") ||
    name.includes("sendcalls")
  ) {
    return "This site wants you to approve and send a transaction.";
  }
  return "This site is asking this phone to do something. Nothing happens until you tap Approve.";
}

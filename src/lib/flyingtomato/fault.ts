import { phraseMaterial } from "./vault";

const KEY = "flyingtomato.error.log.v1";
const METRICS_KEY = "flyingtomato.metrics.v1";
const MAX = 80;
const MAX_METRICS = 500;

type Row = { at: string; where: string; message: string; stack: string };

export type DiagnosticMetric = {
  at: string;
  subsystem: string;
  eventCode: string;
  outcome: string;
  durationMs?: number;
  metrics?: Record<string, number | string | boolean>;
};

const seen = new Set<string>();
let installed = false;

export function clip(value: string): string {
  let text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (phraseMaterial(text)) return "[withheld]";
  if (/FLYINGTOMATO-WALLET-DAT|FLYING-TOMATO-WALLET-DAT/i.test(text)) return "[withheld]";
  const words = text.split(" ").filter(Boolean);
  if (words.length >= 12 && words.every((word) => /^[a-z]+$/.test(word))) return "[withheld]";
  text = text.replace(/\b(?:0x)?[0-9a-fA-F]{64,}\b/g, "[hex-redacted]");
  text = text.replace(/\b0x[0-9a-fA-F]{40}\b/g, "[addr-redacted]");
  text = text.replace(/\bbc1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{25,87}\b/gi, "[addr-redacted]");
  return text.slice(0, 700);
}

function read(): Row[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || "[]") as Row[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function faultText(): string {
  const rows = read();
  if (!rows.length) return "Flying Tomato error log\nNo errors recorded.\n";
  return ["Flying Tomato error log", ...rows.map((row) => `${row.at}  ${row.where}\n${row.message}\n${row.stack}`.trim())].join("\n---\n");
}

export function recordFault(where: string, err: unknown): void {
  const message = clip(err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown failure");
  if (!message || message === "[withheld]") return;
  const safeWhere = clip(where) || "unknown";
  const key = `${safeWhere}|${message}`;
  if (seen.has(key)) return;
  seen.add(key);
  const rawStack = clip(err instanceof Error ? err.stack || "" : "");
  const row: Row = {
    at: new Date().toISOString(),
    where: safeWhere,
    message,
    stack: rawStack === "[withheld]" ? "" : rawStack,
  };
  const rows = [...read(), row].slice(-MAX);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(KEY, JSON.stringify(rows));
    } catch {
      // The log still reaches the alert and the file.
    }
  }
  if (typeof window === "undefined") return;
  const text = faultText();
  window.dispatchEvent(new CustomEvent("tomato-fault", { detail: row }));
  const save = (window as unknown as { Tomato?: { save?: (name: string, body: string) => void } }).Tomato?.save;
  try {
    save?.("error.log", text);
  } catch {
    // The banner still tells them the log is on this phone.
  }
  window.setTimeout(() => {
    window.alert(`Flying Tomato error\n${safeWhere}\n${message}\n\nThe details are in Downloads as error.log.`);
  }, 0);
}

export function readMetrics(): DiagnosticMetric[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(METRICS_KEY) || "[]") as DiagnosticMetric[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function clearMetrics(): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(METRICS_KEY);
}

export function recordMetric(
  subsystem: string,
  eventCode: string,
  outcome: string,
  durationMs?: number,
  metrics?: Record<string, unknown>,
): void {
  if (typeof localStorage === "undefined") return;
  const cleanSubsystem = clip(subsystem) || "unknown";
  const cleanEvent = clip(eventCode) || "event";
  const cleanOutcome = clip(outcome) || "unknown";
  const entry: DiagnosticMetric = {
    at: new Date().toISOString(),
    subsystem: cleanSubsystem,
    eventCode: cleanEvent,
    outcome: cleanOutcome,
  };
  if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs >= 0) {
    entry.durationMs = Math.round(durationMs * 100) / 100;
  }
  if (metrics && typeof metrics === "object" && !Array.isArray(metrics)) {
    const clean: Record<string, number | string | boolean> = {};
    let hasAny = false;
    for (const [k, v] of Object.entries(metrics)) {
      const ck = clip(k);
      if (!ck || ck === "[withheld]") continue;
      if (typeof v === "number" && Number.isFinite(v)) {
        clean[ck] = v;
        hasAny = true;
      } else if (typeof v === "boolean") {
        clean[ck] = v;
        hasAny = true;
      } else if (typeof v === "string") {
        clean[ck] = clip(v);
        hasAny = true;
      }
    }
    if (hasAny) entry.metrics = clean;
  }
  const next = [...readMetrics(), entry].slice(-MAX_METRICS);
  try {
    localStorage.setItem(METRICS_KEY, JSON.stringify(next));
  } catch {
    // Drop quietly if storage quota is full; never phone home.
  }
}

export function installFaultLog(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (event) => {
    recordFault("crash", event.error ?? event.message);
  });
  window.addEventListener("unhandledrejection", (event) => {
    recordFault("rejected", event.reason);
  });
  const original = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    original(...args);
    const text = args.map((item) => (item instanceof Error ? item.message : String(item))).join(" ");
    recordFault("console", text);
  };
}

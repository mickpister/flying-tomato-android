import { utf8ToBytes } from "@noble/hashes/utils.js";
import type { RingMode } from "./opus";
import { openBulb, sealBulb, type Clove } from "./pch";
import { CELL } from "./swarm";

/** Clove types inside one PCH bulb. Bundling them is the internal garlic step. */
export const BANDWIDTH = 1;
export const VOICE = 2;
export const PIECE = 3;

export type Contributor = { id: string; kbps: number };

const ledger = new Map<string, Contributor>();
let moved = 0;
let windowStart = 0;
let measured: number | null = null;

export function resetStorm() {
  ledger.clear();
  moved = 0;
  windowStart = 0;
  measured = null;
}

export function readLinkKbps(downlinkMbps: number | null): number {
  if (downlinkMbps == null || !Number.isFinite(downlinkMbps) || downlinkMbps <= 0) return 32;
  return Math.max(8, Math.min(256, Math.round(downlinkMbps * 100)));
}

export function linkDownlink(): number | null {
  if (typeof navigator === "undefined") return null;
  const nav = navigator as Navigator & { connection?: { downlink?: number } };
  const value = nav.connection?.downlink;
  return typeof value === "number" ? value : null;
}

/** Replace the estimate once this phone has actually moved storm bytes. */
export function noteBytes(count: number, now = Date.now()) {
  if (windowStart === 0) windowStart = now;
  moved += Math.max(0, count);
  const ms = now - windowStart;
  if (ms < 2000) return;
  measured = Math.max(8, Math.min(256, Math.round((moved * 8) / ms)));
  moved = 0;
  windowStart = now;
}

export function contributionKbps(): number {
  if (measured != null) return measured;
  return readLinkKbps(linkDownlink());
}

export function remember(row: Contributor) {
  const id = row.id.trim();
  if (!id || id.length > 80) return;
  const kbps = Math.max(0, Math.min(256, Math.round(row.kbps)));
  if (kbps <= 0) {
    ledger.delete(id);
    return;
  }
  ledger.set(id, { id, kbps });
}

export function contributors(): Contributor[] {
  return [...ledger.values()];
}

export function poolKbps(rows: Contributor[] = contributors()): number {
  return rows.reduce((sum, row) => sum + row.kbps, 0);
}

/**
 * The pool is the sum of what each phone auto-detected and contributed.
 * More phones raise the pool. The call spends that pool, capped at the
 * highest Opus mode this app uses.
 */
export function voiceMode(kbps: number): RingMode {
  if (kbps >= 40) return "normal";
  if (kbps >= 28) return "low";
  return "veryLow";
}

export function voicePlan(rows: Contributor[] = contributors()): { people: number; kbps: number; mode: RingMode } {
  const people = rows.length;
  const kbps = poolKbps(rows);
  return { people, kbps, mode: people === 0 ? "veryLow" : voiceMode(kbps) };
}

/** One wave hands a different piece to each contributor. More phones, fewer waves. */
export function assign(missing: number[], peers: string[]): { peer: string; index: number }[] {
  const unique = [...new Set(peers)].filter(Boolean);
  const count = Math.min(missing.length, unique.length);
  const out: { peer: string; index: number }[] = [];
  for (let i = 0; i < count; i++) out.push({ peer: unique[i] ?? "", index: missing[i] ?? 0 });
  return out;
}

export function waves(pieceCount: number, peers: number): number {
  if (pieceCount <= 0) return 0;
  return Math.ceil(pieceCount / Math.max(1, peers));
}

export function bandwidthClove(row: Contributor): Clove {
  return { type: BANDWIDTH, body: utf8ToBytes(JSON.stringify({ id: row.id, kbps: row.kbps })) };
}

export function bandwidthBulb(row: Contributor): Uint8Array {
  return sealBulb([bandwidthClove(row)]);
}

export function voiceBulb(opus: Uint8Array, row: Contributor): Uint8Array {
  return sealBulb([bandwidthClove(row), { type: VOICE, body: opus }]);
}

export function readVoice(bytes: Uint8Array): { opus: Uint8Array; offer: Contributor | null } {
  const cloves = openBulb(bytes);
  const voice = cloves.find((clove) => clove.type === VOICE);
  if (!voice) throw new Error("This storm packet has no voice clove.");
  return { opus: voice.body, offer: offerOf(cloves) };
}

export function offerOf(cloves: { type: number; body: Uint8Array }[]): Contributor | null {
  const found = cloves.find((clove) => clove.type === BANDWIDTH);
  if (!found) return null;
  const text = new TextDecoder().decode(found.body);
  const parsed = JSON.parse(text) as { id?: unknown; kbps?: unknown };
  if (typeof parsed.id !== "string" || typeof parsed.kbps !== "number") return null;
  return { id: parsed.id, kbps: parsed.kbps };
}

/** A PIECE clove carries one raw 512-byte swarm cell (matching server.mjs /v1/storm and voice.tsx). */
export function pieceClove(cell: Uint8Array): Clove;
export function pieceClove(index: number, body: Uint8Array): Clove;
export function pieceClove(indexOrCell: number | Uint8Array, body?: Uint8Array): Clove {
  let cell: Uint8Array;
  if (indexOrCell instanceof Uint8Array) {
    cell = indexOrCell;
  } else {
    if (indexOrCell < 0 || indexOrCell > 255) throw new Error("Piece index does not fit.");
    if (!body) throw new Error("A swarm cell is required.");
    cell = body;
  }
  if (cell.length !== CELL) throw new Error(`A piece clove carries a ${CELL}-byte swarm cell.`);
  return { type: PIECE, body: cell.slice() };
}

/**
 * What this phone's link really carries, measured, and the i2pd bandwidth class chosen from it.
 *
 * Samples come from real traffic: the ack-paced file transfer (files.ts) reports bytes per second each way, probes
 * against a container (relay.ts) do the same, and every open stream measures its round-trip time (stream.ts). The
 * phone used to start i2pd with a fixed bandwidth=L. Now it picks L, O or P from the median of recent upload samples
 * and asks the native side to rewrite the setting; the router restarts only when the class changes.
 *
 * i2pd's classes are share limits: L is 32 KB/s, O 256 KB/s, P 2048 KB/s. A class is chosen only when the measured
 * upload sustains its limit, with a margin either way so the router is not restarted on every sample. The phone
 * never carries general I2P transit whatever the class: notransit stays true in I2pNode.java.
 */
import { keepRead, keepWrite } from "./keep.ts";

export type BandClass = "L" | "O" | "P";

/** Each class's limit in kbit/s (i2pd: L 32 KB/s, O 256 KB/s, P 2048 KB/s). */
export const CLASS_KBPS: Record<BandClass, number> = { L: 256, O: 2048, P: 16384 };
/** Upload samples needed before the class moves off L. */
export const MIN_SAMPLES = 3;
/** Moving up needs this much more than the limit, moving down this much less. */
export const UP_MARGIN = 1.2;
export const DOWN_MARGIN = 0.8;
/** A transfer shorter than this says more about tunnel setup than about the link. */
export const MIN_BYTES = 256 * 1024;

type Samples = { up: number[]; down: number[]; rtt: number[]; cls: BandClass; applied: string; at: number };
const KEY = "flyingtomato.bandwidth.v1";
const isNums = (v: unknown): v is number[] => Array.isArray(v) && v.every((n) => typeof n === "number" && Number.isFinite(n));
const valid = (v: unknown): v is Samples => {
  const r = v as Samples;
  return !!r && isNums(r.up) && isNums(r.down) && isNums(r.rtt) && (r.cls === "L" || r.cls === "O" || r.cls === "P");
};

let state: Samples | null = null;
const read = (): Samples => (state ??= keepRead<Samples>(KEY, { up: [], down: [], rtt: [], cls: "L", applied: "", at: 0 }, valid));
const save = () => keepWrite(KEY, read());
const push = (list: number[], value: number, keep = 9) => {
  list.push(Math.round(value));
  if (list.length > keep) list.splice(0, list.length - keep);
};

export function median(list: number[]): number {
  if (list.length === 0) return 0;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[mid] as number) : Math.round(((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2);
}

/**
 * The class for a measured upload (kbit/s), from the current class. Fewer than MIN_SAMPLES samples keep the current
 * class. The highest class whose limit the upload clears by UP_MARGIN wins; the current class is kept until the
 * upload falls below DOWN_MARGIN of its limit.
 */
export function chooseClass(upKbps: number, samples: number, current: BandClass = "L"): BandClass {
  if (samples < MIN_SAMPLES || !(upKbps > 0)) return current;
  const order: BandClass[] = ["L", "O", "P"];
  let pick: BandClass = "L";
  for (const cls of order) if (upKbps >= CLASS_KBPS[cls] * UP_MARGIN) pick = cls;
  const cur = order.indexOf(current);
  const next = order.indexOf(pick);
  if (next > cur) return pick;
  // going down: keep the current class while the upload still carries most of its limit
  if (current !== "L" && upKbps >= CLASS_KBPS[current] * DOWN_MARGIN) return current;
  return pick;
}

type Bridge = { i2pBandwidth?: (cls: string) => string };
const bridge = (): Bridge | undefined => (globalThis as unknown as { Tomato?: Bridge }).Tomato;

/** Asks the native side for the class when it differs from what was last applied. Returns the native answer. */
export function applyClass(): string {
  const s = read();
  const want = chooseClass(median(s.up), s.up.length, s.cls);
  // L is what the router starts with, so nothing is asked until a measurement moves the class off it
  if (want === s.cls && (s.applied === want || (s.applied === "" && want === "L"))) return "same";
  const fn = bridge()?.i2pBandwidth;
  if (typeof fn !== "function") {
    s.cls = want;
    save();
    return "no-bridge";
  }
  let answer = "refused";
  try {
    answer = String(fn(want));
  } catch {
    answer = "refused";
  }
  if (answer === "changed" || answer === "same") {
    s.cls = want;
    s.applied = want;
    save();
  }
  return answer;
}

/** A finished transfer's rate. Upload when this phone sent, download when it received. */
export function noteThroughput(dir: "up" | "down", bytesPerSecond: number, bytes: number): void {
  if (!(bytesPerSecond > 0) || bytes < MIN_BYTES) return;
  const s = read();
  push(dir === "up" ? s.up : s.down, (bytesPerSecond * 8) / 1000);
  s.at = Date.now();
  save();
  if (dir === "up") applyClass();
}

/** One round-trip time, in ms, measured on an open stream. */
export function noteRtt(ms: number): void {
  if (!(ms >= 0) || ms > 60_000) return;
  const s = read();
  push(s.rtt, ms, 15);
  save();
}

export type BandStatus = { cls: BandClass; applied: string; upKbps: number; downKbps: number; rttMs: number; upSamples: number; rttSamples: number; at: number };

export function bandwidthStatus(): BandStatus {
  const s = read();
  return { cls: s.cls, applied: s.applied, upKbps: median(s.up), downKbps: median(s.down), rttMs: median(s.rtt), upSamples: s.up.length, rttSamples: s.rtt.length, at: s.at };
}

/** The round-trip time calls should plan for: the measured median, or 1 s when nothing has been measured. */
export function plannedRtt(): number {
  return median(read().rtt) || 1000;
}

/** For tests: forget every sample. */
export function resetBandwidth(): void {
  state = { up: [], down: [], rtt: [], cls: "L", applied: "", at: 0 };
  save();
}

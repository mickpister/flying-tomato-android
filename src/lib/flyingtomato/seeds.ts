/**
 * The containers this phone talks to. A destination is an I2P address. It is not an IP address and it is
 * never shown next to anything that names a person.
 *
 * `BOOTSTRAP_SEEDS` is empty on purpose: the project owner fills it with the community containers every
 * phone should know, so that two people who each run no container of their own can still find each other.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { isArrayOf, isRecord, keepRead, keepWrite } from "./keep.ts";

export const BOOTSTRAP_SEEDS: readonly string[] = [];

const KEY = "flyingtomato.seeds.v2";
const MAX_HOME = 3;

export type Seed = { dest: string; label: string; own: boolean; at: number };

/** I2P base64 uses `-` and `~` and never `.`, `@` or `:`, so a destination cannot be mistaken for an IP or a mail name. */
export function destOk(dest: unknown): dest is string {
  return typeof dest === "string" && /^[A-Za-z0-9~-]{100,2048}={0,3}$/.test(dest);
}

const isSeed = (value: unknown): value is Seed =>
  isRecord(value) && destOk(value.dest) && typeof value.label === "string" && typeof value.own === "boolean" && typeof value.at === "number";

function mine(): Seed[] {
  return keepRead<Seed[]>(KEY, [], isArrayOf(isSeed));
}

export function readSeeds(): Seed[] {
  const own = mine();
  const known = new Set(own.map((seed) => seed.dest));
  const bootstrap = BOOTSTRAP_SEEDS.filter((dest) => destOk(dest) && !known.has(dest)).map((dest, i): Seed => ({ dest, label: `Community ${i + 1}`, own: false, at: 0 }));
  return [...own, ...bootstrap];
}

export function addSeed(dest: string, label = "My container"): boolean {
  const clean = dest.replace(/\s+/g, "");
  if (!destOk(clean)) return false;
  const rest = mine().filter((seed) => seed.dest !== clean);
  return keepWrite(KEY, [...rest, { dest: clean, label: label.slice(0, 40), own: true, at: Date.now() }]);
}

export function removeSeed(dest: string): boolean {
  return keepWrite(KEY, mine().filter((seed) => seed.dest !== dest));
}

/** Where a phone is reachable for mailbox drops: its own containers first, then the community ones. */
export function homeSeeds(): string[] {
  return readSeeds()
    .slice(0, MAX_HOME)
    .map((seed) => seed.dest);
}

/** The same key always asks the same containers in the same order, so repeat lookups hit warm tunnels. */
export function queryOrder(key: string): string[] {
  return readSeeds()
    .map((seed) => ({ dest: seed.dest, rank: bytesToHex(sha256(utf8ToBytes(`${key}|${seed.dest}`))) }))
    .sort((a, b) => (a.rank < b.rank ? -1 : 1))
    .map((row) => row.dest);
}

/**
 * Versioned, validated local storage. One place decides what happens when a row is missing, full or corrupt:
 * the row is set aside under `<key>.bad`, the caller gets its fallback, and nothing throws into a render or a
 * poll loop. New modules use this. Older modules move onto it one at a time (see docs/robustness/ANCHOR.json).
 */

type Disk = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const memory = new Map<string, string>();
const fallbackDisk: Disk = {
  getItem: (key) => memory.get(key) ?? null,
  setItem: (key, value) => void memory.set(key, value),
  removeItem: (key) => void memory.delete(key),
};

function disk(): Disk {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    // Storage can throw when it is blocked. Memory still keeps this session working.
  }
  return fallbackDisk;
}

export function keepRead<T>(key: string, fallback: T, valid: (value: unknown) => value is T): T {
  const store = disk();
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
  } catch {
    return fallback;
  }
  if (raw == null) return fallback;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (valid(parsed)) return parsed;
  } catch {
    // fall through to quarantine
  }
  try {
    store.setItem(`${key}.bad`, raw.slice(0, 20000));
    store.removeItem(key);
  } catch {
    // nothing more can be done
  }
  return fallback;
}

/** Returns false when the write did not land (quota, blocked storage). The caller decides whether that matters. */
export function keepWrite(key: string, value: unknown): boolean {
  try {
    disk().setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function keepDrop(key: string): void {
  try {
    disk().removeItem(key);
  } catch {
    // already gone
  }
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isArrayOf =
  <T>(item: (value: unknown) => value is T) =>
  (value: unknown): value is T[] =>
    Array.isArray(value) && value.every(item);

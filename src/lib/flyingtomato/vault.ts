import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import rawBip from "./bip39.txt?raw";

const ANCHOR_KEY = "tomato.device";
const RUN = 12;

let bip: Set<string> | null = null;
let held = "";

function dictionary(): Set<string> {
  if (!bip) bip = new Set(rawBip.replace(/\r/g, "").split("\n").filter((word) => word.length >= 3));
  return bip;
}

function tokens(text: string): string[] {
  return text.toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3);
}

/** True when the text carries a recovery phrase. Twelve dictionary words in a row is enough. */
export function phraseMaterial(text: string): boolean {
  if (!text) return false;
  if (held && text.toLowerCase().includes(held)) return true;
  let run = 0;
  for (const word of tokens(text)) {
    if (dictionary().has(word)) {
      run += 1;
      if (run >= RUN) return true;
    } else run = 0;
  }
  return false;
}

export function holdPhrase(phrase: string): void {
  held = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

export function assertClear(text: string): void {
  if (phraseMaterial(text)) throw new Error("The recovery phrase stays on this phone.");
  if (text.includes("FLYINGTOMATO-WALLET-DAT") || text.includes("FLYING-TOMATO-WALLET-DAT")) throw new Error("The wallet file stays on this phone.");
}

export type DeviceAnchor = { hash: string; imei: string; keystore: boolean };

export function readDeviceAnchor(): DeviceAnchor | null {
  const bridge = (globalThis as { Tomato?: { deviceAnchor?: () => string } }).Tomato;
  if (!bridge?.deviceAnchor) return null;
  try {
    const parsed = JSON.parse(bridge.deviceAnchor()) as DeviceAnchor;
    if (!parsed?.hash || parsed.hash.length !== 128) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function bindAnchor(hash: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(ANCHOR_KEY, hash);
}

/** A draw with no wallet yet is not bound. A hash written before that wallet is dropped. */
export function releaseAnchor(): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(ANCHOR_KEY);
}

/** A phrase bound to a phone is shown only when this phone returns the same hash. Recovery never calls this. */
export function anchorAllows(hash: string | null): boolean {
  if (typeof localStorage === "undefined") return hash == null;
  const stored = localStorage.getItem(ANCHOR_KEY);
  if (!stored) return true;
  if (!hash) return false;
  return stored === hash;
}

/** The words and wallet file already opened. This install becomes the phone that may show them. */
export function rebindThisPhone(): void {
  const anchor = readDeviceAnchor();
  if (anchor) bindAnchor(anchor.hash);
}

/** Download is refused unless this handset is the one that opened the account. A desktop preview has no phone hash, so it is not this gate. */
export function assertExportOnPhone(): void {
  const live = readDeviceAnchor();
  if (!live) return;
  const stored = typeof localStorage === "undefined" ? null : localStorage.getItem(ANCHOR_KEY);
  if (!stored || stored !== live.hash) {
    throw new Error("The wallet file can be saved only on the phone that opened it. Open the account on this phone first.");
  }
}

let armedAt = 0;

/** The on-screen button arms this. A network handler never does. */
export function armLocalVault(): void {
  armedAt = Date.now();
}

export function assertLocalVault(): void {
  if (Date.now() - armedAt > 60_000) {
    throw new Error("A remote request cannot move the wallet file. Use the button on this phone.");
  }
}

export function anchorHash(material: string): string {
  return bytesToHex(sha512(utf8ToBytes(material)));
}

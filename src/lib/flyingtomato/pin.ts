import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { openAes, sealAes } from "./crypto";

/** `until`: no PIN is tried before this time, after repeated wrong tries. */
export type PinVerifier = { salt: string; hash: string; fails: number; until?: number };

/**
 * The screen lock box holds the session secrets sealed under a key from the PIN and the screen password. Version 3
 * stretches that pair with Argon2id (t 3, 19 MiB), so a copied box cannot be tried at hash speed. Version 2 boxes (one
 * SHA-512) still open, and the store re-seals them as version 3 at the first unlock.
 */
export const LOCK_KDF = { t: 3, m: 19456, p: 1 } as const;
const FREE_TRIES = 5;

/** How long to wait after this many wrong tries in a row: none for the first five, then 30 s doubling to an hour. */
export function pinWaitMs(fails: number): number {
  if (fails < FREE_TRIES) return 0;
  return Math.min(60 * 60 * 1000, 30_000 * 2 ** (fails - FREE_TRIES));
}

const BOX = "flyingtomato.pin.box.v2";

export function assertPin(pin: string) {
  if (!/^[0-9]{6}$/.test(pin)) throw new Error("The PIN is 6 digits.");
}

function assertPassword(password: string) {
  const text = password.trim();
  if (text.length < 8) throw new Error("The screen password needs at least 8 characters.");
  return text;
}

function lockKey(pin: string, password: string, salt: Uint8Array, pub: Uint8Array): Uint8Array {
  return sha512(concatBytes(utf8ToBytes("flying-tomato-lock-v2"), salt, utf8ToBytes(pin), utf8ToBytes(password), pub)).slice(0, 32);
}

function lockKeyV3(pin: string, password: string, salt: Uint8Array, pub: Uint8Array): Promise<Uint8Array> {
  return argon2idAsync(concatBytes(utf8ToBytes("flying-tomato-lock-v3|"), utf8ToBytes(pin), Uint8Array.of(0), utf8ToBytes(password), pub), salt, { ...LOCK_KDF, dkLen: 32 });
}

type Box = { v: 2 | 3; salt: string; pub: string; nonce: string; ct: string };

function readBox(): Box | null {
  if (typeof localStorage === "undefined") return null;
  const raw = localStorage.getItem(BOX);
  if (!raw) return null;
  try {
    const box = JSON.parse(raw) as Box;
    if ((box.v !== 2 && box.v !== 3) || !box.salt || !box.pub || !box.nonce || !box.ct) return null;
    return box;
  } catch {
    return null;
  }
}

export function hasPinBox(): boolean {
  return readBox() != null;
}

export async function savePinBox(pin: string, password: string, secrets: unknown): Promise<string> {
  assertPin(pin);
  const pass = assertPassword(password);
  const salt = randomBytes(32);
  const pair = secp256k1.keygen();
  pair.secretKey.fill(0);
  const key = await lockKeyV3(pin, pass, salt, pair.publicKey);
  try {
    const sealed = sealAes(key, new TextEncoder().encode(JSON.stringify(secrets)));
    const box: Box = { v: 3, salt: bytesToHex(salt), pub: bytesToHex(pair.publicKey), nonce: sealed.nonce, ct: sealed.ct };
    localStorage.setItem(BOX, JSON.stringify(box));
    return bytesToHex(key);
  } finally {
    key.fill(0);
  }
}

function openRaw<T>(key: Uint8Array): T | null {
  const box = readBox();
  if (!box) return null;
  try {
    const plain = openAes(key, box.nonce, box.ct);
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return null;
  }
}

export async function openPinBox<T>(pin: string, password: string): Promise<T | null> {
  if (!/^[0-9]{6}$/.test(pin)) return null;
  const box = readBox();
  if (!box) return null;
  const key = box.v === 3 ? await lockKeyV3(pin, password.trim(), hexToBytes(box.salt), hexToBytes(box.pub)) : lockKey(pin, password.trim(), hexToBytes(box.salt), hexToBytes(box.pub));
  try {
    return openRaw<T>(key);
  } finally {
    key.fill(0);
  }
}

export function openPinKey<T>(keyHex: string): T | null {
  if (!/^[0-9a-f]{64}$/i.test(keyHex)) return null;
  const key = hexToBytes(keyHex);
  try {
    return openRaw<T>(key);
  } finally {
    key.fill(0);
  }
}

/** True while the stored box is the older, unstretched version 2. */
export function pinBoxIsOld(): boolean {
  return readBox()?.v === 2;
}

/** Removes the stored PIN lock box from local storage. */
export function clearPinBox(): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(BOX);
}

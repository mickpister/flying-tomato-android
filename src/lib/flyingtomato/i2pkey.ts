/**
 * This phone's I2P address, anchored to the recovery phrase the same way the phone number and the ed25519 key are.
 *
 * Restoring the 24 words restores the address, so a contact who kept the old card can still reach this phone with no
 * container in between. The address is not the identity: notes are still signed by the ed25519 key and sealed to the
 * X25519 + ML-KEM keys. It only says where to knock.
 *
 * Layout (checked against i2pd's own DEST GENERATE SIGNATURE_TYPE=7 CRYPTO_TYPE=4 output, tests/i2pkey.test.mjs):
 *   destination  = 352 bytes of a 32-byte filler repeated 11 times | 32-byte ed25519 public key | key certificate
 *                  05 0004 0007 0004 (key cert, 4 bytes: signature type 7 Ed25519, crypto type 4 X25519)  → 391 bytes
 *   private blob = destination | 32-byte crypto private key | 32-byte ed25519 seed                       → 455 bytes
 * The identity's crypto field is filler in current routers: lease-set encryption keys are made per session. The
 * filler repeats so routers can compress it (I2P 0.9.57 and later).
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes } from "@noble/hashes/utils.js";

export const DEST_BYTES = 391;
export const PRIV_BYTES = 455;
const CERT = Uint8Array.of(0x05, 0x00, 0x04, 0x00, 0x07, 0x00, 0x04);

/** The info string for childBytes. Index 0 is the address everyone gets back from the phrase; a renewal bumps it. */
export function i2pInfo(index = 0): string {
  if (!Number.isInteger(index) || index < 0 || index > 1000) throw new Error("That address index is out of range.");
  return index === 0 ? "flying-tomato/i2p/v1" : `flying-tomato/i2p/v1/${index}`;
}

export type I2pKeys = { priv: string; dest: string; b32: string };

/** I2P's base64: the standard alphabet with - and ~ in place of + and /. Padding stays. */
export function i2pBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "~");
}

export function fromI2pBase64(text: string): Uint8Array {
  const bin = atob(text.trim().replace(/-/g, "+").replace(/~/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b32Of(dest: Uint8Array): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  const hash = sha256(dest);
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of hash) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return `${out}.b32.i2p`;
}

/** Builds the keys from 96 bytes of phrase-derived material: ed25519 seed, crypto private key, filler. */
export function i2pKeysFrom(material: Uint8Array): I2pKeys {
  if (material.length !== 96) throw new Error("The address material is 96 bytes.");
  const edSeed = material.subarray(0, 32);
  const cryptoPriv = material.subarray(32, 64);
  const filler = material.subarray(64, 96);
  const head = new Uint8Array(352);
  for (let i = 0; i < 11; i++) head.set(filler, i * 32);
  const dest = concatBytes(head, ed25519.getPublicKey(edSeed), CERT);
  const priv = concatBytes(dest, cryptoPriv, edSeed);
  try {
    return { priv: i2pBase64(priv), dest: i2pBase64(dest), b32: b32Of(dest) };
  } finally {
    priv.fill(0);
  }
}

/** A full public destination as cards carry it. */
export function isDestination(value: unknown): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9~-]{387,1200}={0,2}$/.test(value)) return false;
  try {
    return fromI2pBase64(value).length >= 387;
  } catch {
    return false;
  }
}

export function b32OfDestination(value: string): string {
  return b32Of(fromI2pBase64(value));
}

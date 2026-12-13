import { sha256 } from "@noble/hashes/sha2.js";
import { concatBytes, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Internal storm header. This is not an I2P garlic message and it is never
 * written to the I2P router. A packet is ours only when the magic matches and
 * all eight 16-bit network rows match. Anything else is refused.
 *
 * The eight rows are the first 16 bytes of SHA-256("flying-tomato-pch-net-v1"),
 * read as big-endian uint16. They do not change between builds.
 */
export const PCH_MAGIC = 0x5043;
export const PCH_VERSION = 0x0001;
export const PCH_NET: readonly number[] = [0xe86b, 0x1463, 0x1e11, 0x1a88, 0xc4de, 0xeb09, 0x133e, 0xd9f7];

const DOMAIN = utf8ToBytes("flying-tomato-pch-net-v1");

export type Clove = { type: number; body: Uint8Array };

function u16(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) throw new Error("PCH field does not fit in 16 bits.");
  return Uint8Array.of((value >>> 8) & 0xff, value & 0xff);
}

function readU16(bytes: Uint8Array, at: number): number {
  if (at + 2 > bytes.length) throw new Error("This is not a Flying Tomato storm packet.");
  return ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
}

/** Confirms the published rows are the hash, so a hand-edited table cannot drift. */
export function networkRows(): readonly number[] {
  const hash = sha256(DOMAIN).slice(0, 16);
  const rows: number[] = [];
  for (let i = 0; i < 8; i++) rows.push(((hash[i * 2] ?? 0) << 8) | (hash[i * 2 + 1] ?? 0));
  for (let i = 0; i < 8; i++) if (rows[i] !== PCH_NET[i]) throw new Error("The network id does not match its hash.");
  return PCH_NET;
}

export function sealBulb(cloves: Clove[]): Uint8Array {
  if (cloves.length > 32) throw new Error("A storm packet carries at most 32 cloves.");
  const parts: Uint8Array[] = [u16(PCH_MAGIC), u16(PCH_VERSION)];
  for (const row of networkRows()) parts.push(u16(row));
  parts.push(u16(cloves.length));
  for (const clove of cloves) {
    if (clove.body.length > 4096) throw new Error("A clove is larger than 4096 bytes.");
    parts.push(u16(clove.type), u16(clove.body.length), clove.body);
  }
  return concatBytes(...parts);
}

export function openBulb(bytes: Uint8Array): Clove[] {
  if (readU16(bytes, 0) !== PCH_MAGIC || readU16(bytes, 2) !== PCH_VERSION) {
    throw new Error("This is not a Flying Tomato storm packet.");
  }
  const rows = networkRows();
  for (let i = 0; i < 8; i++) {
    if (readU16(bytes, 4 + i * 2) !== rows[i]) throw new Error("This packet is from another network.");
  }
  const count = readU16(bytes, 20);
  if (count > 32) throw new Error("This is not a Flying Tomato storm packet.");
  const cloves: Clove[] = [];
  let at = 22;
  for (let i = 0; i < count; i++) {
    const type = readU16(bytes, at);
    const length = readU16(bytes, at + 2);
    at += 4;
    if (at + length > bytes.length) throw new Error("This is not a Flying Tomato storm packet.");
    cloves.push({ type, body: bytes.slice(at, at + length) });
    at += length;
  }
  if (at !== bytes.length) throw new Error("This is not a Flying Tomato storm packet.");
  return cloves;
}

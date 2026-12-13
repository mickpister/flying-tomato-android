import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { phraseSeed } from "./phrase";

const SALT = utf8ToBytes("flying-tomato-v1");

export function childBytes(mnemonic: string, keyring: string, info: string, length = 32): Uint8Array {
  const seed = phraseSeed(mnemonic, keyring);
  try {
    return hkdf(sha256, seed, SALT, utf8ToBytes(info), length);
  } finally {
    seed.fill(0);
  }
}

export function phoneFromMnemonic(mnemonic: string, keyring: string): string {
  const bytes = childBytes(mnemonic, keyring, "flying-tomato/phone/v1");
  let digits = "";
  for (const byte of bytes) {
    digits += String(byte % 10);
    if (digits.length === 10) break;
  }
  bytes.fill(0);
  return digits;
}

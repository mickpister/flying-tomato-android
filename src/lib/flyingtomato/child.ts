import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { childOf } from "./contract.mjs";
import { isValidEdPub, verifyEdStrict } from "./nodeid.mjs";

/** Names the messaging key. It is not a chain address and it is not a spend key. */
export function childHash(edPub: string): string {
  return childOf(edPub);
}

export function signChild(edSecretHex: string, statement: string): string {
  return bytesToHex(ed25519.sign(utf8ToBytes(statement), hexToBytes(edSecretHex)));
}

export function verifyChild(edPub: string, statement: string, sigHex: string): boolean {
  if (!isValidEdPub(edPub)) return false;
  if (!statement.includes(childHash(edPub))) return false;
  try {
    return verifyEdStrict(hexToBytes(sigHex), utf8ToBytes(statement), hexToBytes(edPub));
  } catch {
    return false;
  }
}
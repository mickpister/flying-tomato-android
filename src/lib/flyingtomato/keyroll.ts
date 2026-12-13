import { ed25519 } from "@noble/curves/ed25519.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { verifyEdStrict } from "./nodeid.mjs";

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || /[^0-9a-fA-F]/.test(hex)) throw new Error("bad hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function rollStatement(phone: string, roll: number, xPub: string, kemPub: string): string {
  return `${phone}|${roll}|${xPub}|${kemPub}`;
}

export function signRoll(
  edSecretHex: string,
  phone: string,
  roll: number,
  xPub: string,
  kemPub: string,
): string {
  const statement = rollStatement(phone, roll, xPub, kemPub);
  return bytesToHex(ed25519.sign(utf8ToBytes(statement), hexToBytes(edSecretHex)));
}

export function verifyRoll(
  edPubHex: string,
  phone: string,
  roll: number,
  xPub: string,
  kemPub: string,
  signatureHex: string,
): boolean {
  const statement = rollStatement(phone, roll, xPub, kemPub);
  try {
    return verifyEdStrict(hexToBytes(signatureHex), utf8ToBytes(statement), hexToBytes(edPubHex));
  } catch {
    return false;
  }
}

export function systemLine(phone: string, handle: string): string {
  const digits = phone.replace(/\D/g, "").slice(-10);
  const area = digits.slice(0, 3);
  const format = `${area}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
  return `Key ring changed. Still ${format} @${handle}.`;
}

export function imposterLine(handle: string, phone: string): string {
  const digits = phone.replace(/\D/g, "").slice(-10);
  const area = digits.slice(0, 3);
  const format = `${area}-${digits.slice(3, 6)}-${digits.slice(6, 10)}`;
  return `@${handle} is not the phone book contact ${format}. The key ring did not match.`;
}

/**
 * Version 2 of the roll statement. It names the blinded phone token instead of the phone number, so a
 * card that anyone can read still lets anyone check it without learning the number. Version 1 above is
 * unchanged and is still what two accepted contacts exchange privately.
 */
export function rollStatement2(tp: string, roll: number, xPub: string, kemPub: string): string {
  return `v2|${tp}|${roll}|${xPub}|${kemPub}`;
}

export function signRoll2(edSecretHex: string, tp: string, roll: number, xPub: string, kemPub: string): string {
  return bytesToHex(ed25519.sign(utf8ToBytes(rollStatement2(tp, roll, xPub, kemPub)), hexToBytes(edSecretHex)));
}

export function verifyRoll2(edPubHex: string, tp: string, roll: number, xPub: string, kemPub: string, signatureHex: string): boolean {
  try {
    return verifyEdStrict(hexToBytes(signatureHex), utf8ToBytes(rollStatement2(tp, roll, xPub, kemPub)), hexToBytes(edPubHex));
  } catch {
    return false;
  }
}

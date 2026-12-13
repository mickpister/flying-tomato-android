/**
 * A PCH storm bulb that names its sender. The PCH header (magic, version, the eight PCH_NET rows) is unchanged: the
 * sender travels as one more clove, type SENDER, always first. It carries the sender's ed25519 key, their user child
 * hash (childOf(edPub), the value their signed discovery card carries) and a signature over the child hash, the time
 * and every other clove. A receiver opens the bulb only when that child hash matches the card it already holds for
 * the sender, so a bulb cannot claim to come from someone it does not.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { childOf, isHex } from "./contract.mjs";
import { verifyEdStrict } from "./nodeid.mjs";
import { openBulb, sealBulb, type Clove } from "./pch";
export { DINS_CERT_CLOVE, openCertifiedPchStart, pchCloveDigest, sealCertifiedPchStart, type EpochKeyringCert } from "./dins-cert.mjs";

export const SENDER = 4;
const SKEW_MS = 10 * 60 * 1000;

export type BulbSender = { edPub: string; child: string; ts: number; sig: string };

function digest(cloves: Clove[]): string {
  const parts: Uint8Array[] = [];
  for (const clove of cloves) parts.push(Uint8Array.of(clove.type >>> 8, clove.type & 255, clove.body.length >>> 8, clove.body.length & 255), clove.body);
  return bytesToHex(sha256(concatBytes(...parts)));
}

const senderLine = (child: string, edPub: string, ts: number, cloves: Clove[]) => `flying-tomato-pch-sender-v1|${child}|${edPub}|${ts}|${digest(cloves)}`;

export function sealSignedBulb(cloves: Clove[], edSecret: string, edPub: string, ts = Date.now()): Uint8Array {
  if (cloves.some((clove) => clove.type === SENDER)) throw new Error("A bulb names its sender once.");
  const child = childOf(edPub);
  const sig = bytesToHex(ed25519.sign(utf8ToBytes(senderLine(child, edPub, ts, cloves)), hexToBytes(edSecret)));
  const sender: BulbSender = { edPub, child, ts, sig };
  return sealBulb([{ type: SENDER, body: utf8ToBytes(JSON.stringify(sender)) }, ...cloves]);
}

/**
 * Opens a bulb from someone whose card this phone holds. Throws, with a plain reason, when the bulb has no sender,
 * names another child hash than the card, is not signed by the card's key, or is stale.
 */
export function openSignedBulb(bytes: Uint8Array, card: { edPub: string; child?: string }, now = Date.now()): { cloves: Clove[]; sender: BulbSender } {
  const all = openBulb(bytes);
  const first = all[0];
  if (!first || first.type !== SENDER) throw new Error("This storm packet does not name its sender.");
  let sender: BulbSender;
  try {
    sender = JSON.parse(new TextDecoder().decode(first.body)) as BulbSender;
  } catch {
    throw new Error("This storm packet does not name its sender.");
  }
  if (!isHex(sender.edPub, 32) || !isHex(sender.child, 64) || typeof sender.ts !== "number" || !isHex(sender.sig, 64)) throw new Error("This storm packet does not name its sender.");
  const expected = card.child ?? childOf(card.edPub);
  if (sender.edPub !== card.edPub || sender.child !== expected || sender.child !== childOf(sender.edPub)) throw new Error("This storm packet is not from the person it names.");
  if (Math.abs(now - sender.ts) > SKEW_MS) throw new Error("This storm packet is too old.");
  const cloves = all.slice(1);
  if (cloves.some((clove) => clove.type === SENDER)) throw new Error("This storm packet names two senders.");
  let ok = false;
  try {
    ok = verifyEdStrict(hexToBytes(sender.sig), utf8ToBytes(senderLine(sender.child, sender.edPub, sender.ts, cloves)), hexToBytes(sender.edPub));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error("This storm packet is not from the person it names.");
  return { cloves, sender };
}

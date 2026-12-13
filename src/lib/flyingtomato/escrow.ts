import { sha256 } from "@noble/hashes/sha2.js";
import { hexToBytes } from "@noble/hashes/utils.js";
import { commit, prove, verify } from "./zkroll";

/** A phone-commitment-handle proof bound to one public message. */
export type Handshake = {
  commitment: string;
  proof: string;
  context: string;
};

export function boundContext(kind: "book" | "request" | "receipt" | "swap", parts: string[]): string {
  const context = ["pch", kind, ...parts].join("|");
  if (context.length < 1 || context.length > 4096) throw new Error("The escrow does not fit.");
  return context;
}

export function handshake(phone: string, handle: string, edSecretHex: string, context: string): Handshake {
  const secret = sha256(hexToBytes(edSecretHex));
  try {
    const commitment = commit(phone, handle, secret);
    const proof = prove(secret, commitment, context);
    if (!verify(commitment, context, proof)) throw new Error("The handshake did not verify.");
    return { commitment, proof, context };
  } finally {
    secret.fill(0);
  }
}

export function handshakeOk(card: Handshake | undefined, context: string): boolean {
  if (!card || card.context !== context || !card.commitment || !card.proof) return false;
  return verify(card.commitment, context, card.proof);
}

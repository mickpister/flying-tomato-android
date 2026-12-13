/**
 * FIPS 205 (SLH-DSA / SPHINCS+) hash-based post-quantum signing wrapper using
 * `@noble/post-quantum/slh-dsa.js` (`slh_dsa_sha2_128f`).
 *
 * Used alongside Ed25519 in hybrid `.tomato` ownership proofs so names remain
 * verifiable even after quantum computers break elliptic-curve signatures.
 */
import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { slh_dsa_sha2_128f } from "@noble/post-quantum/slh-dsa.js";
import type { PqHybridSig } from "./dins-cert.mjs";

export const PQ_SIGN_ALG = "slh-dsa-sha2-128f" as const;

const SEED_LEN = slh_dsa_sha2_128f.lengths.seed ?? 48;
const PUB_LEN = slh_dsa_sha2_128f.lengths.publicKey ?? 32;
const SEC_LEN = slh_dsa_sha2_128f.lengths.secretKey ?? 64;
const SIG_LEN = slh_dsa_sha2_128f.lengths.signature ?? 17088;
const DOMAIN = utf8ToBytes("flyingtomato/pq-slh-dsa-sha2-128f/v1");

export type PqKeypair = {
  alg: typeof PQ_SIGN_ALG;
  publicKey: string;
  secretKey: string;
};

function isHexLen(value: unknown, bytes: number): value is string {
  return typeof value === "string" && value.length === bytes * 2 && /^[0-9a-f]+$/i.test(value);
}

/** Generates a fresh FIPS 205 SLH-DSA-SHA2-128f keypair using CSPRNG randomness. */
export function pqKeygen(): PqKeypair {
  const keys = slh_dsa_sha2_128f.keygen();
  try {
    return {
      alg: PQ_SIGN_ALG,
      publicKey: bytesToHex(keys.publicKey),
      secretKey: bytesToHex(keys.secretKey),
    };
  } finally {
    keys.secretKey.fill(0);
  }
}

/**
 * Deterministically derives a FIPS 205 SLH-DSA-SHA2-128f keypair from a seed
 * (raw bytes or hex/UTF-8 string), domain-separated with SHA-512 to the exact
 * 48-byte SLH-DSA-128f seed length.
 */
export function pqKeygenFromSeed(seedInput: Uint8Array | string): PqKeypair {
  const raw =
    seedInput instanceof Uint8Array
      ? seedInput
      : /^[0-9a-f]+$/i.test(seedInput) && seedInput.length >= 32 && seedInput.length % 2 === 0
        ? hexToBytes(seedInput)
        : utf8ToBytes(seedInput);
  if (raw.length < 16) throw new Error("Post-quantum keygen seed must be at least 16 bytes.");
  const digest = sha512(concatBytes(DOMAIN, new Uint8Array([0]), raw));
  const seed = digest.slice(0, SEED_LEN);
  try {
    const keys = slh_dsa_sha2_128f.keygen(seed);
    try {
      return {
        alg: PQ_SIGN_ALG,
        publicKey: bytesToHex(keys.publicKey),
        secretKey: bytesToHex(keys.secretKey),
      };
    } finally {
      keys.secretKey.fill(0);
    }
  } finally {
    digest.fill(0);
    seed.fill(0);
  }
}

/** Signs a digest with a FIPS 205 SLH-DSA-SHA2-128f hex secret key and returns a `PqHybridSig`. */
export function signPqDigest(digestBytes: Uint8Array, secretHex: string): PqHybridSig {
  if (!(digestBytes instanceof Uint8Array) || digestBytes.length === 0) {
    throw new Error("Digest bytes must be a non-empty Uint8Array.");
  }
  if (!isHexLen(secretHex, SEC_LEN)) {
    throw new Error(`SLH-DSA-SHA2-128f secret key must be ${SEC_LEN} bytes hex.`);
  }
  const secretKey = hexToBytes(secretHex);
  try {
    const publicKey = slh_dsa_sha2_128f.getPublicKey(secretKey);
    const sig = slh_dsa_sha2_128f.sign(digestBytes, secretKey);
    return {
      alg: PQ_SIGN_ALG,
      pub: bytesToHex(publicKey),
      sig: bytesToHex(sig),
    };
  } finally {
    secretKey.fill(0);
  }
}

/** Verifies a FIPS 205 SLH-DSA-SHA2-128f `PqHybridSig` against the given digest bytes. */
export function verifyPqDigest(digestBytes: Uint8Array, pqSig: PqHybridSig | null | undefined): boolean {
  if (!pqSig || pqSig.alg !== PQ_SIGN_ALG) return false;
  if (!(digestBytes instanceof Uint8Array) || digestBytes.length === 0) return false;
  if (!isHexLen(pqSig.pub, PUB_LEN) || !isHexLen(pqSig.sig, SIG_LEN)) return false;
  try {
    return slh_dsa_sha2_128f.verify(hexToBytes(pqSig.sig), digestBytes, hexToBytes(pqSig.pub));
  } catch {
    return false;
  }
}

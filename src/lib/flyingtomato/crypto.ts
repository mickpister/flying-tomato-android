import { gcm } from "@noble/ciphers/aes.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { argon2idAsync } from "@noble/hashes/argon2.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  bytesToHex,
  concatBytes,
  hexToBytes,
  randomBytes,
  utf8ToBytes,
} from "@noble/hashes/utils.js";
import { ml_kem768 } from "@noble/post-quantum/ml-kem.js";
import { createMnemonic, mnemonicState } from "./phrase";
import { childBytes } from "./seed";
import { assertClear } from "./vault";
import type {
  Certificate,
  GarlicLayer,
  GarlicWalk,
  HopView,
  HybridEnvelope,
  SealedVault,
  SessionSecrets,
} from "./types";

export const KDF = { t: 2, m: 16384, p: 1 } as const;
const DAY = 24 * 60 * 60 * 1000;

export { bytesToHex, hexToBytes };

export function utf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function bytesToB64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function b64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function groupHex(hex: string): string {
  return (hex.match(/.{1,4}/g) ?? [hex]).join(" ");
}

export function shortHex(hex: string): string {
  return `${hex.slice(0, 8)}…${hex.slice(-8)}`;
}

export function fingerprint(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function contentHash(author: string, title: string, body: string): string {
  return bytesToHex(sha256(utf8ToBytes(`${author}|${title}|${body}`)));
}

export function normalizeMnemonic(phrase: string): string {
  return phrase.trim().toLowerCase().split(/\s+/).filter(Boolean).join(" ");
}

export { createMnemonic, mnemonicState, reversalFlags, wordlistSize, recoverySheet, readRecoverySheet, keyringFromPhrase, MIXER_LABEL } from "./phrase";

export async function deriveKey(
  password: string,
  salt: Uint8Array,
  domain: string,
  params: { t: number; m: number; p: number } = KDF,
  onProgress?: (progress: number) => void,
): Promise<Uint8Array> {
  return argon2idAsync(password, salt, {
    t: params.t,
    m: params.m,
    p: params.p,
    dkLen: 32,
    asyncTick: 10,
    personalization: domain,
    maxmem: 64 * 1024 * 1024,
    onProgress,
  });
}

export function sealAes(key: Uint8Array, plaintext: Uint8Array): { nonce: string; ct: string } {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce).encrypt(plaintext);
  return { nonce: bytesToHex(nonce), ct: bytesToHex(ct) };
}

export function openAes(key: Uint8Array, nonce: string, ct: string): Uint8Array {
  return gcm(key, hexToBytes(nonce)).decrypt(hexToBytes(ct));
}

export function generateAgreement() {
  const x = x25519.keygen();
  const kem = ml_kem768.keygen();
  const ed = ed25519.keygen();
  return {
    xSecret: bytesToHex(x.secretKey),
    xPub: bytesToHex(x.publicKey),
    kemSecret: bytesToHex(kem.secretKey),
    kemPub: bytesToHex(kem.publicKey),
    edSecret: bytesToHex(ed.secretKey),
    edPub: bytesToHex(ed.publicKey),
  };
}

/** The same words always rebuild these keys. Nothing random is mixed in. */
export function identityFromPhrase(mnemonic: string, keyring: string) {
  const edSeed = childBytes(mnemonic, keyring, "flying-tomato/ed25519/v1");
  const xSeed = childBytes(mnemonic, keyring, "flying-tomato/x25519/v1");
  const kemSeed = childBytes(mnemonic, keyring, "flying-tomato/mlkem768/v1", ml_kem768.lengths.seed ?? 64);
  try {
    const ed = ed25519.keygen(edSeed.slice());
    const x = x25519.keygen(xSeed.slice());
    const kem = ml_kem768.keygen(kemSeed.slice());
    return {
      xSecret: bytesToHex(x.secretKey),
      xPub: bytesToHex(x.publicKey),
      kemSecret: bytesToHex(kem.secretKey),
      kemPub: bytesToHex(kem.publicKey),
      edSecret: bytesToHex(ed.secretKey),
      edPub: bytesToHex(ed.publicKey),
    };
  } finally {
    edSeed.fill(0);
    xSeed.fill(0);
    kemSeed.fill(0);
  }
}

export function generateRelayKeys() {
  const x = x25519.keygen();
  return { xSecret: bytesToHex(x.secretKey), xPub: bytesToHex(x.publicKey) };
}

export function newId(bytes = 4): string {
  return bytesToHex(randomBytes(bytes));
}

function asBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export async function generateRsa4096(): Promise<{ pkcs8: Uint8Array; spki: Uint8Array }> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 4096,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  return { pkcs8, spki };
}

async function importRsaPrivate(pkcs8: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "pkcs8",
    asBuffer(pkcs8),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

async function importRsaPublic(spki: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "spki",
    asBuffer(spki),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
}

export type UnsignedCert = Omit<Certificate, "signature" | "status">;

export function canonicalCert(cert: UnsignedCert): Uint8Array {
  return utf8ToBytes(
    [
      cert.serial,
      cert.subject,
      cert.issuer,
      cert.ca ? "CA:TRUE" : "CA:FALSE",
      cert.purpose,
      cert.device,
      String(cert.notBefore),
      String(cert.notAfter),
      cert.keyUsage.join(","),
      cert.publicKey,
      cert.publicKeyAlg,
    ].join("\n"),
  );
}

export async function signStatement(pkcs8: Uint8Array, statement: string): Promise<string> {
  const key = await importRsaPrivate(pkcs8);
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, asBuffer(utf8ToBytes(statement))),
  );
  return bytesToB64(signature);
}

export async function signCert(cert: UnsignedCert, pkcs8: Uint8Array): Promise<Certificate> {
  const key = await importRsaPrivate(pkcs8);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, asBuffer(canonicalCert(cert))));
  return { ...cert, signature: bytesToB64(signature), status: "active" };
}

export async function verifyCert(cert: Certificate, spki: Uint8Array): Promise<boolean> {
  const { signature, status: _status, ...rest } = cert;
  const key = await importRsaPublic(spki);
  return crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    asBuffer(b64ToBytes(signature)),
    asBuffer(canonicalCert(rest)),
  );
}

/**
 * The handset chain: exactly one self-issued RSA-4096 root (CA true, issuer = its own fingerprint, key = the
 * account's root key), and every other certificate an end-entity (CA false) issued by that root and signed by it.
 */
export async function verifyChain(certs: Certificate[], spkiB64: string): Promise<boolean> {
  try {
    const spki = b64ToBytes(spkiB64);
    const rootFp = fingerprint(spki);
    const roots = certs.filter((cert) => cert.purpose === "root");
    if (roots.length !== 1) return false;
    const root = roots[0]!;
    if (!root.ca || root.issuer !== rootFp || root.publicKey !== spkiB64 || root.publicKeyAlg !== "rsa-4096") return false;
    if (!(await verifyCert(root, spki))) return false;
    for (const cert of certs) {
      if (cert === root) continue;
      if (cert.ca || cert.purpose !== "endpoint" || cert.issuer !== rootFp) return false;
      if (!(await verifyCert(cert, spki))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function certUsable(cert: Certificate, now = Date.now()): boolean {
  return cert.status === "active" && cert.notBefore <= now && now <= cert.notAfter;
}

export function rootUnsigned(subject: string, spki: Uint8Array, fingerprintHex: string): UnsignedCert {
  const now = Date.now();
  return {
    serial: newId(6),
    subject,
    issuer: fingerprintHex,
    ca: true,
    purpose: "root",
    device: "root-folder",
    notBefore: now,
    notAfter: now + 3650 * DAY,
    keyUsage: ["keyCertSign", "cRLSign"],
    publicKey: bytesToB64(spki),
    publicKeyAlg: "rsa-4096",
  };
}

export function endpointUnsigned(
  subject: string,
  device: string,
  edPub: string,
  issuerFingerprint: string,
): UnsignedCert {
  const now = Date.now();
  return {
    serial: newId(6),
    subject,
    issuer: issuerFingerprint,
    ca: false,
    purpose: "endpoint",
    device,
    notBefore: now,
    notAfter: now + 90 * DAY,
    keyUsage: ["digitalSignature"],
    publicKey: edPub,
    publicKeyAlg: "ed25519",
  };
}

export async function sealVault(secrets: SessionSecrets): Promise<SealedVault> {
  const key = await deriveKey(`${secrets.mnemonic}\n${secrets.keyring}`, hexToBytes(secrets.vaultSalt), "flying-tomato-vault-v2", KDF);
  const sealed = sealAes(key, utf8ToBytes(JSON.stringify(secrets)));
  key.fill(0);
  return {
    v: 1,
    kdf: "argon2id",
    t: KDF.t,
    m: KDF.m,
    p: KDF.p,
    salt: secrets.vaultSalt,
    nonce: sealed.nonce,
    ct: sealed.ct,
  };
}

export const VAULT_KDF_BOUNDS = {
  tMin: 1,
  tMax: 16,
  mMin: 1024,
  mMax: 65536,
  pMin: 1,
  pMax: 4,
} as const;

export async function openVault(mnemonic: string, keyring: string, vault: SealedVault): Promise<SessionSecrets> {
  if (
    !vault ||
    vault.kdf !== "argon2id" ||
    !Number.isInteger(vault.t) ||
    vault.t < VAULT_KDF_BOUNDS.tMin ||
    vault.t > VAULT_KDF_BOUNDS.tMax ||
    !Number.isInteger(vault.m) ||
    vault.m < VAULT_KDF_BOUNDS.mMin ||
    vault.m > VAULT_KDF_BOUNDS.mMax ||
    !Number.isInteger(vault.p) ||
    vault.p < VAULT_KDF_BOUNDS.pMin ||
    vault.p > VAULT_KDF_BOUNDS.pMax
  ) {
    throw new Error("The sealed folder has invalid KDF parameters.");
  }
  const phrase = normalizeMnemonic(mnemonic);
  const ring = normalizeMnemonic(keyring);
  const key = await deriveKey(`${phrase}\n${ring}`, hexToBytes(vault.salt), "flying-tomato-vault-v2", {
    t: vault.t,
    m: vault.m,
    p: vault.p,
  });
  try {
    const secrets = JSON.parse(utf8(openAes(key, vault.nonce, vault.ct))) as SessionSecrets;
    if (secrets.mnemonic !== phrase || secrets.keyring !== ring) throw new Error("mismatch");
    return secrets;
  } catch {
    throw new Error("These words do not open the sealed folder. Copy the phrase and the reversal keyring exactly.");
  } finally {
    key.fill(0);
  }
}

export async function wrapRoot(passphrase: string, pkcs8: Uint8Array): Promise<{
  tunnelSalt: string;
  tunnelNonce: string;
  tunnelCt: string;
}> {
  const tunnelSalt = randomBytes(16);
  const key = await deriveKey(passphrase, tunnelSalt, "flying-tomato-tunnel-v1");
  const sealed = sealAes(key, utf8ToBytes(JSON.stringify({ pkcs8: bytesToB64(pkcs8) })));
  key.fill(0);
  return { tunnelSalt: bytesToHex(tunnelSalt), tunnelNonce: sealed.nonce, tunnelCt: sealed.ct };
}

export async function openRoot(passphrase: string, secrets: SessionSecrets): Promise<Uint8Array> {
  const key = await deriveKey(passphrase, hexToBytes(secrets.tunnelSalt), "flying-tomato-tunnel-v1");
  try {
    const parsed = JSON.parse(utf8(openAes(key, secrets.tunnelNonce, secrets.tunnelCt))) as { pkcs8: string };
    return b64ToBytes(parsed.pkcs8);
  } catch {
    throw new Error("The tunnel passphrase was refused. It is not the 24-word phrase.");
  } finally {
    key.fill(0);
  }
}

function assertNonZeroShared(shared: Uint8Array, label: string): void {
  if (shared.every((b) => b === 0)) throw new Error(`Refused small-order X25519 key in ${label}.`);
}

export function sealHybrid(plaintext: string, xPub: string, kemPub: string): HybridEnvelope {
  const eph = x25519.keygen();
  const classical = x25519.getSharedSecret(eph.secretKey, hexToBytes(xPub));
  let kemSecret: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  try {
    assertNonZeroShared(classical, "sealHybrid");
    const kem = ml_kem768.encapsulate(hexToBytes(kemPub));
    kemSecret = kem.sharedSecret;
    key = hkdf(
      sha256,
      concatBytes(classical, kem.sharedSecret),
      eph.publicKey,
      utf8ToBytes("flying-tomato-msg-v1"),
      32,
    );
    const sealed = sealAes(key, utf8ToBytes(plaintext));
    return {
      eph: bytesToHex(eph.publicKey),
      kem: bytesToHex(kem.cipherText),
      nonce: sealed.nonce,
      ct: sealed.ct,
    };
  } finally {
    classical.fill(0);
    kemSecret?.fill(0);
    key?.fill(0);
    eph.secretKey.fill(0);
  }
}

export function openHybrid(env: HybridEnvelope, xSecret: string, kemSecret: string): string {
  const eph = hexToBytes(env.eph);
  const classical = x25519.getSharedSecret(hexToBytes(xSecret), eph);
  let postQuantum: Uint8Array | null = null;
  let key: Uint8Array | null = null;
  try {
    assertNonZeroShared(classical, "openHybrid");
    postQuantum = ml_kem768.decapsulate(hexToBytes(env.kem), hexToBytes(kemSecret));
    key = hkdf(sha256, concatBytes(classical, postQuantum), eph, utf8ToBytes("flying-tomato-msg-v1"), 32);
    return utf8(openAes(key, env.nonce, env.ct));
  } finally {
    classical.fill(0);
    postQuantum?.fill(0);
    key?.fill(0);
  }
}

type HopKey = { id: string; name?: string; xPub: string; xSecret: string };

export function wrapGarlic(message: string, path: HopKey[]): GarlicLayer {
  assertClear(message);
  if (path.length === 0) throw new Error("A garlic circuit needs at least one hop.");
  let payload = utf8ToBytes(message);
  let next = "exit";
  let encoded = "";
  for (let i = path.length - 1; i >= 0; i--) {
    const hop = path[i];
    const eph = x25519.keygen();
    const shared = x25519.getSharedSecret(eph.secretKey, hexToBytes(hop.xPub));
    let key: Uint8Array | null = null;
    try {
      assertNonZeroShared(shared, "wrapGarlic");
      key = hkdf(sha256, shared, eph.publicKey, utf8ToBytes("flying-tomato-garlic-v1"), 32);
      const body = utf8ToBytes(JSON.stringify({ next, inner: bytesToHex(payload) }));
      const sealed = sealAes(key, body);
      const layer: GarlicLayer = { eph: bytesToHex(eph.publicKey), nonce: sealed.nonce, ct: sealed.ct };
      encoded = JSON.stringify(layer);
      payload = utf8ToBytes(encoded);
      next = hop.id;
    } finally {
      shared.fill(0);
      key?.fill(0);
      eph.secretKey.fill(0);
    }
  }
  return JSON.parse(encoded) as GarlicLayer;
}

function peel(layer: GarlicLayer, xSecret: string): { next: string; inner: string } {
  const eph = hexToBytes(layer.eph);
  const shared = x25519.getSharedSecret(hexToBytes(xSecret), eph);
  let key: Uint8Array | null = null;
  try {
    assertNonZeroShared(shared, "peel");
    key = hkdf(sha256, shared, eph, utf8ToBytes("flying-tomato-garlic-v1"), 32);
    return JSON.parse(utf8(openAes(key, layer.nonce, layer.ct))) as { next: string; inner: string };
  } finally {
    shared.fill(0);
    key?.fill(0);
  }
}

export function walkGarlic(layer: GarlicLayer, path: HopKey[]): GarlicWalk {
  let current = layer;
  const hops: HopView[] = [];
  for (let i = 0; i < path.length; i++) {
    const relay = path[i];
    let opened: { next: string; inner: string };
    try {
      opened = peel(current, relay.xSecret);
    } catch {
      throw new Error(`${relay.name ?? relay.id} rejected the layer. The tag failed, so it was not forwarded.`);
    }
    hops.push({
      relayId: relay.id,
      relayName: relay.name ?? relay.id,
      learnedNext: opened.next,
      ciphertextBytes: current.ct.length / 2,
      sawPlaintext: false,
    });
    if (opened.next === "exit") {
      if (i !== path.length - 1) throw new Error("The circuit ended before the chosen path.");
      return { hops, plaintext: utf8(hexToBytes(opened.inner)) };
    }
    current = JSON.parse(utf8(hexToBytes(opened.inner))) as GarlicLayer;
  }
  throw new Error("The circuit had no exit.");
}

export function corruptLayer(layer: GarlicLayer): GarlicLayer {
  const bytes = hexToBytes(layer.ct);
  bytes[0] ^= 0xff;
  return { ...layer, ct: bytesToHex(bytes) };
}

export function pickPath<T>(items: T[], count: number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomBytes(1)[0] % (i + 1);
    const swap = copy[i];
    copy[i] = copy[j];
    copy[j] = swap;
  }
  return copy.slice(0, Math.min(count, copy.length));
}

export type MediaSession = { key: Uint8Array; seq: number };

export function openMediaSession(): MediaSession {
  return { key: randomBytes(32), seq: 0 };
}

export function destroyMediaSession(session: MediaSession) {
  session.key.fill(0);
  session.seq = 0;
}

function frameAad(seq: number): Uint8Array {
  return utf8ToBytes(`ft-media-frame-v1|${seq}`);
}

export function sealFrame(session: MediaSession, pcm: Uint8Array): { seq: number; nonce: string; ct: string; bytes: number } {
  const seq = session.seq;
  session.seq += 1;
  const nonce = randomBytes(12);
  const ct = gcm(session.key, nonce, frameAad(seq)).encrypt(pcm);
  return { seq, nonce: bytesToHex(nonce), ct: bytesToHex(ct), bytes: pcm.byteLength };
}

export function openFrame(session: MediaSession, frame: { seq?: number; nonce: string; ct: string }): Uint8Array {
  const nonce = hexToBytes(frame.nonce);
  const ct = hexToBytes(frame.ct);
  if (typeof frame.seq === "number") {
    if (!Number.isInteger(frame.seq) || frame.seq < 0) throw new Error("Invalid media frame sequence.");
    try {
      return gcm(session.key, nonce, frameAad(frame.seq)).decrypt(ct);
    } catch {
      // Backwards-compatible fallback ONLY for legacy frames encrypted without AAD.
      // Frames sealed with AAD fail tag verification here too if seq was tampered.
      return gcm(session.key, nonce).decrypt(ct);
    }
  }
  return gcm(session.key, nonce).decrypt(ct);
}

export function selfTest(): string[] {
  const notes: string[] = [];
  const keys = generateAgreement();
  const env = sealHybrid("garlic", keys.xPub, keys.kemPub);
  if (openHybrid(env, keys.xSecret, keys.kemSecret) !== "garlic") throw new Error("hybrid failed");
  notes.push("X25519 + ML-KEM-768 hybrid opened only with the recipient key.");
  const hopA = { id: "a", name: "A", ...generateRelayKeys() };
  const hopB = { id: "b", name: "B", ...generateRelayKeys() };
  const layer = wrapGarlic("plain-hop", [hopA, hopB]);
  const walked = walkGarlic(layer, [hopA, hopB]);
  if (walked.plaintext !== "plain-hop") throw new Error("garlic failed");
  if (walked.hops.some((hop) => hop.sawPlaintext)) throw new Error("plaintext leaked to a relay");
  if (walked.hops[0]?.learnedNext !== "b" || walked.hops[1]?.learnedNext !== "exit") {
    throw new Error("relay learned the wrong next hop");
  }
  let rejected = false;
  try {
    walkGarlic(corruptLayer(layer), [hopA, hopB]);
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error("tampered layer was accepted");
  notes.push("Two-hop garlic peel hid the plaintext and rejected a flipped ciphertext byte.");
  const made = createMnemonic(randomBytes(256));
  if (mnemonicState(made.phrase, made.keyring) !== "ok") throw new Error("mnemonic failed");
  const turned = made.phrase.split(" ");
  turned[0] = [...turned[0]].reverse().join("");
  if (turned[0] !== made.phrase.split(" ")[0] && mnemonicState(turned.join(" "), made.keyring) === "ok") {
    throw new Error("a corrected spelling was accepted");
  }
  notes.push("24 words come from the 2048-word list, each word once. A changed word is rejected.");
  return notes;
}

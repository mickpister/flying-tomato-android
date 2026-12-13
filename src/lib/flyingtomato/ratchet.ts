import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { bytesToB64, b64ToBytes, utf8 } from "./crypto";
import { childBytes } from "./seed";

type Skipped = { dh: string; n: number; mk: string };

type RatchetState = {
  dhSecret: string;
  dhPublic: string;
  dhRemote: string | null;
  root: string;
  ckSend: string | null;
  ckRecv: string | null;
  ns: number;
  nr: number;
  pn: number;
  skipped: Skipped[];
};

type Packet = { dh: string; pn: number; n: number; nonce: string; ct: string };

const MAX_SKIP = 40;
const HEX64 = /^[0-9a-f]{64}$/i;
const HEX24 = /^[0-9a-f]{24}$/i;
const HEX_CT = /^[0-9a-f]{32,}$/i;

function assertNonZeroShared(shared: Uint8Array, label: string): void {
  if (shared.every((b) => b === 0)) throw new Error(`Refused small-order X25519 key in ${label}.`);
}

function kdfRk(root: Uint8Array, dh: Uint8Array): [Uint8Array, Uint8Array] {
  const out = hkdf(sha256, dh, root, utf8ToBytes("flying-tomato/dr-rk"), 64);
  return [out.slice(0, 32), out.slice(32)];
}

function kdfCk(ck: Uint8Array): { mk: Uint8Array; next: Uint8Array } {
  return { mk: hmac(sha256, ck, Uint8Array.of(1)), next: hmac(sha256, ck, Uint8Array.of(2)) };
}

function sharedRoot(ourSecret: string, ourPublic: string, theirPublic: string): Uint8Array {
  const shared = x25519.getSharedSecret(hexToBytes(ourSecret), hexToBytes(theirPublic));
  try {
    assertNonZeroShared(shared, "ratchet.sharedRoot");
    const pubs = [ourPublic.toLowerCase(), theirPublic.toLowerCase()].sort();
    return hkdf(sha256, shared, utf8ToBytes(pubs.join("|")), utf8ToBytes("flying-tomato/ratchet-root/v1"), 32);
  } finally {
    shared.fill(0);
  }
}

function initChain(sk: Uint8Array, senderPub: string, receiverPub: string): Uint8Array {
  return hkdf(
    sha256,
    sk,
    utf8ToBytes(`${senderPub.toLowerCase()}->${receiverPub.toLowerCase()}`),
    utf8ToBytes("flying-tomato/dr-init-ck/v1"),
    32,
  );
}

/**
 * Deterministic role tie-breaker on public agreement keys prevents simultaneous-initiation deadlock:
 * - Initiator (lexicographically smaller pubkey) steps immediately to a fresh ephemeral DH key and
 *   pre-derives the responder's initial receive chain so concurrent first messages from the responder
 *   decrypt cleanly before the responder ratchets.
 * - Responder starts with its static DH key and an initial send chain matching the initiator's receive
 *   chain, then performs the first DH ratchet step as soon as the initiator's message arrives.
 */
function initSession(ourSecret: string, ourPublic: string, theirPublic: string): RatchetState {
  const sk = sharedRoot(ourSecret, ourPublic, theirPublic);
  try {
    const ours = ourPublic.toLowerCase();
    const theirs = theirPublic.toLowerCase();
    if (ours < theirs) {
      const eph = x25519.keygen();
      const dh = x25519.getSharedSecret(eph.secretKey, hexToBytes(theirs));
      try {
        assertNonZeroShared(dh, "ratchet.initSession");
        const [root, ckSend] = kdfRk(sk, dh);
        const ckRecv = initChain(sk, theirs, ours);
        return {
          dhSecret: bytesToHex(eph.secretKey),
          dhPublic: bytesToHex(eph.publicKey),
          dhRemote: theirs,
          root: bytesToHex(root),
          ckSend: bytesToHex(ckSend),
          ckRecv: bytesToHex(ckRecv),
          ns: 0,
          nr: 0,
          pn: 0,
          skipped: [],
        };
      } finally {
        eph.secretKey.fill(0);
        dh.fill(0);
      }
    }
    const ckSend = initChain(sk, ours, theirs);
    return {
      dhSecret: ourSecret,
      dhPublic: ours,
      dhRemote: null,
      root: bytesToHex(sk),
      ckSend: bytesToHex(ckSend),
      ckRecv: null,
      ns: 0,
      nr: 0,
      pn: 0,
      skipped: [],
    };
  } finally {
    sk.fill(0);
  }
}

function cloneState(state: RatchetState): RatchetState {
  return {
    ...state,
    skipped: state.skipped.map((item) => ({ ...item })),
  };
}

function dhRatchet(state: RatchetState, remote: string) {
  const remoteNorm = remote.toLowerCase();
  state.pn = state.ns;
  state.ns = 0;
  state.nr = 0;
  state.dhRemote = remoteNorm;
  const first = x25519.getSharedSecret(hexToBytes(state.dhSecret), hexToBytes(remoteNorm));
  try {
    assertNonZeroShared(first, "ratchet.dhRatchet.recv");
    const [root1, ckRecv] = kdfRk(hexToBytes(state.root), first);
    state.root = bytesToHex(root1);
    state.ckRecv = bytesToHex(ckRecv);
  } finally {
    first.fill(0);
  }
  const next = x25519.keygen();
  const second = x25519.getSharedSecret(next.secretKey, hexToBytes(remoteNorm));
  try {
    assertNonZeroShared(second, "ratchet.dhRatchet.send");
    const [root2, ckSend] = kdfRk(hexToBytes(state.root), second);
    state.root = bytesToHex(root2);
    state.ckSend = bytesToHex(ckSend);
    state.dhSecret = bytesToHex(next.secretKey);
    state.dhPublic = bytesToHex(next.publicKey);
  } finally {
    next.secretKey.fill(0);
    second.fill(0);
  }
}

function skip(state: RatchetState, until: number) {
  if (!state.ckRecv) return;
  if (until < state.nr) return;
  if (until - state.nr > MAX_SKIP) throw new Error("The ratchet skipped too far.");
  while (state.nr < until) {
    const { mk, next } = kdfCk(hexToBytes(state.ckRecv));
    state.skipped.push({ dh: (state.dhRemote ?? "").toLowerCase(), n: state.nr, mk: bytesToHex(mk) });
    mk.fill(0);
    state.ckRecv = bytesToHex(next);
    state.nr += 1;
    if (state.skipped.length > MAX_SKIP) state.skipped.shift();
  }
}

function encrypt(state: RatchetState, text: string): string {
  if (!state.ckSend || !state.dhPublic) throw new Error("The send chain is not ready.");
  const { mk, next } = kdfCk(hexToBytes(state.ckSend));
  const header = { dh: state.dhPublic, pn: state.pn, n: state.ns };
  state.ns += 1;
  state.ckSend = bytesToHex(next);
  const nonce = randomBytes(12);
  const aad = utf8ToBytes(JSON.stringify(header));
  const ct = gcm(mk, nonce, aad).encrypt(utf8ToBytes(text));
  mk.fill(0);
  const packet: Packet = { ...header, nonce: bytesToHex(nonce), ct: bytesToHex(ct) };
  return `dr1:${bytesToB64(utf8ToBytes(JSON.stringify(packet)))}`;
}

function decrypt(state: RatchetState, payload: string): string {
  if (!payload.startsWith("dr1:")) throw new Error("Not a ratchet letter.");
  const packet = JSON.parse(utf8(b64ToBytes(payload.slice(4)))) as Packet;
  if (
    !packet ||
    typeof packet.dh !== "string" ||
    !HEX64.test(packet.dh) ||
    !Number.isInteger(packet.n) ||
    packet.n < 0 ||
    !Number.isInteger(packet.pn) ||
    packet.pn < 0 ||
    typeof packet.nonce !== "string" ||
    !HEX24.test(packet.nonce) ||
    typeof packet.ct !== "string" ||
    packet.ct.length % 2 !== 0 ||
    !HEX_CT.test(packet.ct)
  ) {
    throw new Error("Malformed ratchet packet.");
  }
  const packetDh = packet.dh.toLowerCase();
  const skipped = state.skipped.findIndex((item) => item.dh.toLowerCase() === packetDh && item.n === packet.n);
  if (skipped >= 0) {
    const mk = hexToBytes(state.skipped[skipped].mk);
    const plain = open(mk, packet);
    state.skipped.splice(skipped, 1);
    return plain;
  }
  const currentRemote = state.dhRemote?.toLowerCase() ?? null;
  if (packetDh !== currentRemote) {
    skip(state, packet.pn);
    dhRatchet(state, packetDh);
  } else if (packet.n < state.nr) {
    throw new Error("Duplicate or out-of-order ratchet message.");
  }
  skip(state, packet.n);
  if (!state.ckRecv) throw new Error("The receive chain is not ready.");
  const { mk, next } = kdfCk(hexToBytes(state.ckRecv));
  const plain = open(mk, packet);
  state.ckRecv = bytesToHex(next);
  state.nr += 1;
  return plain;
}

function open(mk: Uint8Array, packet: Packet): string {
  const header = { dh: packet.dh, pn: packet.pn, n: packet.n };
  try {
    return utf8(gcm(mk, hexToBytes(packet.nonce), utf8ToBytes(JSON.stringify(header))).decrypt(hexToBytes(packet.ct)));
  } finally {
    mk.fill(0);
  }
}

function sessions(mnemonic: string, keyring: string, blob: string | undefined): Record<string, RatchetState> {
  if (!blob) return {};
  const key = childBytes(mnemonic, keyring, "flying-tomato/ratchet-store/v1");
  try {
    const parsed = JSON.parse(blob) as { nonce: string; ct: string };
    return JSON.parse(utf8(gcm(key, hexToBytes(parsed.nonce)).decrypt(b64ToBytes(parsed.ct)))) as Record<string, RatchetState>;
  } finally {
    key.fill(0);
  }
}

function save(mnemonic: string, keyring: string, map: Record<string, RatchetState>): string {
  const key = childBytes(mnemonic, keyring, "flying-tomato/ratchet-store/v1");
  try {
    const nonce = randomBytes(12);
    const ct = gcm(key, nonce).encrypt(utf8ToBytes(JSON.stringify(map)));
    return JSON.stringify({ nonce: bytesToHex(nonce), ct: bytesToB64(ct) });
  } finally {
    key.fill(0);
  }
}

export function sealRatchet(
  mnemonic: string,
  keyring: string,
  blob: string | undefined,
  peer: string,
  ourSecret: string,
  ourPublic: string,
  theirPublic: string,
  text: string,
): { payload: string; blob: string } {
  const map = sessions(mnemonic, keyring, blob);
  const state = map[peer] ? cloneState(map[peer]) : initSession(ourSecret, ourPublic, theirPublic);
  const payload = encrypt(state, text);
  map[peer] = state;
  return { payload, blob: save(mnemonic, keyring, map) };
}

export function openRatchet(
  mnemonic: string,
  keyring: string,
  blob: string | undefined,
  peer: string,
  ourSecret: string,
  ourPublic: string,
  theirPublic: string,
  payload: string,
): { text: string; blob: string } {
  const map = sessions(mnemonic, keyring, blob);
  const candidate = map[peer] ? cloneState(map[peer]) : initSession(ourSecret, ourPublic, theirPublic);
  // Atomic: decrypt operates solely on the cloned candidate; map[peer] is only
  // updated and persisted after AEAD verification succeeds.
  const text = decrypt(candidate, payload);
  map[peer] = candidate;
  return { text, blob: save(mnemonic, keyring, map) };
}

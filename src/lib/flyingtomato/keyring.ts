/**
 * The keyring: every contact this phone accepted, with a certificate in each direction.
 *
 *   issued    this phone's signature over the contact's keys, made when the chat was accepted
 *   received  the contact's signature over this phone's keys, carried back in their "ready" note
 *
 * When both are present the pair is mutual: each side has signed the other's certificate, and either can show the
 * other's signature to prove the introduction happened with these exact keys. A later key change for a known contact
 * is never taken silently; it comes back to the person as a key-change request.
 *
 * The keyring is sealed at rest with AES-256-GCM under a key derived from the recovery phrase (HKDF info
 * "flying-tomato/keyring-store/v1"), so the list of who this person talks to is unreadable without the 24 words. The sealed
 * blob is also what goes to a person's own container as a backup: the container holds it, the phrase opens it, and
 * neither alone restores it.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { isHex } from "./contract.mjs";
import { isRecord, keepRead, keepWrite } from "./keep.ts";
import { isValidEdPub, verifyEdStrict } from "./nodeid.mjs";

export const KEYRING_INFO = "flying-tomato/keyring-store/v1";
const STORE_KEY = "flyingtomato.keyring.v1";
const MAX_ENTRIES = 5000;

export type Keys = { edPub: string; xPub: string; kemPub: string; handle: string };
export type Cert = { v: 1; signer: string; subject: string; handle: string; xPub: string; kemPub: string; ts: number; sig: string };
export type Entry = Keys & { address: string; issued: Cert; received?: Cert; at: number };

export const certLine = (c: Omit<Cert, "sig">) => `flying-tomato-cert-v1|${c.signer}|${c.subject}|${c.handle}|${c.xPub}|${c.kemPub}|${c.ts}`;

/** This phone's signature over someone's keys. */
export function certify(edSecret: string, signer: string, subject: Keys, ts = Date.now()): Cert {
  const body = { v: 1 as const, signer, subject: subject.edPub, handle: subject.handle, xPub: subject.xPub, kemPub: subject.kemPub, ts };
  return { ...body, sig: bytesToHex(ed25519.sign(utf8ToBytes(certLine(body)), hexToBytes(edSecret))) };
}

/** True when the certificate is well formed, signed by `signer` (strict Ed25519), and names exactly `subject`'s current keys. */
export function checkCert(raw: unknown, signer: string, subject: Keys): raw is Cert {
  try {
    if (!isValidEdPub(signer) || !isValidEdPub(subject?.edPub)) return false;
    if (!isRecord(raw) || raw.v !== 1 || raw.signer !== signer || raw.subject !== subject.edPub) return false;
    if (raw.xPub !== subject.xPub || raw.kemPub !== subject.kemPub || raw.handle !== subject.handle) return false;
    if (typeof raw.ts !== "number" || !isHex(raw.sig, 64)) return false;
    return verifyEdStrict(hexToBytes(raw.sig as string), utf8ToBytes(certLine(raw as unknown as Cert)), hexToBytes(signer));
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ sealing

export function sealRing(key: Uint8Array, entries: Record<string, Entry>): string {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce).encrypt(utf8ToBytes(JSON.stringify(entries)));
  return JSON.stringify({ v: 1, nonce: bytesToHex(nonce), ct: bytesToHex(ct) });
}

export function openRing(key: Uint8Array, blob: string): Record<string, Entry> {
  const parsed = JSON.parse(blob) as { v?: unknown; nonce?: unknown; ct?: unknown };
  if (parsed.v !== 1 || !isHex(parsed.nonce, 12) || typeof parsed.ct !== "string") throw new Error("That is not a keyring.");
  const plain = gcm(key, hexToBytes(parsed.nonce as string)).decrypt(hexToBytes(parsed.ct));
  const map = JSON.parse(new TextDecoder().decode(plain)) as unknown;
  if (!isRecord(map)) throw new Error("That is not a keyring.");
  return map as Record<string, Entry>;
}

// ---------------------------------------------------------- the open keyring

type Open = { key: Uint8Array; self: { edSecret: string } & Keys; entries: Record<string, Entry> };
let open: Open | null = null;

/** Opens the keyring for this session. A keyring sealed under another phrase is set aside, never overwritten. */
export function bindKeyring(key: Uint8Array, self: { edSecret: string } & Keys): void {
  const blob = keepRead<string>(STORE_KEY, "", (v): v is string => typeof v === "string");
  let entries: Record<string, Entry> = {};
  if (blob) {
    try {
      entries = openRing(key, blob);
    } catch {
      keepWrite(`${STORE_KEY}.unopened.${Date.now()}`, blob);
    }
  }
  open = { key: new Uint8Array(key), self, entries };
}

export function unbindKeyring(): void {
  open?.key.fill(0);
  open = null;
}

function save(): boolean {
  if (!open) return false;
  const keys = Object.keys(open.entries);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => (open!.entries[a]?.at ?? 0) - (open!.entries[b]?.at ?? 0));
    for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete open.entries[k];
  }
  return keepWrite(STORE_KEY, sealRing(open.key, open.entries));
}

export function keyringOpen(): boolean {
  return open !== null;
}

export function entryFor(address: string): Entry | null {
  return open?.entries[address] ?? null;
}

export function entryForEdPub(edPub: string): Entry | null {
  if (!open || !edPub) return null;
  const target = edPub.toLowerCase();
  for (const row of Object.values(open.entries)) {
    if (row.edPub.toLowerCase() === target) return row;
  }
  return null;
}

export function entriesByHandle(handle: string): Entry[] {
  if (!open) return [];
  const norm = handle.trim().toLowerCase().replace(/^@/, "");
  return Object.values(open.entries).filter((row) => row.handle.toLowerCase() === norm);
}

export function entries(): Entry[] {
  return open ? Object.values(open.entries) : [];
}

export type Standing = "mutual" | "signed-by-me" | "none";

export function standing(address: string): Standing {
  const row = entryFor(address);
  if (!row) return "none";
  return row.received ? "mutual" : "signed-by-me";
}

/**
 * Signs a contact's keys and keeps them. Returns the certificate to send back to them, or null when a different key
 * is already on file for this address and `replace` was not given (a key change needs the person's say-so).
 */
export function signContact(address: string, keys: Keys, options: { replace?: boolean } = {}): Cert | null {
  if (!open) return null;
  const prior = open.entries[address];
  if (prior && prior.edPub !== keys.edPub && !options.replace) return null;
  const same = prior && prior.edPub === keys.edPub && prior.xPub === keys.xPub && prior.kemPub === keys.kemPub;
  const issued = certify(open.self.edSecret, open.self.edPub, keys);
  open.entries[address] = { ...keys, address, issued, received: same ? prior.received : undefined, at: Date.now() };
  save();
  return issued;
}

/**
 * Offline P2P-resilient certification: if another distinct peer (different edPub) already occupies `address`
 * (e.g. two offline `@bob` contacts when no full node is reachable), stores the second peer under a
 * key-disambiguated slot (`${address}#${edPub.slice(0, 12)}`) so both `@bob` identities coexist without
 * overwriting or colliding.
 */
export function signContactByKey(address: string, keys: Keys): { slot: string; cert: Cert } | null {
  if (!open || !isValidEdPub(keys.edPub)) return null;
  const existingByKey = entryForEdPub(keys.edPub);
  const priorAtAddr = open.entries[address];
  const slot =
    existingByKey
      ? existingByKey.address
      : priorAtAddr && priorAtAddr.edPub !== keys.edPub
        ? `${address}#${keys.edPub.slice(0, 12)}`
        : address;
  const prior = open.entries[slot];
  const same = prior && prior.edPub === keys.edPub && prior.xPub === keys.xPub && prior.kemPub === keys.kemPub;
  const issued = certify(open.self.edSecret, open.self.edPub, keys);
  open.entries[slot] = { ...keys, address: slot, issued, received: same ? prior.received : undefined, at: Date.now() };
  save();
  return { slot, cert: issued };
}

/** Keeps a contact's signature over this phone's keys, if it checks against the contact on file and our keys now. */
export function acceptCertOfMe(address: string, cert: unknown): boolean {
  if (!open) return false;
  const row = open.entries[address];
  if (!row) return false;
  const me: Keys = { edPub: open.self.edPub, xPub: open.self.xPub, kemPub: open.self.kemPub, handle: open.self.handle };
  if (!checkCert(cert, row.edPub, me)) return false;
  open.entries[address] = { ...row, received: cert, at: Date.now() };
  return save();
}

/** True when nothing on file contradicts these keys for this address. */
export function consistent(address: string, keys: Pick<Keys, "edPub" | "xPub" | "kemPub">): boolean {
  const row = entryFor(address);
  return !row || (row.edPub === keys.edPub && row.xPub === keys.xPub && row.kemPub === keys.kemPub);
}

/** The sealed keyring, for a backup on the person's own container. */
export function sealedKeyring(): string | null {
  return open ? sealRing(open.key, open.entries) : null;
}

/** Merges a sealed backup into the open keyring. Entries already here win, so a restore never rolls a key back. */
export function restoreKeyring(blob: string): number {
  if (!open) throw new Error("Open your account first.");
  const incoming = openRing(open.key, blob);
  let added = 0;
  for (const [address, row] of Object.entries(incoming)) {
    if (open.entries[address] || !isRecord(row) || !checkCert(row.issued, open.self.edPub, row)) continue;
    open.entries[address] = row;
    added += 1;
  }
  if (added) save();
  return added;
}

/** Drops a contact from the keyring: both certificates go. True when there was one. */
export function removeEntry(address: string): boolean {
  if (!open || !open.entries[address]) return false;
  delete open.entries[address];
  return save();
}

/** Contacts whose certificate of this phone never arrived, oldest first. */
export function awaitingTheirCert(): Entry[] {
  return entries()
    .filter((row) => !row.received)
    .sort((a, b) => a.at - b.at);
}

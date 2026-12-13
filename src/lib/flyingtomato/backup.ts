/**
 * Backups on the person's own container. Everything sent is sealed first with AES-256-GCM under a key derived from
 * the recovery phrase (HKDF info "flying-tomato/backup/v1"), and the backup's name is bound into the seal. So a container
 * holds ciphertext only: the phrase alone has nothing to open, and the container's copy alone cannot be opened. A
 * restore needs both.
 *
 * Travels only through transport.ts (I2P, the person's own container, admin token), on the existing
 * /v1/seed/mirror and /v1/seed/restore routes.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { restoreKeyring, sealedKeyring } from "./keyring";
import { ask } from "./transport";

export const BACKUP_INFO = "flying-tomato/backup/v1";
export const KEYRING_BACKUP = "ft-keyring-v1";
const MAGIC = utf8ToBytes("FTB1");
const WRONG = "This backup opens only with the recovery phrase that made it.";

let key: Uint8Array | null = null;

/** Called once per sign-in with the phrase-derived key; the store derives it, this module only holds a copy. */
export function bindBackupKey(material: Uint8Array): void {
  key?.fill(0);
  key = new Uint8Array(material);
}

export function unbindBackupKey(): void {
  key?.fill(0);
  key = null;
}

export function backupReady(): boolean {
  return key !== null;
}

const aad = (name: string) => utf8ToBytes(`flying-tomato-backup-v1|${name}`);

export function sealBackup(k: Uint8Array, name: string, plain: Uint8Array): Uint8Array {
  const nonce = randomBytes(12);
  const ct = gcm(k, nonce, aad(name)).encrypt(plain);
  const out = new Uint8Array(MAGIC.length + nonce.length + ct.length);
  out.set(MAGIC, 0);
  out.set(nonce, MAGIC.length);
  out.set(ct, MAGIC.length + nonce.length);
  return out;
}

export function openBackup(k: Uint8Array, name: string, blob: Uint8Array): Uint8Array {
  if (blob.length < MAGIC.length + 12 + 16 || MAGIC.some((b, i) => blob[i] !== b)) throw new Error("That is not a Flying Tomato backup.");
  try {
    return gcm(k, blob.subarray(4, 16), aad(name)).decrypt(blob.subarray(16));
  } catch {
    throw new Error(WRONG);
  }
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function needKey(): Uint8Array {
  if (!key) throw new Error("Open your account first. Backups are sealed with your recovery phrase.");
  return key;
}

/** Seals the bytes with the phrase key and keeps them in the container's private backup. Returns the sealed size. */
export async function backupTo(dest: string, token: string, name: string, plain: Uint8Array): Promise<number> {
  const sealed = sealBackup(needKey(), name, plain);
  await ask(dest, "POST", "/v1/seed/mirror", { token, name, data: toBase64(sealed) });
  return sealed.length;
}

/** Reads a private backup back and opens it with the phrase key. */
export async function restoreFrom(dest: string, token: string, name: string): Promise<Uint8Array> {
  const k = needKey();
  const reply = (await ask(dest, "POST", "/v1/seed/restore", { token, name })) as { data?: unknown };
  if (typeof reply.data !== "string") throw new Error("The container's reply was not readable.");
  return openBackup(k, name, fromBase64(reply.data));
}

/** The keyring (already sealed at rest) goes to the container sealed once more under the backup key. */
export async function backupKeyring(dest: string, token: string): Promise<number> {
  const blob = sealedKeyring();
  if (!blob) throw new Error("Open your account first.");
  return backupTo(dest, token, KEYRING_BACKUP, utf8ToBytes(blob));
}

/** Merges the keyring backup into this phone's keyring. Contacts already here win. Returns how many were added. */
export async function restoreKeyringFrom(dest: string, token: string): Promise<number> {
  const plain = await restoreFrom(dest, token, KEYRING_BACKUP);
  return restoreKeyring(new TextDecoder().decode(plain));
}

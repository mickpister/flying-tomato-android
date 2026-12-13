import { gcm } from "@noble/ciphers/aes.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { bytesToB64, b64ToBytes, utf8 } from "./crypto";
import { childBytes } from "./seed";
import { loadRooms, saveRooms, type ThreadRoom } from "./live-thread";
import type { Shop } from "./market";

const KEY = "tomato.container.v1";

export type ContainerBody = { v: 1; rooms: ThreadRoom[]; shops: Shop[] };

export function sealContainer(mnemonic: string, keyring: string, body: ContainerBody): string {
  const key = childBytes(mnemonic, keyring, "flying-tomato/container/v1");
  try {
    const nonce = randomBytes(12);
    const ct = gcm(key, nonce).encrypt(utf8ToBytes(JSON.stringify(body)));
    return JSON.stringify({ v: 1, magic: "FLYING-TOMATO-CONTAINER", nonce: bytesToHex(nonce), ct: bytesToB64(ct) });
  } finally {
    key.fill(0);
  }
}

export function openContainer(mnemonic: string, keyring: string, file: string): ContainerBody {
  const key = childBytes(mnemonic, keyring, "flying-tomato/container/v1");
  try {
    const parsed = JSON.parse(file) as { magic?: string; nonce?: string; ct?: string };
    if (parsed.magic !== "FLYING-TOMATO-CONTAINER" || !parsed.nonce || !parsed.ct) {
      throw new Error("That file is not a container backup.");
    }
    const body = JSON.parse(utf8(gcm(key, hexToBytes(parsed.nonce)).decrypt(b64ToBytes(parsed.ct)))) as ContainerBody;
    if (body.v !== 1 || !Array.isArray(body.shops)) throw new Error("The container is not readable.");
    return { v: 1, rooms: Array.isArray(body.rooms) ? body.rooms : [], shops: body.shops };
  } catch (err) {
    if (err instanceof Error && /container|not a container/.test(err.message)) throw err;
    throw new Error("The recovery phrase does not open that container.");
  } finally {
    key.fill(0);
  }
}

export function writeContainer(mnemonic: string, keyring: string, shops: Shop[]) {
  const file = sealContainer(mnemonic, keyring, { v: 1, rooms: loadRooms(), shops });
  localStorage.setItem(KEY, file);
}

export function readShops(mnemonic: string, keyring: string): Shop[] {
  const file = localStorage.getItem(KEY);
  if (!file) return [];
  try {
    return openContainer(mnemonic, keyring, file).shops;
  } catch {
    return [];
  }
}

export function exportContainer(mnemonic: string, keyring: string): string {
  const file = localStorage.getItem(KEY);
  if (file) return file;
  return sealContainer(mnemonic, keyring, { v: 1, rooms: loadRooms(), shops: [] });
}

export function restoreContainer(mnemonic: string, keyring: string, file: string, proofs: { tx: string }[]) {
  const body = openContainer(mnemonic, keyring, file);
  for (const shop of body.shops) {
    if (!proofs.some((proof) => proof.tx === shop.proof.tx)) {
      throw new Error("The wallet file does not show payment for this container.");
    }
  }
  if (body.rooms.length) saveRooms(body.rooms);
  writeContainer(mnemonic, keyring, body.shops);
}

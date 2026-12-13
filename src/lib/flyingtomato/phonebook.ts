import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";

export const BOOK_KEY = "flyingtomato.phonebook.v1";
export const NAMES_KEY = "flyingtomato.names.v1";

export type BookCard = {
  phone: string;
  handle: string;
  displayName: string;
  address: string;
  xPub: string;
  kemPub: string;
  edPub: string;
  root: string;
  roll: number;
};

export type NameClaim = {
  handle: string;
  phone: string;
  root: string;
  edPub: string;
};

export function phoneFromRoot(rootFingerprint: string): string {
  const digest = sha256(utf8ToBytes(rootFingerprint));
  let digits = "";
  for (const byte of digest) {
    digits += String(byte % 10);
    if (digits.length === 10) break;
  }
  return digits;
}

export function formatPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length !== 10) return phone;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function read<T>(key: string): T[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write<T>(key: string, value: T[]) {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(key, JSON.stringify(value));
}

export function readBook(): BookCard[] {
  return read<BookCard>(BOOK_KEY);
}

export function writeBook(cards: BookCard[]) {
  write(BOOK_KEY, cards);
}

export function readClaims(): NameClaim[] {
  return read<NameClaim>(NAMES_KEY);
}

export function lookupHandle(handle: string): NameClaim | null {
  return readClaims().find((claim) => claim.handle === handle) ?? null;
}

export function claimHandle(claim: NameClaim) {
  if (typeof localStorage === "undefined") return;
  const claims = readClaims();
  const byHandle = claims.find((item) => item.handle === claim.handle);
  if (byHandle && byHandle.root !== claim.root) {
    throw new Error(
      `@${claim.handle} is already in the phone book as ${formatPhone(byHandle.phone)}. A matching name is not the same person.`,
    );
  }
  const byPhone = claims.find((item) => item.phone === claim.phone && item.root !== claim.root);
  if (byPhone) {
    throw new Error(`This phone book number already has @${byPhone.handle}.`);
  }
  const next = claims.filter((item) => item.root !== claim.root && item.handle !== claim.handle && item.phone !== claim.phone);
  next.push(claim);
  write(NAMES_KEY, next);
}

export function lookupPhone(phone: string): BookCard | null {
  const digits = phone.replace(/\D/g, "");
  return readBook().find((card) => card.phone.replace(/\D/g, "") === digits) ?? null;
}

export function cardsByHandle(handle: string): BookCard[] {
  const norm = handle.trim().toLowerCase().replace(/^@/, "");
  return readBook().filter((card) => card.handle.toLowerCase() === norm);
}

export function upsertBook(
  card: BookCard,
  options: { allowDuplicateHandle?: boolean } = {},
): { changedKeys: boolean; imposter: boolean; phoneChanged: boolean; duplicateHandle?: boolean } {
  const book = readBook();
  const byEd = book.find((item) => item.edPub === card.edPub);
  const byPhone = book.find((item) => item.phone === card.phone);
  const byHandle = book.find((item) => item.handle === card.handle);

  // Same deterministic 10-digit phone with different cryptographic keys is ALWAYS an imposter.
  if (byPhone && (byPhone.root !== card.root || byPhone.edPub !== card.edPub)) {
    return { changedKeys: false, imposter: true, phoneChanged: false };
  }

  // Same edPub updating its card or handle/phone
  if (byEd) {
    if (byEd.root !== card.root) {
      return { changedKeys: false, imposter: true, phoneChanged: false };
    }
    const changedKeys = byEd.xPub !== card.xPub || byEd.kemPub !== card.kemPub || byEd.roll !== card.roll;
    const phoneChanged = byEd.phone !== card.phone;
    writeBook(book.map((item) => (item.edPub === card.edPub ? card : item)));
    return { changedKeys, imposter: false, phoneChanged };
  }

  // Distinct cryptographic identity (different root, edPub, AND deterministic 10-digit phone) sharing a
  // display @handle (e.g. two offline @bob peers when full nodes are unreachable): allow coexistence when
  // allowDuplicateHandle is set (or offline serverless P2P), while keeping strict single-handle collision
  // reporting when callers explicitly inspect single-handle claims.
  if (byHandle && byHandle.phone !== card.phone) {
    if (options.allowDuplicateHandle) {
      writeBook([...book, card]);
      return { changedKeys: false, imposter: false, phoneChanged: false, duplicateHandle: true };
    }
    if (byHandle.root !== card.root || byHandle.edPub !== card.edPub) {
      return { changedKeys: false, imposter: true, phoneChanged: false, duplicateHandle: true };
    }
    const changedKeys = byHandle.xPub !== card.xPub || byHandle.kemPub !== card.kemPub || byHandle.roll !== card.roll;
    writeBook(book.map((item) => (item.handle === card.handle ? card : item)));
    return { changedKeys, imposter: false, phoneChanged: true };
  }

  writeBook([...book, card]);
  return { changedKeys: false, imposter: false, phoneChanged: false };
}

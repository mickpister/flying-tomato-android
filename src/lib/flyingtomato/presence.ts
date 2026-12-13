import type { HybridEnvelope } from "./types";

const PRESENCE_KEY = "flyingtomato.presence.v1";
const MAILBOX_KEY = "flyingtomato.mailbox.v1";
const CHANNEL = "flyingtomato-presence";

export const ONLINE_MS = 18_000;

export type Announcement = {
  address: string;
  handle: string;
  displayName: string;
  xPub: string;
  kemPub: string;
  edPub: string;
  phone?: string;
  roll?: number;
  rollSig?: string;
  root?: string;
  wallets?: { chain: string; address: string; account: number }[];
  listed?: boolean;
  at: number;
};

export type Drop = {
  id: string;
  from: string;
  to: string;
  at: number;
  hops: string[];
  envelope: HybridEnvelope;
};

function readList<T>(key: string): T[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeList<T>(key: string, value: T[]) {
  localStorage.setItem(key, JSON.stringify(value));
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage({ key });
    channel.close();
  } catch {
    // BroadcastChannel is unavailable in a few embedded webviews. storage events still cover other tabs.
  }
}

export function readAnnouncements(): Announcement[] {
  return readList<Announcement>(PRESENCE_KEY).filter(
    (item) => item && typeof item.address === "string" && typeof item.xPub === "string",
  );
}

export function announce(card: Omit<Announcement, "at">): void {
  const next = readAnnouncements().filter((item) => item.address !== card.address);
  next.push({ ...card, at: Date.now() });
  writeList(PRESENCE_KEY, next);
}

export function silence(address: string): void {
  const next = readAnnouncements().map((item) => (item.address === address ? { ...item, at: 0 } : item));
  writeList(PRESENCE_KEY, next);
}

const BLOCK_KEY = "flyingtomato.blocked.v1";
const PRIVATE_KEY = "flyingtomato.private.v1";

export function isPrivate(): boolean {
  return localStorage.getItem(PRIVATE_KEY) === "1";
}

export function setPrivate(on: boolean): void {
  localStorage.setItem(PRIVATE_KEY, on ? "1" : "0");
}

export function readBlocked(): string[] {
  return readList<string>(BLOCK_KEY).filter((item) => typeof item === "string");
}

export function setBlocked(address: string, blocked: boolean): void {
  const next = readBlocked().filter((item) => item !== address);
  if (blocked) next.push(address);
  writeList(BLOCK_KEY, next);
}
export function isOnline(at: number, now = Date.now()): boolean {
  return at > 0 && now - at < ONLINE_MS;
}

export function subscribePresence(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === PRESENCE_KEY || event.key === MAILBOX_KEY || event.key === INVITE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.addEventListener("message", listener);
  } catch {
    channel = null;
  }
  return () => {
    window.removeEventListener("storage", onStorage);
    channel?.close();
  };
}

export function postDrop(drop: Drop): void {
  writeList(MAILBOX_KEY, [...readList<Drop>(MAILBOX_KEY), drop]);
}

export function takeDrops(address: string): Drop[] {
  const all = readList<Drop>(MAILBOX_KEY);
  const mine = all.filter((item) => item.to === address);
  if (mine.length === 0) return [];
  writeList(
    MAILBOX_KEY,
    all.filter((item) => item.to !== address),
  );
  return mine;
}

const INVITE_KEY = "flyingtomato.invites.v1";

export type Invite = {
  id: string;
  from: string;
  fromName: string;
  to: string;
  at: number;
  stage?: "hello" | "keys";
  card?: Announcement;
  answer?: "yes" | "no";
};

export function readInvites(): Invite[] {
  return readList<Invite>(INVITE_KEY).filter((item) => item && typeof item.id === "string");
}

export function askInvite(invite: Omit<Invite, "at" | "answer">): void {
  const existing = readInvites().find((item) => item.id === invite.id);
  if (existing?.answer) return;
  const next = readInvites().filter((item) => item.id !== invite.id);
  next.push({ ...invite, at: existing?.at ?? Date.now() });
  writeList(INVITE_KEY, next);
}

export function answerInvite(id: string, answer: "yes" | "no"): void {
  writeList(
    INVITE_KEY,
    readInvites().map((item) => (item.id === id ? { ...item, answer } : item)),
  );
}

export function restoreDrops(drops: Drop[]): void {
  if (drops.length === 0) return;
  writeList(MAILBOX_KEY, [...readList<Drop>(MAILBOX_KEY), ...drops]);
}

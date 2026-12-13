import { verifyRoll } from "./keyroll";
import { isLabAddress } from "./mesh";
import { isOnline, readAnnouncements, type Announcement } from "./presence";
import type { PresenceHit } from "./directory";

const SEEN_KEY = "flying-tomato.phones.v1";

/** A phone counts only while its own zero-knowledge roll still checks and is fresh. */
export function phoneProof(card: Announcement, now = Date.now()): boolean {
  if (!card?.address || !card.rollSig || !card.edPub || !card.xPub || !card.kemPub) return false;
  if (isLabAddress(card.address) || card.displayName === "Bob Example") return false;
  if (!isOnline(card.at, now)) return false;
  return verifyRoll(card.edPub, card.phone ?? "", card.roll ?? 0, card.xPub, card.kemPub, card.rollSig);
}

export function livePhones(now = Date.now()): Announcement[] {
  return readAnnouncements().filter((card) => phoneProof(card, now));
}

export function notePhones(hits: PresenceHit[], now = Date.now()) {
  if (typeof sessionStorage === "undefined") return;
  const prior = readSeen();
  for (const hit of hits) {
    if (!hit.address || !hit.commitment || !hit.handle) continue;
    if ((hit as PresenceHit & { listed?: boolean }).listed === false) continue;
    if (!isOnline(hit.at, now)) continue;
    prior.set(hit.address, hit.at);
  }
  const fresh = [...prior.entries()].filter(([, at]) => isOnline(at, now));
  sessionStorage.setItem(SEEN_KEY, JSON.stringify(fresh));
}

const SEEDS_KEY = "flying-tomato.seeds.v1";

export type SeedPeer = { dest: string; at: number; budget: number; used: number; files: number };

export function noteSeed(peer: SeedPeer, now = Date.now()) {
  if (typeof sessionStorage === "undefined" || !peer.dest || peer.budget <= 0) return;
  const next = liveSeeds(now).filter((item) => item.dest !== peer.dest);
  next.push({ ...peer, at: peer.at || now });
  sessionStorage.setItem(SEEDS_KEY, JSON.stringify(next));
}

export function liveSeeds(now = Date.now()): SeedPeer[] {
  if (typeof sessionStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(sessionStorage.getItem(SEEDS_KEY) || "[]") as SeedPeer[];
    return (Array.isArray(parsed) ? parsed : []).filter((item) => item?.dest && isOnline(item.at, now) && item.budget > 0);
  } catch {
    return [];
  }
}

function readSeen(): Map<string, number> {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(SEEN_KEY) || "[]") as [string, number][];
    return new Map(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Map();
  }
}

/** Other phones seen through a fresh presence proof. A relay being up does not count. */
export function otherPhones(self: string, now = Date.now()): number {
  const seen = new Set<string>();
  for (const [address, at] of readSeen()) {
    if (address && address !== self && isOnline(at, now)) seen.add(address);
  }
  for (const card of livePhones(now)) {
    if (card.address && card.address !== self) seen.add(card.address);
  }
  return seen.size;
}

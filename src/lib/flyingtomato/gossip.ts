/**
 * Finding people through contacts, with no container. Opt-in on both sides ("Help my contacts find people").
 *
 *   FT1 ask <signed ask>  →  FT1 found <answer> | FT1 refused | FT1 away
 *
 * An ask carries one blinded token (handle `th` or number `tp`, the same scrypt tokens a container sees), the
 * asker's key, the time and a signature. It is answered only for a mutual contact in this phone's keyring. The answer
 * holds only what the owner chose to make findable:
 *   - this phone's own card, freshly signed, when this person is listed and the token is theirs;
 *   - listed discovery records this phone saw on a container, exactly as the container gave them (the asker checks
 *     the owner's signature and the zero-knowledge proof itself);
 *   - cards a contact of this phone sent back for the same token (one hop further, see below).
 * A private person never answers with their card, and private records are never kept, so they are never passed on.
 *
 * One hop further: when nothing matches here, this phone asks its own mutual contacts once (hops 0), signed with its
 * own key, so they learn nothing about the first asker. Their answers wait here for two minutes; the asker asks again
 * after a short pause and gets them.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { isHex, normHandle } from "./contract.mjs";
import { verifyEdStrict } from "./nodeid.mjs";
import { sayDirect } from "./direct";
import { keepRead, keepWrite } from "./keep";
import { entries as keyringEntries } from "./keyring";
import { isPrivate } from "./presence";
import { buildCard, cardFor, listedRecords, openRecord, openSignedCard, signCard, tokens, tokensAsync, type Card, type Self } from "./rollup";

const ON_KEY = "flyingtomato.gossip.v1";
const SKEW_MS = 10 * 60 * 1000;
const HELD_MS = 2 * 60 * 1000;

export type Query = { th?: string; tp?: string };
type Ask = { q: Query; from: string; ts: number; hops: number; sig: string };
type Answer = { cards: string[]; records: { rec: Record<string, unknown>; nodePub: string }[] };

const askLine = (q: Query, from: string, ts: number, hops: number) => `flying-tomato-ask-v1|${q.th ?? ""}|${q.tp ?? ""}|${from}|${ts}|${hops}`;

export function gossipEnabled(): boolean {
  return keepRead<boolean>(ON_KEY, false, (v): v is boolean => typeof v === "boolean");
}

export function setGossipEnabled(on: boolean): void {
  keepWrite(ON_KEY, on);
}

const keyOf = (q: Query) => (q.th ? `h:${q.th}` : `p:${q.tp}`);
const held = new Map<string, { cards: string[]; at: number }>();
const forwarding = new Set<string>();

const HELD_MAX = 200;

function pruneHeld(now: number): void {
  for (const [k, row] of held) {
    if (now - row.at >= HELD_MS) held.delete(k);
  }
  while (held.size > HELD_MAX) {
    const oldest = held.keys().next().value;
    if (oldest === undefined) break;
    held.delete(oldest);
  }
}

function mutualContacts() {
  return keyringEntries().filter((row) => row.received);
}

function signAsk(q: Query, self: Self, hops: number, ts = Date.now()): Ask {
  const secret = hexToBytes(self.edSecret);
  try {
    const sig = bytesToHex(ed25519.sign(utf8ToBytes(askLine(q, self.edPub, ts, hops)), secret));
    return { q, from: self.edPub, ts, hops, sig };
  } finally {
    secret.fill(0);
  }
}

function checkAsk(raw: unknown, now: number): Ask | null {
  const a = raw as Ask;
  if (!a || typeof a !== "object" || !a.q || typeof a.q !== "object") return null;
  const q: Query = {};
  if (a.q.th !== undefined) q.th = a.q.th;
  if (a.q.tp !== undefined) q.tp = a.q.tp;
  if (Boolean(q.th) === Boolean(q.tp)) return null;
  if ((q.th && !isHex(q.th, 32)) || (q.tp && !isHex(q.tp, 32))) return null;
  if (!isHex(a.from, 32) || !isHex(a.sig, 64) || typeof a.ts !== "number" || Math.abs(now - a.ts) > SKEW_MS) return null;
  if (a.hops !== 0 && a.hops !== 1) return null;
  try {
    if (!verifyEdStrict(hexToBytes(a.sig), utf8ToBytes(askLine(q, a.from, a.ts, a.hops)), hexToBytes(a.from))) return null;
  } catch {
    return null;
  }
  return { ...a, q };
}

/** The reply body for an inbound ask, or null to refuse. `self` is the signed-in identity, null when locked. */
export function answerAsk(raw: unknown, self: Self | null, now = Date.now()): string | null {
  if (!self || !gossipEnabled()) return null;
  const ask = checkAsk(raw, now);
  if (!ask || ask.from === self.edPub) return null;
  const contact = mutualContacts().find((row) => row.edPub === ask.from);
  if (!contact) return null;
  const answer: Answer = { cards: [], records: [] };
  if (!isPrivate()) {
    const mine = ask.q.th ? tokens("h", self.handle).token === ask.q.th : tokens("p", self.phone).token === ask.q.tp;
    if (mine) answer.cards.push(signCard(buildCard(self), self.edSecret, now));
  }
  for (const row of listedRecords()) {
    if ((ask.q.th && row.rec.th === ask.q.th) || (ask.q.tp && row.rec.tp === ask.q.tp)) answer.records.push({ rec: row.rec, nodePub: row.nodePub });
  }
  const key = keyOf(ask.q);
  pruneHeld(now);
  const kept = held.get(key);
  if (kept && now - kept.at < HELD_MS) answer.cards.push(...kept.cards);
  if (!answer.cards.length && !answer.records.length && ask.hops > 0) void forward(ask.q, self, contact.edPub);
  return JSON.stringify(answer);
}

async function forward(q: Query, self: Self, skip: string): Promise<void> {
  const key = keyOf(q);
  if (forwarding.has(key)) return;
  forwarding.add(key);
  try {
    const cards = await askOnce(q, self, 0, (row) => row.edPub !== skip);
    if (cards.length) {
      const now = Date.now();
      pruneHeld(now);
      held.set(key, { cards: cards.map((c) => c.signed).filter((x): x is string => Boolean(x)), at: now });
      pruneHeld(now);
    }
  } finally {
    forwarding.delete(key);
  }
}

type Got = { card: Card; signed?: string };

function verifyAnswer(text: string, q: Query, handle: string | undefined): Got[] {
  let answer: Answer;
  try {
    answer = JSON.parse(text) as Answer;
  } catch {
    return [];
  }
  const out: Got[] = [];
  for (const signed of Array.isArray(answer.cards) ? answer.cards.slice(0, 8) : []) {
    let raw: unknown;
    try {
      raw = JSON.parse(String(signed));
    } catch {
      continue;
    }
    const card = openSignedCard(raw);
    if (!card) continue;
    if (q.tp && card.tp !== q.tp) continue;
    // A relaying phone does not know the name behind the token, so it derives the token from the card's own name.
    if (q.th && (handle ? normHandle(card.handle) !== handle : tokens("h", card.handle).token !== q.th)) continue;
    out.push({ card, signed: String(signed) });
  }
  for (const row of Array.isArray(answer.records) ? answer.records.slice(0, 8) : []) {
    if (!row || !isHex(row.nodePub, 32)) continue;
    const opened = openRecord(row.rec, row.nodePub, q.th ? { th: q.th, handle } : { tp: q.tp });
    if (opened?.listed) out.push({ card: opened.card });
  }
  return out;
}

async function askOnce(q: Query, self: Self, hops: number, which: (row: { edPub: string }) => boolean = () => true, handle?: string): Promise<Got[]> {
  const ask = signAsk(q, self, hops);
  const asks = mutualContacts()
    .filter(which)
    .map((row) => cardFor(row.address)?.direct)
    .filter((dest): dest is string => Boolean(dest))
    .slice(0, 12)
    .map(async (dest) => {
      const reply = await sayDirect(dest, `FT1 ask ${JSON.stringify(ask)}`, 60_000);
      return reply.startsWith("FT1 found ") ? verifyAnswer(reply.slice(10), q, handle) : [];
    });
  const found = new Map<string, Got>();
  for (const row of await Promise.allSettled(asks)) {
    if (row.status !== "fulfilled") continue;
    for (const got of row.value) if (!found.has(got.card.edPub)) found.set(got.card.edPub, got);
  }
  return [...found.values()];
}

/**
 * Exact lookup by @handle or number through mutual contacts, then their contacts. Cards come back checked: signed by
 * their own key and carrying the asked token, or a listed record whose signature and proof check.
 */
export async function findViaContacts(query: string, self: Self, pauseMs = 2500): Promise<Card[]> {
  if (!gossipEnabled()) return [];
  const digits = query.replace(/\D/g, "");
  const isNumber = /^[\d\s()+.-]{10,}$/.test(query.trim()) && digits.length >= 10;
  const handle = isNumber ? undefined : normHandle(query.replace(/^@/, ""));
  const q: Query = isNumber ? { tp: (await tokensAsync("p", digits)).token } : { th: (await tokensAsync("h", query)).token };
  let got = await askOnce(q, self, 1, () => true, handle);
  if (!got.length && pauseMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
    got = await askOnce(q, self, 1, () => true, handle);
  }
  return got.map((row) => row.card).filter((card) => card.edPub !== self.edPub);
}

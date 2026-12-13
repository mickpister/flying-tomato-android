/**
 * The zero-knowledge roll-up: how this phone becomes findable, and how it finds others, through containers only.
 *
 *   tokens   th = KDF(handle), tp = KDF(phone). The container stores these and never the handle or the number.
 *   proof    a Schnorr proof of knowledge of the commitment's secret (zkroll), bound to one container, both
 *            tokens and the time, so it cannot be replayed to another container or another name.
 *   record   signed by the phone's ed25519 key. A listed record carries a public card. A private record carries
 *            two sealed copies that open only for someone who already knows the exact handle or number.
 *   roll     the card carries a signed roll counter (keyroll v2) so a key change is a visible, signed event.
 *
 * Nothing here opens a connection of its own. Every call goes through transport.ts.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { canon, cardBindingsOk, childOf, isHex, lines, normHandle, normPhone, seal, tokenAndSeal, unseal } from "./contract.mjs";
import { nodeLines, verifyEdStrict } from "./nodeid.mjs";
import { readBook } from "./phonebook.ts";
import { isRecord, keepRead, keepWrite } from "./keep.ts";
import { signRoll2, verifyRoll2 } from "./keyroll.ts";
import { isDestination } from "./i2pkey.ts";
import { homeSeeds, queryOrder } from "./seeds.ts";
import { ask, query, TransportError } from "./transport.ts";
import { proveOff, tokensOff } from "./offload.ts";
import { commit, prove, verify } from "./zkroll.ts";

export type Self = {
  handle: string;
  displayName: string;
  phone: string;
  edSecret: string;
  edPub: string;
  xPub: string;
  kemPub: string;
  /** This phone's I2P destination, set by the caller when direct reach is on. */
  direct?: string;
  /** SHA-256 of the account's RSA-4096 root key (SPKI), when the caller knows it. */
  root?: string;
};

/** What anyone may read about a listed person, and what a private person's sealed copies contain. No phone number. */
export type Card = {
  handle: string;
  displayName: string;
  xPub: string;
  kemPub: string;
  edPub: string;
  roll: number;
  tp: string;
  rollSig2: string;
  home: string[];
  /** This phone's own I2P destination, when it accepts direct streams. Covered by every signature the card travels under. */
  direct?: string;
  /** childOf(edPub): the user child hash market shops carry too. Absent only on 0.01 cards. */
  child?: string;
  /** SHA-256 of the account's RSA-4096 root key, so a phone book entry can be matched to the same root. */
  root?: string;
};

export type Found = { card: Card; listed: boolean; online: boolean; ageMs: number; exact: boolean };
export type Summary = { edPub: string; handle: string; displayName: string; ageMs: number; online: boolean };

const ROLL_KEY = "flyingtomato.roll.v1";
const LISTED_KEY = "flyingtomato.listedrecords.v1";
const CARDS_KEY = "flyingtomato.cards.v1";

// ---------------------------------------------------------------- tokens

type Tokens = ReturnType<typeof tokenAndSeal>;
const memo = new Map<string, Tokens>();

/** scrypt is deliberately slow, so each handle and number is derived once per session. */
export function tokens(kind: "h" | "p", value: string): Tokens {
  const key = `${kind}|${kind === "h" ? normHandle(value) : normPhone(value)}`;
  let row = memo.get(key);
  if (!row) {
    row = tokenAndSeal(kind, value);
    if (memo.size > 32) memo.clear();
    memo.set(key, row);
  }
  return row;
}

/** The same tokens, derived off the main thread and kept for the session. */
export async function tokensAsync(kind: "h" | "p", value: string): Promise<Tokens> {
  const key = `${kind}|${kind === "h" ? normHandle(value) : normPhone(value)}`;
  const known = memo.get(key);
  if (known) return known;
  const row = await tokensOff(kind, value);
  if (memo.size > 32) memo.clear();
  memo.set(key, row as Tokens);
  return row as Tokens;
}

export function currentRoll(): number {
  const n = keepRead<number>(ROLL_KEY, 1, (v): v is number => typeof v === "number" && Number.isInteger(v) && v >= 1);
  return n;
}

export function bumpRoll(): number {
  const next = currentRoll() + 1;
  keepWrite(ROLL_KEY, next);
  return next;
}

export function buildCard(self: Self, home = homeSeeds(), direct = self.direct ?? ""): Card {
  const tp = tokens("p", self.phone).token;
  const roll = currentRoll();
  return {
    ...(isDestination(direct) ? { direct } : {}),
    handle: normHandle(self.handle),
    displayName: self.displayName.slice(0, 40),
    xPub: self.xPub,
    kemPub: self.kemPub,
    edPub: self.edPub,
    roll,
    tp,
    rollSig2: signRoll2(self.edSecret, tp, roll, self.xPub, self.kemPub),
    home: home.slice(0, 3),
    child: childOf(self.edPub),
    ...(isHex(self.root, 32) ? { root: self.root } : {}),
  };
}

export function commitmentOf(xPub: string, kemPub: string, edPub: string): string {
  return bytesToHex(sha256(utf8ToBytes(`${xPub}|${kemPub}|${edPub}`)));
}

// ---------------------------------------------------------- the container's key

const nodeKeys = new Map<string, string>();

async function nodePubOf(dest: string): Promise<string> {
  const known = nodeKeys.get(dest);
  if (known) return known;
  const reply = (await ask(dest, "GET", "/v1/card")) as { edPub?: unknown };
  if (!isHex(reply.edPub, 32)) throw new TransportError("bad-reply", "That container did not give a key.");
  nodeKeys.set(dest, reply.edPub as string);
  return reply.edPub as string;
}

// --------------------------------------------------------------- publishing

export type PutBody = Record<string, unknown>;

export function buildPut(self: Self, listed: boolean, nodePub: string, ts = Date.now(), prev?: { edPub: string; sig: string }, home = homeSeeds()): PutBody {
  const secret = sha256(hexToBytes(self.edSecret));
  try {
    const commitment = commit(self.phone, self.handle, secret);
    const context = lines.proofContext(tokens("h", self.handle).token, tokens("p", self.phone).token, ts, nodePub);
    return assemblePut(self, listed, commitment, context, prove(secret, commitment, context), ts, prev, home);
  } finally {
    secret.fill(0);
  }
}

/** buildPut with scrypt and the proof done off the main thread; the record it builds checks exactly as buildPut's does. */
export async function buildPutAsync(self: Self, listed: boolean, nodePub: string, ts = Date.now(), prev?: { edPub: string; sig: string }, home = homeSeeds()): Promise<PutBody> {
  const [h, p] = await Promise.all([tokensAsync("h", self.handle), tokensAsync("p", self.phone)]);
  const secret = sha256(hexToBytes(self.edSecret));
  try {
    const commitment = commit(self.phone, self.handle, secret);
    const context = lines.proofContext(h.token, p.token, ts, nodePub);
    return assemblePut(self, listed, commitment, context, await proveOff(secret, commitment, context), ts, prev, home);
  } finally {
    secret.fill(0);
  }
}

function assemblePut(self: Self, listed: boolean, commitment: string, context: string, proof: string, ts: number, prev: { edPub: string; sig: string } | undefined, home: string[]): PutBody {
  const h = tokens("h", self.handle);
  const p = tokens("p", self.phone);
  const card = buildCard(self, home);
  const r: Record<string, unknown> = { th: h.token, tp: p.token, commitment, proof, context, edPub: self.edPub, listed, ts };
  if (listed) r.card = card;
  else {
    r.sealH = seal(h.sealKey, canon(card));
    r.sealP = seal(p.sealKey, canon(card));
  }
  const sig = bytesToHex(ed25519.sign(utf8ToBytes(lines.discover(r as never)), hexToBytes(self.edSecret)));
  // Going private: a signed withdrawal, so joined containers drop any listed copy of this phone too.
  const withdraw = listed ? undefined : { ts, sig: bytesToHex(ed25519.sign(utf8ToBytes(nodeLines.withdraw(self.edPub, ts)), hexToBytes(self.edSecret))) };
  return { mode: "put", ...r, sig, ...(prev ? { prev } : {}), ...(withdraw ? { withdraw } : {}) };
}

export type Outcome = { reached: number; asked: number; error?: string };

async function everywhere(dests: string[], run: (dest: string) => Promise<unknown>): Promise<Outcome> {
  if (dests.length === 0) return { reached: 0, asked: 0, error: "There is no container configured. Add one on the Node screen." };
  const rows = await Promise.allSettled(dests.map(run));
  const bad = rows.find((row): row is PromiseRejectedResult => row.status === "rejected");
  return { reached: rows.filter((row) => row.status === "fulfilled").length, asked: dests.length, error: bad ? String((bad.reason as Error)?.message ?? bad.reason) : undefined };
}

/** Makes this phone findable (listed) or reachable only by its exact handle or number (private). */
export function publish(self: Self, listed: boolean, prev?: { edPub: string; sig: string }): Promise<Outcome> {
  return everywhere(homeSeeds(), async (dest) => ask(dest, "POST", "/v1/discover", await buildPutAsync(self, listed, await nodePubOf(dest), Date.now(), prev)));
}

export type BeatResult = Outcome & { republish: boolean };

export async function beat(self: Self): Promise<BeatResult> {
  let republish = false;
  const out = await everywhere(homeSeeds(), async (dest) => {
    const ts = Date.now();
    try {
      return await ask(dest, "POST", "/v1/discover", { mode: "beat", edPub: self.edPub, ts, sig: bytesToHex(ed25519.sign(utf8ToBytes(lines.beat(self.edPub, ts)), hexToBytes(self.edSecret))) });
    } catch (err) {
      if (err instanceof Error && /Publish first/i.test(err.message)) republish = true;
      throw err;
    }
  });
  return { ...out, republish };
}

export function withdraw(self: Self): Promise<Outcome> {
  return everywhere(homeSeeds(), (dest) => {
    const ts = Date.now();
    return ask(dest, "POST", "/v1/discover", { mode: "drop", edPub: self.edPub, ts, sig: bytesToHex(ed25519.sign(utf8ToBytes(lines.drop(self.edPub, ts)), hexToBytes(self.edSecret))) });
  });
}

// ---------------------------------------------------------------- reading

type Expect = { th?: string; tp?: string; handle?: string; seal?: { key: Uint8Array; which: "sealH" | "sealP" } };

export const isCard = (v: unknown): v is Card =>
  isRecord(v) &&
  (v.direct === undefined || isDestination(v.direct)) &&
  typeof v.handle === "string" &&
  typeof v.displayName === "string" &&
  isHex(v.xPub, 32) &&
  typeof v.kemPub === "string" &&
  /^[0-9a-f]{2,6000}$/.test(v.kemPub) &&
  isHex(v.edPub, 32) &&
  cardBindingsOk(v) &&
  isHex(v.tp, 32) &&
  isHex(v.rollSig2, 64) &&
  typeof v.roll === "number" &&
  Array.isArray(v.home);

/** Checks a record the way the container does and then some: signature, proof, binding, card, roll. Null means "do not trust it". */
export function openRecord(rec: unknown, nodePub: string, expect: Expect = {}): Omit<Found, "exact"> | null {
  try {
    if (!isRecord(rec) || !isHex(rec.edPub, 32) || !isHex(rec.th, 32) || !isHex(rec.tp, 32)) return null;
    if (expect.th && rec.th !== expect.th) return null;
    if (expect.tp && rec.tp !== expect.tp) return null;
    const listed = rec.listed === true;
    const r = { th: rec.th as string, tp: rec.tp as string, commitment: String(rec.commitment), edPub: rec.edPub as string, listed, ts: Number(rec.ts), sealH: rec.sealH as string | undefined, sealP: rec.sealP as string | undefined, card: rec.card };
    if (!verifyEdStrict(hexToBytes(String(rec.sig)), utf8ToBytes(lines.discover(r as never)), hexToBytes(r.edPub))) return null;
    const context = lines.proofContext(r.th, r.tp, r.ts, nodePub);
    if (rec.context !== context || !verify(r.commitment, context, String(rec.proof))) return null;
    let card: unknown;
    if (listed) card = rec.card;
    else {
      if (!expect.seal || typeof rec[expect.seal.which] !== "string") return null;
      card = JSON.parse(unseal(expect.seal.key, rec[expect.seal.which] as string));
    }
    if (!isCard(card) || card.edPub !== r.edPub || card.tp !== r.tp) return null;
    if (!verifyRoll2(card.edPub, card.tp, card.roll, card.xPub, card.kemPub, card.rollSig2)) return null;
    if (expect.handle && normHandle(card.handle) !== expect.handle) return null;
    return { card, listed, online: rec.online === true, ageMs: Number(rec.ageMs) || 0 };
  } catch {
    return null;
  }
}

// ------------------------------------------- listed records this phone has seen

export type SeenRecord = { rec: Record<string, unknown>; nodePub: string; at: number };

/** Listed records only, exactly as a container gave them, so a contact can check them the same way. Private records are never kept. */
export function listedRecords(): SeenRecord[] {
  return keepRead<SeenRecord[]>(LISTED_KEY, [], (v): v is SeenRecord[] => Array.isArray(v)).filter((row) => isRecord(row?.rec) && row.rec.listed === true && isHex(row.nodePub, 32));
}

function keepIfListed<T extends { listed: boolean } | null>(rec: unknown, nodePub: string, opened: T): T {
  if (!opened || !opened.listed || !isRecord(rec) || rec.listed !== true) return opened;
  const { online: _o, ageMs: _a, ...plain } = rec as Record<string, unknown>;
  const rows = listedRecords().filter((row) => row.rec.edPub !== plain.edPub);
  rows.push({ rec: plain, nodePub, at: Date.now() });
  keepWrite(LISTED_KEY, rows.slice(-200));
  return opened;
}

const PHONE_LIKE = /^[\d\s()+.-]{10,}$/;
const HANDLE_LIKE = /^@?[a-z][a-z0-9-]{2,20}$/i;

export type FindResult = { found: Found[]; asked: number; reached: number; error?: string };

/** Exact lookup by @handle or phone number (blinded tokens only), plus local filtering over the listed roster (never sending plaintext q). */
export async function find(text: string, options: { max?: number } = {}): Promise<FindResult> {
  const q = text.trim();
  const digits = q.replace(/\D/g, "");
  const phoneLike = PHONE_LIKE.test(q) && digits.length >= 10 && digits.length <= 15;
  const explicitHandle = q.startsWith("@");
  const kind: "h" | "p" | null = phoneLike ? "p" : HANDLE_LIKE.test(q) ? "h" : null;
  const order = queryOrder(q || "roster");
  if (order.length === 0) return { found: [], asked: 0, reached: 0, error: "There is no container configured. Add one on the Node screen." };
  const dests = order.slice(0, 3);
  const found = new Map<string, Found>();
  let reached = 0;
  let error: string | undefined;

  const take = (rows: Omit<Found, "exact">[], exact: boolean) => {
    for (const row of rows) {
      const prior = found.get(row.card.edPub);
      if (!prior || (exact && !prior.exact) || row.card.roll > prior.card.roll) found.set(row.card.edPub, { ...row, exact });
    }
  };

  if (kind) {
    const exactRows = await Promise.allSettled(
      dests.slice(0, 2).map(async (dest) => {
        const t = kind === "p" ? await tokensAsync("p", digits) : await tokensAsync("h", q);
        const reply = (await ask(dest, "POST", "/v1/discover", { mode: "find", ...(kind === "p" ? { tp: t.token } : { th: t.token }) })) as { records?: unknown[] };
        const nodePub = await nodePubOf(dest);
        const expect: Expect = kind === "p" ? { tp: t.token, seal: { key: t.sealKey, which: "sealP" } } : { th: t.token, handle: normHandle(q), seal: { key: t.sealKey, which: "sealH" } };
        reached += 1;
        take((reply.records ?? []).map((rec) => keepIfListed(rec, nodePub, openRecord(rec, nodePub, expect))).filter((x): x is NonNullable<typeof x> => x !== null), true);
      }),
    );
    for (const r of exactRows) if (r.status === "rejected") error = String((r.reason as Error)?.message ?? r.reason);
  }

  // Never send plaintext `q` to the container. Explicit @handle and phone lookups use blinded exact tokens only;
  // for browsing listed people by partial name, fetch the listed roster without `q` and filter locally on the phone.
  const shouldBrowseListed = !phoneLike && !explicitHandle && q.length >= 2 && found.size === 0;
  if (shouldBrowseListed) {
    try {
      const dest = dests[0] as string;
      const max = options.max ?? 8;
      const needle = q.toLowerCase().replace(/^@/, "");
      const matched: Summary[] = [];
      let cursor = 0;
      for (let page = 0; page < 4 && matched.length < max; page++) {
        const roster = (await ask(dest, "POST", "/v1/discover", { mode: "roster", all: true, cursor, limit: 50 })) as { people?: Summary[]; next?: number | null };
        if (page === 0) reached += 1;
        for (const person of roster.people ?? []) {
          const handle = String(person.handle ?? "").toLowerCase();
          const display = String(person.displayName ?? "").toLowerCase();
          if (handle.includes(needle) || display.includes(needle)) {
            if (!matched.some((item) => item.edPub === person.edPub)) matched.push(person);
            if (matched.length >= max) break;
          }
        }
        if (roster.next == null) break;
        cursor = roster.next;
      }
      if (matched.length > 0) {
        const nodePub = await nodePubOf(dest);
        const resolved = await Promise.allSettled(
          matched.slice(0, max).map(async (person) => {
            const reply = (await ask(dest, "POST", "/v1/discover", { mode: "find", ed: person.edPub })) as { records?: unknown[] };
            return (reply.records ?? []).map((rec) => keepIfListed(rec, nodePub, openRecord(rec, nodePub))).filter((x): x is NonNullable<typeof x> => x !== null);
          }),
        );
        for (const row of resolved) if (row.status === "fulfilled") take(row.value, false);
      }
    } catch (err) {
      error = String((err as Error)?.message ?? err);
    }
  }

  const list = [...found.values()].sort((x, y) => Number(y.exact) - Number(x.exact) || Number(y.online) - Number(x.online) || x.ageMs - y.ageMs);
  return { found: list, asked: dests.length, reached, error: list.length === 0 ? error : undefined };
}

/** Everyone currently online who chose to be listed, newest first. For the browse list. */
export async function onlineRoster(cursor = 0, limit = 50): Promise<{ people: Summary[]; next: number | null; reached: number; error?: string }> {
  const dests = queryOrder("roster").slice(0, 2);
  if (dests.length === 0) return { people: [], next: null, reached: 0, error: "There is no container configured. Add one on the Node screen." };
  const rows = await Promise.allSettled(dests.map((dest) => ask(dest, "POST", "/v1/discover", { mode: "roster", cursor, limit }) as Promise<{ people?: Summary[]; next?: number | null }>));
  const merged = new Map<string, Summary>();
  let next: number | null = null;
  let reached = 0;
  let error: string | undefined;
  for (const row of rows) {
    if (row.status === "rejected") {
      error = String((row.reason as Error)?.message ?? row.reason);
      continue;
    }
    reached += 1;
    if (row.value.next != null) next = Math.max(next ?? 0, row.value.next);
    for (const person of row.value.people ?? []) {
      const prior = merged.get(person.edPub);
      if (!prior || person.ageMs < prior.ageMs) merged.set(person.edPub, person);
    }
  }
  return { people: [...merged.values()].sort((a, b) => a.ageMs - b.ageMs), next, reached, error: reached ? undefined : error };
}

// ----------------------------------------------------- cards swapped directly

const cardLine = (card: Card, ts: number) => `flying-tomato-card-v1|${canon(card)}|${ts}`;
const CARD_SKEW_MS = 10 * 60 * 1000;

/** A card handed straight to another phone, signed whole, because no container record or note carries it. */
export function signCard(card: Card, edSecret: string, ts = Date.now()): string {
  return JSON.stringify({ card, ts, sig: bytesToHex(ed25519.sign(utf8ToBytes(cardLine(card, ts)), hexToBytes(edSecret))) });
}

/** The card, when it is whole, signed by its own key, recent, and its key roll checks. Otherwise null. */
export function openSignedCard(raw: unknown, now = Date.now()): Card | null {
  try {
    if (!isRecord(raw) || !isCard(raw.card) || typeof raw.ts !== "number" || Math.abs(now - raw.ts) > CARD_SKEW_MS) return null;
    const card = raw.card;
    if (!verifyEdStrict(hexToBytes(String(raw.sig)), utf8ToBytes(cardLine(card, raw.ts)), hexToBytes(card.edPub))) return null;
    if (!/^[a-z][a-z0-9-]{2,20}$/.test(card.handle) || card.displayName.length > 40) return null;
    if (!verifyRoll2(card.edPub, card.tp, card.roll, card.xPub, card.kemPub, card.rollSig2)) return null;
    return card;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ known cards

type CardMap = Record<string, Card & { at: number }>;

/** One damaged entry costs that entry, not the whole address book. */
function readCards(): CardMap {
  const raw = keepRead<Record<string, unknown>>(CARDS_KEY, {}, isRecord);
  const out: CardMap = {};
  for (const [k, v] of Object.entries(raw)) if (isCard(v)) out[k] = { ...v, at: Number((v as { at?: unknown }).at) || 0 };
  return out;
}

/**
 * Who we can write to: filled by search results and by accepted introductions. Bounded.
 * `pin`: a card that arrived with nobody vouching for the name (a direct swap) never replaces a different key
 * already known for that name. Returns false when it was not kept.
 */
export function rememberCard(card: Card, options: { pin?: boolean } = {}): boolean {
  const map = readCards();
  const address = `${card.handle}@flyingtomato`;
  const prior = map[address];
  if (options.pin && prior && prior.edPub !== card.edPub) return false;
  // A phone book entry made from a signed root names that root; a card for the same name under another root is not them.
  const booked = card.root ? readBook().find((row) => row.handle === card.handle) : undefined;
  if (booked?.root && booked.root !== card.root) return false;
  if (prior && prior.edPub === card.edPub && card.roll < prior.roll) return false;
  map[address] = { ...card, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > 500) {
    keys.sort((a, b) => (map[a]?.at ?? 0) - (map[b]?.at ?? 0));
    for (const k of keys.slice(0, keys.length - 500)) delete map[k];
  }
  keepWrite(CARDS_KEY, map);
  return true;
}

export function cardFor(address: string): Card | null {
  return readCards()[address] ?? null;
}

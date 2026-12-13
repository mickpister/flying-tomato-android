/**
 * dins://name.tomato on the phone: claim a name through a container, resolve one, and remember what was resolved.
 *
 *   token    nameTokenAndSeal(name): the container stores and compares this, never the name.
 *   binding  signed by this phone's ed25519 key: token, edPub, childOf(edPub), a zero-knowledge proof made for one
 *            container, and the card (keys, direct I2P address, home containers, optional site) sealed under the name.
 *   seen     the accepting container's signed first-seen stamp. First seen wins a conflict, everywhere.
 *
 * Resolution asks this phone's own containers over I2P and checks every byte again here. With no container, names
 * already in the cache, the keyring, the card book or the phone book still resolve. Nothing here opens a connection
 * of its own: every call goes through transport.ts.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import {
  NAMES,
  canon,
  childOf,
  isHex,
  lines,
  nameBindingFault,
  nameSeenOk,
  nameTokenAndSeal,
  nameWins,
  normName,
  parseDins,
  seal,
  unseal,
  type NameBinding,
  type NameRecord,
} from "./contract.mjs";
import {
  GENESIS_ANCHOR_HEX,
  MERKLE_GENESIS_ROOT,
  PCH_HEADER_HEX,
  cosignEpochCert,
  deriveStoragePathway,
  entangleDins,
  makeEpochKeyringCert,
  makeParentalIdentity,
  makePrivateDinsSwitch,
  makePublicDinsListing,
  normalizeDinsVisibility,
  normalizeEntangledDins,
  normalizeTomatoHost,
  parentalZkContext,
  pchCloveDigest,
  signTomatoOwnership,
  storageCommitmentOf,
  verifyEpochKeyringCert,
  verifyTomatoOwnership,
  type DinsItemKind,
  type DinsVisibility,
  type EpochKeyringCert,
  type TomatoOwnershipProof,
} from "./dins-cert.mjs";
import {
  bindBlindedDins,
  fetchPublicDinsDirectory,
  knownNode,
  nodeReport,
  resolveBlindedDins,
  setDinsVisibility,
  type DinsFirstSeen,
  type PublicDinsDirectoryEntry,
} from "./fullnode.ts";
import { verifyRoll2 } from "./keyroll.ts";
import { entries as keyringEntries } from "./keyring.ts";
import { isArrayOf, isRecord, keepRead, keepWrite } from "./keep.ts";
import { verifyEdStrict } from "./nodeid.mjs";
import { readBook } from "./phonebook.ts";
import { pqKeygenFromSeed, signPqDigest, verifyPqDigest } from "./pq-sign.ts";
import { buildCard, cardFor, isCard, rememberCard, type Card, type Self } from "./rollup.ts";
import { readSeeds } from "./seeds.ts";
import { ask, TransportError } from "./transport.ts";
import { commit, prove, verify } from "./zkroll.ts";

export { parseDins, normName, normalizeTomatoHost, normalizeEntangledDins };

const MINE_KEY = "flyingtomato.dins.mine.v1";
const CACHE_KEY = "flyingtomato.dins.cache.v1";
const CERT_CACHE_KEY = "flyingtomato.dins.cert.v1";
const SITE_CACHE_KEY = "flyingtomato.dins.site.v1";

// ------------------------------------------------------------------ helpers

const memo = new Map<string, { token: string; sealKey: Uint8Array }>();

/** scrypt is slow on purpose, so each name is derived once per session. */
export function nameKeys(name: string): { token: string; sealKey: Uint8Array } {
  const clean = normName(name);
  let row = memo.get(clean);
  if (!row) {
    row = nameTokenAndSeal(clean);
    if (memo.size > 64) memo.clear();
    memo.set(clean, row);
  }
  return row;
}

const verifySig = (line: string, sig: string, pub: string): boolean => {
  try {
    return isHex(pub, 32) && isHex(sig, 64) && verifyEdStrict(hexToBytes(sig), utf8ToBytes(line), hexToBytes(pub));
  } catch {
    return false;
  }
};

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function labelOf(dest: string): string {
  return readSeeds().find((seed) => seed.dest === dest)?.label || "A container";
}

export function dateText(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function ageText(ms: number): string {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 2) return `${days} days`;
  const hours = Math.floor(ms / 3_600_000);
  if (hours >= 2) return `${hours} hours`;
  return "less than two hours";
}

const nodeKeys = new Map<string, string>();

async function nodePubOf(dest: string): Promise<string> {
  const known = nodeKeys.get(dest);
  if (known) return known;
  const reply = (await ask(dest, "GET", "/v1/card")) as { edPub?: unknown };
  if (!isHex(reply.edPub, 32)) throw new TransportError("bad-reply", "That container did not give a key.");
  nodeKeys.set(dest, reply.edPub as string);
  return reply.edPub as string;
}

// ------------------------------------------------------- the container's side

export type ContainerInfo = {
  dest: string;
  label: string;
  node: string;
  /** The container's first-seen time, signed by its own key. */
  bornAt: number;
  ageMs: number;
  /** True when the first-seen time is signed by the key the container answers with. */
  signed: boolean;
  mode: "standalone" | "joined";
  joined: number;
  limit: number;
  used: number;
  left: number;
  error?: string;
};

/** How long a container has been online, whether it stands alone, and how many of its 10 names are left. */
export async function containerInfo(dest: string): Promise<ContainerInfo> {
  const label = labelOf(dest);
  try {
    const node = await nodePubOf(dest);
    const info = (await ask(dest, "POST", "/v1/discover", { mode: "name-info" })) as Record<string, unknown>;
    const born = isRecord(info.born) ? info.born : {};
    const bornAt = Number(born.at) || 0;
    const signed = info.node === node && born.node === node && verifySig(lines.born(node, bornAt), String(born.sig), node);
    const peers = Array.isArray(info.peers) ? info.peers.filter((p) => isHex(p, 32)) : [];
    const limit = Number(info.limit) || NAMES.perNode;
    const used = Math.max(0, Math.min(limit, Number(info.used) || 0));
    return { dest, label, node, bornAt, ageMs: Math.max(0, Date.now() - bornAt), signed, mode: peers.length ? "joined" : "standalone", joined: peers.length, limit, used, left: limit - used };
  } catch (err) {
    return { dest, label, node: "", bornAt: 0, ageMs: 0, signed: false, mode: "standalone", joined: 0, limit: NAMES.perNode, used: 0, left: 0, error: message(err) };
  }
}

/** Plain words for the claim screen. */
export function describeContainer(info: ContainerInfo): string {
  if (info.error) return `${info.label} did not answer: ${info.error}`;
  const age = info.signed ? `Online since ${dateText(info.bornAt)} (${ageText(info.ageMs)}), signed by the container.` : "Its online-since time is not signed by its key, so it is not shown.";
  const joined = info.mode === "joined" ? `Joined ${info.joined} other container${info.joined === 1 ? "" : "s"}; your name is copied to them.` : "Stands alone: it has joined no other container.";
  const left = info.left > 0 ? `${info.left} of ${info.limit} names left.` : `Full: all ${info.limit} names are taken.`;
  return `${age} ${joined} ${left}`;
}

// ---------------------------------------------------------------- claiming

type Sealed = { v: 1; name: string; card: Card; site?: string };

export function buildBinding(self: Self, name: string, nodePub: string, options: { ts?: number; site?: string; home?: string[] } = {}): NameBinding {
  const clean = normName(name);
  const ts = options.ts ?? Date.now();
  const { token, sealKey } = nameKeys(clean);
  const secret = sha256(hexToBytes(self.edSecret));
  try {
    const commitment = commit(self.phone, clean, secret);
    const context = lines.nameContext(token, ts, nodePub);
    const proof = prove(secret, commitment, context);
    const inner: Sealed = { v: 1, name: clean, card: buildCard(self, options.home), ...(options.site ? { site: options.site } : {}) };
    const b = { v: 1 as const, token, edPub: self.edPub, child: childOf(self.edPub), commitment, proof, context, seal: seal(sealKey, canon(inner)), ts };
    return { ...b, sig: bytesToHex(ed25519.sign(utf8ToBytes(lines.name(b)), hexToBytes(self.edSecret))) };
  } finally {
    secret.fill(0);
  }
}

export type ClaimState = "accepted" | "taken" | "full" | "elsewhere" | "pending" | "lost" | "error";
export type ClaimRow = { dest: string; label: string; state: ClaimState; text: string; firstSeen?: number; at: number };
export type MyName = { name: string; token: string; site?: string; at: number; rows: ClaimRow[] };

const isClaimRow = (v: unknown): v is ClaimRow => isRecord(v) && typeof v.dest === "string" && typeof v.state === "string" && typeof v.text === "string";
const isMyName = (v: unknown): v is MyName => isRecord(v) && typeof v.name === "string" && isHex(v.token, 32) && Array.isArray(v.rows) && v.rows.every(isClaimRow);

export function myNames(): MyName[] {
  return keepRead<MyName[]>(MINE_KEY, [], isArrayOf(isMyName));
}

function saveMine(row: MyName): void {
  const rest = myNames().filter((n) => n.name !== row.name);
  keepWrite(MINE_KEY, [row, ...rest].slice(0, 50));
}

export function forgetMyName(name: string): void {
  keepWrite(MINE_KEY, myNames().filter((n) => n.name !== name));
}

/** The words a person reads for one container's answer to a claim. */
export function claimCopy(err: unknown, info?: ContainerInfo): { state: ClaimState; text: string } {
  const text = message(err);
  const label = info?.label ?? "This container";
  if (/name is taken/i.test(text)) return { state: "taken", text: `Taken. ${text.replace(/^That name is taken\.\s*/, "")} Pick another name.` };
  if (/container is full/i.test(text)) return { state: "full", text: `${label} is full: it has accepted all ${info?.limit ?? NAMES.perNode} of its names. Try another container.` };
  if (/through another container/i.test(text)) return { state: "elsewhere", text: "You already hold this name through another container. It stays yours; update it there." };
  return { state: "error", text: `${label} did not take the name: ${text}` };
}

/** Registers a name on each container given (by default this phone's own). Each row says plainly what happened. */
export async function claimName(self: Self, name: string, options: { dests?: string[]; site?: string } = {}): Promise<MyName> {
  const clean = normName(name);
  const { token } = nameKeys(clean);
  const dests = options.dests ?? readSeeds().filter((s) => s.own).map((s) => s.dest);
  if (dests.length === 0) throw new Error("There is no container of your own. Add one on the Node screen before you claim a name.");
  const home = readSeeds().slice(0, 3).map((s) => s.dest);
  const rows = await Promise.all(
    dests.map(async (dest): Promise<ClaimRow> => {
      const info = await containerInfo(dest);
      if (info.error) return { dest, label: info.label, state: "error", text: describeContainer(info), at: Date.now() };
      try {
        const reply = (await ask(dest, "POST", "/v1/discover", { mode: "name-put", ...buildBinding(self, clean, info.node, { site: options.site, home }) })) as { firstSeen?: number; peers?: number };
        const firstSeen = Number(reply.firstSeen) || Date.now();
        const peers = Number(reply.peers) || 0;
        const travel = peers ? ` It is on its way to the ${peers} container${peers === 1 ? "" : "s"} it joined; until they copy it, they show it as not yet propagated.` : "";
        return { dest, label: info.label, state: "accepted", text: `Registered on ${info.label}, first seen ${dateText(firstSeen)}.${travel}`, firstSeen, at: Date.now() };
      } catch (err) {
        return { dest, label: info.label, ...claimCopy(err, info), at: Date.now() };
      }
    }),
  );
  const prior = myNames().find((n) => n.name === clean);
  const row: MyName = { name: clean, token, site: options.site ?? prior?.site, at: prior?.at ?? Date.now(), rows };
  if (rows.some((r) => r.state === "accepted" || r.state === "elsewhere") || prior) saveMine(row);
  return row;
}

/**
 * Asks each of this phone's containers whether it holds the name now, and for whom. A container that does not yet
 * is "not yet propagated"; one that holds someone else's earlier claim is a lost conflict.
 */
export async function checkMyName(self: Pick<Self, "edPub">, name: string): Promise<MyName | null> {
  const mine = myNames().find((n) => n.name === name);
  if (!mine) return null;
  const seenTimes = mine.rows.filter((r) => r.state === "accepted" && typeof r.firstSeen === "number").map((r) => r.firstSeen as number);
  const mineSeen = seenTimes.length ? Math.min(...seenTimes) : undefined;
  const dests = readSeeds().slice(0, 3).map((s) => s.dest);
  const rows = await Promise.all(
    dests.map(async (dest): Promise<ClaimRow> => {
      const label = labelOf(dest);
      try {
        const got = await fetchRecord(dest, name);
        if (!got) return { dest, label, state: "pending", text: `Not yet propagated to ${label}. Joined containers copy names on their own schedule; check again later.`, at: Date.now() };
        if (got.win.body.edPub === self.edPub) return { dest, label, state: "accepted", text: `${label} holds it for you, first seen ${dateText(got.win.seen.at)}.`, firstSeen: got.win.seen.at, at: Date.now() };
        if (mineSeen !== undefined && mineSeen < got.win.seen.at) {
          return { dest, label, state: "pending", text: `Not yet propagated to ${label}. It holds a later claim by another key for now; when your record reaches it, yours wins, because first seen wins.`, at: Date.now() };
        }
        return { dest, label, state: "lost", text: `${label} gives this name to another key, first seen ${dateText(got.win.seen.at)}, before yours. First seen wins, so the name is theirs.`, at: Date.now() };
      } catch (err) {
        return { dest, label, state: "error", text: `${label} did not answer: ${message(err)}`, at: Date.now() };
      }
    }),
  );
  const next = { ...mine, rows };
  saveMine(next);
  return next;
}

// --------------------------------------------------------------- resolving

type Opened = { rec: NameRecord; inner: Sealed };

/** Every check the container made, made again here, then the sealed card opened and checked against the binding. */
export function openNameRecord(raw: unknown, name: string): Opened | null {
  try {
    if (!isRecord(raw) || raw.kind !== "name" || !isRecord(raw.body) || !isRecord(raw.seen)) return null;
    const rec = raw as unknown as NameRecord;
    const { token, sealKey } = nameKeys(name);
    if (rec.body.token !== token) return null;
    if (nameBindingFault(rec.body, verifySig, verify)) return null;
    if (!nameSeenOk(rec, verifySig)) return null;
    if (!rec.body.context.endsWith(`|${rec.seen.node}`)) return null;
    const inner = JSON.parse(unseal(sealKey, rec.body.seal)) as Sealed;
    if (!isRecord(inner) || inner.name !== normName(name) || !isCard(inner.card)) return null;
    const card = inner.card;
    if (card.edPub !== rec.body.edPub || (card.child !== undefined && card.child !== rec.body.child)) return null;
    if (!verifyRoll2(card.edPub, card.tp, card.roll, card.xPub, card.kemPub, card.rollSig2)) return null;
    if (inner.site !== undefined && !/^[a-z0-9-]{3,32}$/.test(String(inner.site))) return null;
    return { rec, inner };
  } catch {
    return null;
  }
}

async function fetchRecord(dest: string, name: string): Promise<{ win: NameRecord; losers: NameRecord[] } | null> {
  const { token } = nameKeys(name);
  let reply: Record<string, unknown>;
  try {
    reply = (await ask(dest, "GET", `/v1/dins/${token}`)) as Record<string, unknown>;
  } catch (err) {
    if (/not registered/i.test(message(err))) return null;
    throw err;
  }
  const win = openNameRecord(reply.name, name);
  if (!win) throw new TransportError("bad-reply", "That container's name record did not check.");
  const losers = (Array.isArray(reply.losers) ? reply.losers : []).map((r) => openNameRecord(r, name)).filter((x): x is Opened => x !== null);
  return { win: win.rec, losers: losers.map((l) => l.rec) };
}

export type Claimant = { edPub: string; firstSeen: number };
export type Resolution = {
  name: string;
  /** Where the answer came from. "container" was checked just now; the rest are on this phone. */
  source: "container" | "cache" | "self" | "keyring" | "cards" | "book";
  edPub: string;
  card?: Card;
  address?: string;
  displayName: string;
  site?: string;
  firstSeen?: number;
  /** Other keys that claimed the same name later. They lost: first seen wins. */
  conflict: Claimant[];
  reached: number;
  asked: number;
};
export type ResolveResult = { found: Resolution | null; text: string; reached: number; asked: number };

type CacheRow = Resolution & { at: number };
const isCacheRow = (v: unknown): v is CacheRow => isRecord(v) && typeof v.name === "string" && isHex(v.edPub, 32) && typeof v.at === "number" && Array.isArray(v.conflict);

function readCache(): Record<string, CacheRow> {
  const raw = keepRead<Record<string, unknown>>(CACHE_KEY, {}, isRecord);
  const out: Record<string, CacheRow> = {};
  for (const [k, v] of Object.entries(raw)) if (isCacheRow(v) && (v.card === undefined || isCard(v.card))) out[k] = v;
  return out;
}

/** Bounded: the least recently resolved names go first. */
function writeCache(row: Resolution): void {
  const map = readCache();
  map[row.name] = { ...row, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > NAMES.cacheMax) {
    keys.sort((a, b) => (map[a]?.at ?? 0) - (map[b]?.at ?? 0));
    for (const k of keys.slice(0, keys.length - NAMES.cacheMax)) delete map[k];
  }
  keepWrite(CACHE_KEY, map);
}

export function cachedNames(): string[] {
  return Object.keys(readCache());
}

/** Names this phone already trusts without asking anyone: its own, the cache, the keyring, the card book, the phone book. */
export function resolveLocal(name: string, self?: Pick<Self, "edPub" | "displayName"> | null): Resolution | null {
  const clean = normName(name);
  const empty = { conflict: [] as Claimant[], reached: 0, asked: 0 };
  if (self && myNames().some((n) => n.name === clean && n.rows.some((r) => r.state === "accepted"))) {
    return { name: clean, source: "self", edPub: self.edPub, displayName: self.displayName, ...empty };
  }
  const cached = readCache()[clean];
  if (cached) return { ...cached, source: "cache" };
  const address = `${clean}@flyingtomato`;
  const ring = keyringEntries().find((e) => e.handle === clean);
  if (ring) {
    const card = cardFor(ring.address) ?? undefined;
    return { name: clean, source: "keyring", edPub: ring.edPub, card, address: ring.address, displayName: card?.displayName || ring.handle, ...empty };
  }
  const card = cardFor(address);
  if (card) return { name: clean, source: "cards", edPub: card.edPub, card, address, displayName: card.displayName, ...empty };
  const booked = readBook().find((b) => b.handle === clean);
  if (booked) return { name: clean, source: "book", edPub: booked.edPub, address: booked.address, displayName: booked.displayName, ...empty };
  return null;
}

/**
 * dins://name.tomato -> the owner's card and site. Asks up to three of this phone's containers over I2P and takes
 * the claim first seen across all of them. A fresh cache answer is used first; with no container, local answers.
 */
export async function resolveName(text: string, options: { self?: Pick<Self, "edPub" | "displayName"> | null; fresh?: boolean } = {}): Promise<ResolveResult> {
  const parsed = parseDins(text) ?? (() => {
    try {
      return { name: normName(text), path: "/" };
    } catch {
      return null;
    }
  })();
  if (!parsed) return { found: null, text: "That is not a dins name. A name looks like dins://plane.tomato.", reached: 0, asked: 0 };
  const name = parsed.name;
  const cached = readCache()[name];
  if (!options.fresh && cached && Date.now() - cached.at < NAMES.cacheFreshMs) return { found: { ...cached, source: "cache" }, text: "", reached: 0, asked: 0 };
  const dests = readSeeds().slice(0, 3).map((s) => s.dest);
  const rows = await Promise.allSettled(dests.map((dest) => fetchRecord(dest, name)));
  const reached = rows.filter((r) => r.status === "fulfilled").length;
  const records: NameRecord[] = [];
  for (const r of rows) if (r.status === "fulfilled" && r.value) records.push(r.value.win, ...r.value.losers);
  if (records.length) {
    const win = records.reduce((best, r) => (nameWins(r, best) ? r : best));
    const inner = openNameRecord(win, name)!.inner;
    const conflict = new Map<string, Claimant>();
    for (const r of records) if (r.body.edPub !== win.body.edPub && !conflict.has(r.body.edPub)) conflict.set(r.body.edPub, { edPub: r.body.edPub, firstSeen: r.seen.at });
    const address = `${inner.card.handle}@flyingtomato`;
    rememberCard(inner.card);
    const found: Resolution = {
      name,
      source: "container",
      edPub: win.body.edPub,
      card: inner.card,
      address,
      displayName: inner.card.displayName,
      ...(inner.site ? { site: inner.site } : {}),
      firstSeen: win.seen.at,
      conflict: [...conflict.values()],
      reached,
      asked: dests.length,
    };
    writeCache(found);
    return { found, text: "", reached, asked: dests.length };
  }
  const local = resolveLocal(name, options.self);
  if (local) return { found: { ...local, reached, asked: dests.length }, text: "", reached, asked: dests.length };
  if (dests.length === 0) return { found: null, text: `Nobody on this phone is called ${name}, and there is no container to ask. Add one on the Node screen.`, reached, asked: 0 };
  if (reached === 0) return { found: null, text: `None of your containers answered, and nobody on this phone is called ${name}.`, reached, asked: dests.length };
  return { found: null, text: `Nobody has registered dins://${name}.tomato on your containers yet.`, reached, asked: dests.length };
}

/** Plain words for a conflict, shown next to the person. */
export function conflictText(found: Resolution, me?: string): string {
  if (!found.conflict.length) return "";
  const lost = me ? found.conflict.find((c) => c.edPub === me) : undefined;
  if (lost) return `Your claim on ${found.name} lost: another key was first seen with it on ${found.firstSeen ? dateText(found.firstSeen) : "an earlier day"}. First seen wins.`;
  const n = found.conflict.length;
  return `${n === 1 ? "Someone else" : `${n} other keys`} also claimed ${found.name}, later. ${found.displayName} was first seen with it${found.firstSeen ? ` on ${dateText(found.firstSeen)}` : ""}, so it is theirs.`;
}

export type SitePage = { name: string; owner: string; title: string; text: string };

const isSitePage = (v: unknown): v is SitePage & { at: number } =>
  isRecord(v) && typeof v.name === "string" && isHex(v.owner, 32) && typeof v.title === "string" && typeof v.text === "string" && typeof v.at === "number";

function readSiteCache(): Record<string, SitePage & { at: number }> {
  const raw = keepRead<Record<string, unknown>>(SITE_CACHE_KEY, {}, isRecord);
  const out: Record<string, SitePage & { at: number }> = {};
  for (const [k, v] of Object.entries(raw)) if (isSitePage(v)) out[k] = v;
  return out;
}

function writeSiteCache(page: SitePage): void {
  const map = readSiteCache();
  map[`${page.owner}:${page.name}`] = { ...page, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > 40) {
    keys.sort((a, b) => (map[a]?.at ?? 0) - (map[b]?.at ?? 0));
    for (const k of keys.slice(0, keys.length - 40)) delete map[k];
  }
  keepWrite(SITE_CACHE_KEY, map);
}

/** The dins site a name points to, if any, from this phone's containers (or local cache when offline). The page must belong to the name's key. */
export async function openSite(found: Resolution): Promise<SitePage | null> {
  const site = found.site ?? found.name;
  for (const seed of readSeeds().slice(0, 3)) {
    try {
      const page = (await ask(seed.dest, "GET", `/v1/site/${site}`)) as Record<string, unknown>;
      if (page.owner !== found.edPub) continue;
      const title = typeof page.title === "string" ? page.title.slice(0, 120) : site;
      const body = ["text", "body", "content", "html"].map((k) => page[k]).find((v) => typeof v === "string") as string | undefined;
      const result: SitePage = { name: site, owner: found.edPub, title, text: (body ?? "").replace(/<[^>]*>/g, " ").slice(0, 20_000) };
      writeSiteCache(result);
      return result;
    } catch {
      // not seeded there or container offline
    }
  }
  const cached = readSiteCache()[`${found.edPub}:${site}`];
  return cached ? { name: cached.name, owner: cached.owner, title: cached.title, text: cached.text } : null;
}

// ------------------------------------------------ certified clean .tomato & sub-nested DINS (FIPS 205 PQ + 05/Dec/2026)

/** Parses clean single-label (`alice.tomato`) or sub-nested (`mail.box.alice.tomato`) hosts safely. */
export function parseTomatoHost(raw: string): string | null {
  try {
    const trimmed = raw.trim().replace(/\/+$/, "");
    if (!trimmed) return null;
    return normalizeTomatoHost(trimmed);
  } catch {
    return null;
  }
}

export type CertifiedTomatoRecord = {
  address: string;
  dins: string;
  owner: string;
  id: string;
  cert: EpochKeyringCert;
  ownership: TomatoOwnershipProof;
  visibility?: DinsVisibility;
  title?: string;
  summary?: string;
  merkleRoot: string;
  firstSeen?: DinsFirstSeen;
  networkId: string;
  pqVerified: boolean;
  source: "container" | "cache" | "local";
  genesisAnchor: string;
  merkleGenesisRoot: string;
  at: number;
};

const isCertifiedRecord = (v: unknown): v is CertifiedTomatoRecord =>
  isRecord(v) &&
  typeof v.address === "string" &&
  typeof v.dins === "string" &&
  isHex(v.owner, 32) &&
  typeof v.id === "string" &&
  isRecord(v.cert) &&
  isRecord(v.ownership) &&
  typeof v.merkleRoot === "string" &&
  typeof v.at === "number";

function readCertCache(): Record<string, CertifiedTomatoRecord> {
  const raw = keepRead<Record<string, unknown>>(CERT_CACHE_KEY, {}, isRecord);
  const out: Record<string, CertifiedTomatoRecord> = {};
  for (const [k, v] of Object.entries(raw)) if (isCertifiedRecord(v)) out[k] = v;
  return out;
}

function writeCertCache(row: CertifiedTomatoRecord): void {
  const map = readCertCache();
  map[row.address] = { ...row, at: Date.now() };
  const keys = Object.keys(map);
  if (keys.length > NAMES.cacheMax) {
    keys.sort((a, b) => (map[a]?.at ?? 0) - (map[b]?.at ?? 0));
    for (const k of keys.slice(0, keys.length - NAMES.cacheMax)) delete map[k];
  }
  keepWrite(CERT_CACHE_KEY, map);
}

export function certifiedNames(): CertifiedTomatoRecord[] {
  return Object.values(readCertCache()).sort((a, b) => b.at - a.at);
}

export function forgetCertifiedName(address: string): void {
  const map = readCertCache();
  delete map[address];
  keepWrite(CERT_CACHE_KEY, map);
}

export type CertifiedClaimOptions = {
  dest?: string;
  kind?: DinsItemKind;
  rootCert?: string;
  epoch?: number;
  containerSize?: number;
  meta?: Record<string, unknown>;
  cosigner?: { edSecret: string; edPub: string; role?: "peer" | "node" | "introducer" };
  cert?: EpochKeyringCert;
  serverless?: boolean;
  /** Default `"private"` (exact-address-only via blinded `tk`). Explicit `"public"` opts in to Public Searchable directory & ZK-Gopher. */
  visibility?: DinsVisibility;
  title?: string;
  summary?: string;
  keywords?: string[];
};

/**
 * Builds an unsigned-by-peer EpochKeyringCert (1 signature from owner) for a clean `.tomato`
 * or sub-nested `mail.box.alice.tomato` host, ready for an introduced peer to co-sign via `cosignEpochCert`.
 */
export function prepareCertifiedTomato(
  self: Self,
  target: string,
  opts: Pick<CertifiedClaimOptions, "kind" | "rootCert" | "epoch" | "containerSize" | "meta"> = {},
): EpochKeyringCert {
  const normalizedInput = target.trim().toLowerCase().replace(/\/+$/, "");
  const host = normalizedInput.includes(".")
    ? normalizeTomatoHost(normalizedInput)
    : normalizeTomatoHost(`${normalizedInput}.tomato`);
  const labels = host.slice(0, -".tomato".length).split(".");
  const epoch = Math.max(0, Math.floor(opts.epoch ?? 0));
  const childHash = childOf(self.edPub);
  const rootCert = opts.rootCert && isHex(opts.rootCert, 32)
    ? opts.rootCert
    : bytesToHex(sha256(utf8ToBytes(`flyingtomato/root-cert/${self.edPub}`)));

  const edSecretBytes = hexToBytes(self.edSecret);
  const zkSecret = sha256(edSecretBytes);
  try {
    const zkCommitment = commit(self.phone || "5550000000", self.handle, zkSecret);
    const zkContext = parentalZkContext({ childHash, rootCert, epoch, pchHeaderHex: PCH_HEADER_HEX });
    const zkProof = prove(zkSecret, zkCommitment, zkContext);
    const parental = makeParentalIdentity({
      handle: self.handle,
      edSecret: self.edSecret,
      edPub: self.edPub,
      rootCert,
      epoch,
      zkCommitment,
      zkProof,
      zkContext,
    });

    const leaf = labels[0] as string;
    const parentHost = labels.length > 1 ? `${labels.slice(1).join(".")}.tomato` : "";
    const item = entangleDins({
      kind: opts.kind ?? (labels.length > 1 ? "service" : "identity"),
      name: leaf,
      label: leaf,
      childHash,
      rootCert,
      parentDins: parentHost,
      parentalHash: parental.parentalHash,
      containerSize: opts.containerSize ?? 0,
      meta: opts.meta ?? {},
    });

    const pathway = deriveStoragePathway(edSecretBytes, item, epoch);
    try {
      return makeEpochKeyringCert({
        parental,
        item,
        epoch,
        rootCert,
        childHash,
        signerEdSecret: self.edSecret,
        signerEdPub: self.edPub,
        storageKeyCommitment: storageCommitmentOf(pathway, item, epoch),
        pchDigest: pchCloveDigest([]),
      });
    } finally {
      pathway.fill(0);
    }
  } finally {
    edSecretBytes.fill(0);
    zkSecret.fill(0);
  }
}

/** Co-signs a peer's `.tomato` EpochKeyringCert as an introduced peer. */
export function cosignCertifiedTomato(
  cert: EpochKeyringCert,
  cosigner: { edSecret: string; edPub: string; role?: "peer" | "node" | "introducer" },
): EpochKeyringCert {
  return cosignEpochCert(cert, {
    cosignerEdSecret: cosigner.edSecret,
    cosignerEdPub: cosigner.edPub,
    role: cosigner.role ?? "introducer",
  });
}

/**
 * Claims and binds a clean `.tomato` or sub-nested `mail.box.alice.tomato` address:
 * `makeParentalIdentity` -> `entangleDins` -> `makeEpochKeyringCert` -> `cosignEpochCert` ->
 * automatic FIPS 205 `slh_dsa_sha2_128f` PQ hybrid signature -> `bindBlindedDins` (when a full node
 * is configured and reachable) + local offline cache for serverless lookup when all full nodes are offline.
 *
 * Visibility defaults to `"private"` (exact-address-only via blinded `tk`). Only explicit
 * `visibility: "public"` signs and publishes an opt-in `ft-dins-public-listing-v1` directory record.
 */
export async function claimCertifiedTomato(
  self: Self,
  target: string,
  opts: CertifiedClaimOptions = {},
): Promise<CertifiedTomatoRecord> {
  const visibility = normalizeDinsVisibility(opts.visibility);
  let dest = opts.serverless ? "" : (opts.dest ?? readSeeds().filter((s) => s.own)[0]?.dest ?? readSeeds()[0]?.dest ?? "");
  let epoch = opts.epoch;
  let net = dest ? knownNode(dest).report?.networkId ?? "" : "";
  if (dest && (!net || epoch === undefined)) {
    try {
      const rep = await nodeReport(dest);
      if (!rep.ok || !rep.networkId) {
        if (opts.dest) throw new Error(rep.reason || "Container identity did not verify.");
        dest = "";
        net = "";
      } else {
        net = rep.networkId;
        if (epoch === undefined) epoch = rep.epoch;
      }
    } catch (err) {
      if (opts.dest && !(err instanceof TransportError)) throw err;
      dest = "";
      net = "";
    }
  }

  let cert = opts.cert ?? prepareCertifiedTomato(self, target, {
    kind: opts.kind,
    rootCert: opts.rootCert,
    epoch: epoch ?? 0,
    containerSize: opts.containerSize,
    meta: opts.meta,
  });

  if (opts.cosigner) {
    cert = cosignEpochCert(cert, {
      cosignerEdSecret: opts.cosigner.edSecret,
      cosignerEdPub: opts.cosigner.edPub,
      role: opts.cosigner.role ?? "introducer",
    });
  }

  const certCheck = verifyEpochKeyringCert(cert, { minSigs: 2 });
  if (!certCheck.ok) {
    throw new Error(`Introduction multi-sig required before binding: ${certCheck.reason}`);
  }

  // Automatically attach FIPS 205 SLH-DSA-SHA2-128f post-quantum hybrid signature derived from owner secret.
  const edSecretBytes = hexToBytes(self.edSecret);
  let pqSig;
  let ownership: TomatoOwnershipProof;
  try {
    const pqKeys = pqKeygenFromSeed(edSecretBytes);
    const baseOwn = signTomatoOwnership(cert, self.edSecret);
    pqSig = signPqDigest(hexToBytes(baseOwn.digestHex), pqKeys.secretKey);
    ownership = signTomatoOwnership(cert, self.edSecret, { pqSig });
  } finally {
    edSecretBytes.fill(0);
  }
  const ownCheck = verifyTomatoOwnership(ownership, cert, { verifyPqSig: verifyPqDigest, requirePq: true });
  if (!ownCheck.ok) throw new Error(ownCheck.reason);

  const publicListing =
    visibility === "public"
      ? makePublicDinsListing(self, cert, {
          title: opts.title || cert.item.address,
          summary: opts.summary || "",
          keywords: opts.keywords || [],
          pqCertified: ownCheck.pqVerified,
        })
      : null;

  if (dest) {
    try {
      const bound = await bindBlindedDins(dest, self, cert, { net, pqSig, publicListing });
      const row: CertifiedTomatoRecord = {
        address: bound.address,
        dins: bound.dins,
        owner: self.edPub,
        id: bound.id,
        cert,
        ownership,
        visibility: bound.visibility,
        title: publicListing?.title,
        summary: publicListing?.summary,
        merkleRoot: bound.merkleRoot,
        firstSeen: bound.firstSeen,
        networkId: net,
        pqVerified: ownCheck.pqVerified,
        source: "container",
        genesisAnchor: cert.parental.genesisAnchor || GENESIS_ANCHOR_HEX,
        merkleGenesisRoot: cert.parental.merkleGenesisRoot || MERKLE_GENESIS_ROOT,
        at: Date.now(),
      };
      writeCertCache(row);
      return row;
    } catch (err) {
      if (!(err instanceof TransportError)) throw err;
    }
  }

  const localId = bytesToHex(sha256(utf8ToBytes(`${cert.item.address}|${cert.item.entangleHash}|${cert.epoch}`)));
  const localRow: CertifiedTomatoRecord = {
    address: cert.item.address,
    dins: cert.item.dins,
    owner: self.edPub,
    id: localId,
    cert,
    ownership,
    visibility,
    title: publicListing?.title,
    summary: publicListing?.summary,
    merkleRoot: MERKLE_GENESIS_ROOT,
    networkId: "serverless-local",
    pqVerified: ownCheck.pqVerified,
    source: "local",
    genesisAnchor: cert.parental.genesisAnchor || GENESIS_ANCHOR_HEX,
    merkleGenesisRoot: cert.parental.merkleGenesisRoot || MERKLE_GENESIS_ROOT,
    at: Date.now(),
  };
  writeCertCache(localRow);
  return localRow;
}

/**
 * Toggles an existing `.tomato` domain between Private (exact-address-only, zero plaintext switch tombstone)
 * and Opt-In Public Searchable (`ft-dins-public-listing-v1`), updating both full nodes and local cache.
 */
export async function updateCertifiedTomatoVisibility(
  self: Self,
  address: string,
  visibilityInput: DinsVisibility,
  opts: { dest?: string; title?: string; summary?: string; keywords?: string[] } = {},
): Promise<{ ok: boolean; address: string; visibility: DinsVisibility; synced: boolean }> {
  const host = normalizeTomatoHost(address);
  const visibility = normalizeDinsVisibility(visibilityInput);
  const cached = readCertCache()[host];
  const listing =
    visibility === "public"
      ? makePublicDinsListing(self, host, {
          title: opts.title || cached?.title || host,
          summary: opts.summary || cached?.summary || "",
          keywords: opts.keywords || [],
          pqCertified: Boolean(cached?.pqVerified),
        })
      : makePrivateDinsSwitch(self, host);

  const dest = opts.dest ?? readSeeds().filter((s) => s.own)[0]?.dest ?? readSeeds()[0]?.dest ?? "";
  let synced = false;
  if (dest) {
    try {
      await setDinsVisibility(dest, listing);
      synced = true;
    } catch (err) {
      if (!(err instanceof TransportError)) throw err;
    }
  }
  if (cached) {
    writeCertCache({
      ...cached,
      visibility,
      title: visibility === "public" ? listing.title : undefined,
      summary: visibility === "public" ? listing.summary : undefined,
    });
  }
  return { ok: true, address: host, visibility, synced };
}

/** Queries opt-in Public Searchable `.tomato` domains from the phone's configured full node. */
export async function listPublicTomatoDirectory(
  opts: { dest?: string; query?: string; limit?: number } = {},
): Promise<{ entries: PublicDinsDirectoryEntry[]; total: number; merkleRoot: string }> {
  const dest = opts.dest ?? readSeeds()[0]?.dest ?? "";
  if (!dest) return { entries: [], total: 0, merkleRoot: MERKLE_GENESIS_ROOT };
  return fetchPublicDinsDirectory(dest, { query: opts.query, limit: opts.limit });
}

/**
 * Resolves a clean `.tomato` or sub-nested `mail.box.alice.tomato` address via `resolveBlindedDins`
 * (verifying blinded FTPK record, multi-sig Introduction cert, Bitcoin-style ownership signature,
 * FIPS 205 PQ signature, DAG causal path, and 05/Dec/2026 SHA-256 Merkle proof), falling back to
 * the phone's local offline cache when serverless or offline.
 */
export async function resolveCertifiedTomato(
  target: string,
  opts: { dests?: string[]; requirePq?: boolean; fresh?: boolean } = {},
): Promise<CertifiedTomatoRecord | null> {
  const host = parseTomatoHost(target);
  if (!host) return null;
  const cached = readCertCache()[host];
  if (!opts.fresh && cached && Date.now() - cached.at < NAMES.cacheFreshMs) {
    return { ...cached, source: cached.source === "local" ? "local" : "cache" };
  }
  const dests = opts.dests ?? readSeeds().slice(0, 3).map((s) => s.dest);
  if (dests.length > 0) {
    const got = await resolveBlindedDins(dests, host, {
      verifyPqSig: verifyPqDigest,
      requirePq: opts.requirePq ?? false,
    });
    if (got) {
      const row: CertifiedTomatoRecord = {
        address: got.address,
        dins: got.dins,
        owner: got.owner,
        id: got.id,
        cert: got.cert,
        ownership: got.ownership,
        visibility: got.visibility,
        title: got.publicListing?.title,
        summary: got.publicListing?.summary,
        merkleRoot: got.merkleRoot,
        firstSeen: got.firstSeen,
        networkId: got.networkId,
        pqVerified: got.pqVerified,
        source: "container",
        genesisAnchor: got.cert.parental.genesisAnchor || GENESIS_ANCHOR_HEX,
        merkleGenesisRoot: got.cert.parental.merkleGenesisRoot || MERKLE_GENESIS_ROOT,
        at: Date.now(),
      };
      writeCertCache(row);
      return row;
    }
  }
  if (cached) {
    const own = verifyTomatoOwnership(cached.ownership, cached.cert, {
      verifyPqSig: verifyPqDigest,
      requirePq: opts.requirePq ?? false,
    });
    if (own.ok) return { ...cached, pqVerified: own.pqVerified, source: cached.source === "local" ? "local" : "cache" };
  }
  return null;
}

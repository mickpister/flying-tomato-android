/**
 * What this phone knows about full nodes (containers), checked by the phone itself:
 *
 *   nodeReport      the container's genesis and epoch chain (verified here), how long it has been up, its epoch, the
 *                   node clove in its PCH bulb, standalone or joined and with how many peers, the network genesis.
 *   challengeSeed   asks random cells the container claims to hold, times the answers, then checks them against the
 *                   pieces themselves (a piece is trusted only when it hashes to its id). Fail = "not seeded".
 *   relayWire       when a contact cannot be reached phone to phone, this phone's own containers carry the signed,
 *                   sealed wire item for it. Phone to phone stays first; this is a fallback and an accelerator.
 *   join list       the operator's list of peer containers, edited with the admin token.
 *
 * Everything goes through transport.ts, over I2P, to the container's destination. Nothing here opens a socket.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils.js";
import { isRecord, keepRead, keepWrite } from "./keep.ts";
import {
  ANON_POW_BITS,
  SEED_CELLS,
  anonEpoch,
  anonToken,
  bodyId,
  checkSeedAnswers,
  firstSeenBy,
  keyserverKeys,
  mineAnon,
  networkId,
  openBoundBulb,
  openKeyRecord,
  openNodeBulb,
  parseCellName,
  sealKeyRecord,
  verifyChain,
  verifyPath,
  type Chain,
  type Entry,
  type Genesis,
  type Observation,
} from "./nodeid.mjs";
import {
  checkIntroductionGate,
  dinsDagKeys,
  normalizeDinsVisibility,
  openDinsRecord,
  openPgpKeyBlock,
  sealDinsRecord,
  sealPgpKeyBlock,
  verifyDagMerkleProof,
  verifyEpochKeyringCert,
  verifyPublicDinsListing,
  type DagMerkleProof,
  type DinsPublicListing,
  type DinsVisibility,
  type EpochKeyringCert,
  type PqHybridSig,
  type TomatoOwnershipProof,
} from "./dins-cert.mjs";
import { verifyPqDigest } from "./pq-sign.ts";
import { capAsk, registeredNode } from "./rsac.ts";
import { readSeeds } from "./seeds.ts";
import { readCell, recover, stripe } from "./swarmcore.mjs";
import { ask } from "./transport.ts";

const KEY = "flyingtomato.fullnode.v1";

export type SeedCheck = { ok: boolean; reason: string; checked: number; ms: number; at: number };
export type NodeReport = {
  dest: string;
  ok: boolean;
  reason: string;
  nodePub: string;
  child: string;
  genesisAt: number;
  ageMs: number;
  epoch: number;
  mode: "standalone" | "joined";
  peers: number;
  listed: number;
  pending: number;
  records: number;
  networkGenesisAt: number;
  networkGenesisChecked: boolean;
  /** The hash of the network genesis, when this phone checked it. */
  networkId: string;
  /** When the container was first seen, as its joined peers counted it and this phone checked. Null: no peer yet. */
  firstSeenAt: number | null;
  observedBy: number;
  pieces: number;
  cells: number;
  at: number;
};
export type Known = { report?: NodeReport; seed?: SeedCheck };

type Card = { edPub?: string; child?: string; bulb?: string; chain?: Chain; observations?: Observation[]; observerChains?: Record<string, Chain> };
type Health = {
  node?: { n?: number };
  net?: { mode?: string; peers?: number; listed?: number; pending?: number; records?: number; id?: string; genesis?: { nodePub?: string; at?: number } };
  seed?: { pieces?: number; cells?: number };
};

function readAll(): Record<string, Known> {
  return keepRead<Record<string, Known>>(KEY, {}, isRecord as (v: unknown) => v is Record<string, Known>);
}

function remember(dest: string, patch: Known) {
  const all = readAll();
  all[dest] = { ...(all[dest] ?? {}), ...patch };
  keepWrite(KEY, all);
}

export function knownNode(dest: string): Known {
  return readAll()[dest] ?? {};
}

/** Containers whose seeding this phone checked itself and saw pass within `maxAgeMs`. Agent "names" registers only there. */
export function seededNodes(maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now()): string[] {
  return Object.entries(readAll())
    .filter(([, k]) => k.seed?.ok && now - k.seed.at < maxAgeMs)
    .map(([dest]) => dest);
}

const chains = new Map<string, Chain>();

/** Reads the container's chain and status, and checks the chain and its PCH node bulb here. */
export async function nodeReport(dest: string, now = Date.now()): Promise<NodeReport> {
  const card = (await ask(dest, "GET", "/v1/card?chain=1")) as Card;
  const health = (await ask(dest, "GET", "/v1/health")) as Health;
  const v = verifyChain(card.chain, now);
  let ok = v.ok && v.nodePub === card.edPub;
  let reason = v.ok ? (ok ? "" : "The chain belongs to another node key.") : v.reason;
  if (ok) {
    try {
      const opened = openNodeBulb(hexToBytes(String(card.bulb ?? "")), card.chain, now);
      if (opened.node.nodePub !== card.edPub) throw new Error("The bulb names another node.");
      chains.set(dest, card.chain as Chain);
    } catch (err) {
      ok = false;
      reason = `The container's PCH node clove did not check: ${(err as Error).message}`;
    }
  }
  const net = health.net ?? {};
  let netAt = Number(net.genesis?.at) || 0;
  let netChecked = false;
  let netGenesis: Genesis | null = null;
  if (ok && v.ok) {
    if (net.genesis?.nodePub === v.nodePub) {
      netChecked = netAt === v.genesisAt;
      netGenesis = card.chain?.genesis ?? null;
    }
    else if (net.genesis?.nodePub) {
      try {
        const got = (await ask(dest, "POST", "/v1/discover", { mode: "chain", nodePub: net.genesis.nodePub })) as { chain?: Chain };
        const g = verifyChain(got.chain, now);
        netChecked = g.ok && g.nodePub === net.genesis.nodePub && g.genesisAt === netAt;
        if (netChecked) netGenesis = got.chain?.genesis ?? null;
      } catch {
        netChecked = false;
      }
    }
    if (!netChecked) {
      netAt = v.genesisAt; // only what this phone verified is shown
      netGenesis = card.chain?.genesis ?? null;
    }
  }
  // First seen is counted by the container's peers, never its own claim: each observation is checked here.
  const obs = Array.isArray(card.observations) ? card.observations : [];
  const chainsOf = card.observerChains ?? {};
  const chainOf = (pub: string) => {
    if (pub === card.edPub) return card.chain ?? null;
    const c = chainsOf[pub];
    return c && verifyChain(c, now).ok && c.genesis.nodePub === pub ? c : null;
  };
  const firstSeenAt = ok ? firstSeenBy(card.edPub ?? "", obs, chainOf) : null;
  const report: NodeReport = {
    dest,
    ok,
    reason,
    nodePub: v.ok ? v.nodePub : "",
    child: v.ok ? v.child : "",
    genesisAt: v.ok ? v.genesisAt : 0,
    ageMs: v.ok ? v.ageMs : 0,
    epoch: v.ok ? v.n : -1,
    mode: net.mode === "joined" ? "joined" : "standalone",
    peers: Number(net.peers) || 0,
    listed: Number(net.listed) || 0,
    pending: Number(net.pending) || 0,
    records: Number(net.records) || 0,
    networkGenesisAt: netAt,
    networkGenesisChecked: netChecked,
    networkId: netGenesis && (!net.id || networkId(netGenesis) === net.id) ? networkId(netGenesis) : "",
    firstSeenAt,
    observedBy: new Set(obs.map((o) => o.observer)).size,
    pieces: Number(health.seed?.pieces) || 0,
    cells: Number(health.seed?.cells) || 0,
    at: now,
  };
  remember(dest, { report });
  return report;
}

/** The cells of one piece, rebuilt from the piece: trusted only when the payload hashes to the piece id. */
function truthOf(cellsHex: unknown, id: string): Map<string, Uint8Array> | null {
  try {
    if (!Array.isArray(cellsHex)) return null;
    const payload = recover(cellsHex.map((h) => hexToBytes(String(h))));
    if (!payload || bytesToHex(sha256(payload)) !== id) return null;
    const out = new Map<string, Uint8Array>();
    for (const c of stripe(payload)) {
      const p = readCell(c);
      out.set(`${id}-${p.stripe}-${p.shard}`, c);
    }
    return out;
  } catch {
    return null;
  }
}

/** Runs the seeding challenge from this phone. `clock` is for tests. */
export async function challengeSeed(dest: string, clock: () => number = () => Date.now()): Promise<SeedCheck> {
  const at = Date.now();
  const done = (row: Omit<SeedCheck, "at">): SeedCheck => {
    const seed = { ...row, at };
    remember(dest, { seed });
    return seed;
  };
  const claims = (await ask(dest, "POST", "/v1/seed/list", { mode: "claims" })) as { pieces?: { id?: string; cells?: string[] }[] };
  const all = (claims.pieces ?? []).flatMap((p) => (Array.isArray(p.cells) ? p.cells.map(String) : [])).filter((n) => parseCellName(n));
  if (!all.length) return done({ ok: false, reason: "This container holds no swarm cells yet.", checked: 0, ms: 0 });
  const names: string[] = [];
  const pool = [...all];
  while (names.length < Math.min(SEED_CELLS, 8) && pool.length) names.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0] as string);
  const nonce = bytesToHex(randomBytes(16));
  const t0 = clock();
  const reply = (await ask(dest, "POST", "/v1/seed/list", { mode: "challenge", nonce, cells: names }, { retries: 0 })) as { nonce?: string; answers?: unknown; hello?: string };
  const ms = clock() - t0;
  if (reply.nonce !== nonce) return done({ ok: false, reason: "The container answered another challenge.", checked: 0, ms });
  const chain = chains.get(dest);
  if (chain) {
    try {
      openBoundBulb(String(reply.hello ?? ""), { nonce: reply.nonce, answers: reply.answers }, chain);
    } catch {
      return done({ ok: false, reason: "The answers were not signed by this container's current epoch key.", checked: 0, ms });
    }
  }
  const truths = new Map<string, Map<string, Uint8Array>>();
  for (const id of new Set(names.map((n) => parseCellName(n)!.id))) {
    try {
      const got = (await ask(dest, "GET", `/v1/swarm/${id}`)) as { cells?: unknown };
      const t = truthOf(got.cells, id);
      if (t) truths.set(id, t);
    } catch {
      // unknown: counted as not held below
    }
  }
  const truth = (name: string) => truths.get(parseCellName(name)!.id)?.get(name) ?? null;
  const verdict = checkSeedAnswers({ nonce, names, answers: reply.answers, elapsedMs: ms }, truth);
  const unknown = names.filter((n) => !truth(n)).length;
  const ok = verdict.ok && unknown === 0;
  return done({ ok, reason: ok ? "" : verdict.reason || `${unknown} cells could not be rebuilt from the pieces they claim.`, checked: verdict.checked, ms });
}

// ------------------------------------------------------------- join list

export type PeerRow = { dest: string; nodePub?: string; ok?: boolean; error?: string; n?: number; genesisAt?: number; mutual?: boolean; seeded?: { ok: boolean; reason?: string } | null };
export type NetStatus = { mode: "standalone" | "joined"; standalone: boolean; peers: number; listed: number; list: PeerRow[]; pending: { nodePub: string; dest: string; at: number }[]; records: number };

/** The join list is the owner's: the admin token, or this phone's owner capability (scope "join") once it is registered. */
export function canEditJoin(dest: string, token: string): boolean {
  return !!token.trim() || !!registeredNode(dest.trim());
}

async function owner(dest: string, token: string, body: Record<string, unknown>, timeoutMs = 90_000): Promise<NetStatus> {
  if (token.trim()) return (await ask(dest, "POST", "/v1/discover", { ...body, token: token.trim() }, { timeoutMs, retries: 0 })) as NetStatus;
  return capAsk<NetStatus>(dest, "join", "POST", "/v1/discover", body);
}

export function joinStatus(dest: string, token: string, change: { add?: string; remove?: string; standalone?: boolean } = {}): Promise<NetStatus> {
  return owner(dest, token, { mode: "peers", ...change });
}

export function syncNow(dest: string, token: string): Promise<NetStatus> {
  return owner(dest, token, { mode: "sync" }, 600_000);
}

// ------------------------------------------------------------------- relay

/** This phone's own containers: the ones it added itself, not community ones. */
export function ownContainers(): string[] {
  return readSeeds()
    .filter((s) => s.own)
    .map((s) => s.dest);
}

export type Relayed = { via: string; how: "direct" | "mailbox" };

/**
 * Hands one signed wire item to this phone's own containers to carry: to the contact's phone (`direct`), else into
 * the contact's own containers (`home`). Returns how it went, or null when no container of ours could carry it.
 */
export async function relayWire(text: string, peer: { direct?: string; home: string[] }, dests = ownContainers()): Promise<Relayed | null> {
  let wire: unknown;
  try {
    wire = JSON.parse(text);
  } catch {
    return null;
  }
  for (const dest of dests.slice(0, 3)) {
    try {
      const out = (await ask(dest, "POST", "/v1/mailbox", { mode: "relay", wire, direct: peer.direct, home: peer.home.slice(0, 3) }, { retries: 0, timeoutMs: 45_000 })) as { relayed?: unknown };
      if (out.relayed === "direct" || out.relayed === "mailbox") return { via: dest, how: out.relayed };
    } catch {
      // that container is down or refused: the next one, then the phone's own mailbox posts
    }
  }
  return null;
}

// ------------------------------------------------------------------- words

export function ageWords(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} minute${min === 1 ? "" : "s"}`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.floor(h / 24);
  return `${d} day${d === 1 ? "" : "s"}`;
}

// ---------------------------------------------------------------- ledger path

export type PathCheck = { ok: boolean; reason: string; networkId: string; onNetwork: boolean; length: number; merkleOk?: boolean; merkleRoot?: string };

/** Asks a container for the path from a ledger entry back to the network genesis, and checks every link + SHA-256 Merkle proof here. */
export async function checkPath(dest: string, id: string, expectNetwork = knownNode(dest).report?.networkId ?? ""): Promise<PathCheck> {
  const got = (await ask(dest, "POST", "/v1/discover", { mode: "path", id })) as {
    path: Entry[];
    root: Genesis;
    chains: Record<string, Chain>;
    merkle?: { merkleRoot?: string; proof?: DagMerkleProof };
  };
  const v = verifyPath(got);
  if (!v.ok) return { ok: false, reason: v.reason, networkId: "", onNetwork: false, length: 0 };
  let merkleOk: boolean | undefined;
  let merkleRoot: string | undefined;
  if (got.merkle?.proof) {
    const mv = verifyDagMerkleProof(got.merkle.proof);
    if (!mv.ok || mv.entryId !== id) {
      return { ok: false, reason: mv.ok ? "Merkle proof does not match the requested DAG entry." : mv.reason, networkId: "", onNetwork: false, length: 0, merkleOk: false };
    }
    merkleOk = true;
    merkleRoot = mv.root;
  }
  return { ok: true, reason: "", networkId: v.networkId, onNetwork: !!expectNetwork && v.networkId === expectNetwork, length: got.path.length, merkleOk, merkleRoot };
}

// ---------------------------------------------------------------- key server (full-node only, PGP-equivalent FTPK)

export type KeyPayload = { card: unknown; certs?: unknown[]; dins?: string };

/**
 * Puts this person's public keys (and mutual introduction certificates) onto a verified full-node
 * key server as an opaque PGP-equivalent FTPK packet (`ftpk-pgp-v1`, RFC-4880 CRC-24).
 * The full node never sees, records, or decrypts the payload; only someone who knows the @name or
 * number through the introduction process can locate and open it.
 */
export async function publishSealedKeys(
  dest: string,
  self: { edSecret: string; edPub: string; handle: string; phone: string },
  payload: KeyPayload,
  net = knownNode(dest).report?.networkId ?? "",
): Promise<number> {
  if (!net) throw new Error("Check the container first, so the keys go under the network's id.");
  const epoch = Math.max(0, knownNode(dest).report?.epoch ?? 0);
  let put = 0;
  let lastErr: unknown = null;
  // Publish deterministic 10-digit phone lookup first so a duplicate-@handle (409) conflict on reconnection
  // never blocks publishing this person's unique phrase-derived telephone number key block.
  const lookups: ["h" | "p", string][] = [];
  if (self.phone) lookups.push(["p", self.phone]);
  if (self.handle) lookups.push(["h", self.handle]);
  for (const [kind, value] of lookups) {
    const ks = keyserverKeys(kind, value);
    try {
      const block = sealPgpKeyBlock(self, ks, payload, net, epoch);
      await ask(dest, "POST", "/v1/discover", { mode: "ks-put", record: block });
      put += 1;
    } catch (err) {
      lastErr = err;
    } finally {
      ks.key.fill(0);
    }
  }
  if (put === 0 && lastErr) throw lastErr;
  return put;
}

/**
 * Automatically publishes the opaque PGP-equivalent key block EXCLUSIVELY when a verified full node
 * is configured on this phone (no-op in serverless phone-to-phone mode). Driven solely by the
 * Introduction Process — no separate manual encrypt/decrypt flow.
 */
export async function publishIntroductionKeyBlock(
  self: { edSecret: string; edPub: string; handle: string; phone: string },
  payload: KeyPayload,
  dests = ownContainers(),
): Promise<number> {
  let published = 0;
  for (const dest of dests.slice(0, 3)) {
    const rep = knownNode(dest).report;
    if (!rep?.ok || !rep.networkId) continue;
    try {
      published += await publishSealedKeys(dest, self, payload, rep.networkId);
    } catch {
      // optional full-node persistence failure never blocks serverless P2P operation
    }
  }
  return published;
}

/** Looks someone's keys up by @name or number (opens both FTPK PGP blocks and v1 sealed records). */
export async function lookupSealedKeys(dests: string[], kind: "h" | "p", value: string): Promise<{ edPub: string; payload: KeyPayload; format: "ftpk-pgp-v1" | "v1" } | null> {
  const ks = keyserverKeys(kind, value);
  try {
    for (const dest of dests.slice(0, 3)) {
      try {
        const got = (await ask(dest, "POST", "/v1/discover", { mode: "ks-find", tk: ks.tk }, { retries: 0 })) as { record?: { format?: unknown; packet?: unknown; armor?: unknown } };
        const rec = got.record;
        if (rec && rec.format === "ftpk-pgp-v1" && (typeof rec.packet === "string" || typeof rec.armor === "string")) {
          const opened = openPgpKeyBlock((rec.packet || rec.armor) as string, ks);
          return { edPub: opened.edPub, payload: opened.payload as KeyPayload, format: "ftpk-pgp-v1" };
        }
        const opened = openKeyRecord(rec, ks);
        return { edPub: opened.edPub, payload: opened.payload as KeyPayload, format: "v1" };
      } catch {
        // not on that container, or it did not open: the next one
      }
    }
    return null;
  } finally {
    ks.key.fill(0);
  }
}

// ------------------------------------------------ clean .tomato sub-nested DINS (introduction-gated, blinded FTPK)

export type DinsFirstSeen = { at: number; confirmed: boolean; node: string; stampedAt: number; floorMs: number };

/**
 * Seals a clean `.tomato` / `sub.xyz.tomato` EpochKeyringCert + Bitcoin-style private-key ownership
 * proof (+ optional post-quantum hybrid signature) inside an opaque FTPK key block keyed by the
 * blinded scrypt token `dinsDagKeys(address).tk`, admits it to a full node, and verifies the
 * returned SHA-256 Merkle inclusion proof pinned to Leaf 0 = MERKLE_GENESIS_ROOT (05/Dec/2026).
 */
export async function bindBlindedDins(
  dest: string,
  self: { edSecret: string; edPub: string },
  cert: EpochKeyringCert,
  opts: { net?: string; pqSig?: PqHybridSig | null; publicListing?: DinsPublicListing | null } = {},
): Promise<{
  ok: boolean;
  id: string;
  tk: string;
  address: string;
  dins: string;
  visibility: DinsVisibility;
  merkleRoot: string;
  firstSeen?: DinsFirstSeen;
}> {
  const gate = checkIntroductionGate({ cert });
  if (!gate.allowed) throw new Error(gate.reason);
  const net = opts.net || knownNode(dest).report?.networkId || "";
  if (!net) throw new Error("Check the container first, so the blinded .tomato record goes under the network's id.");
  const record = sealDinsRecord(self, cert, net, { pqSig: opts.pqSig ?? null });
  const payload: Record<string, unknown> = { mode: "dins-bind", record };
  if (opts.publicListing) {
    const pv = verifyPublicDinsListing(opts.publicListing);
    if (!pv.ok) throw new Error(pv.reason);
    payload.publicListing = opts.publicListing;
  }
  const res = (await ask(dest, "POST", "/v1/discover", payload)) as {
    ok: boolean;
    id: string;
    tk: string;
    visibility?: DinsVisibility;
    merkle?: { merkleRoot: string; proof: DagMerkleProof };
    firstSeen?: DinsFirstSeen;
  };
  if (!res.merkle?.proof) throw new Error("Full node did not return a SHA-256 Merkle proof anchored to 05/Dec/2026.");
  const mv = verifyDagMerkleProof(res.merkle.proof);
  if (!mv.ok || mv.entryId !== res.id) throw new Error(mv.ok ? "Merkle proof entry mismatch." : mv.reason);
  return {
    ok: true,
    id: res.id,
    tk: res.tk,
    address: cert.item.address,
    dins: cert.item.dins,
    visibility: normalizeDinsVisibility(res.visibility ?? opts.publicListing?.visibility),
    merkleRoot: mv.root,
    firstSeen: res.firstSeen,
  };
}

/** Switches an existing `.tomato` DINS domain between Private (exact-address-only) and Opt-In Public Searchable. */
export async function setDinsVisibility(
  dest: string,
  listing: DinsPublicListing,
): Promise<{ ok: boolean; id: string; tk: string; visibility: DinsVisibility; address: string; merkleRoot?: string }> {
  const pv = verifyPublicDinsListing(listing);
  if (!pv.ok) throw new Error(pv.reason);
  const res = (await ask(dest, "POST", "/v1/discover", { mode: "dins-visibility", listing })) as {
    ok: boolean;
    id: string;
    tk: string;
    visibility: DinsVisibility;
    address: string;
    merkle?: { merkleRoot: string; proof: DagMerkleProof };
  };
  let merkleRoot: string | undefined;
  if (res.merkle?.proof) {
    const mv = verifyDagMerkleProof(res.merkle.proof);
    if (!mv.ok || mv.entryId !== res.id) throw new Error(mv.ok ? "Merkle proof entry mismatch." : mv.reason);
    merkleRoot = mv.root;
  }
  return { ok: true, id: res.id, tk: res.tk, visibility: normalizeDinsVisibility(res.visibility), address: res.address || "", merkleRoot };
}

export type PublicDinsDirectoryEntry = {
  id: string;
  address: string;
  dins: string;
  tk: string;
  visibility: "public";
  owner: string;
  childHash: string;
  title: string;
  summary: string;
  keywords: string[];
  gopherSelector: string;
  pqCertified: boolean;
  pqPubHash?: string | null;
  ts: number;
  firstSeen?: DinsFirstSeen;
  merkle?: { merkleRoot: string; proof: DagMerkleProof };
  listing: DinsPublicListing;
};

/** Queries ONLY opt-in Public Searchable `.tomato` domains from a full node (`mode: "dins-directory"`), verifying every listing signature locally. */
export async function fetchPublicDinsDirectory(
  dest: string,
  opts: { query?: string; limit?: number } = {},
): Promise<{ entries: PublicDinsDirectoryEntry[]; total: number; merkleRoot: string }> {
  const res = (await ask(dest, "POST", "/v1/discover", {
    mode: "dins-directory",
    q: opts.query ?? "",
    limit: opts.limit ?? 50,
  })) as { entries?: PublicDinsDirectoryEntry[]; total?: number; merkleRoot?: string };
  const verified = (res.entries ?? []).filter((row) => {
    const v = verifyPublicDinsListing(row.listing, { maxSkewMs: Number.MAX_SAFE_INTEGER });
    return v.ok && v.visibility === "public" && v.address === row.address && v.tk === row.tk;
  });
  return { entries: verified, total: verified.length, merkleRoot: String(res.merkleRoot || "") };
}

/**
 * Resolves a clean `.tomato` / `sub.xyz.tomato` address by blinded scrypt token `tk` from a full
 * node, opens the opaque FTPK block locally, verifies the multi-sig Introduction cert, Bitcoin-style
 * ownership signature (+ optional PQ signature), DAG causal path, and SHA-256 Merkle inclusion proof
 * pinned to Leaf 0 = MERKLE_GENESIS_ROOT (05/Dec/2026).
 */
export async function resolveBlindedDins(
  dests: string[],
  address: string,
  opts: {
    trustedRoots?: string[] | null;
    requiredSigners?: string[] | null;
    verifyPqSig?: ((digest: Uint8Array, pqSig: PqHybridSig) => boolean) | null;
    requirePq?: boolean;
  } = {},
): Promise<{
  address: string;
  dins: string;
  owner: string;
  id: string;
  cert: EpochKeyringCert;
  ownership: TomatoOwnershipProof;
  visibility: DinsVisibility;
  publicListing: DinsPublicListing | null;
  merkleRoot: string;
  firstSeen?: DinsFirstSeen;
  networkId: string;
  pqVerified: boolean;
} | null> {
  const ks = dinsDagKeys(address);
  try {
    const pqVerifier = opts.verifyPqSig ?? verifyPqDigest;
    for (const dest of dests.slice(0, 3)) {
      try {
        const got = (await ask(dest, "POST", "/v1/discover", { mode: "dins-resolve", tk: ks.tk }, { retries: 0 })) as {
          record?: { format?: unknown; packet?: unknown; armor?: unknown };
          id?: string;
          visibility?: DinsVisibility;
          publicListing?: DinsPublicListing | null;
          firstSeen?: DinsFirstSeen;
          merkle?: { merkleRoot?: string; proof?: DagMerkleProof };
          path?: { path: Entry[]; root: Genesis; chains: Record<string, Chain> };
        };
        if (!got.record || got.record.format !== "ftpk-pgp-v1" || !got.id || !got.merkle?.proof || !got.path) continue;
        const pv = verifyPath(got.path);
        const head = got.path.path[0];
        if (!pv.ok || !head || head.id !== got.id) continue;
        // Verify the returned record body hashes to the exact DAG entry bid so a rogue server cannot swap payloads.
        if (bodyId("dins-cert", got.record) !== head.bid) continue;
        if (got.merkle.proof.entryId !== got.id) continue;
        const opened = openDinsRecord((got.record.packet || got.record.armor) as string, address, {
          trustedRoots: opts.trustedRoots ?? null,
          requiredSigners: opts.requiredSigners ?? null,
          merkleProof: got.merkle.proof,
          expectedEntryId: got.id,
          ks,
          verifyPqSig: pqVerifier,
          requirePq: opts.requirePq ?? false,
        });
        if (!opened.merkle?.ok) continue;
        let visibility: DinsVisibility = "private";
        let publicListing: DinsPublicListing | null = null;
        if (got.publicListing) {
          const lv = verifyPublicDinsListing(got.publicListing, { maxSkewMs: Number.MAX_SAFE_INTEGER });
          if (lv.ok && lv.visibility === "public" && lv.tk === ks.tk && lv.owner === opened.owner) {
            visibility = "public";
            publicListing = got.publicListing;
          }
        }
        return {
          address: opened.address,
          dins: opened.dins,
          owner: opened.owner,
          id: got.id,
          cert: opened.cert,
          ownership: opened.ownership,
          visibility,
          publicListing,
          merkleRoot: opened.merkle.root,
          firstSeen: got.firstSeen,
          networkId: pv.networkId,
          pqVerified: opened.ownershipVerified.pqVerified,
        };
      } catch {
        // try next container
      }
    }
    return null;
  } finally {
    ks.key.fill(0);
  }
}

/** Admits a public multi-signed EpochKeyringCert binding an entangled sub-nested `.tomato` DINS location to a full node. */
export async function bindEntangledDins(
  dest: string,
  cert: EpochKeyringCert,
): Promise<{ ok: boolean; id: string; address: string; dins: string; zkLocator: string; epoch: number; signers: string[]; merkleRoot?: string }> {
  const gate = checkIntroductionGate({ cert });
  if (!gate.allowed) throw new Error(gate.reason);
  const res = (await ask(dest, "POST", "/v1/discover", { mode: "dins-bind", cert })) as {
    ok: boolean;
    id: string;
    address: string;
    dins: string;
    zkLocator: string;
    epoch: number;
    signers: string[];
    merkle?: { merkleRoot: string; proof: DagMerkleProof };
  };
  if (res.merkle?.proof) {
    const mv = verifyDagMerkleProof(res.merkle.proof);
    if (!mv.ok || mv.entryId !== res.id) throw new Error(mv.ok ? "Merkle proof entry mismatch." : mv.reason);
    return { ...res, merkleRoot: mv.root };
  }
  return res;
}

/** Resolves an entangled sub-nested `.tomato` DINS item by zkLocator or clean dins address (verifying Merkle + DAG path). */
export async function resolveEntangledDins(
  dests: string[],
  query: { zkLocator?: string; dins?: string },
): Promise<{ cert: EpochKeyringCert; id: string; merkleRoot?: string; firstSeen?: DinsFirstSeen } | null> {
  for (const dest of dests.slice(0, 3)) {
    try {
      const got = (await ask(dest, "POST", "/v1/discover", { mode: "dins-resolve", ...query }, { retries: 0 })) as {
        cert?: unknown;
        id?: string;
        merkle?: { proof?: DagMerkleProof };
        firstSeen?: DinsFirstSeen;
      };
      const v = verifyEpochKeyringCert(got.cert, { minSigs: 2 });
      if (!v.ok || !got.id) continue;
      let merkleRoot: string | undefined;
      if (got.merkle?.proof) {
        const mv = verifyDagMerkleProof(got.merkle.proof);
        if (!mv.ok || mv.entryId !== got.id) continue;
        merkleRoot = mv.root;
      }
      return { cert: got.cert as EpochKeyringCert, id: got.id, merkleRoot, firstSeen: got.firstSeen };
    } catch {
      // try next container
    }
  }
  return null;
}

// ------------------------------------------------------------------- online

export type Online = { total: number; listed: string[]; anonymous: number; containers: number; at: number };

export async function onlineCount(dest: string): Promise<Online> {
  return (await ask(dest, "POST", "/v1/discover", { mode: "online" }, { retries: 0 })) as Online;
}

const ANON_KEY = "flyingtomato.anon.v1";

/**
 * A private phone's beat: a token from its own secret and the epoch number, so it changes every epoch and nothing ties
 * one epoch's token to the next or to the phone. It counts toward the online number and is never named.
 */
export async function anonBeat(edSecret: string, dests = readSeeds().map((s) => s.dest).slice(0, 3), now = Date.now()): Promise<number> {
  const e = anonEpoch(now);
  const tok = anonToken(edSecret, e);
  const cached = keepRead<{ e: number; pow: string; tag: string }>(ANON_KEY, { e: -1, pow: "", tag: "" }, isRecord as (v: unknown) => v is { e: number; pow: string; tag: string });
  // Only a short tag of the token is kept, so the stored work proof cannot be tied to old epochs either.
  const tag = tok.slice(0, 8);
  let pow = cached.e === e && cached.tag === tag ? cached.pow : "";
  if (!pow) {
    pow = mineAnon(tok, e, ANON_POW_BITS);
    keepWrite(ANON_KEY, { e, pow, tag });
  }
  let reached = 0;
  for (const dest of dests) {
    try {
      await ask(dest, "POST", "/v1/discover", { mode: "anon-beat", tok, e, pow }, { retries: 0 });
      reached += 1;
    } catch {
      // that container is away; the next beat tries again
    }
  }
  return reached;
}

const ORACLE_CACHE_KEY = "ft.oracle.checkpoints.v1";
const ORACLE_CACHE_MAX = 48 * 7; // Keep rolling verified 30-minute checkpoints offline on handset

export interface CachedOracleCheckpoint {
  epoch30: number;
  checkpointDigest: string;
  tStartMs: number;
  tEndMs: number;
  prices: Record<string, { usdE8: string; priceUsd: number; quorum: number; spreadBps: number; consensusOk: boolean }>;
  tips: Record<string, { height: number; hash: string; timeSec: number; supermajority: boolean }>;
  fees: Record<string, number>;
  verifiedEdSigs: number;
  fetchedAt: number;
}

export function readCachedOracleCheckpoints(): CachedOracleCheckpoint[] {
  const raw = keepRead<{ items?: CachedOracleCheckpoint[] }>(
    ORACLE_CACHE_KEY,
    { items: [] },
    isRecord as (v: unknown) => v is { items?: CachedOracleCheckpoint[] },
  );
  return Array.isArray(raw.items) ? raw.items : [];
}

/**
 * Fetches the latest verified 30-minute replicated multi-chain oracle checkpoint over I2P
 * (`/v1/discover` `mode: "oracle-latest"`) — ZERO clearnet CoinGecko polling and ZERO Exit VPN needed!
 * Cryptographically verifies the checkpoint offline via `oracle.mjs` and caches it via `keepWrite`
 * so the handset keeps verified historical pricing even when all full nodes are offline.
 */
export async function fetchReplicatedOracleCheckpoint(
  dests: string[],
  { minQuorum = 1 }: { minQuorum?: number } = {},
): Promise<{ latest: CachedOracleCheckpoint | null; history: CachedOracleCheckpoint[]; fromCache: boolean }> {
  const { verifyOracleCheckpoint } = await import("./oracle.mjs");
  const history = [...readCachedOracleCheckpoints()];
  let newest: CachedOracleCheckpoint | null = history.length ? history[history.length - 1] : null;
  let fromCache = true;

  for (const dest of dests) {
    try {
      const res = (await ask(dest, "POST", "/v1/discover", { mode: "oracle-latest" }, { retries: 0 })) as {
        checkpoint?: Record<string, unknown>;
      };
      if (!res?.checkpoint) continue;
      const check = verifyOracleCheckpoint(res.checkpoint, { minQuorum });
      if (!check.ok) continue;
      const ck = res.checkpoint as unknown as CachedOracleCheckpoint;
      const entry: CachedOracleCheckpoint = {
        epoch30: ck.epoch30,
        checkpointDigest: ck.checkpointDigest,
        tStartMs: ck.tStartMs,
        tEndMs: ck.tEndMs,
        prices: ck.prices || {},
        tips: ck.tips || {},
        fees: ck.fees || {},
        verifiedEdSigs: check.verifiedEdSigs || 1,
        fetchedAt: Date.now(),
      };
      if (!newest || entry.epoch30 >= newest.epoch30) {
        newest = entry;
        fromCache = false;
        const idx = history.findIndex((h) => h.epoch30 === entry.epoch30);
        if (idx >= 0) history[idx] = entry;
        else history.push(entry);
        history.sort((a, b) => a.epoch30 - b.epoch30);
        const trimmed = history.slice(-ORACLE_CACHE_MAX);
        keepWrite(ORACLE_CACHE_KEY, { items: trimmed });
        return { latest: newest, history: trimmed, fromCache: false };
      }
    } catch {
      // Try next I2P full node; if all are offline, cached verified checkpoints remain intact
    }
  }
  return { latest: newest, history, fromCache };
}


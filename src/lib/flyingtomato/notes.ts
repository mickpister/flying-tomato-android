/**
 * Introduction notes and mail drops, carried by container mailboxes over I2P.
 *
 * A wire item is one JSON object: { v, k, from, to, ts, p, sig }.
 *   k "n"  a note. `p` is a hybrid X25519 + ML-KEM envelope sealed to the recipient, so a container sees only ciphertext.
 *   k "d"  a mail drop. `p` is also hybrid-sealed to the recipient when agreement keys are present, so Circle names,
 *          member lists, room IDs, and sender handles are opaque ciphertext on container mailboxes and relays.
 *   k "p"  one part of a mail drop too large for one item (a file). `p` is {id, i, n, c}. Parts go phone to phone
 *          only: a container mailbox holds 256 cells, which is about two parts, so it is not a file store.
 * `sig` is the sender's ed25519 signature over everything else, including the recipient, so an item cannot be
 * replayed to someone else. The wire item is striped into 512-byte swarm cells; each cell carries a small
 * work proof so a flood costs the flooder. The recipient reads with a signed request and acknowledges what
 * it has stored, so a lost reply loses nothing.
 *
 * Direct first: when the recipient's card names its own I2P destination, the same wire item goes straight to that
 * phone ("FT1 wire ..."), and a container mailbox is only the fallback for a phone that is off. A phone keeps what
 * it receives directly in a small inbox here until the next read, still sealed. Each wire item is taken once,
 * whichever path brought it, by its signature.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { LIMITS, canon, isHex, lines, minePow } from "./contract.mjs";
import { verifyEdStrict } from "./nodeid.mjs";
import { isArrayOf, isRecord, keepRead, keepWrite } from "./keep.ts";
import { canSayDirect, directEnabled, sayDirect } from "./direct.ts";
import { homeSeeds } from "./seeds.ts";
import { relayWire } from "./fullnode.ts";
import { readCell, recover, stripe } from "./swarmcore.mjs";
import { TransportError, ask, query } from "./transport.ts";

export const MAX_WIRE = 48_000;

export type SelfKeys = { edSecret: string; edPub: string; xSecret: string; kemSecret: string };
export type Peer = { edPub: string; xPub: string; kemPub: string; home: string[]; direct?: string };

/** The message layer's own sealer. Injected so this module has no dependency on the app's crypto. */
export type Sealer = {
  seal(plain: string, xPub: string, kemPub: string): unknown;
  open(envelope: unknown, xSecret: string, kemSecret: string): string;
};

export type Item = { kind: "n" | "d"; from: string; ts: number; body: string };

const SEEN_KEY = "flyingtomato.notes.seen.v1";
const TAKEN_KEY = "flyingtomato.notes.taken.v1";
const INBOX_KEY = "flyingtomato.notes.inbox.v1";
const INBOX_ITEMS = 200;
const INBOX_CHARS = 4_000_000;
const PARTS_KEY = "flyingtomato.notes.parts.v1";
const READY_KEY = "flyingtomato.notes.assembled.v1";
const DONE_KEY = "flyingtomato.notes.done.v1";
/** One part's share of a large drop. With signatures and JSON around it, a part stays under MAX_WIRE. */
export const PART_CHARS = 30_000;
/** 256 parts is about 7.5 MB of envelope: room for the 1 MB file limit after encoding and sealing. */
export const MAX_PARTS = 256;
const PARTS_CHARS = 8_000_000;
const PART_TTL_MS = 60 * 60 * 1000;
const ACK_KEY = "flyingtomato.notes.ack.v1";
const isStrings = isArrayOf((v): v is string => typeof v === "string");
const isAckMap = (v: unknown): v is Record<string, string[]> => isRecord(v) && Object.values(v).every(isStrings);

const sigLine = (w: Record<string, unknown>) => `flying-tomato-note-v1|${canon({ ...w, sig: undefined })}`;

function signed(self: SelfKeys, w: Record<string, unknown>): Record<string, unknown> {
  return { ...w, sig: bytesToHex(ed25519.sign(utf8ToBytes(sigLine(w)), hexToBytes(self.edSecret))) };
}

function verifiedWire(raw: unknown, self: Pick<SelfKeys, "edPub">): Record<string, unknown> | null {
  try {
    if (!isRecord(raw) || raw.v !== 1 || (raw.k !== "n" && raw.k !== "d" && raw.k !== "p") || raw.to !== self.edPub || !isHex(raw.from, 32) || typeof raw.p !== "string") return null;
    if (!verifyEdStrict(hexToBytes(String(raw.sig)), utf8ToBytes(sigLine(raw)), hexToBytes(raw.from as string))) return null;
    if (typeof raw.ts !== "number" || Date.now() - raw.ts > LIMITS.mailboxTtlMs || raw.ts - Date.now() > LIMITS.skewMs) return null;
    return raw;
  } catch {
    return null;
  }
}

export type SendResult = { posted: number; asked: number; direct?: boolean; relayed?: "direct" | "mailbox"; error?: string };

/** The signed wire item, exactly as a mailbox or a direct stream carries it. */
export function wireFor(self: SelfKeys, peer: Peer, kind: "n" | "d", payload: string, sealer: Sealer): string {
  const sealDrop = kind === "d" && Boolean(peer.xPub) && Boolean(peer.kemPub);
  const p = kind === "n" || sealDrop ? JSON.stringify(sealer.seal(payload, peer.xPub, peer.kemPub)) : payload;
  const text = JSON.stringify(signed(self, { v: 1, k: kind, from: self.edPub, to: peer.edPub, ts: Date.now(), p }));
  if (utf8ToBytes(text).length > MAX_WIRE) throw new TransportError("refused", "That is too large to send through a container mailbox.");
  return text;
}

/** Straight to the other phone. True only when that phone said it kept the item. */
async function sendDirect(peer: Peer, text: string): Promise<{ ok: boolean; reply: string }> {
  if (!peer.direct || !directEnabled() || !canSayDirect()) return { ok: false, reply: "" };
  try {
    const reply = await sayDirect(peer.direct, `FT1 wire ${text}`);
    return { ok: reply === "FT1 accepted", reply };
  } catch (err) {
    return { ok: false, reply: String((err as Error)?.message ?? err) };
  }
}

/** A drop too large for one item goes to the other phone in signed parts, one stream each, in order. */
async function sendParts(self: SelfKeys, peer: Peer, payload: string): Promise<SendResult> {
  if (!peer.direct || !directEnabled() || !canSayDirect()) {
    throw new TransportError("refused", "That is too large for a container mailbox. Files over about 30 KB go phone to phone, and this person's card has no direct address yet.");
  }
  const n = Math.ceil(payload.length / PART_CHARS);
  if (n > MAX_PARTS) throw new TransportError("refused", "That file is too large to send.");
  const id = bytesToHex(sha256(utf8ToBytes(payload))).slice(0, 32);
  for (let i = 0; i < n; i++) {
    const p = JSON.stringify({ id, i, n, c: payload.slice(i * PART_CHARS, (i + 1) * PART_CHARS) });
    const text = JSON.stringify(signed(self, { v: 1, k: "p", from: self.edPub, to: peer.edPub, ts: Date.now(), p }));
    if (utf8ToBytes(text).length > MAX_WIRE) throw new TransportError("refused", "That file could not be split into parts.");
    const out = await sendDirect(peer, text);
    if (!out.ok) throw new TransportError("unreachable", `That phone stopped answering after ${i} of ${n} parts.`);
  }
  return { posted: 1, asked: 1, direct: true };
}

export async function send(self: SelfKeys, peer: Peer, kind: "n" | "d", payload: string, sealer: Sealer): Promise<SendResult> {
  if (kind === "d" && payload.length > PART_CHARS) return sendParts(self, peer, payload);
  let text: string;
  try {
    text = wireFor(self, peer, kind, payload, sealer);
  } catch (err) {
    if (kind === "d" && err instanceof TransportError && err.kind === "refused" && /too large/i.test(err.message)) {
      return sendParts(self, peer, payload);
    }
    throw err;
  }
  const direct = await sendDirect(peer, text);
  if (direct.ok) return { posted: 1, asked: 1, direct: true };
  // This phone could not reach that phone. Its own containers, if any answer, may: they carry the same signed item.
  if (peer.direct) {
    const via = await relayWire(text, peer);
    if (via) return { posted: 1, asked: 1, direct: false, relayed: via.how };
  }
  const cells = stripe(utf8ToBytes(text));
  const dests = peer.home.slice(0, 3);
  if (dests.length === 0) {
    const why = peer.direct ? "That phone did not answer and it has no container to hold the note." : "That person has not said which container reaches them.";
    throw new TransportError(peer.direct ? "unreachable" : "no-seed", why);
  }
  const rows = await Promise.allSettled(
    dests.map(async (dest) => {
      for (const cell of cells) await ask(dest, "POST", "/v1/mailbox", { to: peer.edPub, cell: bytesToHex(cell), pow: minePow(cell) });
    }),
  );
  const bad = rows.find((row): row is PromiseRejectedResult => row.status === "rejected");
  if (!rows.some((row) => row.status === "fulfilled") && !peer.direct) {
    // None of their containers answered this phone; one of ours may still reach them.
    const via = await relayWire(text, peer);
    if (via) return { posted: 1, asked: dests.length, direct: false, relayed: via.how };
  }
  return { posted: rows.filter((row) => row.status === "fulfilled").length, asked: dests.length, direct: false, error: bad ? String((bad.reason as Error)?.message ?? bad.reason) : undefined };
}

// ------------------------------------------------------------- direct inbox

const isRawList = isArrayOf((v): v is Record<string, unknown> => isRecord(v));

/**
 * A wire item that arrived straight from another phone. Checked (addressed to `me`, signed by its sender, fresh) and
 * kept, still sealed, until the next pull. `me` is this phone's public key, known even while the screen is locked.
 */
export function acceptDirect(raw: unknown, me: string): boolean {
  if (!isHex(me, 32)) return false;
  const wire = verifiedWire(raw, { edPub: me });
  if (!wire) return false;
  const taken = new Set(keepRead<string[]>(TAKEN_KEY, [], isStrings));
  const inbox = keepRead<Record<string, unknown>[]>(INBOX_KEY, [], isRawList);
  if (wire.k === "p") return storePart(wire);
  const sig = String(wire.sig);
  if (taken.has(sig) || inbox.some((item) => item.sig === sig)) return true; // already have it: say yes so it is not resent
  inbox.push(wire);
  let chars = inbox.reduce((n, item) => n + JSON.stringify(item).length, 0);
  while (inbox.length > INBOX_ITEMS || chars > INBOX_CHARS) chars -= JSON.stringify(inbox.shift()).length;
  // "accepted" goes back to the sender only if the item is really on this phone
  return keepWrite(INBOX_KEY, inbox);
}

type Partial = { from: string; id: string; n: number; at: number; got: Record<string, string> };
type Ready = { from: string; ts: number; body: string };
const isPartials = (v: unknown): v is Record<string, Partial> => isRecord(v);
const isReadyList = isArrayOf((v): v is Ready => isRecord(v) && typeof v.body === "string" && typeof v.from === "string");

/** Keeps one part. When the last part of a drop arrives, the whole drop waits for the next pull. */
function storePart(wire: Record<string, unknown>): boolean {
  let part: { id?: unknown; i?: unknown; n?: unknown; c?: unknown };
  try {
    part = JSON.parse(String(wire.p)) as typeof part;
  } catch {
    return false;
  }
  const { id, i, n, c } = part;
  if (!isHex(id, 16) || !Number.isInteger(n) || !Number.isInteger(i) || typeof c !== "string") return false;
  if ((n as number) < 1 || (n as number) > MAX_PARTS || (i as number) < 0 || (i as number) >= (n as number) || c.length > PART_CHARS) return false;
  const done = keepRead<string[]>(DONE_KEY, [], isStrings);
  const key = `${String(wire.from)}|${id as string}`;
  if (done.includes(key)) return true; // a resend of a drop already put together
  const now = Date.now();
  const parts = keepRead<Record<string, Partial>>(PARTS_KEY, {}, isPartials);
  for (const [k, row] of Object.entries(parts)) if (!isRecord(row) || now - Number(row.at) > PART_TTL_MS) delete parts[k];
  const row: Partial = parts[key] ?? { from: String(wire.from), id: id as string, n: n as number, at: now, got: {} };
  if (row.n !== n) return false;
  row.got[String(i)] = c;
  row.at = now;
  parts[key] = row;
  const total = Object.values(parts).reduce((sum, r) => sum + Object.values(r.got).reduce((m, x) => m + x.length, 0), 0);
  if (total > PARTS_CHARS) return false; // no room: the sender is told, and tries again later
  if (Object.keys(row.got).length < row.n) return keepWrite(PARTS_KEY, parts);
  let body = "";
  for (let k = 0; k < row.n; k++) body += row.got[String(k)] ?? "";
  if (bytesToHex(sha256(utf8ToBytes(body))).slice(0, 32) !== row.id) {
    delete parts[key]; // the parts do not make the drop they claim: start over
    keepWrite(PARTS_KEY, parts);
    return false;
  }
  const ready = keepRead<Ready[]>(READY_KEY, [], isReadyList);
  ready.push({ from: row.from, ts: now, body });
  if (!keepWrite(READY_KEY, ready)) return false;
  delete parts[key];
  keepWrite(PARTS_KEY, parts);
  keepWrite(DONE_KEY, [...done, key].slice(-200));
  return true;
}

/** Parts of large drops still on their way, for the screens. */
export function partsWaiting(): { have: number; of: number }[] {
  return Object.values(keepRead<Record<string, Partial>>(PARTS_KEY, {}, isPartials))
    .filter((row) => isRecord(row) && isRecord(row.got))
    .map((row) => ({ have: Object.keys(row.got).length, of: row.n }));
}

export function inboxSize(): number {
  return keepRead<Record<string, unknown>[]>(INBOX_KEY, [], isRawList).length;
}

function isHybridEnvelope(v: unknown): v is Record<string, string> {
  if (!isRecord(v)) return false;
  if (typeof v.eph !== "string" || typeof v.nonce !== "string" || typeof v.ct !== "string") return false;
  if (v.kem !== undefined && typeof v.kem !== "string") return false;
  return Object.keys(v).every((k) => k === "eph" || k === "kem" || k === "nonce" || k === "ct");
}

function openWire(wire: Record<string, unknown>, self: SelfKeys, sealer: Sealer): Item | null {
  try {
    const rawP = String(wire.p);
    let body: string;
    if (wire.k === "n") {
      body = sealer.open(JSON.parse(rawP), self.xSecret, self.kemSecret);
    } else {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(rawP);
      } catch {
        parsed = null;
      }
      // Sealed drops carry a hybrid envelope directly; legacy v1 plaintext drops remain backward-compatible.
      body = isHybridEnvelope(parsed) ? sealer.open(parsed, self.xSecret, self.kemSecret) : rawP;
    }
    return { kind: wire.k as "n" | "d", from: String(wire.from), ts: Number(wire.ts), body };
  } catch {
    return null; // sealed for another key, or damaged
  }
}

export type PullResult = { items: Item[]; reached: number; asked: number; error?: string };

export async function pull(self: SelfKeys, sealer: Sealer, dests = homeSeeds()): Promise<PullResult> {
  const out: Item[] = [];
  let reached = 0;
  let error: string | undefined;
  const seen = new Set(keepRead<string[]>(SEEN_KEY, [], isStrings));
  const acks = keepRead<Record<string, string[]>>(ACK_KEY, {}, isAckMap);
  const taken = new Set(keepRead<string[]>(TAKEN_KEY, [], isStrings));

  // Large drops put together from parts.
  const ready = keepRead<Ready[]>(READY_KEY, [], isReadyList);
  if (ready.length) {
    keepWrite(READY_KEY, []);
    for (const row of ready) out.push({ kind: "d", from: row.from, ts: row.ts, body: row.body });
  }

  // What other phones handed over directly comes first. It needs no container and no network.
  const inbox = keepRead<Record<string, unknown>[]>(INBOX_KEY, [], isRawList);
  if (inbox.length) {
    keepWrite(INBOX_KEY, []);
    for (const raw of inbox) {
      const wire = verifiedWire(raw, self);
      if (!wire || wire.k === "p" || taken.has(String(wire.sig))) continue;
      taken.add(String(wire.sig));
      const item = openWire(wire, self, sealer);
      if (item) out.push(item);
    }
  }

  const results = await Promise.allSettled(
    dests.map(async (dest) => {
      const ts = Date.now();
      const sig = bytesToHex(ed25519.sign(utf8ToBytes(lines.mailbox(self.edPub, ts)), hexToBytes(self.edSecret)));
      const owed = acks[dest] ?? [];
      const reply = (await ask(
        dest,
        "GET",
        `/v1/mailbox${query({ to: self.edPub, ts, sig, ack: owed.join(",") })}`,
        undefined,
        { retries: 0, timeoutMs: 15_000 },
      )) as { cells?: { id: string; cell: string }[] };
      return { dest, reply };
    }),
  );

  for (const res of results) {
    if (res.status === "rejected") {
      error = String((res.reason as Error)?.message ?? res.reason);
      continue;
    }
    const { dest, reply } = res.value;
    reached += 1;
    acks[dest] = [];

    const groups = new Map<string, { id: string; bytes: Uint8Array }[]>();
    for (const row of reply.cells ?? []) {
      try {
        const bytes = hexToBytes(row.cell);
        const piece = readCell(bytes).id;
        groups.set(piece, [...(groups.get(piece) ?? []), { id: row.id, bytes }]);
      } catch {
        acks[dest]!.push(row.id); // not a cell we can read: clear it
      }
    }
    for (const [piece, cells] of groups) {
      if (seen.has(piece)) {
        acks[dest]!.push(...cells.map((c) => c.id));
        continue;
      }
      const payload = recover(cells.map((c) => c.bytes));
      if (!payload) continue; // the rest of its cells may still be on the way
      acks[dest]!.push(...cells.map((c) => c.id));
      seen.add(piece);
      let wire: Record<string, unknown> | null = null;
      try {
        wire = verifiedWire(JSON.parse(new TextDecoder().decode(payload)), self);
      } catch {
        wire = null;
      }
      if (!wire || wire.k === "p" || taken.has(String(wire.sig))) continue; // a part never belongs in a mailbox; or a copy that came directly
      taken.add(String(wire.sig));
      const item = openWire(wire, self, sealer); // null: sealed for another key, or damaged; acknowledged above
      if (item) out.push(item);
    }
  }
  keepWrite(SEEN_KEY, [...seen].slice(-1000));
  keepWrite(TAKEN_KEY, [...taken].slice(-1000));
  keepWrite(ACK_KEY, acks);
  return { items: out, reached, asked: dests.length, error: reached || out.length ? undefined : error };
}

export const pieceId = (bytes: Uint8Array) => bytesToHex(sha256(bytes));

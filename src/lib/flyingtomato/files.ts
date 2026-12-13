/**
 * Files between contacts, phone to phone over one I2P stream, with no fixed size cap.
 *
 *   sealing   each file gets its own AES-256-GCM key. Only ciphertext is stored (blobstore.ts) or sent. The chat
 *             letter carries a FileRef: name, type, size, the key and the ciphertext's hash, sealed like any letter.
 *   offering  the sender lets exactly the contact it sent the file to fetch it.
 *   fetching  the receiver opens a "fetch" stream; the sender streams 32 KB chunks; every chunk is acknowledged.
 *   pacing    the sender measures acknowledgements and sizes its window from them: it doubles while acks come back,
 *             grows by one per round past the threshold, and halves when an ack is late. No byte count is fixed;
 *             the path's own speed sets the pace, and the throughput is reported to the screen.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { noteRtt, noteThroughput } from "./bandwidth.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { isHex } from "./contract.mjs";
import { getBlob, putBlob } from "./blobstore.ts";
import { isRecord, keepRead, keepWrite } from "./keep.ts";
import { homeSeeds } from "./seeds.ts";
import { recover, stripe } from "./swarmcore.mjs";
import type { Stream } from "./stream.ts";
import { ask, TransportError } from "./transport.ts";

export const CHUNK = 32 * 1024;
/** Maximum encrypted piece size per RS(4+2) swarm stripe batch (strictly below swarmcore MAX_PAYLOAD = 479,400 B). */
export const SWARM_PIECE_BYTES = 468_000;
const OFFERS_KEY = "flyingtomato.files.offers.v1";
const STALL_MS = 60_000;
const GCM_TAG_BYTES = 16;

export type FileRef = {
  v: 1;
  id: string;
  name: string;
  mime: string;
  size: number;
  key: string;
  nonce: string;
  sha: string;
  /** Optional ordered list of 64-hex SHA-256 swarm piece IDs (each <= 468,000 B ciphertext, striped into 512 B RS(4+2) cells). */
  swarm?: string[];
};

export function isFileRef(v: unknown): v is FileRef {
  if (
    !isRecord(v) ||
    v.v !== 1 ||
    !isHex(v.id, 16) ||
    typeof v.name !== "string" ||
    v.name.length > 200 ||
    typeof v.mime !== "string" ||
    v.mime.length > 120 ||
    !Number.isInteger(v.size) ||
    (v.size as number) < 0 ||
    !isHex(v.key, 32) ||
    !isHex(v.nonce, 12) ||
    !isHex(v.sha, 32)
  ) {
    return false;
  }
  if (v.swarm !== undefined) {
    if (!Array.isArray(v.swarm) || v.swarm.length === 0 || v.swarm.length > 2048 || !v.swarm.every((id) => isHex(id, 32))) {
      return false;
    }
  }
  return true;
}

// ------------------------------------------------------------------ sealing

function fileAad(name: string, mime: string): Uint8Array {
  return utf8ToBytes(`ft-file-v1|${name}|${mime}`);
}

export async function sealFile(bytes: Uint8Array, name: string, mime: string): Promise<FileRef> {
  const cleanName = name.slice(0, 200);
  const cleanMime = (mime || "application/octet-stream").slice(0, 120);
  const key = randomBytes(32);
  const nonce = randomBytes(12);
  try {
    const ct = gcm(key, nonce, fileAad(cleanName, cleanMime)).encrypt(bytes);
    const sha = bytesToHex(sha256(ct));
    const ref: FileRef = { v: 1, id: sha.slice(0, 32), name: cleanName, mime: cleanMime, size: bytes.length, key: bytesToHex(key), nonce: bytesToHex(nonce), sha };
    await putBlob(ref.id, ct);
    return ref;
  } finally {
    key.fill(0);
  }
}

/** The file's bytes, when its ciphertext is on this phone and checks. Null when it has not arrived. */
export async function openFile(ref: FileRef): Promise<Uint8Array | null> {
  const ct = await getBlob(ref.id);
  if (!ct || bytesToHex(sha256(ct)) !== ref.sha) return null;
  const key = hexToBytes(ref.key);
  const nonce = hexToBytes(ref.nonce);
  try {
    try {
      return gcm(key, nonce, fileAad(ref.name, ref.mime)).decrypt(ct);
    } catch {
      // Backward-compatible fallback for legacy refs sealed without AAD.
      // Refs sealed with AAD still fail GCM tag verification here if name or mime was tampered.
      return gcm(key, nonce).decrypt(ct);
    }
  } finally {
    key.fill(0);
  }
}

// ----------------------------------------------------------------- offering

const isOffers = (v: unknown): v is Record<string, string[]> => isRecord(v);

/** The contact (by ed25519 key) this file was sent to may fetch it. */
export function offer(id: string, peerEd: string): void {
  const map = keepRead<Record<string, string[]>>(OFFERS_KEY, {}, isOffers);
  map[id] = [...new Set([...(Array.isArray(map[id]) ? map[id] : []), peerEd])];
  const keys = Object.keys(map);
  if (keys.length > 2000) for (const k of keys.slice(0, keys.length - 2000)) delete map[k];
  keepWrite(OFFERS_KEY, map);
}

export function mayFetch(id: string, peerEd: string): boolean {
  const row = keepRead<Record<string, string[]>>(OFFERS_KEY, {}, isOffers)[id];
  return Array.isArray(row) && row.includes(peerEd);
}

// --------------------------------------------------------------- progress

export type Transfer = { state: "sending" | "receiving" | "done" | "failed"; have: number; of: number; bytesPerSecond: number; window: number; error?: string };
const transfers = new Map<string, Transfer>();

export function transferState(id: string): Transfer | null {
  return transfers.get(id) ?? null;
}

function b64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function unb64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ----------------------------------------------------------------- serving

/** Streams one file to a contact who asked for it, paced by their acknowledgements. Resolves when it is over. */
export async function serve(stream: Stream, id: string, peerEd: string): Promise<boolean> {
  const ct = mayFetch(id, peerEd) ? await getBlob(id) : null;
  if (!ct) {
    stream.send("FT1 none");
    stream.close();
    return false;
  }
  const n = Math.max(1, Math.ceil(ct.length / CHUNK));
  const started = Date.now();
  let window = 4;
  let threshold = 64;
  let next = 0;
  let srtt = 0;
  let acked = 0;
  let lastProgress = Date.now();
  const inflight = new Map<number, number>();
  const lost: number[] = [];
  const done = new Set<number>();
  const row: Transfer = { state: "sending", have: 0, of: n, bytesPerSecond: 0, window };
  transfers.set(id, row);

  const send = (i: number) => {
    inflight.set(i, Date.now());
    stream.send(`FT1 chunk ${i} ${n} ${b64(ct.subarray(i * CHUNK, (i + 1) * CHUNK))}`);
  };
  const pump = () => {
    while (inflight.size < Math.floor(window) && (lost.length || next < n)) {
      const i = lost.length ? (lost.shift() as number) : next++;
      if (!done.has(i)) send(i);
    }
  };

  return new Promise<boolean>((resolve) => {
    let over = false;
    const finish = (ok: boolean, error?: string) => {
      if (over) return;
      over = true;
      clearInterval(timer);
      Object.assign(row, { state: ok ? "done" : "failed", error });
      // a whole file sent is a measurement of this phone's upload (bandwidth.ts picks the router's class from it)
      if (ok) noteThroughput("up", row.bytesPerSecond, ct.length);
      if (srtt) noteRtt(srtt);
      stream.close();
      resolve(ok);
    };
    const timer = setInterval(() => {
      const now = Date.now();
      const rto = Math.max(4000, 3 * srtt);
      let late = false;
      for (const [i, at] of inflight) {
        if (now - at > rto) {
          inflight.delete(i);
          lost.push(i);
          late = true;
        }
      }
      if (late) {
        threshold = Math.max(2, Math.floor(window / 2));
        window = threshold;
        row.window = window;
        pump();
      }
      if (now - lastProgress > STALL_MS) finish(false, "The other phone stopped answering.");
    }, 500);
    (timer as unknown as { unref?: () => void }).unref?.();
    stream.listen(
      (line) => {
        if (line === "FT1 done") return finish(acked >= n);
        const m = /^FT1 ack (\d+)$/.exec(line);
        if (!m) return;
        const i = Number(m[1]);
        const at = inflight.get(i);
        if (at === undefined || done.has(i)) return;
        inflight.delete(i);
        done.add(i);
        acked += 1;
        lastProgress = Date.now();
        const sample = Date.now() - at;
        srtt = srtt ? 0.875 * srtt + 0.125 * sample : sample;
        window = Math.min(256, window < threshold ? window + 1 : window + 1 / window);
        Object.assign(row, { have: acked, window: Math.floor(window), bytesPerSecond: Math.round((acked * CHUNK) / Math.max(0.001, (Date.now() - started) / 1000)) });
        pump();
      },
      () => finish(acked >= n, acked >= n ? undefined : "The stream closed early."),
    );
    pump();
  });
}

// ---------------------------------------------------------------- fetching

/** Takes one file over a stream the caller opened, checks it whole, stores it. */
export function receive(stream: Stream, ref: FileRef): Promise<boolean> {
  const expectedCtSize = ref.size + GCM_TAG_BYTES;
  const maxChunks = Math.max(1, Math.ceil(expectedCtSize / CHUNK));
  const chunks: Uint8Array[] = [];
  let have = 0;
  let total = 0;
  let receivedBytes = 0;
  const started = Date.now();
  let lastProgress = started;
  const row: Transfer = { state: "receiving", have: 0, of: maxChunks, bytesPerSecond: 0, window: 0 };
  transfers.set(ref.id, row);
  return new Promise<boolean>((resolve) => {
    let over = false;
    const finish = (ok: boolean, error?: string) => {
      if (over) return;
      over = true;
      clearInterval(timer);
      Object.assign(row, { state: ok ? "done" : "failed", error });
      if (ok) noteThroughput("down", row.bytesPerSecond, ref.size);
      stream.close();
      resolve(ok);
    };
    const timer = setInterval(() => {
      if (Date.now() - lastProgress > STALL_MS) finish(false, "The sender's phone stopped answering.");
    }, 500);
    (timer as unknown as { unref?: () => void }).unref?.();
    stream.listen(
      (line) => {
        if (line === "FT1 none") return finish(false, "The sender no longer has that file.");
        const m = /^FT1 chunk (\d+) (\d+) ([A-Za-z0-9+/=]+)$/.exec(line);
        if (!m) return;
        const i = Number(m[1]);
        const n = Number(m[2]);
        if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || n > maxChunks) {
          return finish(false, "The sender's parts did not add up.");
        }
        if (!total) {
          total = n;
          row.of = n;
        }
        if (n !== total || i < 0 || i >= n) return finish(false, "The sender's parts did not add up.");
        if (!chunks[i]) {
          let part: Uint8Array;
          try {
            part = unb64(m[3] as string);
          } catch {
            return finish(false, "The sender sent an unreadable chunk.");
          }
          if (part.length > CHUNK || receivedBytes + part.length > expectedCtSize) {
            return finish(false, "The sender sent more data than the file size.");
          }
          chunks[i] = part;
          receivedBytes += part.length;
          have += 1;
          lastProgress = Date.now();
          Object.assign(row, { have, bytesPerSecond: Math.round((have * CHUNK) / Math.max(0.001, (Date.now() - started) / 1000)) });
        } else {
          lastProgress = Date.now();
        }
        stream.send(`FT1 ack ${i}`);
        if (have < total) return;
        if (receivedBytes !== expectedCtSize) return finish(false, "The file did not match what the sender sealed.");
        const ct = new Uint8Array(receivedBytes);
        let at = 0;
        for (const c of chunks) {
          ct.set(c, at);
          at += c.length;
        }
        if (bytesToHex(sha256(ct)) !== ref.sha) return finish(false, "The file did not match what the sender sealed.");
        void putBlob(ref.id, ct).then(
          () => {
            stream.send("FT1 done");
            finish(true);
          },
          () => finish(false, "There is no room for that file on this phone."),
        );
      },
      () => finish(false, have ? `The stream closed after ${have} of ${total} parts.` : "The sender's phone did not answer."),
    );
  });
}

// ------------------------------------------------ encrypted Data Swarm fallback

export type SwarmPiece = { pieceId: string; slice: Uint8Array; cells: Uint8Array[] };

/** Splits encrypted file ciphertext into <= SWARM_PIECE_BYTES pieces and stripes each into 512 B RS(4+2) swarm cells. */
export function stripeCiphertext(ct: Uint8Array): SwarmPiece[] {
  const pieces: SwarmPiece[] = [];
  const count = Math.max(1, Math.ceil(ct.length / SWARM_PIECE_BYTES));
  for (let i = 0; i < count; i++) {
    const slice = ct.subarray(i * SWARM_PIECE_BYTES, Math.min(ct.length, (i + 1) * SWARM_PIECE_BYTES));
    const pieceId = bytesToHex(sha256(slice));
    const cells = stripe(slice);
    pieces.push({ pieceId, slice, cells });
  }
  return pieces;
}

/**
 * Recovers encrypted file ciphertext from RS(4+2) swarm cells (tolerating up to 2 missing shards per stripe),
 * verifying SHA-256 of every individual piece and of the reassembled whole ciphertext.
 */
export function recoverCiphertext(
  pieceIds: string[],
  cellsByPiece: Map<string, Uint8Array[]> | Uint8Array[][],
  expectedSha: string,
): Uint8Array | null {
  if (!pieceIds.length) return null;
  const recovered: Uint8Array[] = [];
  let totalLen = 0;
  for (let i = 0; i < pieceIds.length; i++) {
    const pieceId = pieceIds[i]!;
    const cells = Array.isArray(cellsByPiece) ? cellsByPiece[i] : cellsByPiece.get(pieceId);
    if (!cells || cells.length === 0) return null;
    const piece = recover(cells);
    if (!piece || bytesToHex(sha256(piece)) !== pieceId) return null;
    recovered.push(piece);
    totalLen += piece.length;
  }
  const ct = new Uint8Array(totalLen);
  let at = 0;
  for (const piece of recovered) {
    ct.set(piece, at);
    at += piece.length;
  }
  if (bytesToHex(sha256(ct)) !== expectedSha) return null;
  return ct;
}

/**
 * Stripes a sealed file's ciphertext into 512 B RS(4+2) swarm cells and uploads them to optional full-node
 * containers (`/v1/swarm`) as an offline fallback. The container sees only encrypted RS cells, never plaintext.
 */
export async function publishSwarmFile(
  ref: FileRef,
  dests = homeSeeds(),
): Promise<{ ref: FileRef; pieces: string[]; cells: number; uploaded: number }> {
  const ct = await getBlob(ref.id);
  if (!ct || bytesToHex(sha256(ct)) !== ref.sha) {
    throw new TransportError("refused", "That sealed file is not on this phone.");
  }
  const targets = dests.slice(0, 3);
  if (targets.length === 0) {
    throw new TransportError("no-seed", "There is no container configured to hold swarm cells.");
  }
  const pieces = stripeCiphertext(ct);
  const pieceIds = pieces.map((p) => p.pieceId);
  const totalCells = pieces.reduce((sum, p) => sum + p.cells.length, 0);
  // Upload individual 512 B RS(4+2) cells directly when within container rate-limit burst;
  // for larger multi-piece files, post <= 468,000 B ciphertext pieces which the container stripes identically.
  const perCell = totalCells <= 150;
  let uploaded = 0;
  for (const dest of targets) {
    try {
      for (const piece of pieces) {
        if (perCell) {
          for (const cell of piece.cells) {
            await ask(dest, "POST", "/v1/swarm", { cell: bytesToHex(cell) }, { retries: 0 });
          }
        } else {
          const reply = (await ask(dest, "POST", "/v1/swarm", { piece: b64(piece.slice) }, { retries: 0 })) as { id?: unknown };
          if (reply.id !== piece.pieceId) throw new TransportError("bad-reply", "The container did not confirm the swarm piece.");
        }
      }
      uploaded += 1;
    } catch {
      // try remaining containers
    }
  }
  if (uploaded === 0) throw new TransportError("unreachable", "No container accepted the encrypted swarm cells.");
  return { ref: { ...ref, swarm: pieceIds }, pieces: pieceIds, cells: totalCells, uploaded };
}

/**
 * Fetches 512 B RS(4+2) swarm cells for each piece of `ref.swarm` from optional full-node containers,
 * reconstructs the ciphertext (even with up to 2 missing shards per stripe), verifies per-piece + whole-file
 * SHA-256 digests, and stores the verified ciphertext in local blob storage for `openFile(ref)`.
 */
export async function fetchSwarmFile(ref: FileRef, dests = homeSeeds()): Promise<boolean> {
  if (!ref.swarm || ref.swarm.length === 0) return false;
  const targets = dests.slice(0, 3);
  if (targets.length === 0) return false;
  const expectedCtSize = ref.size + GCM_TAG_BYTES;
  const row: Transfer = { state: "receiving", have: 0, of: ref.swarm.length, bytesPerSecond: 0, window: 0 };
  transfers.set(ref.id, row);
  const started = Date.now();
  const cellsByPiece = new Map<string, Uint8Array[]>();
  let have = 0;
  for (const pieceId of ref.swarm) {
    const collected: Uint8Array[] = [];
    const seenCell = new Set<string>();
    for (const dest of targets) {
      try {
        const reply = (await ask(dest, "GET", `/v1/swarm/${pieceId}`, {}, { retries: 0 })) as { cells?: unknown };
        if (Array.isArray(reply.cells)) {
          for (const hex of reply.cells) {
            if (typeof hex !== "string" || hex.length !== 1024 || seenCell.has(hex)) continue;
            seenCell.add(hex);
            collected.push(hexToBytes(hex));
          }
        }
        const check = recover(collected);
        if (check && bytesToHex(sha256(check)) === pieceId) break;
      } catch {
        // try next container
      }
    }
    if (collected.length === 0) {
      Object.assign(row, { state: "failed", error: "The encrypted swarm cells could not be reached." });
      return false;
    }
    cellsByPiece.set(pieceId, collected);
    have += 1;
    Object.assign(row, {
      have,
      bytesPerSecond: Math.round((have * SWARM_PIECE_BYTES) / Math.max(0.001, (Date.now() - started) / 1000)),
    });
  }
  const ct = recoverCiphertext(ref.swarm, cellsByPiece, ref.sha);
  if (!ct || ct.length !== expectedCtSize) {
    Object.assign(row, { state: "failed", error: "The swarm file did not match what the sender sealed." });
    return false;
  }
  try {
    await putBlob(ref.id, ct);
    Object.assign(row, { state: "done", have: ref.swarm.length, bytesPerSecond: Math.round(ct.length / Math.max(0.001, (Date.now() - started) / 1000)) });
    noteThroughput("down", row.bytesPerSecond, ref.size);
    return true;
  } catch {
    Object.assign(row, { state: "failed", error: "There is no room for that file on this phone." });
    return false;
  }
}

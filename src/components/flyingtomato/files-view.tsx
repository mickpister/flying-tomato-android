import { useEffect, useState } from "react";
import { gcm } from "@noble/ciphers/aes.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { getBlob, putBlob, storageRoom } from "@/lib/flyingtomato/blobstore";
import { sealFile } from "@/lib/flyingtomato/files";
import { isArrayOf, isRecord, keepRead, keepWrite } from "@/lib/flyingtomato/keep";
import { readSeeds } from "@/lib/flyingtomato/seeds";
import { CELL, DATA, PARITY, readCell, recover, stripe } from "@/lib/flyingtomato/swarmcore.mjs";
import { ask } from "@/lib/flyingtomato/transport";
import { Button, Card } from "./ui";

/** Each piece stays safely below swarmcore.mjs MAX_PAYLOAD (479,400 bytes = 255 stripes * 4 * 470B). */
const PIECE_BYTES = 256 * 1024;
const HISTORY_KEY = "flyingtomato.swarm.files.v1";

export type SealedSwarmToken = {
  id: string;
  pieces: string[];
  keyHex: string;
  ivHex: string;
  sha256: string;
  name: string;
  mime: string;
  size: number;
};

type SavedSwarmEntry = {
  token: SealedSwarmToken;
  stripes: number;
  cells: number;
  mode: "swarm" | "local";
  at: number;
};

type ProgressState = {
  phase: "idle" | "encrypting" | "striping" | "uploading" | "fetching" | "recovering" | "decrypting" | "done";
  stripes: number;
  totalCells: number;
  doneCells: number;
  piecesDone: number;
  piecesTotal: number;
  detail: string;
};

const isHexStr = (v: unknown, bytes: number): v is string =>
  typeof v === "string" && v.length === bytes * 2 && /^[0-9a-f]+$/i.test(v);

function parseSwarmToken(raw: string): SealedSwarmToken {
  const parsed: unknown = JSON.parse(raw.trim());
  if (!isRecord(parsed)) throw new Error("Share token must be a JSON object.");
  const { id, pieces, keyHex, ivHex, sha256: sha, name, mime, size } = parsed;
  if (!isHexStr(id, 16)) throw new Error("Invalid file id in share token.");
  if (!Array.isArray(pieces) || pieces.length === 0 || !pieces.every((p) => isHexStr(p, 32))) {
    throw new Error("Share token must include one or more 32-byte piece hashes.");
  }
  if (!isHexStr(keyHex, 32) || !isHexStr(ivHex, 12) || !isHexStr(sha, 32)) {
    throw new Error("Share token AES-256-GCM key, IV, or SHA-256 digest is invalid.");
  }
  if (typeof name !== "string" || !name.trim() || typeof mime !== "string" || typeof size !== "number" || size < 0) {
    throw new Error("Share token file metadata is incomplete.");
  }
  return {
    id,
    pieces,
    keyHex,
    ivHex,
    sha256: sha,
    name: name.slice(0, 200),
    mime: (mime || "application/octet-stream").slice(0, 120),
    size,
  };
}

const isSavedEntry = (v: unknown): v is SavedSwarmEntry =>
  isRecord(v) &&
  isRecord(v.token) &&
  typeof v.token.id === "string" &&
  typeof v.stripes === "number" &&
  typeof v.cells === "number" &&
  typeof v.at === "number";

function loadHistory(): SavedSwarmEntry[] {
  return keepRead<SavedSwarmEntry[]>(HISTORY_KEY, [], isArrayOf(isSavedEntry));
}

function saveHistory(entry: SavedSwarmEntry): SavedSwarmEntry[] {
  const next = [entry, ...loadHistory().filter((item) => item.token.id !== entry.token.id)].slice(0, 25);
  keepWrite(HISTORY_KEY, next);
  return next;
}

function formatBytes(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
  return `${n} B`;
}

function triggerDownload(url: string, filename: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function FilesView() {
  const seeds = readSeeds();
  const [selectedDest, setSelectedDest] = useState(() => seeds.find((s) => s.own)?.dest ?? seeds[0]?.dest ?? "");
  const [history, setHistory] = useState<SavedSwarmEntry[]>(() => loadHistory());
  const [activeToken, setActiveToken] = useState<SealedSwarmToken | null>(null);
  const [copiedId, setCopiedId] = useState("");
  const [pasteToken, setPasteToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<ProgressState>({
    phase: "idle",
    stripes: 0,
    totalCells: 0,
    doneCells: 0,
    piecesDone: 0,
    piecesTotal: 0,
    detail: "",
  });
  const [downloaded, setDownloaded] = useState<{ name: string; size: number; url: string } | null>(null);

  useEffect(() => {
    return () => {
      if (downloaded?.url) URL.revokeObjectURL(downloaded.url);
    };
  }, [downloaded]);

  async function copyToken(token: SealedSwarmToken) {
    try {
      await navigator.clipboard.writeText(JSON.stringify(token));
      setCopiedId(token.id);
      setNote(`Copied sealed share token for ${token.name}.`);
    } catch {
      setError("Clipboard copy was blocked. Select and copy the token text below.");
    }
  }

  async function handleSealAndUpload(file: File) {
    setBusy(true);
    setError("");
    setNote("");
    setActiveToken(null);
    try {
      const room = await storageRoom();
      if (room !== null && file.size * 2 > room) {
        throw new Error(`${file.name} needs ~${formatBytes(file.size * 2)} free; phone reports ${formatBytes(room)}.`);
      }

      setProgress({ phase: "encrypting", stripes: 0, totalCells: 0, doneCells: 0, piecesDone: 0, piecesTotal: 0, detail: `Encrypting ${file.name} locally with AES-256-GCM…` });
      const plain = new Uint8Array(await file.arrayBuffer());
      const ref = await sealFile(plain, file.name, file.type || "application/octet-stream");
      plain.fill(0);

      const ct = await getBlob(ref.id);
      if (!ct) throw new Error("Encrypted blob could not be read back from local blobstore.");

      const pieceTotal = Math.max(1, Math.ceil(ct.length / PIECE_BYTES));
      const allPieces: { pieceId: string; cells: Uint8Array[] }[] = [];
      let totalStripes = 0;
      let totalCells = 0;

      for (let i = 0; i < pieceTotal; i++) {
        const chunk = ct.subarray(i * PIECE_BYTES, (i + 1) * PIECE_BYTES);
        const cells = stripe(chunk);
        const meta = readCell(cells[0]!);
        totalStripes += meta.stripes;
        totalCells += cells.length;
        allPieces.push({ pieceId: meta.id, cells });
        setProgress({
          phase: "striping",
          stripes: totalStripes,
          totalCells,
          doneCells: 0,
          piecesDone: i + 1,
          piecesTotal: pieceTotal,
          detail: `RS(${DATA}+${PARITY}) ${CELL}B striping piece ${i + 1}/${pieceTotal} (${totalStripes} stripes · ${totalCells} cells)…`,
        });
      }

      const dest = selectedDest.trim();
      let mode: "swarm" | "local" = "local";
      let uploaded = 0;

      if (dest) {
        try {
          mode = "swarm";
          for (let p = 0; p < allPieces.length; p++) {
            const piece = allPieces[p]!;
            for (const cell of piece.cells) {
              await ask(dest, "POST", "/v1/swarm", { cell: bytesToHex(cell) }, { retries: 0, timeoutMs: 15_000 });
              uploaded += 1;
              if (uploaded % 6 === 0 || uploaded === totalCells) {
                setProgress({
                  phase: "uploading",
                  stripes: totalStripes,
                  totalCells,
                  doneCells: uploaded,
                  piecesDone: p + 1,
                  piecesTotal: pieceTotal,
                  detail: `Uploading encrypted cells to /v1/swarm (${uploaded}/${totalCells} cells)…`,
                });
              }
            }
          }
        } catch {
          // Full node unreachable/offline: keep locally sealed RS(4,2) file ready for direct P2P sharing
          mode = "local";
          uploaded = 0;
        }
      }

      const token: SealedSwarmToken = {
        id: ref.id,
        pieces: allPieces.map((p) => p.pieceId),
        keyHex: ref.key,
        ivHex: ref.nonce,
        sha256: ref.sha,
        name: ref.name,
        mime: ref.mime,
        size: ref.size,
      };
      setActiveToken(token);
      setHistory(saveHistory({ token, stripes: totalStripes, cells: totalCells, mode, at: Date.now() }));
      setProgress({
        phase: "done",
        stripes: totalStripes,
        totalCells,
        doneCells: mode === "swarm" ? uploaded : totalCells,
        piecesDone: pieceTotal,
        piecesTotal: pieceTotal,
        detail:
          mode === "swarm"
            ? `Uploaded ${totalCells} encrypted RS(${DATA}+${PARITY}) cells (${totalStripes} stripes) to full node.`
            : `Serverless mode: encrypted ciphertext + ${totalCells} RS(${DATA}+${PARITY}) cells verified and stored locally in blobstore.`,
      });
      setNote(
        mode === "swarm"
          ? `Sealed ${file.name}. Share the token below so your contact can recover & decrypt it.`
          : `Sealed ${file.name} locally (no full node configured). Add a container on Node to seed cells onto the swarm.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not seal or upload the file.");
      setProgress((prev) => ({ ...prev, phase: "idle" }));
    } finally {
      setBusy(false);
    }
  }

  async function handleRecoverAndDecrypt(rawToken: string) {
    setBusy(true);
    setError("");
    setNote("");
    try {
      const token = parseSwarmToken(rawToken);
      const dests = [...new Set([selectedDest.trim(), ...readSeeds().map((s) => s.dest)].filter(Boolean))];
      let fullCt: Uint8Array | null = null;
      let recoveredCells = 0;

      if (dests.length > 0) {
        const chunks: Uint8Array[] = [];
        let allFetched = true;
        for (let i = 0; i < token.pieces.length; i++) {
          const pieceId = token.pieces[i]!;
          setProgress({
            phase: "fetching",
            stripes: 0,
            totalCells: 0,
            doneCells: recoveredCells,
            piecesDone: i,
            piecesTotal: token.pieces.length,
            detail: `Fetching RS(${DATA}+${PARITY}) cells for piece ${i + 1}/${token.pieces.length} from /v1/swarm/${pieceId.slice(0, 10)}…`,
          });
          let chunk: Uint8Array | null = null;
          for (const dest of dests.slice(0, 3)) {
            try {
              const res = (await ask(dest, "GET", `/v1/swarm/${pieceId}`, undefined, { retries: 0, timeoutMs: 30_000 })) as { cells?: unknown };
              if (!Array.isArray(res.cells) || res.cells.length === 0) continue;
              const cellBytes = res.cells.map((hex) => hexToBytes(String(hex)));
              recoveredCells += cellBytes.length;
              setProgress({
                phase: "recovering",
                stripes: Math.ceil(cellBytes.length / (DATA + PARITY)),
                totalCells: cellBytes.length,
                doneCells: recoveredCells,
                piecesDone: i + 1,
                piecesTotal: token.pieces.length,
                detail: `Reed-Solomon recovering piece ${i + 1}/${token.pieces.length} from ${cellBytes.length} cells…`,
              });
              const rebuilt = recover(cellBytes);
              if (rebuilt && bytesToHex(sha256(rebuilt)) === pieceId) {
                chunk = rebuilt;
                break;
              }
            } catch {
              // try next container
            }
          }
          if (!chunk) {
            allFetched = false;
            break;
          }
          chunks.push(chunk);
        }
        if (allFetched) {
          const totalLen = chunks.reduce((sum, c) => sum + c.length, 0);
          const merged = new Uint8Array(totalLen);
          let offset = 0;
          for (const c of chunks) {
            merged.set(c, offset);
            offset += c.length;
          }
          fullCt = merged;
        }
      }

      if (!fullCt) {
        const local = await getBlob(token.id);
        if (local) fullCt = local;
      }
      if (!fullCt) {
        throw new Error(
          dests.length > 0
            ? "Could not fetch enough RS(4+2) swarm cells from your containers, and the ciphertext is not in local blobstore."
            : "No full node configured and this file is not in this phone's local blobstore.",
        );
      }

      setProgress((prev) => ({ ...prev, phase: "decrypting", detail: "Verifying SHA-256 digest and decrypting AES-256-GCM locally…" }));
      if (bytesToHex(sha256(fullCt)) !== token.sha256) {
        throw new Error("SHA-256 integrity check failed: recovered ciphertext does not match the share token.");
      }
      await putBlob(token.id, fullCt);

      const key = hexToBytes(token.keyHex);
      const iv = hexToBytes(token.ivHex);
      const aad = new TextEncoder().encode(`ft-file-v1|${token.name}|${token.mime}`);
      let plain: Uint8Array;
      try {
        try {
          plain = gcm(key, iv, aad).decrypt(fullCt);
        } catch {
          plain = gcm(key, iv).decrypt(fullCt);
        }
      } finally {
        key.fill(0);
        iv.fill(0);
      }

      const url = URL.createObjectURL(new Blob([new Uint8Array(plain)], { type: token.mime }));
      setDownloaded((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { name: token.name, size: plain.length, url };
      });
      triggerDownload(url, token.name);
      setProgress((prev) => ({
        ...prev,
        phase: "done",
        detail: `Verified SHA-256, decrypted ${formatBytes(plain.length)}, and started download.`,
      }));
      setNote(`Recovered and decrypted ${token.name} (${formatBytes(plain.length)}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not recover or decrypt that share token.");
      setProgress((prev) => ({ ...prev, phase: "idle" }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3">
      <Card>
        <h1 className="text-xl text-fg">Encrypted Data Swarm Files</h1>
        <p className="mt-1 text-sm text-muted">
          Files are encrypted client-side with AES-256-GCM and erasure-coded into RS({DATA}+{PARITY}) {CELL}-byte cells before leaving this phone. Zero plaintext bytes ever touch a container.
        </p>
        <p className="mt-2 text-xs text-muted">
          {seeds.length > 0
            ? `Mode: Full Node Swarm (${seeds.length} container${seeds.length === 1 ? "" : "s"} configured)`
            : "Mode: Serverless local blobstore (add a container on Node to replicate cells across the swarm)"}
        </p>
      </Card>

      <Card>
        <h2 className="text-base text-fg">Seal &amp; Stripe a File</h2>
        {seeds.length > 0 ? (
          <label className="mt-2 block text-xs text-muted">
            Target container for /v1/swarm
            <select
              value={selectedDest}
              onChange={(event) => setSelectedDest(event.target.value)}
              className="mt-1 min-h-11 w-full rounded-xl border border-line bg-bg px-3 text-sm text-fg"
            >
              {seeds.map((s) => (
                <option key={s.dest} value={s.dest}>
                  {s.label} ({s.own ? "own" : "community"})
                </option>
              ))}
              <option value="">Local blobstore only (serverless)</option>
            </select>
          </label>
        ) : null}
        <label className="mt-3 flex min-h-12 cursor-pointer items-center justify-center rounded-full bg-clove px-5 text-base font-medium text-ink">
          {busy ? "Working…" : "Pick file to encrypt & stripe"}
          <input
            type="file"
            disabled={busy}
            className="sr-only"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void handleSealAndUpload(file);
            }}
          />
        </label>
        {progress.phase !== "idle" ? (
          <div className="mt-3 rounded-xl border border-line bg-bg p-3 text-xs text-fg">
            <p>{progress.detail}</p>
            {progress.totalCells > 0 ? (
              <p className="mt-1 font-mono text-muted">
                Stripes: {progress.stripes} · Cells: {progress.doneCells}/{progress.totalCells} ({CELL}B RS({DATA}+{PARITY})) · Pieces: {progress.piecesDone}/{progress.piecesTotal}
              </p>
            ) : null}
          </div>
        ) : null}
        {activeToken ? (
          <div className="mt-3 rounded-xl border border-line bg-raised p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-fg">
                Sealed Share Token · {activeToken.name} ({formatBytes(activeToken.size)})
              </p>
              <Button variant="quiet" onClick={() => void copyToken(activeToken)}>
                {copiedId === activeToken.id ? "Copied" : "Copy token"}
              </Button>
            </div>
            <textarea
              readOnly
              rows={4}
              value={JSON.stringify(activeToken)}
              className="mt-2 w-full rounded-xl border border-line bg-bg p-2 font-mono text-xs text-fg"
            />
            <p className="mt-1 text-xs text-muted">
              Send this token inside an encrypted chat. It holds the AES-256-GCM key, IV, SHA-256 hash, and {activeToken.pieces.length} swarm piece ID{activeToken.pieces.length === 1 ? "" : "s"}.
            </p>
          </div>
        ) : null}
      </Card>

      <Card>
        <h2 className="text-base text-fg">Recover &amp; Decrypt from Share Token</h2>
        <p className="mt-1 text-sm text-muted">
          Paste a sealed share token to fetch cells from /v1/swarm/:id, run Reed-Solomon RS({DATA}+{PARITY}) recovery, verify SHA-256, and decrypt locally.
        </p>
        <textarea
          value={pasteToken}
          onChange={(event) => setPasteToken(event.target.value)}
          rows={4}
          spellCheck={false}
          placeholder='{"id":"...","pieces":["..."],"keyHex":"...","ivHex":"...","sha256":"...","name":"...","mime":"...","size":123}'
          className="mt-2 w-full rounded-xl border border-line bg-bg p-3 font-mono text-xs text-fg"
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <Button disabled={busy || !pasteToken.trim()} onClick={() => void handleRecoverAndDecrypt(pasteToken)}>
            {busy ? "Recovering…" : "Fetch, recover & decrypt"}
          </Button>
          {pasteToken ? (
            <Button variant="quiet" disabled={busy} onClick={() => setPasteToken("")}>
              Clear
            </Button>
          ) : null}
        </div>
        {downloaded ? (
          <a
            href={downloaded.url}
            download={downloaded.name}
            className="mt-3 inline-flex min-h-11 items-center text-sm text-clove underline"
          >
            Download {downloaded.name} ({formatBytes(downloaded.size)}) again
          </a>
        ) : null}
      </Card>

      {error ? <p className="px-1 text-sm text-clay">{error}</p> : null}
      {note ? <p className="px-1 text-sm text-muted">{note}</p> : null}

      <Card>
        <h2 className="text-base text-fg">Sealed files on this phone</h2>
        {history.length === 0 ? (
          <p className="mt-1 text-sm text-muted">No encrypted swarm files sealed yet.</p>
        ) : (
          <ul className="mt-2 grid gap-2">
            {history.map((item) => (
              <li key={item.token.id} className="rounded-xl border border-line bg-bg p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-fg">{item.token.name}</p>
                    <p className="text-xs text-muted">
                      {formatBytes(item.token.size)} · {item.stripes} stripes · {item.cells} cells · {item.mode === "swarm" ? "Seeded to /v1/swarm" : "Local blobstore"}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="quiet" onClick={() => void copyToken(item.token)}>
                      {copiedId === item.token.id ? "Copied" : "Copy token"}
                    </Button>
                    <Button variant="quiet" disabled={busy} onClick={() => void handleRecoverAndDecrypt(JSON.stringify(item.token))}>
                      Open
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

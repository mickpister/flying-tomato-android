import { useEffect, useState } from "react";
import { noteSeed } from "@/lib/flyingtomato/alive";
import { backupKeyring, backupReady, backupTo, restoreFrom, restoreKeyringFrom } from "@/lib/flyingtomato/backup";
import { getBlob } from "@/lib/flyingtomato/blobstore";
import { listingStatus } from "@/lib/flyingtomato/directory";
import { sealFile, type FileRef } from "@/lib/flyingtomato/files";
import { offloadStats } from "@/lib/flyingtomato/offload";
import { addSeed, removeSeed, readSeeds } from "@/lib/flyingtomato/seeds";
import { VERSION } from "@/lib/flyingtomato/node-link";
import { BandwidthCard } from "./bandwidth-card";
import { DirectCard } from "./direct-card";
import { RsacPanel } from "./rsac-panel";
import { NodeNetwork } from "./node-network";
import { Button, Card } from "./ui";

type Status = { online?: boolean; budget?: number; used?: number; files?: number; dest?: string; at?: number; error?: string; bytes?: number; data?: string };

function bridge() {
  return (window as unknown as { Tomato?: { dinsAdmin?: (dest: string, path: string, body: string) => string } }).Tomato;
}

/** Chunked base64 encoder that avoids O(N^2) string concatenation and call-stack overflow on multi-MB files. */
function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return btoa(chunks.join(""));
}

export function SeedAdmin() {
  const [dest, setDest] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [gigs, setGigs] = useState("10");
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [mirror, setMirror] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [seedsNow, setSeedsNow] = useState(() => readSeeds());
  const [restored, setRestored] = useState<{ name: string; url: string; bytes: number } | null>(null);
  const [sealedUpload, setSealedUpload] = useState<FileRef | null>(null);
  const [offload, setOffload] = useState(() => offloadStats());
  const [backupNote, setBackupNote] = useState("");

  useEffect(() => {
    const id = window.setInterval(() => setOffload(offloadStats()), 5000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      if (restored?.url) URL.revokeObjectURL(restored.url);
    };
  }, [restored]);

  async function sealed(run: () => Promise<string>) {
    if (!dest.trim() || !token.trim()) {
      setBackupNote("Enter your container's destination and admin token above first.");
      return;
    }
    setBackupNote("Working…");
    try {
      setBackupNote(await run());
    } catch (err) {
      setBackupNote(err instanceof Error ? err.message : "The container did not answer.");
    }
  }

  async function call(path: string, body: Record<string, unknown>) {
    const native = bridge();
    if (!native?.dinsAdmin) {
      setNote("This phone cannot reach a container yet.");
      return null;
    }
    const text = native.dinsAdmin(dest.trim(), path, JSON.stringify({ token: token.trim(), ...body }));
    try {
      const parsed = JSON.parse(text) as Status;
      if (parsed.budget && parsed.dest) noteSeed({ dest: parsed.dest, at: parsed.at || Date.now(), budget: parsed.budget, used: parsed.used || 0, files: parsed.files || 0 });
      setStatus(parsed);
      setNote(
        parsed.error
          || (parsed.data ? "Restored from the private backup on this container." : "")
          || (parsed.bytes && !parsed.dest ? "Private backup stored on this container. It was not published." : "")
          || (parsed.online ? "Container is seeding. It counts as online." : "Budget saved. It counts once the budget is above zero and the destination is up."),
      );
      return parsed;
    } catch {
      setNote(text || "The container did not answer.");
      return null;
    }
  }

  return (
    <div className="grid gap-3">
      <Card>
        <h1 className="text-xl text-fg">Container {VERSION}</h1>
        <p className="mt-1 text-sm text-muted">
          A container you leave running is a peer. Files you seed are encrypted client-side before upload so zero plaintext bytes touch the container. A private backup, if you elect one, stays on that container only. It is not published, and no other person learns where it sits.
        </p>
        <p className="mt-2 font-mono text-xs text-muted">
          Crypto offload: {offload.worker ? "Web Worker active" : "Inline fallback"} · {offload.jobs} off-thread job{offload.jobs === 1 ? "" : "s"}
        </p>
      </Card>
      <DirectCard />
      <BandwidthCard />
      <Card>
        <label className="block text-sm text-fg">
          Destination
          <textarea value={dest} onChange={(event) => setDest(event.target.value)} rows={3} className="mt-1 w-full rounded-2xl border border-line bg-raised px-3 py-2 text-sm" />
        </label>
        <label className="mt-3 block text-sm text-fg">
          Admin token
          <div className="mt-1 flex items-center gap-2">
            <input
              type={showToken ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg"
            />
            <button
              type="button"
              aria-label={showToken ? "Hide admin token" : "Show admin token"}
              aria-pressed={showToken}
              onClick={() => setShowToken((visible) => !visible)}
              className="min-h-[44px] min-w-[44px] shrink-0 rounded-full border border-line bg-raised px-3 text-xs text-fg"
            >
              {showToken ? "Hide" : "Show"}
            </button>
          </div>
        </label>
        <label className="mt-3 block text-sm text-fg">
          Disk to seed, in GB
          <input value={gigs} onChange={(event) => setGigs(event.target.value)} inputMode="decimal" className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm" />
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => void call("/v1/seed/budget", { bytes: Math.round(Number(gigs) * 1024 * 1024 * 1024) })}>Set disk</Button>
          <Button variant="quiet" onClick={() => void call("/v1/seed/list", {})}>
            Refresh
          </Button>
        </div>
        {status ? (
          <p className="mt-3 text-sm text-fg">
            {status.online ? "Online" : "Not seeding"} · {status.files ?? 0} files · {status.used ?? 0} bytes of {status.budget ?? 0}
          </p>
        ) : null}
        {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
      </Card>
      <RsacPanel dest={dest} token={token} />
      <NodeNetwork dest={dest} token={token} />
      <Card>
        <h2 className="text-base text-fg">Finding people</h2>
        <p className="mt-1 text-sm text-muted">
          People are found and introduced through containers over I2P, never through a public server. Add the container above, or a community one, and this phone lists itself there if you chose to be listed.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            onClick={() => {
              setNote(addSeed(dest) ? "This container now carries your introductions." : "That is not a container destination.");
              setSeedsNow(readSeeds());
            }}
          >
            Use this container
          </Button>
        </div>
        {seedsNow.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No container is set. People with your invite link can still reach this phone directly, but searching by name needs a container.</p>
        ) : (
          <ul className="mt-2 grid gap-1 text-sm text-fg">
            {seedsNow.map((seed) => (
              <li key={seed.dest} className="flex items-center justify-between gap-2">
                <span>{seed.label}</span>
                {seed.own ? (
                  <Button
                    variant="quiet"
                    onClick={() => {
                      removeSeed(seed.dest);
                      setSeedsNow(readSeeds());
                    }}
                  >
                    Remove
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-sm text-muted">
          {(() => {
            const now = listingStatus();
            if (!now.at) return "Not published yet.";
            if (now.reachable > 0) return `${now.listed ? "Listed" : "Private"} on ${now.reachable} of ${now.asked} containers.`;
            return now.error ?? "No container answered.";
          })()}
        </p>
      </Card>
      <Card>
        <h2 className="text-base text-fg">Seed encrypted file</h2>
        <p className="mt-1 text-xs text-muted">
          Files are sealed locally with AES-256-GCM before upload to /v1/seed/file. Zero plaintext leaves this phone.
        </p>
        <label className="mt-2 block text-sm text-fg">
          File name
          <input value={name} onChange={(event) => setName(event.target.value)} className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm" />
        </label>
        <label className="mt-3 flex items-center gap-2 text-sm text-fg">
          <input type="checkbox" checked={mirror} onChange={(event) => setMirror(event.target.checked)} />
          Also keep a private backup on this container
        </label>
        <input
          type="file"
          className="mt-3 block text-sm"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            void (async () => {
              const bytes = new Uint8Array(await file.arrayBuffer());
              const label = name.trim() || file.name;
              try {
                // P0-2 invariant: encrypt client-side with AES-256-GCM before any bytes leave the phone.
                const ref = await sealFile(bytes, label, file.type || "application/octet-stream");
                const ct = await getBlob(ref.id);
                if (!ct) throw new Error("Could not read sealed ciphertext from local blobstore.");
                const data = bytesToBase64(ct);
                setSealedUpload(ref);
                await call("/v1/seed/file", {
                  name: label.endsWith(".ftenc") ? label : `${label}.ftenc`,
                  data,
                  sha256: ref.sha,
                  encrypted: true,
                });
                if (mirror) {
                  await sealed(async () => `Private backup of ${label} sealed with your recovery phrase (${await backupTo(dest.trim(), token.trim(), label, bytes)} bytes). The container cannot read it.`);
                }
              } catch (err) {
                setNote(err instanceof Error ? err.message : "Could not encrypt or upload the file.");
              } finally {
                bytes.fill(0);
              }
            })();
          }}
        />
        {sealedUpload ? (
          <div className="mt-3 rounded-xl border border-line bg-bg p-3 text-xs">
            <p className="font-medium text-fg">Client-side AES-256-GCM sealed key ({sealedUpload.name})</p>
            <p className="mt-1 break-all font-mono text-muted">
              id: {sealedUpload.id} · sha256: {sealedUpload.sha.slice(0, 16)}…
            </p>
            <Button
              variant="quiet"
              className="mt-2"
              onClick={() => {
                void navigator.clipboard?.writeText(JSON.stringify(sealedUpload)).then(
                  () => setBackupNote(`Copied sealed key metadata for ${sealedUpload.name}.`),
                  () => setBackupNote("Clipboard copy was blocked."),
                );
              }}
            >
              Copy sealed key JSON
            </Button>
          </div>
        ) : null}
        <div className="mt-3">
          <Button
            variant="quiet"
            onClick={() =>
              void sealed(async () => {
                const fileName = name.trim();
                if (!fileName) throw new Error("Enter the file name to restore above first.");
                const bytes = await restoreFrom(dest.trim(), token.trim(), fileName);
                const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }));
                setRestored((prev) => {
                  if (prev?.url) URL.revokeObjectURL(prev.url);
                  return { name: fileName, url, bytes: bytes.length };
                });
                const link = document.createElement("a");
                link.href = url;
                link.download = fileName;
                document.body.appendChild(link);
                link.click();
                link.remove();
                return `Restored ${fileName} (${bytes.length} bytes) and started download.`;
              })
            }
          >
            Restore private backup
          </Button>
        </div>
        {restored ? (
          <a
            className="mt-2 inline-flex min-h-[44px] items-center text-sm text-clove underline"
            href={restored.url}
            download={restored.name}
          >
            Download {restored.name} ({restored.bytes} bytes)
          </a>
        ) : null}
        {backupNote ? <p className="mt-2 text-sm text-muted">{backupNote}</p> : null}
      </Card>
      <Card>
        <h2 className="text-base text-fg">Contacts backup</h2>
        <p className="mt-1 text-sm text-muted">
          Your signed contacts can be kept on your own container. They are sealed with a key from your recovery phrase before they leave this phone, so the container cannot read them, and the phrase alone cannot bring them back. A restore needs both.
        </p>
        {!backupReady() ? <p className="mt-2 text-sm text-muted">Open your account first.</p> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => void sealed(async () => `Contacts backed up, sealed (${await backupKeyring(dest.trim(), token.trim())} bytes).`)}>Back up contacts</Button>
          <Button
            variant="quiet"
            onClick={() =>
              void sealed(async () => {
                const added = await restoreKeyringFrom(dest.trim(), token.trim());
                return added ? `${added} contact${added === 1 ? "" : "s"} restored. Contacts already on this phone were kept as they are.` : "Nothing new to restore. Every contact in the backup is already on this phone.";
              })
            }
          >
            Restore contacts
          </Button>
        </div>
      </Card>
    </div>
  );
}

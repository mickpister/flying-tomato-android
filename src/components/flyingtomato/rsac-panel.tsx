import { useState } from "react";
import {
  addName,
  compareManifests,
  connectAsOwner,
  containerHealth,
  describeDifference,
  dropName,
  exportContainer,
  exportsMade,
  mirrorManifest,
  registerOwner,
  registeredNode,
  restoreOnto,
  rsacReady,
  setSwarmQuota,
  unlockCode,
  type Health,
} from "@/lib/flyingtomato/rsac";
import { readSeeds } from "@/lib/flyingtomato/seeds";
import { Button, Card, Fingerprint } from "./ui";

const GB = 1024 * 1024 * 1024;
const gb = (bytes: number) => `${(bytes / GB).toFixed(bytes < GB ? 2 : 1)} GB`;

type Result = { tone: "ok" | "error" | "busy"; text: string } | null;

function Note({ result }: { result: Result }) {
  if (!result) return null;
  return <p className={`mt-2 text-sm ${result.tone === "error" ? "text-clay" : "text-muted"}`}>{result.text}</p>;
}

/** Hooks a button to a result line: "Working…", then the plain answer or the plain reason it failed. */
function useAction(): [Result, (run: () => Promise<string>) => Promise<void>] {
  const [result, setResult] = useState<Result>(null);
  const go = async (run: () => Promise<string>) => {
    setResult({ tone: "busy", text: "Working…" });
    try {
      setResult({ tone: "ok", text: await run() });
    } catch (err) {
      setResult({ tone: "error", text: err instanceof Error ? err.message : "The container did not answer." });
    }
  };
  return [result, go];
}

/**
 * Remote control of the person's own container over I2P (RSAC). The admin token is used once, to register this phone;
 * after that each action is a one-use grant signed by a key from the recovery phrase.
 */
export function RsacPanel({ dest, token }: { dest: string; token: string }) {
  const where = dest.trim();
  const [registered, setRegistered] = useState(() => Boolean(where && registeredNode(where)));
  const [health, setHealth] = useState<Health | null>(null);
  const [quota, setQuota] = useState("1");
  const [dinsName, setDinsName] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [other, setOther] = useState("");
  const [diffs, setDiffs] = useState<string[]>([]);
  const [archiveId, setArchiveId] = useState("");
  const [code, setCode] = useState("");
  const [made, setMade] = useState(() => exportsMade());
  const [regNote, register] = useAction();
  const [healthNote, check] = useAction();
  const [quotaNote, setSwarm] = useAction();
  const [nameNote, names] = useAction();
  const [mirrorNote, compare] = useAction();
  const [exportNote, exporter] = useAction();
  const [unlockNote, unlock] = useAction();
  const [moveFile, setMoveFile] = useState("exports/move.ftx");
  const [replace, setReplace] = useState(false);
  const [restoreNote, restorer] = useAction();
  const isRegistered = registered || Boolean(where && registeredNode(where));
  const others = readSeeds().filter((seed) => seed.dest !== where);

  const needDest = () => {
    if (!where) throw new Error("Enter your container's destination above first.");
  };

  return (
    <Card>
      <h2 className="text-base text-fg">Remote control</h2>
      <p className="mt-1 text-sm text-muted">
        Run your container from this phone over I2P. Register once with the admin token; after that each change is signed by a key from your recovery phrase, works once, and only for that one change. The container keeps only the public half.
      </p>
      <p className="mt-1 text-sm text-muted">
        Owning a container means holding your 24 words. A phone restored from the same words is already the owner: use Reconnect. A phone without them is not, even if it is unlocked, and ownership cannot be signed over to anyone.
      </p>
      {!rsacReady() ? <p className="mt-2 text-sm text-muted">Open your account first.</p> : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          onClick={() =>
            void register(async () => {
              needDest();
              const got = await registerOwner(where, token);
              setRegistered(true);
              return `This phone is now the owner of that container. It answers to this phone without the admin token, for ${got.scopes.length} kinds of change.`;
            })
          }
        >
          Register this phone as owner
        </Button>
        <Button
          variant="quiet"
          onClick={() =>
            void register(async () => {
              needDest();
              await connectAsOwner(where);
              setRegistered(true);
              return "Reconnected. This container already answers to your recovery phrase, so this phone is its owner without the admin token.";
            })
          }
        >
          Reconnect as owner
        </Button>
        <Button
          variant="quiet"
          onClick={() =>
            void check(async () => {
              needDest();
              const h = await containerHealth(where);
              setHealth(h);
              return h.online ? "Container is up and seeding." : "Container answered. It is not seeding yet: set a disk budget above zero.";
            })
          }
        >
          Check container
        </Button>
      </div>
      <p className="mt-2 text-sm text-muted">{isRegistered ? "Registered: this phone is the owner." : "Not registered on this container yet."}</p>
      <Note result={regNote} />
      {health ? (
        <p className="mt-2 text-sm text-fg">
          Swarm {gb(health.swarm?.used ?? 0)} of {gb(health.swarm?.max ?? 0)} · {health.files ?? 0} shared files · {health.sites ?? 0} dins names · {health.people ?? 0} people listed
        </p>
      ) : null}
      <Note result={healthNote} />

      <h3 className="mt-4 text-sm text-fg">Swarm size</h3>
      <label className="mt-1 block text-sm text-muted">
        Space for swarm pieces, in GB
        <input value={quota} onChange={(e) => setQuota(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg" />
      </label>
      <div className="mt-2">
        <Button
          variant="quiet"
          onClick={() =>
            void setSwarm(async () => {
              needDest();
              const bytes = Math.round(Number(quota) * GB);
              if (!Number.isFinite(bytes) || bytes <= 0) throw new Error("Enter a size in GB, such as 2 or 0.5.");
              const h = await setSwarmQuota(where, bytes);
              setHealth(h);
              return `Swarm size set to ${gb(h.swarm?.max ?? bytes)}. It is saved on the container and survives a restart.`;
            })
          }
        >
          Set swarm size
        </Button>
      </div>
      <Note result={quotaNote} />

      <h3 className="mt-4 text-sm text-fg">dins:// names on this container</h3>
      <label className="mt-1 block text-sm text-muted">
        Name
        <input value={dinsName} onChange={(e) => setDinsName(e.target.value.toLowerCase())} placeholder="my-page" className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg" />
      </label>
      <label className="mt-2 block text-sm text-muted">
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg" />
      </label>
      <label className="mt-2 block text-sm text-muted">
        Page text
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={3} className="mt-1 w-full rounded-2xl border border-line bg-raised px-3 py-2 text-sm text-fg" />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          variant="quiet"
          onClick={() =>
            void names(async () => {
              needDest();
              const got = await addName(where, dinsName.trim(), { title, body });
              return `${got.dins} is on your container now, in ${got.cells} swarm pieces.`;
            })
          }
        >
          Add name
        </Button>
        <Button
          variant="quiet"
          onClick={() =>
            void names(async () => {
              needDest();
              const got = await dropName(where, dinsName.trim());
              return `${got.dins} was taken off your container.`;
            })
          }
        >
          Remove name
        </Button>
      </div>
      <Note result={nameNote} />

      <h3 className="mt-4 text-sm text-fg">Compare with another container</h3>
      <p className="mt-1 text-sm text-muted">Checks that two of your containers hold the same shared files and private backups, byte for byte. Register this phone on both first.</p>
      {others.length ? (
        <select value={other} onChange={(e) => setOther(e.target.value)} className="mt-2 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg">
          <option value="">Choose a container</option>
          {others.map((seed) => (
            <option key={seed.dest} value={seed.dest}>
              {seed.label}
            </option>
          ))}
        </select>
      ) : null}
      <textarea value={other} onChange={(e) => setOther(e.target.value)} rows={2} placeholder="Or paste the other container's destination" className="mt-2 w-full rounded-2xl border border-line bg-raised px-3 py-2 text-sm text-fg" />
      <div className="mt-2">
        <Button
          variant="quiet"
          onClick={() =>
            void compare(async () => {
              needDest();
              if (!other.trim()) throw new Error("Choose or paste the second container first.");
              if (other.trim() === where) throw new Error("That is the same container. Choose another one.");
              const [a, b] = await Promise.all([mirrorManifest(where), mirrorManifest(other.trim())]);
              const result = compareManifests(a, b);
              setDiffs(result.differences.map((d) => describeDifference(d, "this container", "the other container")));
              if (result.same) return `In sync. Both hold the same ${a.items.length} item${a.items.length === 1 ? "" : "s"}.`;
              return `Not in sync: ${result.differences.length} difference${result.differences.length === 1 ? "" : "s"}.`;
            })
          }
        >
          Compare
        </Button>
      </div>
      <Note result={mirrorNote} />
      {diffs.length ? (
        <ul className="mt-2 grid gap-1 text-sm text-fg">
          {diffs.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}

      <h3 className="mt-4 text-sm text-fg">Move this container</h3>
      <p className="mt-1 text-sm text-muted">
        Export seals the container's whole data directory into one file on the host, for this phone only. To move, copy the file to the new host and run node server.mjs import with the file and the unlock code below. The code comes only from your recovery phrase, so the file alone opens nothing.
      </p>
      <div className="mt-2">
        <Button
          variant="quiet"
          onClick={() =>
            void exporter(async () => {
              needDest();
              const row = await exportContainer(where);
              setMade(exportsMade());
              return `Exported ${row.files} files into ${row.file} on the host (${row.bytes} bytes). The import checks every file against this export's manifest.`;
            })
          }
        >
          Export container
        </Button>
      </div>
      <Note result={exportNote} />
      {made.length ? (
        <ul className="mt-2 grid gap-1 text-sm text-fg">
          {made.slice(0, 5).map((row) => (
            <li key={row.archive} className="flex items-center justify-between gap-2">
              <span>
                {row.file} · {new Date(row.at).toLocaleString()}
              </span>
              <Button variant="quiet" onClick={() => setArchiveId(row.archive)}>
                Use
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="mt-2 block text-sm text-muted">
        Archive id (node server.mjs archive &lt;file&gt; prints it)
        <input value={archiveId} onChange={(e) => setArchiveId(e.target.value)} className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg" />
      </label>
      <div className="mt-2">
        <Button
          variant="quiet"
          onClick={() =>
            void unlock(async () => {
              setCode(unlockCode(archiveId));
              return "Type this code into the import on the new host. It opens only this archive.";
            })
          }
        >
          Show unlock code
        </Button>
      </div>
      <Note result={unlockNote} />
      {code ? <Fingerprint value={code} /> : null}

      <h3 className="mt-4 text-sm text-fg">Restore onto this container</h3>
      <p className="mt-1 text-sm text-muted">
        On the new host, copy the archive into the container's data folder, then register this phone there. This phone makes the unlock code from your recovery phrase and sends it; the container checks every file against the archive's manifest, then restarts with the old container's address and data.
      </p>
      <label className="mt-2 block text-sm text-muted">
        Archive path in the data folder
        <input value={moveFile} onChange={(e) => setMoveFile(e.target.value)} className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm text-fg" />
      </label>
      <label className="mt-2 flex items-center gap-2 text-sm text-fg">
        <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
        Replace the data already on this container
      </label>
      <div className="mt-2">
        <Button
          variant="quiet"
          onClick={() =>
            void restorer(async () => {
              needDest();
              const done = await restoreOnto(where, moveFile, replace);
              setRegistered(false);
              return `Restored ${done.files} files and checked them against the archive. ${done.restarting ? "The container is restarting with the old container's address; use that destination from now on." : "Restart the container to use them."}`;
            })
          }
        >
          Restore archive
        </Button>
      </div>
      <Note result={restoreNote} />
    </Card>
  );
}

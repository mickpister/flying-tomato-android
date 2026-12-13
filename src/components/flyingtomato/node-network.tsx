import { useState } from "react";
import { GENESIS_ANCHOR_HEX, GENESIS_PUBLICATION_STATEMENT, MERKLE_GENESIS_ROOT } from "@/lib/flyingtomato/dins-cert.mjs";
import { boundSelf } from "@/lib/flyingtomato/directory";
import { entries } from "@/lib/flyingtomato/keyring";
import { readSeeds } from "@/lib/flyingtomato/seeds";
import { ageWords, canEditJoin, challengeSeed, checkPath, lookupSealedKeys, publishSealedKeys, joinStatus, knownNode, nodeReport, syncNow, type NetStatus, type NodeReport, type PathCheck, type SeedCheck } from "@/lib/flyingtomato/fullnode";
import {
  PUBLIC_EXIT_CONFIRMATION,
  fullNodeDisableExit,
  fullNodeDistStatus,
  fullNodeEnablePrivateExit,
  fullNodeEnablePublicExit,
  fullNodePortClose,
  fullNodePortOpen,
  fullNodeSubnetAdd,
  fullNodeSubnetDrop,
  setFullNodeDispositions,
  type FullNodeDistStatus,
} from "@/lib/flyingtomato/rsac";
import { Button, Card } from "./ui";

const short = (s: string) => (s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s);

/**
 * The container as a node of the network: how long it has been up, its epoch, whether it proved it is seeded, and
 * whether it runs alone or joined with other containers. The join list is the operator's, edited with the admin token.
 */
export function NodeNetwork({ dest, token }: { dest: string; token: string }) {
  const where = dest.trim();
  const [report, setReport] = useState<NodeReport | null>(() => (where ? knownNode(where).report ?? null : null));
  const [seed, setSeed] = useState<SeedCheck | null>(() => (where ? knownNode(where).seed ?? null : null));
  const [net, setNet] = useState<NetStatus | null>(null);
  const [peer, setPeer] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(label: string, work: () => Promise<string>) {
    if (!where) {
      setNote("Enter your container's destination above first.");
      return;
    }
    setBusy(true);
    setNote(label);
    try {
      setNote(await work());
    } catch (err) {
      setNote(err instanceof Error ? err.message : "The container did not answer.");
    } finally {
      setBusy(false);
    }
  }

  const needToken = () => {
    if (!canEditJoin(where, token)) throw new Error("The join list is the owner's. Enter the admin token above, or register this phone as the owner.");
    return token.trim();
  };

  return (
    <Card>
      <h2 className="text-base text-fg">This container on the network</h2>
      <p className="mt-1 text-sm text-muted">
        Containers recognise each other by a node key whose first start and rotating epoch keys are signed in one chain. Joined containers copy each other's public key-exchange records over I2P, so introductions keep working when any one phone or container is off. Phone to phone stays first.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void run("Checking the container's chain…", async () => {
          const r = await nodeReport(where);
          setReport(r);
          return r.ok ? "Chain checked on this phone." : `This container's identity did not check: ${r.reason}`;
        })}>
          Check node
        </Button>
        <Button variant="quiet" disabled={busy} onClick={() => void run("Asking for random cells it claims to hold…", async () => {
          const s = await challengeSeed(where);
          setSeed(s);
          return s.ok ? `Seeded: ${s.checked} random cells answered correctly in ${(s.ms / 1000).toFixed(1)} s.` : `Not seeded: ${s.reason}`;
        })}>
          Check seeding
        </Button>
      </div>
      {report ? (
        report.ok ? (
          <ul className="mt-3 grid gap-1 text-sm text-fg">
            <li>
              {report.firstSeenAt !== null
                ? `First seen by its peers ${new Date(report.firstSeenAt).toLocaleDateString()} (${ageWords(Date.now() - report.firstSeenAt)}, counted by ${report.observedBy} peer${report.observedBy === 1 ? "" : "s"})`
                : "Not yet seen by any joined peer"}
            </li>
            <li className="text-muted">Its own claim: started {new Date(report.genesisAt).toLocaleDateString()} ({ageWords(report.ageMs)})</li>
            <li>Epoch {report.epoch}</li>
            <li>Node {short(report.nodePub)} · child {short(report.child)}</li>
            <li>
              {report.mode === "joined" ? `Joined with ${report.peers} peer${report.peers === 1 ? "" : "s"}` : "Standalone"}
              {report.listed > report.peers ? ` · ${report.listed - report.peers} listed not reached yet` : ""}
              {report.pending ? ` · ${report.pending} asking to join` : ""}
            </li>
            <li>
              Network started {new Date(report.networkGenesisAt).toLocaleDateString()}
              {report.networkGenesisChecked ? " (checked)" : " (only this container's own start could be checked)"}
            </li>
            {report.networkId ? <li>Network id {short(report.networkId)}</li> : null}
            <li>{report.records} shared records · {report.pieces} pieces, {report.cells} cells held</li>
          </ul>
        ) : (
          <p className="mt-3 text-sm text-clay">Identity did not check: {report.reason}</p>
        )
      ) : null}
      {seed ? (
        <p className={`mt-2 text-sm ${seed.ok ? "text-fg" : "text-clay"}`}>
          {seed.ok ? "Seeded" : "Not seeded"} · checked {new Date(seed.at).toLocaleString()}
          {seed.ok ? "" : ` · ${seed.reason} A container that is not seeded is not used to register names.`}
        </p>
      ) : null}

      <h3 className="mt-4 text-sm text-fg">Join list</h3>
      <p className="mt-1 text-sm text-muted">Peer containers this one joins, by their I2P destination. Leave it empty, or switch to standalone, to run alone.</p>
      <label className="mt-2 block text-sm text-fg">
        Peer destination
        <textarea value={peer} onChange={(event) => setPeer(event.target.value)} rows={2} className="mt-1 w-full rounded-2xl border border-line bg-raised px-3 py-2 text-sm" />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void run("Adding…", async () => {
          const s = await joinStatus(where, needToken(), { add: peer.replace(/\s+/g, "") });
          setNet(s);
          setPeer("");
          return "Added. The container pulls from it on its next round, or press Sync now.";
        })}>
          Add peer
        </Button>
        <Button variant="quiet" disabled={busy} onClick={() => void run("Reading the join list…", async () => {
          setNet(await joinStatus(where, needToken()));
          return "";
        })}>
          Show list
        </Button>
        <Button variant="quiet" disabled={busy} onClick={() => void run("Pulling records from the listed peers…", async () => {
          const s = await syncNow(where, needToken());
          setNet(s);
          return s.mode === "joined" ? `Joined with ${s.peers} of ${s.listed} listed peers.` : "Standalone: no listed peer answered.";
        })}>
          Sync now
        </Button>
        {net ? (
          <Button variant="quiet" disabled={busy} onClick={() => void run("Saving…", async () => {
            const s = await joinStatus(where, needToken(), { standalone: !net.standalone });
            setNet(s);
            return s.standalone ? "Standalone: this container no longer pulls from peers." : "Joining again with the listed peers.";
          })}>
            {net.standalone ? "Join the listed peers" : "Run standalone"}
          </Button>
        ) : null}
      </div>
      {net ? (
        <div className="mt-2 text-sm text-fg">
          <p>{net.mode === "joined" ? `Joined · ${net.peers} of ${net.listed} peers answering` : net.standalone ? "Standalone (switched off)" : "Standalone"} · {net.records} shared records</p>
          {net.list.length === 0 ? <p className="text-muted">No peers listed.</p> : null}
          <ul className="mt-1 grid gap-1">
            {net.list.map((row) => (
              <li key={row.dest} className="flex items-center justify-between gap-2">
                <span>
                  {short(row.dest)} · {row.ok ? `node ${short(row.nodePub ?? "")}, epoch ${row.n ?? 0}` : row.error ? `not reached: ${row.error}` : "not reached yet"}
                  {row.seeded ? (row.seeded.ok ? " · seeded" : " · not seeded") : ""}
                  {row.ok && !row.mutual ? " · has not listed this container back" : ""}
                </span>
                <Button variant="quiet" disabled={busy} onClick={() => void run("Removing…", async () => {
                  setNet(await joinStatus(where, needToken(), { remove: row.dest }));
                  return "Removed from the join list.";
                })}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
          {net.pending.length ? (
            <>
              <p className="mt-2 text-muted">Asking to join (add one to accept):</p>
              <ul className="grid gap-1">
                {net.pending.map((row) => (
                  <li key={row.nodePub} className="flex items-center justify-between gap-2">
                    <span>node {short(row.nodePub)}</span>
                    <Button variant="quiet" disabled={busy} onClick={() => void run("Adding…", async () => {
                      setNet(await joinStatus(where, needToken(), { add: row.dest }));
                      return "Added to the join list.";
                    })}>
                      Accept
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
      <FullNodeDistributedPanel dest={where} token={token} />
      <GenesisMerkleVerifier dest={where} />
      <KeyServer dest={where} />
    </Card>
  );
}

/** 05/Dec/2026 Genesis Anchor & interactive SHA-256 Merkle Proof Verifier for DAG entries. */
function GenesisMerkleVerifier({ dest }: { dest: string }) {
  const [entryId, setEntryId] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PathCheck | null>(null);
  const [err, setErr] = useState("");

  async function verifyEntry() {
    if (!dest) {
      setErr("Enter your container's destination above first.");
      return;
    }
    const cleanId = entryId.trim();
    if (!cleanId) {
      setErr("Enter a DAG entry ID (64 hex chars) to verify.");
      return;
    }
    setBusy(true);
    setErr("");
    setResult(null);
    try {
      const check = await checkPath(dest, cleanId);
      setResult(check);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not verify DAG Merkle path.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 rounded-2xl border border-line bg-bg p-3">
      <h3 className="text-sm font-medium text-fg">05/Dec/2026 Genesis Anchor &amp; SHA-256 Merkle Proof Verifier</h3>
      <p className="mt-1 text-xs text-muted">{GENESIS_PUBLICATION_STATEMENT}</p>
      <dl className="mt-2 grid gap-1 font-mono text-[11px] text-muted">
        <div>
          <dt className="inline text-fg">Genesis Anchor: </dt>
          <dd className="inline break-all">{GENESIS_ANCHOR_HEX}</dd>
        </div>
        <div>
          <dt className="inline text-fg">Merkle Leaf 0: </dt>
          <dd className="inline break-all">{MERKLE_GENESIS_ROOT}</dd>
        </div>
      </dl>
      <label className="mt-3 block text-xs text-fg">
        DAG entry ID
        <input
          value={entryId}
          onChange={(event) => setEntryId(event.target.value)}
          spellCheck={false}
          placeholder="64-hex DAG entry id"
          className="mt-1 min-h-11 w-full rounded-full border border-line bg-raised px-3 font-mono text-xs text-fg"
        />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button variant="quiet" disabled={busy || !entryId.trim()} onClick={() => void verifyEntry()}>
          {busy ? "Verifying…" : "Verify Merkle path"}
        </Button>
      </div>
      {err ? <p className="mt-2 text-xs text-clay">{err}</p> : null}
      {result ? (
        <div className="mt-2 rounded-xl border border-line bg-surface p-2 text-xs">
          <p className={result.ok ? "text-fg" : "text-clay"}>
            {result.ok
              ? `Causal DAG path verified (${result.length} hops${result.onNetwork ? ", on this network" : ""}).`
              : `Path check failed: ${result.reason}`}
          </p>
          <p className="mt-1 font-mono text-muted">
            merkleOk: {result.merkleOk === true ? "true (Leaf 0 pinned to 05/Dec/2026)" : result.merkleOk === false ? "false" : "not returned"}
          </p>
          {result.merkleRoot ? (
            <p className="mt-1 break-all font-mono text-muted">merkleRoot: {result.merkleRoot}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The key server: this person's public keys, sealed under their @name and number, kept by every joined container.
 * Only someone who already knows the name or number can find and open them. Certificates go only if chosen.
 */
function KeyServer({ dest }: { dest: string }) {
  const [withCerts, setWithCerts] = useState(false);
  const [who, setWho] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<string>) {
    if (!dest) {
      setNote("Enter your container's destination above first.");
      return;
    }
    setBusy(true);
    try {
      setNote(await work());
    } catch (err) {
      setNote(err instanceof Error ? err.message : "The container did not answer.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm text-fg">Key server</h3>
        <span className="rounded-full border border-line bg-bg px-2.5 py-0.5 font-mono text-[11px] text-fg">
          ftpk-pgp-v1 · RFC-4880 CRC-24
        </span>
      </div>
      <p className="mt-1 text-sm text-muted">
        Your public keys, sealed inside opaque FTPK PGP-equivalent blocks (RFC-4880 CRC-24) under your @name and number, on every joined container. Nobody can list them; only someone who already knows your name or number can open them.
      </p>
      <label className="mt-2 flex items-center gap-2 text-sm text-fg">
        <input type="checkbox" checked={withCerts} onChange={(event) => setWithCerts(event.target.checked)} />
        Include the certificates my contacts signed for me (it shows who vouched for you to anyone who knows your name)
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void run(async () => {
          const self = boundSelf();
          if (!self) throw new Error("Open your account first.");
          const certs = withCerts ? entries().map((e) => e.received).filter(Boolean) : [];
          const card = { handle: self.handle, displayName: self.displayName, edPub: self.edPub, xPub: self.xPub, kemPub: self.kemPub };
          const put = await publishSealedKeys(dest, self, { card, certs });
          return `Sealed ftpk-pgp-v1 (CRC-24) keys published under ${put === 2 ? "your @name and your number" : "your @name"}${certs.length ? `, with ${certs.length} certificate${certs.length === 1 ? "" : "s"}` : ""}.`;
        })}>
          Publish my sealed keys
        </Button>
      </div>
      <label className="mt-3 block text-sm text-fg">
        Look up keys by @name or number
        <input value={who} onChange={(event) => setWho(event.target.value)} className="mt-1 w-full rounded-full border border-line bg-raised px-3 py-2 text-sm" />
      </label>
      <div className="mt-2">
        <Button variant="quiet" disabled={busy || !who.trim()} onClick={() => void run(async () => {
          const digits = who.replace(/\D/g, "");
          const byNumber = digits.length >= 10 && !/[a-z]/i.test(who.replace(/^@/, ""));
          const found = await lookupSealedKeys([dest, ...readSeeds().map((s) => s.dest).filter((d) => d !== dest)], byNumber ? "p" : "h", byNumber ? digits : who.trim().replace(/^@/, "").toLowerCase());
          if (!found) return "No sealed keys under that name or number on your containers.";
          const certs = Array.isArray(found.payload.certs) ? found.payload.certs.length : 0;
          return `Opened (${found.format === "ftpk-pgp-v1" ? "ftpk-pgp-v1 RFC-4880 CRC-24" : "v1"}): key ${short(found.edPub)}${certs ? `, with ${certs} certificate${certs === 1 ? "" : "s"}` : ""}.`;
        })}>
          Look up
        </Button>
      </div>
      {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
    </div>
  );
}

/**
 * Remote full-node subnetting & opt-in exit relay management (RSAC over I2P).
 * Strictly drives the owner's remote full-node container — phones never run subnets, portd, or exits locally.
 */
function FullNodeDistributedPanel({ dest, token }: { dest: string; token: string }) {
  const [status, setStatus] = useState<FullNodeDistStatus | null>(null);
  const [subnetLabel, setSubnetLabel] = useState("");
  const [subnetSealed, setSubnetSealed] = useState(false);
  const [svcName, setSvcName] = useState("");
  const [portAccess, setPortAccess] = useState<"public" | "contacts" | "owner">("owner");
  const [portRotating, setPortRotating] = useState(false);
  // Private exit form (owner's containers only)
  const [privPolicyMode, setPrivPolicyMode] = useState<"listed" | "any">("listed");
  const [privHosts, setPrivHosts] = useState("");
  const [privChecked, setPrivChecked] = useState(false);
  // Public exit form (Decisions 1 & 2 + §11.10)
  const [famV4, setFamV4] = useState(true);
  const [famV6, setFamV6] = useState(false);
  const [i2pPort, setI2pPort] = useState("14567");
  const [reachV4, setReachV4] = useState(true);
  const [reachV6, setReachV6] = useState(false);
  const [abuseContact, setAbuseContact] = useState("");
  const [noticeText, setNoticeText] = useState("");
  const [pubChecked, setPubChecked] = useState(false);
  const [typedConfirm, setTypedConfirm] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<string>) {
    if (!dest) {
      setNote("Enter your full-node container's destination above first.");
      return;
    }
    setBusy(true);
    try {
      setNote(await work());
    } catch (err) {
      setNote(err instanceof Error ? err.message : "The container did not answer.");
    } finally {
      setBusy(false);
    }
  }

  async function reload() {
    const s = await fullNodeDistStatus(dest, token);
    setStatus(s);
    if (s.exit.noticeText && !noticeText) setNoticeText(s.exit.noticeText);
    return s;
  }

  const chosenFamilies: Array<"v4" | "v6"> = [...(famV4 ? (["v4"] as const) : []), ...(famV6 ? (["v6"] as const) : [])];

  return (
    <div className="mt-4 rounded-2xl border border-line bg-bg p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-fg">Full-Node Subnets &amp; Opt-In Exit Relay</h3>
        <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 font-mono text-[11px] text-muted">
          {status?.networkMode ? `${status.networkMode.toUpperCase()} · ` : ""}Remote container only · not run on phones
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Remotely controls your full-node container over RSAC (I2P). Phones never run local dispositions, DINS subnets, portd, OSPF areas, or exit relays.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button
          variant="quiet"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const s = await reload();
              return `Loaded full node: exit ${s.exit.mode}, ${s.subnets.length} subnet(s), ${s.ports.length} port(s), EVM chainId ${s.chainId}.`;
            })
          }
        >
          Load container status
        </Button>
      </div>

      {status ? (
        <div className="mt-3 grid gap-3 text-xs text-fg">
          <div className="rounded-xl border border-line bg-surface p-2.5">
            <p className="font-medium">Local Container Dispositions (never published)</p>
            <p className="mt-0.5 text-muted">
              Local codes: {status.localDispositionCodes.join(", ")} · WFQ weights [{status.classWeights.join(", ")}] · Chain ID {status.chainId}
            </p>
            <div className="mt-2 flex flex-wrap gap-3">
              {(["passive", "active", "miner"] as const).map((key) => (
                <label key={key} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={status.dispositions[key]}
                    disabled={busy}
                    onChange={(event) =>
                      void run(async () => {
                        await setFullNodeDispositions(dest, { ...status.dispositions, [key]: event.target.checked }, token);
                        await reload();
                        return `Updated container ${key} disposition.`;
                      })
                    }
                  />
                  <span>{key}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-line bg-surface p-2.5">
            <p className="font-medium">DINS Subnets &amp; portd ({status.subnets.length} subnets · {status.ports.length} ports)</p>
            <p className="mt-0.5 font-mono text-[11px] text-muted">s0: {short(status.rootSubnet)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                value={subnetLabel}
                onChange={(e) => setSubnetLabel(e.target.value)}
                placeholder="child subnet label (e.g. web)"
                className="min-h-9 rounded-full border border-line bg-raised px-3 text-xs text-fg"
              />
              <label className="flex items-center gap-1 text-muted">
                <input type="checkbox" checked={subnetSealed} onChange={(e) => setSubnetSealed(e.target.checked)} />
                sealed
              </label>
              <Button
                variant="quiet"
                disabled={busy || !subnetLabel.trim()}
                onClick={() =>
                  void run(async () => {
                    const added = await fullNodeSubnetAdd(dest, { label: subnetLabel.trim(), sealed: subnetSealed }, token);
                    setSubnetLabel("");
                    await reload();
                    return `Added subnet ${short(added.id)}.`;
                  })
                }
              >
                Add subnet
              </Button>
            </div>
            {status.subnets.filter((s) => s.parent !== null).length > 0 ? (
              <ul className="mt-2 grid gap-1">
                {status.subnets
                  .filter((s) => s.parent !== null)
                  .map((s) => (
                    <li key={s.id} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span>{s.sealed ? "(sealed)" : s.label} · {short(s.id)}</span>
                      <Button
                        variant="quiet"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await fullNodeSubnetDrop(dest, s.id, token);
                            await reload();
                            return `Dropped subnet ${short(s.id)}.`;
                          })
                        }
                      >
                        Drop
                      </Button>
                    </li>
                  ))}
              </ul>
            ) : null}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                value={svcName}
                onChange={(e) => setSvcName(e.target.value)}
                placeholder="service name (e.g. site)"
                className="min-h-9 rounded-full border border-line bg-raised px-3 text-xs text-fg"
              />
              <select
                value={portAccess}
                onChange={(e) => setPortAccess(e.target.value as "public" | "contacts" | "owner")}
                className="min-h-9 rounded-full border border-line bg-raised px-2.5 text-xs text-fg"
              >
                <option value="owner">owner</option>
                <option value="contacts">contacts</option>
                <option value="public">public</option>
              </select>
              <label className="flex items-center gap-1 text-muted">
                <input type="checkbox" checked={portRotating} onChange={(e) => setPortRotating(e.target.checked)} />
                rotate Δ
              </label>
              <Button
                variant="quiet"
                disabled={busy || !svcName.trim()}
                onClick={() =>
                  void run(async () => {
                    const opened = await fullNodePortOpen(dest, { svc: svcName.trim(), access: portAccess, rotating: portRotating }, token);
                    setSvcName("");
                    await reload();
                    return `Opened :${opened.svc} on port ${opened.p} (${opened.access}).`;
                  })
                }
              >
                Open port
              </Button>
            </div>
            {status.ports.length > 0 ? (
              <ul className="mt-2 grid gap-1">
                {status.ports.map((row) => (
                  <li key={`${row.s}:${row.svc_tok}`} className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span>:{row.svc} (p={row.p}, {row.access}{row.rotating ? ", Δ-rot" : ""})</span>
                    <Button
                      variant="quiet"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await fullNodePortClose(dest, { subnet: row.s, svcTok: row.svc_tok }, token);
                          await reload();
                          return `Closed :${row.svc}.`;
                        })
                      }
                    >
                      Close
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="rounded-xl border border-line bg-surface p-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">Opt-In Exit Relay: {status.exit.mode.toUpperCase()}</p>
              {status.exit.mode !== "none" ? (
                <Button
                  variant="quiet"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await fullNodeDisableExit(dest, token);
                      await reload();
                      return "Exit disabled. New connections stop within 10 minutes; pinned streams drain within 2 hours.";
                    })
                  }
                >
                  Disable exit
                </Button>
              ) : null}
            </div>
            {status.exit.mode === "private" ? (
              <p className="mt-1 font-mono text-[11px] text-muted">
                Private exit D_px: {short(status.exit.D_px)} · silent firewall · host profile {short(status.exit.hostProfileHash)}
              </p>
            ) : null}
            {status.exit.mode === "public" ? (
              <div className="mt-1 grid gap-1 text-[11px]">
                <p className="font-mono text-muted">
                  Active families: {status.exit.activeFamilies.join(", ") || "none"} · I2P port {status.exit.i2pPort} (NTCP2+SSU2) · notice {short(status.exit.noticeHash)}
                </p>
                {status.exit.firewalledReason ? <p className="text-clay">{status.exit.firewalledReason}</p> : null}
                {status.exit.suspended ? <p className="text-clay">Suspended: {status.exit.suspendReason}</p> : null}
              </div>
            ) : null}

            {status.exit.mode === "none" ? (
              <div className="mt-3 grid gap-3">
                <div className="rounded-xl border border-line bg-bg p-2.5">
                  <p className="font-medium">Private exit (owner's containers only)</p>
                  <p className="mt-1 text-muted">
                    Only your own containers can use this exit, and they must prove they belong to you on every connection. Sites you reach will see this machine's address. Everything that leaves here is attributable to you, including anything malware on one of your own machines sends. This machine will not answer pings or unsolicited connections.
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <select
                      value={privPolicyMode}
                      onChange={(e) => setPrivPolicyMode(e.target.value as "listed" | "any")}
                      className="min-h-9 rounded-full border border-line bg-raised px-2.5 text-xs text-fg"
                    >
                      <option value="listed">Listed hosts only (default)</option>
                      <option value="any">Any port</option>
                    </select>
                    {privPolicyMode === "listed" ? (
                      <input
                        value={privHosts}
                        onChange={(e) => setPrivHosts(e.target.value)}
                        placeholder="rpc.example.org:443, api.chain.org:443"
                        className="min-h-9 flex-1 rounded-full border border-line bg-raised px-3 text-xs text-fg"
                      />
                    ) : null}
                  </div>
                  <label className="mt-2 flex items-center gap-2">
                    <input type="checkbox" checked={privChecked} onChange={(e) => setPrivChecked(e.target.checked)} />
                    <span>Use this machine as my private exit.</span>
                  </label>
                  <div className="mt-2">
                    <Button
                      variant="quiet"
                      disabled={busy || !privChecked}
                      onClick={() =>
                        void run(async () => {
                          const hosts = privHosts
                            .split(",")
                            .map((s) => s.trim())
                            .filter(Boolean);
                          await fullNodeEnablePrivateExit(
                            dest,
                            { checkboxConfirmed: privChecked, policy: { mode: privPolicyMode, listedHosts: hosts } },
                            token,
                          );
                          await reload();
                          return "Private exit enabled (silent firewall, owner-certified containers only).";
                        })
                      }
                    >
                      Enable private exit
                    </Button>
                  </div>
                </div>

                <div className="rounded-xl border border-line bg-bg p-2.5">
                  <p className="font-medium">Public exit (opt-in pool, requires active disposition &amp; reachable I2P transport)</p>
                  <p className="mt-1 text-muted">
                    Anyone in the network may reach the internet through your machine. Sites will see your address, not theirs. Nobody, including you, can tell who sent a connection.
                  </p>
                  <ul className="mt-1.5 list-disc space-y-1 pl-4 text-muted">
                    <li>Your machine must show a public notice on port 80 saying it is a Flying Tomato exit relay, with a link to the source code and your abuse contact. It is installed for you; you must keep it up.</li>
                    <li>The notice is evidence that your machine carries other people's traffic. It does not remove your responsibility where you live, and it does not stop your machine from being blocked, investigated or taken offline.</li>
                    <li>Abuse reports for traffic from your address will reach you and your provider.</li>
                    <li>Only your policy's ports leave your machine. The default is web only.</li>
                    <li>Your machine will not answer pings or other unsolicited connections. That hides it from scanners, not from the sites it connects to.</li>
                    <li>Your machine must accept I2P connections on its transport port so it can carry the network's traffic. That port is visible to anyone who looks; ping and all other ports stay closed.</li>
                    {famV4 ? <li>IPv4: Your machine has one fixed address that anyone who sees it can find again.</li> : null}
                    {famV6 ? <li>IPv6: The address changes every 10 minutes, but your provider can still identify you from the address block.</li> : null}
                    <li>Turning this off stops new connections within 10 minutes. Connections already running may continue for up to 2 hours.</li>
                    <li>Run this on a dedicated machine and connection, not one shared with others. Re-confirmation is required every 90 days.</li>
                  </ul>

                  <div className="mt-2 flex flex-wrap gap-3">
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={famV4} onChange={(e) => setFamV4(e.target.checked)} />
                      <span>Serve IPv4</span>
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="checkbox" checked={famV6} onChange={(e) => setFamV6(e.target.checked)} />
                      <span>Serve IPv6</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-muted">
                      <input type="checkbox" checked={reachV4} onChange={(e) => setReachV4(e.target.checked)} />
                      <span>I2P IPv4 reachable</span>
                    </label>
                    <label className="flex items-center gap-1.5 text-muted">
                      <input type="checkbox" checked={reachV6} onChange={(e) => setReachV6(e.target.checked)} />
                      <span>I2P IPv6 reachable</span>
                    </label>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    <input
                      value={i2pPort}
                      onChange={(e) => setI2pPort(e.target.value)}
                      placeholder="Fixed I2P transport port (NTCP2 + SSU2)"
                      className="min-h-9 rounded-full border border-line bg-raised px-3 text-xs text-fg"
                    />
                    <input
                      value={abuseContact}
                      onChange={(e) => setAbuseContact(e.target.value)}
                      placeholder="Abuse contact (e.g. abuse@example.org)"
                      className="min-h-9 rounded-full border border-line bg-raised px-3 text-xs text-fg"
                    />
                  </div>
                  <textarea
                    value={noticeText}
                    onChange={(e) => setNoticeText(e.target.value)}
                    rows={3}
                    placeholder="Optional custom port 80 notice (leave blank for default; must keep all 6 required statements)"
                    className="mt-2 w-full rounded-2xl border border-line bg-raised px-3 py-2 text-xs text-fg"
                  />
                  <label className="mt-2 flex items-center gap-2">
                    <input type="checkbox" checked={pubChecked} onChange={(e) => setPubChecked(e.target.checked)} />
                    <span>I run this machine as a public exit relay and will keep its notice page up.</span>
                  </label>
                  <label className="mt-2 block text-muted">
                    Type exactly: <strong className="text-fg">{PUBLIC_EXIT_CONFIRMATION}</strong>
                    <input
                      value={typedConfirm}
                      onChange={(e) => setTypedConfirm(e.target.value)}
                      className="mt-1 min-h-9 w-full rounded-full border border-line bg-raised px-3 font-mono text-[11px] text-fg"
                    />
                  </label>
                  <div className="mt-2">
                    <Button
                      variant="quiet"
                      disabled={busy || !pubChecked || typedConfirm.trim() !== PUBLIC_EXIT_CONFIRMATION || chosenFamilies.length === 0}
                      onClick={() =>
                        void run(async () => {
                          const res = await fullNodeEnablePublicExit(
                            dest,
                            {
                              families: chosenFamilies,
                              i2pPort: Number(i2pPort),
                              i2pReachability: { v4: reachV4, v6: reachV6 },
                              abuseContact: abuseContact.trim(),
                              ...(noticeText.trim() ? { noticeText: noticeText.trim() } : {}),
                              checkboxConfirmed: pubChecked,
                              typedConfirmation: typedConfirm.trim(),
                            },
                            token,
                          );
                          await reload();
                          return `Public exit enabled for ${res.activeFamilies.join(", ")}.${res.firewalledReason ? ` ${res.firewalledReason}` : ""}`;
                        })
                      }
                    >
                      Enable public exit
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
      {note ? <p className="mt-2 text-xs text-muted">{note}</p> : null}
    </div>
  );
}


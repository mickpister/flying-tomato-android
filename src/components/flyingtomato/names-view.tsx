import { useEffect, useState, type FormEvent } from "react";
import { boundSelf } from "@/lib/flyingtomato/directory";
import {
  DINS_ITEM_KINDS,
  GENESIS_ANCHOR_HEX,
  GENESIS_PUBLICATION_STATEMENT,
  MERKLE_GENESIS_ROOT,
  type DinsItemKind,
  type DinsVisibility,
  type EpochKeyringCert,
} from "@/lib/flyingtomato/dins-cert.mjs";
import {
  certifiedNames,
  checkMyName,
  claimCertifiedTomato,
  claimName,
  conflictText,
  containerInfo,
  cosignCertifiedTomato,
  dateText,
  describeContainer,
  forgetCertifiedName,
  forgetMyName,
  myNames,
  normName,
  openSite,
  parseDins,
  parseTomatoHost,
  prepareCertifiedTomato,
  resolveCertifiedTomato,
  resolveName,
  updateCertifiedTomatoVisibility,
  type CertifiedTomatoRecord,
  type ContainerInfo,
  type MyName,
  type Resolution,
  type SitePage,
} from "@/lib/flyingtomato/names";
import { readSeeds } from "@/lib/flyingtomato/seeds";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { NAMES } from "@/lib/flyingtomato/contract.mjs";
import { Button, Card } from "./ui";

const STATE_COLOR: Record<string, string> = { accepted: "#3dd68c", pending: "#f5c542", taken: "#ff4b3a", full: "#ff4b3a", lost: "#ff4b3a", elsewhere: "#a1a1a6", error: "#ff4b3a" };
const shortHex = (v: string) => (v.length > 18 ? `${v.slice(0, 10)}…${v.slice(-8)}` : v);

/** Claim dins://name.tomato through your own containers, and see the names you hold. On the People screen. */
export function NamesPanel() {
  const [draft, setDraft] = useState("");
  const [boxes, setBoxes] = useState<ContainerInfo[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [site, setSite] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [mine, setMine] = useState<MyName[]>(() => myNames());

  const own = readSeeds().filter((s) => s.own);
  const ownKey = own.map((s) => s.dest).join(",");
  useEffect(() => {
    let stop = false;
    void Promise.all(own.map((s) => containerInfo(s.dest))).then((rows) => {
      if (stop) return;
      setBoxes(rows);
      setChosen(rows.filter((r) => !r.error && r.left > 0).map((r) => r.dest));
    });
    return () => {
      stop = true;
    };
    // own is derived from ownKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownKey]);

  let clean = "";
  let fault = "";
  if (draft.trim()) {
    try {
      clean = normName(draft);
    } catch (err) {
      fault = err instanceof Error ? err.message : "That name is not usable.";
    }
  }

  async function claim(event: FormEvent) {
    event.preventDefault();
    const self = boundSelf();
    if (!self) return setNote("Sign in first.");
    if (!clean) return setNote(fault || "Type a name first.");
    if (chosen.length === 0) return setNote("Pick a container with names left.");
    setBusy(true);
    setNote("");
    try {
      const row = await claimName(self, clean, { dests: chosen, site: site.trim() || undefined });
      setNote(row.rows.map((r) => r.text).join(" "));
      setMine(myNames());
      setBoxes(await Promise.all(own.map((s) => containerInfo(s.dest))));
    } catch (err) {
      setNote(err instanceof Error ? err.message : "The claim did not go through.");
    } finally {
      setBusy(false);
    }
  }

  async function check(name: string) {
    const self = boundSelf();
    if (!self) return;
    setBusy(true);
    try {
      await checkMyName(self, name);
      setMine(myNames());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="text-lg text-fg">Your dins name</h2>
      <p className="mt-1 text-sm text-muted">
        Claim a name like dins://plane.tomato so people can type it and land on you. The container stores a blinded token and your signed binding, never the name in clear and never your private key. Each container accepts only {NAMES.perNode} names in total. If two people claim the same name, the one first seen keeps it.
      </p>
      {own.length === 0 ? <p className="mt-3 text-sm text-clay">You have no container of your own yet. Add one on the Node screen to claim a name.</p> : null}
      <ul className="mt-3 grid gap-2">
        {boxes.map((box) => (
          <li key={box.dest} className="rounded-xl border border-line bg-bg px-3 py-2">
            <label className="flex items-start gap-3">
              <input
                type="checkbox"
                className="mt-1 h-5 w-5"
                disabled={Boolean(box.error) || box.left <= 0}
                checked={chosen.includes(box.dest)}
                onChange={(event) => setChosen((prev) => (event.target.checked ? [...prev, box.dest] : prev.filter((d) => d !== box.dest)))}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-fg">
                  {box.label} · {box.error ? "not answering" : `${box.left} of ${box.limit} names left`} · {box.mode === "joined" ? `joined ${box.joined}` : "stands alone"}
                </span>
                <span className="block text-xs text-muted">{describeContainer(box)}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <form onSubmit={claim} className="mt-3 grid gap-2">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">Name</span>
          <span className="flex items-center gap-1">
            <span className="text-sm text-muted">dins://</span>
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="plane"
              className="min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-base text-fg outline-none"
            />
            <span className="text-sm text-muted">.tomato</span>
          </span>
        </label>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">Your dins site (optional)</span>
          <input
            value={site}
            onChange={(event) => setSite(event.target.value.toLowerCase())}
            autoCapitalize="none"
            placeholder="a site name you published"
            className="min-h-12 w-full rounded-xl border border-line bg-bg px-3 text-base text-fg outline-none"
          />
        </label>
        {fault ? <p className="text-sm text-clay">{fault}</p> : null}
        <Button type="submit" disabled={busy || !clean || chosen.length === 0}>
          {busy ? "Working…" : clean ? `Claim dins://${clean}.tomato` : "Claim a name"}
        </Button>
      </form>
      {note ? <p className="mt-2 text-sm text-fg">{note}</p> : null}
      <h3 className="mt-4 text-sm font-medium text-fg">Names you hold</h3>
      {mine.length === 0 ? <p className="mt-1 text-sm text-muted">None yet.</p> : null}
      <ul className="mt-2 grid gap-2">
        {mine.map((row) => (
          <li key={row.name} className="rounded-xl border border-line bg-bg px-3 py-2">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 font-mono text-sm text-fg">dins://{row.name}.tomato</span>
              <button type="button" className="text-sm text-clove" disabled={busy} onClick={() => void check(row.name)}>
                Check
              </button>
              <button
                type="button"
                className="text-xs text-muted"
                onClick={() => {
                  forgetMyName(row.name);
                  setMine(myNames());
                }}
              >
                Forget
              </button>
            </div>
            <ul className="mt-1 grid gap-1">
              {row.rows.map((r) => (
                <li key={r.dest} className="text-xs" style={{ color: STATE_COLOR[r.state] ?? "#a1a1a6" }}>
                  {r.text}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <CertifiedTomatoPanel />
    </Card>
  );
}

/** Verified summary of a certified `.tomato` / sub-nested DINS binding. */
export function CertifiedRecordCard({
  record,
  onForget,
  onToggleVisibility,
}: {
  record: CertifiedTomatoRecord;
  onForget?: () => void;
  onToggleVisibility?: () => void;
}) {
  const isPublic = record.visibility === "public";
  return (
    <div className="rounded-xl border border-line bg-bg p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-mono text-sm text-fg">{record.dins}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="rounded-full border px-2 py-0.5 font-mono text-[11px]"
            style={{
              borderColor: isPublic ? "#5ac8fa" : "#a1a1a6",
              color: isPublic ? "#5ac8fa" : "#a1a1a6",
            }}
          >
            {isPublic ? "Public Searchable" : "Private · Exact Address Only"}
          </span>
          <span
            className="rounded-full border px-2 py-0.5 font-mono text-[11px]"
            style={{
              borderColor: record.pqVerified ? "#3dd68c" : "#f5c542",
              color: record.pqVerified ? "#3dd68c" : "#f5c542",
            }}
          >
            {record.pqVerified ? "FIPS 205 PQ · SLH-DSA-128f" : "Ed25519 only"}
          </span>
          <span className="rounded-full border border-line px-2 py-0.5 font-mono text-[11px] text-muted">
            {record.source === "container" ? "Full node" : record.source === "local" ? "Serverless local" : "Cached"}
          </span>
          {onToggleVisibility ? (
            <button type="button" className="text-xs text-clove underline" onClick={onToggleVisibility}>
              {isPublic ? "Make Private" : "Opt-In Public"}
            </button>
          ) : null}
          {onForget ? (
            <button type="button" className="text-xs text-muted underline" onClick={onForget}>
              Forget
            </button>
          ) : null}
        </div>
      </div>
      <dl className="mt-2 grid gap-1 font-mono text-[11px] text-muted">
        <div>
          <dt className="inline text-fg">Ownership sig: </dt>
          <dd className="inline break-all">
            {record.ownership.sigAlg} · owner {shortHex(record.owner)} · digest {shortHex(record.ownership.digestHex)}
          </dd>
        </div>
        <div>
          <dt className="inline text-fg">Signers: </dt>
          <dd className="inline">{record.cert.sigs.length} (Introduction multi-sig · epoch {record.cert.epoch} · {record.cert.item.kind})</dd>
        </div>
        <div>
          <dt className="inline text-fg">05/Dec/2026 Anchor: </dt>
          <dd className="inline break-all">{shortHex(record.genesisAnchor || GENESIS_ANCHOR_HEX)}</dd>
        </div>
        <div>
          <dt className="inline text-fg">SHA-256 Merkle Root: </dt>
          <dd className="inline break-all">{shortHex(record.merkleRoot || MERKLE_GENESIS_ROOT)}</dd>
        </div>
        <div>
          <dt className="inline text-fg">First seen (peer-floored): </dt>
          <dd className="inline">
            {record.firstSeen
              ? `${new Date(record.firstSeen.at).toLocaleString()} (${record.firstSeen.confirmed ? "peer-confirmed" : "floored ≥ 05/Dec/2026"})`
              : `Local record ${dateText(record.at)}`}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/** Certified `.tomato` & Sub-Nested DINS binding + resolution panel (alice.tomato, box.alice.tomato, mail.box.alice.tomato). */
export function CertifiedTomatoPanel() {
  const [hostInput, setHostInput] = useState("");
  const [kind, setKind] = useState<DinsItemKind>("service");
  const [visibility, setVisibility] = useState<DinsVisibility>("private");
  const [pubTitle, setPubTitle] = useState("");
  const [pubSummary, setPubSummary] = useState("");
  const [certJson, setCertJson] = useState("");
  const [lookupInput, setLookupInput] = useState("");
  const [resolved, setResolved] = useState<CertifiedTomatoRecord | null>(null);
  const [held, setHeld] = useState<CertifiedTomatoRecord[]>(() => certifiedNames());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  const cleanHost = hostInput.trim() ? parseTomatoHost(hostInput.includes(".") ? hostInput : `${hostInput}.tomato`) : null;

  function makeRequest() {
    setErr("");
    setNote("");
    const self = boundSelf();
    if (!self) return setErr("Open your account first.");
    if (!cleanHost) return setErr("Enter a clean .tomato host such as alice.tomato or mail.box.alice.tomato.");
    try {
      const cert = prepareCertifiedTomato(self, cleanHost, { kind });
      setCertJson(JSON.stringify(cert));
      setNote(`Prepared owner-signed request for dins://${cleanHost}. Send this JSON to an introduced contact to co-sign, then bind below.`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not prepare certified .tomato request.");
    }
  }

  function cosignPeerRequest() {
    setErr("");
    setNote("");
    const self = boundSelf();
    if (!self) return setErr("Open your account first.");
    if (!certJson.trim()) return setErr("Paste a contact's EpochKeyringCert JSON to co-sign.");
    try {
      const parsed = JSON.parse(certJson) as EpochKeyringCert;
      const signed = cosignCertifiedTomato(parsed, { edSecret: self.edSecret, edPub: self.edPub, role: "introducer" });
      setCertJson(JSON.stringify(signed));
      setNote(`Co-signed ${signed.item.dins} (${signed.sigs.length} signatures). Return this JSON to the owner so they can bind it.`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Could not co-sign that certificate.");
    }
  }

  async function bindCertified() {
    setErr("");
    setNote("");
    const self = boundSelf();
    if (!self) return setErr("Open your account first.");
    if (!certJson.trim()) return setErr("Paste a co-signed (2+ signatures) EpochKeyringCert JSON first.");
    setBusy(true);
    try {
      const parsed = JSON.parse(certJson) as EpochKeyringCert;
      const bound = await claimCertifiedTomato(self, parsed.item.address, {
        cert: parsed,
        visibility,
        title: pubTitle.trim() || undefined,
        summary: pubSummary.trim() || undefined,
      });
      setResolved(bound);
      setHeld(certifiedNames());
      setNote(
        `Bound ${bound.dins} (${bound.visibility === "public" ? "Opt-In Public Searchable" : "Private — Exact Address Only"}) with FIPS 205 SLH-DSA-128f hybrid PQ signature (${bound.source === "container" ? "blinded FTPK on full node" : "serverless local cache"}).`,
      );
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Certified .tomato bind failed.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleVisibility(rec: CertifiedTomatoRecord) {
    setErr("");
    setNote("");
    const self = boundSelf();
    if (!self) return setErr("Open your account first.");
    const nextVis: DinsVisibility = rec.visibility === "public" ? "private" : "public";
    setBusy(true);
    try {
      const res = await updateCertifiedTomatoVisibility(self, rec.address, nextVis, {
        title: pubTitle.trim() || rec.title || rec.address,
        summary: pubSummary.trim() || rec.summary || "",
      });
      setHeld(certifiedNames());
      setNote(
        res.visibility === "public"
          ? `dins://${res.address} opted in to Public Searchable directory & ZK-Gopher search${res.synced ? " (synced to full node)" : " (cached locally)"}.`
          : `dins://${res.address} switched back to Private (exact-address-only; removed from public search & ZK-Gopher).`,
      );
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Visibility update failed.");
    } finally {
      setBusy(false);
    }
  }

  async function resolveHost() {
    setErr("");
    setNote("");
    const target = parseTomatoHost(lookupInput);
    if (!target) return setErr("Enter a valid .tomato address (e.g. alice.tomato or mail.box.alice.tomato).");
    setBusy(true);
    try {
      const found = await resolveCertifiedTomato(target, { fresh: true });
      setResolved(found);
      setHeld(certifiedNames());
      if (!found) setNote(`No certified .tomato binding found for dins://${target}.`);
      else setNote(`Verified dins://${found.address} (${found.visibility === "public" ? "Public Searchable" : "Private · Exact Address Only"} · ${found.pqVerified ? "FIPS 205 PQ verified" : "Ed25519 verified"}).`);
    } catch (error) {
      setErr(error instanceof Error ? error.message : "Resolution failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-5 border-t border-line pt-4">
      <h3 className="text-base text-fg">Certified .tomato &amp; Sub-Nested DINS</h3>
      <p className="mt-1 text-xs text-muted">
        Bind clean hosts like <span className="font-mono text-fg">alice.tomato</span>, <span className="font-mono text-fg">box.alice.tomato</span>, or <span className="font-mono text-fg">mail.box.alice.tomato</span> with Introduction multi-sig, FCFS blinded anti-squatting, FIPS 205 SLH-DSA-128f PQ signatures, and 05/Dec/2026 SHA-256 Merkle proofs. Private by default (exact-address-only); optionally opt in to Public Searchable directory &amp; ZK-Gopher search.
      </p>
      <p className="mt-1 font-mono text-[11px] text-muted">{GENESIS_PUBLICATION_STATEMENT}</p>

      <div className="mt-3 grid gap-2">
        <label className="block text-xs text-muted">
          Clean or sub-nested .tomato host
          <input
            value={hostInput}
            onChange={(event) => setHostInput(event.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="mail.box.alice.tomato"
            className="mt-1 min-h-11 w-full rounded-xl border border-line bg-bg px-3 font-mono text-sm text-fg outline-none"
          />
        </label>
        <label className="block text-xs text-muted">
          Item kind
          <select
            value={kind}
            onChange={(event) => setKind(event.target.value as DinsItemKind)}
            className="mt-1 min-h-11 w-full rounded-xl border border-line bg-bg px-3 text-sm text-fg"
          >
            {DINS_ITEM_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-xs text-muted">
          Site visibility
          <select
            value={visibility}
            onChange={(event) => setVisibility(event.target.value as DinsVisibility)}
            className="mt-1 min-h-11 w-full rounded-xl border border-line bg-bg px-3 text-sm text-fg"
          >
            <option value="private">Private — Exact Address Only (Default · Zero Search Exposure)</option>
            <option value="public">Public Searchable — Opt-In Directory &amp; ZK-Gopher</option>
          </select>
        </label>
        {visibility === "public" ? (
          <div className="grid gap-2">
            <input
              value={pubTitle}
              onChange={(event) => setPubTitle(event.target.value)}
              placeholder="Public listing title (no IPs or secrets)"
              className="min-h-11 w-full rounded-xl border border-line bg-bg px-3 text-sm text-fg outline-none"
            />
            <input
              value={pubSummary}
              onChange={(event) => setPubSummary(event.target.value)}
              placeholder="Short public description for ZK-Gopher search"
              className="min-h-11 w-full rounded-xl border border-line bg-bg px-3 text-sm text-fg outline-none"
            />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="quiet" disabled={busy || !cleanHost} onClick={makeRequest}>
            Prepare cosign request
          </Button>
          <Button variant="quiet" disabled={busy || !certJson.trim()} onClick={cosignPeerRequest}>
            Co-sign peer cert
          </Button>
          <Button disabled={busy || !certJson.trim()} onClick={() => void bindCertified()}>
            {busy ? "Signing PQ & binding…" : "Bind certified .tomato"}
          </Button>
        </div>
        <textarea
          value={certJson}
          onChange={(event) => setCertJson(event.target.value)}
          rows={3}
          spellCheck={false}
          placeholder="EpochKeyringCert JSON (owner signs -> introduced peer co-signs -> bind with FIPS 205 PQ)"
          className="w-full rounded-xl border border-line bg-bg p-2 font-mono text-xs text-fg"
        />
      </div>

      <div className="mt-3 grid gap-2 border-t border-line pt-3">
        <label className="block text-xs text-muted">
          Resolve clean or sub-nested .tomato
          <div className="mt-1 flex gap-2">
            <input
              value={lookupInput}
              onChange={(event) => setLookupInput(event.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="box.alice.tomato"
              className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 font-mono text-sm text-fg outline-none"
            />
            <Button variant="quiet" disabled={busy || !lookupInput.trim()} onClick={() => void resolveHost()}>
              Resolve
            </Button>
          </div>
        </label>
      </div>

      {err ? <p className="mt-2 text-xs text-clay">{err}</p> : null}
      {note ? <p className="mt-2 text-xs text-fg">{note}</p> : null}
      {resolved ? (
        <div className="mt-3">
          <CertifiedRecordCard record={resolved} />
        </div>
      ) : null}

      {held.length > 0 ? (
        <div className="mt-3 grid gap-2">
          <p className="text-xs font-medium text-fg">Certified .tomato records on this phone ({held.length})</p>
          {held.map((rec) => (
            <CertifiedRecordCard
              key={rec.address}
              record={rec}
              onToggleVisibility={() => void toggleVisibility(rec)}
              onForget={() => {
                forgetCertifiedName(rec.address);
                setHeld(certifiedNames());
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** One resolved dins name in People search: supports both legacy single-label and certified sub-nested `.tomato` hosts. */
export function DinsAnswer({ query }: { query: string }) {
  const introduce = useFlyingTomato((s) => s.introduce);
  const [state, setState] = useState<{ found: Resolution | null; certified: CertifiedTomatoRecord | null; text: string; busy: boolean }>({
    found: null,
    certified: null,
    text: "",
    busy: true,
  });
  const [page, setPage] = useState<SitePage | null | "none">(null);
  const parsed = parseDins(query);
  const cleanHost = parseTomatoHost(query);

  useEffect(() => {
    let stop = false;
    setState({ found: null, certified: null, text: "", busy: true });
    setPage(null);
    const self = boundSelf();
    void (async () => {
      const [legacyOut, certOut] = await Promise.all([
        parsed ? resolveName(query, { self }).catch(() => ({ found: null, text: "", reached: 0, asked: 0 })) : Promise.resolve({ found: null, text: "", reached: 0, asked: 0 }),
        cleanHost ? resolveCertifiedTomato(cleanHost).catch(() => null) : Promise.resolve(null),
      ]);
      if (stop) return;
      const fallbackText =
        legacyOut.text ||
        (cleanHost ? `No certified record for dins://${cleanHost} on your containers or local cache.` : "That is not a valid .tomato address.");
      setState({ found: legacyOut.found, certified: certOut, text: fallbackText, busy: false });
    })();
    return () => {
      stop = true;
    };
  }, [query, parsed, cleanHost]);

  if (state.busy) return <p className="mt-2 text-sm text-muted">Looking up dins://{cleanHost || `${parsed?.name}.tomato`} on your containers.</p>;
  const found = state.found;
  const certified = state.certified;
  if (!found && !certified) return <p className="mt-2 text-sm text-muted">{state.text}</p>;

  const me = boundSelf()?.edPub;
  const how = found
    ? {
        container: `Checked on ${found.reached} of your container${found.asked === 1 ? "" : "s"} just now${found.firstSeen ? `; first seen ${dateText(found.firstSeen)}` : ""}.`,
        cache: "From this phone's memory of names it resolved before.",
        self: "This is your own name.",
        keyring: "From your keyring: someone you exchanged keys with.",
        cards: "From your card book.",
        book: "From your phone book.",
      }[found.source]
    : "";
  const conflict = found ? conflictText(found, me) : "";
  return (
    <div className="mt-2 grid gap-2 rounded-xl border border-line bg-surface px-3 py-2">
      {certified ? <CertifiedRecordCard record={certified} /> : null}
      {found ? (
        <>
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-fg">{found.displayName}</span>
              <span className="font-mono text-xs text-muted">dins://{found.name}.tomato{found.card ? ` · @${found.card.handle}` : ""}</span>
            </span>
            {found.address && found.source !== "self" ? (
              <button type="button" className="text-sm text-clove" onClick={() => void introduce(found.address!, found.displayName)}>
                Say hello
              </button>
            ) : null}
            <button
              type="button"
              className="text-sm text-clove"
              onClick={() => {
                setPage(null);
                void openSite(found).then((p) => setPage(p ?? "none"));
              }}
            >
              Site
            </button>
          </div>
          <p className="text-xs text-muted">{how}</p>
          {found.card?.direct ? <p className="text-xs text-muted">Their phone takes direct I2P streams.</p> : null}
          {conflict ? <p className="text-xs text-clay">{conflict}</p> : null}
          {page === "none" ? <p className="text-xs text-muted">{found.displayName} has no dins site on your containers.</p> : null}
          {page && page !== "none" ? <SiteText page={page} /> : null}
        </>
      ) : null}
    </div>
  );
}

export function SiteText({ page }: { page: SitePage }) {
  return (
    <article className="rounded-xl border border-line bg-bg p-3">
      <h3 className="text-base text-fg">{page.title}</h3>
      <p className="mt-1 text-xs text-muted">dins site {page.name}, published by the name's owner.</p>
      <p className="mt-2 text-sm whitespace-pre-wrap text-fg">{page.text || "This site has no text."}</p>
    </article>
  );
}

/** The browser's address field with a dins:// address: the site if the name points to one, else the person. */
export function DinsVisit({ address, onPerson }: { address: string; onPerson: (query: string) => void }) {
  const [state, setState] = useState<{ text: string; page: SitePage | null }>({ text: "Looking up the name on your containers.", page: null });
  useEffect(() => {
    let stop = false;
    void (async () => {
      const out = await resolveName(address, { self: boundSelf() });
      if (stop) return;
      if (!out.found) return setState({ text: out.text, page: null });
      const page = await openSite(out.found);
      if (stop) return;
      if (page) return setState({ text: conflictText(out.found, boundSelf()?.edPub), page });
      onPerson(`dins://${out.found.name}.tomato`);
    })().catch((err) => !stop && setState({ text: err instanceof Error ? err.message : "That name did not resolve.", page: null }));
    return () => {
      stop = true;
    };
  }, [address, onPerson]);
  return (
    <div className="grid gap-2">
      {state.text ? <p className="text-sm text-muted">{state.text}</p> : null}
      {state.page ? <SiteText page={state.page} /> : null}
    </div>
  );
}

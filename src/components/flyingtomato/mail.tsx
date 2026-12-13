import { useEffect, useMemo, useState } from "react";
import { useFlyingTomato, memberCanOpen } from "@/lib/flyingtomato/store";
import { formatPhone } from "@/lib/flyingtomato/phonebook";
import type { ChatFile, Circle, Peer, ViewId } from "@/lib/flyingtomato/types";
import { isOnline, readAnnouncements, readBlocked, subscribePresence } from "@/lib/flyingtomato/presence";
import { hasReceipt, opener, seenAt } from "@/lib/flyingtomato/delivery";
import { deliveryState, fetchFileFrom, outboxHas, sendNow, transferState } from "@/lib/flyingtomato/directory";
import { openFile, type FileRef } from "@/lib/flyingtomato/files";
import { storageRoom } from "@/lib/flyingtomato/blobstore";
import { standing } from "@/lib/flyingtomato/keyring";
import { PeopleSearch } from "./people";
import { Composer } from "./composer";
import { Button, Card, TextField, clock } from "./ui";
import "./signal.css";

export function MailView() {
  const threads = useFlyingTomato((s) => s.threads);
  const activeThread = useFlyingTomato((s) => s.activeThread);
  const setActiveThread = useFlyingTomato((s) => s.setActiveThread);
  const peers = useFlyingTomato((s) => s.peers);
  const circles = useFlyingTomato((s) => s.circles);
  const secrets = useFlyingTomato((s) => s.secrets);
  const profile = useFlyingTomato((s) => s.profile);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [circleName, setCircleName] = useState("");
  const [showCircle, setShowCircle] = useState(false);
  const sendDirect = useFlyingTomato((s) => s.sendDirect);
  const sendCircle = useFlyingTomato((s) => s.sendCircle);
  const shareFile = useFlyingTomato((s) => s.shareFile);
  const createCircle = useFlyingTomato((s) => s.createCircle);
  const removeMember = useFlyingTomato((s) => s.removeMember);
  const setView = useFlyingTomato((s) => s.setView);
  const approvePeer = useFlyingTomato((s) => s.approvePeer);
  const roster = useFlyingTomato((s) => s.roster);
  const setRoster = useFlyingTomato((s) => s.setRoster);
  const [addTarget, setAddTarget] = useState("");
  const [presenceTick, setPresenceTick] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    const stop = subscribePresence(() => setPresenceTick((n) => n + 1));
    const id = window.setInterval(() => setPresenceTick((n) => n + 1), 10_000);
    return () => {
      stop();
      window.clearInterval(id);
    };
  }, []);
  useEffect(() => {
    try {
      if (sessionStorage.getItem("tomato.search")) {
        setReading(false);
        return;
      }
    } catch {
      // sessionStorage unavailable
    }
    if (activeThread && threads.some((item) => item.id === activeThread)) setReading(true);
    else setReading(false);
  }, [activeThread, threads]);
  useEffect(() => {
    const show = () => setReading(false);
    window.addEventListener("tomato-search", show);
    return () => window.removeEventListener("tomato-search", show);
  }, []);

  const blockedSet = useMemo(() => new Set(readBlocked()), [presenceTick]);
  const onlineSet = useMemo(() => {
    const active = new Set<string>();
    for (const card of readAnnouncements()) {
      if (isOnline(card.at)) active.add(card.address);
    }
    return active;
  }, [presenceTick]);
  const trustedPeers = useMemo(() => peers.filter((peer) => peer.trusted && !peer.lab), [peers]);

  const thread = threads.find((item) => item.id === activeThread) ?? null;
  const pending = peers.filter((peer) => !peer.trusted);
  const circle = circles.find((item) => item.id === thread?.id);

  function toggleRoster(address: string) {
    setRoster(roster.includes(address) ? roster.filter((item) => item !== address) : [...roster, address]);
  }

  async function submit(text: string) {
    if (!thread) return;
    setBusy(true);
    setError("");
    try {
      if (thread.kind === "direct") await sendDirect(thread.id, text);
      else sendCircle(thread.id, text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The letter was not sent.");
    } finally {
      setBusy(false);
    }
  }

  function sendPicked(file: File) {
    if (!thread) return;
    setBusy(true);
    setError("");
    void (async () => {
      // The only limit is this phone's free space: the file is kept sealed here until the contact's phone takes it.
      const room = await storageRoom();
      if (room !== null && file.size * 2 > room) throw new Error(`${file.name} needs about ${Math.ceil((file.size * 2) / 1e6)} MB free; this phone has ${Math.floor(room / 1e6)} MB.`);
      const bytes = new Uint8Array(await file.arrayBuffer());
      await shareFile(thread.id, { name: file.name, mime: file.type || "application/octet-stream", bytes }, "");
    })()
      .catch((err) => setError(err instanceof Error ? err.message : "The file was not sent."))
      .finally(() => setBusy(false));
  }

  const openChat = reading && thread != null;

  return (
    <div className="sig-app">
      <div className={openChat ? "sig-list is-closed" : "sig-list"}>
        <div className="sig-head">
          <div>
            <p className="sig-phone">{profile?.phone ? formatPhone(profile.phone) : profile ? `@${profile.handle}` : ""}</p>
          </div>
          <div className="flex items-center gap-1">
            <Button variant="quiet" onClick={() => setView("files" as ViewId)}>
              Swarm Files
            </Button>
            <Button variant="quiet" aria-expanded={showCircle} onClick={() => setShowCircle((value) => !value)}>
              Circle
            </Button>
          </div>
        </div>
        <div className="p-2">
          <PeopleSearch />
        </div>
        {pending.map((peer) => (
          <Card key={peer.address} className="mb-3">
            <p className="text-sm text-fg">{peer.name} is waiting for approval.</p>
            <p className="mt-1 text-xs text-muted">{peer.about}</p>
            <Button className="mt-3" onClick={() => approvePeer(peer.address)}>
              Approve {peer.address}
            </Button>
          </Card>
        ))}
        {showCircle ? (
          <Card className="mb-3">
            <TextField label="Circle name" value={circleName} onChange={(e) => setCircleName(e.target.value)} />
            <p className="mt-2 text-xs text-muted">
              Tap trusted contacts below to include them in this circle ({roster.length} selected).
            </p>
            {trustedPeers.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Accept a contact in People first to add them to a circle.</p>
            ) : (
              <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Circle roster">
                {trustedPeers.map((peer) => {
                  const selected = roster.includes(peer.address);
                  return (
                    <button
                      key={peer.address}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleRoster(peer.address)}
                      className={`min-h-[44px] rounded-full border px-4 text-sm ${
                        selected ? "border-clove bg-raised text-clove" : "border-line bg-bg text-fg"
                      }`}
                    >
                      {selected ? "✓ " : "+ "}
                      {peer.name}
                    </button>
                  );
                })}
              </div>
            )}
            <Button
              className="mt-3"
              disabled={roster.length === 0}
              onClick={() => {
                const names = roster.map((address) => peers.find((peer) => peer.address === address)?.name ?? address);
                createCircle(circleName.trim() || names.join(", "), roster);
                setReading(true);
                setShowCircle(false);
                setCircleName("");
              }}
            >
              Use this circle
            </Button>
          </Card>
        ) : null}
        <ul>
          {threads.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  setActiveThread(item.id);
                  setReading(true);
                }}
                className={item.id === activeThread ? "sig-row is-active" : "sig-row"}
              >
                <span className="sig-avatar" style={{ boxShadow: `inset 0 0 0 3px ${blockedSet.has(item.id) ? "#ff4b3a" : onlineSet.has(item.id) ? "#3dd68c" : "#f5c542"}` }}>{item.title.slice(0, 1).toUpperCase()}</span>
                <span className="min-w-0 flex-1">
                  <span className="sig-name">{item.title}</span>
                  <span className="sig-preview">{item.messages.at(-1)?.body ?? item.subtitle}</span>
                </span>
                <span className="sig-time">{item.messages.at(-1) ? clock(item.messages.at(-1)!.at) : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {openChat && thread ? (
        <div className="sig-thread">
          <div className="flex h-full min-h-0 flex-col">
            <div className="sig-head">
              <button
                type="button"
                className="sig-back min-h-[44px] min-w-[44px]"
                aria-label="Back to chats"
                onClick={() => setReading(false)}
              >
                ‹
              </button>
              <span className="sig-avatar">{thread.title.slice(0, 1).toUpperCase()}</span>
              <div>
                <strong>{thread.title}</strong>
                <p className="sig-phone">{thread.subtitle}</p>
                {circle ? null : <Signed address={thread.id} />}
              </div>
            </div>
            {circle && secrets ? <EpochNote circle={circle} peers={peers.filter((p) => p.trusted)} /> : null}
            <div className="sig-log">
              {thread.messages.length === 0 ? (
                <p className="sig-system">No messages yet.</p>
              ) : (
                thread.messages.map((message) =>
                  message.system ? (
                    <p key={message.id} className="sig-system">
                      {message.body}
                    </p>
                  ) : (
                    <div
                      key={message.id}
                      className={`sig-bubble ${message.outgoing ? "mine" : "theirs"} ${
                        (message.outgoing ? opener(thread.id) !== "them" : opener(thread.id) === "them") ? "req" : "res"
                      }`}
                    >
                      {message.body ? <p>{message.body}</p> : null}
                      {message.file ? <Attachment file={message.file} light /> : null}
                      {message.fileRef ? <SharedFile fileRef={message.fileRef} from={thread.id} outgoing={message.outgoing} /> : null}
                      <p className="sig-meta">
                        {clock(message.at)}
                        {message.outgoing ? <Delivery id={message.id} online={isOnline(seenAt(thread.id))} /> : null}
                      </p>
                    </div>
                  ),
                )
              )}
            </div>
            {circle ? (() => {
              const selfAddress = secrets ? `${secrets.handle}@flyingtomato` : "";
              const currentMembers = circle.epochs.at(-1)?.members ?? [];
              const addable = trustedPeers.filter((peer) => !currentMembers.includes(peer.address));
              const storeExt = useFlyingTomato.getState() as unknown as {
                addMember?: (circleId: string, address: string) => void;
                leaveCircle?: (circleId: string) => void;
              };
              const canLeave = Boolean(storeExt.leaveCircle) || (selfAddress && currentMembers.length >= 3);
              return (
                <div className="grid gap-2 border-t border-line px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {currentMembers
                      .filter((address) => address !== selfAddress)
                      .map((address) => (
                        <Button key={address} variant="quiet" onClick={() => removeMember(circle.id, address)}>
                          Remove {address}
                        </Button>
                      ))}
                    <Button
                      variant="danger"
                      disabled={!canLeave && !storeExt.leaveCircle}
                      onClick={() => {
                        setError("");
                        if (storeExt.leaveCircle) {
                          storeExt.leaveCircle(circle.id);
                          setReading(false);
                        } else if (selfAddress && currentMembers.length >= 3) {
                          removeMember(circle.id, selfAddress);
                          setReading(false);
                        } else {
                          setError("A two-person circle cannot rotate without leaving at least two members.");
                        }
                      }}
                    >
                      Leave circle
                    </Button>
                  </div>
                  {addable.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Add member to circle"
                        value={addTarget}
                        onChange={(event) => setAddTarget(event.target.value)}
                        className="min-h-11 min-w-0 flex-1 rounded-full border border-line bg-bg px-3 text-xs text-fg"
                      >
                        <option value="">Select trusted contact to add…</option>
                        {addable.map((peer) => (
                          <option key={peer.address} value={peer.address}>
                            {peer.name} ({peer.address})
                          </option>
                        ))}
                      </select>
                      <Button
                        variant="quiet"
                        disabled={!addTarget}
                        onClick={() => {
                          if (!addTarget) return;
                          setError("");
                          if (storeExt.addMember) {
                            storeExt.addMember(circle.id, addTarget);
                          } else {
                            const nextMembers = [...new Set([...currentMembers.filter((m) => m !== selfAddress), addTarget])];
                            createCircle(circle.name, nextMembers);
                          }
                          setAddTarget("");
                        }}
                      >
                        Add member
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })() : null}
            <div className="flex items-center justify-between gap-2 px-3 pt-1 text-xs text-muted">
              <span>Need offline or large erasure-coded files?</span>
              <button
                type="button"
                className="text-clove underline"
                onClick={() => setView("files" as ViewId)}
              >
                Open Swarm Files
              </button>
            </div>
            <Composer disabled={busy} onSend={(text) => void submit(text)} onFile={sendPicked} />
            {error ? <p className="px-3 pb-2 text-sm text-clay">{error}</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Whether both phones have signed each other's keys for this chat. */
function Signed({ address }: { address: string }) {
  const level = standing(address);
  if (level === "none") return null;
  return <p className="sig-phone">{level === "mutual" ? "Keys signed by both of you" : "You signed their keys · waiting for theirs"}</p>;
}

/** Where an outgoing message is, from this phone's own records: the other side's receipt, or how far it got. */
function Delivery({ id, online }: { id: string; online: boolean }) {
  const [busy, setBusy] = useState(false);
  if (hasReceipt(id)) return <> · Delivered</>;
  const row = deliveryState(id);
  if (!row) return <>{online ? " · Not confirmed" : " · Not confirmed yet"}</>;
  if (row.state === "phone") return <> · Reached their phone</>;
  if (row.state === "container") return <> · Held for them by a container</>;
  if (row.state === "waiting" && !row.tries) return <> · Sending</>;
  const label = row.state === "failed" ? ` · Not sent${row.error ? `: ${row.error}` : ""}` : ` · Waiting to send${row.tries ? ` (try ${row.tries})` : ""}`;
  return (
    <>
      {label}
      {row.state === "waiting" || outboxHas(id) ? (
        <button
          type="button"
          className="ml-2 underline"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void sendNow(id).finally(() => setBusy(false));
          }}
        >
          {busy ? "Sending" : row.state === "failed" ? "Try again" : "Send now"}
        </button>
      ) : null}
    </>
  );
}

/** A file sent by reference: opened from this phone's file store, or fetched from the sender's phone with progress. */
function SharedFile({ fileRef, from, outgoing }: { fileRef: FileRef; from: string; outgoing: boolean }) {
  const [url, setUrl] = useState("");
  const [tick, setTick] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    let made = "";
    void openFile(fileRef).then((bytes) => {
      if (!alive || !bytes) return;
      made = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: fileRef.mime }));
      setUrl(made);
    });
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [fileRef, tick]);
  useEffect(() => {
    if (url) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [url]);
  const moving = transferState(fileRef.id);
  const size = fileRef.size >= 1e6 ? `${(fileRef.size / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(fileRef.size / 1e3))} KB`;
  if (url) {
    return (
      <div className="mt-2">
        {fileRef.mime.startsWith("image/") ? <img src={url} alt={fileRef.name} className="sig-file max-h-64" /> : null}
        <a href={url} download={fileRef.name} className="mt-1 block text-xs underline">
          {fileRef.name} · {size}
        </a>
        {outgoing && moving?.state === "sending" ? (
          <p className="text-xs">Sending {moving.have} of {moving.of} · {Math.round(moving.bytesPerSecond / 1000)} KB/s</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="mt-2 text-xs">
      <p>
        {fileRef.name} · {size}
      </p>
      {moving?.state === "receiving" ? (
        <p>
          Receiving {moving.have} of {moving.of} · {Math.round(moving.bytesPerSecond / 1000)} KB/s
        </p>
      ) : moving?.state === "failed" || error ? (
        <p>
          {error || moving?.error}{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setError("");
              void fetchFileFrom(from, fileRef)
                .then(() => setTick((n) => n + 1))
                .catch((err: unknown) => setError(err instanceof Error ? err.message : "It did not come through."));
            }}
          >
            Try again
          </button>
        </p>
      ) : (
        <p>Waiting for the sender's phone.</p>
      )}
    </div>
  );
}

function Attachment({ file, light }: { file: ChatFile; light: boolean }) {
  const href = `data:${file.mime};base64,${file.data}`;
  return (
    <div className="mt-2">
      {file.mime.startsWith("image/") ? (
        <img src={href} alt={file.name} className="sig-file max-h-64" />
      ) : null}
      <a href={href} download={file.name} className={`mt-1 block text-xs underline ${light ? "text-ink" : "text-clove"}`}>
        {file.name}
      </a>
    </div>
  );
}
function EpochNote({ circle, peers }: { circle: Circle; peers: Peer[] }) {
  const secrets = useFlyingTomato((s) => s.secrets);
  if (!secrets) return null;
  const epoch = circle.epochs.at(-1);
  if (!epoch) return null;
  const lines = peers.map((peer) => {
    const open = memberCanOpen(circle, epoch.n, peer, peer.address);
    return `${peer.name} ${open ? "can open" : "cannot open"} epoch ${epoch.n}`;
  });
  const self = memberCanOpen(circle, epoch.n, secrets, `${secrets.handle}@flyingtomato`);
  return (
    <p className="mt-2 text-xs text-muted">
      You {self ? "can" : "cannot"} open the current key. {lines.join(". ")}.
    </p>
  );
}

import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { ArrowLeftRight, ArrowUpFromLine, Bell, BookOpen, Globe, HardDrive, Images, KeyRound, LayoutGrid, Mail, MessagesSquare, Phone, Route, Search, Server, Store, X } from "lucide-react";
import type { ViewId } from "@/lib/flyingtomato/types";
import { setDesk, useDesk, type Desk } from "@/lib/flyingtomato/desk";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { hasPinBox } from "@/lib/flyingtomato/pin";
import { exchangeCards, searchDirectory } from "@/lib/flyingtomato/directory";
import { canSayDirect } from "@/lib/flyingtomato/direct";
import { knownNode } from "@/lib/flyingtomato/fullnode";
import { readSeeds } from "@/lib/flyingtomato/seeds";
import { cardFor, tokens } from "@/lib/flyingtomato/rollup";
import { touchSeen } from "@/lib/flyingtomato/delivery";
import { setBlocked, subscribePresence } from "@/lib/flyingtomato/presence";
import { finishPhantomRedirect } from "@/lib/flyingtomato/external-wallets";
import { parseInviteLink } from "./people";
import { faultText, recordFault } from "@/lib/flyingtomato/fault";
import { Button } from "./ui";
import { Ceremony, ScreenLockSetup } from "./ceremony";
import { Discover } from "./discover";
import { FilesView } from "./files-view";
import { ForumView } from "./forum-view";
import { Identity } from "./identity";
import { MarketView } from "./market-view";
import { WikiView } from "./wiki-view";
import { DappBrowser } from "./dapp-browser";
import { AlertWatch, AlertsView } from "./alerts-view";
import { Web3Host } from "./web3-host";
import { MailView } from "./mail";
import { RouteLab } from "./route-lab";
import { CallBanner, CallDock, Voice } from "./voice";
import { SeedAdmin } from "./seed-admin";
import coverUrl from "../../../public/tomato-cover.png";

type AppViewId = ViewId | "files";
type NavItem = { id: AppViewId; label: string; icon: LucideIcon; desk?: Desk };

const MOBILE_PRIMARY: NavItem[] = [
  { id: "mail", label: "Chats", icon: Mail },
  { id: "voice", label: "Calls", icon: Phone },
  { id: "discover", label: "People", icon: Search },
  { id: "identity", label: "Wallet", icon: KeyRound, desk: "assets" },
];

const MOBILE_MORE: NavItem[] = [
  { id: "files", label: "Swarm Files", icon: HardDrive },
  { id: "forum", label: "Forum", icon: MessagesSquare },
  { id: "market", label: "Market", icon: Store },
  { id: "identity", label: "Send", icon: ArrowUpFromLine, desk: "send" },
  { id: "identity", label: "Exchange", icon: ArrowLeftRight, desk: "exchange" },
  { id: "identity", label: "NFTs", icon: Images, desk: "nfts" },
  { id: "sites", label: "Sites", icon: Globe },
  { id: "node", label: "Node", icon: Server },
  { id: "route", label: "Route Lab", icon: Route },
  { id: "alerts", label: "Alerts", icon: Bell },
  { id: "wiki", label: "Wiki", icon: BookOpen },
];

const NAV: NavItem[] = [...MOBILE_PRIMARY, ...MOBILE_MORE];

function isNavActive(item: NavItem, view: AppViewId, desk: Desk): boolean {
  return item.desk ? view === "identity" && desk === item.desk : view === item.id;
}

function openNav(item: NavItem, setView: (view: ViewId) => void) {
  if (item.desk) setDesk(item.desk);
  setView(item.id as ViewId);
}

export function App() {
  const phase = useFlyingTomato((s) => s.phase);
  const boot = useFlyingTomato((s) => s.boot);
  const [pinSetupPending, setPinSetupPending] = useState(false);

  useEffect(() => {
    void boot();
  }, [boot]);

  if (phase === "boot") return wrap(<TomatoSplash />);
  if (phase === "pin") return wrap(<Guard><PinGate /></Guard>);
  if (phase !== "ready") return wrap(<Guard><Ceremony onEstablished={() => setPinSetupPending(true)} /></Guard>);
  if (pinSetupPending && !hasPinBox()) {
    return wrap(<Guard><ScreenLockSetup onDone={() => setPinSetupPending(false)} /></Guard>);
  }
  return wrap(<Guard><Shell /></Guard>);
}

function wrap(node: ReactNode) {
  return (
    <>
      <FaultBanner />
      {node}
    </>
  );
}

function FaultBanner() {
  const [line, setLine] = useState("");
  useEffect(() => {
    const onFault = (event: Event) => {
      const detail = (event as CustomEvent<{ where?: string; message?: string }>).detail;
      setLine(`${detail?.where ?? "error"}: ${detail?.message ?? "logged"}`);
    };
    window.addEventListener("tomato-fault", onFault);
    return () => window.removeEventListener("tomato-fault", onFault);
  }, []);
  if (!line) return null;
  return (
    <div
      role="alert"
      className="fixed inset-x-3 top-3 z-[80] grid gap-2 rounded-2xl border border-danger-line bg-danger p-4 text-white shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-base font-semibold">Error logged</p>
        <button
          type="button"
          aria-label="Dismiss error"
          onClick={() => setLine("")}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-black/25 text-white"
        >
          <X className="size-5" />
        </button>
      </div>
      <p className="text-sm">{line}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-11 rounded-full bg-bg px-4 text-sm text-fg"
          onClick={() => {
            const text = faultText();
            const save = (window as unknown as { Tomato?: { save?: (name: string, body: string) => void } }).Tomato?.save;
            if (save) save("error.log", text);
            else {
              const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
              const link = document.createElement("a");
              link.href = url;
              link.download = "error.log";
              link.click();
              URL.revokeObjectURL(url);
            }
          }}
        >
          Save error.log
        </button>
        <button
          type="button"
          aria-label="Dismiss error"
          className="min-h-[44px] min-w-[44px] rounded-full border border-white/40 px-4 text-sm text-white"
          onClick={() => setLine("")}
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}

class Guard extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : "The screen failed." };
  }
  componentDidCatch(err: unknown) {
    recordFault("screen", err);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-4 px-5 py-10">
        <p className="text-2xl text-fg">The screen stopped.</p>
        <p className="text-sm text-clay">{this.state.error}</p>
        <div>
          <Button onClick={() => this.setState({ error: "" })}>Retry</Button>
        </div>
      </main>
    );
  }
}

function PinGate() {
  const unlockPin = useFlyingTomato((s) => s.unlockPin);
  const unlockBio = useFlyingTomato((s) => s.unlockBio);
  const forgetPin = useFlyingTomato((s) => s.forgetPin);
  const [pin, setPin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const previous = (window as unknown as { __tomatoBio?: (keyHex?: string) => void }).__tomatoBio;
    (window as unknown as { __tomatoBio?: (keyHex?: string) => void }).__tomatoBio = (keyHex) => unlockBio(keyHex);
    return () => {
      (window as unknown as { __tomatoBio?: (keyHex?: string) => void }).__tomatoBio = previous;
    };
  }, [unlockBio]);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-4 px-6">
      <h1 className="text-3xl font-semibold text-fg">Screen lock</h1>
      <p className="text-sm text-muted">The 6-digit PIN and the password open this phone. They are not the 24 words, and they are not a wallet key. A new install still needs the words you wrote down.</p>
      <input
        value={pin}
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        placeholder="6-digit PIN"
        onChange={(event) => setPin(event.target.value.replace(/\D/g, "").slice(0, 6))}
        className="min-h-12 rounded-full border border-line bg-bg px-4 text-fg"
      />
      <input
        value={password}
        type="password"
        autoComplete="current-password"
        placeholder="Screen password"
        onChange={(event) => setPassword(event.target.value)}
        className="min-h-12 rounded-full border border-line bg-bg px-4 text-fg"
      />
      {error ? <p className="text-sm text-clay">{error}</p> : null}
      <button
        type="button"
        disabled={busy || pin.length !== 6 || password.trim().length < 8}
        className="min-h-12 rounded-full bg-clove px-4 text-ink disabled:opacity-40"
        onClick={() => {
          setBusy(true);
          setError("");
          void unlockPin(pin, password)
            .catch((err) => setError(err instanceof Error ? err.message : "The lock was refused."))
            .finally(() => setBusy(false));
        }}
      >
        Unlock
      </button>
      <button
        type="button"
        className="min-h-12 rounded-full bg-raised px-4 text-fg"
        onClick={() => {
          const native = (window as unknown as { Tomato?: { bioUnlock?: () => void } }).Tomato;
          if (native?.bioUnlock) native.bioUnlock();
          else setError("Fingerprint is available on the phone build.");
        }}
      >
        Fingerprint
      </button>
      <button
        type="button"
        className="min-h-12 rounded-full px-4 text-sm text-muted underline"
        onClick={() => forgetPin()}
      >
        Forgot PIN? Unlock with 24 words
      </button>
    </main>
  );
}

export function TomatoSplash({ compact = false }: { compact?: boolean }) {
  return (
    <main className={compact ? "tomato-splash-compact" : "tomato-splash"}>
      <img
        src={coverUrl}
        alt="The Flying Tomato"
        className={compact ? "tomato-splash-logo-compact" : "tomato-splash-logo"}
      />
      <p>Flying Tomato</p>
    </main>
  );
}

function computeNetPill(): { label: "Full Node" | "Serverless I2P" | "Offline"; color: string } {
  const seeds = readSeeds();
  const online = typeof navigator === "undefined" ? true : navigator.onLine !== false;
  let i2pUp = canSayDirect();
  try {
    const bridge = (window as unknown as { Tomato?: { i2pStatus?: () => string } }).Tomato;
    if (bridge?.i2pStatus) {
      const parsed = JSON.parse(bridge.i2pStatus()) as { b32?: string; running?: boolean };
      if (parsed.b32 || parsed.running) i2pUp = true;
    }
  } catch {
    // router status unavailable
  }
  if (!online && !i2pUp) return { label: "Offline", color: "#ff4b3a" };
  if (seeds.length > 0 && seeds.some((s) => knownNode(s.dest).report?.ok)) {
    return { label: "Full Node", color: "#3dd68c" };
  }
  if (i2pUp || online) return { label: "Serverless I2P", color: "#f5c542" };
  return { label: "Offline", color: "#ff4b3a" };
}

function Shell() {
  const view = useFlyingTomato((s) => s.view) as AppViewId;
  const desk = useDesk();
  const setView = useFlyingTomato((s) => s.setView);
  const profile = useFlyingTomato((s) => s.profile);
  const pinLock = useFlyingTomato((s) => s.pinLock);
  const notice = useFlyingTomato((s) => s.notice);
  const clearNotice = useFlyingTomato((s) => s.clearNotice);
  const pulse = useFlyingTomato((s) => s.pulse);
  const refresh = useFlyingTomato((s) => s.refresh);
  const invites = useFlyingTomato((s) => s.invites);
  const answer = useFlyingTomato((s) => s.answer);
  const peers = useFlyingTomato((s) => s.peers);
  const threads = useFlyingTomato((s) => s.threads);
  const activeThread = useFlyingTomato((s) => s.activeThread);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seenAtByThread, setSeenAtByThread] = useState<Record<string, number>>({});
  const [netPill, setNetPill] = useState(computeNetPill);
  const seededInitial = useRef(false);

  useEffect(() => {
    const update = () => setNetPill(computeNetPill());
    const id = window.setInterval(update, 5000);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  // Gate #seed deep-link behind vault unlock: only navigate to Node once Shell mounts (phase === "ready").
  useEffect(() => {
    if (seededInitial.current) return;
    seededInitial.current = true;
    if (typeof location !== "undefined" && location.hash === "#seed") {
      setView("node");
    }
  }, [setView]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  // Mark currently viewed thread as read whenever it is opened or receives messages while open.
  useEffect(() => {
    if (view !== "mail" || !activeThread) return;
    const open = threads.find((item) => item.id === activeThread);
    const latest = open?.messages.at(-1)?.at ?? Date.now();
    setSeenAtByThread((prev) => (prev[activeThread] && prev[activeThread] >= latest ? prev : { ...prev, [activeThread]: latest }));
  }, [view, activeThread, threads]);

  const incoming = useMemo(
    () => invites.filter((invite) => invite.to === profile?.address && !invite.answer),
    [invites, profile?.address],
  );
  const pendingPeersCount = useMemo(() => peers.filter((peer) => !peer.trusted).length, [peers]);
  const unreadChatsCount = useMemo(() => {
    let total = 0;
    for (const thread of threads) {
      if (view === "mail" && activeThread === thread.id) continue;
      const seen = seenAtByThread[thread.id] ?? 0;
      const latestIncoming = [...thread.messages].reverse().find((msg) => !msg.outgoing && !msg.system);
      if (latestIncoming && latestIncoming.at > seen) total += 1;
    }
    return total + pendingPeersCount;
  }, [threads, view, activeThread, seenAtByThread, pendingPeersCount]);
  const peopleBadgeCount = incoming.length + pendingPeersCount;

  const badgeFor = (item: NavItem) => {
    if (item.id === "mail") return unreadChatsCount;
    if (item.id === "discover") return peopleBadgeCount;
    return 0;
  };

  const touch = useRef<{ x: number; y: number } | null>(null);
  const here = NAV.findIndex((item) => isNavActive(item, view, desk));
  const moreActive = MOBILE_MORE.some((item) => isNavActive(item, view, desk));
  const place = (index: number) => {
    const item = NAV[index];
    if (item) openNav(item, setView);
  };
  useEffect(() => {
    pulse();
    const id = window.setInterval(pulse, 4000);
    const stop = subscribePresence(refresh);
    // Something came straight from another phone: read it now, not at the next pulse.
    const now = () => pulse();
    window.addEventListener("tomato-inbound", now);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("tomato-inbound", now);
      stop();
    };
  }, [pulse, refresh]);
  return (
    <div className="min-h-dvh max-w-full overflow-x-clip bg-bg text-fg md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="hidden overflow-y-auto border-r border-line md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:gap-1 md:p-4">
        <div className="flex items-center gap-2.5 px-3 py-2">
          <img src={coverUrl} alt="Flying Tomato" className="size-10 shrink-0 object-contain" />
          <p className="text-xl font-semibold leading-tight">Flying Tomato</p>
        </div>
        <p className="px-3 pb-4 font-mono text-xs text-muted">{profile ? `@${profile.handle}` : ""}</p>
        {NAV.map((item) => (
          <NavButton
            key={item.label}
            item={item}
            active={isNavActive(item, view, desk)}
            badge={badgeFor(item)}
            onClick={() => openNav(item, setView)}
          />
        ))}
        <button type="button" onClick={pinLock} className="mt-auto min-h-12 rounded-full px-3 text-left text-sm text-muted">
          Lock
        </button>
      </aside>
      <div className="min-w-0">
        <header className="safe-top sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-bg px-4 pb-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <img src={coverUrl} alt="Flying Tomato" className="size-8 shrink-0 object-contain md:hidden" />
            <div className="min-w-0">
              <p className="text-xl font-medium leading-none">{NAV[here]?.label || profile?.displayName || "Flying Tomato"}</p>
              <p className="mt-1 truncate text-xs text-muted">{profile ? `@${profile.handle}` : ""}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setView("node")}
              aria-label={`Network status: ${netPill.label}`}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 text-xs font-medium text-fg"
            >
              <span className="size-2 rounded-full" style={{ backgroundColor: netPill.color }} />
              <span>{netPill.label}</span>
            </button>
            <button type="button" onClick={pinLock} className="min-h-[44px] min-w-[44px] rounded-full px-4 text-base font-medium text-clove md:hidden">
              Lock
            </button>
          </div>
        </header>
        <LinkAsk />
        {notice ? (
          <div className="flex items-center gap-3 border-b border-line bg-raised px-4 py-2 text-sm text-fg">
            <p className="min-w-0 flex-1">{notice}</p>
            <button
              type="button"
              aria-label="Dismiss notice"
              onClick={clearNotice}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full text-muted"
            >
              <X className="size-4" />
            </button>
          </div>
        ) : null}
        {incoming.map((invite) => (
          <div key={invite.id} className="flex flex-wrap items-center gap-3 border-b border-line bg-raised px-4 py-3">
            <p className="min-w-0 flex-1 text-sm text-fg">
              {invite.stage === "keys"
                ? `Key change requested from ${invite.fromName}. Accept?`
                : `${invite.fromName} says hello. Can we chat?`}
            </p>
            <Button onClick={() => answer(invite.id, "yes")}>Yes</Button>
            <Button variant="quiet" onClick={() => answer(invite.id, "no")}>No</Button>
            <Button
              variant="danger"
              onClick={() => {
                setBlocked(invite.from, true);
                answer(invite.id, "no");
              }}
            >
              Block
            </Button>
          </div>
        ))}
        <CallBanner onOpen={() => setView("voice")} />
        <main
          className="dock-pad mx-auto w-full max-w-3xl px-4 py-4 md:pb-10"
          onPointerDown={(event) => {
            const target = event.target as HTMLElement;
            if (target.closest("input, textarea, select, button, a, label")) {
              touch.current = null;
              return;
            }
            touch.current = { x: event.clientX, y: event.clientY };
          }}
          onPointerUp={(event) => {
            const from = touch.current;
            touch.current = null;
            if (!from) return;
            const dx = event.clientX - from.x;
            const dy = event.clientY - from.y;
            if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy)) return;
            place(here + (dx < 0 ? 1 : -1));
          }}
        >
          {view === "mail" ? <MailView /> : null}
          <div className={view === "voice" ? "" : "hidden"}>
            <Voice />
          </div>
          {view === "discover" ? <Discover /> : null}
          {view === "files" ? <FilesView /> : null}
          {view === "route" ? <RouteLab /> : null}
          {view === "identity" ? <Identity /> : null}
          {view === "forum" ? <ForumView /> : null}
          {view === "market" ? <MarketView /> : null}
          {view === "wiki" ? <WikiView /> : null}
          {view === "sites" ? <DappBrowser /> : null}
          {view === "node" ? <SeedAdmin /> : null}
          {view === "alerts" ? <AlertsView /> : null}
          <Web3Host />
          <AlertWatch />
        </main>
        <CallDock />
        {drawerOpen ? (
          <div className="fixed inset-0 z-40 flex flex-col justify-end bg-black/70 md:hidden" onClick={() => setDrawerOpen(false)}>
            <div
              role="dialog"
              aria-modal="true"
              aria-label="More navigation"
              className="dock rounded-t-2xl border-t border-line bg-surface px-4 pt-3"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="mb-3 flex items-center justify-between">
                <p className="text-base font-semibold text-fg">More</p>
                <button
                  type="button"
                  aria-label="Close navigation menu"
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-raised text-fg"
                >
                  <X className="size-5" />
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2 pb-4">
                {MOBILE_MORE.map((item) => {
                  const active = isNavActive(item, view, desk);
                  return (
                    <button
                      key={item.label}
                      type="button"
                      data-nav=""
                      onClick={() => {
                        openNav(item, setView);
                        setDrawerOpen(false);
                      }}
                      className={`flex min-h-14 flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 text-xs leading-tight ${
                        active ? "border-clove bg-raised text-clove" : "border-line bg-bg text-fg"
                      }`}
                    >
                      <item.icon className="size-5" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : null}
        <nav
          aria-label="Primary navigation"
          className="dock fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-bg md:hidden"
        >
          {MOBILE_PRIMARY.map((item) => {
            const active = isNavActive(item, view, desk);
            const count = badgeFor(item);
            return (
              <button
                key={item.label}
                type="button"
                data-nav=""
                onClick={() => {
                  setDrawerOpen(false);
                  openNav(item, setView);
                }}
                className={`relative flex h-16 min-h-[44px] min-w-0 flex-col items-center justify-center gap-1 px-1 text-[11px] leading-none ${
                  active ? "text-clove" : "text-muted"
                }`}
              >
                <span className="relative inline-flex">
                  <item.icon className="size-5" />
                  {count > 0 ? (
                    <span
                      aria-label={`${count} unread`}
                      className="absolute -top-1.5 -right-2.5 flex min-h-4 min-w-4 items-center justify-center rounded-full bg-clove px-1 text-[10px] font-semibold text-ink"
                    >
                      {count > 99 ? "99+" : count}
                    </span>
                  ) : null}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-label="More navigation"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((open) => !open)}
            className={`flex h-16 min-h-[44px] min-w-0 flex-col items-center justify-center gap-1 px-1 text-[11px] leading-none ${
              drawerOpen || moreActive ? "text-clove" : "text-muted"
            }`}
          >
            <LayoutGrid className="size-5" />
            <span>More</span>
          </button>
        </nav>
      </div>
    </div>
  );
}

function LinkAsk() {
  const secrets = useFlyingTomato((s) => s.secrets);
  const introduce = useFlyingTomato((s) => s.introduce);
  const [link, setLink] = useState<{ u: string; p: string; n: string; i: string } | null>(null);
  const [note, setNote] = useState("");
  useEffect(() => {
    const read = (raw: string) => {
      if (raw.includes("://phantom")) {
        void finishPhantomRedirect(raw)
          .then((address) => window.dispatchEvent(new CustomEvent("tomato-phantom", { detail: address })))
          .catch(() => undefined);
        return;
      }
      if (/^dins:/i.test(raw.trim())) {
        // dins://name.tomato from another app or a page: land on the person in People, where it resolves.
        const query = raw.trim();
        sessionStorage.setItem("tomato.search", query);
        window.dispatchEvent(new CustomEvent("tomato-search", { detail: query }));
        useFlyingTomato.getState().setView("discover");
        return;
      }
      const parsed = parseInviteLink(raw);
      if (!parsed) return;
      sessionStorage.setItem("tomato.search", parsed.query);
      window.dispatchEvent(new CustomEvent("tomato-search", { detail: parsed.query }));
      useFlyingTomato.getState().setView("mail");
      setLink(parsed);
      setNote("");
    };
    const waiting = sessionStorage.getItem("tomato.link");
    if (waiting) {
      sessionStorage.removeItem("tomato.link");
      read(waiting);
    }
    (window as unknown as { __tomatoOpen?: (raw: string) => void }).__tomatoOpen = read;
    (window as unknown as { __i2pInbound?: (line: string) => void }).__i2pInbound = (line) => {
      const text = String(line).slice(0, 240);
      if (text) useFlyingTomato.setState({ notice: text });
    };
  }, []);
  if (!link) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line bg-raised px-4 py-3">
      <p className="min-w-0 flex-1 text-sm text-fg">
        @{link.u}
        {link.p ? ` · ${link.p}` : ""}. Is this the person you expected?
        {note ? ` ${note}` : ""}
      </p>
      <Button
        onClick={() => {
          if (!secrets) {
            sessionStorage.setItem(
              "tomato.link",
              `flyingtomato://add?u=${link.u}&p=${link.p}&n=${link.n}${link.i ? `&i=${encodeURIComponent(link.i)}` : ""}`,
            );
            setNote("Open your account first.");
            return;
          }
          const want = link.p.replace(/\D/g, "");
          let wantToken = "";
          try {
            wantToken = want ? tokens("p", want).token : "";
          } catch {
            setNote("That number is not a Flying Tomato number.");
            return;
          }
          const viaContainers = () =>
          void searchDirectory(link.u).then((rows) => {
            const hit = rows.find((row) => row.handle.toLowerCase() === link.u.toLowerCase());
            if (!hit) {
              setNote("That name is not online.");
              return;
            }
            // the container never holds numbers, so compare blinded tokens: the card's against the link's
            const theirs = cardFor(hit.address)?.tp;
            if (wantToken && theirs && theirs !== wantToken) {
              setNote("That number does not match this name.");
              return;
            }
            touchSeen(hit.address, hit.at);
            void introduce(hit.address, hit.displayName || link.n);
            setLink(null);
          });
          // Phone to phone first: the link carries the inviter's own I2P address, so no container is needed.
          if (link.i && canSayDirect()) {
            setNote("Reaching that phone directly.");
            void exchangeCards(link.i)
              .then((card) => {
                if (card.handle !== link.u.toLowerCase().replace(/^@/, "") || (wantToken && card.tp !== wantToken)) {
                  setNote("That phone answered with a different name or number.");
                  return;
                }
                const address = `${card.handle}@flyingtomato`;
                touchSeen(address, Date.now());
                void introduce(address, card.displayName || link.n);
                setLink(null);
              })
              .catch((err: unknown) => {
                setNote(`${err instanceof Error ? err.message : "That phone did not answer."} Trying containers.`);
                viaContainers();
              });
            return;
          }
          viaContainers();
        }}
      >
        Yes
      </Button>
      <Button variant="quiet" onClick={() => setLink(null)}>
        No
      </Button>
    </div>
  );
}

function NavButton({
  item,
  active,
  badge = 0,
  onClick,
}: {
  item: NavItem;
  active: boolean;
  badge?: number;
  onClick: () => void;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm ${active ? "bg-raised text-clove" : "text-muted"}`}
    >
      <Icon className="size-4 shrink-0" />
      <span className="flex-1 text-left">{item.label}</span>
      {badge > 0 ? (
        <span className="flex min-h-5 min-w-5 items-center justify-center rounded-full bg-clove px-1.5 text-[11px] font-semibold text-ink">
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </button>
  );
}

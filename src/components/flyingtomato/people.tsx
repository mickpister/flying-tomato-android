import { useEffect, useMemo, useState } from "react";
import { notePhones } from "@/lib/flyingtomato/alive";
import { keyCommitment, listingStatus, pingAddress, searchDirectory, searchStatus, type PresenceHit } from "@/lib/flyingtomato/directory";
import { DISCOVERY } from "@/lib/flyingtomato/contract.mjs";
import { cardFor } from "@/lib/flyingtomato/rollup";
import { onlineRoster, type Summary } from "@/lib/flyingtomato/rollup";
import { isOnline, isPrivate, readAnnouncements, readBlocked, setBlocked, setPrivate, subscribePresence } from "@/lib/flyingtomato/presence";
import { gossipEnabled, setGossipEnabled } from "@/lib/flyingtomato/gossip";
import { formatPhone, readBook } from "@/lib/flyingtomato/phonebook";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { normalizeTomatoHost } from "@/lib/flyingtomato/dins-cert.mjs";
import { parseDins } from "@/lib/flyingtomato/names";
import { DinsAnswer } from "./names-view";
import { OnlineCount } from "./online-count";

function isTomatoQuery(raw: string): boolean {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return false;
  if (parseDins(trimmed)) return true;
  try {
    return Boolean(normalizeTomatoHost(trimmed));
  } catch {
    return false;
  }
}

function inviteText(handle: string, phone: string, link: string) {
  const number = phone ? formatPhone(phone) : "the number in the link";
  return `Flying Tomato. Look me up by this number: ${number}. Or by @${handle}. If the app is already installed, open this link and it will search that number: ${link} It is not on Google Play. Android will ask you to allow install from this source. That warning only means Google did not distribute the file.`;
}

export function parseInviteLink(raw: string): { u: string; p: string; n: string; i: string; query: string } | null {
  const found = raw.match(/flyingtomato:\/\/\S+/i);
  if (found) {
    const text = found[0].replace(/[),.;:!?]+$/g, "");
    const parsed = paramsFromTomato(text);
    if (parsed) return parsed;
  }
  const at = raw.match(/@([A-Za-z][A-Za-z0-9_]{0,31})/);
  if (!at) return null;
  return { u: at[1], p: "", n: at[1], i: "", query: `@${at[1]}` };
}

function paramsFromTomato(text: string): { u: string; p: string; n: string; i: string; query: string } | null {
  const q = text.indexOf("?");
  if (q < 0) return null;
  const params = new URLSearchParams(text.slice(q + 1));
  const u = (params.get("u") ?? "").trim();
  if (!u) return null;
  const p = (params.get("p") ?? "").replace(/\D/g, "");
  const n = (params.get("n") ?? "").trim() || u;
  const i = (params.get("i") ?? "").trim();
  return { u, p, n, i, query: p || `@${u}` };
}

function mergeBook(needle: string, rows: PresenceHit[], me: string): PresenceHit[] {
  const digits = needle.replace(/\D/g, "");
  const name = needle.toLowerCase().replace(/^@/, "");
  const local = readBook()
    .filter((card) => {
      const cardPhone = card.phone.replace(/\D/g, "");
      const phoneMatch = digits.length >= 4 && cardPhone.length >= 4 && (cardPhone.includes(digits) || digits.includes(cardPhone));
      const named = name.length > 0 && (card.handle.toLowerCase().includes(name) || card.displayName.toLowerCase().includes(name));
      return phoneMatch || named;
    })
    .map((card) => ({
      address: card.address,
      handle: card.handle,
      displayName: card.displayName,
      phone: card.phone,
      at: Date.now(),
      commitment: keyCommitment(card.xPub, card.kemPub, card.edPub),
    }));
  const merged = [...local, ...rows].filter((row) => row.address !== me);
  const seen = new Set<string>();
  return merged.filter((row) => (seen.has(row.address) ? false : (seen.add(row.address), true)));
}

function nativeBridge() {
  return (window as unknown as { Tomato?: { pickContact?: (body: string) => void; shareText?: (app: string, text: string) => void } }).Tomato;
}

type Hit = {
  address: string;
  name: string;
  handle: string;
  online: boolean;
  blocked: boolean;
  lab: boolean;
};

function rank(query: string, hits: Hit[]): Hit[] {
  const raw = query.trim().toLowerCase();
  const needle = raw.startsWith("@") ? raw.slice(1) : raw;
  const scored = hits
    .map((hit) => {
      const handle = hit.handle.toLowerCase();
      const name = hit.name.toLowerCase();
      const address = hit.address.toLowerCase();
      if (!needle) return { hit, score: hit.lab ? 1 : hit.online ? 4 : 3 };
      let score = 0;
      if (handle === needle || address === needle || address === `${needle}@flyingtomato`) score = 100;
      else if (handle.startsWith(needle) || name.startsWith(needle) || address.startsWith(needle)) score = 80;
      else if (handle.includes(needle) || name.includes(needle) || address.includes(needle)) score = 50;
      if (!score) return null;
      if (hit.online) score += 5;
      if (hit.lab) score -= 10;
      return { hit, score };
    })
    .filter((item): item is { hit: Hit; score: number } => item !== null);
  scored.sort((a, b) => b.score - a.score || a.hit.name.localeCompare(b.hit.name));
  return scored.map((item) => item.hit);
}

export function PeopleSearch() {
  const peers = useFlyingTomato((s) => s.peers);
  const secrets = useFlyingTomato((s) => s.secrets);
  const roster = useFlyingTomato((s) => s.roster);
  const authorize = useFlyingTomato((s) => s.authorize);
  const introduce = useFlyingTomato((s) => s.introduce);
  const setRoster = useFlyingTomato((s) => s.setRoster);
  const pulse = useFlyingTomato((s) => s.pulse);
  const [hidden, setHidden] = useState(() => isPrivate());
  const [helping, setHelping] = useState(() => gossipEnabled());
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<PresenceHit[]>([]);
  const [looking, setLooking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [network, setNetwork] = useState<Summary[]>([]);
  const [netNote, setNetNote] = useState("");
  const [checks, setChecks] = useState<Record<string, string>>({});
  const blocked = useMemo(() => new Set(readBlocked()), [now]);
  const trustedSet = useMemo(() => new Set(peers.filter((peer) => peer.trusted).map((peer) => peer.address)), [peers]);
  const me = secrets ? `${secrets.handle}@flyingtomato` : "";
  const profile = useFlyingTomato((s) => s.profile);
  const mine = profile?.handle ?? "name";
  const phone = (profile?.phone ?? "").replace(/\D/g, "");
  const [b32, setB32] = useState("");
  const link = `flyingtomato://add?u=${encodeURIComponent(mine)}&p=${encodeURIComponent(phone)}&n=${encodeURIComponent(profile?.displayName ?? mine)}${b32 ? `&i=${encodeURIComponent(b32)}` : ""}`;
  const note = inviteText(mine, phone, link);

  useEffect(() => {
    const stop = subscribePresence(() => setNow(Date.now()));
    const id = window.setInterval(() => setNow(Date.now()), 4000);
    return () => {
      stop();
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const read = () => {
      const bridge = (window as unknown as { Tomato?: { i2pStatus?: () => string } }).Tomato;
      if (!bridge?.i2pStatus) return;
      try {
        const status = JSON.parse(bridge.i2pStatus()) as { b32?: string };
        if (status.b32) setB32(status.b32);
      } catch {
        // The router has not answered yet.
      }
    };
    read();
    const id = window.setInterval(read, 3000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const apply = (value: string) => {
      if (value.trim()) setQuery(value.trim());
    };
    try {
      const waiting = sessionStorage.getItem("tomato.search");
      if (waiting) {
        apply(waiting);
        const seen = waiting;
        queueMicrotask(() => {
          try {
            if (sessionStorage.getItem("tomato.search") === seen) sessionStorage.removeItem("tomato.search");
          } catch {
            // sessionStorage can throw in a locked webview
          }
        });
      }
    } catch {
      // sessionStorage unavailable
    }
    const onSearch = (event: Event) => {
      const value = String((event as CustomEvent<string>).detail ?? "");
      apply(value);
      try {
        sessionStorage.removeItem("tomato.search");
      } catch {
        // ignore
      }
    };
    window.addEventListener("tomato-search", onSearch);
    return () => window.removeEventListener("tomato-search", onSearch);
  }, []);

  // Everyone who chose to be listed and is online, from containers over I2P. A private person is never in it.
  useEffect(() => {
    let stop = false;
    const load = () => {
      void onlineRoster()
        .then((rows) => {
          if (stop) return;
          setNetwork(rows.people);
          setNetNote(rows.reached > 0 ? "" : rows.error ?? "");
        })
        .catch(() => undefined);
    };
    load();
    const id = window.setInterval(load, 20_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2 || isTomatoQuery(needle)) {
      setFound([]);
      return;
    }
    setLooking(true);
    const timer = window.setTimeout(() => {
      void searchDirectory(needle)
        .then((rows) => {
          notePhones(rows);
          setFound(mergeBook(needle, rows, me));
        })
        .catch(() => setFound(mergeBook(needle, [], me)))
        .finally(() => setLooking(false));
    }, 350);
    return () => window.clearTimeout(timer);
  }, [query, me]);
  const hits = useMemo(() => {
    const announced = readAnnouncements();
    const byAddress = new Map<string, Hit>();
    for (const card of announced) {
      if (card.address === me) continue;
      if (card.listed === false && !peers.some((peer) => peer.address === card.address)) continue;
      byAddress.set(card.address, {
        address: card.address,
        name: card.displayName,
        handle: card.handle,
        online: isOnline(card.at, now),
        blocked: blocked.has(card.address),
        lab: false,
      });
    }
    for (const person of network) {
      const address = `${person.handle}@flyingtomato`;
      if (address === me) continue;
      const prior = byAddress.get(address);
      byAddress.set(address, {
        address,
        name: prior?.name || person.displayName,
        handle: person.handle,
        online: person.online || prior?.online === true,
        blocked: blocked.has(address),
        lab: false,
      });
    }
    for (const peer of peers) {
      if (peer.address === me || byAddress.has(peer.address)) continue;
      const handle = peer.address.replace(/@flyingtomato$/, "");
      byAddress.set(peer.address, {
        address: peer.address,
        name: peer.name,
        handle,
        online: false,
        blocked: blocked.has(peer.address),
        lab: peer.lab === true,
      });
    }
    return rank(query, [...byAddress.values()]);
  }, [peers, me, now, query, blocked, network]);

  const contacts = useMemo(
    () => hits.filter((hit) => hit.lab || trustedSet.has(hit.address) || roster.includes(hit.address)),
    [hits, trustedSet, roster],
  );

  function toggleRoster(address: string) {
    setRoster(roster.includes(address) ? roster.filter((item) => item !== address) : [...roster, address]);
  }

  return (
    <div className="relative mb-3">
      <OnlineCount />
      <p className="mb-3 text-sm text-fg">
        Your number is {phone ? formatPhone(phone) : "not ready"}. People search that number, or @{mine}.
      </p>
      <p className="mb-3 text-sm text-muted">
        {(() => {
          const mineNow = listingStatus();
          const look = searchStatus();
          if (netNote && !network.length) return `${netNote} Introductions travel only through containers over I2P.`;
          if (mineNow.at && mineNow.reachable === 0) return `You are not published yet. ${mineNow.error ?? ""}`.trim();
          if (look.error && query.trim().length >= 2 && found.length === 0) return look.error;
          return `${network.length} listed ${network.length === 1 ? "person is" : "people are"} online through ${mineNow.reachable || "your"} container${mineNow.reachable === 1 ? "" : "s"}.`;
        })()}
      </p>
      <div className="mb-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="min-h-[44px] rounded-full bg-raised px-4 text-sm text-fg"
          onClick={() => {
            const next = !hidden;
            setHidden(next);
            setPrivate(next);
            pulse();
          }}
        >
          {hidden ? "Private: only your exact @name or number finds you" : "Listed: everyone online can see you"}
        </button>
        <button
          type="button"
          className="min-h-[44px] rounded-full bg-raised px-4 text-sm text-fg"
          onClick={() => {
            const next = !helping;
            setHelping(next);
            setGossipEnabled(next);
          }}
        >
          {helping
            ? "Contacts help: your signed contacts can look people up through you, and you through them"
            : "Contacts help is off: only containers find people"}
        </button>
        <button
          type="button"
          className="min-h-[44px] rounded-full bg-raised px-4 text-sm text-fg"
          onClick={() => {
            const native = nativeBridge();
            if (native?.pickContact) native.pickContact(note);
            else window.location.href = `sms:?body=${encodeURIComponent(note)}`;
          }}
        >
          Invite a contact
        </button>
        <button
          type="button"
          className="min-h-[44px] rounded-full bg-raised px-4 text-sm text-fg"
          onClick={() => {
            const native = nativeBridge();
            if (native?.shareText) native.shareText("whatsapp", note);
            else window.location.href = `https://wa.me/?text=${encodeURIComponent(note)}`;
          }}
        >
          WhatsApp
        </button>
      </div>
      <label className="block">
        <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">People</span>
        <input
          value={query}
          autoCapitalize="none"
          autoCorrect="off"
          placeholder="Name, phone, @name, or box.alice.tomato"
          onChange={(event) => setQuery(event.target.value)}
          className="min-h-12 w-full rounded-xl border border-line bg-bg px-3 text-base text-fg outline-none"
        />
      </label>
      <p className="mt-1 text-xs text-muted">
        {looking ? "Looking on the network." : "An @name only shows who is online. Saying hello is not a key exchange."}
      </p>
      {isTomatoQuery(query) ? <DinsAnswer query={query.trim()} /> : null}
      {query.trim().length >= 2 && !isTomatoQuery(query) ? (
        <ul className="mt-2 grid gap-1">
          {found.length === 0 && !looking ? <li className="text-sm text-muted">Nobody online with that name.</li> : null}
          {found.map((hit) => (
            <li key={hit.address} className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-fg">{hit.displayName}</span>
                <span className="font-mono text-xs text-muted">@{hit.handle}{hit.phone ? ` · ${hit.phone}` : ""}</span>
              </span>
              {checks[hit.address] ? (
                <span className="text-xs text-muted">{checks[hit.address]}</span>
              ) : now - hit.at < DISCOVERY.onlineMs ? (
                <span className="text-xs" style={{ color: "#3dd68c" }}>Online</span>
              ) : (
                <span className="text-xs text-muted">Not seen lately</span>
              )}
              {cardFor(hit.address)?.direct ? (
                <button
                  type="button"
                  aria-label={`Check if ${hit.displayName} is online`}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-raised px-3 text-sm text-clove"
                  onClick={() => {
                    setChecks((prev) => ({ ...prev, [hit.address]: "Asking their phone…" }));
                    void pingAddress(hit.address).then((result) => {
                      const text = { online: "On now", away: "Phone on, signed out", busy: "Busy, try again", unreachable: "No answer", "no-direct": "No direct address" }[result];
                      setChecks((prev) => ({ ...prev, [hit.address]: text }));
                    });
                  }}
                >
                  Check
                </button>
              ) : null}
              <button
                type="button"
                aria-label={`Say hello to ${hit.displayName}`}
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-raised px-3 text-sm text-clove"
                onClick={() => void introduce(hit.address, hit.displayName)}
              >
                Say hello
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <ul className="mt-3 grid max-h-64 gap-1 overflow-auto">
        {contacts.length === 0 ? (
          <li className="px-1 text-sm text-muted">People you already accepted show up here. Bob Example is not a real contact.</li>
        ) : null}
        {contacts.map((hit) => {
          const selected = roster.includes(hit.address);
          return (
            <li key={hit.address} className={`flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 ${selected ? "border-clove bg-raised" : "border-line bg-surface"}`}>
              <span className="min-w-0 flex-1">
                <span className="block text-sm text-fg">{hit.name}</span>
                <span className="font-mono text-xs text-muted">@{hit.handle}</span>
              </span>
              <span className="text-xs" style={{ color: hit.lab ? "#a1a1a6" : hit.blocked ? "#ff4b3a" : hit.online ? "#3dd68c" : "#f5c542" }}>
                {hit.lab ? "Example" : hit.blocked ? "Blocked" : hit.online ? "Online" : "Waiting"}
              </span>
              {hit.lab ? null : (
                <>
                  <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={selected ? `Remove ${hit.name} from circle roster` : `Add ${hit.name} to circle roster`}
                    className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border px-3 text-xs ${
                      selected ? "border-clove bg-bg text-clove" : "border-line bg-bg text-fg"
                    }`}
                    onClick={() => toggleRoster(hit.address)}
                  >
                    {selected ? "In circle" : "+ Circle"}
                  </button>
                  <button
                    type="button"
                    aria-label={hit.blocked ? `Unblock ${hit.name}` : `Block ${hit.name}`}
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full bg-bg px-3 text-xs text-muted"
                    onClick={() => {
                      setBlocked(hit.address, !hit.blocked);
                      setNow(Date.now());
                    }}
                  >
                    {hit.blocked ? "Unblock" : "Block"}
                  </button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

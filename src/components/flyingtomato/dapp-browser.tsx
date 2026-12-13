import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { parseDins } from "@/lib/flyingtomato/names";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { ProviderRpcError } from "@/lib/flyingtomato/eip1193";
import { DinsVisit } from "./names-view";
import { Button, Card } from "./ui";

type Bookmark = {
  title: string;
  url: string;
};

const BOOKMARKS_KEY = "tomato.dapp.bookmarks.v1";

const DEFAULT_BOOKMARKS: Bookmark[] = [
  { title: "Uniswap", url: "https://app.uniswap.org" },
  { title: "Jupiter", url: "https://jup.ag" },
  { title: "Etherscan", url: "https://etherscan.io" },
  { title: "Solscan", url: "https://solscan.io" },
];

function readBookmarks(): Bookmark[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(BOOKMARKS_KEY) || "null") as Bookmark[] | null;
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // fall back to defaults
  }
  return DEFAULT_BOOKMARKS;
}

function saveBookmarks(list: Bookmark[]) {
  try {
    localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(list.slice(0, 32)));
  } catch {
    // ignore storage quota errors
  }
}

function normalizeTomatoInput(raw: string): { kind: "dins"; target: string } | { kind: "https"; target: string } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (parseDins(trimmed)) return { kind: "dins", target: trimmed };
  // Bare .tomato name (e.g. "alice.tomato" or "shop.tomato/items") resolves via DINS over I2P
  if (/^[a-z0-9][a-z0-9.-]*\.tomato(\/.*)?$/i.test(trimmed)) {
    const asDins = `dins://${trimmed}`;
    if (parseDins(asDins)) return { kind: "dins", target: asDins };
  }
  const url = httpsOnly(trimmed);
  if (url) return { kind: "https", target: url };
  return null;
}

export function DappBrowser() {
  const [draft, setDraft] = useState("");
  const [loaded, setLoaded] = useState("");
  const [refused, setRefused] = useState(false);
  const [dins, setDins] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [reloadKey, setReloadKey] = useState(0);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => readBookmarks());
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const toPerson = useCallback((query: string) => {
    try {
      sessionStorage.setItem("tomato.search", query);
    } catch {
      // the People screen still gets the event below
    }
    window.dispatchEvent(new CustomEvent("tomato-search", { detail: query }));
    useFlyingTomato.getState().setView("discover");
  }, []);

  const currentTarget = dins || (loaded && loaded !== "phone" ? loaded : "");
  const isBookmarked = Boolean(currentTarget && bookmarks.some((b) => b.url === currentTarget));

  // Relay postMessage EIP-1193 / Solana requests from sandboxed dApp iframes to Web3Host
  useEffect(() => {
    if (!loaded || loaded === "phone") return;
    let loadedOrigin = "";
    try {
      loadedOrigin = new URL(loaded).origin;
    } catch {
      return;
    }

    const onMessage = (event: MessageEvent) => {
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || event.source !== frameWin) return;
      if (event.origin !== loadedOrigin) return;
      const data = event.data as
        | { type?: string; id?: string; chain?: "eth" | "sol"; method?: string; params?: unknown }
        | null;
      if (!data || data.type !== "tomato-web3-request" || !data.id || typeof data.method !== "string") return;

      const host = (
        window as unknown as {
          flyingTomato?: {
            requestFromOrigin?: (chain: "eth" | "sol", method: string, params: unknown, origin: string) => Promise<unknown>;
          };
        }
      ).flyingTomato;

      const reply = (payload: Record<string, unknown>) => {
        try {
          frameWin.postMessage({ type: "tomato-web3-response", id: data.id, ...payload }, loadedOrigin);
        } catch {
          // frame may have navigated away
        }
      };

      if (!host?.requestFromOrigin) {
        reply({ ok: false, error: { code: 4900, message: "Flying Tomato wallet host is not ready." } });
        return;
      }

      const chain: "eth" | "sol" = data.chain === "sol" ? "sol" : "eth";
      void host
        .requestFromOrigin(chain, data.method, data.params, event.origin)
        .then((result) => reply({ ok: true, result }))
        .catch((err: unknown) => {
          const code =
            err instanceof ProviderRpcError
              ? err.code
              : err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "number"
                ? (err as { code: number }).code
                : 4001;
          const message = err instanceof Error && err.message ? err.message : "Rejected.";
          reply({ ok: false, error: { code, message } });
        });
    };

    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [loaded]);

  function navigateTo(raw: string, pushHistory = true) {
    const resolved = normalizeTomatoInput(raw);
    if (!resolved) {
      setRefused(true);
      return;
    }
    setRefused(false);
    setDraft(resolved.target);

    if (pushHistory) {
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIdx + 1);
        if (sliced[sliced.length - 1] === resolved.target) return sliced;
        const next = [...sliced, resolved.target];
        setHistoryIdx(next.length - 1);
        return next;
      });
    }

    if (resolved.kind === "dins") {
      // A dins/.tomato name resolves through this phone's own containers over I2P, never through a web request.
      setLoaded("");
      setDins(resolved.target);
      return;
    }

    setDins("");
    const bridge = (window as unknown as { Tomato?: { openSite?: (url: string) => void } }).Tomato;
    if (bridge?.openSite) {
      bridge.openSite(resolved.target);
      setLoaded("phone");
      return;
    }
    setLoaded(resolved.target);
  }

  function open(event: FormEvent) {
    event.preventDefault();
    navigateTo(draft, true);
  }

  function goBack() {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    navigateTo(history[nextIdx]!, false);
  }

  function goForward() {
    if (historyIdx >= history.length - 1) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    navigateTo(history[nextIdx]!, false);
  }

  function reload() {
    if (loaded && loaded !== "phone") {
      setReloadKey((k) => k + 1);
    } else if (dins) {
      const target = dins;
      setDins("");
      queueMicrotask(() => setDins(target));
    }
  }

  function toggleBookmark() {
    if (!currentTarget) return;
    setBookmarks((prev) => {
      const exists = prev.some((b) => b.url === currentTarget);
      let next: Bookmark[];
      if (exists) {
        next = prev.filter((b) => b.url !== currentTarget);
      } else {
        let title = currentTarget;
        try {
          title = currentTarget.startsWith("dins://") ? currentTarget.slice(7) : new URL(currentTarget).hostname.replace(/^www\./, "");
        } catch {
          // keep raw label
        }
        next = [{ title, url: currentTarget }, ...prev];
      }
      saveBookmarks(next);
      return next;
    });
  }

  return (
    <div className="grid gap-3">
      <Card>
        <h1 className="text-xl text-fg">Browser</h1>
        <p className="mt-1 text-sm text-muted">
          A site opened from this phone can ask to connect, sign, or pay. Nothing is signed until you tap Approve. Press back to leave the site.
        </p>
        <form onSubmit={open} className="mt-3 flex items-center gap-2">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            type="text"
            inputMode="url"
            enterKeyHint="go"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https:// or name.tomato"
            aria-label="URL"
            className="min-h-12 min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-base text-fg outline-none"
          />
          <Button type="submit">Go</Button>
        </form>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={historyIdx <= 0}
            onClick={goBack}
            className="min-h-9 rounded-full bg-raised px-3 text-xs text-fg disabled:opacity-40"
          >
            Back
          </button>
          <button
            type="button"
            disabled={historyIdx < 0 || historyIdx >= history.length - 1}
            onClick={goForward}
            className="min-h-9 rounded-full bg-raised px-3 text-xs text-fg disabled:opacity-40"
          >
            Forward
          </button>
          <button
            type="button"
            disabled={!currentTarget}
            onClick={reload}
            className="min-h-9 rounded-full bg-raised px-3 text-xs text-fg disabled:opacity-40"
          >
            Reload
          </button>
          <button
            type="button"
            disabled={!currentTarget}
            onClick={toggleBookmark}
            className="min-h-9 rounded-full bg-raised px-3 text-xs text-fg disabled:opacity-40"
          >
            {isBookmarked ? "Remove bookmark" : "Bookmark"}
          </button>
          {currentTarget ? (
            <button
              type="button"
              onClick={() => {
                setLoaded("");
                setDins("");
                setDraft("");
              }}
              className="min-h-9 rounded-full bg-raised px-3 text-xs text-muted"
            >
              Close
            </button>
          ) : null}
        </div>
        {bookmarks.length > 0 ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {bookmarks.map((item) => (
              <button
                key={item.url}
                type="button"
                onClick={() => navigateTo(item.url, true)}
                className="rounded-full border border-line bg-bg px-3 py-1 text-xs text-fg hover:bg-raised"
              >
                {item.title}
              </button>
            ))}
          </div>
        ) : null}
        {refused ? <p className="mt-2 text-sm text-clay">Only https sites and .tomato / dins:// addresses open here.</p> : null}
      </Card>
      {dins ? (
        <Card>
          <DinsVisit address={dins} onPerson={toPerson} />
        </Card>
      ) : null}
      {loaded && loaded !== "phone" ? (
        <iframe
          key={`${loaded}-${reloadKey}`}
          ref={iframeRef}
          title="Site"
          src={loaded}
          sandbox="allow-scripts allow-forms allow-same-origin"
          className="h-[70dvh] w-full rounded-2xl border border-line bg-bg"
        />
      ) : null}
    </div>
  );
}

function httpsOnly(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !url.hostname) return null;
  return url.href;
}

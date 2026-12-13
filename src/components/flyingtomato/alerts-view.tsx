import { useEffect, useState } from "react";
import { askNotify, dropParty, keepAwake, pickRingtone, ping, previewRing, readParties, readPrefs, ring, silence, writePrefs, type AlertPrefs, type Party } from "@/lib/flyingtomato/alerts";
import { legacyClearnet, networkNotice } from "@/lib/flyingtomato/directory";
import { unlink } from "@/lib/flyingtomato/external-wallets";
import { Button, Card } from "./ui";

const ROWS: { key: keyof AlertPrefs; label: string }[] = [
  { key: "pay", label: "Payments" },
  { key: "people", label: "People you know come back" },
  { key: "market", label: "Marketplace" },
  { key: "forum", label: "Forum" },
  { key: "calls", label: "Calls and the ring" },
];

function when(at: number) {
  return new Date(at).toLocaleString();
}

export function AlertsView() {
  const [prefs, setPrefs] = useState<AlertPrefs>(readPrefs);
  const [parties, setParties] = useState<Party[]>(readParties);

  function save(next: AlertPrefs) {
    writePrefs(next);
    setPrefs(next);
    if (next.on) askNotify();
    keepAwake(next.on && next.background);
    try {
      window.dispatchEvent(new Event("tomato-alerts-prefs"));
    } catch {
      // outside a browser window
    }
  }

  const relayPaused = !legacyClearnet();
  const pauseText = networkNotice();

  return (
    <div className="grid gap-3">
      {relayPaused || pauseText ? (
        <Card className="border border-line bg-raised">
          <p className="text-xs text-muted">
            {pauseText || "Forum and marketplace alerts pause while the legacy clearnet relay is closed. People, payment, and call alerts stay active."}
          </p>
        </Card>
      ) : null}
      <Card>
        <h1 className="text-xl text-fg">Alerts</h1>
        <p className="mt-1 text-sm text-muted">Off until you turn them on. This phone asks before it shows anything.</p>
        <div className="mt-3 flex justify-center">
          <Button variant={prefs.on ? "primary" : "quiet"} onClick={() => save({ ...prefs, on: !prefs.on })}>
            {prefs.on ? "Alerts on" : "Turn alerts on"}
          </Button>
        </div>
      </Card>
      <Card>
        <p className="text-sm text-fg">Keep listening when this app is in the background.</p>
        <p className="mt-1 text-sm text-muted">Android shows a small line that Flying Tomato is listening. Turn it off here any time.</p>
        <div className="mt-3 flex justify-center">
          <Button
            variant={prefs.background ? "primary" : "quiet"}
            onClick={() => save({ ...prefs, on: prefs.on || !prefs.background, background: !prefs.background })}
          >
            {prefs.background ? "Background on" : "Allow background"}
          </Button>
        </div>
      </Card>
      <Card>
        {ROWS.map((row) => (
          <button
            key={row.key}
            type="button"
            className="flex min-h-11 w-full items-center justify-between gap-3 text-left text-sm text-fg"
            onClick={() => save({ ...prefs, [row.key]: !prefs[row.key] })}
          >
            <span>{row.label}</span>
            <span className="text-muted">{prefs[row.key] ? "On" : "Off"}</span>
          </button>
        ))}
      </Card>
      <Card>
        <p className="text-sm text-fg">Ring</p>
        <p className="mt-1 text-sm text-muted">The phone ring plays for a call. You can use your own sound.</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <Button variant="quiet" onClick={() => previewRing()}>
            Play
          </Button>
          <Button variant="quiet" onClick={() => silence()}>
            Stop
          </Button>
          <Button variant="quiet" onClick={() => pickRingtone()}>
            Use my sound
          </Button>
        </div>
      </Card>
      <Card>
        <p className="text-sm text-fg">Third parties</p>
        <p className="mt-1 text-sm text-muted">Each one shows when you allowed it. Remove closes that connection.</p>
        {parties.length === 0 ? <p className="mt-3 text-sm text-muted">None connected.</p> : null}
        <div className="mt-3 grid gap-3">
          {parties.map((party) => (
            <div key={party.id} className="grid gap-1">
              <p className="text-sm text-fg">{party.name}</p>
              <p className="break-all text-xs text-muted">{party.address}</p>
              <p className="text-xs text-muted">Allowed {when(party.at)}</p>
              <div>
                <Button
                  variant="quiet"
                  onClick={() => {
                    if (party.kind === "phantom" || party.kind === "metamask") unlink(party.kind);
                    dropParty(party.id);
                    setParties(readParties());
                  }}
                >
                  Remove
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

export function AlertWatch() {
  const [prefs, setPrefs] = useState<AlertPrefs>(readPrefs);
  useEffect(() => {
    const sync = () => setPrefs(readPrefs());
    window.addEventListener("tomato-alerts-prefs", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("tomato-alerts-prefs", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  useEffect(() => {
    let stop = false;
    const seen = new Map<string, number>();
    const lines = new Set<string>();
    const shops = new Set<string>();
    const rooms = new Set<string>();
    let primed = false;
    let sol: bigint | null = null;
    let eth: bigint | null = null;
    const look = async () => {
      const now = readPrefs();
      if (!now.on || stop) return;
      const { readAnnouncements, ONLINE_MS } = await import("@/lib/flyingtomato/presence");
      const { readBook } = await import("@/lib/flyingtomato/phonebook");
      const book = new Set(readBook().map((card) => card.address));
      const known = new Set(readParties().map((party) => party.address));
      for (const card of readAnnouncements()) {
        const before = seen.get(card.address);
        const fresh = Date.now() - card.at < ONLINE_MS;
        if (before !== undefined && Date.now() - before >= ONLINE_MS && fresh && (book.has(card.address) || known.has(card.address))) {
          ping("people", "Someone is back", `${card.displayName || card.handle} is on the network again.`);
        }
        if (fresh) seen.set(card.address, card.at);
      }
      if (legacyClearnet()) {
        try {
          const { pullLive, pullLines, pullMarket } = await import("@/lib/flyingtomato/directory");
          const live = await pullLive();
          for (const room of live) {
            const talk = await pullLines(room.id);
            if (!rooms.has(room.id)) {
              rooms.add(room.id);
              for (const line of talk) lines.add(line.id);
              continue;
            }
            for (const line of talk) {
              if (lines.has(line.id)) continue;
              lines.add(line.id);
              if (primed) ping("forum", "Forum", `${line.from} is in ${room.title || "a thread"}.`);
            }
          }
          const market = await pullMarket();
          for (const shop of market) {
            if (shops.has(shop.id)) continue;
            shops.add(shop.id);
            if (primed) ping("market", "Marketplace", `${shop.host} updated ${shop.title || "a shop"}.`);
          }
          primed = true;
        } catch {
          // The network can be quiet. The next look tries again.
        }
      }
      try {
        const { readBalance } = await import("@/lib/flyingtomato/wallets");
        const { useFlyingTomato } = await import("@/lib/flyingtomato/store");
        const wallets = useFlyingTomato.getState().listWallets();
        const solWallet = wallets.find((item) => item.chain === "sol");
        const ethWallet = wallets.find((item) => item.chain === "eth");
        if (solWallet) {
          const got = await readBalance("sol", solWallet.address);
          if (sol !== null && got.units > sol) ping("pay", "Payment received", `Solana is now ${got.text}.`);
          sol = got.units;
        }
        if (ethWallet) {
          const got = await readBalance("eth", ethWallet.address);
          if (eth !== null && got.units > eth) ping("pay", "Payment received", `Ethereum is now ${got.text}.`);
          eth = got.units;
        }
      } catch {
        // A balance read can fail. It does not turn alerts off.
      }
    };
    void look();
    const id = window.setInterval(() => void look(), 25000);
    let hang = () => {};
    void Promise.all([
      import("@/lib/flyingtomato/callbus"),
      import("@/lib/flyingtomato/store"),
    ]).then(([{ subscribeCall }, { useFlyingTomato }]) => {
      if (stop) return;
      hang = subscribeCall((message) => {
        const secrets = useFlyingTomato.getState().secrets;
        const me = secrets ? `${secrets.handle}@flyingtomato` : "";
        if (!me) return;
        if (message.kind === "answer" || message.kind === "hangup" || message.kind === "decline") {
          if (message.to === me || message.from === me) silence();
          return;
        }
        if (message.kind !== "offer") return;
        if (message.from === me || message.to !== me) return;
        ping("calls", "Call", `${message.fromName} is calling.`);
        ring();
      });
    });
    return () => {
      stop = true;
      window.clearInterval(id);
      hang();
    };
  }, [prefs.on]);
  return null;
}

import { useState } from "react";
import { corruptLayer, selfTest, walkGarlic, wrapGarlic } from "@/lib/flyingtomato/crypto";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import type { GarlicWalk, Relay } from "@/lib/flyingtomato/types";
import { Button, Card, Area } from "./ui";

export function RouteLab() {
  const relays = useFlyingTomato((s) => s.relays);
  const [order, setOrder] = useState<string[]>(relays.slice(0, 3).map((relay) => relay.id));
  const [payload, setPayload] = useState("The root does not ride inside this envelope.");
  const [walk, setWalk] = useState<GarlicWalk | null>(null);
  const [error, setError] = useState("");
  const [checks, setChecks] = useState<string[]>([]);

  function path(): Relay[] {
    return order.map((id) => relays.find((relay) => relay.id === id)).filter((relay): relay is Relay => Boolean(relay));
  }

  function move(index: number, direction: -1 | 1) {
    const next = [...order];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    const swap = next[index];
    next[index] = next[target] ?? next[index];
    next[target] = swap;
    setOrder(next);
  }

  function toggle(id: string) {
    setOrder((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
    setWalk(null);
  }

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="font-display text-3xl text-fg">Garlic circuit</h1>
        <p className="mt-1 text-sm text-muted">
          Each hop is a real X25519 and AES-256-GCM layer. This device holds the lab relay keys so the peel can be
          shown. A real relay would hold only its own key. Layering is not anonymity.
        </p>
      </div>
      <Card>
        <Area label="Payload" value={payload} onChange={(event) => setPayload(event.target.value)} />
        <ul className="mt-4 grid gap-2">
          {relays.map((relay) => {
            const index = order.indexOf(relay.id);
            const on = index >= 0;
            return (
              <li key={relay.id} className="flex items-center gap-2 rounded-xl border border-line bg-bg px-3 py-2">
                <input type="checkbox" className="size-5 accent-clove" checked={on} onChange={() => toggle(relay.id)} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm text-fg">{relay.name}</p>
                  <p className="text-xs text-muted">{relay.region}</p>
                </div>
                {on ? (
                  <span className="flex gap-1">
                    <Button
                      variant="quiet"
                      aria-label={`Move ${relay.name} up`}
                      className="min-h-[44px] min-w-[44px] px-3"
                      onClick={() => move(index, -1)}
                    >
                      Up
                    </Button>
                    <Button
                      variant="quiet"
                      aria-label={`Move ${relay.name} down`}
                      className="min-h-[44px] min-w-[44px] px-3"
                      onClick={() => move(index, 1)}
                    >
                      Down
                    </Button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            onClick={() => {
              setError("");
              try {
                const chosen = path();
                setWalk(walkGarlic(wrapGarlic(payload, chosen), chosen));
              } catch (err) {
                setWalk(null);
                setError(err instanceof Error ? err.message : "The circuit failed.");
              }
            }}
          >
            Seal and peel
          </Button>
          <Button
            variant="quiet"
            onClick={() => {
              setError("");
              try {
                const chosen = path();
                const layer = corruptLayer(wrapGarlic(payload, chosen));
                setWalk(walkGarlic(layer, chosen));
              } catch (err) {
                setWalk(null);
                setError(err instanceof Error ? err.message : "The circuit failed.");
              }
            }}
          >
            Flip a ciphertext byte
          </Button>
          <Button
            variant="quiet"
            onClick={() => {
              try {
                setChecks(selfTest());
                setError("");
              } catch (err) {
                setChecks([]);
                setError(err instanceof Error ? err.message : "The engine check failed.");
              }
            }}
          >
            Run engine check
          </Button>
        </div>
        {error ? <p className="mt-3 text-sm text-clay">{error}</p> : null}
      </Card>
      {walk ? (
        <ol className="grid gap-3">
          {walk.hops.map((hop, index) => (
            <li key={`${hop.relayId}-${index}`}>
              <Card>
                <p className="text-xs text-muted uppercase">Hop {index + 1}</p>
                <h2 className="font-display text-2xl text-fg">{hop.relayName}</h2>
                <dl className="mt-3 grid gap-2 text-sm">
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Learned next</dt>
                    <dd className="font-mono text-fg">{hop.learnedNext}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Ciphertext</dt>
                    <dd className="font-mono text-fg">{hop.ciphertextBytes} bytes</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-muted">Saw plaintext</dt>
                    <dd className="text-fg">{hop.sawPlaintext ? "yes" : "no"}</dd>
                  </div>
                </dl>
              </Card>
            </li>
          ))}
          <li>
            <Card>
              <p className="text-xs text-muted uppercase">Recipient</p>
              <p className="mt-2 text-sm text-fg">{walk.plaintext}</p>
            </Card>
          </li>
        </ol>
      ) : null}
      {checks.length > 0 ? (
        <Card>
          <p className="text-xs tracking-wide text-muted uppercase">Engine check</p>
          <ul className="mt-2 grid gap-2 text-sm text-fg">
            {checks.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

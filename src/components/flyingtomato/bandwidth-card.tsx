import { useState } from "react";
import { applyClass, bandwidthStatus, CLASS_KBPS, type BandClass } from "@/lib/flyingtomato/bandwidth";
import { probeContainer } from "@/lib/flyingtomato/relay";
import { homeSeeds } from "@/lib/flyingtomato/seeds";
import { ask } from "@/lib/flyingtomato/transport";
import { Button, Card } from "./ui";

type Slots = { slots: number; used: number; free: number; calls: number; uploadKbps: number; measured: "default" | "probe" | "operator" };

const CLASS_WORDS: Record<BandClass, string> = {
  L: "L, up to 32 KB/s",
  O: "O, up to 256 KB/s",
  P: "P, up to 2 MB/s",
};

function routerClass(): string {
  try {
    const native = (window as unknown as { Tomato?: { i2pStatus?: () => string } }).Tomato;
    const raw = native?.i2pStatus ? (JSON.parse(native.i2pStatus()) as { bandwidth?: string }) : null;
    return raw?.bandwidth ?? "";
  } catch {
    return "";
  }
}

/** The Node screen's view of this phone's measured link, its router class, and the call slots on its containers. */
export function BandwidthCard() {
  const [band, setBand] = useState(() => bandwidthStatus());
  const [running, setRunning] = useState(() => routerClass());
  const [slots, setSlots] = useState<{ dest: string; relay?: Slots; error?: string }[]>([]);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const homes = homeSeeds();

  async function refresh() {
    setBusy(true);
    const rows = await Promise.all(
      homes.map(async (dest) => {
        try {
          const health = (await ask(dest, "GET", "/v1/health", {}, { retries: 0, timeoutMs: 60_000 })) as { relay?: Slots };
          return health.relay ? { dest, relay: health.relay } : { dest, error: "This container is older and does not relay calls." };
        } catch (err) {
          return { dest, error: err instanceof Error ? err.message : "The container did not answer." };
        }
      }),
    );
    setSlots(rows);
    setBusy(false);
  }

  async function measure() {
    const dest = homes[0];
    if (!dest) {
      setNote("Add a container first. A measurement runs against it, over I2P.");
      return;
    }
    setBusy(true);
    setNote("Measuring. This sends about half a megabyte each way through I2P.");
    try {
      const out = await probeContainer(dest);
      const answer = applyClass();
      setNote(
        `Your container sends to this phone at ${out.downKbps} kbit/s and this phone sends at ${out.upKbps} kbit/s, with a ${out.rttMs} ms round trip.` +
          (answer === "changed" ? " The router is restarting with its new class." : ""),
      );
    } catch (err) {
      setNote(err instanceof Error ? err.message : "The measurement did not finish.");
    }
    setBand(bandwidthStatus());
    setRunning(routerClass());
    setBusy(false);
    void refresh();
  }

  return (
    <Card>
      <h2 className="text-base text-fg">Bandwidth and calls</h2>
      <p className="mt-1 text-sm text-muted">
        This phone measures what its link really carries, from files it sends and receives and from measurements against your container, and sets its I2P router's class from that. It carries traffic only for your own contacts, never for strangers on I2P.
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted">Router class</dt>
        <dd className="text-fg">
          {CLASS_WORDS[(running || band.cls) as BandClass] ?? band.cls}
          {running && running !== band.cls ? ` (changing to ${band.cls})` : ""}
        </dd>
        <dt className="text-muted">Upload</dt>
        <dd className="text-fg">{band.upSamples ? `${band.upKbps} kbit/s, ${band.upSamples} measurements` : "Not measured yet"}</dd>
        <dt className="text-muted">Download</dt>
        <dd className="text-fg">{band.downKbps ? `${band.downKbps} kbit/s` : "Not measured yet"}</dd>
        <dt className="text-muted">Round trip</dt>
        <dd className="text-fg">{band.rttSamples ? `${band.rttMs} ms` : "Not measured yet"}</dd>
      </dl>
      {band.upSamples < 3 ? (
        <p className="mt-2 text-sm text-muted">
          The class stays at L until three uploads have been measured. O needs about {Math.round((CLASS_KBPS.O * 1.2) / 1000)} Mbit/s up, P about {Math.round((CLASS_KBPS.P * 1.2) / 1000)} Mbit/s.
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => void measure()}>
          Measure with my container
        </Button>
        <Button variant="quiet" disabled={busy || homes.length === 0} onClick={() => void refresh()}>
          Show call slots
        </Button>
      </div>
      {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
      {slots.length > 0 ? (
        <ul className="mt-3 grid gap-1 text-sm">
          {slots.map((row, i) => (
            <li key={row.dest} className="text-fg">
              Container {i + 1}:{" "}
              {row.relay
                ? `${row.relay.used} of ${row.relay.slots} call slots in use, ${row.relay.free} free` +
                  (row.relay.measured === "default" ? " (upload not measured yet, so 15 slots)" : ` (upload ${row.relay.uploadKbps} kbit/s)`)
                : row.error}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-sm text-muted">
        A relayed call takes about 100 kbit/s of the container's upload. When every slot is taken, new calls are refused and running calls keep their quality. Calls over I2P arrive about half a second to a second and a half late; real-time gaming does not work over garlic routing.
      </p>
    </Card>
  );
}

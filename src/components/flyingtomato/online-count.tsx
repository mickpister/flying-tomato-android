import { useEffect, useState } from "react";
import { onlineCount, type Online } from "@/lib/flyingtomato/fullnode";
import { readSeeds } from "@/lib/flyingtomato/seeds";

/**
 * How many people are online on the network right now: listed people by @name, private phones only as a number.
 * Asked of this phone's containers over I2P; with none, it says so and nothing else changes.
 */
export function OnlineCount() {
  const [row, setRow] = useState<Online | null>(null);
  const [note, setNote] = useState("");

  useEffect(() => {
    let stop = false;
    const load = async () => {
      const dests = readSeeds().map((s) => s.dest);
      if (!dests.length) {
        setNote("Add a container on the Node screen to see how many people are online on the network.");
        return;
      }
      for (const dest of dests.slice(0, 3)) {
        try {
          const got = await onlineCount(dest);
          if (stop) return;
          setRow(got);
          setNote("");
          return;
        } catch (err) {
          if (!stop) setNote(err instanceof Error ? err.message : "No container answered.");
        }
      }
    };
    void load();
    const id = window.setInterval(() => void load(), 30_000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, []);

  if (!row) return note ? <p className="mb-3 text-sm text-muted">{note}</p> : null;
  const shown = row.listed.slice(0, 12);
  return (
    <div className="mb-3 rounded-2xl bg-surface p-3 text-sm text-fg">
      <p>
        {row.total} online on the network{row.containers > 1 ? `, across ${row.containers} containers` : ""}.
      </p>
      {shown.length ? (
        <p className="mt-1 text-muted">
          {shown.join(" ")}
          {row.listed.length > shown.length ? ` and ${row.listed.length - shown.length} more` : ""}
        </p>
      ) : null}
      {row.anonymous ? <p className="mt-1 text-muted">{row.anonymous} private {row.anonymous === 1 ? "phone" : "phones"}, counted but never named.</p> : null}
    </div>
  );
}

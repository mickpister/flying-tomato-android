import { useEffect, useState } from "react";
import { directEnabled, directStatus, setDirectEnabled, type DirectStatus } from "@/lib/flyingtomato/direct";
import { keepRead, keepWrite } from "@/lib/flyingtomato/keep";
import { inboxSize } from "@/lib/flyingtomato/notes";
import { I2P_INDEX_KEY, anchorFromPhrase, useFlyingTomato } from "@/lib/flyingtomato/store";
import { Button, Card } from "./ui";

/** Phone-to-phone reach: what the router reports, whether the address comes from the recovery phrase, and a switch. */
export function DirectCard() {
  const secrets = useFlyingTomato((s) => s.secrets);
  const [status, setStatus] = useState<DirectStatus | null>(() => directStatus());
  const [on, setOn] = useState(() => directEnabled());
  const [held, setHeld] = useState(() => inboxSize());
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    const id = window.setInterval(() => {
      setStatus(directStatus());
      setHeld(inboxSize());
    }, 3000);
    return () => window.clearInterval(id);
  }, []);

  const line = (() => {
    if (!status) return "This build has no I2P router, so it can only reach people through a container.";
    if (status.error) return status.error;
    if (!status.b32) return "The router is starting. Building I2P tunnels can take a few minutes.";
    return `Listening at ${status.b32.slice(0, 12)}…${status.b32.slice(-12)} with ${status.acceptors} open slots.`;
  })();

  return (
    <Card>
      <h2 className="text-base text-fg">Phone to phone</h2>
      <p className="mt-1 text-sm text-muted">
        This phone runs its own I2P router. Anyone holding your card or your invite link can reach it directly, with no container in between. A container only holds notes for you while this phone is off.
      </p>
      <p className="mt-2 text-sm text-fg">{line}</p>
      {status?.b32 ? (
        <p className="mt-1 text-sm text-muted">
          {status.anchored
            ? "This address comes from your recovery phrase, so restoring the 24 words brings it back."
            : status.anchorError || "This address was made on this phone. Open your account to move it onto your recovery phrase."}
        </p>
      ) : null}
      {held > 0 ? <p className="mt-1 text-sm text-muted">{held} sealed {held === 1 ? "item is" : "items are"} waiting to be read.</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant={on ? "quiet" : undefined}
          onClick={() => {
            setDirectEnabled(!on);
            setOn(!on);
            setNote(on ? "Direct reach is off. Your card no longer carries this phone's address." : "Direct reach is on.");
          }}
        >
          {on ? "Turn direct reach off" : "Turn direct reach on"}
        </Button>
        {secrets && status ? (
          <Button
            variant="quiet"
            onClick={() => {
              if (!confirm) {
                setConfirm(true);
                setNote("A new address stops the old one from answering. Contacts learn the new one the next time your card reaches them. Press again to go ahead.");
                return;
              }
              setConfirm(false);
              const next = keepRead<number>(I2P_INDEX_KEY, 0, (v): v is number => Number.isInteger(v)) + 1;
              keepWrite(I2P_INDEX_KEY, next);
              const result = anchorFromPhrase(secrets);
              setNote(result === "changed" ? "New address made from your recovery phrase. The router is rebuilding its tunnels." : `The router did not take the new address (${result}).`);
            }}
          >
            {confirm ? "Yes, make a new address" : "New address"}
          </Button>
        ) : null}
      </div>
      {note ? <p className="mt-2 text-sm text-muted">{note}</p> : null}
    </Card>
  );
}

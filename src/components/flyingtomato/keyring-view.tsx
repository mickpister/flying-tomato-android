import { useState } from "react";
import { entries, keyringOpen, type Entry } from "@/lib/flyingtomato/keyring";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { Button, Card } from "./ui";

const short = (sig: string | undefined) => (sig ? `${sig.slice(0, 8)}…${sig.slice(-8)}` : "");

/** Everyone this phone signed, with both signatures, and a way to withdraw this phone's. */
export function KeyringView() {
  const revokeContact = useFlyingTomato((s) => s.revokeContact);
  const [, setTick] = useState(0);
  const [asking, setAsking] = useState("");
  if (!keyringOpen()) {
    return (
      <Card>
        <h2 className="text-base text-fg">Signed contacts</h2>
        <p className="mt-1 text-sm text-muted">Open your account to see the contacts you signed.</p>
      </Card>
    );
  }
  const rows: Entry[] = entries().sort((a, b) => a.address.localeCompare(b.address));
  return (
    <Card>
      <h2 className="text-base text-fg">Signed contacts</h2>
      <p className="mt-1 text-sm text-muted">
        Each contact you accepted holds your signature over their keys, and you hold theirs over yours. This list is sealed on this phone with your recovery phrase.
      </p>
      {rows.length === 0 ? <p className="mt-2 text-sm text-muted">Nobody yet. Accept a hello to sign someone's keys.</p> : null}
      <ul className="mt-2 grid gap-2">
        {rows.map((row) => (
          <li key={row.address} className="rounded-2xl border border-line px-3 py-2 text-sm">
            <p className="text-fg">@{row.handle}</p>
            <p className="text-xs text-muted">
              {row.received ? "Keys signed by both of you" : "Waiting for their signature. This phone sends yours again every ten minutes."}
            </p>
            <p className="mt-1 break-all font-mono text-[11px] text-muted">You signed: {short(row.issued.sig)}</p>
            {row.received ? <p className="break-all font-mono text-[11px] text-muted">They signed: {short(row.received.sig)}</p> : null}
            {asking === row.address ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="text-xs text-fg">Withdraw your signature? They are told, and calls and files with them close.</span>
                <Button
                  variant="danger"
                  onClick={() =>
                    void revokeContact(row.address).then(() => {
                      setAsking("");
                      setTick((n) => n + 1);
                    })
                  }
                >
                  Withdraw
                </Button>
                <Button variant="quiet" onClick={() => setAsking("")}>
                  Keep
                </Button>
              </div>
            ) : (
              <div className="mt-2">
                <Button variant="quiet" onClick={() => setAsking(row.address)}>
                  Withdraw signature
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

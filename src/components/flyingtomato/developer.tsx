import { useEffect, useState } from "react";
import { certUsable } from "@/lib/flyingtomato/crypto";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { auditContracts } from "@/lib/flyingtomato/uniswap";
import { Button, Card, clock } from "./ui";

const INVITE =
  "Join me on Flying Tomato. It is not on Google Play. Android will ask you to allow install from this source. That warning only means Google did not distribute the file.";

type Bridge = {
  saveAsset?: (asset: string, name: string) => void;
  pickContact?: () => void;
  shareText?: (app: string, text: string) => void;
  bioUnlock?: () => void;
};

function bridge(): Bridge | undefined {
  return (window as unknown as { Tomato?: Bridge }).Tomato;
}

export function Developer() {
  const certs = useFlyingTomato((s) => s.certs);
  const profile = useFlyingTomato((s) => s.profile);
  const rotateDevice = useFlyingTomato((s) => s.rotateDevice);
  const revokeCert = useFlyingTomato((s) => s.revokeCert);
  const [open, setOpen] = useState(false);
  const [audit, setAudit] = useState("");
  const [tunnel, setTunnel] = useState("");
  const [showTunnel, setShowTunnel] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [router, setRouter] = useState("");

  const root = certs.find((cert) => cert.purpose === "root");
  const endpoints = certs.filter((cert) => cert.purpose === "endpoint");

  useEffect(() => {
    if (!open) return;
    const read = () => {
      const native = (window as unknown as { Tomato?: { i2pStatus?: () => string } }).Tomato;
      if (!native?.i2pStatus) return;
      try {
        const status = JSON.parse(native.i2pStatus()) as { b32?: string; error?: string };
        setRouter(status.b32 || status.error || "Waiting for others to join the network.");
      } catch {
        setRouter("Waiting for others to join the network.");
      }
    };
    read();
    const id = window.setInterval(read, 3000);
    return () => window.clearInterval(id);
  }, [open]);

  return (
    <Card>
      {!open ? (
        <Button className="w-full" onClick={() => setOpen(true)}>
          Developer options
        </Button>
      ) : (
        <div className="grid gap-3">
          <h2 className="text-lg text-fg">Developer options</h2>
          <Button
            variant="quiet"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              setAudit("");
              void auditContracts()
                .then((text) => setAudit(text))
                .catch((err) => setAudit(err instanceof Error ? err.message : "The contracts did not match."))
                .finally(() => setBusy(false));
            }}
          >
            Check Uniswap contracts
          </Button>
          {audit ? <p className="text-xs text-muted">{audit}</p> : null}
          {router ? <p className="text-xs text-muted">{router}</p> : null}
          {profile ? <p className="font-mono text-xs text-muted">{profile.address}</p> : null}
          {root ? (
            <div>
              <p className="text-sm text-fg">RSA-4096 certificate</p>
              <p className="mt-1 font-mono text-xs text-muted">
                {root.publicKeyAlg} · {root.keyUsage.join(", ")} · {root.status}
              </p>
              <p className="text-xs text-muted">
                {clock(root.notBefore)} to {clock(root.notAfter)}
              </p>
              <p className="mt-1 text-xs text-muted">Public certificate only. Private keys are not shown.</p>
            </div>
          ) : null}
          {endpoints.map((cert) => (
            <div key={cert.serial}>
              <p className="text-sm text-fg">
                {cert.device} · {cert.status}
                {certUsable(cert) ? "" : " · not usable"}
              </p>
              <p className="font-mono text-xs break-all text-muted">{cert.serial}</p>
            </div>
          ))}
          <div className="grid gap-1.5">
            <p className="text-xs text-muted">
              Enter the certificate passphrase shown or chosen during account setup to issue a replacement device cert or revoke an active one.
            </p>
            <div className="flex items-center gap-2">
              <input
                value={tunnel}
                type={showTunnel ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                placeholder="Certificate passphrase (from account setup)"
                onChange={(event) => {
                  setTunnel(event.target.value);
                  setError("");
                }}
                className="min-h-12 min-w-0 flex-1 rounded-full border border-line bg-bg px-4 text-fg"
              />
              <button
                type="button"
                aria-label={showTunnel ? "Hide certificate passphrase" : "Show certificate passphrase"}
                aria-pressed={showTunnel}
                onClick={() => setShowTunnel((visible) => !visible)}
                className="min-h-[44px] min-w-[44px] shrink-0 rounded-full border border-line bg-raised px-3 text-xs text-fg"
              >
                {showTunnel ? "Hide" : "Show"}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="quiet"
              disabled={busy || !tunnel.trim()}
              onClick={() => {
                setBusy(true);
                setError("");
                setNote("");
                void rotateDevice(tunnel.trim(), "Replacement handset")
                  .then(() => {
                    setTunnel("");
                    setNote("Issued replacement device certificate.");
                  })
                  .catch((err) => setError(err instanceof Error ? err.message : "Refused."))
                  .finally(() => setBusy(false));
              }}
            >
              Issue replacement
            </Button>
            {endpoints
              .filter((cert) => cert.status === "active")
              .map((cert) => (
                <Button
                  key={cert.serial}
                  variant="danger"
                  disabled={busy || !tunnel.trim()}
                  onClick={() => {
                    setBusy(true);
                    setError("");
                    setNote("");
                    void revokeCert(tunnel.trim(), cert.serial)
                      .then(() => {
                        setTunnel("");
                        setNote(`Revoked certificate ${cert.serial.slice(0, 12)}….`);
                      })
                      .catch((err) => setError(err instanceof Error ? err.message : "Refused."))
                      .finally(() => setBusy(false));
                  }}
                >
                  Revoke
                </Button>
              ))}
          </div>
          {note ? <p className="text-xs text-fg">{note}</p> : null}
          <Button
            variant="quiet"
            onClick={() => {
              const native = bridge();
              if (native?.saveAsset) native.saveAsset("www/flying-tomato-source.zip", "flying-tomato-source.zip");
              else setError("Source export is on the phone build.");
            }}
          >
            Save source to Downloads
          </Button>
          <p className="text-xs text-muted">{INVITE}</p>
        </div>
      )}
      {error ? <p className="mt-3 text-sm text-clay">{error}</p> : null}
    </Card>
  );
}

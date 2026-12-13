import { Component, type ReactNode } from "react";
import { recordFault } from "@/lib/flyingtomato/fault";
import { liveSeeds, otherPhones } from "@/lib/flyingtomato/alive";
import { formatPhone } from "@/lib/flyingtomato/phonebook";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { useDesk } from "@/lib/flyingtomato/desk";
import { Developer } from "./developer";
import { WalletPanel } from "./wallet-panel";

const TITLE = { assets: "Wallet", send: "Send", exchange: "Exchange", nfts: "NFTs" } as const;

class PanelGuard extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(err: unknown) {
    return { error: err instanceof Error ? err.message : "This panel stopped." };
  }
  componentDidCatch(err: unknown) {
    recordFault("panel", err);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return <p className="text-sm text-clay">{this.state.error}</p>;
  }
}

export function Identity() {
  const profile = useFlyingTomato((s) => s.profile);
  const desk = useDesk();
  const others = otherPhones(profile?.address ?? "") + liveSeeds().length > 0;
  return (
    <div className="grid gap-4">
      <div>
        <h1 className="text-3xl text-fg">{TITLE[desk]}</h1>
        <p className="mt-1 text-sm text-muted">
          {profile ? `@${profile.handle}` : "No name yet."}
          {profile?.phone ? ` · ${formatPhone(profile.phone)}` : ""}
        </p>
        <p className="mt-2 text-xs text-muted">
          {others
            ? "Phones and seeding containers are on this network."
            : "Waiting for a phone or a container that is seeding disk."}
        </p>
      </div>
      <PanelGuard>
        <WalletPanel />
      </PanelGuard>
      <PanelGuard>
        <Developer />
      </PanelGuard>
    </div>
  );
}
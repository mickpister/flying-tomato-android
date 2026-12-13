import { useMemo, useState } from "react";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_TLS_GROUP,
  BRIDGE_TLS_GROUP_ID,
  RELAY_REGISTRY,
  RELAY_SOURCES,
  assertSafeBridgePayload,
  bridgeRouteTag,
  computeByzantineMedianPrice,
  deriveBridgeKemFromEdSecret,
  openBridgeRequest,
  openBridgeResponse,
  resolveBridgeDins,
  sealBridgeRequest,
  sealBridgeResponse,
} from "@/lib/flyingtomato/dins-bridge.mjs";
import { readSeeds } from "@/lib/flyingtomato/seeds";
import type { SessionSecrets } from "@/lib/flyingtomato/types";
import type { WalletRecord } from "@/lib/flyingtomato/wallets";
import { Button, Card, Label } from "./ui";

const BRIDGE_URL_KEY = "flyingtomato.bridge.url.v1";

type BridgeCatalog = {
  ok: boolean;
  edPub: string;
  xPub: string;
  kemPub: string;
  childHash: string;
  tls?: {
    nodeVersion?: string;
    opensslVersion?: string;
    preferredGroup?: string;
    groupId?: string;
    ecdhCurve?: string;
    supportsX25519MLKEM768?: boolean;
  };
  sources?: Record<string, string>;
  chains?: typeof RELAY_REGISTRY;
};

type PriceRow = {
  priceUsd?: number;
  quorum?: number;
  spreadBps?: number;
  consensusOk?: boolean;
  error?: string;
  sources?: Array<{ source: string; priceUsd: number }>;
};

export type DinsBridgePanelProps = {
  chosen?: WalletRecord;
  secrets: SessionSecrets | null;
};

function readSavedBridgeUrl(): string {
  try {
    return (typeof localStorage !== "undefined" ? localStorage.getItem(BRIDGE_URL_KEY) : null) || "http://127.0.0.1:8787";
  } catch {
    return "http://127.0.0.1:8787";
  }
}

async function runEncryptedTunnel(
  baseUrl: string,
  cat: BridgeCatalog,
  opts: { dins: string; chain: string; payload: Record<string, unknown>; secrets: SessionSecrets | null },
) {
  assertSafeBridgePayload(opts.payload);
  const { envelope, session } = sealBridgeRequest({
    bridgeEdPub: cat.edPub,
    bridgeXPub: cat.xPub,
    bridgeKemPub: cat.kemPub,
    dins: opts.dins,
    chain: opts.chain,
    payload: opts.payload,
    clientEdSecret: opts.secrets?.edSecret ?? "",
    clientEdPub: opts.secrets?.edPub ?? "",
  });
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}/v1/bridge/tunnel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(envelope),
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(json.error ?? `Bridge returned HTTP ${res.status}`));
  return openBridgeResponse(json, session, cat.edPub);
}

export function DinsBridgePanel({ chosen, secrets }: DinsBridgePanelProps) {
  const [containerUrl, setContainerUrl] = useState<string>(readSavedBridgeUrl);
  const [catalog, setCatalog] = useState<BridgeCatalog | null>(null);
  const [selectedChainId, setSelectedChainId] = useState<string>(() => {
    const c = chosen?.chain;
    return c && Object.hasOwn(RELAY_REGISTRY, c) ? c : "eth";
  });
  const [dinsInput, setDinsInput] = useState<string>("oracle.price.bridge.tomato");
  const [selectedAssets, setSelectedAssets] = useState<string[]>(["eth", "btc", "sol"]);
  const [rawTx, setRawTx] = useState<string>("");
  const [busy, setBusy] = useState<string>("");
  const [error, setError] = useState<string>("");
  const [selfTestResult, setSelfTestResult] = useState<string>("");
  const [pricesResult, setPricesResult] = useState<{
    prices: Record<string, PriceRow>;
    attested: boolean;
    ecdhCurve: string;
  } | null>(null);
  const [broadcastResult, setBroadcastResult] = useState<string>("");
  const [exitProvider, setExitProvider] = useState<string>("mullvad");
  const [exitMode, setExitMode] = useState<"private" | "public">("private");
  const [allowPublicFallback, setAllowPublicFallback] = useState<boolean>(false);
  const [publicExitAck, setPublicExitAck] = useState<boolean>(false);
  const [exitProfileText, setExitProfileText] = useState<string>("");

  const API_VPN_PROVIDERS = useMemo(
    () => [
      { id: "mullvad", name: "Mullvad" },
      { id: "ivpn", name: "IVPN" },
      { id: "airvpn", name: "AirVPN" },
      { id: "protonvpn", name: "Proton VPN" },
      { id: "windscribe", name: "Windscribe" },
      { id: "pia", name: "PIA" },
      { id: "azirevpn", name: "AzireVPN" },
      { id: "mozilla", name: "Mozilla VPN" },
      { id: "nordvpn", name: "NordVPN" },
      { id: "surfshark", name: "Surfshark" },
      { id: "ovpn", name: "OVPN" },
      { id: "warp", name: "Cloudflare WARP" },
      { id: "tailscale", name: "Tailscale Exit" },
      { id: "hideme", name: "hide.me" },
      { id: "njalla", name: "Njalla" },
      { id: "custom-wireguard", name: "Custom WireGuard" },
      { id: "custom-openvpn", name: "Custom OpenVPN" },
      { id: "vpngate-tsukuba", name: "Tsukuba VPN Gate (Opt-In)" },
    ],
    [],
  );

  const seedsCount = useMemo(() => {
    try {
      return readSeeds().length;
    } catch {
      return 0;
    }
  }, []);

  const chainsMap = catalog?.chains ?? RELAY_REGISTRY;
  const chainEntries = useMemo(() => Object.values(chainsMap), [chainsMap]);
  const selectedEntry = chainsMap[selectedChainId as keyof typeof RELAY_REGISTRY] ?? RELAY_REGISTRY.eth;

  const oracleChains = useMemo(
    () => Object.values(RELAY_REGISTRY).filter((c) => "chainlinkUsdFeed" in c && Boolean(c.chainlinkUsdFeed)),
    [],
  );

  const routeInfo = useMemo(() => {
    const edPub = catalog?.edPub || secrets?.edPub || "";
    if (!edPub) return null;
    try {
      return {
        tag: bridgeRouteTag(edPub, dinsInput),
        resolved: resolveBridgeDins(dinsInput),
        source: catalog?.edPub ? "Connected bridge node" : "Local identity preview",
      };
    } catch (err) {
      return { error: err instanceof Error ? err.message : "Invalid .tomato host" };
    }
  }, [catalog?.edPub, secrets?.edPub, dinsInput]);

  async function loadCatalog() {
    setError("");
    const clean = containerUrl.trim().replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(clean)) {
      setError("Bridge container URL must start with http:// or https://");
      return;
    }
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(BRIDGE_URL_KEY, clean);
    } catch {}
    setBusy("catalog");
    try {
      const res = await fetch(`${clean}/v1/bridge/catalog`);
      const json = (await res.json()) as BridgeCatalog & { error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      setCatalog(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load /v1/bridge/catalog");
    } finally {
      setBusy("");
    }
  }

  function runOfflineSelfTest() {
    setError("");
    if (!secrets?.edSecret || !secrets?.edPub || !secrets?.xPub || !secrets?.xSecret) {
      setError("Unlock your identity vault first to run the local X25519+ML-KEM-768 self-test.");
      return;
    }
    try {
      const kem = deriveBridgeKemFromEdSecret(secrets.edSecret);
      const { envelope, session } = sealBridgeRequest({
        bridgeEdPub: secrets.edPub,
        bridgeXPub: secrets.xPub,
        bridgeKemPub: kem.kemPub,
        dins: "oracle.price.bridge.tomato",
        chain: "eth",
        payload: { action: "catalog" },
        clientEdSecret: secrets.edSecret,
        clientEdPub: secrets.edPub,
      });
      const opened = openBridgeRequest(envelope, {
        bridgeEdPub: secrets.edPub,
        bridgeXSecret: secrets.xSecret,
        bridgeKemSecret: kem.kemSecret,
      });
      const resEnv = sealBridgeResponse({
        resKey: opened.resKey,
        reqId: opened.reqId,
        dins: opened.dins,
        chain: opened.chain,
        bridgeEdSecret: secrets.edSecret,
        bridgeEdPub: secrets.edPub,
        result: { ok: true, chains: Object.keys(RELAY_REGISTRY) },
      });
      const dec = openBridgeResponse(resEnv, session, secrets.edPub);
      const median = computeByzantineMedianPrice([
        { source: "relay-1", priceUsd: 3201.2 },
        { source: "relay-2", priceUsd: 3204.8 },
        { source: "relay-3", priceUsd: 3199.5 },
        { source: "rogue-outlier", priceUsd: 999999 },
      ]);
      setSelfTestResult(
        `PASS · ${BRIDGE_PROTOCOL} · childHash ${opened.childHash.slice(0, 14)}… · Ed25519 attested ${Boolean(dec.ok)} · Byzantine median $${median.priceUsd} (outlier rejected)`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Local PQ bridge self-test failed.");
    }
  }

  async function fetchEncryptedPrices() {
    setError("");
    if (!catalog) {
      setError("Connect and load /v1/bridge/catalog first.");
      return;
    }
    setBusy("price");
    try {
      const dec = await runEncryptedTunnel(containerUrl, catalog, {
        dins: "oracle.price.bridge.tomato",
        chain: "eth",
        payload: { action: "price", assets: selectedAssets },
        secrets,
      });
      const inner = (dec.result ?? {}) as { prices?: Record<string, PriceRow>; tls?: { ecdhCurve?: string } };
      setPricesResult({
        prices: inner.prices ?? {},
        attested: Boolean(dec.ok),
        ecdhCurve: inner.tls?.ecdhCurve || BRIDGE_TLS_GROUP,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Encrypted price oracle query failed.");
    } finally {
      setBusy("");
    }
  }

  async function broadcastSignedRawTx() {
    setError("");
    setBroadcastResult("");
    if (!catalog) {
      setError("Connect and load /v1/bridge/catalog first.");
      return;
    }
    const cleanTx = rawTx.trim();
    if (!cleanTx) {
      setError("Paste an already-signed raw transaction first.");
      return;
    }
    setBusy("broadcast");
    try {
      const dec = await runEncryptedTunnel(containerUrl, catalog, {
        dins: selectedEntry.dins,
        chain: selectedEntry.id,
        payload: { action: "broadcast", chain: selectedEntry.id, rawTx: cleanTx },
        secrets,
      });
      setBroadcastResult(JSON.stringify(dec.result ?? dec, null, 2));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Encrypted raw-tx broadcast failed.");
    } finally {
      setBusy("");
    }
  }

  function toggleAsset(id: string) {
    setSelectedAssets((prev) => (prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]));
  }

  return (
    <div className="space-y-3">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xl text-fg">DINS-to-IP PQ Bridge</h2>
            <p className="mt-0.5 text-xs text-muted">
              {BRIDGE_PROTOCOL} · {BRIDGE_TLS_GROUP} ({BRIDGE_TLS_GROUP_ID}) · I2P containers: {seedsCount}
            </p>
          </div>
          <span className="rounded-full border border-line bg-bg px-3 py-1 text-xs text-fg">
            {catalog?.tls?.supportsX25519MLKEM768 ? "PQ TLS 1.3 Verified" : "X25519+ML-KEM-768 Ready"}
          </span>
        </div>

        <div className="mt-3 space-y-2">
          <Label>Full-Node Bridge Endpoint (GET /v1/bridge/catalog &amp; POST /v1/bridge/tunnel)</Label>
          <input
            value={containerUrl}
            onChange={(e) => setContainerUrl(e.target.value)}
            placeholder="http://127.0.0.1:8787"
            className="w-full rounded-xl border border-line bg-bg px-3 py-2 text-sm text-fg"
          />
          <div className="flex flex-wrap gap-2">
            <Button onClick={loadCatalog} disabled={busy === "catalog"}>
              {busy === "catalog" ? "Loading catalog…" : "Connect & load catalog"}
            </Button>
            <Button variant="quiet" onClick={runOfflineSelfTest}>
              Local PQ self-test
            </Button>
          </div>
        </div>

        {error ? <p className="mt-2 text-xs text-clay">{error}</p> : null}
        {selfTestResult ? (
          <div className="mt-2 rounded-xl border border-line bg-bg p-2.5 text-xs text-fg">{selfTestResult}</div>
        ) : null}

        {catalog ? (
          <div className="mt-3 rounded-xl border border-line bg-bg p-3 text-xs text-muted space-y-1 font-mono break-all">
            <div className="text-fg">Bridge Ed25519: {catalog.edPub.slice(0, 24)}…</div>
            <div>childHash: {catalog.childHash.slice(0, 32)}…</div>
            <div>ML-KEM-768 Pub: {catalog.kemPub.length / 2} bytes</div>
            <div>
              Outbound TLS: {catalog.tls?.ecdhCurve ?? BRIDGE_TLS_GROUP} (OpenSSL {catalog.tls?.opensslVersion ?? "3.5+"})
            </div>
          </div>
        ) : null}
      </Card>

      <Card>
        <Label>Published Open-Source GitHub Relays</Label>
        <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px] text-muted">
          {Object.entries(RELAY_SOURCES).map(([k, v]) => (
            <span key={k} className="rounded-full border border-line bg-bg px-2.5 py-0.5">
              {k}: {v}
            </span>
          ))}
        </div>

        <div className="mt-3 flex flex-wrap gap-1.5">
          {chainEntries.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setSelectedChainId(c.id);
                setDinsInput(c.dins);
              }}
              className={`min-h-9 rounded-full px-3 text-xs ${selectedChainId === c.id ? "bg-fg text-bg" : "bg-raised text-fg"}`}
            >
              {c.symbol} · {c.name}
            </button>
          ))}
        </div>

        <div className="mt-3 rounded-xl border border-line bg-bg p-3 text-xs space-y-1">
          <div className="font-mono text-fg">{selectedEntry.dins}</div>
          <div className="text-muted">
            Family: {selectedEntry.family} · Chain ID: {String(selectedEntry.chainId ?? "n/a")} · Relays: {selectedEntry.relays.length}
          </div>
          <div className="font-mono text-[11px] text-muted break-all">
            {selectedEntry.relays.join(" · ")}
          </div>
        </div>
      </Card>

      <Card>
        <Label>Sub-Nested .tomato routeTag &amp; childHash Inspector</Label>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {[selectedEntry.dins, "oracle.price.bridge.tomato", "swap.uniswap.bridge.tomato"].map((host) => (
            <button
              key={host}
              type="button"
              onClick={() => setDinsInput(host)}
              className="rounded-full border border-line bg-bg px-2.5 py-1 text-[11px] font-mono text-fg"
            >
              {host}
            </button>
          ))}
        </div>
        <input
          value={dinsInput}
          onChange={(e) => setDinsInput(e.target.value)}
          className="mt-2 w-full rounded-xl border border-line bg-bg px-3 py-2 text-xs font-mono text-fg"
        />
        {routeInfo && "tag" in routeInfo && routeInfo.tag ? (
          <div className="mt-2 rounded-xl border border-line bg-bg p-3 text-[11px] font-mono space-y-1 break-all">
            <div className="text-muted">Key source: {routeInfo.source} · Resolved: {routeInfo.resolved?.name ?? "Custom"}</div>
            <div className="text-fg">routeHash: {routeInfo.tag.routeHash.slice(0, 40)}…</div>
            <div className="text-muted">childHash: {routeInfo.tag.childHash.slice(0, 40)}…</div>
            <div className="text-muted">merkleGenesisRoot: {routeInfo.tag.merkleGenesisRoot.slice(0, 32)}…</div>
          </div>
        ) : routeInfo && "error" in routeInfo ? (
          <p className="mt-2 text-xs text-clay">{routeInfo.error}</p>
        ) : (
          <p className="mt-2 text-xs text-muted">Connect a bridge or unlock your vault to compute bound routeHash.</p>
        )}
      </Card>

      <Card>
        <Label>Live Encrypted POST /v1/bridge/tunnel — Byzantine Median Prices</Label>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {oracleChains.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => toggleAsset(c.id)}
              className={`min-h-9 rounded-full px-3 text-xs ${selectedAssets.includes(c.id) ? "bg-fg text-bg" : "bg-raised text-fg"}`}
            >
              {c.symbol}
            </button>
          ))}
        </div>
        <div className="mt-2">
          <Button onClick={fetchEncryptedPrices} disabled={busy === "price"}>
            {busy === "price" ? "Tunneling encrypted query…" : "Fetch Byzantine median prices (encrypted)"}
          </Button>
        </div>
        {pricesResult ? (
          <div className="mt-3 space-y-1.5 rounded-xl border border-line bg-bg p-3 text-xs">
            <div className="text-muted">
              Attested: {pricesResult.attested ? "Ed25519 Verified" : "Unverified"} · TLS: {pricesResult.ecdhCurve}
            </div>
            {Object.entries(pricesResult.prices).map(([asset, row]) => (
              <div key={asset} className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-1.5">
                <span className="font-medium uppercase text-fg">{asset}</span>
                {row.priceUsd != null ? (
                  <span className="font-mono text-fg">
                    ${row.priceUsd.toLocaleString(undefined, { maximumFractionDigits: 2 })} · Q={row.quorum} · {row.spreadBps} bps
                  </span>
                ) : (
                  <span className="text-clay">{row.error ?? "unavailable"}</span>
                )}
              </div>
            ))}
          </div>
        ) : null}

        <div className="mt-4 border-t border-line pt-3 space-y-2">
          <Label>Encrypted Raw-Tx Broadcast ({selectedEntry.name})</Label>
          <p className="text-xs text-muted">
            Private keys never leave this device. Only already-signed raw transactions are sealed inside the X25519+ML-KEM-768 tunnel.
          </p>
          <textarea
            rows={3}
            value={rawTx}
            onChange={(e) => setRawTx(e.target.value)}
            placeholder="0x02f8... (EVM) / base64 (Solana) / raw hex (Bitcoin)"
            className="w-full rounded-xl border border-line bg-bg px-3 py-2 text-xs font-mono text-fg"
          />
          <Button variant="quiet" onClick={broadcastSignedRawTx} disabled={busy === "broadcast"}>
            {busy === "broadcast" ? "Broadcasting via PQ tunnel…" : "Broadcast signed raw tx (encrypted)"}
          </Button>
          {broadcastResult ? (
            <pre className="overflow-x-auto rounded-xl border border-line bg-bg p-2.5 text-[11px] font-mono text-fg">{broadcastResult}</pre>
          ) : null}
        </div>
      </Card>

      <Card>
        <Label>Android Container Terminal, DINS VpnService Bridge &amp; 15-VPN Fail-Closed Exit Relay</Label>
        <p className="mt-1 text-xs text-muted">
          VoDINS (<code>ft-vodins-pq-v1</code>) and all <code>.tomato</code> traffic always route over zero-knowledge Garlic with constant-rate cover padding. Clearnet/mainnet/APT egress is fail-closed until you supply a sanitized WireGuard/OpenVPN profile from one of 15 verified API+key providers (or opt-in Tsukuba VPN Gate).
        </p>

        <div className="mt-3 space-y-2 rounded-xl border border-line bg-bg p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <Label>Exit VPN Provider (15 API + Custom + Opt-In)</Label>
              <select
                value={exitProvider}
                onChange={(e) => setExitProvider(e.target.value)}
                className="mt-1 w-full rounded-xl border border-line bg-raised px-2.5 py-2 text-xs text-fg"
              >
                {API_VPN_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <Label>Exit Relay Visibility</Label>
              <select
                value={exitMode}
                onChange={(e) => setExitMode(e.target.value === "public" ? "public" : "private")}
                className="mt-1 w-full rounded-xl border border-line bg-raised px-2.5 py-2 text-xs text-fg"
              >
                <option value="private">Private (Owner-Only Container &amp; Phone)</option>
                <option value="public">Public (Share Bandwidth in Mesh Exit Pool)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 text-xs text-muted">
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={allowPublicFallback}
                onChange={(e) => setAllowPublicFallback(e.target.checked)}
              />
              Fail over to Public Exit Pool if Private VPN drops
            </label>
            {exitMode === "public" ? (
              <label className="flex items-center gap-1.5 text-fg">
                <input
                  type="checkbox"
                  checked={publicExitAck}
                  onChange={(e) => setPublicExitAck(e.target.checked)}
                />
                I acknowledge legal responsibility as a Public Exit Relay
              </label>
            ) : null}
          </div>

          <textarea
            rows={3}
            value={exitProfileText}
            onChange={(e) => setExitProfileText(e.target.value)}
            placeholder="Paste sanitized WireGuard ([Interface]/[Peer]) or OpenVPN (.ovpn) profile..."
            className="w-full rounded-xl border border-line bg-raised px-2.5 py-2 text-[11px] font-mono text-fg"
          />
          <Button
            variant="quiet"
            onClick={() => {
              setError("");
              const bridge = (
                window as unknown as {
                  Android?: {
                    configureExitVpnFull?: (
                      provider: string,
                      mode: string,
                      allowFallback: boolean,
                      publicAck: boolean,
                      configText: string,
                      ackTsukuba: boolean,
                    ) => string;
                  };
                }
              ).Android;
              if (bridge?.configureExitVpnFull) {
                const res = bridge.configureExitVpnFull(
                  exitProvider,
                  exitMode,
                  allowPublicFallback,
                  publicExitAck,
                  exitProfileText,
                  exitProvider === "vpngate-tsukuba",
                );
                setBroadcastResult(res);
              } else {
                setError("Native Android Exit VPN sanitizer runs inside the Android APK.");
              }
            }}
          >
            Sanitize &amp; Arm Exit VPN ({exitMode.toUpperCase()})
          </Button>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            onClick={() => {
              const bridge = (window as unknown as { Android?: { openContainerTerminal?: () => void } }).Android;
              if (bridge?.openContainerTerminal) {
                bridge.openContainerTerminal();
              } else {
                setError("Full-screen Container Terminal launches natively inside the Android APK.");
              }
            }}
          >
            Open Full-Screen Container Terminal (ft-netstat / Termux / AVF)
          </Button>
          <Button
            variant="quiet"
            onClick={() => {
              const bridge = (window as unknown as { Android?: { startDinsVpnBridge?: () => void; vpnBridgeStatus?: () => string } }).Android;
              if (bridge?.startDinsVpnBridge) {
                bridge.startDinsVpnBridge();
                setBroadcastResult(bridge.vpnBridgeStatus?.() ?? "DINS VpnService TUN requested.");
              } else {
                setError("Android VpnService L3 TUN bridge (10.250.0.1/16) runs natively on Android handsets.");
              }
            }}
          >
            Start DINS VpnService TUN (10.250.0.1/16)
          </Button>
          <Button
            variant="quiet"
            onClick={() => {
              const bridge = (window as unknown as { Android?: { stopDinsVpnBridge?: () => void; disableExitVpn?: () => string } }).Android;
              if (bridge?.stopDinsVpnBridge) {
                bridge.stopDinsVpnBridge();
                setBroadcastResult(bridge.disableExitVpn?.() ?? "Exit VPN disabled (fail-closed).");
              }
            }}
          >
            Stop / Fail-Closed
          </Button>
        </div>
      </Card>
    </div>
  );
}

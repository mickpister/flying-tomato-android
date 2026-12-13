import { useMemo, useState } from "react";
import {
  PERMIT2_ADDRESS,
  RELAY_REGISTRY,
  UNISWAP_FEE_TIERS,
  UNIVERSAL_ROUTER_COMMANDS,
  applySlippage,
  decodeV3Path,
  encodeExactInputMultiHop,
  encodeMulticallDeadline,
  encodePermit2Approve,
  encodeQuoteExactInputMultiHop,
  encodeQuoteExactInputSingle,
  encodeUniversalRouterExecute,
  encodeUniversalV3SwapInput,
  encodeV3Path,
} from "@/lib/flyingtomato/dins-bridge.mjs";
import { decodeCalldata } from "@/lib/flyingtomato/tx-decode";
import { amountUnits, type WalletRecord } from "@/lib/flyingtomato/wallets";
import { Button, Card, Label } from "./ui";

export type UniswapRouteBuilderProps = {
  chosen?: WalletRecord;
  onOpenBridge?: () => void;
};

type PreviewTab = "path" | "universal" | "router02" | "permit2" | "quoter";

const MAX_UINT160 = (1n << 160n) - 1n;

const UNISWAP_CHAINS = Object.values(RELAY_REGISTRY).filter(
  (c): c is (typeof RELAY_REGISTRY)[keyof typeof RELAY_REGISTRY] & { uniswap: NonNullable<(typeof RELAY_REGISTRY.eth)["uniswap"]> } =>
    "uniswap" in c && Boolean(c.uniswap),
);

function tokenPresetsFor(u: { wrapped: string; usdc: string; usdt: string; wbtc: string }) {
  return [
    { symbol: "WETH/Wrapped", address: u.wrapped, decimals: 18 },
    { symbol: "USDC", address: u.usdc, decimals: 6 },
    { symbol: "USDT", address: u.usdt, decimals: 6 },
    { symbol: "WBTC", address: u.wbtc, decimals: 8 },
  ];
}

export function UniswapRouteBuilder({ chosen, onOpenBridge }: UniswapRouteBuilderProps) {
  const [chainId, setChainId] = useState<string>(() => {
    const c = chosen?.chain;
    return c && UNISWAP_CHAINS.some((x) => x.id === c) ? c : "eth";
  });
  const entry = useMemo(
    () => UNISWAP_CHAINS.find((c) => c.id === chainId) ?? UNISWAP_CHAINS[0],
    [chainId],
  );
  const presets = useMemo(() => tokenPresetsFor(entry.uniswap), [entry]);

  const [hopMode, setHopMode] = useState<1 | 2>(2);
  const [tokenInIdx, setTokenInIdx] = useState<number>(3); // WBTC
  const [viaIdx, setViaIdx] = useState<number>(0); // WETH
  const [tokenOutIdx, setTokenOutIdx] = useState<number>(1); // USDC
  const [fee1, setFee1] = useState<number>(3000);
  const [fee2, setFee2] = useState<number>(500);
  const [amountInText, setAmountInText] = useState<string>("0.1");
  const [expectedOutText, setExpectedOutText] = useState<string>("8500");
  const [slippageBps, setSlippageBps] = useState<number>(50);
  const [recipient, setRecipient] = useState<string>(() =>
    chosen?.address && /^0x[0-9a-fA-F]{40}$/.test(chosen.address)
      ? chosen.address
      : "0x000000000000000000000000000000000000dEaD",
  );
  const [permit2Unlimited, setPermit2Unlimited] = useState<boolean>(false);
  const [previewTab, setPreviewTab] = useState<PreviewTab>("universal");
  const [copied, setCopied] = useState<string>("");

  const built = useMemo(() => {
    try {
      const tIn = presets[tokenInIdx] ?? presets[0];
      const tVia = presets[viaIdx] ?? presets[0];
      const tOut = presets[tokenOutIdx] ?? presets[1];
      const amtIn = amountUnits(amountInText || "0", tIn.decimals) ?? 0n;
      const expOut = amountUnits(expectedOutText || "0", tOut.decimals) ?? 0n;
      const minOut = applySlippage(expOut, slippageBps);
      const deadlineSec = Math.floor(Date.now() / 1000) + 600;
      const tokens = hopMode === 2 ? [tIn.address, tVia.address, tOut.address] : [tIn.address, tOut.address];
      const fees = hopMode === 2 ? [fee1, fee2] : [fee1];
      const pathHex = encodeV3Path(tokens, fees);
      const decodedPath = decodeV3Path(pathHex);

      const quoterCalldata =
        hopMode === 1
          ? encodeQuoteExactInputSingle(tIn.address, tOut.address, amtIn, fee1)
          : encodeQuoteExactInputMultiHop(pathHex, amtIn);

      const swapRouter02Calldata = encodeMulticallDeadline(deadlineSec, [
        encodeExactInputMultiHop({ pathHex, recipient, amountIn: amtIn, amountOutMinimum: minOut }),
      ]);

      const universalRouterCalldata = encodeUniversalRouterExecute(
        [UNIVERSAL_ROUTER_COMMANDS.V3_SWAP_EXACT_IN],
        [
          encodeUniversalV3SwapInput({
            recipient,
            amountIn: amtIn,
            amountOutMin: minOut,
            pathHex,
            payerIsUser: true,
          }),
        ],
        deadlineSec,
      );

      const permit2Amt = permit2Unlimited ? MAX_UINT160 : amtIn;
      const permit2Calldata = encodePermit2Approve(
        tIn.address,
        entry.uniswap.universalRouter,
        permit2Amt,
        deadlineSec + 30 * 86400,
      );

      return {
        ok: true as const,
        pathHex,
        decodedPath,
        quoterCalldata,
        swapRouter02Calldata,
        universalRouterCalldata,
        permit2Calldata,
        decodedUniversal: decodeCalldata(universalRouterCalldata),
        decodedRouter02: decodeCalldata(swapRouter02Calldata),
        decodedPermit2: decodeCalldata(permit2Calldata),
      };
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : "Failed to build Uniswap v3 route." };
    }
  }, [presets, tokenInIdx, viaIdx, tokenOutIdx, amountInText, expectedOutText, slippageBps, hopMode, fee1, fee2, recipient, permit2Unlimited, entry]);

  const activeCalldata = useMemo(() => {
    if (!built.ok) return { target: "", hex: "", decoded: null };
    if (previewTab === "universal") return { target: entry.uniswap.universalRouter, hex: built.universalRouterCalldata, decoded: built.decodedUniversal };
    if (previewTab === "router02") return { target: entry.uniswap.swapRouter02, hex: built.swapRouter02Calldata, decoded: built.decodedRouter02 };
    if (previewTab === "permit2") return { target: PERMIT2_ADDRESS, hex: built.permit2Calldata, decoded: built.decodedPermit2 };
    if (previewTab === "quoter") return { target: entry.uniswap.quoterV2, hex: built.quoterCalldata, decoded: null };
    return { target: "Packed Uniswap v3 Path", hex: built.pathHex, decoded: null };
  }, [built, previewTab, entry]);

  async function copyHex(hex: string) {
    try {
      await navigator.clipboard.writeText(hex);
      setCopied("Copied");
      setTimeout(() => setCopied(""), 1800);
    } catch {}
  }

  return (
    <Card className="mt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-lg text-fg">Uniswap v3 · Universal Router · Permit2 Studio</h3>
          <p className="text-xs text-muted">
            Full multi-hop packed paths, 4 fee tiers ({UNISWAP_FEE_TIERS.join("/")}), and Permit2 ({PERMIT2_ADDRESS.slice(0, 12)}…)
          </p>
        </div>
        {onOpenBridge ? (
          <Button variant="quiet" onClick={onOpenBridge}>
            Open PQ Bridge
          </Button>
        ) : null}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <div>
          <Label>Chain</Label>
          <select
            value={chainId}
            onChange={(e) => setChainId(e.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-bg px-3 py-2 text-xs text-fg"
          >
            {UNISWAP_CHAINS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.chainId})
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label>Route Hops</Label>
          <div className="mt-1 flex gap-1.5">
            {([1, 2] as const).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => setHopMode(h)}
                className={`min-h-9 flex-1 rounded-xl text-xs ${hopMode === h ? "bg-fg text-bg" : "bg-raised text-fg"}`}
              >
                {h}-Hop
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <div>
          <Label>Token In</Label>
          <select
            value={tokenInIdx}
            onChange={(e) => setTokenInIdx(Number(e.target.value))}
            className="mt-1 w-full rounded-xl border border-line bg-bg px-2.5 py-2 text-xs text-fg"
          >
            {presets.map((p, i) => (
              <option key={p.symbol} value={i}>{p.symbol}</option>
            ))}
          </select>
        </div>
        {hopMode === 2 ? (
          <div>
            <Label>Via Hop</Label>
            <select
              value={viaIdx}
              onChange={(e) => setViaIdx(Number(e.target.value))}
              className="mt-1 w-full rounded-xl border border-line bg-bg px-2.5 py-2 text-xs text-fg"
            >
              {presets.map((p, i) => (
                <option key={p.symbol} value={i}>{p.symbol}</option>
              ))}
            </select>
          </div>
        ) : null}
        <div>
          <Label>Token Out</Label>
          <select
            value={tokenOutIdx}
            onChange={(e) => setTokenOutIdx(Number(e.target.value))}
            className="mt-1 w-full rounded-xl border border-line bg-bg px-2.5 py-2 text-xs text-fg"
          >
            {presets.map((p, i) => (
              <option key={p.symbol} value={i}>{p.symbol}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted">Hop 1 fee:</span>
        {UNISWAP_FEE_TIERS.map((tier) => (
          <button
            key={tier}
            type="button"
            onClick={() => setFee1(tier)}
            className={`rounded-full px-2.5 py-1 text-[11px] ${fee1 === tier ? "bg-fg text-bg" : "bg-raised text-fg"}`}
          >
            {(tier / 10000).toFixed(2)}%
          </button>
        ))}
        {hopMode === 2 ? (
          <>
            <span className="ml-2 text-xs text-muted">Hop 2 fee:</span>
            {UNISWAP_FEE_TIERS.map((tier) => (
              <button
                key={`h2-${tier}`}
                type="button"
                onClick={() => setFee2(tier)}
                className={`rounded-full px-2.5 py-1 text-[11px] ${fee2 === tier ? "bg-fg text-bg" : "bg-raised text-fg"}`}
              >
                {(tier / 10000).toFixed(2)}%
              </button>
            ))}
          </>
        ) : null}
      </div>

      <div className="mt-2 grid grid-cols-3 gap-2">
        <div>
          <Label>Amount In</Label>
          <input
            value={amountInText}
            onChange={(e) => setAmountInText(e.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-bg px-2.5 py-1.5 text-xs text-fg"
          />
        </div>
        <div>
          <Label>Expected Out</Label>
          <input
            value={expectedOutText}
            onChange={(e) => setExpectedOutText(e.target.value)}
            className="mt-1 w-full rounded-xl border border-line bg-bg px-2.5 py-1.5 text-xs text-fg"
          />
        </div>
        <div>
          <Label>Slippage (bps)</Label>
          <input
            type="number"
            value={slippageBps}
            onChange={(e) => setSlippageBps(Math.max(1, Number(e.target.value) || 50))}
            className="mt-1 w-full rounded-xl border border-line bg-bg px-2.5 py-1.5 text-xs text-fg"
          />
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <input
          value={recipient}
          onChange={(e) => setRecipient(e.target.value)}
          placeholder="0x recipient"
          className="min-w-0 flex-1 rounded-xl border border-line bg-bg px-2.5 py-1.5 text-xs font-mono text-fg"
        />
        <label className="flex items-center gap-1.5 text-xs text-muted">
          <input
            type="checkbox"
            checked={permit2Unlimited}
            onChange={(e) => setPermit2Unlimited(e.target.checked)}
          />
          Permit2 MAX_UINT160
        </label>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {(
          [
            ["universal", "UniversalRouter"],
            ["router02", "SwapRouter02"],
            ["permit2", "Permit2"],
            ["quoter", "QuoterV2"],
            ["path", "Packed Path"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setPreviewTab(id)}
            className={`min-h-8 rounded-full px-3 text-xs ${previewTab === id ? "bg-fg text-bg" : "bg-raised text-fg"}`}
          >
            {label}
          </button>
        ))}
      </div>

      {built.ok ? (
        <div className="mt-2 rounded-xl border border-line bg-bg p-3 text-xs space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-muted">Target: {activeCalldata.target}</span>
            <Button variant="quiet" onClick={() => copyHex(activeCalldata.hex)}>
              {copied || "Copy hex"}
            </Button>
          </div>
          {activeCalldata.decoded ? (
            <div className="text-fg">
              Decoded: {activeCalldata.decoded.name}
              {activeCalldata.decoded.warning ? (
                <div className="mt-1 text-clay">Warning: {activeCalldata.decoded.warning}</div>
              ) : null}
            </div>
          ) : null}
          <div className="font-mono text-[11px] text-muted break-all max-h-28 overflow-y-auto">
            {activeCalldata.hex}
          </div>
        </div>
      ) : (
        <p className="mt-2 text-xs text-clay">{built.error}</p>
      )}
    </Card>
  );
}

export const BRIDGE_PROTOCOL: string;
export const BRIDGE_TLS_GROUP: string;
export const BRIDGE_TLS_GROUP_ID: string;
export const BRIDGE_SKEW_MS: number;
export const PERMIT2_ADDRESS: string;
export const UNISWAP_FEE_TIERS: readonly [100, 500, 3000, 10000];
export const UNIVERSAL_ROUTER_COMMANDS: Readonly<{
  V3_SWAP_EXACT_IN: number;
  V3_SWAP_EXACT_OUT: number;
  PERMIT2_TRANSFER_FROM: number;
  SWEEP: number;
  PAY_PORTION: number;
  V2_SWAP_EXACT_IN: number;
  PERMIT2_PERMIT: number;
  WRAP_ETH: number;
  UNWRAP_WETH: number;
}>;
export const RELAY_SOURCES: Readonly<Record<string, string>>;
export const RELAY_REGISTRY: Readonly<Record<string, {
  readonly id: string;
  readonly name: string;
  readonly family: "evm" | "evm_local" | "btc" | "btc_local" | "utxo_local" | "sol" | "sol_local" | "xmr_local" | "apt";
  readonly rpcProtocol?: string;
  readonly chainId?: number;
  readonly symbol?: string;
  readonly decimals?: number;
  readonly dins: string;
  readonly securityDins?: string;
  readonly distro?: "debian" | "ubuntu";
  readonly sovereignLoopback?: boolean;
  readonly requireExitVpn?: boolean;
  readonly envUrlKey?: string;
  readonly envAuthKey?: string;
  readonly source: string;
  readonly relays: readonly string[];
  readonly securityRelays?: readonly string[];
  readonly allowedHosts?: readonly string[];
  readonly allowedPrefixes?: readonly string[];
  readonly dispositionCode?: number;
  readonly chainlinkUsdFeed?: string;
  readonly chainlinkRpcChain?: string;
  readonly slot0Pool?: Readonly<{ address: string; decimals0: number; decimals1: number; invert: boolean }>;
  readonly electrumTls?: readonly string[];
  readonly uniswap?: Readonly<{
    swapRouter02: string;
    universalRouter: string;
    quoterV2: string;
    factoryV3: string;
    permit2: string;
    wrapped: string;
    usdc: string;
    usdt: string;
    wbtc: string;
  }>;
}>>;
export const SOVEREIGN_SIDECAR_PROFILES: Readonly<Record<string, {
  readonly id: string;
  readonly localRoute: string;
  readonly p2pPorts: readonly number[];
  readonly rpcPort: number;
  readonly beaconPort?: number;
  readonly anchorType: number;
  readonly chainTag: string;
  readonly dispositionCode: number;
}>>;
export function resolveAptRoute(hostOrPath: string): {
  distro: "debian" | "ubuntu";
  cfg: (typeof RELAY_REGISTRY)[string];
  dins: string;
  isSecurity: boolean;
  isPorts?: boolean;
  relays: readonly string[];
} | null;
export function assertSafeAptPath(pathStr: string, opts?: { distro?: "any" | "debian" | "ubuntu" }): string;
export const SAFE_EVM_RPC_METHODS: Set<string>;
export const SAFE_SOL_RPC_METHODS: Set<string>;
export const SAFE_BTC_ACTIONS: Set<string>;
export const SAFE_BTC_LOCAL_METHODS: Set<string>;
export const SAFE_XMR_LOCAL_METHODS: Set<string>;
export const SLOT0_SELECTOR: string;
export const CHAINLINK_LATEST_ROUND_SELECTOR: string;

export function resolveBridgeDins(dinsOrChain: string): (typeof RELAY_REGISTRY)[string] | null;
export function bridgeRouteTag(bridgeEdPub: string, dins: string): {
  dins: string;
  childHash: string;
  routeHash: string;
  genesisAnchor: string;
  merkleGenesisRoot: string;
};
export function generateBridgeKemKeypair(seed64?: Uint8Array): { kemPub: string; kemSecret: string };
export function deriveBridgeKemFromEdSecret(edSecretHex: string): { kemPub: string; kemSecret: string };
export function sealBridgeRequest(input: {
  bridgeEdPub: string;
  bridgeXPub: string;
  bridgeKemPub: string;
  dins: string;
  chain: string;
  payload: Record<string, unknown>;
  clientEdSecret?: string;
  clientEdPub?: string;
  ts?: number;
}): {
  envelope: Record<string, unknown>;
  session: { reqId: string; dins: string; chain: string; childHash: string; resKey: Uint8Array };
};
export function openBridgeRequest(
  envelope: unknown,
  opts: { bridgeEdPub: string; bridgeXSecret: string; bridgeKemSecret: string; now?: number },
): {
  payload: Record<string, unknown>;
  reqId: string;
  dins: string;
  chain: string;
  childHash: string;
  clientEdPub: string;
  resKey: Uint8Array;
};
export function sealBridgeResponse(input: {
  resKey: Uint8Array;
  reqId: string;
  dins: string;
  chain: string;
  bridgeEdSecret: string;
  bridgeEdPub: string;
  result: unknown;
  tlsInfo?: Record<string, unknown> | null;
  ts?: number;
}): Record<string, unknown>;
export function openBridgeResponse(
  response: unknown,
  session: { reqId: string; dins: string; chain: string; childHash: string; resKey: Uint8Array },
  expectedBridgeEdPub: string,
): Record<string, unknown>;

export function encodeV3Path(tokens: string[], fees: number[]): string;
export function decodeV3Path(pathHex: string): { tokens: string[]; fees: number[] };
export function encodeQuoteExactInputSingle(tokenIn: string, tokenOut: string, amountIn: bigint | string | number, fee: number): string;
export function encodeQuoteExactInputMultiHop(pathHex: string, amountIn: bigint | string | number): string;
export function encodeExactInputMultiHop(input: {
  pathHex: string;
  recipient: string;
  amountIn: bigint | string | number;
  amountOutMinimum: bigint | string | number;
}): string;
export function encodeMulticallDeadline(deadlineSec: number | bigint, calldatas: string[]): string;
export function encodeUniversalRouterExecute(commands: number[], inputsHex: string[], deadlineSec: number | bigint): string;
export function encodeUniversalV3SwapInput(input: {
  recipient: string;
  amountIn: bigint | string | number;
  amountOutMin: bigint | string | number;
  pathHex: string;
  payerIsUser?: boolean;
}): string;
export function encodePermit2Approve(token: string, spender: string, amount: bigint | string | number, expirationSec: number | bigint): string;
export function decodeSlot0Price(hexResult: string, decimals0?: number, decimals1?: number): { sqrtPriceX96: string; price: number };
export function decodeChainlinkRound(hexResult: string, decimals?: number): { roundId: string; rawAnswer: string; priceUsd: number; updatedAt: number };
export function applySlippage(amountOut: bigint | string | number, slippageBps?: number): bigint;
export function computeByzantineMedianPrice(
  quotes: { source?: string; priceUsd: number; ts?: number }[],
  maxSpreadBps?: number,
): {
  priceUsd: number;
  quorum: number;
  spreadBps: number;
  consensusOk: boolean;
  sources: { source: string; priceUsd: number; ts: number }[];
};
export function assertSafeBridgePayload(payload: unknown): boolean;

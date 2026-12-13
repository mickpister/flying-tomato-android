export type ChainId =
  | "btc"
  | "sol"
  | "eth"
  | "sepolia"
  | "bnb"
  | "pol"
  | "arb"
  | "op"
  | "base"
  | "avax"
  | "gno"
  | "linea"
  | "scroll"
  | "cro"
  | "opbnb"
  | "frax"
  | "metis"
  | "sonic"
  | "uni"
  | "mantle"
  | "taiko"
  | "kava"
  | "sys"
  | "pulse"
  | "nova"
  | "chz"
  | "haqq"
  | "glmr"
  | "celo";

export type ChainInfo = {
  id: ChainId;
  name: string;
  kind: "btc" | "evm" | "sol";
  path: (account: number) => string;
  endpoint: string;
  endpoints: string[];
  chainId?: number;
  router?: string;
  routerName?: string;
  symbol?: string;
  decimals?: number;
  blockExplorerUrl?: string;
  testnet?: boolean;
  custom?: boolean;
};

export type CustomChainSpec = {
  chainId: number;
  name: string;
  rpcUrls: string[];
  symbol: string;
  decimals?: number;
  blockExplorerUrl?: string;
};

const RPC_OVERRIDES_KEY = "tomato.rpc.overrides.v1";
const CUSTOM_CHAINS_KEY = "tomato.custom.chains.v1";

function evm(
  id: ChainId,
  name: string,
  chainId: number,
  endpoints: string[],
  router?: string,
  routerName?: string,
  extra?: { symbol?: string; blockExplorerUrl?: string; testnet?: boolean },
): ChainInfo {
  return {
    id,
    name,
    kind: "evm",
    chainId,
    path: (account) => `m/44'/60'/0'/0/${account}`,
    endpoint: endpoints[0]!,
    endpoints,
    router,
    routerName,
    symbol: extra?.symbol ?? "ETH",
    decimals: 18,
    blockExplorerUrl: extra?.blockExplorerUrl,
    testnet: extra?.testnet,
  };
}

export const CHAINS: ChainInfo[] = [
  {
    id: "btc",
    name: "Bitcoin",
    kind: "btc",
    path: (account) => `hmac-sha512/btc/${account}`,
    endpoint: "https://blockstream.info/api",
    endpoints: ["https://blockstream.info/api", "https://mempool.space/api"],
    symbol: "BTC",
    decimals: 8,
    blockExplorerUrl: "https://mempool.space",
  },
  {
    id: "sol",
    name: "Solana",
    kind: "sol",
    path: (account) => `m/44'/501'/${account}'/0'`,
    endpoint: "https://api.mainnet-beta.solana.com",
    endpoints: ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"],
    routerName: "Jupiter quote API",
    symbol: "SOL",
    decimals: 9,
    blockExplorerUrl: "https://solscan.io",
  },
  evm(
    "eth",
    "Ethereum",
    1,
    ["https://ethereum-rpc.publicnode.com", "https://ethereum.publicnode.com", "https://eth.drpc.org"],
    "0x23617e59A5925b2A4Bf75d73ff6711cD0b29De85",
    "Uniswap Universal Router 2.1.2",
    { symbol: "ETH", blockExplorerUrl: "https://etherscan.io" },
  ),
  evm(
    "sepolia",
    "Sepolia",
    11155111,
    ["https://ethereum-sepolia-rpc.publicnode.com", "https://sepolia.drpc.org", "https://rpc.sepolia.org"],
    undefined,
    undefined,
    { symbol: "ETH", blockExplorerUrl: "https://sepolia.etherscan.io", testnet: true },
  ),
  evm(
    "bnb",
    "BNB Smart Chain",
    56,
    ["https://bsc-dataseed.bnbchain.org", "https://bsc-dataseed1.bnbchain.org", "https://bsc-rpc.publicnode.com"],
    "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4",
    "PancakeSwap Smart Router",
    { symbol: "BNB", blockExplorerUrl: "https://bscscan.com" },
  ),
  evm("pol", "Polygon", 137, ["https://polygon-bor-rpc.publicnode.com", "https://polygon.drpc.org"], undefined, undefined, {
    symbol: "POL",
    blockExplorerUrl: "https://polygonscan.com",
  }),
  evm("arb", "Arbitrum One", 42161, ["https://arbitrum-one-rpc.publicnode.com", "https://arbitrum-one.publicnode.com", "https://arb1.arbitrum.io/rpc"], undefined, undefined, {
    symbol: "ETH",
    blockExplorerUrl: "https://arbiscan.io",
  }),
  evm("op", "OP Mainnet", 10, ["https://optimism-rpc.publicnode.com", "https://optimism.publicnode.com", "https://mainnet.optimism.io"], undefined, undefined, {
    symbol: "ETH",
    blockExplorerUrl: "https://optimistic.etherscan.io",
  }),
  evm("base", "Base", 8453, ["https://base-rpc.publicnode.com", "https://mainnet.base.org"], undefined, undefined, {
    symbol: "ETH",
    blockExplorerUrl: "https://basescan.org",
  }),
  evm("avax", "Avalanche C-Chain", 43114, ["https://avalanche-c-chain-rpc.publicnode.com", "https://api.avax.network/ext/bc/C/rpc"], undefined, undefined, {
    symbol: "AVAX",
    blockExplorerUrl: "https://snowtrace.io",
  }),
  evm("gno", "Gnosis", 100, ["https://gnosis-rpc.publicnode.com", "https://rpc.gnosischain.com"], undefined, undefined, {
    symbol: "xDAI",
  }),
  evm("linea", "Linea", 59144, ["https://linea-rpc.publicnode.com", "https://rpc.linea.build"]),
  evm("scroll", "Scroll", 534352, ["https://scroll-rpc.publicnode.com", "https://rpc.scroll.io"]),
  evm("cro", "Cronos", 25, ["https://cronos-evm-rpc.publicnode.com", "https://evm.cronos.org"], undefined, undefined, { symbol: "CRO" }),
  evm("opbnb", "opBNB", 204, ["https://opbnb-rpc.publicnode.com", "https://opbnb-mainnet-rpc.bnbchain.org"], undefined, undefined, { symbol: "BNB" }),
  evm("frax", "Fraxtal", 252, ["https://fraxtal-rpc.publicnode.com", "https://rpc.frax.com"], undefined, undefined, { symbol: "frxETH" }),
  evm("metis", "Metis", 1088, ["https://metis-rpc.publicnode.com", "https://andromeda.metis.io/?owner=1088"], undefined, undefined, { symbol: "METIS" }),
  evm("sonic", "Sonic", 146, ["https://sonic-rpc.publicnode.com", "https://rpc.soniclabs.com"], undefined, undefined, { symbol: "S" }),
  evm("uni", "Unichain", 130, ["https://unichain-rpc.publicnode.com", "https://mainnet.unichain.org"]),
  evm("mantle", "Mantle", 5000, ["https://mantle-rpc.publicnode.com", "https://rpc.mantle.xyz"], undefined, undefined, { symbol: "MNT" }),
  evm("taiko", "Taiko", 167000, ["https://taiko-rpc.publicnode.com", "https://rpc.mainnet.taiko.xyz"]),
  evm("kava", "Kava", 2222, ["https://kava-evm-rpc.publicnode.com", "https://evm.kava.io"], undefined, undefined, { symbol: "KAVA" }),
  evm("sys", "Syscoin", 57, ["https://syscoin-evm.publicnode.com", "https://rpc.syscoin.org"], undefined, undefined, { symbol: "SYS" }),
  evm("pulse", "PulseChain", 369, ["https://pulsechain-rpc.publicnode.com", "https://rpc.pulsechain.com"], undefined, undefined, { symbol: "PLS" }),
  evm("nova", "Arbitrum Nova", 42170, ["https://arbitrum-nova-rpc.publicnode.com", "https://nova.arbitrum.io/rpc"]),
  evm("chz", "Chiliz", 88888, ["https://chiliz.publicnode.com", "https://rpc.chiliz.com"], undefined, undefined, { symbol: "CHZ" }),
  evm("haqq", "HAQQ", 11235, ["https://haqq-evm-rpc.publicnode.com", "https://haqq-evm.publicnode.com"], undefined, undefined, { symbol: "ISLM" }),
  evm("glmr", "Moonbeam", 1284, ["https://rpc.api.moonbeam.network", "https://moonbeam.public.blastapi.io"], undefined, undefined, { symbol: "GLMR" }),
  evm("celo", "Celo", 42220, ["https://forno.celo.org", "https://1rpc.io/celo"], undefined, undefined, { symbol: "CELO" }),
];

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function isValidRpcUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") return Boolean(parsed.hostname);
    if (parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function readRpcOverrides(): Record<string, string> {
  const store = storage();
  if (!store) return {};
  try {
    const parsed = JSON.parse(store.getItem(RPC_OVERRIDES_KEY) || "{}") as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && isValidRpcUrl(v)) out[k] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

export function getRpcOverride(chainId: ChainId | string): string | null {
  return readRpcOverrides()[chainId] ?? null;
}

export function setRpcOverride(chainId: ChainId | string, url: string | null): void {
  const store = storage();
  if (!store) return;
  const next = readRpcOverrides();
  if (!url || !url.trim()) {
    delete next[chainId];
  } else {
    const trimmed = url.trim();
    if (!isValidRpcUrl(trimmed)) {
      throw new Error("RPC URL must be https:// (or http://localhost for local dev).");
    }
    next[chainId] = trimmed;
  }
  store.setItem(RPC_OVERRIDES_KEY, JSON.stringify(next));
}

function readCustomSpecs(): CustomChainSpec[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(CUSTOM_CHAINS_KEY) || "[]") as CustomChainSpec[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item) =>
        item &&
        typeof item.chainId === "number" &&
        Number.isInteger(item.chainId) &&
        item.chainId > 0 &&
        typeof item.name === "string" &&
        item.name.trim().length > 0 &&
        Array.isArray(item.rpcUrls) &&
        item.rpcUrls.some((u) => typeof u === "string" && isValidRpcUrl(u)),
    );
  } catch {
    return [];
  }
}

function toCustomChainInfo(spec: CustomChainSpec): ChainInfo {
  const urls = spec.rpcUrls.filter((u) => isValidRpcUrl(u)).map((u) => u.trim());
  const id = `evm-${spec.chainId}` as ChainId;
  return {
    id,
    name: spec.name.trim(),
    kind: "evm",
    chainId: spec.chainId,
    path: (account) => `m/44'/60'/0'/0/${account}`,
    endpoint: urls[0]!,
    endpoints: urls,
    symbol: spec.symbol?.trim() || "ETH",
    decimals: typeof spec.decimals === "number" && spec.decimals >= 0 && spec.decimals <= 36 ? spec.decimals : 18,
    blockExplorerUrl: spec.blockExplorerUrl && isValidRpcUrl(spec.blockExplorerUrl) ? spec.blockExplorerUrl.trim() : undefined,
    custom: true,
  };
}

function withRpcOverride(info: ChainInfo): ChainInfo {
  const override = getRpcOverride(info.id) ?? (info.chainId != null ? getRpcOverride(`evm-${info.chainId}`) : null);
  if (!override) return info;
  const deduped = [override, ...info.endpoints.filter((url) => url !== override)];
  return { ...info, endpoint: deduped[0]!, endpoints: deduped };
}

export function readCustomChains(): ChainInfo[] {
  return readCustomSpecs().map((spec) => withRpcOverride(toCustomChainInfo(spec)));
}

export function addCustomChain(spec: CustomChainSpec): ChainInfo {
  if (!Number.isInteger(spec.chainId) || spec.chainId <= 0) {
    throw new Error("Invalid chainId.");
  }
  const name = spec.name?.trim();
  if (!name) throw new Error("Chain name is required.");
  const validUrls = (spec.rpcUrls ?? []).map((u) => u.trim()).filter((u) => isValidRpcUrl(u));
  if (validUrls.length === 0) {
    throw new Error("At least one valid https:// RPC URL is required.");
  }
  const existingBuiltIn = CHAINS.find((c) => c.kind === "evm" && c.chainId === spec.chainId);
  if (existingBuiltIn) {
    // Allow updating RPC override if the built-in chain already exists, rather than duplicating it.
    if (validUrls[0] && !existingBuiltIn.endpoints.includes(validUrls[0])) {
      setRpcOverride(existingBuiltIn.id, validUrls[0]);
    }
    return withRpcOverride(existingBuiltIn);
  }
  const normalized: CustomChainSpec = {
    chainId: spec.chainId,
    name,
    rpcUrls: [...new Set(validUrls)],
    symbol: spec.symbol?.trim() || "ETH",
    decimals: typeof spec.decimals === "number" ? spec.decimals : 18,
    blockExplorerUrl: spec.blockExplorerUrl && isValidRpcUrl(spec.blockExplorerUrl) ? spec.blockExplorerUrl.trim() : undefined,
  };
  const store = storage();
  if (store) {
    const next = readCustomSpecs().filter((item) => item.chainId !== normalized.chainId);
    next.push(normalized);
    store.setItem(CUSTOM_CHAINS_KEY, JSON.stringify(next));
  }
  return withRpcOverride(toCustomChainInfo(normalized));
}

export function removeCustomChain(numericChainId: number): void {
  const store = storage();
  if (!store) return;
  const next = readCustomSpecs().filter((item) => item.chainId !== numericChainId);
  store.setItem(CUSTOM_CHAINS_KEY, JSON.stringify(next));
}

export function allChains(): ChainInfo[] {
  return [...CHAINS.map(withRpcOverride), ...readCustomChains()];
}

export function chainById(id: ChainId | string): ChainInfo {
  const builtIn = CHAINS.find((chain) => chain.id === id);
  if (builtIn) return withRpcOverride(builtIn);
  const custom = readCustomChains().find((chain) => chain.id === id);
  if (custom) return custom;
  throw new Error("Unknown chain.");
}

export function chainByNumericId(numericChainId: number): ChainInfo | undefined {
  const builtIn = CHAINS.find((chain) => chain.kind === "evm" && chain.chainId === numericChainId);
  if (builtIn) return withRpcOverride(builtIn);
  return readCustomChains().find((chain) => chain.chainId === numericChainId);
}

export function endpointsFor(chain: ChainInfo | ChainId | string | number): string[] {
  if (typeof chain === "number") {
    const info = chainByNumericId(chain);
    if (!info) throw new Error(`Unknown EVM chain ID ${chain}.`);
    return info.endpoints;
  }
  if (typeof chain === "string") {
    return chainById(chain).endpoints;
  }
  return withRpcOverride(chain).endpoints;
}

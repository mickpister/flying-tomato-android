import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { chainById, type ChainId } from "./chains";
import { boundContext, handshake, handshakeOk } from "./escrow";
import { assertClear } from "./vault";
import { amountUnits, broadcastCall, broadcastSolana, nextNonce, transferSolana, waitForEthReceipt, type Pace, type WalletRecord } from "./wallets";
import { stableBySymbol, stablesOn, type Stable } from "./stables";
import { base58 } from "@scure/base";

/** Addresses published by Uniswap in the v3-periphery and swap-router-contracts deployments, per chain. */
const ROUTER = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const QUOTER = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";

export const UNISWAP_V3_DEPLOYMENTS: Partial<Record<ChainId, { router: string; quoter: string }>> = {
  eth: {
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
  },
  pol: {
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
  },
  arb: {
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
  },
  op: {
    router: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    quoter: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
  },
  base: {
    router: "0x2626664c2603336E57B271c5C0b26F421741e481",
    quoter: "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
  },
};

export function uniswapRouter(chain: ChainId): string {
  const deployment = UNISWAP_V3_DEPLOYMENTS[chain];
  if (!deployment) throw new Error(`Uniswap v3 router is not configured for ${chain}.`);
  return deployment.router;
}

export function uniswapQuoter(chain: ChainId): string {
  const deployment = UNISWAP_V3_DEPLOYMENTS[chain];
  if (!deployment) throw new Error(`Uniswap v3 quoter is not configured for ${chain}.`);
  return deployment.quoter;
}

const POOL: Partial<Record<ChainId, { wrapped: string; stable: string; stableDecimals: number; stableSymbol: string }>> = {
  eth: {
    wrapped: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    stable: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
    stableDecimals: 6,
    stableSymbol: "USDC",
  },
  pol: {
    wrapped: "0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270",
    stable: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    stableDecimals: 6,
    stableSymbol: "USDC",
  },
  arb: {
    wrapped: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    stable: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    stableDecimals: 6,
    stableSymbol: "USDC",
  },
  op: {
    wrapped: "0x4200000000000000000000000000000000000006",
    stable: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    stableDecimals: 6,
    stableSymbol: "USDC",
  },
  base: {
    wrapped: "0x4200000000000000000000000000000000000006",
    stable: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    stableDecimals: 6,
    stableSymbol: "USDC",
  },
};

const FEES = [100, 500, 3000, 10000];

/** Published by Uniswap. A relay is not allowed to substitute another address. */
export const PINNED_ROUTER = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
export const PINNED_QUOTER = "0x61fFE014bA17989E743c5F6cB21bF9697530B21e";

/** 0.25% of the amount, taken before the pool sees it. */
export const TOMATO_FEE_BPS = 25;
/** Flying Tomato network fee address. Ethereum-style swaps. */
export const TOMATO_FEE_RECIPIENT = "0x827775027B4A7e427906db276EEF64D472cC2eFc";
/** Flying Tomato network fee address. Solana swaps. */
export const TOMATO_SOL_FEE = "2MatoPuRcWersfTkPBV2pSKmsbsQsvdEvXoWgh3L3Gog";

export type Asset = { id: string; symbol: string; decimals: number; token: string | null };

export function assetsOn(chain: ChainId): Asset[] {
  const pool = POOL[chain];
  const native: Asset[] = pool
    ? [{ id: "native", symbol: chain === "pol" ? "POL" : "ETH", decimals: 18, token: null }]
    : chain === "sol"
      ? [{ id: "native", symbol: "SOL", decimals: 9, token: null }]
      : [];
  return [...native, ...stablesOn(chain).map((item) => ({ id: item.symbol, symbol: item.symbol, decimals: item.decimals, token: item.token }))];
}

export function assetById(chain: ChainId, id: string): Asset | null {
  return assetsOn(chain).find((item) => item.id === id) ?? null;
}

export function uniswapPool(chain: ChainId) {
  return POOL[chain] ?? null;
}

export const UNISWAP_ROUTER = ROUTER;

function word(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let rest = value;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function addressWord(hex: string): Uint8Array {
  return word(BigInt(hex));
}

function selector(signature: string): Uint8Array {
  return keccak_256(utf8ToBytes(signature)).slice(0, 4);
}

const QUOTE_SIG = "quoteExactInputSingle((address,address,uint256,uint24,uint160))";
const SWAP_SIG = "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))";

export function encodeQuote(tokenIn: string, tokenOut: string, amountIn: bigint, fee: number): string {
  const data = concatBytes(
    selector(QUOTE_SIG),
    addressWord(tokenIn),
    addressWord(tokenOut),
    word(amountIn),
    word(BigInt(fee)),
    word(0n),
  );
  return `0x${bytesToHex(data)}`;
}

/** IV3SwapRouter.exactInputSingle, from Uniswap/swap-router-contracts. Deadline is not in this struct. */
export function encodeExactInputSingle(
  tokenIn: string,
  tokenOut: string,
  fee: number,
  recipient: string,
  amountIn: bigint,
  amountOutMinimum: bigint,
): Uint8Array {
  return concatBytes(
    selector(SWAP_SIG),
    addressWord(tokenIn),
    addressWord(tokenOut),
    word(BigInt(fee)),
    addressWord(recipient),
    word(amountIn),
    word(amountOutMinimum),
    word(0n),
  );
}

function readWord(data: string, index: number): bigint {
  const start = 2 + index * 64;
  return BigInt(`0x${data.slice(start, start + 64) || "0"}`);
}

export type UniswapQuote = {
  fee: number;
  fees: number[];
  tokens: string[];
  amountOut: bigint;
  amountIn: bigint;
  text: string;
  pay: Asset;
  receive: Asset;
  minimum: bigint;
  tomatoFee: bigint;
  slippageBps?: number;
};

export type JupiterQuote = {
  text: string;
  raw: Record<string, unknown>;
  outAmount: bigint;
  tomatoFee: bigint;
  feeAccount?: string;
  pay?: Asset;
  receive?: Asset;
  slippageBps?: number;
};

async function ethCall(url: string, to: string, data: string): Promise<string> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to, data }, "latest"] }),
  });
  const json = (await response.json()) as { result?: string; error?: { message?: string } };
  if (!json.result || json.result === "0x" || json.error) throw new Error(json.error?.message ?? "The relay did not answer.");
  return json.result;
}

/** The first relay that answers is enough. The handshake, not a second relay, authorizes the swap. */
async function firstCall(chain: ChainId, to: string, data: string): Promise<bigint> {
  const info = chainById(chain);
  let last = "The relay did not answer.";
  for (const url of info.endpoints) {
    try {
      return readWord(await ethCall(url, to, data), 0);
    } catch (err) {
      last = err instanceof Error ? err.message : last;
    }
  }
  throw new Error(last);
}

function formatAmount(units: bigint, decimals: number, symbol: string): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "").slice(0, 6);
  return `${frac ? `${whole}.${frac}` : whole.toString()} ${symbol}`;
}

function routerToken(chain: ChainId, asset: Asset): string {
  if (asset.token) return asset.token;
  const pool = POOL[chain];
  if (!pool) throw new Error("Uniswap v3 is not on this coin.");
  return pool.wrapped;
}

function pad32(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(data.length / 32) * 32);
  out.set(data, 0);
  return out;
}

/** Packed path from IV3SwapRouter: token, fee, token, fee, token. Fee is uint24. */
function encodePath(tokens: string[], fees: number[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let i = 0; i < tokens.length; i++) {
    parts.push(hexToBytes(tokens[i]!.slice(2)));
    if (i < fees.length) {
      const fee = fees[i]!;
      parts.push(Uint8Array.of((fee >>> 16) & 255, (fee >>> 8) & 255, fee & 255));
    }
  }
  return concatBytes(...parts);
}

function encodeQuotePath(tokens: string[], fees: number[], amountIn: bigint): string {
  const path = encodePath(tokens, fees);
  const data = concatBytes(
    selector("quoteExactInput(bytes,uint256)"),
    word(64n),
    word(amountIn),
    word(BigInt(path.length)),
    pad32(path),
  );
  return `0x${bytesToHex(data)}`;
}

/** ExactInputParams from IV3SwapRouter, field order path, recipient, amountIn, amountOutMinimum. */
function encodeExactInput(tokens: string[], fees: number[], recipient: string, amountIn: bigint, minimum: bigint): Uint8Array {
  const path = encodePath(tokens, fees);
  return concatBytes(
    selector("exactInput((bytes,address,uint256,uint256))"),
    word(32n),
    word(128n),
    addressWord(recipient),
    word(amountIn),
    word(minimum),
    word(BigInt(path.length)),
    pad32(path),
  );
}

const ADDRESS_THIS = "0x0000000000000000000000000000000000000002";

function encodeUnwrap(minimum: bigint, recipient: string): Uint8Array {
  return concatBytes(selector("unwrapWETH9(uint256,address)"), word(minimum), addressWord(recipient));
}

/** Default deadline window for SwapRouter02 multicall swaps: 5 minutes. */
export const SWAP_DEADLINE_SECONDS = 300n;

/** SwapRouter02 multicall(uint256 deadline, bytes[] data) — selector 0x5ae401dc. */
export function encodeMulticallWithDeadline(
  calls: Uint8Array[],
  deadlineSec = BigInt(Math.floor(Date.now() / 1000)) + SWAP_DEADLINE_SECONDS,
): Uint8Array {
  const heads: Uint8Array[] = [];
  const tails: Uint8Array[] = [];
  let offset = 32 * calls.length;
  for (const call of calls) {
    heads.push(word(BigInt(offset)));
    const body = concatBytes(word(BigInt(call.length)), pad32(call));
    tails.push(body);
    offset += body.length;
  }
  return concatBytes(
    selector("multicall(uint256,bytes[])"),
    word(deadlineSec),
    word(64n),
    word(BigInt(calls.length)),
    ...heads,
    ...tails,
  );
}

export async function quotePair(
  chain: ChainId,
  pay: Asset,
  receive: Asset,
  amount: string,
  slippageBps = 100,
): Promise<UniswapQuote> {
  const pool = POOL[chain];
  if (!pool) throw new Error("Uniswap v3 is not on this coin.");
  if (pay.id === receive.id) throw new Error("Choose two different assets.");
  const clampedSlippage = Math.max(1, Math.min(5000, Math.round(slippageBps)));
  const gross = amountUnits(amount, pay.decimals);
  if (gross == null || gross <= 0n) throw new Error("Enter the amount to swap.");
  const tomatoFee = /^0x[0-9a-fA-F]{40}$/.test(TOMATO_FEE_RECIPIENT) ? (gross * BigInt(TOMATO_FEE_BPS)) / 10000n : 0n;
  const amountIn = gross - tomatoFee;
  if (amountIn <= 0n) throw new Error("The amount is smaller than the Tomato swap fee.");
  const tokenIn = routerToken(chain, pay);
  const tokenOut = routerToken(chain, receive);
  const routes: { tokens: string[]; fees: number[]; label: string }[] = [];
  for (const fee of FEES) routes.push({ tokens: [tokenIn, tokenOut], fees: [fee], label: `direct ${fee / 10000}%` });
  const bridges = [pool.wrapped, pool.stable].filter((token) => token.toLowerCase() !== tokenIn.toLowerCase() && token.toLowerCase() !== tokenOut.toLowerCase());
  for (const bridge of bridges) {
    for (const left of [500, 3000]) {
      for (const right of [500, 3000]) {
        const name = bridge.toLowerCase() === pool.wrapped.toLowerCase() ? "ETH" : "USDC";
        routes.push({ tokens: [tokenIn, bridge, tokenOut], fees: [left, right], label: `through ${name}` });
      }
    }
  }
  const quoter = uniswapQuoter(chain);
  const quoted = await Promise.all(
    routes.map(async (route) => {
      try {
        const data = route.fees.length === 1 ? encodeQuote(route.tokens[0]!, route.tokens[1]!, amountIn, route.fees[0]!) : encodeQuotePath(route.tokens, route.fees, amountIn);
        const out = await firstCall(chain, quoter, data);
        return out > 0n ? { route, out } : null;
      } catch {
        return null;
      }
    }),
  );
  const best = quoted.filter((item): item is { route: (typeof routes)[number]; out: bigint } => item !== null).sort((a, b) => (a.out > b.out ? -1 : 1))[0];
  if (!best) throw new Error("Uniswap has no pool for that pair.");
  const minimum = (best.out * BigInt(10000 - clampedSlippage)) / 10000n;
  return {
    fee: best.route.fees[0]!,
    fees: best.route.fees,
    tokens: best.route.tokens,
    amountOut: best.out,
    amountIn,
    pay,
    receive,
    minimum,
    tomatoFee,
    slippageBps: clampedSlippage,
    text: `${formatAmount(best.out, receive.decimals, receive.symbol)} · ${best.route.label} · Slippage ${(clampedSlippage / 100).toFixed(2)}% · Tomato swap ${TOMATO_FEE_BPS / 100}% (${formatAmount(tomatoFee, pay.decimals, pay.symbol)} to 0x8277…2eFc)`,
  };
}

export async function readAssetBalance(chain: ChainId, holder: string, asset: Asset): Promise<bigint> {
  if (!asset.token) {
    const info = chainById(chain);
    let last = "The balance did not answer.";
    for (const url of info.endpoints) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [holder, "latest"] }),
        });
        const json = (await response.json()) as { result?: string };
        if (json.result) return BigInt(json.result);
      } catch (err) {
        last = err instanceof Error ? err.message : last;
      }
    }
    throw new Error(last);
  }
  const data = `0x${bytesToHex(concatBytes(selector("balanceOf(address)"), addressWord(holder)))}`;
  return firstCall(chain, asset.token, data);
}

function encodeApprove(spender: string, amount: bigint): Uint8Array {
  return concatBytes(selector("approve(address,uint256)"), addressWord(spender), word(amount));
}

function encodeAllowance(owner: string, spender: string): string {
  return `0x${bytesToHex(concatBytes(selector("allowance(address,address)"), addressWord(owner), addressWord(spender)))}`;
}

function encodeWithdraw(amount: bigint): Uint8Array {
  return concatBytes(selector("withdraw(uint256)"), word(amount));
}

/** Runtime bytecode hashed from Ethereum. A different contract at the same name is refused. */
export const AUDITED = [
  { name: "SwapRouter02", address: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45", hash: "6ec798e80f3a19de650826338677604e54d6664f44a33b53a20b22b1939f402e" },
  { name: "QuoterV2", address: "0x61fFE014bA17989E743c5F6cB21bF9697530B21e", hash: "06148f47d0f41a68d3bc970030a7150e5d608cfbc28d372440a2e41ce543d92b" },
  { name: "Permit2", address: "0x000000000022D473030F116dDEE9F6B43aC78BA3", hash: "c67d1657868aa5146eaf24fb879fb1fdec3d2d493b3683a61c9c2f4fb2851131" },
  { name: "v3 Factory", address: "0x1F98431c8aD98523631AE4a59f267346ea31F984", hash: "4d7b8525cd5d14343fa67a732fba5b24cddba11620ca88392f4ec6c52f91fd69" },
] as const;

export async function auditContracts(): Promise<string> {
  const info = chainById("eth");
  const lines: string[] = [];
  for (const item of AUDITED) {
    let code = "";
    let last = "The relay did not return the contract.";
    for (const url of info.endpoints) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [item.address, "latest"] }),
        });
        const json = (await response.json()) as { result?: string };
        if (json.result && json.result.length > 2) {
          code = json.result;
          break;
        }
      } catch (err) {
        last = err instanceof Error ? err.message : last;
      }
    }
    if (!code) throw new Error(last);
    const hash = bytesToHex(keccak_256(hexToBytes(code.slice(2))));
    if (hash !== item.hash) throw new Error(`${item.name} bytecode does not match the audited contract.`);
    lines.push(`${item.name} matches.`);
  }
  return lines.join(" ");
}

function swapContext(chain: ChainId, quote: UniswapQuote): string {
  const router = uniswapRouter(chain);
  return boundContext("swap", [
    chain,
    quote.pay.symbol,
    quote.receive.symbol,
    quote.amountIn.toString(),
    quote.minimum.toString(),
    quote.tokens.join(","),
    quote.fees.join(","),
    quote.tomatoFee.toString(),
    router,
  ]);
}

export function buildSwap(quote: UniswapQuote, recipient: string, deadlineSec?: bigint): Uint8Array {
  const holder = quote.receive.token ? recipient : ADDRESS_THIS;
  const swap =
    quote.tokens.length === 2
      ? encodeExactInputSingle(quote.tokens[0]!, quote.tokens[1]!, quote.fees[0]!, holder, quote.amountIn, quote.minimum)
      : encodeExactInput(quote.tokens, quote.fees, holder, quote.amountIn, quote.minimum);
  const calls = quote.receive.token ? [swap] : [swap, encodeUnwrap(quote.minimum, recipient)];
  return encodeMulticallWithDeadline(calls, deadlineSec);
}

function slotKey(bytes: Uint8Array): string {
  return `0x${bytesToHex(bytes)}`;
}

function mapSlot(key: string, slot: bigint): Uint8Array {
  return keccak_256(concatBytes(addressWord(key), word(slot)));
}

function allowanceSlot(owner: string, spender: string, slot: bigint): Uint8Array {
  return keccak_256(concatBytes(addressWord(spender), mapSlot(owner, slot)));
}

function tokenOverrides(chain: ChainId, token: string, owner: string, amount: bigint): Record<string, { stateDiff: Record<string, string> }>[] {
  const router = uniswapRouter(chain);
  const max = `0x${"ff".repeat(32)}`;
  const balance = `0x${word(amount).reduce((text, byte) => text + byte.toString(16).padStart(2, "0"), "")}`;
  const pairs: [bigint, bigint][] = [
    [0n, 1n],
    [1n, 2n],
    [9n, 10n],
  ];
  return pairs.map(([balanceSlot, allowSlot]) => ({
    [token]: {
      stateDiff: {
        [slotKey(mapSlot(owner, balanceSlot))]: balance,
        [slotKey(allowanceSlot(owner, router, allowSlot))]: max,
      },
    },
  }));
}

function decodedOut(result: string, wrapped: boolean): bigint {
  const data = result.startsWith("0x") ? result : `0x${result}`;
  if (data.length < 66) return 0n;
  if (!wrapped) return readWord(data, 0);
  const base = Number(readWord(data, 0)) / 32;
  if (!Number.isInteger(base) || base < 1) return 0n;
  const count = readWord(data, base);
  if (count < 1n) return 0n;
  const rel = Number(readWord(data, base + 1)) / 32;
  if (!Number.isInteger(rel) || rel < 0) return 0n;
  const start = base + 1 + rel;
  if (readWord(data, start) < 32n) return 0n;
  return readWord(data, start + 1);
}

/** Runs the handshake and the router call without signing. A revert is reported, not broadcast. */
export async function simulateSwap(
  chain: ChainId,
  quote: UniswapQuote,
  from: string,
  phone: string,
  handle: string,
  edSecretHex: string,
): Promise<string> {
  const router = uniswapRouter(chain);
  const context = swapContext(chain, quote);
  const card = handshake(phone, handle, edSecretHex, context);
  if (!handshakeOk(card, context)) throw new Error("The handshake did not match this swap.");
  assertClear(context);
  const balance = await readAssetBalance(chain, from, quote.pay);
  if (balance < quote.amountIn + quote.tomatoFee) throw new Error("Simulation stopped. The address does not hold enough to pay the swap and the Tomato fee.");
  const data = `0x${bytesToHex(buildSwap(quote, from))}`;
  const value = `0x${(quote.pay.token ? 0n : quote.amountIn).toString(16)}`;
  const info = chainById(chain);
  let last = "The router simulation did not answer.";
  const overrides = quote.pay.token ? tokenOverrides(chain, quote.pay.token, from, quote.amountIn + quote.tomatoFee) : [undefined];
  for (const url of info.endpoints) {
    for (const state of overrides) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "eth_call",
            params: state ? [{ from, to: router, data, value }, "latest", state] : [{ from, to: router, data, value }, "latest"],
          }),
        });
        const json = (await response.json()) as { result?: string; error?: { message?: string } };
        if (json.error) {
          last = json.error.message ?? last;
          continue;
        }
        const out = json.result ? decodedOut(json.result, true) : 0n;
        if (out <= 0n) {
          last = "The router returned nothing.";
          continue;
        }
        return `Simulation held. Handshake matched. Router returned ${formatAmount(out, quote.receive.decimals, quote.receive.symbol)}. Nothing was signed.`;
      } catch (err) {
        last = err instanceof Error ? err.message : last;
      }
    }
  }
  throw new Error(last);
}

export async function executeUniswap(
  chain: ChainId,
  quote: UniswapQuote,
  record: WalletRecord,
  mnemonic: string,
  keyring: string,
  phone: string,
  handle: string,
  edSecretHex: string,
  pace: Pace = "normal",
): Promise<string> {
  const pool = POOL[chain];
  if (!pool) throw new Error("Uniswap v3 is not on this coin.");
  const router = uniswapRouter(chain);
  const context = swapContext(chain, quote);
  const card = handshake(phone, handle, edSecretHex, context);
  if (!handshakeOk(card, context)) throw new Error("The zero-knowledge handshake did not match this swap.");
  assertClear(context);

  let nonce = await nextNonce(chain, record.address);

  // 1. Exact-amount ERC-20 approval (never unlimited MAX_UINT256) with explicit sequential nonces.
  if (quote.pay.token) {
    const allowance = await firstCall(chain, quote.pay.token, encodeAllowance(record.address, router));
    if (allowance < quote.amountIn) {
      if (quote.pay.symbol === "USDT" && allowance > 0n) {
        await broadcastCall(mnemonic, keyring, record, quote.pay.token, encodeApprove(router, 0n), 0n, 80_000n, pace, nonce);
        nonce += 1n;
      }
      await broadcastCall(mnemonic, keyring, record, quote.pay.token, encodeApprove(router, quote.amountIn), 0n, 80_000n, pace, nonce);
      nonce += 1n;
    }
  }

  // 2. Execute and confirm the swap FIRST (wrapped in multicall with 5-minute deadline).
  // A reverted swap NEVER loses the user's 0.25% network fee.
  const call = buildSwap(quote, record.address);
  const swapNote = await broadcastCall(mnemonic, keyring, record, router, call, quote.pay.token ? 0n : quote.amountIn, 500_000n, pace, nonce);
  nonce += 1n;

  const swapHash = swapNote.match(/Hash (0x[0-9a-fA-F]{64})/)?.[1];
  if (!swapHash) throw new Error("The swap broadcast did not return a transaction hash.");
  const receipt = await waitForEthReceipt(chain, swapHash);
  if (receipt.status !== "0x1") {
    throw new Error(`The swap reverted on chain (${swapHash}). No Tomato network fee was taken.`);
  }

  // 3. Settle the 0.25% fee ONLY after the swap has confirmed on chain.
  if (quote.tomatoFee > 0n && /^0x[0-9a-fA-F]{40}$/.test(TOMATO_FEE_RECIPIENT)) {
    try {
      if (quote.pay.token) {
        await broadcastCall(
          mnemonic,
          keyring,
          record,
          quote.pay.token,
          concatBytes(selector("transfer(address,uint256)"), addressWord(TOMATO_FEE_RECIPIENT), word(quote.tomatoFee)),
          0n,
          80_000n,
          pace,
          nonce,
        );
      } else {
        await broadcastCall(mnemonic, keyring, record, TOMATO_FEE_RECIPIENT, new Uint8Array(), quote.tomatoFee, 21_000n, pace, nonce);
      }
    } catch {
      return `${swapNote} Confirmed on chain. Fee settlement deferred.`;
    }
  }

  return `${swapNote} Confirmed on chain.`;
}

function readCompactU16(bytes: Uint8Array, offset: number): [number, number] {
  let value = 0;
  let shift = 0;
  let at = offset;
  while (at < bytes.length && shift <= 14) {
    const byte = bytes[at]!;
    at += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [value, at];
    shift += 7;
  }
  throw new Error("Malformed compact-u16 in Solana transaction.");
}

/**
 * Validates a serialized Solana legacy or v0 VersionedTransaction returned by Jupiter
 * before signing, preventing blind-signing of malformed or unexpected transactions.
 */
export function validateSolanaSwapTx(
  tx: Uint8Array,
  expectedFeePayer: string,
): { version: "legacy" | "v0"; feePayer: string; numSignatures: number; accountCount: number } {
  if (!(tx instanceof Uint8Array) || tx.length < 68) {
    throw new Error("Jupiter returned a truncated Solana transaction.");
  }
  const [numSignatures, sigOffset] = readCompactU16(tx, 0);
  if (numSignatures < 1 || numSignatures > 8) {
    throw new Error(`Jupiter returned an unexpected signature count (${numSignatures}).`);
  }
  const messageStart = sigOffset + numSignatures * 64;
  if (messageStart + 4 >= tx.length) {
    throw new Error("Jupiter transaction has no message payload.");
  }
  const message = tx.subarray(messageStart);
  const versioned = (message[0]! & 0x80) !== 0;
  let version: "legacy" | "v0" = "legacy";
  let headerOffset = 0;
  if (versioned) {
    const versionByte = message[0]! & 0x7f;
    if (versionByte !== 0) {
      throw new Error(`Unsupported Solana transaction version (${versionByte}).`);
    }
    version = "v0";
    headerOffset = 1;
  }
  if (message.length < headerOffset + 4) {
    throw new Error("Jupiter transaction header is truncated.");
  }
  const numRequiredSignatures = message[headerOffset]!;
  if (numRequiredSignatures < 1 || numRequiredSignatures > numSignatures) {
    throw new Error("Jupiter transaction signer header does not match signature slots.");
  }
  const [accountCount, keysStart] = readCompactU16(message, headerOffset + 3);
  if (accountCount < numRequiredSignatures || keysStart + accountCount * 32 + 32 >= message.length) {
    throw new Error("Jupiter transaction account keys or blockhash are truncated.");
  }
  const feePayerBytes = message.subarray(keysStart, keysStart + 32);
  const feePayer = base58.encode(feePayerBytes);
  if (feePayer !== expectedFeePayer) {
    throw new Error("Refusing to sign: Jupiter transaction fee payer does not match this wallet.");
  }
  const instructionsOffset = keysStart + accountCount * 32 + 32;
  const [ixCount] = readCompactU16(message, instructionsOffset);
  if (ixCount < 1) {
    throw new Error("Refusing to sign: Jupiter transaction has no instructions.");
  }
  return { version, feePayer, numSignatures, accountCount };
}

async function confirmSolanaSwap(signature: string, attempts = 12, delayMs = 1500): Promise<boolean> {
  const info = chainById("sol");
  for (let i = 0; i < attempts; i += 1) {
    for (const url of info.endpoints) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "getTransaction",
            params: [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
          }),
        });
        if (!response.ok) continue;
        const json = (await response.json()) as { result?: { meta?: { err?: unknown } } | null };
        if (json.result) return !json.result.meta?.err;
      } catch {
        // try next endpoint
      }
    }
    if (i + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return false;
}

export async function quoteJupiterPair(
  pay: Asset,
  receive: Asset,
  amount: string,
  opts?: { feeAccount?: string; slippageBps?: number },
): Promise<JupiterQuote> {
  if (pay.id === receive.id) throw new Error("Choose two different assets.");
  const units = amountUnits(amount, pay.decimals);
  if (units == null || units <= 0n) throw new Error("Enter the amount to swap.");
  const gross = units;
  const tomatoFee = pay.token == null ? (gross * BigInt(TOMATO_FEE_BPS)) / 10000n : 0n;
  const net = gross - tomatoFee;
  if (net <= 0n) throw new Error("The amount is smaller than the Tomato fee.");
  const slippageBps = Math.max(1, Math.min(5000, Math.round(opts?.slippageBps ?? 50)));
  const inputMint = pay.token ?? jupiterMint("SOL");
  const outputMint = receive.token ?? jupiterMint("SOL");
  const feeAccount = opts?.feeAccount;
  const params = new URLSearchParams({
    inputMint,
    outputMint,
    amount: (feeAccount ? gross : net).toString(),
    slippageBps: String(slippageBps),
  });
  if (feeAccount) params.set("platformFeeBps", String(TOMATO_FEE_BPS));
  const url = `https://lite-api.jup.ag/swap/v1/quote?${params.toString()}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Jupiter did not quote.");
  const json = (await response.json()) as Record<string, unknown>;
  if (typeof json.outAmount !== "string") throw new Error("Jupiter did not quote.");
  const out = BigInt(json.outAmount);
  if (out <= 0n) throw new Error("Jupiter did not quote.");
  const feeNote =
    tomatoFee > 0n
      ? ` · Tomato swap ${TOMATO_FEE_BPS / 100}% (${formatAmount(tomatoFee, pay.decimals, pay.symbol)} to 2Mato…3Gog)`
      : "";
  return {
    raw: json,
    outAmount: out,
    tomatoFee,
    feeAccount,
    pay,
    receive,
    slippageBps,
    text: `${formatAmount(out, receive.decimals, receive.symbol)} · Jupiter (${pay.symbol}→${receive.symbol}) · Slippage ${(slippageBps / 100).toFixed(2)}%${feeNote}`,
  };
}

export async function quoteJupiter(
  amount: string,
  output: Stable,
  feeAccount?: string,
  slippageBps = 50,
): Promise<JupiterQuote> {
  return quoteJupiterPair(
    { id: "native", symbol: "SOL", decimals: 9, token: null },
    { id: output.symbol, symbol: output.symbol, decimals: output.decimals, token: output.token },
    amount,
    { feeAccount, slippageBps },
  );
}

/**
 * Builds the Jupiter swap transaction and runs Solana JSON-RPC `simulateTransaction`
 * without signing or broadcasting, reporting estimated compute units or any revert error.
 */
export async function simulateSolanaSwap(
  quote: JupiterQuote,
  record: WalletRecord,
  phone: string,
  handle: string,
  edSecretHex: string,
): Promise<string> {
  const paySymbol = quote.pay?.symbol ?? "SOL";
  const recvSymbol = quote.receive?.symbol ?? "USDC";
  const recvMint = quote.receive?.token ?? jupiterMint("SOL");
  const context = boundContext("swap", ["sol", paySymbol, recvSymbol, String(quote.raw.inAmount ?? ""), quote.outAmount.toString(), recvMint]);
  const card = handshake(phone, handle, edSecretHex, context);
  if (!handshakeOk(card, context)) throw new Error("The zero-knowledge handshake did not match this swap.");
  assertClear(context);

  const swapBody: Record<string, unknown> = {
    userPublicKey: record.address,
    quoteResponse: quote.raw,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: "auto",
  };
  if (quote.feeAccount) swapBody.feeAccount = quote.feeAccount;
  const response = await fetch("https://lite-api.jup.ag/swap/v1/swap", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(swapBody),
  });
  if (!response.ok) throw new Error("Jupiter did not build the swap for simulation.");
  const json = (await response.json()) as { swapTransaction?: string };
  if (!json.swapTransaction) throw new Error("Jupiter did not return a swap transaction to simulate.");
  const binary = atob(json.swapTransaction);
  const tx = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) tx[i] = binary.charCodeAt(i);
  validateSolanaSwapTx(tx, record.address);

  const info = chainById("sol");
  let last = "Solana simulation did not answer.";
  for (const url of info.endpoints) {
    try {
      const simRes = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "simulateTransaction",
          params: [
            json.swapTransaction,
            { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" },
          ],
        }),
      });
      if (!simRes.ok) {
        last = `Solana RPC returned HTTP ${simRes.status}.`;
        continue;
      }
      const simJson = (await simRes.json()) as {
        result?: { value?: { err?: unknown; unitsConsumed?: number; logs?: string[] } };
        error?: { message?: string };
      };
      if (simJson.error) {
        last = simJson.error.message || last;
        continue;
      }
      const val = simJson.result?.value;
      if (!val) continue;
      if (val.err) {
        throw new Error(`Simulation reverted: ${typeof val.err === "string" ? val.err : JSON.stringify(val.err)}`);
      }
      const cu = val.unitsConsumed != null ? ` (${val.unitsConsumed.toLocaleString()} CU)` : "";
      return `Simulation held. Handshake matched. Solana swap ready${cu}. Nothing was signed.`;
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Simulation reverted:")) throw err;
      last = err instanceof Error ? err.message : last;
    }
  }
  throw new Error(last);
}

export async function executeJupiter(
  quote: JupiterQuote,
  output: Stable | Asset,
  record: WalletRecord,
  mnemonic: string,
  keyring: string,
  phone: string,
  handle: string,
  edSecretHex: string,
): Promise<string> {
  const paySymbol = quote.pay?.symbol ?? "SOL";
  const outputToken = output.token ?? jupiterMint("SOL");
  const context = boundContext("swap", ["sol", paySymbol, output.symbol, String(quote.raw.inAmount ?? ""), quote.outAmount.toString(), outputToken]);
  const card = handshake(phone, handle, edSecretHex, context);
  if (!handshakeOk(card, context)) throw new Error("The zero-knowledge handshake did not match this swap.");
  assertClear(context);
  const swapBody: Record<string, unknown> = {
    userPublicKey: record.address,
    quoteResponse: quote.raw,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    prioritizationFeeLamports: "auto",
  };
  if (quote.feeAccount) swapBody.feeAccount = quote.feeAccount;
  const response = await fetch("https://lite-api.jup.ag/swap/v1/swap", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(swapBody),
  });
  if (!response.ok) throw new Error("Jupiter did not build the swap.");
  const json = (await response.json()) as { swapTransaction?: string };
  if (!json.swapTransaction) throw new Error("Jupiter did not build the swap.");
  const binary = atob(json.swapTransaction);
  const tx = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) tx[i] = binary.charCodeAt(i);
  // Validate transaction structure & fee-payer BEFORE signing; never blind-sign.
  validateSolanaSwapTx(tx, record.address);
  // Broadcast the swap FIRST; never take a separate pre-swap fee before the swap succeeds.
  const swapNote = await broadcastSolana(mnemonic, keyring, record, tx);
  if (!quote.feeAccount && quote.tomatoFee > 0n && !quote.pay?.token) {
    const sigMatch = swapNote.match(/Signed on this device\. ([1-9A-HJ-NP-Za-km-z]{64,96})\./);
    if (sigMatch?.[1]) {
      const ok = await confirmSolanaSwap(sigMatch[1]).catch(() => false);
      if (ok) {
        await transferSolana(mnemonic, keyring, record, TOMATO_SOL_FEE, quote.tomatoFee).catch(() => undefined);
      }
    }
  }
  return swapNote;
}

export function jupiterMint(symbol: "SOL" | "USDC"): string {
  return symbol === "SOL" ? "So11111111111111111111111111111111111111112" : "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
}

export {
  BRIDGE_PROTOCOL,
  BRIDGE_TLS_GROUP,
  PERMIT2_ADDRESS,
  RELAY_REGISTRY,
  RELAY_SOURCES,
  UNIVERSAL_ROUTER_COMMANDS,
  applySlippage,
  bridgeRouteTag,
  computeByzantineMedianPrice,
  decodeChainlinkRound,
  decodeSlot0Price,
  decodeV3Path,
  encodeExactInputMultiHop,
  encodeMulticallDeadline,
  encodePermit2Approve,
  encodeQuoteExactInputMultiHop,
  encodeUniversalRouterExecute,
  encodeUniversalV3SwapInput,
  encodeV3Path,
  openBridgeResponse,
  resolveBridgeDins,
  sealBridgeRequest,
} from "./dins-bridge.mjs";



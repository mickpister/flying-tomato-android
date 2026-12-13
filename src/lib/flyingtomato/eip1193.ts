import { addCustomChain, chainByNumericId, endpointsFor, isValidRpcUrl } from "./chains";
import { addCustomToken } from "./tokens";
import { buildEip2255Permissions, type Eip2255Permission } from "./web3-permissions";

const USER_REJECTED = 4001;
const UNSUPPORTED_METHOD = 4200;
const DISCONNECTED = 4900;
const UNRECOGNIZED_CHAIN = 4902;
const INVALID_REQUEST = -32600;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

export class ProviderRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "ProviderRpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
  }
}

export type RequestArguments = {
  method: string;
  params?: readonly unknown[] | object;
};

export type Approve = (request: RequestArguments) => Promise<unknown>;

export type JsonRpcId = string | number | null;

export type JsonRpcPayload = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method: string;
  params?: readonly unknown[] | object;
};

export type JsonRpcErrorBody = {
  code: number;
  message: string;
  data?: unknown;
};

export type JsonRpcResult = {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorBody;
};

export type JsonRpcCallback = (error: ProviderRpcError | null, response: JsonRpcResult) => void;

type Listener = (...args: any[]) => void;

export type EthereumProviderOptions = {
  initialChainId?: string;
  origin?: string;
  getAccounts?: () => string[];
  getPermissions?: () => Eip2255Permission[];
  onChainChanged?: (hexChainId: string) => void;
  onAccountsChanged?: (accounts: string[]) => void;
  onRevokePermissions?: (params?: RequestArguments["params"]) => void;
};

export type Eip1193Provider = {
  readonly isFlyingTomato: true;
  readonly isMetaMask: true;
  readonly chainId: string;
  readonly networkVersion: string;
  readonly selectedAddress: string | null;
  isConnected(): boolean;
  request(args: RequestArguments): Promise<unknown>;
  send(
    methodOrPayload: string | JsonRpcPayload,
    paramsOrCallback?: readonly unknown[] | object | JsonRpcCallback,
  ): Promise<unknown> | void;
  sendAsync(payload: JsonRpcPayload, callback: JsonRpcCallback): void;
  on(event: string, listener: Listener): Eip1193Provider;
  once(event: string, listener: Listener): Eip1193Provider;
  addListener(event: string, listener: Listener): Eip1193Provider;
  removeListener(event: string, listener: Listener): Eip1193Provider;
  off(event: string, listener: Listener): Eip1193Provider;
  setChainId(hexChainId: string): void;
  setAccounts(nextAccounts: string[]): void;
  disconnect(reason?: string): void;
};

const SIGNATURE_METHODS = new Set([
  "personal_sign",
  "eth_signTypedData_v3",
  "eth_signTypedData_v4",
  "eth_sendTransaction",
  "eth_signTransaction",
]);

function toRpcError(error: unknown, fallback: number): ProviderRpcError {
  if (error instanceof ProviderRpcError) return error;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "number" && Number.isFinite(code)) {
      const message =
        "message" in error && typeof (error as { message?: unknown }).message === "string"
          ? (error as { message: string }).message
          : fallback === USER_REJECTED
            ? "User rejected the request."
            : "Request failed.";
      const data = "data" in error ? (error as { data?: unknown }).data : undefined;
      return new ProviderRpcError(code, message, data);
    }
  }
  if (error instanceof Error && error.message) return new ProviderRpcError(fallback, error.message);
  if (typeof error === "string" && error) return new ProviderRpcError(fallback, error);
  return new ProviderRpcError(
    fallback,
    fallback === USER_REJECTED ? "User rejected the request." : "Request failed.",
  );
}

function plainError(error: ProviderRpcError): JsonRpcErrorBody {
  const body: JsonRpcErrorBody = { code: error.code, message: error.message };
  if (error.data !== undefined) body.data = error.data;
  return body;
}

function callArgs(method: string, params: RequestArguments["params"]): RequestArguments {
  return params === undefined ? { method } : { method, params };
}

function parseHexChainId(value: unknown): { num: number; hex: string } | null {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]+$/i.test(value.trim())) return null;
  try {
    const big = BigInt(value.trim());
    if (big <= 0n || big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    const num = Number(big);
    return { num, hex: `0x${num.toString(16)}` };
  } catch {
    return null;
  }
}

function firstParamObject(params: RequestArguments["params"]): Record<string, unknown> | undefined {
  const source = Array.isArray(params) ? params[0] : params;
  if (!source || typeof source !== "object" || Array.isArray(source)) return undefined;
  return source as Record<string, unknown>;
}

function asAddressList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new ProviderRpcError(
      INTERNAL_ERROR,
      "eth_requestAccounts did not return an address array.",
    );
  }
  const next: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(item)) {
      throw new ProviderRpcError(
        INTERNAL_ERROR,
        "eth_requestAccounts returned a value that is not an address.",
      );
    }
    next.push(item);
  }
  return next;
}

function extractAccountsFromPermissions(result: unknown): string[] | null {
  if (!Array.isArray(result)) return null;
  if (result.every((item) => typeof item === "string" && /^0x[0-9a-fA-F]{40}$/.test(item))) {
    return result as string[];
  }
  for (const entry of result) {
    if (!entry || typeof entry !== "object") continue;
    const perm = entry as { parentCapability?: unknown; caveats?: Array<{ type?: unknown; value?: unknown }> };
    if (perm.parentCapability !== "eth_accounts") continue;
    const caveats = Array.isArray(perm.caveats) ? perm.caveats : [];
    for (const caveat of caveats) {
      if (caveat?.type === "restrictReturnedAccounts" && Array.isArray(caveat.value)) {
        const valid = caveat.value.filter((v): v is string => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v));
        if (valid.length > 0) return valid;
      }
    }
  }
  return null;
}

function sameAccounts(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((item, index) => item.toLowerCase() === right[index]?.toLowerCase())
  );
}

function payloadId(payload: unknown): JsonRpcId {
  if (!payload || typeof payload !== "object" || !("id" in payload)) return null;
  const id = (payload as { id?: unknown }).id;
  if (typeof id === "string" || typeof id === "number" || id === null) return id;
  return null;
}

function isPayload(value: unknown): value is JsonRpcPayload {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isCallback(value: unknown): value is JsonRpcCallback {
  return typeof value === "function";
}

function createSink(getThis: () => object) {
  const target = new EventTarget();
  const wrappers = new Map<string, Map<Listener, EventListener>>();

  function wrap(event: string, listener: Listener, once = false): EventListener {
    let bucket = wrappers.get(event);
    if (!bucket) {
      bucket = new Map();
      wrappers.set(event, bucket);
    }
    const existing = bucket.get(listener);
    if (existing) return existing;
    const wrapped: EventListener = (ev: Event) => {
      if (once) {
        target.removeEventListener(event, wrapped);
        wrappers.get(event)?.delete(listener);
      }
      const detail = (ev as CustomEvent<unknown[]>).detail;
      Reflect.apply(listener, getThis(), Array.isArray(detail) ? detail : []);
    };
    bucket.set(listener, wrapped);
    return wrapped;
  }

  return {
    on(event: string, listener: Listener) {
      if (typeof listener !== "function") throw new TypeError("Expected a listener function.");
      target.addEventListener(event, wrap(event, listener, false));
    },
    once(event: string, listener: Listener) {
      if (typeof listener !== "function") throw new TypeError("Expected a listener function.");
      target.addEventListener(event, wrap(event, listener, true));
    },
    removeListener(event: string, listener: Listener) {
      const wrapped = wrappers.get(event)?.get(listener);
      if (!wrapped) return;
      target.removeEventListener(event, wrapped);
      wrappers.get(event)?.delete(listener);
    },
    emit(event: string, ...args: unknown[]) {
      target.dispatchEvent(new CustomEvent(event, { detail: args }));
    },
  };
}

export function createEthereumProvider(approve: Approve, options?: EthereumProviderOptions): Eip1193Provider {
  if (typeof approve !== "function") throw new TypeError("approve must be a function.");

  const initialParsed = parseHexChainId(options?.initialChainId ?? "0x1") ?? { num: 1, hex: "0x1" };
  let activeChainNum = initialParsed.num;
  let activeChainHex = initialParsed.hex;
  const invokerOrigin = options?.origin ?? (typeof window !== "undefined" ? window.location.origin : "unknown");

  const slot: { provider: Eip1193Provider | null } = { provider: null };
  const events = createSink(() => slot.provider ?? slot);
  let accounts: string[] = options?.getAccounts?.().slice() ?? [];
  let connected = false;
  let rpcId = 1;

  function announceConnect() {
    if (connected) return;
    connected = true;
    events.emit("connect", { chainId: activeChainHex });
  }

  function announceDisconnect(message: string) {
    if (!connected) return;
    connected = false;
    events.emit("disconnect", new ProviderRpcError(DISCONNECTED, message));
  }

  function applyAccounts(next: string[]) {
    const changed = !sameAccounts(accounts, next);
    accounts = next.slice();
    if (changed) {
      options?.onAccountsChanged?.(accounts.slice());
      events.emit("accountsChanged", accounts.slice());
    }
  }

  function applyChain(num: number, hex: string) {
    const changed = activeChainNum !== num;
    activeChainNum = num;
    activeChainHex = hex;
    if (changed) {
      options?.onChainChanged?.(activeChainHex);
      events.emit("chainChanged", activeChainHex);
    }
  }

  async function forward(method: string, params: RequestArguments["params"]): Promise<unknown> {
    let body: string;
    try {
      body = JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method,
        params: params ?? [],
      });
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Could not encode the RPC request.";
      throw new ProviderRpcError(INTERNAL_ERROR, message);
    }

    if (typeof globalThis.fetch !== "function") {
      const message = "The provider is disconnected from all chains.";
      announceDisconnect(message);
      throw new ProviderRpcError(INTERNAL_ERROR, message);
    }

    let urls: string[];
    try {
      urls = endpointsFor(activeChainNum);
    } catch {
      urls = endpointsFor("eth");
    }

    let lastTransportError: ProviderRpcError | null = null;
    for (const url of urls) {
      let response: Response;
      try {
        response = await globalThis.fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
        });
      } catch (error) {
        const message =
          error instanceof Error && error.message
            ? error.message
            : "The provider is disconnected from all chains.";
        lastTransportError = new ProviderRpcError(INTERNAL_ERROR, message);
        continue;
      }

      if (!response.ok) {
        lastTransportError = new ProviderRpcError(
          INTERNAL_ERROR,
          `Ethereum RPC failed with HTTP ${response.status}.`,
        );
        continue;
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        lastTransportError = new ProviderRpcError(INTERNAL_ERROR, "Ethereum RPC returned invalid JSON.");
        continue;
      }

      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        lastTransportError = new ProviderRpcError(INTERNAL_ERROR, "Ethereum RPC returned an unexpected response.");
        continue;
      }

      const message = payload as {
        result?: unknown;
        error?: { code?: unknown; message?: unknown; data?: unknown };
      };
      if (message.error) {
        const code =
          typeof message.error.code === "number" && Number.isFinite(message.error.code)
            ? message.error.code
            : INTERNAL_ERROR;
        const text =
          typeof message.error.message === "string" && message.error.message
            ? message.error.message
            : "Ethereum RPC error.";
        // Preserve upstream JSON-RPC error code/data (e.g. execution reverted code 3 or -32000)
        throw new ProviderRpcError(code, text, message.error.data !== undefined ? message.error.data : message.error);
      }
      if (!("result" in message)) {
        lastTransportError = new ProviderRpcError(INTERNAL_ERROR, "Ethereum RPC response did not include a result.");
        continue;
      }

      announceConnect();
      return message.result;
    }

    const err = lastTransportError ?? new ProviderRpcError(INTERNAL_ERROR, "The provider is disconnected from all chains.");
    announceDisconnect(err.message);
    throw err;
  }

  async function ask(method: string, params: RequestArguments["params"]): Promise<unknown> {
    try {
      return await approve(callArgs(method, params));
    } catch (error) {
      throw toRpcError(error, USER_REJECTED);
    }
  }

  function switchChain(params: RequestArguments["params"]): null {
    const obj = firstParamObject(params);
    const parsed = parseHexChainId(obj?.chainId);
    if (!parsed) {
      throw new ProviderRpcError(
        INVALID_PARAMS,
        "Expected a 0x-prefixed hexadecimal chainId in wallet_switchEthereumChain.",
      );
    }
    const target = chainByNumericId(parsed.num);
    if (!target) {
      throw new ProviderRpcError(
        UNRECOGNIZED_CHAIN,
        `Unrecognized chain ID "${parsed.hex}". Try adding the chain using wallet_addEthereumChain first.`,
        { chainId: parsed.hex },
      );
    }
    applyChain(parsed.num, parsed.hex);
    return null;
  }

  async function addChain(params: RequestArguments["params"]): Promise<null> {
    const obj = firstParamObject(params);
    if (!obj) throw new ProviderRpcError(INVALID_PARAMS, "wallet_addEthereumChain requires a chain parameter object.");
    const parsed = parseHexChainId(obj.chainId);
    if (!parsed) throw new ProviderRpcError(INVALID_PARAMS, "Invalid hexadecimal chainId.");
    const chainName = typeof obj.chainName === "string" ? obj.chainName.trim() : "";
    if (!chainName) throw new ProviderRpcError(INVALID_PARAMS, "chainName is required.");
    const rpcUrls = Array.isArray(obj.rpcUrls)
      ? obj.rpcUrls.filter((u): u is string => typeof u === "string" && isValidRpcUrl(u))
      : [];
    if (rpcUrls.length === 0) {
      throw new ProviderRpcError(INVALID_PARAMS, "At least one valid https:// RPC URL is required.");
    }
    const native = (obj.nativeCurrency && typeof obj.nativeCurrency === "object"
      ? obj.nativeCurrency
      : {}) as { name?: unknown; symbol?: unknown; decimals?: unknown };
    const symbol = typeof native.symbol === "string" && native.symbol.trim() ? native.symbol.trim() : "ETH";
    const decimals = typeof native.decimals === "number" && Number.isInteger(native.decimals) ? native.decimals : 18;
    const explorerUrls = Array.isArray(obj.blockExplorerUrls)
      ? obj.blockExplorerUrls.filter((u): u is string => typeof u === "string" && isValidRpcUrl(u))
      : [];

    await ask("wallet_addEthereumChain", params);
    addCustomChain({
      chainId: parsed.num,
      name: chainName,
      rpcUrls,
      symbol,
      decimals,
      blockExplorerUrl: explorerUrls[0],
    });
    applyChain(parsed.num, parsed.hex);
    return null;
  }

  async function watchAsset(params: RequestArguments["params"]): Promise<boolean> {
    const obj = firstParamObject(params);
    if (!obj) throw new ProviderRpcError(INVALID_PARAMS, "wallet_watchAsset requires parameters.");
    const assetType = typeof obj.type === "string" ? obj.type.toUpperCase() : "";
    if (assetType !== "ERC20") {
      throw new ProviderRpcError(UNSUPPORTED_METHOD, `Asset type "${String(obj.type ?? "")}" is not supported.`);
    }
    const opts = (obj.options && typeof obj.options === "object" ? obj.options : null) as {
      address?: unknown;
      symbol?: unknown;
      decimals?: unknown;
      image?: unknown;
    } | null;
    const address = typeof opts?.address === "string" ? opts.address.trim() : "";
    const symbol = typeof opts?.symbol === "string" ? opts.symbol.trim() : "";
    const decimals = typeof opts?.decimals === "number" ? opts.decimals : Number(opts?.decimals ?? 18);
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
      throw new ProviderRpcError(INVALID_PARAMS, "Invalid ERC-20 token address.");
    }
    if (!symbol || symbol.length > 16) {
      throw new ProviderRpcError(INVALID_PARAMS, "Invalid ERC-20 token symbol.");
    }
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
      throw new ProviderRpcError(INVALID_PARAMS, "Invalid ERC-20 token decimals.");
    }

    await ask("wallet_watchAsset", params);
    const activeChain = chainByNumericId(activeChainNum);
    addCustomToken({
      chain: activeChain?.id ?? `evm-${activeChainNum}`,
      chainId: activeChainNum,
      address,
      symbol,
      name: symbol,
      decimals,
      kind: "erc20",
      image: typeof opts?.image === "string" ? opts.image : undefined,
      custom: true,
    });
    return true;
  }

  async function requestAccounts(params: RequestArguments["params"]): Promise<string[]> {
    const next = asAddressList(await ask("eth_requestAccounts", params));
    applyAccounts(next);
    return accounts.slice();
  }

  async function requestPermissions(params: RequestArguments["params"]): Promise<Eip2255Permission[]> {
    const result = await ask("wallet_requestPermissions", params);
    const extracted = extractAccountsFromPermissions(result) ?? options?.getAccounts?.() ?? [];
    if (extracted.length > 0) {
      applyAccounts(extracted);
    }
    const built = buildEip2255Permissions(invokerOrigin, accounts);
    return built;
  }

  function getPermissions(): Eip2255Permission[] {
    if (options?.getPermissions) return options.getPermissions();
    return buildEip2255Permissions(invokerOrigin, accounts);
  }

  function revokePermissions(params: RequestArguments["params"]): null {
    applyAccounts([]);
    options?.onRevokePermissions?.(params);
    return null;
  }

  async function request(args: RequestArguments): Promise<unknown> {
    if (
      !args ||
      typeof args !== "object" ||
      typeof args.method !== "string" ||
      args.method.length === 0
    ) {
      throw new ProviderRpcError(INVALID_REQUEST, "Invalid request.");
    }
    const { method, params } = args;
    switch (method) {
      case "eth_chainId":
        return activeChainHex;
      case "net_version":
        return String(activeChainNum);
      case "eth_accounts": {
        if (options?.getAccounts) {
          const live = options.getAccounts();
          if (live.length > 0 || accounts.length === 0) return live.slice();
        }
        return accounts.slice();
      }
      case "eth_sign":
        throw new ProviderRpcError(
          UNSUPPORTED_METHOD,
          "Legacy eth_sign is disabled for security. Use personal_sign or eth_signTypedData_v4 instead.",
        );
      case "wallet_switchEthereumChain":
        return switchChain(params);
      case "wallet_addEthereumChain":
        return addChain(params);
      case "wallet_watchAsset":
        return watchAsset(params);
      case "eth_requestAccounts":
        return requestAccounts(params);
      case "wallet_requestPermissions":
        return requestPermissions(params);
      case "wallet_getPermissions":
        return getPermissions();
      case "wallet_revokePermissions":
        return revokePermissions(params);
      default:
        break;
    }
    if (SIGNATURE_METHODS.has(method)) return ask(method, params);
    return forward(method, params);
  }

  function sendAsync(payload: JsonRpcPayload, callback: JsonRpcCallback): void {
    const id = payloadId(payload);
    const method = isPayload(payload) && typeof payload.method === "string" ? payload.method : "";
    const params = isPayload(payload) ? payload.params : undefined;
    void request({ method, params })
      .then(
        (result) => {
          callback(null, { jsonrpc: "2.0", id, result });
        },
        (error: unknown) => {
          const rpc = toRpcError(error, INTERNAL_ERROR);
          callback(rpc, { jsonrpc: "2.0", id, error: plainError(rpc) });
        },
      )
      .catch(() => undefined);
  }

  function send(
    methodOrPayload: string | JsonRpcPayload,
    paramsOrCallback?: readonly unknown[] | object | JsonRpcCallback,
  ): Promise<unknown> | void {
    if (typeof methodOrPayload === "string") {
      const params = isCallback(paramsOrCallback) ? undefined : paramsOrCallback;
      return request({ method: methodOrPayload, params });
    }
    if (isCallback(paramsOrCallback)) {
      sendAsync(methodOrPayload, paramsOrCallback);
      return;
    }
    const id = payloadId(methodOrPayload);
    return request({
      method:
        isPayload(methodOrPayload) && typeof methodOrPayload.method === "string"
          ? methodOrPayload.method
          : "",
      params: isPayload(methodOrPayload) ? methodOrPayload.params : undefined,
    }).then((result) => ({ jsonrpc: "2.0" as const, id, result }));
  }

  const provider: Eip1193Provider = {
    isFlyingTomato: true,
    isMetaMask: true,
    get chainId() {
      return activeChainHex;
    },
    get networkVersion() {
      return String(activeChainNum);
    },
    get selectedAddress() {
      return accounts[0] ?? null;
    },
    isConnected() {
      return connected;
    },
    request,
    send,
    sendAsync,
    on(event, listener) {
      events.on(event, listener);
      return provider;
    },
    once(event, listener) {
      events.once(event, listener);
      return provider;
    },
    addListener(event, listener) {
      events.on(event, listener);
      return provider;
    },
    removeListener(event, listener) {
      events.removeListener(event, listener);
      return provider;
    },
    off(event, listener) {
      events.removeListener(event, listener);
      return provider;
    },
    setChainId(hexChainId: string) {
      const parsed = parseHexChainId(hexChainId);
      if (parsed) applyChain(parsed.num, parsed.hex);
    },
    setAccounts(nextAccounts: string[]) {
      applyAccounts(nextAccounts);
    },
    disconnect(reason = "The provider disconnected.") {
      applyAccounts([]);
      announceDisconnect(reason);
    },
  };
  slot.provider = provider;

  queueMicrotask(() => {
    announceConnect();
  });

  return provider;
}

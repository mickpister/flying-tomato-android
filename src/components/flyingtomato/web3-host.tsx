import { useEffect, useRef, useState } from "react";
import { base58 } from "@scure/base";
import { hexToBytes } from "@noble/hashes/utils.js";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { chainByNumericId } from "@/lib/flyingtomato/chains";
import { createEthereumProvider, ProviderRpcError, type Eip1193Provider } from "@/lib/flyingtomato/eip1193";
import { broadcastSolanaRaw, createSolanaProvider, type SolanaProvider, type SolanaSendOptions } from "@/lib/flyingtomato/solana-provider";
import { registerSolanaWalletStandard } from "@/lib/flyingtomato/solana-wallet-standard";
import {
  sendEth,
  signEthTransaction,
  signPersonal,
  signSolanaMessage,
  signSolanaTransaction,
  signTypedV4,
  type EthTxInput,
} from "@/lib/flyingtomato/web3-sign";
import {
  buildEip2255Permissions,
  getEthPermissions,
  getPermittedEthAccounts,
  grantEthAccounts,
  grantSolAccount,
  isSolOriginTrusted,
  onPermissionsChanged,
  revokeOrigin,
} from "@/lib/flyingtomato/web3-permissions";
import { recordTx } from "@/lib/flyingtomato/tx-history";
import type { Pace } from "@/lib/flyingtomato/wallets";
import { noteParty, ping, readParties } from "@/lib/flyingtomato/alerts";
import { MASCOT_ICON_DATA_URI } from "@/lib/flyingtomato/mascot-icon";
import { Web3Approve, type Web3ApproveRequest } from "./web3-approve";

const EIP6963_INFO = Object.freeze({
  uuid: "f171a700-70a7-4000-8000-000000000001",
  name: "Flying Tomato",
  icon: MASCOT_ICON_DATA_URI,
  rdns: "app.flyingtomato",
});

const READ_ONLY_METHODS = new Set([
  "eth_chainid",
  "net_version",
  "eth_accounts",
  "eth_call",
  "eth_getbalance",
  "eth_blocknumber",
  "eth_estimategas",
  "eth_gasprice",
  "eth_maxpriorityfeepergas",
  "eth_feehistory",
  "eth_getcode",
  "eth_getlogs",
  "eth_getstorageat",
  "eth_gettransactionbyhash",
  "eth_gettransactionreceipt",
  "eth_gettransactioncount",
  "eth_getblockbynumber",
  "eth_getblockbyhash",
  "wallet_getpermissions",
  "web3_clientversion",
]);

type QueuedDecision = { yes: boolean; pace?: Pace };

type QueuedAsk = {
  request: Web3ApproveRequest;
  resolve: (decision: QueuedDecision) => void;
  reject: (err: unknown) => void;
};

type TomatoNativeBridge = {
  web3Answer?: (id: string, ok: string, payload: string) => void;
  setVaultUnlocked?: (unlocked: boolean) => void;
};

function nativeBridge(): TomatoNativeBridge | undefined {
  return (window as unknown as { Tomato?: TomatoNativeBridge }).Tomato;
}

function detailOf(params: unknown): string {
  try {
    const text = JSON.stringify(params);
    return text.length > 420 ? `${text.slice(0, 420)}…` : text;
  } catch {
    return "";
  }
}

function chainLabelFor(method: string, activeChainIdHex: string): string {
  const name = method.trim().toLowerCase();
  if (
    name === "connect" ||
    name === "signmessage" ||
    name === "signtransaction" ||
    name === "signalltransactions" ||
    name === "signandsendtransaction"
  ) {
    return "Solana Mainnet";
  }
  try {
    const num = Number(BigInt(activeChainIdHex));
    const info = chainByNumericId(num);
    if (info) return `${info.name} (Chain ID ${num})`;
    return `EVM Chain ID ${num}`;
  } catch {
    return "Ethereum Mainnet (Chain ID 1)";
  }
}

function bytesOf(value: string): Uint8Array {
  const clean = value.trim();
  if (/^0x([0-9a-fA-F]{2})+$/i.test(clean)) {
    return hexToBytes(clean.slice(2));
  }
  return base58.decode(clean);
}

function extractPersonalMessage(params: unknown, ethAddress: string): string {
  const list = Array.isArray(params) ? params.map(String) : [];
  if (list.length === 0) return "";
  if (list.length === 1) return list[0]!;
  if (list[0]!.toLowerCase() === ethAddress.toLowerCase()) return list[1]!;
  if (list[1]!.toLowerCase() === ethAddress.toLowerCase()) return list[0]!;
  if (/^0x[0-9a-fA-F]{40}$/.test(list[0]!) && !/^0x[0-9a-fA-F]{40}$/.test(list[1]!)) return list[1]!;
  return list[0]!;
}

function serializeRpcError(err: unknown): string {
  if (err instanceof ProviderRpcError) {
    return JSON.stringify({ code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) });
  }
  if (err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "number") {
    const e = err as { code: number; message?: string; data?: unknown };
    return JSON.stringify({ code: e.code, message: e.message || "Request failed.", ...(e.data !== undefined ? { data: e.data } : {}) });
  }
  const message = err instanceof Error && err.message ? err.message : "Rejected.";
  return JSON.stringify({ code: 4001, message });
}

export function Web3Host() {
  const secrets = useFlyingTomato((s) => s.secrets);
  const [ask, setAsk] = useState<Web3ApproveRequest | null>(null);
  const queueRef = useRef<QueuedAsk[]>([]);
  const secretsRef = useRef(secrets);
  const ethProviderRef = useRef<Eip1193Provider | null>(null);
  const solProviderRef = useRef<SolanaProvider | null>(null);
  const activeChainRef = useRef("0x1");

  secretsRef.current = secrets;

  // Emit accountsChanged([]) / disconnect when the vault locks, and update Android native lock guard.
  useEffect(() => {
    const unlocked = Boolean(secrets);
    try {
      nativeBridge()?.setVaultUnlocked?.(unlocked);
    } catch {
      // ignore if native bridge absent
    }
    if (!unlocked) {
      ethProviderRef.current?.disconnect("Wallet locked.");
      solProviderRef.current?.setAccount(null);
      while (queueRef.current.length > 0) {
        const pending = queueRef.current.shift();
        pending?.reject(new ProviderRpcError(4100, "Wallet locked."));
      }
      setAsk(null);
    }
  }, [secrets]);

  function syncHead() {
    const head = queueRef.current[0];
    setAsk(head ? { ...head.request, queued: queueRef.current.length } : null);
  }

  function resolveHead(decision: QueuedDecision) {
    const head = queueRef.current.shift();
    syncHead();
    head?.resolve(decision);
  }

  async function fulfill(
    method: string,
    params: unknown,
    origin: string,
    opts?: { pace?: Pace },
  ): Promise<unknown> {
    const session = secretsRef.current;
    if (!session) throw new ProviderRpcError(4100, "Unlock Flying Tomato first.");
    const wallets = useFlyingTomato.getState().listWallets();
    const eth = wallets.find((item) => item.chain === "eth") ?? wallets.find((item) => item.address.startsWith("0x"));
    const sol = wallets.find((item) => item.chain === "sol");
    const name = method.toLowerCase();
    const activeChainNum = Number(BigInt(activeChainRef.current || "0x1"));

    if (name === "eth_sign") {
      throw new ProviderRpcError(
        4200,
        "Legacy eth_sign is disabled for security. Use personal_sign or eth_signTypedData_v4 instead.",
      );
    }

    if (name === "eth_requestaccounts") {
      if (!eth) throw new ProviderRpcError(4100, "No Ethereum wallet on this phone.");
      grantEthAccounts(origin, [eth.address], activeChainRef.current);
      return [eth.address];
    }

    if (name === "wallet_requestpermissions") {
      if (!eth) throw new ProviderRpcError(4100, "No Ethereum wallet on this phone.");
      grantEthAccounts(origin, [eth.address], activeChainRef.current);
      return buildEip2255Permissions(origin, [eth.address]);
    }

    if (name === "wallet_getpermissions") {
      return getEthPermissions(origin);
    }

    if (name === "wallet_revokepermissions") {
      revokeOrigin(origin, "eth");
      return null;
    }

    if (name === "wallet_addethereumchain" || name === "wallet_watchasset") {
      // Actual persistence happens inside eip1193.ts after approve resolves; return approval acknowledgement.
      return true;
    }

    if (name === "personal_sign") {
      if (!eth) throw new ProviderRpcError(4100, "No Ethereum wallet on this phone.");
      const message = extractPersonalMessage(params, eth.address);
      return signPersonal(session.mnemonic, session.keyring, eth, message);
    }

    if (name === "eth_signtypeddata_v4" || name === "eth_signtypeddata_v3") {
      if (!eth) throw new ProviderRpcError(4100, "No Ethereum wallet on this phone.");
      const list = Array.isArray(params) ? params : [];
      const typed =
        list.find((item) => typeof item === "string" && item.includes("primaryType")) ??
        list.find((item) => item && typeof item === "object" && "primaryType" in item) ??
        list[1] ??
        list[0];
      return signTypedV4(
        session.mnemonic,
        session.keyring,
        eth,
        typeof typed === "string" ? typed : JSON.stringify(typed),
        activeChainNum,
      );
    }

    if (name === "eth_sendtransaction" || name === "eth_signtransaction") {
      if (!eth) throw new ProviderRpcError(4100, "No Ethereum wallet on this phone.");
      const rawTx = (Array.isArray(params) ? params[0] : params) as EthTxInput | undefined;
      if (!rawTx || typeof rawTx !== "object") {
        throw new ProviderRpcError(-32602, "Transaction object is required.");
      }
      const txInput: EthTxInput = {
        ...rawTx,
        chainId: rawTx.chainId ?? activeChainNum,
        pace: opts?.pace ?? rawTx.pace ?? "normal",
      };
      if (name === "eth_signtransaction") {
        const signed = await signEthTransaction(session.mnemonic, session.keyring, eth, txInput);
        return signed.raw;
      }
      const signedPreview = await signEthTransaction(session.mnemonic, session.keyring, eth, txInput);
      const hash = await sendEth(session.mnemonic, session.keyring, eth, {
        ...txInput,
        nonce: `0x${signedPreview.nonce.toString(16)}`,
        gas: `0x${signedPreview.gasLimit.toString(16)}`,
        ...(signedPreview.maxFeePerGas !== undefined ? { maxFeePerGas: `0x${signedPreview.maxFeePerGas.toString(16)}` } : {}),
        ...(signedPreview.maxPriorityFeePerGas !== undefined
          ? { maxPriorityFeePerGas: `0x${signedPreview.maxPriorityFeePerGas.toString(16)}` }
          : {}),
      });
      const chainInfo = chainByNumericId(signedPreview.chainId);
      const symbol = chainInfo?.symbol ?? "ETH";
      const valWei = txInput.value && txInput.value !== "0x" ? BigInt(txInput.value) : 0n;
      recordTx({
        hash,
        chain: chainInfo?.id ?? `evm-${signedPreview.chainId}`,
        chainId: signedPreview.chainId,
        kind: "evm",
        from: eth.address,
        to: txInput.to || "(contract deploy)",
        value: `${(Number(valWei) / 1e18).toFixed(6).replace(/\.?0+$/, "") || "0"} ${symbol}`,
        symbol,
        method: "eth_sendTransaction",
        nonce: Number(signedPreview.nonce),
        maxFeePerGas: signedPreview.maxFeePerGas?.toString(),
        maxPriorityFeePerGas: signedPreview.maxPriorityFeePerGas?.toString(),
        gasLimit: signedPreview.gasLimit.toString(),
        data: txInput.data || "0x",
        rawValueWei: valWei.toString(),
        origin,
      });
      return hash;
    }

    if (name === "connect") {
      if (!sol) throw new ProviderRpcError(4100, "No Solana wallet on this phone.");
      grantSolAccount(origin, sol.address);
      return sol.address;
    }

    if (name === "signmessage") {
      if (!sol) throw new ProviderRpcError(4100, "No Solana wallet on this phone.");
      const encoded =
        typeof params === "object" && params && "message" in params
          ? String((params as { message: unknown }).message)
          : "";
      return base58.encode(signSolanaMessage(session.mnemonic, session.keyring, sol, bytesOf(encoded)));
    }

    if (name === "signalltransactions") {
      if (!sol) throw new ProviderRpcError(4100, "No Solana wallet on this phone.");
      const list =
        typeof params === "object" && params && "txs" in params && Array.isArray((params as { txs: unknown }).txs)
          ? (params as { txs: unknown[] }).txs.map(String)
          : [];
      return list.map((encoded) => base58.encode(signSolanaTransaction(session.mnemonic, session.keyring, sol, bytesOf(encoded))));
    }

    if (name === "signtransaction" || name === "signandsendtransaction") {
      if (!sol) throw new ProviderRpcError(4100, "No Solana wallet on this phone.");
      const obj = (typeof params === "object" && params ? params : {}) as {
        tx?: unknown;
        sendOptions?: SolanaSendOptions;
      };
      const encoded = obj.tx != null ? String(obj.tx) : "";
      const signed = signSolanaTransaction(session.mnemonic, session.keyring, sol, bytesOf(encoded));
      if (name === "signtransaction") return base58.encode(signed);
      const sig = await broadcastSolanaRaw(signed, obj.sendOptions);
      recordTx({
        hash: sig,
        chain: "sol",
        kind: "sol",
        from: sol.address,
        to: "Solana dApp",
        value: "Solana tx",
        symbol: "SOL",
        method: "signAndSendTransaction",
        origin,
      });
      return sig;
    }

    throw new ProviderRpcError(4200, "This phone does not support that method.");
  }

  const fulfillRef = useRef(fulfill);
  fulfillRef.current = fulfill;

  useEffect(() => {
    let alive = true;
    const defaultOrigin = typeof window !== "undefined" ? window.location.origin : "unknown";

    const approveWithOrigin = async (
      request: { method: string; params?: unknown },
      origin = defaultOrigin,
    ): Promise<unknown> => {
      const name = request.method.trim().toLowerCase();

      // Safely refuse legacy eth_sign before even popping a modal.
      if (name === "eth_sign") {
        throw new ProviderRpcError(
          4200,
          "Legacy eth_sign is disabled for security. Use personal_sign or eth_signTypedData_v4 instead.",
        );
      }

      // Silent auto-connect for Phantom / Wallet Standard `connect({ onlyIfTrusted: true })`
      if (name === "connect") {
        const onlyIfTrusted = Boolean(
          request.params &&
            typeof request.params === "object" &&
            "onlyIfTrusted" in request.params &&
            (request.params as { onlyIfTrusted?: unknown }).onlyIfTrusted,
        );
        if (onlyIfTrusted) {
          if (!secretsRef.current || !isSolOriginTrusted(origin)) {
            throw new ProviderRpcError(4001, "Origin is not trusted for silent connection.");
          }
          return fulfillRef.current(request.method, request.params, origin);
        }
      }

      const display: Web3ApproveRequest = {
        method: request.method,
        detail: detailOf(request.params),
        origin,
        chain: chainLabelFor(request.method, activeChainRef.current),
        params: request.params,
      };
      let waitingTimer: number | undefined;
      try {
        const decision = await new Promise<QueuedDecision>((resolve, reject) => {
          const item: QueuedAsk = { request: display, resolve, reject };
          queueRef.current.push(item);
          syncHead();
          waitingTimer = window.setTimeout(() => {
            if (queueRef.current.includes(item) && readParties().length) {
              ping("pay", "Payment waiting", "No action yet.");
            }
          }, 20000);
        });
        if (!alive) throw new ProviderRpcError(4001, "The page closed.");
        if (!decision.yes) throw new ProviderRpcError(4001, "User rejected the request.");
        const result = await fulfillRef.current(request.method, request.params, origin, { pace: decision.pace });
        if ((name === "connect" || name === "eth_requestaccounts") && typeof result === "string") {
          noteParty({ kind: "site", name: origin, address: result });
        }
        if (name === "eth_requestaccounts" && Array.isArray(result) && typeof result[0] === "string") {
          noteParty({ kind: "site", name: origin, address: result[0] });
        }
        return result;
      } finally {
        if (waitingTimer !== undefined) window.clearTimeout(waitingTimer);
      }
    };

    const approve = (request: { method: string; params?: unknown }) => approveWithOrigin(request, defaultOrigin);

    const ethereum = createEthereumProvider(approve, {
      initialChainId: activeChainRef.current,
      origin: defaultOrigin,
      getAccounts: () => (secretsRef.current ? getPermittedEthAccounts(defaultOrigin) : []),
      getPermissions: () => (secretsRef.current ? getEthPermissions(defaultOrigin) : []),
      onChainChanged: (hex) => {
        activeChainRef.current = hex;
      },
      onRevokePermissions: () => {
        revokeOrigin(defaultOrigin, "eth");
      },
    });
    const solana = createSolanaProvider(approve);

    ethProviderRef.current = ethereum;
    solProviderRef.current = solana;

    const unsubscribePerms = onPermissionsChanged((event) => {
      if (event.action !== "revoke") return;
      if (event.scope === "eth" || event.scope === "all") {
        ethereum.setAccounts([]);
      }
      if (event.scope === "sol" || event.scope === "all") {
        solana.setAccount(null);
      }
    });

    // Register Solana Wallet Standard alongside Phantom & EIP-6963
    const walletStandard = registerSolanaWalletStandard(solana, window);

    const win = window as unknown as {
      ethereum?: unknown;
      solana?: unknown;
      phantom?: { solana?: unknown };
      flyingTomato?: {
        ethereum: Eip1193Provider;
        solana: SolanaProvider;
        requestFromOrigin: (chain: "eth" | "sol", method: string, params: unknown, origin: string) => Promise<unknown>;
      };
      __tomatoSign?: (raw: string) => void;
      __tomatoRpc?: (raw: string) => void;
    };

    // Helper for dApp browser iframe & Android WebView with explicit dApp origin
    const requestFromOrigin = async (
      chain: "eth" | "sol",
      method: string,
      params: unknown,
      origin: string,
    ): Promise<unknown> => {
      const lower = method.trim().toLowerCase();
      if (chain === "eth") {
        if (lower === "eth_accounts") {
          return secretsRef.current ? getPermittedEthAccounts(origin) : [];
        }
        if (lower === "wallet_getpermissions") {
          return secretsRef.current ? getEthPermissions(origin) : [];
        }
        if (lower === "wallet_revokepermissions") {
          revokeOrigin(origin, "eth");
          return null;
        }
        if (lower === "wallet_switchethereumchain") {
          return ethereum.request({ method, params: params as readonly unknown[] | object | undefined });
        }
        if (READ_ONLY_METHODS.has(lower)) {
          return ethereum.request({ method, params: params as readonly unknown[] | object | undefined });
        }
        if (lower === "wallet_addethereumchain" || lower === "wallet_watchasset") {
          // Route user confirmation with real dApp origin, then apply in eip1193 provider
          const tempProvider = createEthereumProvider((req) => approveWithOrigin(req, origin), {
            initialChainId: activeChainRef.current,
            origin,
            onChainChanged: (hex) => {
              activeChainRef.current = hex;
              ethereum.setChainId(hex);
            },
          });
          return tempProvider.request({ method, params: params as readonly unknown[] | object | undefined });
        }
        return approveWithOrigin({ method, params }, origin);
      }
      return approveWithOrigin({ method, params }, origin);
    };

    // Always expose under our dedicated namespace without clobbering installed wallets.
    win.flyingTomato = { ethereum, solana, requestFromOrigin };

    // Announce via EIP-6963 so multi-wallet dApps discover Flying Tomato cleanly.
    const announceEip6963 = () => {
      window.dispatchEvent(
        new CustomEvent("eip6963:announceProvider", {
          detail: Object.freeze({ info: EIP6963_INFO, provider: ethereum }),
        }),
      );
    };
    window.addEventListener("eip6963:requestProvider", announceEip6963);
    announceEip6963();

    // Only populate legacy globals if no other wallet provider already defined them.
    if (win.ethereum == null) {
      win.ethereum = ethereum;
    }
    if (win.solana == null) {
      win.solana = solana;
      if (win.phantom == null) {
        win.phantom = { solana };
      }
    }

    // Route __tomatoSign through approveWithOrigin (Web3Approve) with real dApp origin — NEVER bypass!
    win.__tomatoSign = (raw: string) => {
      let body: { id: string; method: string; params?: unknown; origin?: string; chain?: "eth" | "sol" };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        return;
      }
      const dappOrigin = typeof body.origin === "string" && body.origin.trim() ? body.origin.trim() : "unknown";
      const chain: "eth" | "sol" =
        body.chain === "sol" ||
        ["connect", "signmessage", "signtransaction", "signalltransactions", "signandsendtransaction"].includes(
          body.method.toLowerCase(),
        )
          ? "sol"
          : "eth";
      void requestFromOrigin(chain, body.method, body.params, dappOrigin)
        .then((result) => {
          nativeBridge()?.web3Answer?.(body.id, "1", JSON.stringify(result));
        })
        .catch((err: unknown) => {
          nativeBridge()?.web3Answer?.(body.id, "0", serializeRpcError(err));
        });
    };

    // Read-only RPC dispatcher for Android WebView — never pops an approval prompt!
    win.__tomatoRpc = (raw: string) => {
      let body: { id: string; method: string; params?: unknown; origin?: string };
      try {
        body = JSON.parse(raw) as typeof body;
      } catch {
        return;
      }
      const lower = (body.method || "").trim().toLowerCase();
      const dappOrigin = typeof body.origin === "string" && body.origin.trim() ? body.origin.trim() : "unknown";
      const run = async (): Promise<unknown> => {
        if (!READ_ONLY_METHODS.has(lower)) {
          throw new ProviderRpcError(4200, "Method requires user approval.");
        }
        if (lower === "eth_accounts") {
          return secretsRef.current ? getPermittedEthAccounts(dappOrigin) : [];
        }
        if (lower === "wallet_getpermissions") {
          return secretsRef.current ? getEthPermissions(dappOrigin) : [];
        }
        return ethereum.request({
          method: body.method,
          params: body.params as readonly unknown[] | object | undefined,
        });
      };
      void run()
        .then((result) => {
          nativeBridge()?.web3Answer?.(body.id, "1", JSON.stringify(result));
        })
        .catch((err: unknown) => {
          nativeBridge()?.web3Answer?.(body.id, "0", serializeRpcError(err));
        });
    };

    return () => {
      alive = false;
      unsubscribePerms();
      walletStandard.unregister();
      window.removeEventListener("eip6963:requestProvider", announceEip6963);
      while (queueRef.current.length > 0) {
        const pending = queueRef.current.shift();
        pending?.reject(new ProviderRpcError(4001, "The page closed."));
      }
      setAsk(null);
    };
  }, []);

  return (
    <div className="fixed inset-x-0 top-14 z-40 px-3">
      <Web3Approve
        request={ask}
        onYes={(opts) => resolveHead({ yes: true, pace: opts?.pace })}
        onNo={() => resolveHead({ yes: false })}
      />
    </div>
  );
}

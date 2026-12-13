import { base58 } from "@scure/base";
import { MASCOT_ICON_DATA_URI } from "./mascot-icon";
import type { SolanaProvider, SolanaSendOptions } from "./solana-provider";

export const SOLANA_CHAINS = ["solana:mainnet", "solana:devnet", "solana:testnet"] as const;

export const WALLET_STANDARD_ICON = MASCOT_ICON_DATA_URI;

export type StandardWalletAccount = {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly string[];
  readonly features: readonly string[];
};

export type StandardChangeProperties = {
  readonly accounts?: readonly StandardWalletAccount[];
};

type StandardChangeListener = (properties: StandardChangeProperties) => void;

export type StandardSolanaWallet = {
  readonly version: "1.0.0";
  readonly name: string;
  readonly icon: string;
  readonly chains: readonly string[];
  readonly accounts: readonly StandardWalletAccount[];
  readonly features: {
    readonly "standard:connect": {
      readonly version: "1.0.0";
      connect(input?: { silent?: boolean }): Promise<{ readonly accounts: readonly StandardWalletAccount[] }>;
    };
    readonly "standard:disconnect": {
      readonly version: "1.0.0";
      disconnect(): Promise<void>;
    };
    readonly "standard:events": {
      readonly version: "1.0.0";
      on(event: "change", listener: StandardChangeListener): () => void;
    };
    readonly "solana:signTransaction": {
      readonly version: "1.0.0";
      readonly supportedTransactionVersions: readonly ("legacy" | 0)[];
      signTransaction(
        ...inputs: Array<{ transaction: Uint8Array; account?: StandardWalletAccount; chain?: string }>
      ): Promise<Array<{ readonly signedTransaction: Uint8Array }>>;
    };
    readonly "solana:signAndSendTransaction": {
      readonly version: "1.0.0";
      readonly supportedTransactionVersions: readonly ("legacy" | 0)[];
      signAndSendTransaction(
        ...inputs: Array<{
          transaction: Uint8Array;
          account?: StandardWalletAccount;
          chain?: string;
          options?: SolanaSendOptions;
        }>
      ): Promise<Array<{ readonly signature: Uint8Array }>>;
    };
    readonly "solana:signMessage": {
      readonly version: "1.0.0";
      signMessage(
        ...inputs: Array<{ message: Uint8Array; account?: StandardWalletAccount }>
      ): Promise<Array<{ readonly signedMessage: Uint8Array; readonly signature: Uint8Array }>>;
    };
  };
};

const ACCOUNT_FEATURES = Object.freeze([
  "solana:signTransaction",
  "solana:signAndSendTransaction",
  "solana:signMessage",
]);

function makeAccount(address: string, pubBytes: Uint8Array): StandardWalletAccount {
  return Object.freeze({
    address,
    publicKey: pubBytes.slice(),
    chains: SOLANA_CHAINS,
    features: ACCOUNT_FEATURES,
  });
}

export function createSolanaStandardWallet(provider: SolanaProvider): StandardSolanaWallet {
  let currentAccounts: readonly StandardWalletAccount[] = provider.publicKey
    ? [makeAccount(provider.publicKey.toBase58(), provider.publicKey.toBytes())]
    : [];
  const changeListeners = new Set<StandardChangeListener>();

  function notifyChange() {
    const snapshot = currentAccounts.slice();
    for (const listener of [...changeListeners]) {
      try {
        listener({ accounts: snapshot });
      } catch {
        // isolate listener errors
      }
    }
  }

  function syncFromProvider() {
    if (provider.publicKey) {
      currentAccounts = [makeAccount(provider.publicKey.toBase58(), provider.publicKey.toBytes())];
    } else {
      currentAccounts = [];
    }
    notifyChange();
  }

  provider.on("connect", syncFromProvider);
  provider.on("disconnect", syncFromProvider);
  provider.on("accountChanged", syncFromProvider);

  const features: StandardSolanaWallet["features"] = Object.freeze({
    "standard:connect": Object.freeze({
      version: "1.0.0" as const,
      async connect(input?: { silent?: boolean }) {
        const res = await provider.connect({ onlyIfTrusted: Boolean(input?.silent) });
        currentAccounts = [makeAccount(res.publicKey.toBase58(), res.publicKey.toBytes())];
        notifyChange();
        return { accounts: currentAccounts };
      },
    }),
    "standard:disconnect": Object.freeze({
      version: "1.0.0" as const,
      async disconnect() {
        await provider.disconnect();
        currentAccounts = [];
        notifyChange();
      },
    }),
    "standard:events": Object.freeze({
      version: "1.0.0" as const,
      on(event: "change", listener: StandardChangeListener) {
        if (event !== "change") return () => undefined;
        changeListeners.add(listener);
        return () => {
          changeListeners.delete(listener);
        };
      },
    }),
    "solana:signTransaction": Object.freeze({
      version: "1.0.0" as const,
      supportedTransactionVersions: Object.freeze(["legacy", 0] as const),
      async signTransaction(
        ...inputs: Array<{ transaction: Uint8Array; account?: StandardWalletAccount; chain?: string }>
      ) {
        if (inputs.length === 0) return [];
        if (inputs.length === 1) {
          const signed = await provider.signTransaction(inputs[0]!.transaction);
          return [{ signedTransaction: signed.serialize() }];
        }
        const signedList = await provider.signAllTransactions(inputs.map((item) => item.transaction));
        return signedList.map((signed) => ({ signedTransaction: signed.serialize() }));
      },
    }),
    "solana:signAndSendTransaction": Object.freeze({
      version: "1.0.0" as const,
      supportedTransactionVersions: Object.freeze(["legacy", 0] as const),
      async signAndSendTransaction(
        ...inputs: Array<{
          transaction: Uint8Array;
          account?: StandardWalletAccount;
          chain?: string;
          options?: SolanaSendOptions;
        }>
      ) {
        const outputs: Array<{ readonly signature: Uint8Array }> = [];
        for (const input of inputs) {
          const res = await provider.signAndSendTransaction(input.transaction, input.options);
          outputs.push({ signature: base58.decode(res.signature) });
        }
        return outputs;
      },
    }),
    "solana:signMessage": Object.freeze({
      version: "1.0.0" as const,
      async signMessage(
        ...inputs: Array<{ message: Uint8Array; account?: StandardWalletAccount }>
      ) {
        const outputs: Array<{ readonly signedMessage: Uint8Array; readonly signature: Uint8Array }> = [];
        for (const input of inputs) {
          const res = await provider.signMessage(input.message);
          outputs.push({
            signedMessage: input.message.slice(),
            signature: res.signature.slice(),
          });
        }
        return outputs;
      },
    }),
  });

  return Object.freeze({
    version: "1.0.0" as const,
    name: "Flying Tomato",
    icon: WALLET_STANDARD_ICON,
    chains: SOLANA_CHAINS,
    get accounts() {
      return currentAccounts;
    },
    features,
  });
}

type WalletStandardRegisterApi = {
  register: (...wallets: StandardSolanaWallet[]) => () => void;
};

/**
 * Registers Flying Tomato via the official Solana Wallet Standard double-handshake:
 * 1. Dispatches `wallet-standard:register-wallet` with callback `({ register }) => register(wallet)`.
 * 2. Listens for `wallet-standard:app-ready` and invokes `event.detail.register(wallet)`.
 */
export function registerSolanaWalletStandard(
  provider: SolanaProvider,
  target: EventTarget = typeof window !== "undefined" ? window : new EventTarget(),
): { wallet: StandardSolanaWallet; unregister: () => void } {
  const wallet = createSolanaStandardWallet(provider);
  const cleanups: Array<() => void> = [];

  const registerCallback = (api: WalletStandardRegisterApi) => {
    if (api && typeof api.register === "function") {
      const undo = api.register(wallet);
      if (typeof undo === "function") cleanups.push(undo);
    }
  };

  const onAppReady: EventListener = (event) => {
    const detail = (event as CustomEvent<WalletStandardRegisterApi>).detail;
    if (detail) registerCallback(detail);
  };

  target.addEventListener("wallet-standard:app-ready", onAppReady);
  try {
    target.dispatchEvent(
      new CustomEvent("wallet-standard:register-wallet", {
        detail: registerCallback,
        bubbles: false,
        cancelable: false,
      }),
    );
  } catch {
    // non-browser environment without CustomEvent support
  }

  return {
    wallet,
    unregister() {
      target.removeEventListener("wallet-standard:app-ready", onAppReady);
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
    },
  };
}

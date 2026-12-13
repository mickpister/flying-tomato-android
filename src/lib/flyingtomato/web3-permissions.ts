const STORAGE_KEY = "tomato.web3.permissions.v1";

export type Eip2255Caveat = {
  type: string;
  value: unknown;
};

export type Eip2255Permission = {
  invoker: string;
  parentCapability: string;
  caveats?: Eip2255Caveat[];
  date?: number;
};

export type SitePermission = {
  origin: string;
  ethAccounts: string[];
  solAccounts: string[];
  chainId?: string;
  grantedAt: number;
  updatedAt: number;
};

export type PermissionChangeEvent = {
  origin?: string;
  scope: "eth" | "sol" | "all";
  action: "grant" | "revoke";
};

type PermissionListener = (event: PermissionChangeEvent) => void;

const listeners = new Set<PermissionListener>();

function emit(event: PermissionChangeEvent) {
  for (const listener of [...listeners]) {
    try {
      listener(event);
    } catch {
      // keep notifying other listeners
    }
  }
}

export function onPermissionsChanged(listener: PermissionListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function storage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function normalizeOrigin(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "unknown";
  try {
    const parsed = new URL(trimmed);
    return parsed.origin;
  } catch {
    return trimmed.toLowerCase();
  }
}

function writeAll(items: SitePermission[]) {
  const store = storage();
  if (!store) return;
  store.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, 100)));
}

export function readSitePermissions(): SitePermission[] {
  const store = storage();
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(STORAGE_KEY) || "[]") as SitePermission[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => item && typeof item.origin === "string");
  } catch {
    return [];
  }
}

export function getSitePermission(origin: string): SitePermission | null {
  const norm = normalizeOrigin(origin);
  return readSitePermissions().find((item) => item.origin === norm) ?? null;
}

export function grantEthAccounts(origin: string, accounts: string[], chainId?: string): SitePermission {
  const norm = normalizeOrigin(origin);
  const now = Date.now();
  const clean = [...new Set(accounts.filter((addr) => /^0x[0-9a-fA-F]{40}$/.test(addr)))];
  const all = readSitePermissions();
  const existing = all.find((item) => item.origin === norm);
  const next: SitePermission = existing
    ? {
        ...existing,
        ethAccounts: clean,
        chainId: chainId ?? existing.chainId,
        updatedAt: now,
      }
    : {
        origin: norm,
        ethAccounts: clean,
        solAccounts: [],
        chainId,
        grantedAt: now,
        updatedAt: now,
      };
  writeAll([next, ...all.filter((item) => item.origin !== norm)]);
  emit({ origin: norm, scope: "eth", action: "grant" });
  return next;
}

export function grantSolAccount(origin: string, address: string): SitePermission {
  const norm = normalizeOrigin(origin);
  const now = Date.now();
  const all = readSitePermissions();
  const existing = all.find((item) => item.origin === norm);
  const next: SitePermission = existing
    ? {
        ...existing,
        solAccounts: [address],
        updatedAt: now,
      }
    : {
        origin: norm,
        ethAccounts: [],
        solAccounts: [address],
        grantedAt: now,
        updatedAt: now,
      };
  writeAll([next, ...all.filter((item) => item.origin !== norm)]);
  emit({ origin: norm, scope: "sol", action: "grant" });
  return next;
}

export function getPermittedEthAccounts(origin: string): string[] {
  return getSitePermission(origin)?.ethAccounts.slice() ?? [];
}

export function getPermittedSolAccounts(origin: string): string[] {
  return getSitePermission(origin)?.solAccounts.slice() ?? [];
}

export function isSolOriginTrusted(origin: string): boolean {
  return getPermittedSolAccounts(origin).length > 0;
}

export function buildEip2255Permissions(origin: string, accounts: readonly string[], date = Date.now()): Eip2255Permission[] {
  if (accounts.length === 0) return [];
  const norm = normalizeOrigin(origin);
  return [
    {
      invoker: norm,
      parentCapability: "eth_accounts",
      caveats: [
        {
          type: "restrictReturnedAccounts",
          value: accounts.slice(),
        },
      ],
      date,
    },
  ];
}

export function getEthPermissions(origin: string): Eip2255Permission[] {
  const perm = getSitePermission(origin);
  if (!perm || perm.ethAccounts.length === 0) return [];
  return buildEip2255Permissions(perm.origin, perm.ethAccounts, perm.grantedAt);
}

export function revokeOrigin(origin: string, scope: "eth" | "sol" | "all" = "all"): void {
  const norm = normalizeOrigin(origin);
  const all = readSitePermissions();
  const existing = all.find((item) => item.origin === norm);
  if (!existing) {
    emit({ origin: norm, scope, action: "revoke" });
    return;
  }
  const updated: SitePermission = {
    ...existing,
    ethAccounts: scope === "eth" || scope === "all" ? [] : existing.ethAccounts,
    solAccounts: scope === "sol" || scope === "all" ? [] : existing.solAccounts,
    updatedAt: Date.now(),
  };
  const next =
    updated.ethAccounts.length === 0 && updated.solAccounts.length === 0
      ? all.filter((item) => item.origin !== norm)
      : all.map((item) => (item.origin === norm ? updated : item));
  writeAll(next);
  emit({ origin: norm, scope, action: "revoke" });
}

export function revokeAllPermissions(): void {
  writeAll([]);
  emit({ scope: "all", action: "revoke" });
}

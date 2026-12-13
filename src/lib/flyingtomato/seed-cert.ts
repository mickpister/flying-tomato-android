import { hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { isValidEdPub, verifyEdStrict } from "./nodeid.mjs";

const KEY = "flying-tomato.seed-cert.v1";
const TRUSTED_KEY = "flying-tomato.trusted-seed-pubs.v1";
const FULLNODE_KEY = "flyingtomato.fullnode.v1";
const HEX64 = /^[0-9a-f]{64}$/;

export type SeedCert = {
  v: 1;
  role: "seed";
  handle: string;
  nodePub: string;
  dest: string;
  exp: number;
  sig: string;
};

function line(cert: Pick<SeedCert, "handle" | "nodePub" | "dest" | "exp">): Uint8Array {
  return utf8ToBytes(`flying-tomato-seed-v1|${cert.handle}|${cert.nodePub}|${cert.dest}|${cert.exp}`);
}

function readExplicitTrusted(): string[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const parsed = JSON.parse(localStorage.getItem(TRUSTED_KEY) || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const clean = item.trim().toLowerCase();
      if (HEX64.test(clean)) seen.add(clean);
    }
    return [...seen];
  } catch {
    return [];
  }
}

/** Returns trusted full-node Ed25519 public keys (explicitly trusted + verified paired containers). */
export function readTrustedSeedPubs(): string[] {
  const seen = new Set<string>(readExplicitTrusted());
  if (typeof localStorage !== "undefined") {
    try {
      const parsed = JSON.parse(localStorage.getItem(FULLNODE_KEY) || "{}") as Record<
        string,
        { report?: { ok?: unknown; nodePub?: unknown } }
      >;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const entry of Object.values(parsed)) {
          if (entry?.report?.ok === true && typeof entry.report.nodePub === "string") {
            const clean = entry.report.nodePub.trim().toLowerCase();
            if (HEX64.test(clean)) seen.add(clean);
          }
        }
      }
    } catch {
      // ignore unreadable fullnode cache
    }
  }
  return [...seen];
}

/** Adds a container/authority Ed25519 public key to the local trusted seed node list. */
export function trustSeedNode(nodePub: string): void {
  const clean = typeof nodePub === "string" ? nodePub.trim().toLowerCase() : "";
  if (!isValidEdPub(clean)) throw new Error("Invalid seed node public key.");
  if (typeof localStorage === "undefined") return;
  const current = readExplicitTrusted();
  if (!current.includes(clean)) {
    localStorage.setItem(TRUSTED_KEY, JSON.stringify([...current, clean]));
  }
}

export function seedCertValid(
  cert: SeedCert,
  handle: string,
  trustedPubs?: readonly string[] | ReadonlySet<string>,
): boolean {
  if (!cert || cert.v !== 1 || cert.role !== "seed") return false;
  if (cert.handle !== handle) return false;
  if (!Number.isSafeInteger(cert.exp) || cert.exp < Date.now()) return false;
  if (typeof cert.nodePub !== "string" || typeof cert.sig !== "string") return false;
  const nodePub = cert.nodePub.toLowerCase();
  if (!isValidEdPub(nodePub) || !/^[0-9a-f]{128}$/i.test(cert.sig)) return false;
  if (typeof cert.dest !== "string" || cert.dest.length < 100 || /@|mailto:|(?:\d{1,3}\.){3}\d{1,3}/.test(cert.dest)) {
    return false;
  }
  const allowed =
    trustedPubs !== undefined
      ? new Set(Array.from(trustedPubs, (item) => String(item).trim().toLowerCase()).filter((item) => isValidEdPub(item)))
      : new Set(readTrustedSeedPubs());
  if (allowed.size === 0 || !allowed.has(nodePub)) return false;
  return verifyEdStrict(hexToBytes(cert.sig), line(cert), hexToBytes(nodePub));
}

export function readSeedCert(): SeedCert | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) || "null") as SeedCert | null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeSeedCert(
  cert: SeedCert,
  handle: string,
  trustedPubs?: readonly string[] | ReadonlySet<string>,
) {
  if (!seedCertValid(cert, handle, trustedPubs)) throw new Error("That full-node certificate does not check.");
  if (typeof localStorage !== "undefined") {
    localStorage.setItem(KEY, JSON.stringify(cert));
  }
}

export function seedExempt(
  handle: string,
  trustedPubs?: readonly string[] | ReadonlySet<string>,
): boolean {
  const cert = readSeedCert();
  return cert != null && seedCertValid(cert, handle, trustedPubs);
}

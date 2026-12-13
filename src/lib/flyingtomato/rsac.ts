/**
 * Remote server access control (RSAC): the owner drives their own container from this phone, over I2P.
 *
 * The owner key is ed25519 from the phrase, by the same child process as the phone number:
 * childBytes(mnemonic, keyring, "flying-tomato/rsac/v1"). The container learns only its public key, registered once with
 * the container's admin token. After that every action carries a capability instead of the token: one scope, one
 * container, one route and the exact body, a short expiry and a nonce the container spends. The seed stays in this
 * module's memory while the account is open and never leaves the phone.
 *
 * The same seed, in its x25519 form, opens the container archives a container seals for its owner (portable.mjs
 * in the container). The phone shows the per-archive unlock code; the container never holds it.
 *
 * Travels only through transport.ts (I2P, the person's own container).
 */
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { RSAC, capabilityBodyHash, lines } from "./contract.mjs";
import { isArrayOf, isRecord, keepRead, keepWrite } from "./keep.ts";
import { ask } from "./transport.ts";

export const RSAC_INFO = RSAC.info;
export type Scope =
  | "health"
  | "seeds"
  | "swarm-size"
  | "names"
  | "mirror"
  | "export"
  | "join"
  | "enroll"
  | "subnet.add"
  | "subnet.drop"
  | "port.open"
  | "port.close"
  | "port.access"
  | "exit.private"
  | "exit.public"
  | "exit.disable"
  | "exit.policy";
export type Capability = { scope: string; exp: number; nonce: string; sig: string };

const NODES_KEY = "flyingtomato.rsac.nodes.v1";
const EXPORTS_KEY = "flyingtomato.rsac.exports.v1";
const EXPORT_INFO = "flying-tomato-rsac-export-v1";

let seed: Uint8Array | null = null;

/** Called once per sign-in with childBytes(phrase, keyring, RSAC_INFO). This module keeps its own copy. */
export function bindRsacKey(material: Uint8Array): void {
  seed?.fill(0);
  seed = new Uint8Array(material);
}

export function unbindRsacKey(): void {
  seed?.fill(0);
  seed = null;
}

export function rsacReady(): boolean {
  return seed !== null;
}

function needSeed(): Uint8Array {
  if (!seed) throw new Error("Open your account first. Your container answers to a key from your recovery phrase.");
  return seed;
}

/** The owner's public key, the only part a container ever learns. */
export function ownerPub(): string {
  return bytesToHex(ed25519.getPublicKey(needSeed()));
}

// ------------------------------------------------------------ registered containers

type Node = { dest: string; nodePub: string; at: number };
const isNode = (v: unknown): v is Node => isRecord(v) && typeof v.dest === "string" && typeof v.nodePub === "string" && /^[0-9a-f]{64}$/.test(v.nodePub) && typeof v.at === "number";

function nodes(): Node[] {
  return keepRead<Node[]>(NODES_KEY, [], isArrayOf(isNode));
}

/** The container's own signing key, which every capability names, as learnt when this phone registered there. */
export function registeredNode(dest: string): string {
  return nodes().find((n) => n.dest === dest.trim())?.nodePub ?? "";
}

function reply<T>(value: unknown): T {
  if (isRecord(value) && typeof value.error === "string") throw new Error(value.error);
  if (!isRecord(value)) throw new Error("The container's reply was not readable.");
  return value as T;
}

/** Presents the container's admin token once and registers this phone's owner key there. */
export async function registerOwner(dest: string, adminToken: string): Promise<{ nodePub: string; scopes: string[] }> {
  const where = dest.trim();
  if (!adminToken.trim()) throw new Error("Enter the container's admin token once, to register this phone as its owner.");
  const got = reply<{ owner?: string; nodePub?: string; scopes?: string[] }>(await ask(where, "POST", "/v1/enroll", { token: adminToken.trim(), mode: "owner", edPub: ownerPub() }));
  if (got.owner !== ownerPub() || !/^[0-9a-f]{64}$/.test(String(got.nodePub))) throw new Error("The container did not confirm this phone as its owner.");
  keepWrite(NODES_KEY, [...nodes().filter((n) => n.dest !== where), { dest: where, nodePub: String(got.nodePub), at: Date.now() }]);
  return { nodePub: String(got.nodePub), scopes: Array.isArray(got.scopes) ? got.scopes.map(String) : [] };
}

/**
 * Ownership is possession of the 24 words. A phone restored from the same phrase derives the same owner key, so it
 * is already the owner of every container the old phone registered: it learns the container's public key from
 * /v1/card and proves itself with a capability. No admin token, and no handover: there is nothing to hand over.
 */
export async function connectAsOwner(dest: string): Promise<{ nodePub: string }> {
  const where = dest.trim();
  const card = reply<{ edPub?: unknown }>(await ask(where, "GET", "/v1/card"));
  const nodePub = String(card.edPub ?? "");
  if (!/^[0-9a-f]{64}$/.test(nodePub)) throw new Error("The container's card was not readable.");
  const body = { mode: "health" };
  try {
    reply(await ask(where, "POST", "/v1/seed/list", { ...body, cap: mintCapability(nodePub, "health", "POST", "/v1/seed/list", body) }));
  } catch (err) {
    const text = err instanceof Error ? err.message : "";
    if (/not signed by this container's owner/.test(text)) throw new Error("This container answers to a different recovery phrase. This phone is not its owner.");
    throw err;
  }
  keepWrite(NODES_KEY, [...nodes().filter((n) => n.dest !== where), { dest: where, nodePub, at: Date.now() }]);
  return { nodePub };
}

export function forgetOwner(dest: string): void {
  keepWrite(NODES_KEY, nodes().filter((n) => n.dest !== dest.trim()));
}

// ------------------------------------------------------------------ capabilities

/** Signs a one-use grant for exactly this request on exactly this container. */
export function mintCapability(nodePub: string, scope: Scope, method: string, path: string, body: Record<string, unknown>, ttlMs = RSAC.ttlMs): Capability {
  const exp = Date.now() + Math.max(1000, Math.min(ttlMs, RSAC.maxTtlMs));
  const nonce = bytesToHex(randomBytes(16));
  const line = lines.capability(nodePub, ownerPub(), scope, method, path, capabilityBodyHash(body), exp, nonce);
  return { scope, exp, nonce, sig: bytesToHex(ed25519.sign(utf8ToBytes(line), needSeed())) };
}

/** Any owner action on a registered container. Other modules (join list, names) call this with their scope. */
export async function capAsk<T = Record<string, unknown>>(dest: string, scope: Scope, method: string, path: string, body: Record<string, unknown> = {}): Promise<T> {
  const where = dest.trim();
  const nodePub = registeredNode(where);
  if (!nodePub) throw new Error("Register this phone as the container's owner first. That needs the admin token once.");
  const cap = mintCapability(nodePub, scope, method, path, body);
  return reply<T>(await ask(where, method, path, { ...body, cap }));
}

// ------------------------------------------------------------- remote augmentation

export type Health = {
  online?: boolean;
  budget?: number;
  used?: number;
  files?: number;
  swarm?: { used: number; max: number; set: boolean };
  sites?: number;
  people?: number;
  owner?: boolean;
  version?: string;
};

export const containerHealth = (dest: string) => capAsk<Health>(dest, "health", "POST", "/v1/seed/list", { mode: "health" });

/** The swarm quota, persisted on the container. Raising it needs no shell on the host. */
export function setSwarmQuota(dest: string, bytes: number) {
  return capAsk<Health>(dest, "swarm-size", "POST", "/v1/seed/budget", { mode: "swarm", bytes: Math.floor(bytes) });
}

export function setSeedBudget(dest: string, bytes: number) {
  return capAsk<Health>(dest, "seeds", "POST", "/v1/seed/budget", { bytes: Math.floor(bytes) });
}

export function dinsNameOk(name: string): boolean {
  return /^[a-z0-9-]{3,32}$/.test(name);
}

/** Puts a dins:// name on the container, owned by the container (the owner's capability stands in for a page key). */
export function addName(dest: string, name: string, page: { title: string; body: string }) {
  if (!dinsNameOk(name)) throw new Error("A dins name is 3 to 32 lowercase letters, numbers and hyphens.");
  return capAsk<{ dins: string; id: string; cells: number }>(dest, "names", "PUT", `/v1/site/${name}`, { title: page.title.slice(0, 80), body: page.body.slice(0, 4000) });
}

export function dropName(dest: string, name: string) {
  if (!dinsNameOk(name)) throw new Error("A dins name is 3 to 32 lowercase letters, numbers and hyphens.");
  return capAsk<{ dins: string; dropped: boolean }>(dest, "names", "PUT", `/v1/site/${name}`, { mode: "drop" });
}

// -------------------------------------------------------------- mirror cross-check

export type ManifestItem = { kind: string; name: string; hash: string; size: number };
export type Manifest = { items: ManifestItem[]; hash: string };

export async function mirrorManifest(dest: string): Promise<Manifest> {
  const got = await capAsk<{ items?: unknown; hash?: unknown }>(dest, "mirror", "POST", "/v1/seed/mirror", { mode: "manifest" });
  if (!Array.isArray(got.items) || typeof got.hash !== "string") throw new Error("The container's manifest was not readable.");
  const items = got.items.filter(isRecord).map((i) => ({ kind: String(i.kind), name: String(i.name), hash: String(i.hash), size: Number(i.size) || 0 }));
  return { items, hash: got.hash };
}

export type Difference = { kind: string; name: string; why: "only-first" | "only-second" | "differs" };

/** Same manifest hash means in sync; otherwise each item that is missing on one side or has other bytes. */
export function compareManifests(a: Manifest, b: Manifest): { same: boolean; differences: Difference[] } {
  const key = (i: ManifestItem) => `${i.kind}\u0000${i.name}`;
  const left = new Map(a.items.map((i) => [key(i), i]));
  const right = new Map(b.items.map((i) => [key(i), i]));
  const differences: Difference[] = [];
  for (const [k, i] of left) {
    const other = right.get(k);
    if (!other) differences.push({ kind: i.kind, name: i.name, why: "only-first" });
    else if (other.hash !== i.hash || other.size !== i.size) differences.push({ kind: i.kind, name: i.name, why: "differs" });
  }
  for (const [k, i] of right) if (!left.has(k)) differences.push({ kind: i.kind, name: i.name, why: "only-second" });
  differences.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  return { same: differences.length === 0 && a.hash === b.hash, differences };
}

export function describeDifference(d: Difference, first: string, second: string): string {
  const what = d.kind === "mirror" ? `Private backup ${d.name}` : `Shared file ${d.name}`;
  if (d.why === "only-first") return `${what} is only on ${first}.`;
  if (d.why === "only-second") return `${what} is only on ${second}.`;
  return `${what} has different contents on the two containers.`;
}

// --------------------------------------------------------------------- portability

export type ExportRecord = { dest: string; archive: string; file: string; manifest: string; files: number; bytes: number; at: number };
const isExport = (v: unknown): v is ExportRecord =>
  isRecord(v) && typeof v.archive === "string" && /^[0-9a-f]{64}$/.test(v.archive) && typeof v.file === "string" && typeof v.manifest === "string" && typeof v.at === "number";

export function exportsMade(): ExportRecord[] {
  return keepRead<ExportRecord[]>(EXPORTS_KEY, [], isArrayOf(isExport));
}

/** Has the container seal its whole data directory for this phone. The archive stays on the host, in exports/. */
export async function exportContainer(dest: string): Promise<ExportRecord> {
  const got = await capAsk<Record<string, unknown>>(dest, "export", "POST", "/v1/seed/mirror", { mode: "export" });
  const row = { dest: dest.trim(), archive: String(got.archive), file: String(got.file), manifest: String(got.manifest), files: Number(got.files) || 0, bytes: Number(got.bytes) || 0, at: Number(got.at) || Date.now() };
  if (!isExport(row)) throw new Error("The container's export reply was not readable.");
  keepWrite(EXPORTS_KEY, [row, ...exportsMade().filter((e) => e.archive !== row.archive)].slice(0, 20));
  return row;
}

/** The code `node server.mjs import <file> <code>` needs for one archive. Only this phrase can make it. */
export function unlockCode(archiveId: string): string {
  const id = archiveId.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("An archive id is 64 letters and digits. The container prints it with: node server.mjs archive <file>");
  const eph = hexToBytes(id);
  const xSecret = ed25519.utils.toMontgomerySecret(needSeed());
  let shared: Uint8Array | null = null;
  try {
    shared = x25519.getSharedSecret(xSecret, eph);
    if (shared.every((b) => b === 0)) throw new Error("Refused small-order archive ephemeral key.");
    return bytesToHex(hkdf(sha256, shared, eph, utf8ToBytes(EXPORT_INFO), 32));
  } finally {
    shared?.fill(0);
    xSecret.fill(0);
  }
}

/** The header of an archive already copied onto a container's host (a path inside its data folder). */
export function archiveInfo(dest: string, file: string) {
  return capAsk<{ archive: string; manifest: string; files: number; owner: string; at: number }>(dest, "mirror", "POST", "/v1/seed/mirror", { mode: "archive", file: file.trim() });
}

/**
 * Phone-driven restore: reads the archive id from the new container, makes the unlock code from the phrase here, and
 * sends it with an owner capability. The container checks the manifest, swaps its data and restarts as the old
 * container, with the old address and keys, so this phone forgets the new one's registration.
 */
export async function restoreOnto(dest: string, file: string, replace = false): Promise<{ files: number; manifest: string; restarting: boolean }> {
  const info = await archiveInfo(dest, file);
  const unlock = unlockCode(info.archive);
  const body: Record<string, unknown> = { mode: "import", file: file.trim(), unlock };
  if (replace) body.replace = true;
  const done = await capAsk<{ files?: number; manifest?: string; verified?: boolean; restarting?: boolean }>(dest, "mirror", "POST", "/v1/seed/mirror", body);
  if (done.verified !== true || done.manifest !== info.manifest) throw new Error("The container did not confirm the import against the archive's manifest.");
  forgetOwner(dest);
  return { files: Number(done.files) || 0, manifest: String(done.manifest), restarting: done.restarting === true };
}

// ------------------------------------------------ full-node distributed remote control
// Strictly remote management of the owner's full-node container over I2P.
// Phones NEVER run dispositions, subnets, portd, OSPF, BLS beacon, or exit relays locally.

export const PUBLIC_EXIT_CONFIRMATION = "ANYONE MAY USE THIS MACHINE'S ADDRESS AND I WILL BE HELD RESPONSIBLE FOR IT";

export type FullNodeDispositions = { passive: boolean; active: boolean; miner: boolean };

export type FullNodeDistStatus = {
  networkMode?: "live" | "testnet";
  chainId: number;
  epoch: number;
  round: number;
  dispositions: FullNodeDispositions;
  localDispositionCodes: string[];
  classWeights: number[];
  rootSubnet: string;
  subnets: Array<{ id: string; parent: string | null; label: string; sealed: boolean; createdAt: number }>;
  ports: Array<{
    s: string;
    svc: string;
    svc_tok: string;
    p: number;
    t: number;
    D: string;
    rotating: boolean;
    access: "public" | "contacts" | "owner";
    state: string;
    published: boolean;
  }>;
  exit: {
    mode: "none" | "private" | "public";
    families: Array<"v4" | "v6">;
    activeFamilies: Array<"v4" | "v6">;
    i2pPort: number;
    i2pReachability: { v4: boolean; v6: boolean };
    firewalledReason: string;
    suspended: boolean;
    suspendReason: string;
    acceptingNewStreams: boolean;
    policy: Record<string, unknown>;
    D_px: string;
    abuseContact: string;
    noticeHash: string;
    noticeText: string;
    hostProfileHash: string;
    expires: number;
    epochAuditFailures: number;
  };
  beacon: { epoch: number; round: number; B_r: string } | null;
  backbonePeers: number;
  confirmationPhrase: string;
};

async function ownerDistAsk<T = Record<string, unknown>>(
  dest: string,
  scope: Scope,
  body: Record<string, unknown>,
  adminToken?: string,
): Promise<T> {
  const where = dest.trim();
  if (registeredNode(where)) return capAsk<T>(where, scope, "POST", "/v1/seed/list", body);
  if (adminToken && adminToken.trim()) return reply<T>(await ask(where, "POST", "/v1/seed/list", { ...body, token: adminToken.trim() }));
  throw new Error("Register this phone as the container's owner first, or enter the container's admin token.");
}

export function fullNodeDistStatus(dest: string, adminToken?: string) {
  return ownerDistAsk<FullNodeDistStatus>(dest, "health", { mode: "dist-status" }, adminToken);
}

export function setFullNodeDispositions(dest: string, dispositions: FullNodeDispositions, adminToken?: string) {
  return ownerDistAsk<{ dispositions: FullNodeDispositions; localCodes: string[]; weights: number[] }>(
    dest,
    "health",
    { mode: "dispositions", dispositions },
    adminToken,
  );
}

export function fullNodeSubnetAdd(dest: string, params: { parent?: string; label: string; sealed?: boolean }, adminToken?: string) {
  return ownerDistAsk<{ id: string; parent: string; label: string; sealed: boolean }>(
    dest,
    "subnet.add",
    { mode: "subnet-add", ...params },
    adminToken,
  );
}

export function fullNodeSubnetDrop(dest: string, subnet: string, adminToken?: string) {
  return ownerDistAsk<{ dropped: string[]; droppedPorts: number }>(dest, "subnet.drop", { mode: "subnet-drop", subnet }, adminToken);
}

export function fullNodePortOpen(
  dest: string,
  params: { subnet?: string; svc: string; access: "public" | "contacts" | "owner"; rotating?: boolean },
  adminToken?: string,
) {
  return ownerDistAsk<{ s: string; svc: string; svc_tok: string; p: number; D: string; access: string }>(
    dest,
    "port.open",
    { mode: "port-open", ...params },
    adminToken,
  );
}

export function fullNodePortClose(dest: string, params: { subnet?: string; svc?: string; svcTok?: string }, adminToken?: string) {
  return ownerDistAsk<{ withdrawn: boolean; p: number }>(dest, "port.close", { mode: "port-close", ...params }, adminToken);
}

export function fullNodePortAccess(
  dest: string,
  params: { subnet?: string; svc?: string; svcTok?: string; access: "public" | "contacts" | "owner" },
  adminToken?: string,
) {
  return ownerDistAsk<{ access: string; published: boolean }>(dest, "port.access", { mode: "port-access", ...params }, adminToken);
}

export function fullNodeEnablePrivateExit(
  dest: string,
  params: { checkboxConfirmed: boolean; policy: { mode: "listed" | "any"; listedHosts: string[] }; i2pPort?: number },
  adminToken?: string,
) {
  return ownerDistAsk<{ mode: string; D_px: string; hostProfileHash: string }>(
    dest,
    "exit.private",
    { mode: "exit-private", enabled: true, ...params },
    adminToken,
  );
}

export function fullNodeEnablePublicExit(
  dest: string,
  params: {
    families: Array<"v4" | "v6">;
    i2pPort: number;
    i2pReachability: { v4: boolean; v6: boolean };
    abuseContact: string;
    policy?: { portClass?: string; allowPorts?: number[] };
    noticeText?: string;
    checkboxConfirmed: boolean;
    typedConfirmation: string;
  },
  adminToken?: string,
) {
  return ownerDistAsk<{
    mode: string;
    families: Array<"v4" | "v6">;
    activeFamilies: Array<"v4" | "v6">;
    firewalledReason: string;
    noticeHash: string;
    hostProfileHash: string;
  }>(dest, "exit.public", { mode: "exit-public", ...params }, adminToken);
}

export function fullNodeDisableExit(dest: string, adminToken?: string) {
  return ownerDistAsk<{ mode: string; acceptingNewStreams: boolean; drainLimitMs: number }>(
    dest,
    "exit.disable",
    { mode: "exit-disable" },
    adminToken,
  );
}

export function fullNodeUpdateExitPolicy(
  dest: string,
  params: { policy?: Record<string, unknown>; noticeText?: string },
  adminToken?: string,
) {
  return ownerDistAsk<{ mode: string; policy: Record<string, unknown>; noticeHash?: string }>(
    dest,
    "exit.policy",
    { mode: "exit-policy", ...params },
    adminToken,
  );
}


export const CONTRACT: number;
export const LIMITS: {
  fileBytes: number;
  bodyBytes: number;
  replyBytes: number;
  pieceBytes: number;
  mailboxCells: number;
  mailboxTtlMs: number;
  skewMs: number;
  noteBytes: number;
};
export const DISCOVERY: {
  beatMs: number;
  onlineMs: number;
  forgetMs: number;
  rosterPage: number;
  findMax: number;
  records: number;
};
export const MAILBOX_POW_BITS: number;
export function normHandle(value: unknown): string;
export function normPhone(value: unknown): string;
export function canon(value: unknown): string;
export function hex(bytes: Uint8Array): string;
export function isHex(value: unknown, bytes: number): boolean;
export function token(kind: "h" | "p", value: string): string;
export function tokenAndSeal(kind: "h" | "p", value: string): { token: string; sealKey: Uint8Array };
export function seal(key: Uint8Array, plain: string, aad?: Uint8Array): string;
export function unseal(key: Uint8Array, sealed: string, aad?: Uint8Array): string;
export function powOk(cell: Uint8Array, nonceHex: string, bits?: number): boolean;
export function minePow(cell: Uint8Array, bits?: number): string;
export type DiscoverRecord = {
  th: string;
  tp: string;
  commitment: string;
  edPub: string;
  listed: boolean;
  ts: number;
  sealH?: string;
  sealP?: string;
  card?: unknown;
};
export const lines: {
  keys(card: { handle: string; edPub: string; xPub: string; kemPub: string; ts: number }): string;
  mailbox(to: string, ts: number): string;
  mailboxV2(nodePub: string, to: string, ackHashHex: string, ts: number, nonce?: string): string;
  handshake(nonce: string, handle: string, edPub: string): string;
  handshakeV2(nodePub: string, nonce: string, handle: string, edPub: string, xPub: string, kemPub: string, ts: number): string;
  seedV2(handle: string, userEdPub: string, nodePub: string, dest: string, exp: number): string;
  discover(r: DiscoverRecord): string;
  beat(edPub: string, ts: number): string;
  beatV2(nodePub: string, edPub: string, ts: number): string;
  drop(edPub: string, ts: number): string;
  dropV2(nodePub: string, edPub: string, ts: number): string;
  supersede(th: string, tp: string, oldEd: string, newEd: string, ts: number): string;
  proofContext(th: string, tp: string, ts: number, nodePub: string): string;
  proofContextV2(th: string, tp: string, edPub: string, ts: number, nodePub: string): string;
  site(name: string, bodyHashHex: string, edPub: string, ts: number): string;
  name(b: NameBinding | Omit<NameBinding, "sig">): string;
  nameContext(token: string, ts: number, nodePub: string): string;
  born(nodePub: string, at: number): string;
  nameSeen(id: string, nodePub: string, born: number, at: number): string;
  capability(nodePub: string, owner: string, scope: string, method: string, routePath: string, bodyHashHex: string, exp: number, nonce: string): string;
};
export function childOf(edPub: string): string;
export function cardBindingsOk(card: unknown): boolean;
export const NAMES: { perNode: number; losersKept: number; cacheMax: number; cacheFreshMs: number };
export type NameBinding = {
  v: 1;
  token: string;
  edPub: string;
  child: string;
  commitment: string;
  proof: string;
  context: string;
  seal: string;
  ts: number;
  sig: string;
};
export type NameSeen = { node: string; born: number; at: number; sig: string };
export type NameRecord = { kind: "name"; body: NameBinding; seen: NameSeen };
export function parseDins(text: unknown): { name: string; path: string } | null;
export function normName(value: unknown): string;
export function nameTokenAndSeal(value: string): { token: string; sealKey: Uint8Array };
export function nameBinding(body: unknown): NameBinding;
export function nameRecordId(binding: unknown): string;
export function nameBindingFault(
  b: unknown,
  verifySig: (line: string, sig: string, pub: string) => boolean,
  verifyProof: (commitment: string, context: string, proof: string) => boolean,
): string;
export function nameProofNode(b: unknown): string;
export function nameSeenOk(record: { body: unknown; seen: unknown }, verifySig: (line: string, sig: string, pub: string) => boolean, now?: number): boolean;
export function nameWins(a: NameRecord, b: NameRecord): boolean;
export const RSAC: { info: string; scopes: string[]; maxTtlMs: number; ttlMs: number };
export function capabilityBodyHash(body: Record<string, unknown>): string;

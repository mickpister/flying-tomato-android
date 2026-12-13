export const DINS_CERT_VERSION: 1;
export const DINS_CERT_CLOVE: 7;
export const DINS_TLD: string;
export const PCH_HEADER_BYTES: Uint8Array;
export const PCH_HEADER_HEX: string;
export const TOMATO_TLD_VECTOR: readonly [number, number, number, number, number, number];
export const TOMATO_ALPHABET: string;

export const GENESIS_PUBLICATION_STATEMENT: string;
export const GENESIS_FLOOR_MS: number;
export const PCH_NETWORK_HASH_HEX: string;
export const GENESIS_ANCHOR_HEX: string;
export const MERKLE_GENESIS_ROOT: string;

export type GenesisAnchor = {
  readonly pchHeaderHex: string;
  readonly tld: string;
  readonly statement: string;
  readonly floorMs: number;
  readonly networkHash: string;
  readonly genesisAnchor: string;
  readonly merkleGenesisRoot: string;
};

export const GENESIS_ANCHOR: GenesisAnchor;

export type MerkleSibling = {
  side: "left" | "right";
  hash: string;
};

export type MerkleLeafProof = {
  entryId: string;
  index: number;
  leafHash: string;
  siblings: MerkleSibling[];
};

export type DagMerkleProof = MerkleLeafProof & {
  root: string;
  anchorRoot: string;
  anchorProof: MerkleLeafProof;
};

export type DagMerkleTree = {
  anchorRoot: string;
  count: number;
  leaves: string[];
  root: string;
  proofOf(entryId: string): DagMerkleProof | null;
};

export const DINS_ITEM_KINDS: readonly [
  "function",
  "feature",
  "hosted",
  "inference",
  "container",
  "service",
  "storage",
  "tool",
  "node",
  "identity",
];

export type DinsItemKind = (typeof DINS_ITEM_KINDS)[number];

export const FTPK_MAGIC: Uint8Array;
export const FTPK_VERSION: 1;
export const PGP_ARMOR_BEGIN: string;
export const PGP_ARMOR_END: string;

export type PqHybridSig = {
  alg: string;
  pub: string;
  sig: string;
};

export type ParentalIdentity = {
  v: 1;
  childHash: string;
  edPub: string;
  rootCert: string;
  handleToken: string;
  handle?: string;
  epoch: number;
  ts: number;
  pchHeaderHex: string;
  genesisAnchor: string;
  merkleGenesisRoot: string;
  tld: string;
  address: string;
  dins: string;
  zkCommitment: string;
  zkProof: string;
  zkContext: string;
  sig: string;
  parentalHash: string;
};

export type EntangledDinsItem = {
  v: 1;
  kind: DinsItemKind;
  name: string;
  label: string;
  childHash: string;
  rootCert: string;
  parentDins: string;
  parentalHash: string;
  pchHeaderHex: string;
  genesisAnchor: string;
  merkleGenesisRoot: string;
  tld: string;
  containerSize: number;
  meta: Record<string, unknown>;
  specHash: string;
  entangleHash: string;
  address: string;
  dins: string;
  zkLocator: string;
  depth: number;
};

export type TomatoOwnershipProof = {
  v: 1;
  address: string;
  dins: string;
  edPub: string;
  pchHeaderHex: string;
  genesisAnchor: string;
  merkleGenesisRoot: string;
  message: string;
  digestHex: string;
  sigAlg: string;
  sig: string;
  pqSig?: PqHybridSig;
};

export type EpochMultiSig = {
  signer: string;
  role: "owner" | "peer" | "node" | "introducer";
  ts: number;
  sig: string;
};

export type EpochKeyringCert = {
  v: 1;
  parental: ParentalIdentity;
  item: EntangledDinsItem;
  childHash: string;
  rootCert: string;
  epoch: number;
  epochAt: number;
  storageKeyCommitment: string;
  pchDigest: string;
  sigs: EpochMultiSig[];
};

export type SealedEntangledStorage = {
  v: 1;
  dins: string;
  epoch: number;
  nonce: string;
  ct: string;
};

export type PgpKeyBlockRecord = {
  v: 2;
  format: "ftpk-pgp-v1";
  tk: string;
  pub: string;
  net: string;
  epoch: number;
  ts: number;
  packet: string;
  armor: string;
  sig: string;
  overheadBytes: number;
};

export function buildTomatoAlphabet(pchHeader?: Uint8Array): string;
export function deriveTomatoTld(pchHeader?: Uint8Array): { alphabet: string; syllables: [string, string, string]; tld: string };
export function verifyPchTomatoMagic(pchHeader: Uint8Array): boolean;
export function encodeTomatoAlphabet(bytes: Uint8Array, pchHeader?: Uint8Array): string;
export function decodeTomatoAlphabet(text: string, pchHeader?: Uint8Array): Uint8Array;

export function deriveGenesisAnchor(pchHeader?: Uint8Array, statement?: string): GenesisAnchor;
export function verifyGenesisAnchor(anchor: unknown): anchor is GenesisAnchor;

export function merkleLeafHash(entryIdHex: string): Uint8Array;
export function merkleBranchHash(leftBytes: Uint8Array, rightBytes: Uint8Array): Uint8Array;
export function buildDagMerkleTree(entryIds?: string[], opts?: { anchorRoot?: string }): DagMerkleTree;
export function verifyDagMerkleProof(
  proof: unknown,
  opts?: { expectedAnchor?: string },
): { ok: true; reason: ""; root: string; entryId: string; anchorRoot: string } | { ok: false; reason: string };

export function verifyZkSchnorr(commitment: string, context: string, proof: string): boolean;

export function parentalZkContext(input: {
  childHash: string;
  rootCert: string;
  epoch: number;
  pchHeaderHex?: string;
  genesisAnchor?: string;
}): string;

export function makeParentalIdentity(input: {
  handle: string;
  edSecret: string;
  edPub: string;
  rootCert: string;
  epoch: number;
  zkCommitment: string;
  zkProof: string;
  zkContext: string;
  pchHeader?: Uint8Array;
  listed?: boolean;
  ts?: number;
}): ParentalIdentity;

export function verifyParentalIdentity(
  parental: unknown,
  opts?: { trustedRoots?: string[] | null; now?: number; maxSkewMs?: number },
):
  | {
      ok: true;
      reason: "";
      edPub: string;
      childHash: string;
      rootCert: string;
      handleToken: string;
      address: string;
      dins: string;
      parentalHash: string;
    }
  | { ok: false; reason: string };

export function normalizeTomatoHost(value: string): string;
export function normalizeEntangledDins(value: string): string;

export function entangleDins(input: {
  kind: DinsItemKind;
  name: string;
  label?: string;
  childHash: string;
  rootCert: string;
  parentDins?: string;
  parentalHash?: string;
  pchHeader?: Uint8Array;
  containerSize?: number;
  meta?: Record<string, unknown>;
}): EntangledDinsItem;

export function verifyEntanglement(item: unknown): item is EntangledDinsItem;

export function tomatoOwnershipMessage(input: {
  address: string;
  edPub: string;
  childHash: string;
  rootCert: string;
  entangleHash: string;
  epoch: number;
  epochAt: number;
  pchHeaderHex?: string;
  genesisAnchor?: string;
}): string;

export function signTomatoOwnership(
  cert: EpochKeyringCert,
  signerEdSecret: string,
  opts?: { pqSig?: PqHybridSig | null },
): TomatoOwnershipProof;

export function verifyTomatoOwnership(
  proof: unknown,
  cert: unknown,
  opts?: { verifyPqSig?: ((digest: Uint8Array, pqSig: PqHybridSig) => boolean) | null; requirePq?: boolean },
):
  | { ok: true; reason: ""; address: string; dins: string; edPub: string; sigAlg: string; pqVerified: boolean }
  | { ok: false; reason: string };

export function epochCertDigest(cert: Omit<EpochKeyringCert, "sigs">): Uint8Array;

export function makeEpochKeyringCert(input: {
  parental: ParentalIdentity;
  item: EntangledDinsItem;
  epoch: number;
  epochAt?: number;
  rootCert: string;
  childHash: string;
  signerEdSecret: string;
  signerEdPub: string;
  storageKeyCommitment: string;
  pchDigest?: string;
  ts?: number;
}): EpochKeyringCert;

export function cosignEpochCert(
  cert: EpochKeyringCert,
  input: { cosignerEdSecret: string; cosignerEdPub: string; role?: "peer" | "node" | "introducer"; ts?: number },
): EpochKeyringCert;

export function verifyEpochKeyringCert(
  cert: unknown,
  opts?: { minSigs?: number; trustedRoots?: string[] | null; requiredSigners?: string[] | null; now?: number; maxSkewMs?: number },
):
  | { ok: true; reason: ""; address: string; dins: string; zkLocator: string; owner: string; parentalHash: string; signers: string[]; epoch: number }
  | { ok: false; reason: string };

export function deriveStoragePathway(secretBytes: Uint8Array, item: EntangledDinsItem, epoch: number): Uint8Array;
export function storageCommitmentOf(pathwayKey: Uint8Array, item: EntangledDinsItem, epoch: number): string;
export function sealEntangledStorage(secretBytes: Uint8Array, cert: EpochKeyringCert, plaintext: Uint8Array | string): SealedEntangledStorage;
export function openEntangledStorage(secretBytes: Uint8Array, cert: EpochKeyringCert, sealed: SealedEntangledStorage): Uint8Array;

export function pchCloveDigest(cloves: { type: number; body: Uint8Array }[]): string;
export function sealCertifiedPchStart(cert: EpochKeyringCert, cloves?: { type: number; body: Uint8Array }[]): Uint8Array;
export function openCertifiedPchStart(
  bytes: Uint8Array,
  opts?: { minSigs?: number; trustedRoots?: string[] | null; requiredSigners?: string[] | null; now?: number },
): {
  cert: EpochKeyringCert;
  cloves: { type: number; body: Uint8Array }[];
  verified: { ok: true; reason: ""; address: string; dins: string; zkLocator: string; owner: string; parentalHash: string; signers: string[]; epoch: number };
};

export function crc24(bytes: Uint8Array): number;
export function armorPgpKeyBlock(packetBytes: Uint8Array): string;
export function dearmorPgpKeyBlock(armor: string): Uint8Array;

export function sealPgpKeyBlock(
  self: { edSecret: string; edPub: string },
  ks: { tk: string; key: Uint8Array },
  payload: unknown,
  net: string,
  epoch?: number,
  ts?: number,
): PgpKeyBlockRecord;

export function verifyPgpKeyBlockOuter(
  packetOrArmor: Uint8Array | string,
  now?: number,
  opts?: { minTs?: number },
):
  | { ok: true; reason: ""; tk: string; pub: string; net: string; epoch: number; ts: number; sig: string; packet: string; armor: string; bytes: number; ciphertextBytes: number }
  | { ok: false; reason: string };

export function openPgpKeyBlock(
  packetOrArmor: Uint8Array | string,
  ks: { tk: string; key: Uint8Array },
  now?: number,
): { edPub: string; epoch: number; net: string; ts: number; payload: unknown };

export function dinsDagKeys(address: string): { address: string; dins: string; tk: string; key: Uint8Array };

export function sealDinsRecord(
  self: { edSecret: string; edPub: string },
  cert: EpochKeyringCert,
  net: string,
  opts?: { pqSig?: PqHybridSig | null; ts?: number },
): PgpKeyBlockRecord;

export function openDinsRecord(
  packetOrArmor: Uint8Array | string,
  address: string,
  opts?: {
    trustedRoots?: string[] | null;
    requiredSigners?: string[] | null;
    merkleProof?: DagMerkleProof | null;
    expectedEntryId?: string | null;
    ks?: { address: string; dins: string; tk: string; key: Uint8Array } | null;
    verifyPqSig?: ((digest: Uint8Array, pqSig: PqHybridSig) => boolean) | null;
    requirePq?: boolean;
    now?: number;
  },
): {
  address: string;
  dins: string;
  tk: string;
  owner: string;
  epoch: number;
  net: string;
  ts: number;
  cert: EpochKeyringCert;
  ownership: TomatoOwnershipProof;
  verified: { ok: true; reason: ""; address: string; dins: string; zkLocator: string; owner: string; parentalHash: string; signers: string[]; epoch: number };
  ownershipVerified: { ok: true; reason: ""; address: string; dins: string; edPub: string; sigAlg: string; pqVerified: boolean };
  merkle: { ok: true; reason: ""; root: string; entryId: string; anchorRoot: string } | null;
};

export function checkIntroductionGate(input: {
  standing?: "mutual" | "signed-by-me" | "none";
  cert?: unknown;
  trustedRoots?: string[] | null;
  now?: number;
}):
  | {
      allowed: true;
      mode: "mutual-keyring" | "epoch-multisig";
      reason: "";
      address?: string;
      dins?: string;
      zkLocator?: string;
      parentalHash?: string;
      signers?: string[];
    }
  | { allowed: false; mode: "refused"; reason: string };

export const DINS_VISIBILITY_MODES: readonly ["private", "public"];
export const DINS_PUBLIC_LISTING_PROTO: "ft-dins-public-listing-v1";
export type DinsVisibility = "private" | "public";

export type DinsPublicListing = {
  v: 1;
  proto: "ft-dins-public-listing-v1";
  visibility: DinsVisibility;
  address: string;
  dins: string;
  tk: string;
  tkPub: string;
  edPub: string;
  childHash: string;
  title: string;
  summary: string;
  keywords: string[];
  gopherSelector: string;
  pqCertified: boolean;
  pqPubHash?: string;
  merkleGenesisRoot: string;
  ts: number;
  sig: string;
  tkSig: string;
};

export function normalizeDinsVisibility(value: unknown): DinsVisibility;

export function makePublicDinsListing(
  self: { edSecret: string; edPub: string },
  addressOrCert: string | EpochKeyringCert,
  opts?: {
    title?: string;
    summary?: string;
    keywords?: string[] | string;
    gopherSelector?: string;
    pqCertified?: boolean;
    pqPubHash?: string;
    ts?: number;
  },
): DinsPublicListing;

export function makePrivateDinsSwitch(
  self: { edSecret: string; edPub: string },
  addressOrTk: string,
  opts?: { ts?: number },
): DinsPublicListing;

export function verifyPublicDinsListing(
  listing: unknown,
  opts?: { now?: number; maxSkewMs?: number },
):
  | { ok: true; visibility: DinsVisibility; address: string; dins: string; tk: string; tkPub: string; owner: string; ts: number }
  | { ok: false; reason: string };


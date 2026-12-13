export type HybridEnvelope = {
  eph: string;
  kem: string;
  nonce: string;
  ct: string;
};

export type GarlicLayer = {
  eph: string;
  nonce: string;
  ct: string;
};

export type HopView = {
  relayId: string;
  relayName: string;
  learnedNext: string;
  ciphertextBytes: number;
  sawPlaintext: boolean;
};

export type GarlicWalk = {
  hops: HopView[];
  plaintext: string;
};

export type SealedVault = {
  v: 1;
  kdf: "argon2id";
  t: number;
  m: number;
  p: number;
  salt: string;
  nonce: string;
  ct: string;
};

export type SessionSecrets = {
  mnemonic: string;
  keyring: string;
  handle: string;
  displayName: string;
  vaultSalt: string;
  xSecret: string;
  xPub: string;
  kemSecret: string;
  kemPub: string;
  edSecret: string;
  edPub: string;
  tunnelSalt: string;
  tunnelNonce: string;
  tunnelCt: string;
  rsaSpki: string;
};

export type Certificate = {
  serial: string;
  subject: string;
  issuer: string;
  ca: boolean;
  purpose: "root" | "endpoint";
  device: string;
  notBefore: number;
  notAfter: number;
  keyUsage: string[];
  publicKey: string;
  publicKeyAlg: "rsa-4096" | "ed25519";
  signature: string;
  status: "active" | "revoked" | "retired";
};

export type Peer = {
  address: string;
  name: string;
  role: string;
  about: string;
  xSecret: string;
  xPub: string;
  kemSecret: string;
  kemPub: string;
  edPub: string;
  trusted: boolean;
  lab?: boolean;
};

export type Relay = {
  id: string;
  name: string;
  region: string;
  xSecret: string;
  xPub: string;
};

export type AuditEvent = {
  id: string;
  at: number;
  event: string;
  detail: string;
};

export type Channel = {
  id: string;
  name: string;
  about: string;
  owner: string;
};

export type Post = {
  id: string;
  channelId: string;
  title: string;
  body: string;
  author: string;
  at: number;
  hash: string;
};

export type StoredLetter = {
  id: string;
  kind: "direct" | "circle";
  thread: string;
  from: string;
  to: string;
  at: number;
  hops: string[];
  selfCopy?: HybridEnvelope;
  envelope?: HybridEnvelope;
  groupEpoch?: number;
  groupNonce?: string;
  groupCt?: string;
  system?: string;
  plain?: string;
};

export type EpochWrap = {
  address: string;
  envelope: HybridEnvelope;
};

export type CircleEpoch = {
  n: number;
  members: string[];
  keyHex: string;
  wraps: EpochWrap[];
};

export type Circle = {
  id: string;
  name: string;
  epochs: CircleEpoch[];
};

export type ChatFile = {
  name: string;
  mime: string;
  data: string;
};

export type ChatMessage = {
  id: string;
  from: string;
  body: string;
  at: number;
  outgoing: boolean;
  hops: string[];
  epoch?: number;
  file?: ChatFile;
  /** A file sent by reference: the bytes travel phone to phone and live in the file store (files.ts). */
  fileRef?: import("./files").FileRef;
  system?: boolean;
};

export type Thread = {
  id: string;
  kind: "direct" | "circle";
  title: string;
  subtitle: string;
  messages: ChatMessage[];
};

export type Profile = {
  address: string;
  handle: string;
  displayName: string;
  rootFingerprint: string;
  deviceFingerprint: string;
  agreementFingerprint: string;
  phone?: string;
};

export type RelaySettings = {
  enabled: boolean;
  bandwidthKbps: number;
  storageMb: number;
};

export type ViewId = "mail" | "voice" | "discover" | "route" | "identity" | "forum" | "market" | "wiki" | "sites" | "alerts" | "node";

export type Phase = "boot" | "locked" | "pin" | "ready";

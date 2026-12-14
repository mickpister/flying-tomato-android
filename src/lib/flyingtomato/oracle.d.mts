export const ORACLE_PROTOCOL: string;
export const ORACLE_OBS_PROTOCOL: string;
export const ORACLE_EPOCH_MS: number;
export const ORACLE_SCALE: bigint;
export const ORACLE_MAX_SPREAD_BPS: number;
export const ORACLE_PQ_MAX_SIGS: number;

export interface OraclePriceEntry {
  usdE8: string;
  priceUsd: number;
  quorum: number;
  trimmedByzantineF: number;
  spreadBps: number;
  consensusOk: boolean;
}

export interface OracleTipEntry {
  height: number;
  hash: string;
  timeSec: number;
  agreeingNodes: number;
  totalNodes: number;
  supermajority: boolean;
}

export interface OracleCheckpoint {
  v: 1;
  proto: string;
  genesisAnchor: string;
  merkleGenesisRoot: string;
  epoch30: number;
  tStartMs: number;
  tEndMs: number;
  prevCheckpointDigest: string;
  dagEpochRoot: string;
  observerCount: number;
  disqualifiedNodes: string[];
  prices: Record<string, OraclePriceEntry>;
  tips: Record<string, OracleTipEntry>;
  fees: Record<string, number>;
  checkpointDigest: string;
  attestations: { signerEdPub: string; edSig: string }[];
  pqBundlePieceId: string | null;
}

export function toUsdE8(value: number | string | bigint): string;
export function fromUsdE8(usdE8Str: string): number;
export function epoch30Of(tMs?: number): number;
export function epoch30StartMs(epoch30: number): number;
export function epoch30EndMs(epoch30: number): number;
export function buildOracleObservation(input: {
  epoch30: number;
  nodeEdPub: string;
  nodeEdSecret: string;
  prices?: Record<string, number | string | { usdE8?: string; priceUsd?: number }>;
  tips?: Record<string, { height: number; hash: string; timeSec?: number }>;
  fees?: Record<string, number>;
  ts?: number;
}): Record<string, unknown>;
export function verifyOracleObservation(obs: unknown): { ok: boolean; reason?: string; epoch30?: number; nodeEdPub?: string; obsDigest?: string };
export function aggregateOracleEpoch(input: {
  epoch30: number;
  prevCheckpointDigest?: string;
  dagEpochRoot?: string;
  observations: unknown[];
  maxSpreadBps?: number;
}): OracleCheckpoint;
export function signOracleCheckpointHybrid(
  ckpt: OracleCheckpoint,
  keys: { edSecret: string; edPub: string; slhSecret?: Uint8Array | string | null; slhPub?: Uint8Array | string | null },
): {
  edAttestation: { signerEdPub: string; edSig: string };
  pqAttestation: { signerEdPub: string; slhPub: string; slhSig: string } | null;
};
export function attachOracleAttestations(
  ckpt: OracleCheckpoint,
  edAttestations: { signerEdPub: string; edSig: string }[],
  opts?: { pqBundlePieceId?: string | null },
): OracleCheckpoint;
export function packOraclePqBundle(
  checkpointDigestHex: string,
  pqAttestations: { slhPub: string; slhSig: string }[],
): Uint8Array;
export function verifyOraclePqBundle(
  checkpointDigestHex: string,
  bundleBytes: Uint8Array | string,
  opts?: { minPqSigs?: number },
): { ok: boolean; reason?: string; verifiedPqSigs?: number; digestHex?: string };
export function verifyOracleCheckpoint(
  ckpt: unknown,
  opts?: { minQuorum?: number; pqBundleBytes?: Uint8Array | string | null; minPqSigs?: number; expectedPrevDigest?: string | null },
): {
  ok: boolean;
  reason?: string;
  epoch30?: number;
  checkpointDigest?: string;
  verifiedEdSigs?: number;
  verifiedPqSigs?: number;
  pqBundlePieceId?: string | null;
};
export function crossVerifyOracleWithLocalTip(
  ckpt: OracleCheckpoint,
  chainId: string,
  localTip: { height: number; hash: string },
): {
  checked: boolean;
  ok: boolean;
  chain?: string;
  heightDiff?: number;
  hashMatches?: boolean;
  eclipseSuspected?: boolean;
  conflictSuspected?: boolean;
  reason?: string;
};

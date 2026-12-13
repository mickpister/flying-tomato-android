export const VODINS_PROTOCOL: string;
export const VOIP_PROTOCOL: string;
export const VODINS_MANDATORY_GARLIC: boolean;
export const VOIP_MANDATORY_GARLIC: boolean;
export const VODINS_DISPOSITION_CODE: number;
export const VOIP_DISPOSITION_CODE: number;
export const VOIP_WFQ_SERVICE_CLASS: number;
export const VOIP_WFQ_RELAY_CLASS: number;
export const VODINS_WFQ_COVER_CLASS: number;
export const VODINS_COVER_FRAME_BYTES: number;
export const VOIP_SWARM_PARITY: boolean;
export const REKEY_INTERVAL_FRAMES: number;
export const DEFAULT_SAMPLE_RATE: number;
export const DEFAULT_FRAME_MS: number;
export const REPLAY_WINDOW: number;
export const CALL_STATES: readonly string[];

export function deriveVodinsRoute(callerEdPub: string, calleeEdPub: string, callId: string): {
  proto: string;
  vodinsSubnet: string;
  vodinsPort: number;
  vodinsDinsHost: string;
  garlicMandatory: boolean;
  dispositionCode: number;
};
export function assertMandatoryGarlicRoute(opts?: Record<string, unknown>): {
  protocol: string;
  mandatoryGarlic: boolean;
  garlicHop: boolean;
  disposition: string;
  dispositionCode: number;
  dispositionHex: string;
  wfqServiceClass: number;
  wfqRelayClass: number;
  swarmParity: boolean;
  minGarlicHops: number;
  zeroIpEndpoints: boolean;
};
export function buildVoipSwarmEnvelope(wireBytes: Uint8Array, stripeFn: (bytes: Uint8Array) => Uint8Array[]): {
  cells: Uint8Array[];
  dataCells: number;
  parityCells: number;
  stripes: number;
  swarmParity: boolean;
};
export function recoverVoipSwarmEnvelope(cells: Uint8Array[], recoverFn: (cells: Uint8Array[]) => Uint8Array | null): Uint8Array;

export type VoipSession = {
  callId: string;
  proto?: string;
  vodinsSubnet?: string;
  vodinsPort?: number;
  vodinsDinsHost?: string;
  garlicMandatory?: boolean;
  role: "caller" | "callee";
  state: string;
  selfEdPub: string;
  peerEdPub: string;
  selfPhone: string;
  peerPhone: string;
  codec: string;
  sampleRate: number;
  epoch: number;
  txSeq: number;
  rxHighSeq: number;
  rxWindowMask: bigint;
  txKey: Uint8Array;
  rxKey: Uint8Array;
  chainKey: Uint8Array;
  muted: boolean;
  aec: boolean;
  noiseSuppression: boolean;
  autoGain: boolean;
  stats: { txFrames: number; rxFrames: number; rxDroppedReplay: number; rxLostPlc: number; rekeys: number; startedAt: number };
};

export function createCallOffer(input: {
  caller: { edPub: string; edSecret: string; phone?: string };
  callee: { edPub: string; xPub: string; kemPub: string; phone?: string };
  codec?: string;
  sampleRate?: number;
  ts?: number;
}): { offer: Record<string, unknown>; session: VoipSession };

export function acceptCallOffer(
  offer: Record<string, unknown>,
  callee: { edPub: string; edSecret: string; xSecret: string; kemSecret: string; phone?: string },
  now?: number,
): { answer: Record<string, unknown>; session: VoipSession };

export function completeCallHandshake(session: VoipSession, answer: Record<string, unknown>, now?: number): VoipSession;
export function rekeyCallEpoch(session: VoipSession): number;
export function destroyCallSession(session: VoipSession): void;
export function sealVoiceFrame(
  session: VoipSession,
  audioBytes: Uint8Array,
  opts?: { codec?: string; dtmf?: string; cover?: boolean },
): Record<string, unknown>;
export function createCoverVoiceFrame(
  session: VoipSession,
  opts?: { codec?: string },
): Record<string, unknown>;
export function openVoiceFrame(
  session: VoipSession,
  frame: Record<string, unknown>,
): { seq: number; epoch: number; codec: string; dtmf: string; cover: boolean; audio: Uint8Array };
export function sealVoipWireEnvelope(input: {
  toEdPub: string;
  toXPub: string;
  payload: Record<string, unknown>;
}): Uint8Array;
export function openVoipWireEnvelope(input: {
  selfEdPub: string;
  selfXSecret: string;
  bytes: Uint8Array;
}): Record<string, unknown>;
export function computeCallConfirmTag(keyBytes: Uint8Array, callId: string, offerSig: string): string;
export function verifyCallConfirmTag(keyBytes: Uint8Array, callId: string, offerSig: string, tagHex: string): boolean;
export function createRekeyNotice(session: VoipSession, edSecretHex: string, ts?: number): Record<string, unknown>;
export function verifyAndApplyRekeyNotice(
  session: VoipSession,
  notice: Record<string, unknown>,
  now?: number,
): { applied: boolean; epoch: number };
export function createHangupNotice(input: {
  callId: string;
  fromEdPub: string;
  toEdPub: string;
  edSecretHex: string;
  session?: VoipSession | null;
  reason?: string;
  ts?: number;
}): Record<string, unknown>;
export function verifyHangupNotice(
  notice: Record<string, unknown>,
  opts: { expectedPeerEdPub: string; selfEdPub: string; session?: VoipSession | null; now?: number },
): boolean;

export class AdaptiveJitterBuffer {
  targetFrames: number;
  maxFrames: number;
  frameSamples: number;
  plcCount: number;
  lateDrops: number;
  constructor(opts?: { targetFrames?: number; maxFrames?: number; frameSamples?: number });
  push(seq: number, audioBytes: Uint8Array): boolean;
  pop(): { seq: number; plc: boolean; audio: Uint8Array } | null;
}

export function encodePcm16ToWire(samples: Int16Array): Uint8Array;
export function decodeWireToPcm16(bytes: Uint8Array): Int16Array;
export function computePcmRmsDb(samples: Int16Array): { rms: number; dbfs: number };
export function generateDtmfFrame(key: string, sampleRate?: number, frameMs?: number): Uint8Array;

/**
 * The call's jitter buffer, sized from what the link really does.
 *
 * Over I2P a call's round trip is commonly 0.5 to 1.5 s, and a garlic-routed stream delivers in bunches: nothing for
 * a while, then several frames at once. A fixed small buffer turns that into constant gaps. This buffer holds frames
 * until it has `targetMs` of audio, plays one frame per frame time, conceals a frame that is missing while later
 * ones have arrived, and rebuffers (and grows) when it runs dry.
 *
 *   target = clamp(max(4 x jitter + 2 x frame, RTT_SHARE x rtt) + growth, MIN_MS, MAX_MS)
 *
 * jitter is the RFC 3550 interarrival estimate, rtt the stream's measured round trip (stream.ts), and growth is added
 * after each underrun and decays while playback is clean. It keeps a call intelligible on a slow tunnel; it cannot
 * make garlic routing fast. Conversation over I2P has a noticeable delay, and real-time gaming is not supported.
 */
export const MIN_MS = 60;
export const MAX_MS = 1500;
/** Share of the measured round trip the buffer holds at least. */
export const RTT_SHARE = 0.3;

export type JitterStats = {
  targetMs: number;
  depthMs: number;
  jitterMs: number;
  rttMs: number;
  played: number;
  concealed: number;
  late: number;
  underruns: number;
  dropped: number;
  buffering: boolean;
};

/** null: a frame was lost and should be concealed. undefined: nothing to play yet (buffering). */
export type Pop<T> = T | null | undefined;

export class JitterBuffer<T> {
  readonly frameMs: number;
  private frames = new Map<number, T>();
  private next = -1;
  private buffering = true;
  private jitter = 0;
  private lastTransit: number | null = null;
  private rtt = 0;
  private growth = 0;
  private cleanRun = 0;
  private counts = { played: 0, concealed: 0, late: 0, underruns: 0, dropped: 0 };

  constructor(frameMs: number, rttMs = 0) {
    this.frameMs = frameMs;
    this.rtt = rttMs;
  }

  setRtt(ms: number): void {
    if (ms >= 0 && Number.isFinite(ms)) this.rtt = ms;
  }

  targetMs(): number {
    const base = Math.max(4 * this.jitter + 2 * this.frameMs, RTT_SHARE * this.rtt) + this.growth;
    return Math.round(Math.min(MAX_MS, Math.max(MIN_MS, base)));
  }

  private depthFrames(): number {
    return this.frames.size;
  }

  /** A frame with its sender's sequence number, arriving at `nowMs` (this phone's clock). */
  push(seq: number, item: T, nowMs: number): void {
    if (!Number.isInteger(seq) || seq < 0) return;
    // RFC 3550: transit is arrival minus send time; the send clock is the sequence number times the frame length.
    const transit = nowMs - seq * this.frameMs;
    if (this.lastTransit !== null) this.jitter += (Math.abs(transit - this.lastTransit) - this.jitter) / 16;
    this.lastTransit = transit;
    if (this.next >= 0 && seq < this.next) {
      this.counts.late += 1;
      return;
    }
    this.frames.set(seq, item);
    // Never let delay pile up without bound: past twice the target plus a second, the oldest frames go.
    const cap = Math.ceil((2 * this.targetMs() + 1000) / this.frameMs);
    while (this.frames.size > cap) {
      const oldest = Math.min(...this.frames.keys());
      this.frames.delete(oldest);
      this.counts.dropped += 1;
      if (this.next >= 0 && this.next <= oldest) this.next = oldest + 1;
    }
  }

  /** The next frame to play, once per frame time. */
  pop(): Pop<T> {
    if (this.buffering) {
      if (this.depthFrames() * this.frameMs < this.targetMs()) return undefined;
      this.buffering = false;
      const lowest = Math.min(...this.frames.keys());
      if (this.next < 0 || this.next < lowest) this.next = this.next < 0 ? lowest : Math.max(this.next, lowest);
    }
    const item = this.frames.get(this.next);
    if (item !== undefined) {
      this.frames.delete(this.next);
      this.next += 1;
      this.counts.played += 1;
      this.cleanRun += 1;
      if (this.cleanRun >= 250 && this.growth > 0) {
        this.growth = Math.max(0, this.growth - this.frameMs);
        this.cleanRun = 0;
      }
      return item;
    }
    if (this.frames.size > 0) {
      // lost on the way: later frames are here, so conceal this one and move on
      this.next += 1;
      this.counts.concealed += 1;
      return null;
    }
    // ran dry: wait for a fuller buffer, and ask for more depth next time
    this.counts.underruns += 1;
    this.buffering = true;
    this.cleanRun = 0;
    this.growth = Math.min(MAX_MS, this.growth + 2 * this.frameMs);
    return undefined;
  }

  stats(): JitterStats {
    return {
      targetMs: this.targetMs(),
      depthMs: this.depthFrames() * this.frameMs,
      jitterMs: Math.round(this.jitter),
      rttMs: Math.round(this.rtt),
      ...this.counts,
      buffering: this.buffering,
    };
  }
}

export {
  AdaptiveJitterBuffer,
  VODINS_COVER_FRAME_BYTES,
  VODINS_DISPOSITION_CODE,
  VODINS_MANDATORY_GARLIC,
  VODINS_PROTOCOL,
  VODINS_WFQ_COVER_CLASS,
  VOIP_PROTOCOL,
  acceptCallOffer,
  assertMandatoryGarlicRoute,
  buildVoipSwarmEnvelope,
  completeCallHandshake,
  computePcmRmsDb,
  createCallOffer,
  createCoverVoiceFrame,
  decodeWireToPcm16,
  deriveVodinsRoute,
  destroyCallSession,
  encodePcm16ToWire,
  generateDtmfFrame,
  openVoiceFrame,
  recoverVoipSwarmEnvelope,
  rekeyCallEpoch,
  sealVoiceFrame,
} from "./voip-engine.mjs";


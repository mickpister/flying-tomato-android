import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { readCallStage, setCallStage, subscribeCallStage } from "@/lib/flyingtomato/callstage";
import { ACTION_LABEL, DELAY_NOTE, describeCall, type CallAction } from "@/lib/flyingtomato/callstatus";
import {
  bytesToHex,
  destroyMediaSession,
  generateAgreement,
  hexToBytes,
  openFrame,
  openHybrid,
  sealFrame,
  sealHybrid,
  type MediaSession,
} from "@/lib/flyingtomato/crypto";
import { sealBulb } from "@/lib/flyingtomato/pch";
import { ingest, phoneCanSeed, stripe, takePacked, unpackFrames } from "@/lib/flyingtomato/swarm";
import { postCall, subscribeCall, attachCallUplink, deliverRemote, type CallWire } from "@/lib/flyingtomato/callbus";
import {
  callRtt,
  callStatus,
  callStatuses,
  clearCallStatus,
  joinCallRelay,
  placeGroupCall,
  pushCall,
  searchDirectory,
  subscribeCallStatus,
  type CallPacket,
} from "@/lib/flyingtomato/directory";
import {
  AdaptiveJitterBuffer,
  JitterBuffer,
  VOIP_PROTOCOL,
  acceptCallOffer,
  completeCallHandshake,
  computePcmRmsDb,
  createCallOffer,
  decodeWireToPcm16,
  destroyCallSession,
  generateDtmfFrame,
  openVoiceFrame,
  rekeyCallEpoch,
  sealVoiceFrame,
  type JitterStats,
} from "@/lib/flyingtomato/jitter";
import type { VoipSession } from "@/lib/flyingtomato/voip-engine.mjs";
import { isLabAddress } from "@/lib/flyingtomato/mesh";
import { openOpusLink, RING_AUDIO, type OpusLink, type RingMode } from "@/lib/flyingtomato/opus";
import { MAX_SEATS } from "@/lib/flyingtomato/relay";
import { publishStorm, pullStorm } from "@/lib/flyingtomato/directory";
import { contributionKbps, bandwidthBulb, noteBytes, pieceClove, readVoice, remember, resetStorm, voiceBulb, voicePlan } from "@/lib/flyingtomato/storm";
import { useFlyingTomato } from "@/lib/flyingtomato/store";
import { Button, Card } from "./ui";

type Offer = Extract<CallWire, { kind: "offer" }>;

/** One person this phone hears: their own jitter buffer and their own decoder (Opus keeps state per stream). */
type Inbound = { buf: JitterBuffer<Uint8Array>; seq: number; decoder: OpusLink | null; opening: boolean; pcm: Int16Array; read: number };

type Live = {
  ctx: AudioContext;
  nodes: AudioNode[];
  proc: ScriptProcessorNode;
  session: MediaSession;
  uplink: OpusLink;
  raf: number;
  stream?: MediaStream;
  /** The other person's address, or the group's id. */
  remote: string;
  group?: string;
  me: string;
  mode: RingMode;
  pending: Int16Array;
  inbound: Map<string, Inbound>;
  seenPayloads: Set<string>;
  heardRemote: boolean;
  pqSession: VoipSession | null;
  pqJitter: AdaptiveJitterBuffer | null;
  lastRmsDbfs: number;
  lastDtmf: string;
};

const DTMF_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"] as const;

type PqTelemetry = {
  state: "idle" | "dialing" | "connected" | "ended";
  callId: string;
  epoch: number;
  rekeys: number;
  txFrames: number;
  rxFrames: number;
  rxDroppedReplay: number;
  plcCount: number;
  lateDrops: number;
  rmsDbfs: number;
};

type LoopbackReport = {
  ok: boolean;
  ms: number;
  callId: string;
  replayBlocked: boolean;
  plcSynthesized: boolean;
  outOfOrderOk: boolean;
  epochAfterRekey: number;
  dtmfOk: boolean;
  dbfs: number;
  rms: number;
  plcCount: number;
  lateDrops: number;
  error?: string;
};

const EMPTY_PQ: PqTelemetry = {
  state: "idle",
  callId: "",
  epoch: 0,
  rekeys: 0,
  txFrames: 0,
  rxFrames: 0,
  rxDroppedReplay: 0,
  plcCount: 0,
  lateDrops: 0,
  rmsDbfs: -96,
};

const ENDED = new Set(["declined", "busy", "full", "too-many", "failed", "no-direct", "ended"]);

let micMuted = false;
const muteListeners = new Set<() => void>();

function readMuted(): boolean {
  return micMuted;
}

function setMicMuted(next: boolean): void {
  if (micMuted === next) return;
  micMuted = next;
  for (const fn of muteListeners) fn();
}

function subscribeMuted(fn: () => void): () => void {
  muteListeners.add(fn);
  return () => muteListeners.delete(fn);
}

export function CallBanner({ onOpen }: { onOpen: () => void }) {
  const secrets = useFlyingTomato((s) => s.secrets);
  const [offer, setOffer] = useState<Offer | null>(null);
  useEffect(() => {
    return subscribeCall((message) => {
      const me = secrets ? `${secrets.handle}@flyingtomato` : "";
      if (!me) return;
      if (message.kind === "offer" && message.to === me) setOffer(message);
      if ((message.kind === "hangup" || message.kind === "decline") && (message.to === me || message.from === me || (offer?.group && message.group === offer.group))) setOffer(null);
    });
  }, [secrets, offer]);
  useEffect(() => {
    if (!secrets) return;
    const me = `${secrets.handle}@flyingtomato`;
    attachCallUplink((message) => pushCall(message as CallPacket));
    const stop = joinCallRelay(secrets.edSecret, me, (packet) => deliverRemote(packet as CallWire));
    return () => {
      attachCallUplink(null);
      stop();
    };
  }, [secrets]);
  if (!offer) return null;
  const others = (offer.members?.length ?? 2) - 2;
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line bg-raised px-4 py-3">
      <p className="min-w-0 flex-1 text-sm text-fg">
        {offer.fromName} is calling{others > 0 ? ` you and ${others} ${others === 1 ? "other" : "others"}` : ""}
        {offer.via ? ", through a container" : ""}.
      </p>
      <Button
        onClick={() => {
          sessionStorage.setItem("tomato.call.pickup", "1");
          onOpen();
        }}
      >
        Answer
      </Button>
    </div>
  );
}

function useCallStatus(key: string) {
  return useSyncExternalStore(
    subscribeCallStatus,
    () => (key ? callStatus(key) : null),
    () => null,
  );
}

export function Voice() {
  const peers = useFlyingTomato((s) => s.peers);
  const roster = useFlyingTomato((s) => s.roster);
  const activePeer = useFlyingTomato((s) => s.activePeer);
  const focus = useFlyingTomato((s) => s.focus);
  const introduce = useFlyingTomato((s) => s.introduce);
  const secrets = useFlyingTomato((s) => s.secrets);
  const profile = useFlyingTomato((s) => s.profile);
  const trusted = peers.filter((peer) => peer.trusted && !isLabAddress(peer.address) && peer.name !== "Bob Example");
  const circle = roster.length > 0 ? trusted.filter((peer) => roster.includes(peer.address)) : trusted;
  const peer = circle.find((item) => item.address === activePeer) ?? circle[0];
  const [running, setRunning] = useState(false);
  const [plan, setPlan] = useState(voicePlan);
  const mode: RingMode = plan.mode;
  const [skippedAudio, setSkippedAudio] = useState(false);
  const [hearing, setHearing] = useState(false);
  const [who, setWho] = useState("");
  const [error, setError] = useState("");
  const [offer, setOffer] = useState<Offer | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [statusKey, setStatusKey] = useState("");
  const [lastGroup, setLastGroup] = useState<string[]>([]);
  const [jitter, setJitter] = useState<JitterStats | null>(null);
  const [pq, setPq] = useState<PqTelemetry>(EMPTY_PQ);
  const [dtmfSent, setDtmfSent] = useState("");
  const [dtmfRx, setDtmfRx] = useState("");
  const [dtmfNote, setDtmfNote] = useState("");
  const [showKeypad, setShowKeypad] = useState(false);
  const [loopback, setLoopback] = useState<LoopbackReport | null>(null);
  const muted = useSyncExternalStore(subscribeMuted, readMuted, readMuted);
  const status = useCallStatus(statusKey);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveRef = useRef<Live | null>(null);
  const pqSessionRef = useRef<VoipSession | null>(null);
  const earlyFrames = useRef<Extract<CallWire, { kind: "frame" }>[]>([]);
  const me = secrets ? `${secrets.handle}@flyingtomato` : "";

  function syncPq(session: VoipSession | null, pqJitter: AdaptiveJitterBuffer | null, rmsDbfs: number) {
    if (!session) {
      setPq((prev) => (prev.state === "idle" && prev.rmsDbfs === rmsDbfs ? prev : { ...EMPTY_PQ, rmsDbfs }));
      return;
    }
    const nextState: PqTelemetry["state"] =
      session.state === "connected" ? "connected" : session.state === "dialing" ? "dialing" : session.state === "ended" ? "ended" : "idle";
    const next: PqTelemetry = {
      state: nextState,
      callId: session.callId,
      epoch: session.epoch,
      rekeys: session.stats.rekeys,
      txFrames: session.stats.txFrames,
      rxFrames: session.stats.rxFrames,
      rxDroppedReplay: session.stats.rxDroppedReplay,
      plcCount: pqJitter?.plcCount ?? session.stats.rxLostPlc,
      lateDrops: pqJitter?.lateDrops ?? 0,
      rmsDbfs,
    };
    setPq((prev) =>
      prev.state === next.state &&
      prev.callId === next.callId &&
      prev.epoch === next.epoch &&
      prev.rekeys === next.rekeys &&
      prev.txFrames === next.txFrames &&
      prev.rxFrames === next.rxFrames &&
      prev.rxDroppedReplay === next.rxDroppedReplay &&
      prev.plcCount === next.plcCount &&
      prev.lateDrops === next.lateDrops &&
      prev.rmsDbfs === next.rmsDbfs
        ? prev
        : next,
    );
  }

  useEffect(() => {
    const stream = liveRef.current?.stream;
    if (!stream) return;
    for (const track of stream.getAudioTracks()) track.enabled = !muted;
  }, [muted]);

  useEffect(() => {
    resetStorm();
    let stop = false;
    const tick = () => {
      if (!me) return;
      const mine = { id: me, kbps: contributionKbps() };
      remember(mine);
      if (!stop) setPlan(voicePlan());
      if (!secrets) return;
      void publishStorm(secrets.edSecret, bandwidthBulb(mine)).catch(() => undefined);
      void pullStorm()
        .then((rows) => {
          if (stop) return;
          for (const row of rows) remember(row);
          setPlan(voicePlan());
        })
        .catch(() => undefined);
    };
    tick();
    const id = window.setInterval(tick, 8000);
    return () => {
      stop = true;
      window.clearInterval(id);
    };
  }, [me, secrets]);

  // A call that ends, is declined, finds them busy or the container full stops the audio and wipes the key.
  useEffect(() => {
    if (!status || !ENDED.has(status.phase)) return;
    if (liveRef.current && liveRef.current.remote === status.key) {
      stop(liveRef);
      if (pqSessionRef.current) {
        destroyCallSession(pqSessionRef.current);
        pqSessionRef.current = null;
      }
      setPq(EMPTY_PQ);
      setRunning(false);
      setHearing(false);
      setCallStage("idle");
    }
  }, [status]);

  useEffect(() => {
    return subscribeCall((message) => {
      if (!me) return;
      if (message.kind === "offer" && message.to === me) {
        setOffer(message);
        setStatusKey(message.group ?? message.from);
      }
      const live = liveRef.current;
      if (message.kind === "answer" && message.to === me && message.from !== me && message.pqAnswer) {
        const activePq = live?.pqSession ?? pqSessionRef.current;
        if (activePq && activePq.role === "caller" && activePq.state === "dialing") {
          try {
            completeCallHandshake(activePq, message.pqAnswer);
            syncPq(activePq, live?.pqJitter ?? null, live?.lastRmsDbfs ?? -96);
          } catch {
            /* ignore mismatched or invalid PQ answer */
          }
        }
      }
      if ((message.kind === "hangup" || message.kind === "decline") && (message.to === me || message.from === me)) {
        if (!message.group || message.from === me) {
          setOffer((current) => (current && (current.from === message.from || current.from === message.to) ? null : current));
          if (live && (live.remote === message.from || live.remote === message.to || live.remote === message.group)) {
            stop(liveRef);
            if (pqSessionRef.current) {
              destroyCallSession(pqSessionRef.current);
              pqSessionRef.current = null;
            }
            setPq(EMPTY_PQ);
            setRunning(false);
            setCallStage("idle");
            setHearing(false);
          }
        }
      }
      if (message.kind === "frame" && message.from !== me) {
        const mine = live && (live.group ? message.group === live.group : message.to === me && message.from === live.remote);
        if (mine && live) take(live, message);
        else if (message.to === me || message.group) {
          earlyFrames.current.push(message);
          if (earlyFrames.current.length > 24) earlyFrames.current.shift();
        }
      }
    });
  }, [me]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const live = liveRef.current;
      if (live) {
        // the jitter buffer plans from the call's measured round trip
        const rtt = callRtt(live.remote);
        for (const row of live.inbound.values()) row.buf.setRtt(rtt);
        const first = live.inbound.values().next().value as Inbound | undefined;
        const nextStats = first ? first.buf.stats() : null;
        setJitter((prev) => {
          if (!nextStats && !prev) return prev;
          if (
            prev &&
            nextStats &&
            prev.targetMs === nextStats.targetMs &&
            prev.rttMs === nextStats.rttMs &&
            prev.concealed === nextStats.concealed &&
            prev.buffering === nextStats.buffering
          ) {
            return prev;
          }
          return nextStats;
        });
        syncPq(live.pqSession ?? pqSessionRef.current, live.pqJitter, live.lastRmsDbfs);
      } else if (pqSessionRef.current) {
        syncPq(pqSessionRef.current, null, -96);
      }
      let flag = "";
      try {
        flag = sessionStorage.getItem("tomato.call.hangup") || "";
        if (flag === "1") sessionStorage.removeItem("tomato.call.hangup");
      } catch {
        flag = "";
      }
      if (flag !== "1") return;
      hangUp();
    }, 300);
    return () => window.clearInterval(id);
  }, []);

  /** Opens what arrived and queues each Opus frame in its sender's jitter buffer. */
  function take(live: Live, message: Extract<CallWire, { kind: "frame" }>) {
    const sender = live.group ? message.from : live.remote;
    let row = live.inbound.get(sender);
    if (!row) {
      row = { buf: new JitterBuffer<Uint8Array>(RING_AUDIO[live.mode].packetMs, callRtt(live.remote)), seq: 0, decoder: null, opening: false, pcm: new Int16Array(0), read: 0 };
      live.inbound.set(sender, row);
    }
    if (!row.decoder && !row.opening) {
      row.opening = true;
      const target = row;
      void openOpusLink(live.mode)
        .then((link) => {
          if (liveRef.current === live) target.decoder = link;
          else link.close();
        })
        .catch(() => {
          target.opening = false;
        });
    }
    const now = performance.now();
    try {
      if (message.nonce === "pq" && message.pqFrame) {
        if (!live.pqSession || live.pqSession.state !== "connected") return;
        const opened = openVoiceFrame(live.pqSession, message.pqFrame);
        if (!live.pqJitter) {
          live.pqJitter = new AdaptiveJitterBuffer({ targetFrames: 3, frameSamples: 320 });
        }
        live.pqJitter.push(opened.seq, opened.audio);
        const played = live.pqJitter.pop();
        if (played && played.audio.byteLength >= 2) {
          live.lastRmsDbfs = computePcmRmsDb(decodeWireToPcm16(played.audio)).dbfs;
        }
        if (opened.dtmf) {
          live.lastDtmf = opened.dtmf;
          setDtmfRx((prev) => `${prev}${opened.dtmf}`.slice(-16));
        }
        if (!live.heardRemote) {
          live.heardRemote = true;
          setHearing(true);
        }
        return;
      }
      let frames: Uint8Array[] = [];
      if (message.nonce === "swarm") {
        const payload = ingest(hexToBytes(message.ct));
        if (!payload || payload.length < 13) return;
        const id = bytesToHex(payload.subarray(0, 16));
        if (live.seenPayloads.has(id)) return;
        live.seenPayloads.add(id);
        if (live.seenPayloads.size > 400) live.seenPayloads.delete(live.seenPayloads.values().next().value as string);
        const opened = openFrame(live.session, {
          seq: message.seq,
          nonce: bytesToHex(payload.subarray(0, 12)),
          ct: bytesToHex(payload.subarray(12)),
        });
        frames = unpackFrames(opened);
      } else {
        const raw = openFrame(live.session, { seq: message.seq, nonce: message.nonce, ct: message.ct });
        const packet = readVoice(raw);
        if (packet.offer) remember(packet.offer);
        noteBytes(raw.byteLength);
        frames = [packet.opus];
      }
      for (const frame of frames) row.buf.push(row.seq++, frame, now);
      if (!live.heardRemote) {
        live.heardRemote = true;
        setHearing(true);
      }
    } catch {
      setSkippedAudio(true);
    }
  }

  function begin(kind: "tone" | "mic", remote: string, key: Uint8Array, group?: string, pqSession: VoipSession | null = null) {
    setError("");
    setHearing(false);
    setSkippedAudio(false);
    void (async () => {
      try {
        stop(liveRef);
        const uplink = await openOpusLink(mode);
        const ctx = new AudioContext({ sampleRate: 48_000 });
        const session: MediaSession = { key, seq: 0 };
        const proc = ctx.createScriptProcessor(2048, 1, 1);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        const outGain = ctx.createGain();
        outGain.gain.value = 0.9;
        const nodes: AudioNode[] = [proc, analyser, outGain];
        let stream: MediaStream | undefined;
        if (kind === "mic") {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          const mic = ctx.createMediaStreamSource(stream);
          mic.connect(proc);
          nodes.push(mic);
        } else {
          const osc = ctx.createOscillator();
          const mod = ctx.createOscillator();
          const modGain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.value = 174;
          mod.frequency.value = 3;
          modGain.gain.value = 28;
          mod.connect(modGain);
          modGain.connect(osc.frequency);
          osc.connect(proc);
          osc.start();
          mod.start();
          nodes.push(osc, mod, modGain);
        }
        proc.connect(analyser);
        analyser.connect(outGain);
        outGain.connect(ctx.destination);
        const activePq = pqSession ?? pqSessionRef.current;
        const live: Live = {
          ctx,
          nodes,
          proc,
          session,
          uplink,
          raf: 0,
          stream,
          remote,
          group,
          me,
          mode,
          pending: new Int16Array(0),
          inbound: new Map(),
          seenPayloads: new Set(),
          heardRemote: false,
          pqSession: activePq,
          pqJitter: activePq ? new AdaptiveJitterBuffer({ targetFrames: 3, frameSamples: 320 }) : null,
          lastRmsDbfs: -96,
          lastDtmf: "",
        };
        liveRef.current = live;
        for (const message of earlyFrames.current) {
          if (group ? message.group === group : message.to === me && message.from === remote) take(live, message);
        }
        earlyFrames.current = [];
        let ticks = 0;
        proc.onaudioprocess = (event) => {
          const current = liveRef.current;
          if (!current) return;
          if (!micMuted) {
            const input = event.inputBuffer.getChannelData(0);
            const samples = resample(input, current.ctx.sampleRate, 48_000);
            const pcm = new Int16Array(samples.length);
            for (let i = 0; i < samples.length; i++) {
              const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
              pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
            }
            current.lastRmsDbfs = computePcmRmsDb(pcm).dbfs;
            current.pending = concat(current.pending, pcm);
            const maxPending = current.uplink.frameSamples * 8;
            if (current.pending.length > maxPending) {
              current.pending = current.pending.slice(current.pending.length - maxPending);
            }
            while (current.pending.length >= current.uplink.frameSamples) {
              const frame = current.pending.slice(0, current.uplink.frameSamples);
              current.pending = current.pending.slice(current.uplink.frameSamples);
              try {
                const plan = voicePlan();
                const nextRate = RING_AUDIO[plan.mode].bitrate;
                if (current.uplink.bitrate !== nextRate) current.uplink.setBitrate(nextRate);
                const opus = current.uplink.encode(frame);
                const row = { id: current.me, kbps: contributionKbps() };
                remember(row);
                noteBytes(voiceBulb(opus, row).byteLength);
                const packed = takePacked(current.remote, opus, ticks > 0 && ticks % 12 === 0);
                if (packed) {
                  const sealedPack = sealFrame(current.session, packed);
                  const nonce = hexToBytes(sealedPack.nonce);
                  const hidden = hexToBytes(sealedPack.ct);
                  const payload = new Uint8Array(nonce.length + hidden.length);
                  payload.set(nonce, 0);
                  payload.set(hidden, nonce.length);
                  const cells = stripe(payload);
                  for (const cell of cells) {
                    postCall({
                      kind: "frame",
                      from: current.me,
                      to: current.group ? "*" : current.remote,
                      ...(current.group ? { group: current.group } : {}),
                      seq: sealedPack.seq,
                      nonce: "swarm",
                      ct: bytesToHex(cell),
                    });
                  }
                  if (secrets) {
                    void phoneCanSeed().then((seeding) => {
                      if (!seeding) return;
                      for (const cell of cells) {
                        void publishStorm(secrets.edSecret, sealBulb([pieceClove(cell)])).catch(() => undefined);
                      }
                    });
                  }
                }
                ticks += 1;
              } catch {
                setSkippedAudio(true);
              }
            }
          } else {
            current.pending = new Int16Array(0);
          }
          const output = event.outputBuffer.getChannelData(0);
          output.fill(0);
          if (!current.heardRemote) return;
          // Each person's audio comes out of their own jitter buffer, one frame per frame time; this phone mixes them.
          const need = Math.round((output.length * 48_000) / current.ctx.sampleRate);
          const mix = new Float32Array(need);
          for (const row of current.inbound.values()) {
            while (row.pcm.length - row.read < need) {
              const item = row.buf.pop();
              if (item === undefined) break; // still buffering
              const silent = new Int16Array(row.decoder?.frameSamples ?? (48 * RING_AUDIO[current.mode].packetMs));
              let heard: Int16Array = silent;
              if (item !== null && row.decoder) {
                try {
                  heard = row.decoder.decode(item);
                } catch {
                  heard = silent;
                }
              }
              row.pcm = concat(row.pcm.slice(row.read), heard);
              row.read = 0;
            }
            const have = Math.min(need, row.pcm.length - row.read);
            for (let i = 0; i < have; i++) mix[i] = (mix[i] ?? 0) + (row.pcm[row.read + i] ?? 0) / 0x8000;
            row.read += have;
            if (row.read >= row.pcm.length) {
              row.pcm = new Int16Array(0);
              row.read = 0;
            }
          }
          const played = resample(mix, 48_000, current.ctx.sampleRate);
          for (let i = 0; i < output.length; i++) output[i] = Math.max(-1, Math.min(1, played[i] ?? 0));
        };
        const bins = new Uint8Array(analyser.frequencyBinCount);
        const draw = () => {
          const canvas = canvasRef.current;
          const context = canvas?.getContext("2d");
          if (canvas && context) {
            analyser.getByteFrequencyData(bins);
            context.clearRect(0, 0, canvas.width, canvas.height);
            const gap = 4;
            const width = (canvas.width - gap * bins.length) / bins.length;
            context.fillStyle = getComputedStyle(canvas).color;
            for (let i = 0; i < bins.length; i++) {
              const height = ((bins[i] ?? 0) / 255) * canvas.height;
              context.fillRect(i * (width + gap), canvas.height - height, width, height);
            }
          }
          if (liveRef.current) liveRef.current.raf = requestAnimationFrame(draw);
        };
        live.raf = requestAnimationFrame(draw);
        setRunning(true);
        setCallStage("full", group ? "Group call" : peer?.name || "Call");
      } catch (err) {
        setError(err instanceof Error ? err.message : "The call did not start.");
        setRunning(false);
        setCallStage("idle");
      }
    })();
  }

  function hangUp() {
    const live = liveRef.current;
    if (live) {
      if (live.group) postCall({ kind: "hangup", from: live.me, to: "*", group: live.group });
      else postCall({ kind: "hangup", from: live.me, to: live.remote });
    }
    stop(liveRef);
    if (pqSessionRef.current) {
      destroyCallSession(pqSessionRef.current);
      pqSessionRef.current = null;
    }
    setPq(EMPTY_PQ);
    setDtmfNote("");
    setRunning(false);
    setCallStage("idle");
    setHearing(false);
  }

  function placeCall(kind: "tone" | "mic", prefer?: "direct" | "relay", to = peer) {
    if (!secrets || !to) {
      setError("Select a person first.");
      return;
    }
    const key = crypto.getRandomValues(new Uint8Array(32));
    const envelope = sealHybrid(bytesToHex(key), to.xPub, to.kemPub);
    let pqOffer: Record<string, unknown> | undefined;
    let pqSession: VoipSession | null = null;
    if (to.edPub && to.xPub && to.kemPub) {
      try {
        const created = createCallOffer({
          caller: { edPub: secrets.edPub, edSecret: secrets.edSecret, phone: profile?.phone },
          callee: { edPub: to.edPub, xPub: to.xPub, kemPub: to.kemPub },
          codec: "opus",
        });
        pqOffer = created.offer;
        pqSession = created.session;
        pqSessionRef.current = pqSession;
        syncPq(pqSession, null, -96);
      } catch {
        pqSession = null;
      }
    }
    setStatusKey(to.address);
    postCall({
      kind: "offer",
      from: me,
      to: to.address,
      fromName: secrets.displayName,
      envelope,
      ...(pqOffer ? { pqOffer } : {}),
      ...(prefer ? { prefer } : {}),
    });
    begin(kind, to.address, key, undefined, pqSession);
  }

  function placeGroup(addresses: string[], prefer?: "direct" | "relay") {
    if (!secrets) return;
    const people = addresses.map((address) => trusted.find((item) => item.address === address)).filter((item): item is NonNullable<typeof item> => !!item);
    const key = crypto.getRandomValues(new Uint8Array(32));
    const offers: Record<string, CallPacket> = {};
    for (const person of people) {
      offers[person.address] = { kind: "offer", from: me, to: person.address, fromName: secrets.displayName, envelope: sealHybrid(bytesToHex(key), person.xPub, person.kemPub) };
    }
    setLastGroup(addresses);
    setError("");
    void placeGroupCall(addresses, offers, prefer)
      .then((id) => {
        setStatusKey(id);
        if (!ENDED.has(callStatus(id)?.phase ?? "")) begin("mic", id, key, id);
      })
      .catch((err) => {
        // an 11th person is refused with a status of its own; anything else is said here
        const latest = callStatuses()[0];
        if ((err as { reason?: string }).reason === "too-many" && latest) setStatusKey(latest.key);
        else setError(err instanceof Error ? err.message : "The group call did not start.");
      });
  }

  function answer(kind: "tone" | "mic") {
    if (!secrets || !offer) return;
    try {
      const opened = openHybrid(offer.envelope, secrets.xSecret, secrets.kemSecret);
      const key = hexToBytes(opened);
      if (offer.group) {
        postCall({ kind: "answer", from: me, to: "*", group: offer.group });
        setStatusKey(offer.group);
        begin(kind, offer.group, key, offer.group);
      } else {
        let pqAnswer: Record<string, unknown> | undefined;
        let pqSession: VoipSession | null = null;
        if (offer.pqOffer) {
          try {
            const accepted = acceptCallOffer(offer.pqOffer, {
              edPub: secrets.edPub,
              edSecret: secrets.edSecret,
              xSecret: secrets.xSecret,
              kemSecret: secrets.kemSecret,
              phone: profile?.phone,
            });
            pqAnswer = accepted.answer;
            pqSession = accepted.session;
            pqSessionRef.current = pqSession;
            syncPq(pqSession, null, -96);
          } catch {
            pqSession = null;
          }
        }
        postCall({ kind: "answer", from: me, to: offer.from, ...(pqAnswer ? { pqAnswer } : {}) });
        setStatusKey(offer.from);
        begin(kind, offer.from, key, undefined, pqSession);
      }
      setOffer(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The call key did not open.");
    }
  }

  function decline() {
    if (!offer) return;
    if (offer.group) postCall({ kind: "decline", from: me, to: "*", group: offer.group });
    else postCall({ kind: "decline", from: me, to: offer.from });
    setOffer(null);
  }

  function handleRekeyEpoch() {
    const live = liveRef.current;
    const activePq = live?.pqSession ?? pqSessionRef.current;
    if (!activePq || activePq.state !== "connected") return;
    const nextEpoch = rekeyCallEpoch(activePq);
    if (live) {
      const sealed = sealVoiceFrame(activePq, new Uint8Array(0), { codec: activePq.codec });
      postCall({
        kind: "frame",
        from: live.me,
        to: live.remote,
        seq: Number(sealed.seq ?? 0),
        nonce: "pq",
        ct: String(sealed.ct ?? ""),
        pqFrame: sealed,
      });
    }
    syncPq(activePq, live?.pqJitter ?? null, live?.lastRmsDbfs ?? -96);
    setDtmfNote(`Forward-secret epoch ratcheted to E${nextEpoch}.`);
  }

  function sendDtmf(digit: string) {
    const bytes = generateDtmfFrame(digit);
    const level = computePcmRmsDb(decodeWireToPcm16(bytes));
    setDtmfSent((prev) => `${prev}${digit}`.slice(-16));
    const live = liveRef.current;
    const activePq = live?.pqSession ?? pqSessionRef.current;
    if (live && activePq && activePq.state === "connected") {
      const sealed = sealVoiceFrame(activePq, bytes, { codec: "pcm16", dtmf: digit });
      postCall({
        kind: "frame",
        from: live.me,
        to: live.remote,
        seq: Number(sealed.seq ?? 0),
        nonce: "pq",
        ct: String(sealed.ct ?? ""),
        pqFrame: sealed,
      });
      syncPq(activePq, live.pqJitter, level.dbfs);
      setDtmfNote(`Sent "${digit}" sealed (E${activePq.epoch} #${Number(sealed.seq ?? 0)}, ${level.dbfs} dBFS)`);
    } else {
      setPq((prev) => ({ ...prev, rmsDbfs: level.dbfs }));
      setDtmfNote(`Synthesized "${digit}" (${bytes.byteLength}B Q.23 PCM, ${level.dbfs} dBFS)`);
    }
  }

  function runPqLoopbackTest() {
    const t0 = performance.now();
    let caller: VoipSession | null = null;
    let callee: VoipSession | null = null;
    try {
      const aKeys = secrets
        ? { edPub: secrets.edPub, edSecret: secrets.edSecret }
        : (() => {
            const g = generateAgreement();
            return { edPub: g.edPub, edSecret: g.edSecret };
          })();
      const bKeys = generateAgreement();
      const created = createCallOffer({
        caller: { edPub: aKeys.edPub, edSecret: aKeys.edSecret, phone: profile?.phone || "5550101001" },
        callee: { edPub: bKeys.edPub, xPub: bKeys.xPub, kemPub: bKeys.kemPub, phone: "5550102002" },
        codec: "opus",
      });
      caller = created.session;
      const accepted = acceptCallOffer(created.offer, {
        edPub: bKeys.edPub,
        edSecret: bKeys.edSecret,
        xSecret: bKeys.xSecret,
        kemSecret: bKeys.kemSecret,
        phone: "5550102002",
      });
      callee = accepted.session;
      completeCallHandshake(caller, accepted.answer);

      const f0 = sealVoiceFrame(caller, generateDtmfFrame("5"), { dtmf: "5" });
      sealVoiceFrame(caller, generateDtmfFrame("1")); // seq 1 intentionally dropped -> PLC
      const f2 = sealVoiceFrame(caller, generateDtmfFrame("9"), { dtmf: "9" });
      const f3 = sealVoiceFrame(caller, generateDtmfFrame("#"), { dtmf: "#" });

      const o0 = openVoiceFrame(callee, f0);
      const o3 = openVoiceFrame(callee, f3);
      const o2 = openVoiceFrame(callee, f2);

      let replayBlocked = false;
      try {
        openVoiceFrame(callee, f0);
      } catch {
        replayBlocked = true;
      }

      const jb = new AdaptiveJitterBuffer({ targetFrames: 3, frameSamples: 320 });
      jb.push(o0.seq, o0.audio);
      jb.push(o3.seq, o3.audio);
      jb.push(o2.seq, o2.audio);
      const p0 = jb.pop();
      const p1 = jb.pop();
      const p2 = jb.pop();

      const level = p0 ? computePcmRmsDb(decodeWireToPcm16(p0.audio)) : { rms: 0, dbfs: -96 };
      const epochAfterRekey = rekeyCallEpoch(caller);
      const postRekey = sealVoiceFrame(caller, generateDtmfFrame("0"), { dtmf: "0" });
      const openedPost = openVoiceFrame(callee, postRekey);

      const ok = Boolean(
        replayBlocked &&
          p0 &&
          !p0.plc &&
          p1 &&
          p1.plc &&
          p2 &&
          !p2.plc &&
          p2.seq === 2 &&
          openedPost.epoch === epochAfterRekey &&
          o0.dtmf === "5" &&
          openedPost.dtmf === "0",
      );
      setLoopback({
        ok,
        ms: Math.round(performance.now() - t0),
        callId: String(created.offer.callId ?? caller.callId),
        replayBlocked,
        plcSynthesized: Boolean(p1?.plc),
        outOfOrderOk: Boolean(p2 && !p2.plc && p2.seq === 2),
        epochAfterRekey,
        dtmfOk: o0.dtmf === "5" && openedPost.dtmf === "0",
        dbfs: level.dbfs,
        rms: level.rms,
        plcCount: jb.plcCount,
        lateDrops: jb.lateDrops,
      });
    } catch (err) {
      setLoopback({
        ok: false,
        ms: Math.round(performance.now() - t0),
        callId: "",
        replayBlocked: false,
        plcSynthesized: false,
        outOfOrderOk: false,
        epochAfterRekey: 0,
        dtmfOk: false,
        dbfs: -96,
        rms: 0,
        plcCount: 0,
        lateDrops: 0,
        error: err instanceof Error ? err.message : "PQ loopback self-test failed.",
      });
    } finally {
      if (caller) destroyCallSession(caller);
      if (callee) destroyCallSession(callee);
    }
  }

  function act(action: CallAction) {
    if (!status) return;
    if (action === "hangup") {
      if (offer && !running) decline();
      else hangUp();
      return;
    }
    if (action === "dismiss") {
      clearCallStatus(status.key);
      setStatusKey("");
      return;
    }
    const prefer = action === "try-direct" ? "direct" : action === "try-relay" ? "relay" : undefined;
    if (status.group) {
      placeGroup(lastGroup, prefer);
      return;
    }
    const target = trusted.find((item) => item.address === status.key);
    placeCall("mic", prefer, target);
  }

  useEffect(() => {
    if (!offer || sessionStorage.getItem("tomato.call.pickup") !== "1") return;
    sessionStorage.removeItem("tomato.call.pickup");
    answer("mic");
  }, [offer]);

  const shown = status ? describeCall(status) : null;
  const toggle = (address: string) => setPicked((list) => (list.includes(address) ? list.filter((item) => item !== address) : [...list, address]));

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-3xl text-fg">Calls</h1>
          <p className="mt-1 text-sm text-muted">Pick up, talk, hang up. The call finds its own speed.</p>
        </div>
        <span className="rounded-full border border-line bg-surface px-3 py-1 text-xs text-fg">
          {pq.state === "connected"
            ? `PQ X25519+ML-KEM-768 · E${pq.epoch}`
            : pq.state === "dialing"
              ? `PQ Dialing · E${pq.epoch}`
              : "PQ Ready · X25519+ML-KEM-768"}
        </span>
      </div>
      {offer ? (
        <Card>
          <p className="text-sm text-fg">
            {offer.fromName} is calling{offer.group ? `, a group call with ${(offer.members?.length ?? 2) - 1} others` : ""}
            {offer.via ? ", through a container" : ""}.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => answer("mic")}>Pick up</Button>
            <Button variant="danger" onClick={decline}>
              Decline
            </Button>
          </div>
        </Card>
      ) : null}
      {shown && status ? (
        <Card>
          <p className="text-base text-fg">{shown.title}</p>
          <p className="mt-1 text-sm text-muted">{shown.detail}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {shown.actions.map((action) => (
              <Button key={action} variant={action === "hangup" ? "danger" : action === "dismiss" ? "quiet" : "primary"} onClick={() => act(action)}>
                {ACTION_LABEL[action]}
              </Button>
            ))}
          </div>
          {status.phase === "connected" && jitter ? (
            <p className="mt-2 text-sm text-muted">
              Holding {jitter.targetMs} ms of audio
              {jitter.rttMs ? ` for a ${jitter.rttMs} ms round trip` : ""}
              {jitter.concealed ? `, ${jitter.concealed} lost ${jitter.concealed === 1 ? "frame" : "frames"} covered` : ""}.
            </p>
          ) : null}
        </Card>
      ) : null}
      <Card>
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">Call someone</span>
          <input
            value={who}
            onChange={(event) => setWho(event.target.value)}
            placeholder="@name or phone number"
            className="min-h-12 w-full rounded-xl border border-line bg-bg px-3 text-fg"
          />
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="quiet"
            onClick={() => {
              const needle = who.trim().toLowerCase().replace(/^@/, "");
              if (!needle) return;
              const known = trusted.find(
                (item) => item.name.toLowerCase().includes(needle) || item.address.toLowerCase().includes(needle),
              );
              if (known) {
                focus(known.address);
                setError("");
                return;
              }
              void searchDirectory(who.trim())
                .then(async (hits) => {
                  const hit = hits[0];
                  if (!hit) {
                    setError("No one by that name or number.");
                    return;
                  }
                  const already = trusted.find((item) => item.address === hit.address);
                  if (already) {
                    focus(already.address);
                    setError("");
                    return;
                  }
                  await introduce(hit.address, hit.displayName);
                  setError(`Hello sent to ${hit.displayName}. The call works after they accept.`);
                })
                .catch(() => setError("The directory did not answer."));
            }}
          >
            Find
          </Button>
        </div>
        <label className="mt-4 block">
          <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">Accepted people</span>
          {circle.length === 0 ? (
            <p className="text-sm text-muted">No one has accepted yet. Find them by @name or phone, and wait for yes.</p>
          ) : (
          <select
            value={peer?.address ?? ""}
            onChange={(event) => focus(event.target.value)}
            className="min-h-12 w-full rounded-xl border border-line bg-bg px-3 text-fg"
          >
            {circle.map((item) => (
              <option key={item.address} value={item.address}>
                {item.name}
              </option>
            ))}
          </select>
          )}
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button disabled={running || !peer} onClick={() => placeCall("mic")}>
            Call
          </Button>
          {running ? (
            <Button variant="quiet" onClick={() => setMicMuted(!muted)}>
              {muted ? "Unmute mic" : "Mute mic"}
            </Button>
          ) : null}
          <Button variant="danger" disabled={!running} onClick={hangUp}>
            Hang up
          </Button>
        </div>
        {error ? <p className="mt-3 text-sm text-clay">{error}</p> : null}
        <p className="mt-3 text-sm text-muted">
          {plan.people} {plan.people === 1 ? "phone is" : "phones are"} contributing {plan.kbps} kbps on this network, separate from I2P. This call uses {RING_AUDIO[mode].label}.
        </p>
        {hearing ? <p className="mt-3 text-sm text-fg">Receiving their Opus packets.</p> : null}
        {skippedAudio ? <p className="mt-1 text-sm text-muted">Some audio could not be opened and was skipped.</p> : null}
        <p className="mt-3 text-sm text-muted">{DELAY_NOTE}</p>
      </Card>
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium tracking-wide text-muted uppercase">
            Post-Quantum VoIP ({VOIP_PROTOCOL})
          </span>
          <span className="text-xs text-muted">
            {pq.callId ? `Call ${pq.callId.slice(0, 12)}… · E${pq.epoch}` : "Standby"}
          </span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-xl border border-line bg-bg p-2.5 text-xs">
            <div className="text-muted">Jitter / RTT</div>
            <div className="mt-0.5 font-mono text-fg">
              {jitter?.targetMs ?? 60} ms · {jitter?.rttMs ?? 0} ms
            </div>
          </div>
          <div className="rounded-xl border border-line bg-bg p-2.5 text-xs">
            <div className="text-muted">PLC / Drops</div>
            <div className="mt-0.5 font-mono text-fg">
              PLC {pq.plcCount + (jitter?.concealed ?? 0)} · Late {pq.lateDrops + (jitter?.late ?? 0)} · Rep {pq.rxDroppedReplay}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-bg p-2.5 text-xs">
            <div className="text-muted">Epoch / Frames</div>
            <div className="mt-0.5 font-mono text-fg">
              E{pq.epoch} ({pq.rekeys}) · {pq.txFrames}/{pq.rxFrames}
            </div>
          </div>
          <div className="rounded-xl border border-line bg-bg p-2.5 text-xs">
            <div className="text-muted">Audio RMS</div>
            <div className="mt-0.5 font-mono text-fg">{pq.rmsDbfs} dBFS</div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="quiet" disabled={pq.state !== "connected"} onClick={handleRekeyEpoch}>
            Rekey Epoch (E{pq.epoch} → E{pq.epoch + 1})
          </Button>
          <Button variant="quiet" onClick={() => setShowKeypad((v) => !v)}>
            {showKeypad ? "Hide DTMF" : "DTMF Keypad"}
          </Button>
          <Button variant="quiet" onClick={runPqLoopbackTest}>
            PQ Loopback Self-Test
          </Button>
        </div>
        {showKeypad || pq.state === "connected" ? (
          <div className="mt-3 space-y-2">
            <div className="grid grid-cols-3 gap-2">
              {DTMF_KEYS.map((digit) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => sendDtmf(digit)}
                  className="min-h-12 rounded-xl border border-line bg-bg text-base font-medium text-fg active:bg-raised"
                >
                  {digit}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted">
              Sent: {dtmfSent || "—"} · RX: {dtmfRx || "—"} {dtmfNote ? `· ${dtmfNote}` : ""}
            </p>
          </div>
        ) : null}
        {loopback ? (
          <div className="mt-3 rounded-xl border border-line bg-bg p-3 text-xs text-fg">
            {loopback.ok ? "PASS" : "FAIL"} ({loopback.ms} ms) · X25519+ML-KEM-768 · Replay blocked{" "}
            {loopback.replayBlocked ? "yes" : "no"} · PLC {loopback.plcSynthesized ? "yes" : "no"} · Reorder{" "}
            {loopback.outOfOrderOk ? "yes" : "no"} · Rekey E0→E{loopback.epochAfterRekey} · DTMF{" "}
            {loopback.dtmfOk ? "yes" : "no"} · {loopback.dbfs} dBFS
            {loopback.error ? ` · ${loopback.error}` : ""}
          </div>
        ) : null}
      </Card>
      {circle.length >= 2 ? (
        <Card>
          <span className="mb-1.5 block text-xs font-medium tracking-wide text-muted uppercase">Group call</span>
          <p className="text-sm text-muted">
            Up to {MAX_SEATS} people, you included. Audio is sealed end to end and forwarded, never mixed by a server: through your container when you have one, otherwise through your phone, which needs a strong upload.
          </p>
          <ul className="mt-2 grid gap-1">
            {circle.map((item) => (
              <li key={item.address}>
                <label className="flex items-center gap-2 text-sm text-fg">
                  <input type="checkbox" checked={picked.includes(item.address)} onChange={() => toggle(item.address)} />
                  {item.name}
                </label>
              </li>
            ))}
          </ul>
          {picked.length + 1 > MAX_SEATS ? <p className="mt-2 text-sm text-clay">That is {picked.length + 1} people with you. A group call holds up to {MAX_SEATS}.</p> : null}
          <div className="mt-3">
            <Button disabled={running || picked.length < 2} onClick={() => placeGroup(picked)}>
              Group call ({picked.length + 1})
            </Button>
          </div>
        </Card>
      ) : null}
      <canvas ref={canvasRef} width={640} height={96} className="h-24 w-full rounded-2xl border border-line bg-surface text-clove" />
    </div>
  );
}

function concat(left: Int16Array, right: Int16Array): Int16Array {
  const next = new Int16Array(left.length + right.length);
  next.set(left);
  next.set(right, left.length);
  return next;
}

export function CallDock() {
  const snap = useSyncExternalStore(subscribeCallStage, readCallStage, readCallStage);
  const muted = useSyncExternalStore(subscribeMuted, readMuted, readMuted);
  const latest = useSyncExternalStore(
    subscribeCallStatus,
    () => callStatuses()[0]?.phase ?? "idle",
    () => "idle",
  );
  const participants = useSyncExternalStore(
    subscribeCallStatus,
    () => {
      const top = callStatuses()[0];
      if (!top) return 0;
      if (top.group) return top.joined ?? top.members ?? 0;
      return top.phase === "connected" ? 2 : 1;
    },
    () => 0,
  );
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (snap.stage === "idle") {
      setSeconds(0);
      return;
    }
    const id = window.setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => window.clearInterval(id);
  }, [snap.stage]);
  if (snap.stage === "idle") return null;
  const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const phaseLabel =
    latest === "connecting"
      ? "Connecting..."
      : latest === "ringing"
        ? "Ringing..."
        : latest === "connected"
          ? clock
          : clock;
  const hang = () => {
    setMicMuted(false);
    try {
      sessionStorage.setItem("tomato.call.hangup", "1");
    } catch {
      // the call screen can still close
    }
    setCallStage("idle");
  };
  if (snap.stage === "bubble") {
    return (
      <button
        type="button"
        onClick={() => setCallStage("full")}
        className="fixed bottom-24 right-4 z-40 grid h-16 w-16 place-items-center rounded-full bg-clove text-sm text-white shadow-lg"
      >
        {clock}
      </button>
    );
  }
  return (
    <div className="fixed inset-0 z-40 flex flex-col items-center justify-between bg-neutral-950 px-6 py-10 text-white">
      <button type="button" onClick={() => setCallStage("bubble")} className="self-end text-sm text-white/70">
        Shrink
      </button>
      <div className="text-center">
        <p className="text-3xl">{snap.who || "Call"}</p>
        <p className="mt-2 text-white/70">{phaseLabel}</p>
        {participants > 0 ? (
          <p className="mt-1 text-sm text-white/60">
            {participants} {participants === 1 ? "participant" : "participants"}
            {muted ? " · Muted" : ""}
          </p>
        ) : null}
      </div>
      <div className="flex items-center gap-4">
        <button
          type="button"
          aria-pressed={muted}
          onClick={() => setMicMuted(!muted)}
          className={`h-16 min-w-16 rounded-full px-4 text-sm ${muted ? "bg-white text-neutral-950" : "bg-white/15 text-white"}`}
        >
          {muted ? "Unmute" : "Mute"}
        </button>
        <button type="button" onClick={hang} className="h-16 w-16 rounded-full bg-red-600 text-sm">
          End
        </button>
      </div>
    </div>
  );
}

function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to || input.length === 0) return input;
  const length = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const x = (i * from) / to;
    const index = Math.floor(x);
    const next = Math.min(index + 1, input.length - 1);
    const mix = x - index;
    out[i] = (input[index] ?? 0) * (1 - mix) + (input[next] ?? 0) * mix;
  }
  return out;
}

function stop(liveRef: { current: Live | null }) {
  const live = liveRef.current;
  if (!live) return;
  cancelAnimationFrame(live.raf);
  live.proc.onaudioprocess = null;
  for (const node of live.nodes) {
    try {
      if ("stop" in node && typeof node.stop === "function") node.stop();
    } catch {
      /* already stopped */
    }
    try {
      node.disconnect();
    } catch {
      /* already disconnected */
    }
  }
  live.stream?.getTracks().forEach((track) => track.stop());
  void live.ctx.close();
  live.uplink.close();
  for (const row of live.inbound.values()) row.decoder?.close();
  destroyMediaSession(live.session);
  if (live.pqSession) destroyCallSession(live.pqSession);
  setMicMuted(false);
  liveRef.current = null;
}

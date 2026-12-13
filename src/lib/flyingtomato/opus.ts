// Numbers from signalapp/ringrtc
// src/rust/src/core/bandwidth_mode.rs and src/rust/src/webrtc/media.rs
// at cfd7b749368f827c5f5fc1abdf2b575bbb06be57.
// Normal is their default quality mode. This file does not copy that source.
// The encoder is libopus, which is what WebRTC (and therefore RingRTC) calls.

export type RingMode = "normal" | "low" | "veryLow";

export const RING_AUDIO: Record<
  RingMode,
  { packetMs: number; bitrate: number; label: string }
> = {
  normal: { packetMs: 20, bitrate: 40_000, label: "Normal · 40 kbps · 20 ms" },
  low: { packetMs: 40, bitrate: 28_000, label: "Low · 28 kbps · 40 ms" },
  veryLow: { packetMs: 60, bitrate: 16_000, label: "Very low · 16 kbps · 60 ms" },
};

const SAMPLE_RATE = 48_000;
const VOIP = 2048;
const SET_BITRATE = 4002;
const SET_BANDWIDTH = 4008;
const SET_VBR = 4006;
const SET_COMPLEXITY = 4010;
const SET_FEC = 4012;
const SET_DTX = 4016;
const BANDWIDTH_AUTO = -1000;

type Handler = {
  _encode(input: number, bytes: number, output: number, frameSize: number): number;
  _decode(input: number, bytes: number, output: number): number;
  _encoder_ctl(ctl: number, arg: number): number;
};

type Native = {
  OpusScriptHandler: {
    new (rate: number, channels: number, application: number): Handler;
    destroy_handler(handler: Handler): void;
  };
  _malloc(size: number): number;
  _free(ptr: number): void;
  HEAPU8: Uint8Array;
  HEAPU16: Uint16Array;
};

export type OpusLink = {
  frameSamples: number;
  bitrate: number;
  encode(pcm: Int16Array): Uint8Array;
  decode(packet: Uint8Array): Int16Array;
  setBitrate(next: number): void;
  close(): void;
};

let nativePromise: Promise<Native> | null = null;

async function loadNative(): Promise<Native> {
  if (!nativePromise) {
    nativePromise = (async () => {
      const factoryMod = (await import("opusscript/build/opusscript_native_wasm.js")) as {
        default?: (opts: { wasmBinary: ArrayBuffer }) => Native;
      };
      const urlMod = (await import("opusscript/build/opusscript_native_wasm.wasm?url")) as { default: string };
      const factory = factoryMod.default ?? (factoryMod as unknown as (opts: { wasmBinary: ArrayBuffer }) => Native);
      const binary = await fetch(urlMod.default).then((response) => {
        if (!response.ok) throw new Error("Opus failed to load.");
        return response.arrayBuffer();
      });
      return factory({ wasmBinary: binary });
    })();
  }
  return nativePromise;
}

const MAX_FRAME_SAMPLES = (SAMPLE_RATE * 60) / 1000;
const MAX_PACKET_BYTES = 1276 * 3;

export async function openOpusLink(mode: RingMode): Promise<OpusLink> {
  const native = await loadNative();
  const spec = RING_AUDIO[mode];
  const frameSamples = (SAMPLE_RATE * spec.packetMs) / 1000;
  const handler = new native.OpusScriptHandler(SAMPLE_RATE, 1, VOIP);
  const ctl = (id: number, value: number) => {
    const code = handler._encoder_ctl(id, value);
    if (code < 0) throw new Error(`Opus control ${id} failed (${code}).`);
  };
  ctl(SET_BITRATE, spec.bitrate);
  ctl(SET_COMPLEXITY, 9);
  ctl(SET_VBR, 0);
  ctl(SET_FEC, 1);
  ctl(SET_DTX, 0);
  ctl(SET_BANDWIDTH, BANDWIDTH_AUTO);

  // The opusscript binding stores each PCM byte in its own uint16 slot (2 bytes per
  // PCM byte). Size for the maximum 60 ms Opus frame (2880 samples = 5760 PCM bytes =
  // 5760 uint16 slots = 11520 bytes) so cross-mode decode never overflows WASM heap.
  const maxSlots = MAX_FRAME_SAMPLES * 2;
  const inPtr = native._malloc(maxSlots * 2);
  const packetPtr = native._malloc(MAX_PACKET_BYTES);
  const opusPtr = native._malloc(MAX_PACKET_BYTES);
  const outPtr = native._malloc(maxSlots * 2);
  let closed = false;

  return {
    frameSamples,
    bitrate: spec.bitrate,
    setBitrate(next: number) {
      ctl(SET_BITRATE, next);
      (this as { bitrate: number }).bitrate = next;
    },
    encode(pcm) {
      if (closed) throw new Error("Opus link is closed.");
      if (pcm.length !== frameSamples) throw new Error("Opus frame is the wrong length.");
      const inWord = inPtr >> 1;
      const inPCM = native.HEAPU16.subarray(inWord, inWord + maxSlots);
      const packetBytes = native.HEAPU8.subarray(packetPtr, packetPtr + MAX_PACKET_BYTES);
      const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
      inPCM.set(bytes);
      const length = handler._encode(inPCM.byteOffset, bytes.length, packetPtr, frameSamples);
      if (length < 0) throw new Error(`Opus encode failed (${length}).`);
      return packetBytes.slice(0, length);
    },
    decode(packet) {
      if (closed) throw new Error("Opus link is closed.");
      if (packet.length > MAX_PACKET_BYTES) throw new Error("Opus packet is too large.");
      const opusBytes = native.HEAPU8.subarray(opusPtr, opusPtr + MAX_PACKET_BYTES);
      const outWord = outPtr >> 1;
      const outPCM = native.HEAPU16.subarray(outWord, outWord + maxSlots);
      opusBytes.set(packet);
      const samples = handler._decode(opusPtr, packet.length, outPCM.byteOffset);
      if (samples < 0) throw new Error(`Opus decode failed (${samples}).`);
      if (samples > MAX_FRAME_SAMPLES) throw new Error("Opus decoded frame exceeds maximum length.");
      const raw = new Uint8Array(samples * 2);
      for (let i = 0; i < raw.length; i++) raw[i] = outPCM[i] & 255;
      return new Int16Array(raw.buffer);
    },
    close() {
      if (closed) return;
      closed = true;
      native.OpusScriptHandler.destroy_handler(handler);
      native._free(inPtr);
      native._free(packetPtr);
      native._free(opusPtr);
      native._free(outPtr);
    },
  };
}

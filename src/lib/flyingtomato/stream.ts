/**
 * Open phone-to-phone streams, for what does not fit one line each way: calls and files.
 *
 * A stream starts with "FT1 stream <hello>", where the hello is signed by the opener's ed25519 key and names the
 * other phone's key, a purpose and the time. The other phone keeps the stream only for a contact in its keyring
 * and answers "FT1 stream-ok"; after that both sides write lines freely until either closes. Nothing here touches a
 * container: a stream is garlic-routed from one phone's I2P router to the other's.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { LIMITS, isHex } from "./contract.mjs";
import { verifyEdStrict } from "./nodeid.mjs";
import { isRecord } from "./keep.ts";
import { TransportError, ticketCall } from "./transport.ts";
import { noteRtt } from "./bandwidth.ts";

export type Purpose = "call" | "fetch";
export type Hello = { v: 1; from: string; to: string; purpose: Purpose; ts: number; subject?: string; sig: string };

type Bridge = {
  i2pStreamOpen?: (ticket: string, dest: string, first: string) => void;
  i2pStreamWrite?: (id: string, line: string) => boolean;
  i2pStreamClose?: (id: string) => void;
};
type Scope = { Tomato?: Bridge; __i2pStream?: (id: string, line: string | null) => void };
const scope = (): Scope => globalThis as unknown as Scope;

const helloLine = (h: Omit<Hello, "sig">) => `flying-tomato-stream-v1|${h.from}|${h.to}|${h.purpose}|${h.ts}|${h.subject ?? ""}`;

export function signHello(edSecret: string, from: string, to: string, purpose: Purpose, subject?: string, ts = Date.now()): Hello {
  const body = { v: 1 as const, from, to, purpose, ts, ...(subject ? { subject } : {}) };
  return { ...body, sig: bytesToHex(ed25519.sign(utf8ToBytes(helloLine(body)), hexToBytes(edSecret))) };
}

/** The hello, when it is signed by `from`, addressed to `me`, recent, and for a purpose this app has. */
export function checkHello(raw: unknown, me: string): Hello | null {
  try {
    if (!isRecord(raw) || raw.v !== 1 || raw.to !== me || !isHex(raw.from, 32) || !isHex(raw.sig, 64)) return null;
    if (raw.purpose !== "call" && raw.purpose !== "fetch") return null;
    if (typeof raw.ts !== "number" || Math.abs(Date.now() - raw.ts) > LIMITS.skewMs) return null;
    if (raw.subject !== undefined && typeof raw.subject !== "string") return null;
    const ok = verifyEdStrict(hexToBytes(raw.sig as string), utf8ToBytes(helloLine(raw as unknown as Hello)), hexToBytes(raw.from as string));
    return ok ? (raw as unknown as Hello) : null;
  } catch {
    return null;
  }
}

export class Stream {
  readonly id: string;
  readonly peer: string;
  readonly purpose: Purpose;
  onLine: (line: string) => void = () => undefined;
  onClose: () => void = () => undefined;
  closed = false;
  /** Lines that arrived before the owner set onLine. */
  private early: string[] = [];
  private ready = false;

  constructor(id: string, peer: string, purpose: Purpose) {
    this.id = id;
    this.peer = peer;
    this.purpose = purpose;
  }

  send(line: string): boolean {
    if (this.closed) return false;
    const ok = scope().Tomato?.i2pStreamWrite?.(this.id, line) === true;
    if (!ok) this.end();
    return ok;
  }

  close(): void {
    if (this.closed) return;
    scope().Tomato?.i2pStreamClose?.(this.id);
    this.end();
  }

  /** Sets the line handler and hands it anything that arrived first. */
  listen(onLine: (line: string) => void, onClose?: () => void): void {
    this.onLine = onLine;
    if (onClose) this.onClose = onClose;
    this.ready = true;
    for (const line of this.early.splice(0)) onLine(line);
  }

  /** Smoothed round-trip time in ms, from "FT1 rtt-ping" and its pong. 0 until measured. */
  rtt = 0;
  /** Mean deviation of the round-trip time, in ms. */
  rttVar = 0;

  /** Sends a timed ping; the other end answers it inside deliver(), whatever else it is doing on this stream. */
  ping(): boolean {
    return this.send(`FT1 rtt-ping ${Date.now()}`);
  }

  deliver(line: string): void {
    if (line.startsWith("FT1 rtt-")) {
      const ping = /^FT1 rtt-ping (\d{1,16})$/.exec(line);
      if (ping) {
        this.send(`FT1 rtt-pong ${ping[1]}`);
        return;
      }
      const pong = /^FT1 rtt-pong (\d{1,16})$/.exec(line);
      if (pong) {
        const sample = Date.now() - Number(pong[1]);
        if (sample >= 0 && sample < 60_000) {
          this.rttVar = this.rtt ? 0.75 * this.rttVar + 0.25 * Math.abs(this.rtt - sample) : sample / 2;
          this.rtt = this.rtt ? 0.875 * this.rtt + 0.125 * sample : sample;
          noteRtt(sample);
        }
        return;
      }
    }
    if (this.ready) this.onLine(line);
    else if (this.early.length < 256) this.early.push(line);
  }

  end(): void {
    if (this.closed) return;
    this.closed = true;
    live.delete(this.id);
    this.onClose();
  }
}

const live = new Map<string, Stream>();
/**
 * Lines for a stream the page has not registered yet. The native side starts reading as soon as the other phone
 * accepts, and its first lines can reach the page before the "opened" answer does.
 */
const unclaimed = new Map<string, (string | null)[]>();

const incoming = (id: string, line: string | null) => {
  const stream = live.get(id);
  if (!stream) {
    const held = unclaimed.get(id) ?? [];
    if (held.length < 256) held.push(line);
    unclaimed.set(id, held);
    if (unclaimed.size > 64) unclaimed.delete(unclaimed.keys().next().value as string);
    return;
  }
  if (line === null) stream.end();
  else stream.deliver(line);
};

function claim(stream: Stream): Stream {
  live.set(stream.id, stream);
  const held = unclaimed.get(stream.id);
  unclaimed.delete(stream.id);
  for (const line of held ?? []) {
    if (line === null) stream.end();
    else stream.deliver(line);
  }
  return stream;
}

function install(): void {
  scope().__i2pStream = incoming;
}
install();

export function canStream(): boolean {
  const bridge = scope().Tomato;
  return typeof bridge?.i2pStreamOpen === "function" && typeof bridge?.i2pStreamWrite === "function";
}

/** Registers a stream the other phone opened and this phone accepted (see answerLine). */
export function adoptStream(id: string, peer: string, purpose: Purpose): Stream {
  install();
  return claim(new Stream(id, peer, purpose));
}

/** Opens a stream to another phone. Throws with the other phone's answer when it does not take it. */
export async function openStream(dest: string, hello: Hello, peer: string, timeoutMs = 90_000): Promise<Stream> {
  const bridge = scope().Tomato;
  if (!bridge?.i2pStreamOpen) throw new TransportError("no-bridge", "This phone cannot hold a stream open.");
  install();
  const reply = await ticketCall((ticket) => bridge.i2pStreamOpen!(ticket, dest, `FT1 stream ${JSON.stringify(hello)}`), timeoutMs, "That phone did not answer in time.");
  const m = /^FT1 open (\S+) FT1 stream-ok/.exec(reply);
  if (!m) throw new TransportError(reply === "FT1 away" || reply === "FT1 unreachable" ? "unreachable" : "refused", reply === "FT1 away" ? "That phone is on, but nobody is signed in." : reply === "FT1 unreachable" ? "That phone did not answer." : "That phone did not take the stream.");
  return claim(new Stream(m[1] as string, peer, hello.purpose));
}

/** Closes every open stream with this contact (a revoked or blocked contact keeps no call or transfer open). */
export function closeStreamsWith(peer: string): number {
  let n = 0;
  for (const stream of [...live.values()]) {
    if (stream.peer !== peer) continue;
    stream.close();
    n += 1;
  }
  return n;
}

export function openStreams(): number {
  return live.size;
}

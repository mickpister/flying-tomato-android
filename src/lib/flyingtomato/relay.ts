/**
 * The phone's side of a container's voice relay (flying-tomato-node/relay.mjs), and of its bandwidth probes.
 *
 * A relayed call is a room on one container, opened over the container's own SAM stream with a first line
 * `FT1 stream {"v":1,"relay":"open"|"join",...}`. The bridge, the I2P router and the line rules are the ones that
 * carry phone-to-phone streams: nothing here touches anything but an I2P destination.
 *
 * Everything a phone writes into a room is sealed first with AES-256-GCM under a room key that travels only inside the
 * end-to-end sealed call invite. The container gets the ticket (to match people to a room), seat numbers and
 * ciphertext. It cannot read, mix or change a frame; a frame it alters fails to open and is dropped.
 */
import { gcm } from "@noble/ciphers/aes.js";
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { noteRtt, noteThroughput } from "./bandwidth.ts";
import { adoptStream, type Stream } from "./stream.ts";
import { TransportError, ticketCall } from "./transport.ts";

/** What the person is told when a container has no slot left. The container sends the same words. */
export const FULL = "This container is carrying as many calls as it can. Try a direct call or another container.";
export const TOO_MANY = "A group call holds up to 10 people. This one is full.";
export const MAX_SEATS = 10;

/** A refusal the call screen shows as its own state. */
export class RelayRefused extends TransportError {
  readonly reason: "full" | "too-many" | "gone" | "refused";
  constructor(reason: "full" | "too-many" | "gone" | "refused", message: string) {
    super("refused", message);
    this.reason = reason;
  }
}

/** What a caller puts in the sealed invite so the other person can find the room. */
export type RelayTicket = { dest: string; ticket: string; key: string; seats: number };

export function newTicket(dest: string, seats: number): RelayTicket {
  return { dest, ticket: bytesToHex(randomBytes(32)), key: bytesToHex(randomBytes(32)), seats };
}

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i] as number);
  return btoa(s);
};
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

/** Seals one line of the call for the room: nonce and ciphertext, base64. */
export function sealFor(keyHex: string, plain: string): string {
  const nonce = randomBytes(12);
  const ct = gcm(hexToBytes(keyHex), nonce).encrypt(utf8ToBytes(plain));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce);
  out.set(ct, 12);
  return b64(out);
}

/** Opens a sealed line, or null when it does not open (altered, or not for this room). */
export function openFrom(keyHex: string, payload: string): string | null {
  try {
    const raw = unb64(payload);
    if (raw.length < 29) return null;
    return new TextDecoder().decode(gcm(hexToBytes(keyHex), raw.subarray(0, 12)).decrypt(raw.subarray(12)));
  } catch {
    return null;
  }
}

type Bridge = { i2pStreamOpen?: (ticket: string, dest: string, first: string) => void };
const bridge = (): Bridge | undefined => (globalThis as unknown as { Tomato?: Bridge }).Tomato;

async function openLine(dest: string, hello: Record<string, unknown>, timeoutMs: number): Promise<{ stream: Stream; reply: string }> {
  const fn = bridge()?.i2pStreamOpen;
  if (typeof fn !== "function") throw new TransportError("no-bridge", "This phone cannot hold a stream open.");
  const answer = await ticketCall((t) => fn(t, dest, `FT1 stream ${JSON.stringify({ v: 1, ...hello })}`), timeoutMs, "The container did not answer in time.");
  const m = /^FT1 open (\S+) (FT1 stream-ok.*)$/.exec(answer);
  if (!m) {
    const full = /^FT1 full (.*)$/.exec(answer);
    if (full) throw new RelayRefused("full", full[1] || FULL);
    const many = /^FT1 too-many (.*)$/.exec(answer);
    if (many) throw new RelayRefused("too-many", many[1] || TOO_MANY);
    if (/relay gone/.test(answer)) throw new RelayRefused("gone", "That call has ended on the container.");
    if (answer === "FT1 unreachable" || answer === "FT1 offline") throw new TransportError("unreachable", "The container did not answer.");
    if (answer === "FT1 busy") throw new TransportError("unreachable", "The container is busy. Try again in a moment.");
    throw new RelayRefused("refused", "The container did not take the call.");
  }
  return { stream: adoptStream(m[1] as string, "relay", "call"), reply: m[2] as string };
}

export type RelayLink = {
  seat: number;
  seats: number;
  ticket: RelayTicket;
  /** Seals and sends one line to a seat, or to every other seat with "*". */
  send(to: number | "*", plain: string): boolean;
  close(): void;
  readonly closed: boolean;
  stream: Stream;
};

/**
 * Opens (seat 0) or joins (seat > 0) a room. onLine gets each opened line with the seat it came from; lines that do
 * not open under the room key are dropped. onSeat hears seats joining and leaving.
 */
export async function joinRelay(
  t: RelayTicket,
  seat: number,
  onLine: (from: number, plain: string) => void,
  onSeat: (seat: number, here: boolean) => void = () => undefined,
  onClose: () => void = () => undefined,
  timeoutMs = 90_000,
): Promise<RelayLink> {
  if (t.seats > MAX_SEATS || seat >= MAX_SEATS) throw new RelayRefused("too-many", TOO_MANY);
  const hello = seat === 0 ? { relay: "open", ticket: t.ticket, seats: t.seats } : { relay: "join", ticket: t.ticket, seat };
  const { stream } = await openLine(t.dest, hello, timeoutMs);
  stream.listen((line) => {
    const m = /^FT1 relay (\d) (\S+)$/.exec(line);
    if (m) {
      const plain = openFrom(t.key, m[2] as string);
      if (plain !== null) onLine(Number(m[1]), plain);
      return;
    }
    const s = /^FT1 relay-(joined|left) (\d)$/.exec(line);
    if (s) onSeat(Number(s[2]), s[1] === "joined");
  }, () => {
    clearInterval(pinger);
    onClose();
  });
  // the container answers pings itself, so the call's jitter buffer knows this leg's round trip
  stream.ping();
  const pinger = setInterval(() => (stream.closed ? clearInterval(pinger) : stream.ping()), 5000);
  (pinger as unknown as { unref?: () => void }).unref?.(); // never keeps a test process alive
  return {
    seat,
    seats: t.seats,
    ticket: t,
    stream,
    get closed() {
      return stream.closed;
    },
    send: (to, plain) => stream.send(`FT1 relay ${to} ${sealFor(t.key, plain)}`),
    close: () => stream.close(),
  };
}

/**
 * Measures the link to a container both ways with ack-paced filler: the container's upload to this phone (which the
 * container keeps as its own measurement and sizes its call slots from) and this phone's upload to it. Each result
 * also feeds bandwidth.ts, which picks this phone's router class.
 */
export async function probeContainer(dest: string, bytes = 512 * 1024, timeoutMs = 120_000): Promise<{ downKbps: number; upKbps: number; rttMs: number }> {
  // the container sends, this phone acknowledges each line
  const down = await openLine(dest, { relay: "probe", bytes }, timeoutMs);
  const downKbps = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      down.stream.close();
      reject(new TransportError("timeout", "The measurement did not finish in time."));
    }, timeoutMs);
    down.stream.listen(
      (line) => {
        const f = /^FT1 fill (\d+) /.exec(line);
        if (f) {
          down.stream.send(`FT1 ack ${f[1]}`);
          return;
        }
        const d = /^FT1 probe-done (\d+)$/.exec(line);
        if (d) {
          clearTimeout(timer);
          resolve(Number(d[1]));
          down.stream.close();
        }
      },
      () => {
        clearTimeout(timer);
        reject(new TransportError("unreachable", "The container closed the measurement early."));
      },
    );
  });
  noteThroughput("down", (downKbps * 1000) / 8, bytes);

  // this phone sends, the container acknowledges each line; paced like a file
  const up = await openLine(dest, { relay: "probe", dir: "up" }, timeoutMs);
  const LINE = 12 * 1024;
  const n = Math.max(1, Math.ceil(bytes / LINE));
  const rtts: number[] = [];
  const upKbps = await new Promise<number>((resolve, reject) => {
    const sentAt = new Map<number, number>();
    let next = 0;
    let acked = 0;
    let window = 4;
    let started = 0;
    const timer = setTimeout(() => {
      up.stream.close();
      reject(new TransportError("timeout", "The measurement did not finish in time."));
    }, timeoutMs);
    const pump = () => {
      while (next < n && next - acked < window) {
        if (next === 0) started = Date.now();
        sentAt.set(next, Date.now());
        if (!up.stream.send(`FT1 fill ${next} ${b64(randomBytes(LINE))}`)) return;
        next += 1;
      }
    };
    up.stream.listen((line) => {
      const m = /^FT1 ack (\d+)$/.exec(line);
      if (!m) return;
      const i = Number(m[1]);
      const at = sentAt.get(i);
      if (at !== undefined) rtts.push(Date.now() - at);
      acked = Math.max(acked, i + 1);
      window = Math.min(64, window + 1);
      if (acked >= n) {
        clearTimeout(timer);
        resolve(Math.round((n * LINE * 8) / Math.max(1, Date.now() - started)));
        up.stream.close();
        return;
      }
      pump();
    });
    pump();
  });
  noteThroughput("up", (upKbps * 1000) / 8, bytes);
  const rttMs = rtts.length ? Math.min(...rtts) : 0;
  if (rttMs) noteRtt(rttMs);
  return { downKbps, upKbps, rttMs };
}

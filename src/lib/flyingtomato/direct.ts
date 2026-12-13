/**
 * Phone to phone over I2P, with no container in between. Both directions run on every phone:
 *
 *   sending    sayDirect(dest, line) opens one stream to the other phone's own destination and returns its reply.
 *   receiving  the native side accepts streams on this phone's destination and asks answerLine() for each reply.
 *
 * One stream carries one line each way:
 *   FT1 ping               → FT1 pong | FT1 away                 is someone signed in on that phone right now
 *   FT1 hello @handle      → FT1 accepted                        the 0.01 invite knock (shows a notice)
 *   FT1 card <signed card> → FT1 card <signed card> | FT1 away   both phones learn each other's keys in one round trip
 *   FT1 wire <wire item>   → FT1 accepted | FT1 refused          a sealed note or mail drop, the same item a mailbox carries
 *   FT1 stream <hello>     → FT1 stream-ok | FT1 refused         keeps the stream open for a call or a file (stream.ts)
 *   FT1 ask <signed ask>   → FT1 found <answer> | FT1 refused    a mutual contact looks someone up (gossip.ts, opt-in)
 *
 * Nothing here opens a socket. The bridge does, through the phone's own I2P router.
 */
import { isDestination } from "./i2pkey.ts";
import { keepRead, keepWrite } from "./keep.ts";
import { TransportError, ticketCall } from "./transport.ts";

type Bridge = {
  i2pAsk?: (ticket: string, dest: string, line: string) => void;
  i2pStatus?: () => string;
  i2pAnchor?: (priv: string) => string;
  i2pPresent?: (on: boolean) => void;
};
type Scope = { Tomato?: Bridge; __i2pLine?: (line: string, streamId?: string) => string; __i2pInbound?: (line: string) => void };
const scope = (): Scope => globalThis as unknown as Scope;

export const LINE_MAX = 65536;
const ENABLED_KEY = "flyingtomato.direct.enabled.v1";

export type DirectStatus = { b32: string; destination: string; anchored: boolean; anchorError: string; acceptors: number; present: boolean; error: string };

/** What the phone's router says right now. Null on a build without the router. */
export function directStatus(): DirectStatus | null {
  const bridge = scope().Tomato;
  if (!bridge?.i2pStatus) return null;
  try {
    const raw = JSON.parse(bridge.i2pStatus()) as Partial<DirectStatus>;
    return {
      b32: String(raw.b32 ?? ""),
      destination: isDestination(raw.destination) ? raw.destination : "",
      anchored: raw.anchored === true,
      anchorError: String(raw.anchorError ?? ""),
      acceptors: Number(raw.acceptors) || 0,
      present: raw.present === true,
      error: String(raw.error ?? ""),
    };
  } catch {
    return null;
  }
}

/** On by default: a phone that can be reached directly does not depend on anyone's container. */
export function directEnabled(): boolean {
  return keepRead<boolean>(ENABLED_KEY, true, (v): v is boolean => typeof v === "boolean");
}

export function setDirectEnabled(on: boolean): void {
  keepWrite(ENABLED_KEY, on);
}

/** This phone's own public destination, when direct reach is on and the router has a session. */
export function myDestination(): string {
  if (!directEnabled()) return "";
  return directStatus()?.destination ?? "";
}

export function canSayDirect(): boolean {
  return typeof scope().Tomato?.i2pAsk === "function";
}

/** Hands the phrase-anchored key to the router. "changed" rebuilds the session under the new address. */
export function anchorAddress(priv: string): string {
  const bridge = scope().Tomato;
  if (!bridge?.i2pAnchor) return "unsupported";
  try {
    return bridge.i2pAnchor(priv);
  } catch {
    return "refused";
  }
}

export function setPresent(on: boolean): void {
  try {
    scope().Tomato?.i2pPresent?.(on);
  } catch {
    // an older build has no presence switch; pings are then answered by the page alone
  }
}

/** One line to another phone and its reply. Throws only when this phone cannot try at all. */
export async function sayDirect(dest: string, line: string, timeoutMs = 90_000): Promise<string> {
  const bridge = scope().Tomato;
  if (!bridge?.i2pAsk) throw new TransportError("no-bridge", "This phone has no I2P router.");
  if (!isDestination(dest) && !/^[a-z2-7]{52}\.b32\.i2p$/.test(dest)) throw new TransportError("no-seed", "That is not an I2P address.");
  if (!line.startsWith("FT1 ") || line.length > LINE_MAX || /[\r\n]/.test(line)) throw new TransportError("refused", "That line is not part of the protocol.");
  return ticketCall((ticket) => bridge.i2pAsk!(ticket, dest, line), timeoutMs, "That phone did not answer in time.");
}

export type PingResult = "online" | "away" | "unreachable" | "busy";

export async function pingPeer(dest: string): Promise<PingResult> {
  try {
    const reply = await sayDirect(dest, "FT1 ping", 60_000);
    if (reply === "FT1 pong") return "online";
    if (reply === "FT1 away") return "away";
    if (reply === "FT1 busy") return "busy";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}

// ------------------------------------------------------------------ inbound

export type Handlers = {
  /** Someone is signed in on this phone. */
  present(): boolean;
  /** A wire item for this phone. True when it was checked and kept. */
  wire(raw: unknown): boolean;
  /** Another phone's signed card. Returns this phone's signed card, or null to decline. */
  card(raw: unknown): string | null;
  /** A stream request with the id the native side gave it. True keeps the stream open. */
  stream?(raw: unknown, id: string): boolean;
  /** False when the hello's @handle is on this phone's block list; the knock is then not shown. */
  hello?(handle: string): boolean;
  /** A signed lookup from a contact. The answer body, or null to refuse. */
  ask?(raw: unknown): string | null;
};

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** The reply to one inbound line. Pure: the native side writes whatever this returns. */
export function answerLine(line: string, h: Handlers, streamId = ""): string {
  if (typeof line !== "string" || !line.startsWith("FT1 ") || line.length > LINE_MAX) return "FT1 unknown";
  const space = line.indexOf(" ", 4);
  const verb = space < 0 ? line.slice(4) : line.slice(4, space);
  const body = space < 0 ? "" : line.slice(space + 1);
  try {
    switch (verb) {
      case "ping":
        return h.present() ? "FT1 pong" : "FT1 away";
      case "hello":
        if (h.hello && !h.hello(body.trim().replace(/^@/, "").split(/\s/)[0] ?? "")) return "FT1 accepted";
        scope().__i2pInbound?.(line.slice(0, 240));
        return "FT1 accepted";
      case "card": {
        if (!h.present()) return "FT1 away";
        const mine = h.card(json(body));
        return mine ? `FT1 card ${mine}` : "FT1 refused";
      }
      case "wire":
        return h.wire(json(body)) ? "FT1 accepted" : "FT1 refused";
      case "ask": {
        if (!h.present()) return "FT1 away";
        const found = h.ask?.(json(body));
        return found ? `FT1 found ${found}` : "FT1 refused";
      }
      case "stream":
        if (!h.present()) return "FT1 away";
        return streamId && h.stream?.(json(body), streamId) ? "FT1 stream-ok" : "FT1 refused";
      default:
        return "FT1 unknown";
    }
  } catch {
    return "FT1 refused";
  }
}

export function installInbound(h: Handlers): void {
  scope().__i2pLine = (line: string, streamId?: string) => answerLine(line, h, streamId ?? "");
}

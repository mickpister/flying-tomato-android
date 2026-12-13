/**
 * The only way this phone talks to a container: I2P, through the native bridge, to a destination.
 * Nothing in this file uses fetch, XMLHttpRequest, WebSocket or any address that is not an I2P
 * destination. tests/transport.test.mjs fails if one of those words appears here.
 *
 * Every call is checked against the shared route list (protocol.mjs) before it leaves, so a route that
 * exists on only one side is refused on this side too.
 */
import { ROUTES } from "./protocol.mjs";

export type FailKind = "no-bridge" | "no-seed" | "refused" | "unreachable" | "timeout" | "bad-reply";

export class TransportError extends Error {
  readonly kind: FailKind;
  constructor(kind: FailKind, message: string) {
    super(message);
    this.name = "TransportError";
    this.kind = kind;
  }
}

type Bridge = {
  dinsAsk?: (ticket: string, method: string, dest: string, path: string, body: string) => void;
  dinsCall?: (method: string, dest: string, path: string, body: string) => string;
  dinsAdmin?: (dest: string, path: string, body: string) => string;
};

type Scope = { Tomato?: Bridge; __ftDins?: (ticket: string, text: string) => void };
const scope = (): Scope => globalThis as unknown as Scope;

const waiting = new Map<string, (text: string) => void>();
let counter = 0;

const resolver = (ticket: string, text: string) => {
  const done = waiting.get(ticket);
  if (!done) return;
  waiting.delete(ticket);
  done(text);
};

function install() {
  scope().__ftDins = resolver;
}

/**
 * Starts a bridge call that answers later through window.__ftDins(ticket, text). Shared by container calls and by
 * phone-to-phone lines, so there is one reply path and one timeout rule.
 */
export function ticketCall(start: (ticket: string) => void, timeoutMs: number, late: string): Promise<string> {
  install();
  const ticket = `t${(counter += 1)}x${Math.random().toString(36).slice(2, 8)}`;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(ticket);
      reject(new TransportError("timeout", late));
    }, timeoutMs);
    waiting.set(ticket, (answer) => {
      clearTimeout(timer);
      resolve(answer);
    });
    try {
      start(ticket);
    } catch (err) {
      clearTimeout(timer);
      waiting.delete(ticket);
      reject(err);
    }
  });
}

export function routeKnown(method: string, path: string): boolean {
  const bare = path.split("?")[0] ?? "";
  const right = bare.split("/");
  return ROUTES.some(([verb, route]) => {
    if (verb !== method) return false;
    const left = route.split("/");
    return left.length === right.length && left.every((part, i) => part.startsWith(":") || part === right[i]);
  });
}

export function query(params: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === "") continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

function classify(message: string): FailKind {
  return /did not answer|router|accept the stream|not a container|too large|larger than this phone/i.test(message) ? "unreachable" : "refused";
}

async function once(dest: string, method: string, path: string, body: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  if (!routeKnown(method, path)) throw new TransportError("refused", "That route is not part of version 0.01.");
  const bridge = scope().Tomato;
  if (!bridge) throw new TransportError("no-bridge", "This phone has no path to a container.");
  if (typeof dest !== "string" || dest.trim().length < 100) throw new TransportError("no-seed", "There is no container to ask.");
  const text = JSON.stringify(method === "GET" ? {} : body);
  const reply = await new Promise<string>((resolve, reject) => {
    if (bridge.dinsAsk) {
      ticketCall((ticket) => bridge.dinsAsk!(ticket, method, dest.trim(), path, text), timeoutMs, "The container did not answer in time.").then(resolve, reject);
      return;
    }
    // Older builds only have the synchronous bridge. It blocks the page while it waits, so it is a fallback.
    setTimeout(() => {
      try {
        if (bridge.dinsCall) resolve(bridge.dinsCall(method, dest.trim(), path, text));
        else if (bridge.dinsAdmin && method === "POST") resolve(bridge.dinsAdmin(dest.trim(), path, text));
        else reject(new TransportError("no-bridge", "This phone has no path to a container."));
      } catch (err) {
        reject(err);
      }
    }, 0);
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply);
  } catch {
    throw new TransportError("bad-reply", "The container's reply was not readable.");
  }
  if (typeof parsed !== "object" || parsed === null) throw new TransportError("bad-reply", "The container's reply was not readable.");
  const error = (parsed as { error?: unknown }).error;
  if (typeof error === "string") throw new TransportError(classify(error), error);
  return parsed;
}

export type AskOptions = { timeoutMs?: number; retries?: number; backoffMs?: number };

/** One request to one container. An unreachable or slow container is retried; a refusal is not. */
export async function ask(dest: string, method: string, path: string, body: Record<string, unknown> = {}, options: AskOptions = {}): Promise<unknown> {
  const retries = options.retries ?? 1;
  const timeoutMs = options.timeoutMs ?? 90_000;
  let last: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await once(dest, method, path, body, timeoutMs);
    } catch (err) {
      last = err;
      const retryable = err instanceof TransportError && (err.kind === "unreachable" || err.kind === "timeout");
      if (!retryable || attempt === retries) break;
      await new Promise((resolve) => setTimeout(resolve, (options.backoffMs ?? 1500) * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new TransportError("unreachable", "The container did not answer.");
}

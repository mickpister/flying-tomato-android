import { ROUTES, VERSION } from "./protocol.mjs";
import { stripe, recover, packFrames } from "./swarm";

export { ROUTES, VERSION };

export type NodeBridge = { dinsAdmin?: (dest: string, path: string, body: string) => string };

/** The phone speaks every route the container publishes. There is no extra route on either side. */
export function speak(dest: string, method: string, path: string, body: Record<string, unknown> = {}): unknown {
  if (!match(method, path)) throw new Error("That route is not part of version 0.01.");
  const bridge = (window as unknown as { Tomato?: NodeBridge }).Tomato;
  if (!bridge?.dinsAdmin) throw new Error("This phone has no path to a container.");
  const text = bridge.dinsAdmin(dest, path, JSON.stringify(body));
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(text || "The container did not answer.");
  }
}

function match(method: string, path: string): boolean {
  return ROUTES.some(([verb, route]) => {
    if (verb !== method) return false;
    const left = route.split("/");
    const right = path.split("/");
    if (left.length !== right.length) return false;
    return left.every((part, i) => part.startsWith(":") || part === right[i]);
  });
}

export function pairedPacket(bytes: Uint8Array): { cells: number; back: boolean } {
  const frames = packFrames([bytes]);
  const cells = stripe(frames);
  const back = recover(cells.filter((cell) => cell[2] !== 0));
  return { cells: cells.length, back: !!back && back.length === frames.length };
}

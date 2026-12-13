/**
 * Every state a call can be in, in the words the call screen uses, with the actions the person can take from it.
 * directory.ts sets the state; voice.tsx shows it. Nothing here touches the network.
 *
 * Honest about delay: a call over I2P is garlic-routed through several relays each way, so speech arrives roughly half a
 * second to a second and a half late. That is fine for talking in turns. Real-time gaming over garlic routing is not
 * supported.
 */
export type CallPhase =
  | "idle"
  | "connecting"
  | "ringing"
  | "connected"
  | "no-direct"
  | "declined"
  | "busy"
  | "full"
  | "too-many"
  | "failed"
  | "ended";

export type CallRoute = "direct" | "relayed";

/** Where the relay room is and how to get in: sent only inside an end-to-end sealed invite. */
export type CallVia = { dest: string; ticket: string; key: string; seats: number; seat: number };

export type CallStatus = {
  /** The other person's address, or the group's id. */
  key: string;
  phase: CallPhase;
  route?: CallRoute;
  /** True when this phone placed the call. */
  outgoing?: boolean;
  group?: boolean;
  members?: number;
  joined?: number;
  message?: string;
  at: number;
};

export type CallAction = "hangup" | "retry" | "try-direct" | "try-relay" | "dismiss";

export const DELAY_NOTE =
  "Calls over I2P arrive about half a second to a second and a half late. Talk in turns. Real-time gaming does not work over garlic routing.";

/** Title, one line of detail, and the actions, for a status. Every phase has at least one action. */
export function describeCall(s: Pick<CallStatus, "phase" | "route" | "outgoing" | "group" | "members" | "joined" | "message">): { title: string; detail: string; actions: CallAction[] } {
  const via = s.route === "relayed" ? "through your container" : "phone to phone";
  const who = s.group ? "the group" : "them";
  switch (s.phase) {
    case "idle":
      return { title: "No call", detail: "Pick someone and press Call.", actions: ["dismiss"] };
    case "connecting":
      return { title: "Connecting", detail: "Building a garlic-routed path. This can take several seconds.", actions: ["hangup"] };
    case "ringing":
      if (s.outgoing === false) return { title: s.group ? "Group call" : "Incoming call", detail: `Ringing ${via}.`, actions: ["hangup"] };
      return {
        title: "Ringing",
        detail: s.route === "relayed" ? `Ringing ${who} through your container. Their phone can take up to 15 seconds to pick up the invite.` : `Ringing ${who}, phone to phone.`,
        actions: ["hangup"],
      };
    case "connected": {
      const count = s.group ? ` ${s.joined ?? 1} of ${s.members ?? 0} people are in.` : "";
      return {
        title: s.route === "relayed" ? "Connected through your container" : "Connected directly",
        detail:
          (s.route === "relayed"
            ? "Your container forwards sealed audio it cannot read."
            : "Phone to phone over I2P, no container in between.") + count + " Expect about a second of delay.",
        actions: ["hangup"],
      };
    }
    case "no-direct":
      return {
        title: "No direct address",
        detail: s.message ?? "Their phone has no direct address yet, and you have no container to relay the call. Add a container on the Node screen, or try again later.",
        actions: ["retry", "dismiss"],
      };
    case "declined":
      return { title: "Declined", detail: s.group ? "You left the group call." : "They declined the call.", actions: ["retry", "dismiss"] };
    case "busy":
      return { title: "Busy", detail: "They are on another call. Try again in a while.", actions: ["retry", "dismiss"] };
    case "full":
      return {
        title: "Container full",
        detail: s.message ?? "This container is carrying as many calls as it can. Try a direct call or another container.",
        actions: ["try-direct", "retry", "dismiss"],
      };
    case "too-many":
      return { title: "Group full", detail: s.message ?? "A group call holds up to 10 people. This one is full.", actions: ["dismiss"] };
    case "failed":
      return {
        title: "Did not connect",
        detail: s.message ?? "The call did not connect.",
        actions: s.route === "direct" ? ["retry", "try-relay", "dismiss"] : ["retry", "try-direct", "dismiss"],
      };
    case "ended":
      return { title: "Call ended", detail: "The call key was wiped.", actions: ["retry", "dismiss"] };
  }
}

export const ACTION_LABEL: Record<CallAction, string> = {
  hangup: "Hang up",
  retry: "Call again",
  "try-direct": "Try a direct call",
  "try-relay": "Try through my container",
  dismiss: "Close",
};

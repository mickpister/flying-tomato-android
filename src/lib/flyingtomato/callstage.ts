export type CallStage = "idle" | "full" | "bubble";

export type CallStageSnapshot = { readonly stage: CallStage; readonly who: string };

let stage: CallStage = "idle";
let who = "";
let snap: CallStageSnapshot = { stage, who };
const listeners = new Set<() => void>();

export function setCallStage(next: CallStage, name?: string) {
  const nextWho = next === "idle" ? "" : name ? name : who;
  if (next === stage && nextWho === who) return;
  stage = next;
  who = nextWho;
  snap = { stage, who };
  for (const listener of listeners) listener();
}

export function readCallStage(): CallStageSnapshot {
  return snap;
}

export function subscribeCallStage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

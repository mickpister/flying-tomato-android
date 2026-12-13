import { useSyncExternalStore } from "react";

export type Desk = "assets" | "send" | "exchange" | "nfts";

let desk: Desk = "assets";
const listeners = new Set<() => void>();

export function setDesk(next: Desk): void {
  if (desk === next) return;
  desk = next;
  listeners.forEach((listener) => listener());
}

export function useDesk(): Desk {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => desk,
    () => desk,
  );
}

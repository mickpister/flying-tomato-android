/**
 * Moves scrypt token derivation and the discovery proof off the main thread. In the app a module worker does the work
 * (discovery.worker.ts); where no Worker exists (tests, very old WebViews) the same functions run inline after a
 * yield, so the result is identical either way.
 */
import { bytesToHex } from "@noble/hashes/utils.js";
import { tokenAndSeal } from "./contract.mjs";
import { prove } from "./zkroll.ts";

export type Tokens = { token: string; sealKey: Uint8Array };

type Reply = { id: number; ok: boolean; value?: unknown; error?: string };
type WorkerLike = { postMessage: (data: unknown) => void; onmessage: ((event: { data: Reply }) => void) | null; onerror: ((event: unknown) => void) | null };

let worker: WorkerLike | null | undefined;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let offThread = 0;

function spawn(): WorkerLike | null {
  if (worker !== undefined) return worker;
  if (typeof Worker === "undefined") return (worker = null);
  try {
    // Written literally so the bundler emits the worker as its own module.
    const w = new Worker(new URL("./discovery.worker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike;
    w.onmessage = (event) => {
      const done = pending.get(event.data.id);
      if (!done) return;
      pending.delete(event.data.id);
      if (event.data.ok) done.resolve(event.data.value);
      else done.reject(new Error(event.data.error ?? "The worker failed."));
    };
    w.onerror = () => {
      // A worker that cannot start is dropped; every waiting job is answered inline instead.
      worker = null;
      for (const [, job] of pending) job.reject(new Error("worker-down"));
      pending.clear();
    };
    return (worker = w);
  } catch {
    return (worker = null);
  }
}

function inWorker<T>(job: Record<string, unknown>, inline: () => T): Promise<T> {
  const w = spawn();
  if (!w) return new Promise<T>((resolve, reject) => setTimeout(() => {
    try {
      resolve(inline());
    } catch (err) {
      reject(err);
    }
  }, 0));
  const id = (seq += 1);
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: (v) => resolve(v as T), reject });
    w.postMessage({ ...job, id });
    offThread += 1;
  }).catch((err: Error) => {
    if (err.message !== "worker-down") throw err;
    return inline();
  });
}

export function tokensOff(kind: "h" | "p", value: string): Promise<Tokens> {
  return inWorker({ op: "tokens", kind, value }, () => tokenAndSeal(kind, value));
}

export function proveOff(secret: Uint8Array, commitment: string, context: string): Promise<string> {
  const copy = new Uint8Array(secret);
  const hex = bytesToHex(copy);
  return inWorker({ op: "prove", secret: hex, commitment, context }, () => prove(copy, commitment, context)).finally(() => {
    copy.fill(0);
  });
}

/** How many jobs went to the worker; the Node screen and the tests read it. */
export function offloadStats(): { worker: boolean; jobs: number } {
  return { worker: Boolean(worker), jobs: offThread };
}

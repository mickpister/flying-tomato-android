/**
 * Runs the two slow discovery steps away from the screen: scrypt for the blinded tokens and the zero-knowledge
 * proof. Pure computation; this worker opens no connection.
 */
import { hexToBytes } from "@noble/hashes/utils.js";
import { tokenAndSeal } from "./contract.mjs";
import { prove } from "./zkroll.ts";

type Job = { id: number; op: "tokens"; kind: "h" | "p"; value: string } | { id: number; op: "prove"; secret: string; commitment: string; context: string };

const scope = globalThis as unknown as { onmessage: ((event: { data: Job }) => void) | null; postMessage: (data: unknown) => void };

scope.onmessage = (event) => {
  const job = event.data;
  try {
    if (job.op === "tokens") {
      const t = tokenAndSeal(job.kind, job.value);
      try {
        scope.postMessage({ id: job.id, ok: true, value: { token: t.token, sealKey: t.sealKey } });
      } finally {
        t.sealKey.fill(0);
      }
    } else {
      const secret = hexToBytes(job.secret);
      try {
        scope.postMessage({ id: job.id, ok: true, value: prove(secret, job.commitment, job.context) });
      } finally {
        secret.fill(0);
      }
    }
  } catch (err) {
    scope.postMessage({ id: job.id, ok: false, error: err instanceof Error ? err.message : "The worker failed." });
  }
};

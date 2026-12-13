// Discovery's slow steps (scrypt tokens, the zero-knowledge proof) run off the main thread. A Worker stand-in backed
// by a real node worker thread loads the same discovery.worker.ts the app bundles, and the main thread's longest stall
// is measured with and without it.
import assert from "node:assert/strict";
import test from "node:test";
import { Worker as ThreadWorker } from "node:worker_threads";

const BOOT = `
const { parentPort, workerData } = require("node:worker_threads");
globalThis.postMessage = (d) => parentPort.postMessage(d);
// a browser queues messages until the module has run; so does this stand-in
const early = [];
let ready = false;
parentPort.on("message", (d) => (ready ? globalThis.onmessage({ data: d }) : early.push(d)));
import(workerData.file).then(() => {
  ready = true;
  for (const d of early.splice(0)) globalThis.onmessage({ data: d });
});
`;

const threads = [];
test.after(() => Promise.all(threads.map((t) => t.terminate())));

class NodeBackedWorker {
  constructor(url) {
    this.onmessage = null;
    this.onerror = null;
    this.thread = new ThreadWorker(BOOT, { eval: true, workerData: { file: url.href } });
    this.thread.on("message", (data) => this.onmessage?.({ data }));
    this.thread.on("error", (err) => this.onerror?.(err));
    threads.push(this.thread);
  }
  postMessage(data) {
    this.thread.postMessage(data);
  }
}

const { tokenAndSeal } = await import("../src/lib/flyingtomato/contract.mjs");
const zk = await import("../src/lib/flyingtomato/zkroll.ts");

/** Longest gap between 5 ms ticks while `work` runs. */
async function longestStall(work) {
  let last = performance.now();
  let worst = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    worst = Math.max(worst, now - last);
    last = now;
  }, 5);
  await work();
  clearInterval(timer);
  return Math.max(worst, performance.now() - last);
}

test("tokens and proofs come back from the worker the same as inline, and the main thread stays free", async () => {
  // inline first: the module has not seen a Worker yet
  const inline = await import("../src/lib/flyingtomato/offload.ts?inline");
  const names = ["alice", "bobby", "carol", "dave1"];
  const inlineStall = await longestStall(async () => {
    for (const n of names) await inline.tokensOff("h", n);
  });
  assert.equal(inline.offloadStats().worker, false);

  globalThis.Worker = NodeBackedWorker;
  const off = await import("../src/lib/flyingtomato/offload.ts?worker");
  const first = await off.tokensOff("h", "warmup"); // starts the thread
  assert.equal(first.token, tokenAndSeal("h", "warmup").token);
  const workerStall = await longestStall(async () => {
    await Promise.all(names.map((n) => off.tokensOff("h", n)));
  });
  for (const n of names) {
    const a = await off.tokensOff("h", n);
    const b = tokenAndSeal("h", n);
    assert.equal(a.token, b.token);
    assert.deepEqual([...a.sealKey], [...b.sealKey]);
  }
  const secret = new Uint8Array(32).fill(3);
  const commitment = zk.commit("5551000001", "alice", secret);
  const proof = await off.proveOff(secret, commitment, "ctx-1");
  assert.equal(zk.verify(commitment, "ctx-1", proof), true);
  assert.equal(off.offloadStats().worker, true);
  assert.ok(off.offloadStats().jobs >= names.length * 2 + 2);
  console.log(`main-thread longest stall: inline ${inlineStall.toFixed(1)} ms, worker ${workerStall.toFixed(1)} ms`);
  assert.ok(workerStall < 40, `worker path stalled the main thread for ${workerStall.toFixed(1)} ms`);
  assert.ok(workerStall < inlineStall, "the worker path stalls less than inline");
  delete globalThis.Worker;
});

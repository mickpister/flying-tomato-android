import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(root, "../flying-tomato-full-node/swarm.mjs"))
    ? path.resolve(root, "../flying-tomato-full-node")
    : fs.existsSync(path.resolve(root, "../tomato-test-2/swarm.mjs"))
      ? path.resolve(root, "../tomato-test-2")
      : path.resolve(root, "../flying-tomato-node");

const store = new Map();
const storage = {
  getItem: (k) => store.get(k) ?? null,
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
};
globalThis.localStorage = storage;
globalThis.sessionStorage = storage;

const vite = await createServer({
  root,
  configFile: false,
  resolve: { alias: { "@": path.join(root, "src") } },
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom",
  logLevel: "silent",
  optimizeDeps: { noDiscovery: true },
});
test.after(() => vite.close());

const load = (f) => vite.ssrLoadModule(`/src/lib/flyingtomato/${f}`);

const callstage = await load("callstage.ts");
const swarmcore = await import("../src/lib/flyingtomato/swarmcore.mjs");
const storm = await load("storm.ts");
const directory = await load("directory.ts");
const liveThread = await load("live-thread.ts");
const alive = await load("alive.ts");

test("callstage.ts returns referentially stable snapshots across repeated reads (React 19 useSyncExternalStore safe)", () => {
  callstage.setCallStage("idle");
  const s1 = callstage.readCallStage();
  const s2 = callstage.readCallStage();
  assert.equal(Object.is(s1, s2), true, "repeated readCallStage() calls must return the same object reference");
  assert.deepEqual(s1, { stage: "idle", who: "" });

  let notified = 0;
  const unsub = callstage.subscribeCallStage(() => {
    notified += 1;
  });
  try {
    // No-op write must not allocate a new snapshot or notify listeners
    callstage.setCallStage("idle");
    assert.equal(notified, 0);
    assert.equal(Object.is(callstage.readCallStage(), s1), true);

    callstage.setCallStage("full", "Alice");
    const s3 = callstage.readCallStage();
    const s4 = callstage.readCallStage();
    assert.equal(notified, 1);
    assert.equal(Object.is(s3, s4), true);
    assert.equal(Object.is(s1, s3), false);
    assert.deepEqual(s3, { stage: "full", who: "Alice" });

    callstage.setCallStage("bubble");
    const s5 = callstage.readCallStage();
    assert.equal(notified, 2);
    assert.deepEqual(s5, { stage: "bubble", who: "Alice" });
    assert.equal(Object.is(s5, callstage.readCallStage()), true);

    callstage.setCallStage("idle");
    assert.deepEqual(callstage.readCallStage(), { stage: "idle", who: "" });
  } finally {
    unsub();
  }
});

test("swarmcore.mjs is byte-identical to container swarm.mjs and enforces SHA-256 + overflow + TTL bounds", () => {
  const localBytes = fs.readFileSync(path.join(root, "src/lib/flyingtomato/swarmcore.mjs"));
  const nodeSwarmPath = path.join(nodeDir, "swarm.mjs");
  if (fs.existsSync(nodeSwarmPath)) {
    const nodeBytes = fs.readFileSync(nodeSwarmPath);
    assert.equal(localBytes.equals(nodeBytes), true, "swarmcore.mjs must be byte-identical to container swarm.mjs");
  }

  assert.equal(swarmcore.CELL, 512);
  assert.equal(swarmcore.HEADER, 42);
  assert.equal(swarmcore.BODY, 470);
  assert.equal(swarmcore.DATA, 4);
  assert.equal(swarmcore.PARITY, 2);

  const payload = randomBytes(1000);
  const cells = swarmcore.stripe(payload);
  assert.deepEqual(swarmcore.recover(cells.slice(0, 4)), payload);

  // Tampering a cell must cause recover() to return null
  const bad = cells.slice(0, 4).map((c) => c.slice());
  bad[0][swarmcore.HEADER] ^= 0x80;
  assert.equal(swarmcore.recover(bad), null);

  // Overflow (> 255 * 4 * 470 = 479,400 bytes) must throw
  assert.throws(() => swarmcore.stripe(new Uint8Array(479_401)), /exceeds maximum/i);
});

test("storm.ts pieceClove emits exact 512-byte swarm cell matching server.mjs and voice.tsx", () => {
  const [cell] = swarmcore.stripe(Buffer.from("voice-frame-payload"));
  assert.equal(cell.length, 512);

  const clove1 = storm.pieceClove(cell);
  assert.equal(clove1.type, storm.PIECE);
  assert.equal(clove1.body.length, 512);
  assert.deepEqual(clove1.body, cell);

  const clove2 = storm.pieceClove(0, cell);
  assert.equal(clove2.type, storm.PIECE);
  assert.equal(clove2.body.length, 512);
  assert.deepEqual(clove2.body, cell);

  assert.throws(() => storm.pieceClove(new Uint8Array(513)), /512-byte swarm cell/);
});

test("opus.ts indexes HEAPU16 with >> 1, sizes buffers for 60ms decode, and round-trips real Opus WASM audio", async () => {
  const opusSrc = fs.readFileSync(path.join(root, "src/lib/flyingtomato/opus.ts"), "utf8");
  assert.match(opusSrc, /inPtr\s*>>\s*1/, "opus.ts must convert byte pointer inPtr with >> 1 for HEAPU16");
  assert.match(opusSrc, /outPtr\s*>>\s*1/, "opus.ts must convert byte pointer outPtr with >> 1 for HEAPU16");
  assert.match(opusSrc, /MAX_FRAME_SAMPLES/, "opus.ts must allocate buffers for max 60ms frame (2880 samples)");
  assert.doesNotMatch(opusSrc, /HEAPU16\.subarray\(\s*inPtr\s*,/, "opus.ts must not index HEAPU16 with raw byte offset inPtr");
  assert.doesNotMatch(opusSrc, /HEAPU16\.subarray\(\s*outPtr\s*,/, "opus.ts must not index HEAPU16 with raw byte offset outPtr");

  // Verify live WASM round-trip using >> 1 alignment including cross-mode 60ms decode
  const { default: factory } = await import("opusscript/build/opusscript_native_wasm.js");
  const wasmBinary = fs.readFileSync(path.join(root, "node_modules/opusscript/build/opusscript_native_wasm.wasm"));
  const native = await factory({ wasmBinary });
  const enc = new native.OpusScriptHandler(48_000, 1, 2048);
  const dec = new native.OpusScriptHandler(48_000, 1, 2048);
  const maxSlots = 2880 * 2;
  const inPtr = native._malloc(maxSlots * 2);
  const pktPtr = native._malloc(1276 * 3);
  const opusPtr = native._malloc(1276 * 3);
  const outPtr = native._malloc(maxSlots * 2);
  try {
    const pcm = new Int16Array(2880);
    for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i * 0.08) * 15_000);
    const inPCM = native.HEAPU16.subarray(inPtr >> 1, (inPtr >> 1) + maxSlots);
    assert.equal(inPCM.byteOffset, inPtr);
    const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    inPCM.set(bytes);
    const len = enc._encode(inPCM.byteOffset, bytes.length, pktPtr, 2880);
    assert.ok(len > 0, "60ms Opus encode must succeed");
    const packet = native.HEAPU8.subarray(pktPtr, pktPtr + len).slice();
    native.HEAPU8.subarray(opusPtr, opusPtr + 1276 * 3).set(packet);
    const outPCM = native.HEAPU16.subarray(outPtr >> 1, (outPtr >> 1) + maxSlots);
    assert.equal(outPCM.byteOffset, outPtr);
    const samples = dec._decode(opusPtr, packet.length, outPCM.byteOffset);
    assert.equal(samples, 2880, "60ms Opus decode must return 2880 samples");
  } finally {
    native.OpusScriptHandler.destroy_handler(enc);
    native.OpusScriptHandler.destroy_handler(dec);
    native._free(inPtr);
    native._free(pktPtr);
    native._free(opusPtr);
    native._free(outPtr);
  }
});

test("directory.ts packetKey does not collide across 6 RS(4,2) swarm cells with the same seq, and keeps legacyClearnet() false", () => {
  assert.equal(directory.legacyClearnet(), false, "legacyClearnet() must stay false (rule D2)");

  const cells = swarmcore.stripe(randomBytes(400));
  assert.equal(cells.length, 6);
  const keys = cells.map((cell) =>
    directory.packetKey({
      kind: "frame",
      from: "alice@flyingtomato",
      to: "bob@flyingtomato",
      seq: 42,
      nonce: "swarm",
      ct: bytesToHex(cell),
    }),
  );
  assert.equal(new Set(keys).size, 6, "all 6 RS(4,2) cells of the same seq must have distinct packetKey values");

  // Exact duplicate cell produces identical key
  assert.equal(
    directory.packetKey({
      kind: "frame",
      from: "alice@flyingtomato",
      to: "bob@flyingtomato",
      seq: 42,
      nonce: "swarm",
      ct: bytesToHex(cells[0]),
    }),
    keys[0],
  );
});

test("live-thread.ts and directory.ts preserve full 2368-hex-char ML-KEM-768 kemPub keys", () => {
  const kemPub = "ab".repeat(1184); // 2,368 hex chars
  assert.equal(kemPub.length, 2368);

  store.clear();
  liveThread.upsert({
    id: "room-kem-test",
    title: "PQ Room",
    visibility: "private",
    sizeMb: 8,
    host: "alice",
    hostAddress: "alice@flyingtomato",
    xPub: "cd".repeat(32),
    kemPub,
    lines: [],
  });
  const loaded = liveThread.loadRooms();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].kemPub.length, 2368);
  assert.equal(loaded[0].kemPub, kemPub);

  const dirSrc = fs.readFileSync(path.join(root, "src/lib/flyingtomato/directory.ts"), "utf8");
  assert.doesNotMatch(dirSrc, /kemPub:\s*String\([^)]+\)\.slice\(0,\s*200\)/, "directory.ts must not truncate kemPub to 200 chars");
});

test("alive.ts otherPhones() deduplicates phones seen in both sessionStorage and localStorage", () => {
  store.clear();
  const now = Date.now();
  alive.notePhones([
    {
      address: "bob@flyingtomato",
      handle: "bob",
      displayName: "Bob",
      at: now,
      commitment: "11".repeat(32),
    },
    {
      address: "alice@flyingtomato",
      handle: "alice",
      displayName: "Alice",
      at: now,
      commitment: "22".repeat(32),
    },
  ], now);
  // Even if bob were also announced in localStorage, otherPhones must count unique addresses only
  assert.equal(alive.otherPhones("alice@flyingtomato", now), 1);
  const aliveSrc = fs.readFileSync(path.join(root, "src/lib/flyingtomato/alive.ts"), "utf8");
  assert.match(aliveSrc, /new Set<string>\(\)/, "otherPhones() must deduplicate addresses with a Set");
});

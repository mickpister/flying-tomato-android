// End to end through the app's own modules: real hybrid X25519 + ML-KEM-768, real directory.ts,
// real container code, joined by the same bridge shape the APK offers. Loaded through Vite so
// `?raw` imports and the `@` alias behave exactly as they do in the bundle.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(root, "../flying-tomato-full-node/server.mjs"))
    ? path.resolve(root, "../flying-tomato-full-node")
    : fs.existsSync(path.resolve(root, "../tomato-test-2/server.mjs"))
      ? path.resolve(root, "../tomato-test-2")
      : path.resolve(root, "../flying-tomato-node");
const haveNode = fs.existsSync(path.join(nodeDir, "server.mjs"));
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, String(v)), removeItem: (k) => void store.delete(k), key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
globalThis.sessionStorage = globalThis.localStorage;

const data = fs.mkdtempSync(path.join(os.tmpdir(), "ft-app-"));
process.env.TOMATO_DATA = data;
const DEST = "B".repeat(520);
fs.writeFileSync(path.join(data, "destination.txt"), DEST);
const container = haveNode ? await import(path.join(nodeDir, "server.mjs")) : null;

globalThis.Tomato = {
  dinsAsk(ticket, method, _dest, p, body) {
    setImmediate(async () => {
      let text;
      try {
        text = JSON.stringify(await container.route(method, new URL(p, "http://x.invalid"), JSON.parse(body || "{}")));
      } catch (err) {
        text = JSON.stringify({ error: err.message });
      }
      globalThis.__ftDins(ticket, text);
    });
  },
};

const vite = haveNode
  ? await createServer({ root, configFile: false, resolve: { alias: { "@": path.join(root, "src") } }, server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true } })
  : null;
test.after(() => vite?.close());
const load = (f) => vite.ssrLoadModule(`/src/lib/flyingtomato/${f}`);

const crypto = haveNode ? await load("crypto.ts") : null;
const directory = haveNode ? await load("directory.ts") : null;
const seeds = haveNode ? await load("seeds.ts") : null;
const rollup = haveNode ? await load("rollup.ts") : null;
if (haveNode) seeds.addSeed(DEST, "test");

function person(handle, phone) {
  const k = crypto.generateAgreement();
  return { self: { handle, displayName: handle, phone, edSecret: k.edSecret, edPub: k.edPub, xPub: k.xPub, kemPub: k.kemPub }, keys: { xSecret: k.xSecret, kemSecret: k.kemSecret } };
}
const as = (p) => {
  directory.unbindIdentity();
  directory.bindIdentity(p.self, p.keys);
};

test("two phones meet through a container with the real hybrid cipher, and both sides learn each other's cards", { skip }, async () => {
  const alice = person("alice", "5550000001");
  const bob = person("bobby", "5550000002");

  as(alice);
  await directory.syncListing(true);
  assert.equal(directory.listingStatus().reachable, 1, directory.listingStatus().error);

  as(bob);
  await directory.syncListing(true);
  const hits = await directory.searchDirectory("@alice");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].address, "alice@flyingtomato");
  assert.equal(await directory.publishNote(bob.self.edSecret, { type: "hello", from: "bobby@flyingtomato", fromName: "Bobby", to: "alice@flyingtomato" }), true);

  // how much room the sealed introduction takes: it must sit well inside one mailbox
  const boxFile = path.join(data, "mailbox", `${alice.self.edPub}.json`);
  const cells = JSON.parse(fs.readFileSync(boxFile, "utf8")).length;
  assert.ok(cells > 0 && cells < 64, `a hello used ${cells} cells`);

  as(alice);
  const got = await directory.pullNotes("alice@flyingtomato");
  assert.equal(got.length, 1);
  assert.equal(got[0].type, "hello");
  assert.equal(got[0].from, "bobby@flyingtomato");
  assert.equal(got[0].peer.edPub, bob.self.edPub);

  // alice never searched for bobby, yet she can answer, because the signed hello carried his card
  assert.equal(await directory.publishNote(alice.self.edSecret, { type: "hello-yes", from: "alice@flyingtomato", fromName: "Alice", to: "bobby@flyingtomato" }), true);
  as(bob);
  const back = await directory.pullNotes("bobby@flyingtomato");
  assert.equal(back.length, 1);
  assert.equal(back[0].type, "hello-yes");
});

test("a mail drop of a realistic size crosses and a too-large one is refused, not truncated", { skip }, async () => {
  const carol = person("carol", "5550000003");
  const dave = person("dave", "5550000004");
  as(carol);
  await directory.syncListing(true);
  as(dave);
  await directory.searchDirectory("@carol");
  const small = JSON.stringify({ id: "m1", from: "dave@flyingtomato", hops: [], envelope: { eph: "a".repeat(64), kem: "b".repeat(2176), nonce: "c".repeat(24), ct: "d".repeat(2000) } });
  await directory.publishDrop(dave.self.edSecret, "carol@flyingtomato", small);
  as(carol);
  const drops = await directory.pullDrops("carol@flyingtomato");
  assert.deepEqual(drops, [small]);
  as(dave);
  await assert.rejects(directory.publishDrop(dave.self.edSecret, "carol@flyingtomato", "x".repeat(60_000)), /too large/i);
});

test("features that have not moved to containers are paused with a plain notice, and open no connection", { skip }, async () => {
  const rows = await directory.pullForum();
  assert.deepEqual(rows, []);
  assert.match(directory.networkNotice(), /paused/);
  assert.equal(directory.legacyClearnet(), false);
});

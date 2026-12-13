// dins://name.tomato from the phone: claim through a container, see its age and whether it joined others, resolve with
// and without a container, plain copy for taken / full / not yet propagated, and first seen wins a conflict.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(here, "../../flying-tomato-full-node/server.mjs"))
    ? path.resolve(here, "../../flying-tomato-full-node")
    : fs.existsSync(path.resolve(here, "../../tomato-test-2/server.mjs"))
      ? path.resolve(here, "../../tomato-test-2")
      : path.resolve(here, "../../flying-tomato-node");
const haveNode = fs.existsSync(path.join(nodeDir, "server.mjs")) && fs.existsSync(path.join(nodeDir, "names.mjs"));
const lib = (f) => path.resolve(here, "../src/lib/flyingtomato", f);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout (with names.mjs) is not present";

// Each phone has its own storage; tests switch between them.
let active = new Map();
globalThis.localStorage = {
  getItem: (k) => active.get(k) ?? null,
  setItem: (k, v) => void active.set(k, String(v)),
  removeItem: (k) => void active.delete(k),
  key: (i) => [...active.keys()][i] ?? null,
  get length() {
    return active.size;
  },
};
const phoneStore = () => new Map();
const use = (store) => {
  active = store;
};

/** Three containers, each server.mjs loaded again with its own data directory, reached by destination. */
async function container(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ft-dins-${tag}-`));
  process.env.TOMATO_DATA = dir;
  const dest = tag.toUpperCase().repeat(520);
  fs.writeFileSync(path.join(dir, "destination.txt"), dest);
  const server = await import(`${path.join(nodeDir, "server.mjs")}?dins=${tag}`);
  return { server, dest, dir };
}
const boxes = haveNode ? [await container("a"), await container("b"), await container("c")] : [];
const [A, B, C] = boxes;
const down = new Set();

globalThis.Tomato = {
  dinsAsk(ticket, method, dest, p, body) {
    setImmediate(async () => {
      let text;
      try {
        const box = boxes.find((b) => b.dest === dest);
        if (!box || down.has(dest)) throw new Error("The router did not answer in time.");
        text = JSON.stringify(await box.server.route(method, new URL(p, "http://x.invalid"), JSON.parse(body || "{}")));
      } catch (err) {
        text = JSON.stringify({ error: err.message });
      }
      globalThis.__ftDins(ticket, text);
    });
  },
};

const names = haveNode ? await import(lib("names.ts")) : null;
const seeds = haveNode ? await import(lib("seeds.ts")) : null;
const rollup = haveNode ? await import(lib("rollup.ts")) : null;
const keyring = haveNode ? await import(lib("keyring.ts")) : null;
const { NAMES } = haveNode ? await import(lib("contract.mjs")) : {};

function who(handle, phone) {
  const ed = ed25519.keygen();
  const x = x25519.keygen();
  return {
    handle,
    displayName: handle[0].toUpperCase() + handle.slice(1),
    phone,
    edSecret: bytesToHex(ed.secretKey),
    edPub: bytesToHex(ed.publicKey),
    xPub: bytesToHex(x.publicKey),
    kemPub: bytesToHex(randomBytes(64)),
  };
}

const alice = who("alice", "5552000001");
const bob = who("bobby", "5552000002");
const aliceStore = phoneStore();
const bobStore = phoneStore();
const nodeOf = async (box) => (await box.server.route("GET", new URL("/v1/card", "http://x.invalid"), {})).edPub;

test("before claiming, the phone sees the container's signed age, that it stands alone, and the names left", { skip }, async () => {
  use(aliceStore);
  seeds.addSeed(A.dest, "Home A");
  const info = await names.containerInfo(A.dest);
  assert.equal(info.error, undefined);
  assert.equal(info.signed, true);
  assert.equal(info.mode, "standalone");
  assert.equal(info.left, NAMES.perNode);
  const copy = names.describeContainer(info);
  assert.match(copy, /Online since .*signed by the container\./);
  assert.match(copy, /Stands alone/);
  assert.match(copy, /10 of 10 names left/);
  A.server.names.useNetwork({ peers: () => [bytesToHex(randomBytes(32))] });
  const joined = await names.containerInfo(A.dest);
  assert.equal(joined.mode, "joined");
  assert.match(names.describeContainer(joined), /Joined 1 other container/);
  A.server.names.useNetwork({ peers: () => [] });
});

test("a claimed name resolves on another phone through its containers, to the owner's checked card", { skip }, async () => {
  use(aliceStore);
  const claim = await names.claimName(alice, "dins://plane.tomato", { site: "plane-site" });
  assert.equal(claim.rows[0].state, "accepted", claim.rows[0].text);
  assert.match(claim.rows[0].text, /Registered on Home A, first seen/);
  assert.equal(names.myNames()[0].name, "plane");
  assert.equal((await names.containerInfo(A.dest)).left, NAMES.perNode - 1);

  use(bobStore);
  seeds.addSeed(A.dest, "Home A");
  const out = await names.resolveName("dins://Plane.tomato/");
  assert.equal(out.found?.source, "container", out.text);
  assert.equal(out.found.edPub, alice.edPub);
  assert.equal(out.found.card.handle, "alice");
  assert.equal(out.found.site, "plane-site");
  assert.deepEqual(out.found.conflict, []);
  // the card went into the card book, so "Say hello" works
  assert.equal(rollup.cardFor("alice@flyingtomato").edPub, alice.edPub);

  const missing = await names.resolveName("dins://nobody-yet.tomato");
  assert.equal(missing.found, null);
  assert.match(missing.text, /Nobody has registered dins:\/\/nobody-yet\.tomato/);
});

test("with no container, names in the cache, the keyring and the card book still resolve", { skip }, async () => {
  use(bobStore);
  seeds.removeSeed(A.dest);
  const cached = await names.resolveName("plane.tomato", { fresh: true });
  assert.equal(cached.found?.source, "cache");
  assert.equal(cached.found.edPub, alice.edPub);

  const carol = who("carol", "5552000003");
  const dave = who("dave", "5552000004");
  use(phoneStore());
  keyring.bindKeyring(new Uint8Array(32).fill(7), carol);
  keyring.signContact("dave@flyingtomato", { edPub: dave.edPub, xPub: dave.xPub, kemPub: dave.kemPub, handle: "dave" });
  const ring = await names.resolveName("dins://dave.tomato");
  assert.equal(ring.found?.source, "keyring");
  assert.equal(ring.found.edPub, dave.edPub);
  keyring.unbindKeyring();

  rollup.rememberCard(rollup.buildCard(who("erin", "5552000005"), []));
  const book = await names.resolveName("dins://erin.tomato");
  assert.equal(book.found?.source, "cards");

  const none = await names.resolveName("dins://frank.tomato");
  assert.equal(none.found, null);
  assert.match(none.text, /no container to ask/);
});

test("taken and full are said plainly", { skip }, async () => {
  use(bobStore);
  seeds.addSeed(A.dest, "Home A");
  const taken = await names.claimName(bob, "plane");
  assert.equal(taken.rows[0].state, "taken");
  assert.match(taken.rows[0].text, /^Taken\. Another key has held it since .* Pick another name\.$/);
  assert.equal(names.myNames().length, 0, "a refused claim is not listed as yours");

  const filler = who("filler", "5552000009");
  use(phoneStore());
  seeds.addSeed(C.dest, "Box C");
  for (let i = 0; i < NAMES.perNode; i++) assert.equal((await names.claimName(filler, `fill-${i}`)).rows[0].state, "accepted");
  const info = await names.containerInfo(C.dest);
  assert.equal(info.left, 0);
  assert.match(names.describeContainer(info), /Full: all 10 names are taken/);
  const full = await names.claimName(bob, "one-more");
  assert.equal(full.rows[0].state, "full");
  assert.equal(full.rows[0].text, "Box C is full: it has accepted all 10 of its names. Try another container.");
});

test("not yet propagated, then first seen wins across joined containers and the loser is told", { skip }, async () => {
  const nodeA = await nodeOf(A);
  const nodeB = await nodeOf(B);
  A.server.names.useNetwork({ peers: () => [nodeB] });
  B.server.names.useNetwork({ peers: () => [nodeA] });

  use(aliceStore);
  seeds.addSeed(B.dest, "Home B");
  const mine = await names.claimName(alice, "jet", { dests: [A.dest] });
  assert.equal(mine.rows[0].state, "accepted");
  assert.match(mine.rows[0].text, /on its way to the 1 container it joined/);
  await new Promise((r) => setTimeout(r, 5));

  use(bobStore);
  seeds.addSeed(B.dest, "Home B");
  assert.equal((await names.claimName(bob, "jet", { dests: [B.dest] })).rows[0].state, "accepted");

  use(aliceStore);
  const before = await names.checkMyName(alice, "jet");
  const rowB = before.rows.find((r) => r.dest === B.dest);
  assert.equal(rowB.state, "pending");
  assert.match(rowB.text, /^Not yet propagated to Home B\./);

  // The network layer carries the records both ways; each side checks them on import.
  for (const [from, to] of [[A, B], [B, A]]) {
    for (const record of from.server.names.exportSince(0).records) {
      if (record.body.token === names.nameKeys("jet").token) to.server.names.importRecord(record);
    }
  }
  const after = await names.checkMyName(alice, "jet");
  assert.ok(after.rows.every((r) => r.state === "accepted"), JSON.stringify(after.rows));

  use(bobStore);
  const seen = await names.resolveName("dins://jet.tomato", { fresh: true });
  assert.equal(seen.found.edPub, alice.edPub);
  assert.equal(seen.found.conflict[0].edPub, bob.edPub);
  assert.match(names.conflictText(seen.found, bob.edPub), /^Your claim on jet lost: another key was first seen with it on .*First seen wins\.$/);
  assert.match(names.conflictText(seen.found), /Someone else also claimed jet, later\. Alice was first seen with it/);
  A.server.names.useNetwork({ peers: () => [] });
  B.server.names.useNetwork({ peers: () => [] });
});

test("a record a container altered is not believed", { skip }, async () => {
  const reply = A.server.names.find(names.nameKeys("plane").token);
  assert.ok(names.openNameRecord(reply.name, "plane"));
  assert.equal(names.openNameRecord(reply.name, "plain"), null, "a record under another name's token");
  const swapped = { ...reply.name, body: { ...reply.name.body, edPub: bob.edPub } };
  assert.equal(names.openNameRecord(swapped, "plane"), null);
  const backdated = { ...reply.name, seen: { ...reply.name.seen, at: reply.name.seen.at - 1 } };
  assert.equal(names.openNameRecord(backdated, "plane"), null);
  // A sealed card for someone else under Alice's binding fails, even with a valid owner signature on the rest.
  use(phoneStore());
  const nodeA = await nodeOf(A);
  const other = names.buildBinding(bob, "plane", nodeA);
  const mixed = { ...reply.name, body: { ...reply.name.body, seal: other.seal } };
  assert.equal(names.openNameRecord(mixed, "plane"), null);
});

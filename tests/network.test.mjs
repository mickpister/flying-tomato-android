// The phone and full nodes: it checks a container's genesis and epoch chain itself, runs the seeding challenge, and
// uses its own container as a relay when a contact cannot be reached phone to phone. Peer to peer stays first.
import assert from "node:assert/strict";
import test from "node:test";
import { CONTAINER, closeAll, container, haveNode, on, phone, phones } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";
const A = haveNode ? await phone("alice") : null;
const B = haveNode ? await phone("bobby") : null;

test("the phone verifies its container's chain: age, epoch, node clove, standalone", { skip }, async () => {
  on(A);
  A.signIn();
  A.seeds.addSeed(CONTAINER, "mine");
  const fullnode = await A.load("fullnode.ts");
  const r = await fullnode.nodeReport(CONTAINER);
  assert.equal(r.ok, true, r.reason);
  assert.equal(r.epoch, 0);
  assert.equal(r.mode, "standalone");
  assert.equal(r.peers, 0);
  assert.ok(r.ageMs >= 0 && r.ageMs < 120_000);
  assert.equal(r.networkGenesisAt, r.genesisAt);
  assert.equal(r.networkGenesisChecked, true);
  assert.equal(fullnode.knownNode(CONTAINER).report.nodePub, r.nodePub);

  // A container that serves a tampered chain is shown as not checked, with the reason.
  const real = container.fed.chain;
  container.fed.chain = () => {
    const c = JSON.parse(JSON.stringify(real()));
    c.genesis.at -= 365 * 24 * 60 * 60 * 1000; // claims a year more uptime
    return c;
  };
  const bad = await fullnode.nodeReport(CONTAINER);
  container.fed.chain = real;
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /genesis/);
  assert.equal((await fullnode.nodeReport(CONTAINER)).ok, true);
});

test("the phone's seeding challenge passes on held cells and fails on wrong answers", { skip }, async () => {
  on(A);
  const fullnode = await A.load("fullnode.ts");
  const empty = await fullnode.challengeSeed(CONTAINER);
  assert.equal(empty.ok, false);
  assert.match(empty.reason, /no swarm cells/);

  const piece = Buffer.from(new Uint8Array(4000).map((_, i) => (i * 31) & 255));
  await container.route("POST", new URL("http://x.invalid/v1/swarm"), { piece: piece.toString("base64") });
  const ok = await fullnode.challengeSeed(CONTAINER);
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual(fullnode.seededNodes(), [CONTAINER]);

  const real = container.fed.answer;
  container.fed.answer = (body) => {
    const out = real(body);
    return { ...out, answers: out.answers.map((a, i) => (i === 0 ? "ab".repeat(32) : a)) };
  };
  const lied = await fullnode.challengeSeed(CONTAINER);
  container.fed.answer = real;
  assert.equal(lied.ok, false);
  assert.deepEqual(fullnode.seededNodes(), [], "a container that failed is not used for names");

  // Too slow fails too, whatever the answers.
  let t = 0;
  const slow = await fullnode.challengeSeed(CONTAINER, () => (t += 120_000));
  assert.equal(slow.ok, false);
  assert.match(slow.reason, /limit/);
});

test("a phone relays through its container when its contact cannot be reached directly", { skip }, async () => {
  on(B);
  B.signIn();
  on(A);
  await A.dir.syncListing(false); // the container now serves alice
  const peer = { edPub: B.self.edPub, xPub: B.self.xPub, kemPub: B.self.kemPub, home: [], direct: B.dest };
  const sealer = { seal: (plain, x, kem) => A.crypto.sealHybrid(plain, x, kem), open: () => "" };
  const self = { ...A.self, ...A.keys };

  // The container reaches bobby's phone through its own router (here: straight to bobby's line handler).
  const dialed = [];
  container.setDialer({
    line: async (dest, line) => {
      dialed.push(dest);
      const target = phones.find((p) => p.dest === dest);
      if (!target || target.off) throw new Error("That phone did not answer.");
      on(target);
      const reply = target.line(line);
      on(A);
      return reply;
    },
  });

  // Phone to phone works: the container is not used.
  on(A);
  const first = await A.notes.send(self, peer, "n", JSON.stringify({ type: "hello", n: 1 }), sealer);
  assert.equal(first.direct, true);
  assert.equal(dialed.length, 0);

  // Alice's phone cannot reach bobby's (a path that does not build from her side), but her container can.
  const ask = globalThis.Tomato.i2pAsk;
  globalThis.Tomato.i2pAsk = function (ticket, dest, line) {
    if (dest === B.dest) return setImmediate(() => globalThis.__ftDins(ticket, "FT1 unreachable"));
    return ask.call(this, ticket, dest, line);
  };
  try {
    on(A);
    const via = await A.notes.send(self, peer, "n", JSON.stringify({ type: "hello", n: 2 }), sealer);
    assert.equal(via.relayed, "direct");
    assert.deepEqual(dialed, [B.dest]);
    on(B);
    assert.equal(B.notes.inboxSize(), 2, "both notes are on bobby's phone");

    // Without a container of her own, alice is told plainly; nothing pretends to be delivered.
    on(A);
    A.seeds.removeSeed(CONTAINER);
    await assert.rejects(A.notes.send(self, peer, "n", JSON.stringify({ type: "hello", n: 3 }), sealer), /did not answer|no container/);
    A.seeds.addSeed(CONTAINER, "mine");
  } finally {
    globalThis.Tomato.i2pAsk = ask;
  }
});

test("the join list is the owner's: the owner phone's join capability edits it, nobody else's", { skip }, async () => {
  on(A);
  const rsac = await A.load("rsac.ts");
  const fullnode = await A.load("fullnode.ts");
  rsac.bindRsacKey(new Uint8Array(32).fill(7));
  await rsac.registerOwner(CONTAINER, container.adminToken());
  assert.equal(fullnode.canEditJoin(CONTAINER, ""), true);
  const peerDest = `P${"j".repeat(515)}`;
  const s = await fullnode.joinStatus(CONTAINER, "", { add: peerDest });
  assert.deepEqual(s.list.map((r) => r.dest), [peerDest]);
  assert.equal(s.mode, "standalone", "listed but not reached yet");
  const removed = await fullnode.joinStatus(CONTAINER, "", { remove: peerDest });
  assert.equal(removed.list.length, 0);

  // Another phone's key is not the owner.
  rsac.bindRsacKey(new Uint8Array(32).fill(9));
  await assert.rejects(fullnode.joinStatus(CONTAINER, "", { add: peerDest }));
  rsac.bindRsacKey(new Uint8Array(32).fill(7));
  // Without a token or a registration, the screen says why.
  assert.equal(fullnode.canEditJoin(`Q${"k".repeat(515)}`, ""), false);
});

test("the ledger: a record's path to the network genesis checks on the phone, and the network id is the genesis hash", { skip }, async () => {
  on(A);
  const fullnode = await A.load("fullnode.ts");
  const nodeid = await A.load("nodeid.mjs");
  const r = await fullnode.nodeReport(CONTAINER);
  const card = await container.route("GET", new URL("http://x.invalid/v1/card?chain=1"), {});
  assert.equal(r.networkId, nodeid.networkId(card.chain.genesis));
  assert.equal(r.firstSeenAt, null, "a container no peer has seen has no counted first-seen");
  const entry = container.fed.records().filter((e) => e.parents.length).sort((a, b) => b.seq - a.seq)[0];
  const ok = await fullnode.checkPath(CONTAINER, entry.id);
  assert.equal(ok.ok, true, ok.reason);
  assert.equal(ok.onNetwork, true);
  assert.ok(ok.length >= 2);
  // A container that edits a parent link on the way is caught.
  const real = container.fed.pathOf;
  container.fed.pathOf = (id) => {
    const out = real(id);
    out.path[0] = { ...out.path[0], parents: ["00".repeat(32)] };
    return out;
  };
  const bad = await fullnode.checkPath(CONTAINER, entry.id);
  container.fed.pathOf = real;
  assert.equal(bad.ok, false);
});

test("going private sends a signed withdrawal; sealed keys open only with the right name or number", { skip }, async () => {
  on(A);
  const nodeid = await A.load("nodeid.mjs");
  const nodePub = (await container.route("GET", new URL("http://x.invalid/v1/card"), {})).edPub;
  const put = A.rollup.buildPut ? A.rollup.buildPut(A.self, false, nodePub) : await A.rollup.buildPutAsync(A.self, false, nodePub);
  assert.ok(put.withdraw, "a private put carries a withdrawal");
  assert.equal(nodeid.verifyRecord("withdraw", { edPub: A.self.edPub, ts: put.withdraw.ts, sig: put.withdraw.sig, how: "private" }), true);

  const fullnode = await A.load("fullnode.ts");
  await fullnode.nodeReport(CONTAINER);
  const n = await fullnode.publishSealedKeys(CONTAINER, A.self, { card: { handle: A.self.handle, edPub: A.self.edPub }, certs: [] });
  assert.equal(n, 2, "under the @name and the number");
  const byName = await fullnode.lookupSealedKeys([CONTAINER], "h", "alice");
  assert.equal(byName.edPub, A.self.edPub);
  const byNumber = await fullnode.lookupSealedKeys([CONTAINER], "p", A.self.phone);
  assert.equal(byNumber.edPub, A.self.edPub);
  assert.equal(await fullnode.lookupSealedKeys([CONTAINER], "h", "alicia"), null);
  assert.equal(await fullnode.lookupSealedKeys([CONTAINER], "p", "5551999999"), null);
});

test("the online count: listed people by @name, a private phone only as a number", { skip }, async () => {
  on(A);
  A.signIn();
  await A.dir.syncListing(true);
  on(B);
  B.seeds.addSeed(CONTAINER, "mine");
  await B.dir.syncListing(false);
  await B.dir.syncListing(false); // published: the anonymous beat starts
  const fullnode = await A.load("fullnode.ts");
  let row = null;
  for (let i = 0; i < 100; i++) {
    on(A);
    row = await fullnode.onlineCount(CONTAINER);
    if (row.anonymous >= 1) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(row.listed.includes("@alice"));
  assert.equal(row.anonymous, 1);
  assert.equal(row.total, row.listed.length + 1);
  assert.ok(!JSON.stringify(row).includes("bobby") && !JSON.stringify(row).includes(B.self.edPub), "the private phone is never named");
});

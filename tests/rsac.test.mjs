// RSAC from the phone: the owner key comes from the phrase, the container learns only its public half, and every
// remote change is a one-use capability. Also the mirror comparison of two containers and the sealed export.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CONTAINER, addContainer, closeAll, container, data, haveNode, nodeDir, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";

const A = haveNode ? await phone("alice") : null;
const rsac = haveNode ? await A.load("rsac.ts") : null;
const seedMod = haveNode ? await A.load("seed.ts") : null;
const phrase = haveNode ? await A.load("phrase.ts") : null;
const portable = haveNode ? await import(path.join(nodeDir, "portable.mjs")) : null;
const OTHER = "D".repeat(520);

const mine = haveNode ? phrase.createMnemonic() : null;
const theirs = haveNode ? phrase.createMnemonic() : null;
const mySeed = haveNode ? seedMod.childBytes(mine.phrase, mine.keyring, rsac.RSAC_INFO) : null;
const theirSeed = haveNode ? seedMod.childBytes(theirs.phrase, theirs.keyring, rsac.RSAC_INFO) : null;

test("the owner key comes from the phrase and the container learns only its public half", { skip }, async () => {
  on(A);
  assert.throws(() => rsac.ownerPub(), /Open your account first/);
  rsac.bindRsacKey(mySeed);
  const pub = rsac.ownerPub();
  rsac.bindRsacKey(seedMod.childBytes(mine.phrase, mine.keyring, rsac.RSAC_INFO));
  assert.equal(rsac.ownerPub(), pub, "the same phrase gives the same owner key");
  assert.notEqual(rsac.ownerPub(), (rsac.bindRsacKey(theirSeed), rsac.ownerPub()));
  rsac.bindRsacKey(mySeed);

  await assert.rejects(rsac.containerHealth(CONTAINER), /Register this phone as the container's owner first/);
  await assert.rejects(rsac.registerOwner(CONTAINER, "0".repeat(64)), /refused that admin token/);
  const reg = await rsac.registerOwner(CONTAINER, container.adminToken());
  assert.ok(reg.scopes.includes("names"));
  assert.equal(container.rsacOwner(), pub);
  const held = fs.readFileSync(path.join(data, "rsac.json"), "utf8");
  assert.ok(held.includes(pub) && !held.includes(Buffer.from(mySeed).toString("hex")), "only the public key is on the container");
});

test("capabilities drive the container in scope, and out-of-scope, replayed and foreign ones are refused", { skip }, async () => {
  on(A);
  rsac.bindRsacKey(mySeed);
  const h = await rsac.containerHealth(CONTAINER);
  assert.equal(h.owner, true);
  const set = await rsac.setSwarmQuota(CONTAINER, 3 * 1024 * 1024 * 1024);
  assert.equal(set.swarm.max, 3 * 1024 * 1024 * 1024);
  assert.equal(container.swarmMax(), 3 * 1024 * 1024 * 1024);
  const put = await rsac.addName(CONTAINER, "alice-home", { title: "Alice", body: "Hello" });
  assert.equal(put.dins, "dins://alice-home");
  assert.equal((await container.route("GET", new URL("http://x/v1/site/alice-home"), {})).title, "Alice");
  assert.equal((await rsac.dropName(CONTAINER, "alice-home")).dropped, true);
  await assert.rejects(container.route("GET", new URL("http://x/v1/site/alice-home"), {}), /not seeded here/);
  assert.throws(() => rsac.addName(CONTAINER, "No Spaces", { title: "", body: "" }), /3 to 32/);

  const { ask } = await A.load("transport.ts");
  const nodePub = rsac.registeredNode(CONTAINER);
  // out of scope
  const body = { mode: "swarm", bytes: 4 * 1024 * 1024 * 1024 };
  const healthCap = rsac.mintCapability(nodePub, "health", "POST", "/v1/seed/budget", body);
  await assert.rejects(ask(CONTAINER, "POST", "/v1/seed/budget", { ...body, cap: healthCap }), /not "swarm-size"/);
  // replayed
  const once = rsac.mintCapability(nodePub, "health", "POST", "/v1/seed/list", { mode: "health" });
  await ask(CONTAINER, "POST", "/v1/seed/list", { mode: "health", cap: once });
  await assert.rejects(ask(CONTAINER, "POST", "/v1/seed/list", { mode: "health", cap: once }), /already used/);
  // an expired capability is rejected, and extending expiry after signing fails signature verification
  const old = { ...rsac.mintCapability(nodePub, "health", "POST", "/v1/seed/list", { mode: "health" }) };
  old.exp = Date.now() - 1;
  await assert.rejects(ask(CONTAINER, "POST", "/v1/seed/list", { mode: "health", cap: old }), /expired|not signed/);
  const extended = { ...rsac.mintCapability(nodePub, "health", "POST", "/v1/seed/list", { mode: "health" }) };
  extended.exp = Date.now() + 60_000;
  await assert.rejects(ask(CONTAINER, "POST", "/v1/seed/list", { mode: "health", cap: extended }), /not signed/);
  // another phrase: forged as far as this container is concerned
  rsac.bindRsacKey(theirSeed);
  await assert.rejects(rsac.containerHealth(CONTAINER), /not signed by this container's owner/);
  rsac.bindRsacKey(mySeed);
  // the admin token still works beside it
  const list = await ask(CONTAINER, "POST", "/v1/seed/list", { token: container.adminToken() });
  assert.ok(Array.isArray(list.names));
});

test("two containers compare in sync, and a change is listed", { skip }, async () => {
  on(A);
  rsac.bindRsacKey(mySeed);
  const other = await addContainer(OTHER);
  await rsac.registerOwner(OTHER, other.server.adminToken());
  const sealed = Buffer.from("sealed backup bytes, sent once to both").toString("base64");
  for (const dest of [CONTAINER, OTHER]) {
    await rsac.setSeedBudget(dest, 16 * 1024 * 1024);
    await rsac.capAsk(dest, "seeds", "POST", "/v1/seed/file", { name: "plan.txt", data: Buffer.from("the plan").toString("base64") });
    await rsac.capAsk(dest, "mirror", "POST", "/v1/seed/mirror", { name: "ft-keyring-v1", data: sealed });
  }
  const [a, b] = await Promise.all([rsac.mirrorManifest(CONTAINER), rsac.mirrorManifest(OTHER)]);
  const same = rsac.compareManifests(a, b);
  assert.equal(same.same, true);
  assert.equal(a.items.length, 2);

  await rsac.capAsk(OTHER, "seeds", "POST", "/v1/seed/file", { name: "plan.txt", data: Buffer.from("a new plan").toString("base64") });
  await rsac.capAsk(OTHER, "seeds", "POST", "/v1/seed/file", { name: "extra.txt", data: Buffer.from("extra").toString("base64") });
  const diff = rsac.compareManifests(await rsac.mirrorManifest(CONTAINER), await rsac.mirrorManifest(OTHER));
  assert.equal(diff.same, false);
  assert.deepEqual(diff.differences.map((d) => [d.name, d.why]), [["extra.txt", "only-second"], ["plan.txt", "differs"]]);
  assert.equal(rsac.describeDifference(diff.differences[1], "this container", "the other container"), "Shared file plan.txt has different contents on the two containers.");
});

test("an export is sealed for this phrase: the phone's unlock code imports it, another phrase's does not", { skip }, async () => {
  on(A);
  rsac.bindRsacKey(mySeed);
  const row = await rsac.exportContainer(CONTAINER);
  assert.equal(rsac.exportsMade()[0].archive, row.archive);
  const file = path.join(data, row.file);
  const code = rsac.unlockCode(row.archive);
  assert.equal(code, portable.unlockCode(mySeed, row.archive), "phone and container agree on the archive key");
  rsac.bindRsacKey(theirSeed);
  const wrong = rsac.unlockCode(row.archive);
  rsac.bindRsacKey(mySeed);
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "ft-moved-"));
  assert.throws(() => portable.importData(file, wrong, target), /does not open this archive/);
  const grouped = code.match(/.{1,4}/g).join(" "); // as the Node screen shows it
  const done = portable.importData(file, grouped, target);
  assert.equal(done.manifest, row.manifest);
  assert.equal(portable.dataManifest(target).hash, row.manifest);
  assert.throws(() => rsac.unlockCode("nope"), /64 letters and digits/);
  rsac.unbindRsacKey();
  assert.throws(() => rsac.unlockCode(row.archive), /Open your account first/);
});

test("ownership is the phrase: a second phone restored from the same words is the owner, another phrase is not", { skip }, async () => {
  const B = await phone("bobby");
  on(B);
  const rsacB = await B.load("rsac.ts");
  const seedB = await B.load("seed.ts");
  // a phone with a different phrase: unlocked, but not the owner, and no way to become it without the admin token
  rsacB.bindRsacKey(seedB.childBytes(theirs.phrase, theirs.keyring, rsacB.RSAC_INFO));
  await assert.rejects(rsacB.connectAsOwner(CONTAINER), /answers to a different recovery phrase/);
  await assert.rejects(rsacB.containerHealth(CONTAINER), /Register this phone/);
  // the same 24 words restored on a new phone: same owner key, accepted without the admin token
  rsacB.bindRsacKey(seedB.childBytes(mine.phrase, mine.keyring, rsacB.RSAC_INFO));
  assert.equal(rsacB.ownerPub(), container.rsacOwner());
  await rsacB.connectAsOwner(CONTAINER);
  assert.equal((await rsacB.containerHealth(CONTAINER)).owner, true);
  assert.equal((await rsacB.setSwarmQuota(CONTAINER, 2 * 1024 * 1024 * 1024)).swarm.max, 2 * 1024 * 1024 * 1024);
  rsacB.unbindRsacKey();
  on(A);
});

test("the phone restores an archive onto a new container over RSAC, and nobody else can", { skip }, async () => {
  on(A);
  rsac.bindRsacKey(mySeed);
  const row = await rsac.exportContainer(CONTAINER);
  const NEW = "E".repeat(520);
  const fresh = await addContainer(NEW);
  fs.mkdirSync(path.join(fresh.data, "exports"), { recursive: true });
  fs.copyFileSync(path.join(data, row.file), path.join(fresh.data, "exports", "move.ftx"));
  await rsac.registerOwner(NEW, fresh.server.adminToken());

  const { ask } = await A.load("transport.ts");
  const unlock = rsac.unlockCode(row.archive);
  // the right unlock code without the owner's capability: refused
  await assert.rejects(ask(NEW, "POST", "/v1/seed/mirror", { mode: "import", file: "exports/move.ftx", unlock }), /refused that admin token/);
  // another phrase's phone, even after the new container was registered: refused
  rsac.bindRsacKey(theirSeed);
  await assert.rejects(rsac.restoreOnto(NEW, "exports/move.ftx"), /not signed by this container's owner/);
  rsac.bindRsacKey(mySeed);
  assert.ok(!fs.existsSync(path.join(fresh.data, "share-index.json")), "nothing was imported");

  const done = await rsac.restoreOnto(NEW, "exports/move.ftx");
  assert.equal(done.manifest, row.manifest);
  // the same archive opened by hand: the container holds exactly that, plus the import's own nonce now spent
  const check = fs.mkdtempSync(path.join(os.tmpdir(), "ft-check-"));
  assert.equal(portable.importData(path.join(data, row.file), unlock, check).manifest, row.manifest);
  const files = (dir) => portable.dataManifest(dir).files.filter((f) => f.path !== "rsac-nonces.json");
  assert.deepEqual(files(fresh.data), files(check), "the new container holds the exported data");
  assert.equal(fs.readFileSync(path.join(fresh.data, "admin.token"), "utf8"), container.adminToken());
  assert.equal(rsac.registeredNode(NEW), "", "the new container restarts as the old one, so its registration is forgotten");
});

// Two phones, each with its own copy of the app's modules and its own storage, talking phone to phone over the same
// bridge shape the APK offers (i2pAsk in, __i2pLine out). No container at all, then a container only as the fallback
// for a phone that is off. Real hybrid X25519 + ML-KEM-768 sealing, real signatures.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CONTAINER, closeAll, container, data, haveNode, nodeDir, on, phone, servers } from "./support/phones.mjs";

test.after(closeAll);

const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";
const A = haveNode ? await phone("alice") : null;
const B = haveNode ? await phone("bobby") : null;
const M = haveNode ? await phone("mallory") : null;

test("with no container anywhere, two phones swap keys, introduce themselves and answer each other directly", { skip }, async () => {
  A.signIn();
  B.signIn();
  on(A);
  assert.deepEqual(A.seeds.homeSeeds(), []);

  // the invite link carries only bobby's .b32.i2p name; one round trip gives each phone the other's signed card
  const card = await A.dir.exchangeCards(B.b32);
  assert.equal(card.handle, "bobby");
  assert.equal(card.direct, B.dest);
  on(B);
  assert.equal(B.rollup.cardFor("alice@flyingtomato")?.edPub, A.self.edPub, "bobby learned alice's card in the same round trip");
  assert.equal(B.rollup.cardFor("alice@flyingtomato")?.direct, A.dest);

  on(A);
  assert.equal(await A.dir.publishNote(A.self.edSecret, { type: "hello", from: A.address, fromName: "Alice", to: B.address }), true);
  on(B);
  const notes = await B.dir.pullNotes(B.address);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].type, "hello");
  assert.equal(notes[0].peer.direct, A.dest);

  assert.equal(await B.dir.publishNote(B.self.edSecret, { type: "hello-yes", from: B.address, fromName: "Bobby", to: A.address }), true);
  on(A);
  const back = await A.dir.pullNotes(A.address);
  assert.deepEqual(back.map((n) => n.type), ["hello-yes"]);

  // mail drops take the same path
  await A.dir.publishDrop(A.self.edSecret, B.address, JSON.stringify({ id: "m1", body: "sealed elsewhere" }));
  on(B);
  assert.deepEqual(await B.dir.pullDrops(B.address), [JSON.stringify({ id: "m1", body: "sealed elsewhere" })]);
  assert.equal(fs.readdirSync(data).includes("mailbox") ? fs.readdirSync(path.join(data, "mailbox")).length : 0, 0, "nothing touched a container");
});

test("asking the phone itself who is online: on, signed out, or off", { skip }, async () => {
  on(A);
  assert.equal(await A.dir.pingAddress(B.address), "online");
  B.signOut();
  on(A);
  assert.equal(await A.dir.pingAddress(B.address), "away");
  B.off = true;
  on(A);
  assert.equal(await A.dir.pingAddress(B.address), "unreachable");
  B.off = false;
  B.signIn();
  on(A);
  assert.equal(await A.dir.pingAddress("nobody@flyingtomato"), "no-direct");
});

test("a note that reaches a locked phone is kept sealed and read at the next sign-in", { skip }, async () => {
  B.signOut();
  on(A);
  assert.equal(await A.dir.publishNote(A.self.edSecret, { type: "hello", from: A.address, fromName: "Alice", to: B.address }), true);
  on(B);
  assert.equal(B.notes.inboxSize(), 1);
  const held = B.store.get("flyingtomato.notes.inbox.v1");
  assert.ok(held && !held.includes("hello"), "the held item is ciphertext");
  B.signIn();
  const notes = await B.dir.pullNotes(B.address);
  assert.equal(notes.length, 1);
  assert.equal(B.notes.inboxSize(), 0);
});

test("a phone that is off gets the note through a container, and an item that comes both ways is read once", { skip }, async () => {
  on(A);
  A.seeds.addSeed(CONTAINER, "test");
  on(B);
  B.seeds.addSeed(CONTAINER, "test");
  await B.dir.syncListing(false); // private: findable only by exact name or number, and its mailbox is live
  B.off = true;
  on(A);
  assert.equal(await A.dir.publishNote(A.self.edSecret, { type: "hello", from: A.address, fromName: "Alice", to: B.address }), true);
  assert.ok(fs.readdirSync(path.join(data, "mailbox")).length > 0, "the container holds it");
  B.off = false;
  B.signOut(); // a fresh sign-in reads at once; otherwise reads are spaced 7 seconds apart
  B.signIn();
  const notes = await B.dir.pullNotes(B.address);
  assert.equal(notes.length, 1);

  // one signed wire item, delivered directly and also left in the mailbox: taken once
  on(A);
  const peer = { edPub: B.self.edPub, xPub: B.self.xPub, kemPub: B.self.kemPub, home: [CONTAINER] };
  const sealer = { seal: (plain, x, kem) => A.crypto.sealHybrid(plain, x, kem), open: () => "" };
  const text = A.notes.wireFor({ ...A.self, ...A.keys }, peer, "n", JSON.stringify({ type: "hello", from: A.address, fromName: "Alice", to: B.address }), sealer);
  const { stripe } = await import(path.join(nodeDir, "swarm.mjs"));
  const { minePow } = await import(path.join(nodeDir, "contract.mjs"));
  for (const cell of stripe(new TextEncoder().encode(text))) await container.route("POST", new URL("http://x.invalid/v1/mailbox"), { to: B.self.edPub, cell: Buffer.from(cell).toString("hex"), pow: minePow(cell) });
  on(B);
  assert.equal(B.line(`FT1 wire ${text}`), "FT1 accepted");
  assert.equal(B.line(`FT1 wire ${text}`), "FT1 accepted", "a resend is acknowledged, not stored twice");
  B.dir.unbindIdentity();
  B.dir.bindIdentity(B.self, B.keys);
  const once = await B.dir.pullNotes(B.address);
  assert.equal(once.length, 1);
});

test("with no container and the phone off, the sender is told plainly", { skip }, async () => {
  on(A);
  A.seeds.removeSeed(CONTAINER);
  on(A);
  // a card for bobby that names no container
  A.rollup.rememberCard({ ...A.rollup.cardFor(B.address), home: [] });
  B.off = true;
  assert.equal(await A.dir.publishNote(A.self.edSecret, { type: "hello", from: A.address, fromName: "Alice", to: B.address }), false);
  B.off = false;
});

test("a forged or stolen card is refused, and a known name keeps its first key", { skip }, async () => {
  M.signIn();
  on(M);
  // mallory claims to be bobby, signed with her own key: alice already knows bobby, so the card is not taken
  const fake = M.rollup.buildCard({ ...M.self, handle: "bobby" });
  const signed = M.rollup.signCard(fake, M.self.edSecret);
  on(A);
  assert.equal(A.line(`FT1 card ${signed}`), "FT1 refused");
  assert.equal(A.rollup.cardFor(B.address).edPub, B.self.edPub);

  // a card edited after signing does not open
  const real = JSON.parse(M.rollup.signCard(M.rollup.buildCard(M.self), M.self.edSecret));
  real.card.displayName = "Someone Else";
  assert.equal(A.line(`FT1 card ${JSON.stringify(real)}`), "FT1 refused");

  // a wire item addressed to someone else, or signed by the wrong key, is refused
  on(M);
  const peer = { edPub: B.self.edPub, xPub: B.self.xPub, kemPub: B.self.kemPub, home: [] };
  const sealer = { seal: (plain, x, kem) => M.crypto.sealHybrid(plain, x, kem), open: () => "" };
  const forB = M.notes.wireFor({ ...M.self, ...M.keys }, peer, "n", "{}", sealer);
  on(A);
  assert.equal(A.line(`FT1 wire ${forB}`), "FT1 refused");
  const forged = JSON.parse(forB);
  forged.to = A.self.edPub;
  assert.equal(A.line(`FT1 wire ${JSON.stringify(forged)}`), "FT1 refused");
});

test("the phrase-anchored address is handed to the router and is the same for the same phrase", { skip }, async () => {
  on(A);
  const seed = await servers[0].ssrLoadModule("/src/lib/flyingtomato/seed.ts");
  const phrase = await servers[0].ssrLoadModule("/src/lib/flyingtomato/phrase.ts");
  const pair = phrase.createMnemonic();
  const words = pair.phrase ?? pair.mnemonic;
  const ring = pair.keyring ?? "";
  const one = A.i2pkey.i2pKeysFrom(seed.childBytes(words, ring, A.i2pkey.i2pInfo(0), 96));
  const two = A.i2pkey.i2pKeysFrom(seed.childBytes(words, ring, A.i2pkey.i2pInfo(0), 96));
  const next = A.i2pkey.i2pKeysFrom(seed.childBytes(words, ring, A.i2pkey.i2pInfo(1), 96));
  // the same 24 words give the same phone number too: both are anchors of the phrase
  assert.equal(seed.phoneFromMnemonic(words, ring), seed.phoneFromMnemonic(words, ring));
  assert.equal(one.b32, two.b32);
  assert.notEqual(one.b32, next.b32);
});

test("a file too large for one item crosses phone to phone in signed parts and arrives whole", { skip }, async () => {
  B.off = false;
  B.signIn();
  on(A);
  A.dir.unbindIdentity();
  A.dir.bindIdentity(A.self, A.keys);
  const body = JSON.stringify({ id: "file1", from: A.address, hops: [], envelope: { ct: "ab".repeat(110_000) } });
  await A.dir.publishDrop(A.self.edSecret, B.address, body);
  assert.equal(A.dir.deliveryState("file1").state, "phone");
  on(B);
  B.dir.unbindIdentity();
  B.dir.bindIdentity(B.self, B.keys);
  assert.deepEqual(await B.dir.pullDrops(B.address), [body]);
  assert.deepEqual(B.notes.partsWaiting(), []);
});

test("a large file for someone with no direct address is refused plainly and marked not sent", { skip }, async () => {
  on(A);
  const card = A.rollup.cardFor(B.address);
  const { direct, ...withoutDirect } = card;
  A.rollup.rememberCard({ ...withoutDirect, roll: card.roll });
  const body = JSON.stringify({ id: "file2", from: A.address, hops: [], envelope: { ct: "cd".repeat(40_000) } });
  await assert.rejects(A.dir.publishDrop(A.self.edSecret, B.address, body), /phone to phone/);
  assert.equal(A.dir.deliveryState("file2").state, "failed");
  A.rollup.rememberCard({ ...card, direct });
});

test("a message to a phone that is off waits in the outbox and goes when it is back", { skip }, async () => {
  on(A);
  B.off = true;
  const body = JSON.stringify({ id: "later1", from: A.address, hops: [], envelope: { ct: "ef" } });
  await A.dir.publishDrop(A.self.edSecret, B.address, body);
  assert.equal(A.dir.deliveryState("later1").state, "waiting");
  assert.equal(A.dir.outboxHas("later1"), true);
  B.off = false;
  await A.dir.flushOutbox(true);
  assert.equal(A.dir.deliveryState("later1").state, "phone");
  assert.equal(A.dir.outboxCount(), 0);
  on(B);
  B.dir.unbindIdentity();
  B.dir.bindIdentity(B.self, B.keys);
  assert.deepEqual(await B.dir.pullDrops(B.address), [body]);
});

test("chat mail and private-room lines read in the same pulse each reach their own reader", { skip }, async () => {
  on(A);
  const mail = JSON.stringify({ id: "mix1", from: A.address, hops: [], envelope: { ct: "01" } });
  const room = JSON.stringify({ thread: "room-7", envelope: { ct: "02" } });
  const other = JSON.stringify({ thread: "room-8", envelope: { ct: "03" } });
  await A.dir.publishDrop(A.self.edSecret, B.address, mail);
  await A.dir.publishDrop(A.self.edSecret, B.address, room);
  await A.dir.publishDrop(A.self.edSecret, B.address, other);
  assert.equal(await A.dir.publishNote(A.self.edSecret, { type: "hello", from: A.address, fromName: "Alice", to: B.address }), true);
  on(B);
  B.dir.unbindIdentity();
  B.dir.bindIdentity(B.self, B.keys);
  const [notes, drops] = await Promise.all([B.dir.pullNotes(B.address), B.dir.pullDrops(B.address)]);
  assert.equal(notes.length, 1, "the note and the drops came from one read");
  assert.deepEqual(drops, [mail]);
  assert.deepEqual(await B.dir.pullRoomDrops(B.address, "room-7"), [room]);
  assert.deepEqual(await B.dir.pullRoomDrops(B.address, "room-8"), [other]);
});

// ------------------------------------------------- the screens' own flow

test("one hello and one Yes open the chat on both phones, with each phone's keys signed by the other", { skip }, async () => {
  const people = [];
  for (const [p, server] of [[A, servers[0]], [B, servers[1]]]) {
    on(p);
    const store = await server.ssrLoadModule("/src/lib/flyingtomato/store.ts");
    const phrase = await server.ssrLoadModule("/src/lib/flyingtomato/phrase.ts");
    const crypto = await server.ssrLoadModule("/src/lib/flyingtomato/crypto.ts");
    const keyring = await server.ssrLoadModule("/src/lib/flyingtomato/keyring.ts");
    const pair = phrase.createMnemonic();
    const endpoint = crypto.identityFromPhrase(pair.phrase, pair.keyring);
    const handle = p === A ? "alicia" : "bobbie";
    const secrets = { mnemonic: pair.phrase, keyring: pair.keyring, handle, displayName: handle.toUpperCase(), vaultSalt: "s", ...endpoint, tunnelSalt: "", tunnelNonce: "", tunnelCt: "", rsaSpki: btoa("spki-" + handle) };
    p.dir.unbindIdentity();
    const mesh = await server.ssrLoadModule("/src/lib/flyingtomato/mesh.ts");
    store.useFlyingTomato.setState({ secrets, phase: "ready", relays: mesh.createMesh().relays });
    store.useFlyingTomato.getState().pulse(); // binds identity, anchors the address, opens the keyring
    people.push({ p, store, keyring, secrets, address: `${handle}@flyingtomato` });
  }
  const [a, b] = people;
  const run = async (who) => {
    on(who.p);
    who.p.dir.unbindIdentity();
    who.store.useFlyingTomato.getState().pulse();
    await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 40 && (who.p.sent.length, true); i++) await new Promise((r) => setImmediate(r));
  };
  const settle = async () => {
    for (let round = 0; round < 6; round++) {
      await run(a);
      await new Promise((r) => setTimeout(r, 300));
      await run(b);
      await new Promise((r) => setTimeout(r, 300));
    }
  };

  // alicia met bobbie's phone through an invite link: one direct swap gives both phones each other's cards
  on(a.p);
  a.p.dir.bindIdentity({ handle: "alicia", displayName: "ALICIA", phone: "5552000001", edSecret: a.secrets.edSecret, edPub: a.secrets.edPub, xPub: a.secrets.xPub, kemPub: a.secrets.kemPub }, a.secrets);
  on(b.p);
  b.p.dir.bindIdentity({ handle: "bobbie", displayName: "BOBBIE", phone: "5552000002", edSecret: b.secrets.edSecret, edPub: b.secrets.edPub, xPub: b.secrets.xPub, kemPub: b.secrets.kemPub }, b.secrets);
  on(a.p);
  await a.p.dir.exchangeCards(B.b32);

  await a.store.useFlyingTomato.getState().introduce(b.address, "BOBBIE");
  assert.match(String(a.store.useFlyingTomato.getState().notice), /delivered to BOBBIE.s phone/, String(a.store.useFlyingTomato.getState().notice) + " news=" + a.p.store.get("flyingtomato.news.v1"));
  await settle();

  on(b.p);
  const invite = b.store.useFlyingTomato.getState().invites.find((row) => row.from === a.address && !row.answer);
  assert.ok(invite, "bobbie sees alicia's hello with Yes, No and Block");
  b.store.useFlyingTomato.getState().answer(invite.id, "yes");
  await new Promise((r) => setTimeout(r, 300));
  await settle();

  on(a.p);
  assert.ok(a.store.useFlyingTomato.getState().peers.some((peer) => peer.address === b.address && peer.trusted), "alicia's chat with bobbie is open");
  assert.equal(a.keyring.standing(b.address), "mutual");
  on(b.p);
  assert.ok(b.store.useFlyingTomato.getState().peers.some((peer) => peer.address === a.address && peer.trusted), "bobbie's chat with alicia is open");
  assert.equal(b.keyring.standing(a.address), "mutual");
  const sealed = b.p.store.get("flyingtomato.keyring.v1");
  assert.ok(sealed && !sealed.includes("alicia"), "the keyring is sealed at rest");

  // and the chat carries a message both ways
  on(a.p);
  await a.store.useFlyingTomato.getState().sendDirect(b.address, "hello from alicia");
  await settle();
  on(b.p);
  const thread = b.store.useFlyingTomato.getState().threads.find((t) => t.id === a.address);
  assert.ok(thread?.messages.some((m) => m.body === "hello from alicia"), "bobbie reads it in the chat");
});

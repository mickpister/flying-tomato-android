// Finding people through contacts with no container at all (opt-in on every phone that answers).
// gina and hank are mutual contacts; hank and ivy are mutual contacts; gina and ivy have never met.
import assert from "node:assert/strict";
import test from "node:test";
import { closeAll, haveNode, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";
const people = haveNode ? [await phone("gina"), await phone("hank"), await phone("ivy"), await phone("jack")] : [];
const [G, H, I, J] = people;
const numbers = { gina: "5557000001", hank: "5557000002", ivy: "5557000003", jack: "5557000004" };

// The app asks, pauses and asks again inside findViaContacts. Here each phone's storage is switched in and out, so the
// test drives the same two asks itself and puts gina's storage back before each.
async function lookup(query) {
  on(G);
  const me = { ...G.self, direct: G.dest };
  let cards = await G.gossip.findViaContacts(query, me, 0);
  if (!cards.length) {
    await new Promise((r) => setTimeout(r, 1500));
    on(G);
    cards = await G.gossip.findViaContacts(query, me, 0);
  }
  return cards;
}

const keys = (p) => ({ edPub: p.self.edPub, xPub: p.self.xPub, kemPub: p.self.kemPub, handle: p.self.handle });

async function befriend(a, b) {
  on(a);
  await a.dir.exchangeCards(b.b32);
  const ab = a.keyring.signContact(b.address, keys(b));
  on(b);
  const ba = b.keyring.signContact(a.address, keys(a));
  assert.ok(b.keyring.acceptCertOfMe(a.address, ab));
  on(a);
  assert.ok(a.keyring.acceptCertOfMe(b.address, ba));
  assert.equal(a.keyring.standing(b.address), "mutual");
}

if (haveNode) {
  for (const p of people) {
    p.self.phone = numbers[p.name];
    on(p);
    p.signIn();
    p.keyring.bindKeyring(new Uint8Array(32).fill(p.name.length + p.name.charCodeAt(0)), { ...keys(p), edSecret: p.self.edSecret });
    p.gossip = await p.load("gossip.ts");
    p.gossip.setGossipEnabled(true);
  }
  await befriend(G, H);
  await befriend(H, I);
}

test("a private person is never passed on, and someone who is not a mutual contact is refused", { skip }, async () => {
  on(I);
  const presence = await I.load("presence.ts");
  presence.setPrivate(true);
  on(G);
  const none = await lookup("5557000003");
  assert.equal(none.length, 0);
  on(I);
  presence.setPrivate(false);

  // jack knows hank's address but is not in hank's keyring
  on(J);
  await J.dir.exchangeCards(H.b32);
  const ask = { q: { tp: "ab".repeat(32) }, from: J.self.edPub, ts: Date.now(), hops: 1, sig: "00".repeat(64) };
  on(H);
  assert.equal(H.line(`FT1 ask ${JSON.stringify(ask)}`), "FT1 refused");
});

test("a number is found through a contact of a contact, with no container, and the card checks", { skip }, async () => {
  on(G);
  const cards = await lookup("555-700-0003");
  assert.deepEqual(cards.map((c) => c.handle), ["ivy"]);
  assert.equal(cards[0].edPub, I.self.edPub);
  assert.equal(cards[0].direct, I.dest, "the card carries ivy's own address, so gina can say hello directly");
  // and by exact @name
  const byName = await lookup("@ivy");
  assert.deepEqual(byName.map((c) => c.handle), ["ivy"]);
});

test("a phone that has not turned contacts help on answers nothing", { skip }, async () => {
  on(H);
  H.gossip.setGossipEnabled(false);
  on(G);
  const none = await lookup("@ivy");
  assert.equal(none.length, 0);
  on(H);
  H.gossip.setGossipEnabled(true);
});

test("a listed record a contact saw on a container is passed on whole and checked; gina has no container", { skip }, async () => {
  const { CONTAINER } = await import("./support/phones.mjs");
  const K = await phone("kate");
  K.self.phone = "5557000005";
  on(K);
  K.signIn();
  K.seeds.addSeed(CONTAINER, "theirs");
  assert.equal((await K.rollup.publish({ ...K.self, direct: K.dest }, true)).reached, 1);
  on(H);
  H.seeds.addSeed(CONTAINER, "theirs");
  const seen = await H.rollup.find("@kate");
  assert.equal(seen.found.length, 1);
  assert.equal(H.rollup.listedRecords().length, 1, "hank keeps kate's listed record as the container gave it");
  H.seeds.removeSeed(CONTAINER);
  on(G);
  assert.deepEqual(G.seeds.homeSeeds(), []);
  const cards = await lookup("@kate");
  assert.deepEqual(cards.map((c) => [c.handle, c.edPub]), [["kate", K.self.edPub]]);
  // a record bent on the way is refused
  on(H);
  const rows = JSON.parse(H.store.get("flyingtomato.listedrecords.v1"));
  rows[0].rec.card.displayName = "Someone Else";
  H.store.set("flyingtomato.listedrecords.v1", JSON.stringify(rows));
  on(G);
  assert.equal((await G.gossip.findViaContacts("5557000005", { ...G.self, direct: G.dest }, 0)).length, 0);
});

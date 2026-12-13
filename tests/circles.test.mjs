// Circles with no container: the circle and its sealed letters reach every member's own phone over direct paths.
import assert from "node:assert/strict";
import test from "node:test";
import { closeAll, haveNode, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";

async function storePhone(name) {
  const p = await phone(name);
  on(p);
  p.st = await p.load("store.ts");
  const crypto = await p.load("crypto.ts");
  const phrase = await p.load("phrase.ts");
  const mesh = await p.load("mesh.ts");
  const pair = phrase.createMnemonic();
  const endpoint = crypto.identityFromPhrase(pair.phrase, pair.keyring);
  p.secrets = { mnemonic: pair.phrase, keyring: pair.keyring, handle: name, displayName: name.toUpperCase(), vaultSalt: "s", ...endpoint, tunnelSalt: "", tunnelNonce: "", tunnelCt: "", rsaSpki: btoa("spki-" + name) };
  p.st.useFlyingTomato.setState({ secrets: p.secrets, phase: "ready", relays: mesh.createMesh().relays });
  p.st.useFlyingTomato.getState().pulse();
  p.addr = `${name}@flyingtomato`;
  p.keys = { edPub: endpoint.edPub, xPub: endpoint.xPub, kemPub: endpoint.kemPub, handle: name };
  return p;
}

async function pulse(p) {
  on(p);
  p.st.useFlyingTomato.getState().pulse();
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 20));
}

/** What one Yes leaves behind on both phones: cards, both signatures, a trusted peer. */
async function befriend(a, b) {
  on(a);
  await a.dir.exchangeCards(b.b32);
  const ab = a.keyring.signContact(b.addr, b.keys);
  on(b);
  const ba = b.keyring.signContact(a.addr, a.keys);
  b.keyring.acceptCertOfMe(a.addr, ab);
  on(a);
  a.keyring.acceptCertOfMe(b.addr, ba);
  for (const [x, y] of [[a, b], [b, a]]) {
    on(x);
    const s = x.st.useFlyingTomato.getState();
    const peer = { address: y.addr, name: y.secrets.displayName, role: "Handset", about: "", trusted: true, xSecret: "", xPub: y.keys.xPub, kemSecret: "", kemPub: y.keys.kemPub, edPub: y.keys.edPub };
    const peers = [...s.peers.filter((row) => row.address !== y.addr), peer];
    localStorage.setItem("flyingtomato.mesh.v1", JSON.stringify({ relays: s.relays, peers }));
    x.st.useFlyingTomato.setState({ peers });
  }
}

const people = haveNode ? [await storePhone("kira"), await storePhone("liam"), await storePhone("mona")] : [];
const [K, L, M] = people;

test("a circle made on one phone opens on every member's phone and its letters cross with no container", { skip }, async () => {
  await befriend(K, L);
  await befriend(K, M);
  on(K);
  assert.deepEqual(K.seeds.homeSeeds(), []);
  K.st.useFlyingTomato.getState().createCircle("Walk", [L.addr, M.addr]);
  const circle = K.st.useFlyingTomato.getState().circles.find((c) => c.name === "Walk");
  assert.ok(circle);
  await new Promise((r) => setTimeout(r, 100));
  for (const p of [L, M]) {
    await pulse(p);
    on(p);
    const got = p.st.useFlyingTomato.getState().circles.find((c) => c.id === circle.id);
    assert.ok(got, `${p.name} has the circle`);
    assert.equal(got.epochs[0].keyHex, circle.epochs[0].keyHex, `${p.name} opened the group key from their own wrap`);
  }
  on(K);
  K.st.useFlyingTomato.getState().sendCircle(circle.id, "meet at nine");
  await new Promise((r) => setTimeout(r, 100));
  for (const p of [L, M]) {
    await pulse(p);
    on(p);
    const thread = p.st.useFlyingTomato.getState().threads.find((t) => t.id === circle.id);
    assert.ok(thread?.messages.some((m) => m.body === "meet at nine"), `${p.name} reads the letter`);
  }
});

test("a letter that claims another member as its sender is refused", { skip }, async () => {
  on(L);
  const circle = L.st.useFlyingTomato.getState().circles.find((c) => c.name === "Walk");
  const forged = { ft: "circle-letter-v1", letter: { id: "forged1", kind: "circle", thread: circle.id, from: M.addr, to: circle.id, at: Date.now(), hops: [], groupEpoch: 1, groupNonce: "00".repeat(12), groupCt: "00".repeat(32) } };
  // liam signs it, but it says mona sent it; kira refuses it
  await L.dir.publishDrop(L.secrets.edSecret, K.addr, JSON.stringify(forged));
  await pulse(K);
  on(K);
  assert.ok(!K.st.useFlyingTomato.getState().letters.some((row) => row.id === "forged1"));
});

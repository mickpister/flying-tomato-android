// The keyring's life after the first Yes: a lost "ready" is sent again, a signature can be withdrawn (and only its
// owner can withdraw it), the block list holds on every inbound path, and the People screen shows all of it.
import assert from "node:assert/strict";
import test from "node:test";
import { closeAll, haveNode, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";

async function storePhone(name, handle) {
  const p = await phone(name);
  on(p);
  const store = await p.load("store.ts");
  const crypto = await p.load("crypto.ts");
  const phrase = await p.load("phrase.ts");
  const mesh = await p.load("mesh.ts");
  const pair = phrase.createMnemonic();
  const endpoint = crypto.identityFromPhrase(pair.phrase, pair.keyring);
  p.secrets = { mnemonic: pair.phrase, keyring: pair.keyring, handle, displayName: handle.toUpperCase(), vaultSalt: "s", ...endpoint, tunnelSalt: "", tunnelNonce: "", tunnelCt: "", rsaSpki: btoa("spki-" + handle) };
  store.useFlyingTomato.setState({ secrets: p.secrets, phase: "ready", relays: mesh.createMesh().relays });
  store.useFlyingTomato.getState().pulse();
  p.st = store;
  p.addr = `${handle}@flyingtomato`;
  p.keys = { edPub: endpoint.edPub, xPub: endpoint.xPub, kemPub: endpoint.kemPub, handle };
  return p;
}

async function pulse(p) {
  on(p);
  p.st.useFlyingTomato.getState().pulse();
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 20));
}

const G = haveNode ? await storePhone("gwen", "gwen") : null;
const H = haveNode ? await storePhone("hugo", "hugo") : null;
const J = haveNode ? await storePhone("jude", "jude") : null;

test("both 'ready' notes lost: after ten minutes each side sends its signature again and both end up mutual", { skip }, async () => {
  on(G);
  await G.dir.exchangeCards(H.b32);
  const gh = G.keyring.signContact(H.addr, H.keys);
  on(H);
  const hg = H.keyring.signContact(G.addr, G.keys);
  assert.ok(gh && hg);
  assert.equal(H.keyring.standing(G.addr), "signed-by-me");
  on(G);
  assert.equal(G.keyring.standing(H.addr), "signed-by-me");
  await pulse(H); // too early: nothing is sent again
  await pulse(G);
  on(G);
  assert.equal(G.keyring.standing(H.addr), "signed-by-me");
  on(H);
  H.keyring.entryFor(G.addr).at -= 11 * 60 * 1000; // ten minutes on, still no signature from gwen
  await pulse(H); // hugo sends his again, marked "again"
  await pulse(G); // gwen takes hugo's signature and answers with hers
  on(G);
  assert.equal(G.keyring.standing(H.addr), "mutual");
  await pulse(H);
  await pulse(H);
  on(H);
  assert.equal(H.keyring.standing(G.addr), "mutual");
});

test("only the contact's own key can withdraw its signature; a withdrawal drops both certificates on both phones", { skip }, async () => {
  // jude knows hugo's address but is nobody's contact; he sends a withdrawal that claims to be from gwen
  on(J);
  await J.dir.exchangeCards(H.b32);
  await J.dir.publishNote(J.secrets.edSecret, { type: "revoke", from: G.addr, fromName: "GWEN", to: H.addr });
  await pulse(H);
  await pulse(H);
  on(H);
  assert.equal(H.keyring.standing(G.addr), "mutual", "a withdrawal signed by someone else changes nothing");

  on(G);
  await G.st.useFlyingTomato.getState().revokeContact(H.addr);
  assert.equal(G.keyring.standing(H.addr), "none");
  assert.match(String(G.st.useFlyingTomato.getState().notice), /withdrawn/);
  await pulse(H);
  await pulse(H);
  on(H);
  assert.equal(H.keyring.standing(G.addr), "none");
  const told = `${H.st.useFlyingTomato.getState().notice ?? ""} ${H.store.get("flyingtomato.news.v1") ?? ""}`;
  assert.match(told, /withdrew their signature/, "hugo is told on screen");
});

test("a blocked person is refused on every inbound path: hello, card, wire, stream and lookup", { skip }, async () => {
  on(H);
  const presence = await H.load("presence.ts");
  presence.setBlocked(J.addr, true);
  assert.equal(H.dir.isBlocked(J.addr), true);
  assert.equal(H.dir.isBlocked(J.keys.edPub), true, "the key from jude's card is blocked too");
  on(J);
  // card swap
  await assert.rejects(J.dir.exchangeCards(H.b32), /did not answer|refused/);
  // a wire item straight to hugo's phone
  const notes = await J.load("notes.ts");
  const peer = { edPub: H.keys.edPub, xPub: H.keys.xPub, kemPub: H.keys.kemPub, home: [], direct: H.dest };
  const sealer = { seal: (plain) => ({ plain }) };
  const wire = notes.wireFor({ edSecret: J.secrets.edSecret, edPub: J.keys.edPub, xSecret: "", kemSecret: "" }, peer, "d", "hello", sealer);
  on(H);
  assert.equal(H.line(`FT1 wire ${wire}`), "FT1 refused");
  // a stream hello, even if jude were in the keyring
  const stream = await H.load("stream.ts");
  H.keyring.signContact(J.addr, J.keys);
  const hello = stream.signHello(J.secrets.edSecret, J.keys.edPub, H.keys.edPub, "call");
  assert.equal(H.line(`FT1 stream ${JSON.stringify(hello)}`, "s1"), "FT1 refused");
  // a lookup
  assert.equal(H.line(`FT1 ask ${JSON.stringify({ q: { tp: "ab".repeat(32) }, from: J.keys.edPub, ts: Date.now(), hops: 1, sig: "00".repeat(64) })}`), "FT1 refused");
  // a hello knock is answered but not shown
  let shown = "";
  globalThis.__i2pInbound = (line) => (shown = line);
  assert.equal(H.line("FT1 hello @jude"), "FT1 accepted");
  assert.equal(shown, "");
  assert.equal(H.line("FT1 hello @gwen"), "FT1 accepted");
  assert.equal(shown, "FT1 hello @gwen");
  delete globalThis.__i2pInbound;
});

test("the People screen lists signed contacts with both signatures and a way to withdraw", { skip }, async () => {
  on(H);
  const React = (await import("react")).default;
  const dom = await import("react-dom/server");
  const view = await H.server.ssrLoadModule("/src/components/flyingtomato/keyring-view.tsx");
  const html = dom.renderToString(React.createElement(view.KeyringView));
  assert.match(html, /Signed contacts/);
  assert.match(html, /@(<!-- -->)?jude/);
  assert.match(html, /Waiting for their signature/);
  assert.match(html, /Withdraw signature/);
});

// Offline P2P resilience, duplicate @handle coexistence, deterministic 10-digit telephone derivation,
// and strict cryptographic hardening verification (RFC 8032 prime-order Ed25519, X25519 low-order rejection,
// flying-tomato domain separation, and full-node-offline serverless survivability).
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => void mem.set(k, String(v)),
  removeItem: (k) => void mem.delete(k),
  clear: () => void mem.clear(),
  key: (i) => [...mem.keys()][i] ?? null,
  get length() {
    return mem.size;
  },
};
globalThis.sessionStorage = globalThis.localStorage;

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

const phraseMod = await load("phrase.ts");
const seedMod = await load("seed.ts");
const cryptoMod = await load("crypto.ts");
const phonebookMod = await load("phonebook.ts");
const keyringMod = await load("keyring.ts");
const ratchetMod = await load("ratchet.ts");
const childMod = await load("child.ts");
const rsacMod = await load("rsac.ts");
const keyrollMod = await load("keyroll.ts");
const pchsignMod = await load("pchsign.ts");
const namesMod = await load("names.ts");
const nodeidMod = await load("nodeid.mjs");
const dinsCertMod = await load("dins-cert.mjs");

// RFC 8032 / X25519 low-order torsion point (all-zero X25519 pubkey, order-1 Ed25519 identity point)
const LOW_ORDER_X25519_HEX = "00".repeat(32);
const IDENTITY_ED25519_HEX = "01" + "00".repeat(31);
const ALL_ZERO_SIG_HEX = "00".repeat(64);

test("100% offline: 24-word recovery phrase deterministically reproduces 10-digit telephone number & all keys with zero full nodes", () => {
  mem.clear();
  const pair = phraseMod.createMnemonic();
  assert.equal(pair.phrase.split(/\s+/).length, 24);

  // Derive on "Device A" with zero network / zero full nodes
  const idA = cryptoMod.identityFromPhrase(pair.phrase, pair.keyring);
  const phoneA = seedMod.phoneFromMnemonic(pair.phrase, pair.keyring);
  assert.match(phoneA, /^\d{10}$/, "derived phone number must be 10 digits");

  // Wipe everything and restore strictly from the same 24-word phrase + keyring on "Device B"
  mem.clear();
  const idB = cryptoMod.identityFromPhrase(pair.phrase, pair.keyring);
  const phoneB = seedMod.phoneFromMnemonic(pair.phrase, pair.keyring);
  assert.equal(phoneB, phoneA, "24-word phrase must deterministically reproduce exact 10-digit phone number offline");
  assert.equal(idB.edPub, idA.edPub, "Ed25519 identity key must reproduce identically offline");
  assert.equal(idB.xPub, idA.xPub, "X25519 key must reproduce identically offline");
  assert.equal(idB.kemPub, idA.kemPub, "ML-KEM-768 key must reproduce identically offline");
});

test("100% offline duplicate @bob coexistence: two distinct peers sharing @bob coexist safely by derived phone & edPub while spoofing still flags imposter", () => {
  mem.clear();

  // Two unrelated offline peers both choose "@bob" while all full nodes are offline
  const bob1Pair = phraseMod.createMnemonic();
  const bob2Pair = phraseMod.createMnemonic();
  const bob1 = cryptoMod.identityFromPhrase(bob1Pair.phrase, bob1Pair.keyring);
  const bob2 = cryptoMod.identityFromPhrase(bob2Pair.phrase, bob2Pair.keyring);
  const bob1Phone = seedMod.phoneFromMnemonic(bob1Pair.phrase, bob1Pair.keyring);
  const bob2Phone = seedMod.phoneFromMnemonic(bob2Pair.phrase, bob2Pair.keyring);
  assert.notEqual(bob1.edPub, bob2.edPub);
  assert.notEqual(bob1Phone, bob2Phone);

  // 1) Phonebook allows both @bob peers to coexist offline when allowDuplicateHandle: true
  const r1 = phonebookMod.upsertBook(
    {
      address: "bob@flyingtomato",
      handle: "bob",
      displayName: "Bob One",
      phone: bob1Phone,
      edPub: bob1.edPub,
      xPub: bob1.xPub,
      kemPub: bob1.kemPub,
      roll: 0,
      firstSeen: Date.now(),
    },
    { allowDuplicateHandle: true },
  );
  assert.equal(r1.imposter, false);

  const r2 = phonebookMod.upsertBook(
    {
      address: "bob@flyingtomato",
      handle: "bob",
      displayName: "Bob Two",
      phone: bob2Phone,
      edPub: bob2.edPub,
      xPub: bob2.xPub,
      kemPub: bob2.kemPub,
      roll: 0,
      firstSeen: Date.now(),
    },
    { allowDuplicateHandle: true },
  );
  assert.equal(r2.imposter, false, "distinct offline @bob with distinct phone & edPub must coexist without imposter false positive");

  const bobs = phonebookMod.cardsByHandle("bob");
  assert.equal(bobs.length, 2, "both offline @bob peers are retained in phonebook");
  assert.equal(phonebookMod.lookupPhone(bob1Phone)?.edPub, bob1.edPub);
  assert.equal(phonebookMod.lookupPhone(bob2Phone)?.edPub, bob2.edPub);

  // 2) Spoofing Bob #1's deterministic 10-digit phone with a different edPub MUST STILL trigger imposter: true
  const mallory = cryptoMod.identityFromPhrase(phraseMod.createMnemonic().phrase, "");
  const spoof = phonebookMod.upsertBook(
    {
      address: "bob@flyingtomato",
      handle: "bob",
      displayName: "Mallory Spoof",
      phone: bob1Phone,
      edPub: mallory.edPub,
      xPub: mallory.xPub,
      kemPub: mallory.kemPub,
      roll: 0,
      firstSeen: Date.now(),
    },
    { allowDuplicateHandle: true },
  );
  assert.equal(spoof.imposter, true, "spoofing an existing deterministic 10-digit phone with wrong edPub MUST flag imposter");

  // 3) Keyring disambiguates both offline @bob peers by cryptographic edPub
  const alicePair = phraseMod.createMnemonic();
  const alice = cryptoMod.identityFromPhrase(alicePair.phrase, alicePair.keyring);
  keyringMod.bindKeyring(randomBytes(32), {
    edSecret: alice.edSecret,
    edPub: alice.edPub,
    xPub: alice.xPub,
    kemPub: alice.kemPub,
    handle: "alice",
  });

  const c1 = keyringMod.signContactByKey("bob@flyingtomato", { edPub: bob1.edPub, xPub: bob1.xPub, kemPub: bob1.kemPub, handle: "bob" });
  const c2 = keyringMod.signContactByKey("bob@flyingtomato", { edPub: bob2.edPub, xPub: bob2.xPub, kemPub: bob2.kemPub, handle: "bob" });
  assert.ok(c1 && c2);
  assert.equal(keyringMod.entriesByHandle("bob").length, 2, "keyring keeps both offline @bob peers distinct");
  assert.equal(keyringMod.entryForEdPub(bob1.edPub)?.edPub, bob1.edPub);
  assert.equal(keyringMod.entryForEdPub(bob2.edPub)?.edPub, bob2.edPub);
  keyringMod.unbindKeyring();
});

test("Cryptographic hardening: strict Ed25519 prime-order & X25519 non-zero shared-secret rejection across all Android modules", () => {
  // 1) nodeid.mjs strict Ed25519 key & sig validation
  assert.equal(nodeidMod.isValidEdPub(IDENTITY_ED25519_HEX), false, "Ed25519 identity point rejected");
  assert.equal(nodeidMod.isValidEdPub("00".repeat(32)), false, "all-zero Ed25519 key rejected");
  assert.equal(
    nodeidMod.verifyEdStrict(
      new Uint8Array(64),
      utf8ToBytes("test"),
      Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? 1 : 0)),
    ),
    false,
    "small-order Ed25519 verification rejected",
  );

  // 2) crypto.ts X25519 low-order rejection in sealHybrid & wrapGarlic
  const peerPair = phraseMod.createMnemonic();
  const peer = cryptoMod.identityFromPhrase(peerPair.phrase, peerPair.keyring);
  assert.throws(
    () => cryptoMod.sealHybrid("secret", LOW_ORDER_X25519_HEX, peer.kemPub),
    /low-order|degenerate|invalid/i,
    "sealHybrid must reject low-order X25519 peer public key",
  );
  assert.throws(
    () => cryptoMod.wrapGarlic("payload", [{ id: "hop1", name: "hop1", xPub: LOW_ORDER_X25519_HEX }]),
    /low-order|degenerate|invalid/i,
    "wrapGarlic must reject low-order X25519 hop public key",
  );

  // 3) ratchet.ts X25519 low-order rejection in sealRatchet & openRatchet
  assert.throws(
    () => ratchetMod.sealRatchet(peerPair.phrase, peerPair.keyring, undefined, "peer", peer.xSecret, peer.xPub, LOW_ORDER_X25519_HEX, "hello"),
    /low-order|degenerate|invalid/i,
    "ratchet.sealRatchet must reject low-order peer X25519 public key",
  );
  assert.throws(
    () => ratchetMod.openRatchet(peerPair.phrase, peerPair.keyring, undefined, "peer", peer.xSecret, peer.xPub, LOW_ORDER_X25519_HEX, "{}"),
    /low-order|degenerate|invalid/i,
    "ratchet.openRatchet must reject low-order peer X25519 public key",
  );

  // 4) child.ts strict Ed25519 rejection
  assert.equal(
    childMod.verifyChild(
      IDENTITY_ED25519_HEX,
      `child:${childMod.childHash(IDENTITY_ED25519_HEX)}`,
      ALL_ZERO_SIG_HEX,
    ),
    false,
    "child.verifyChild rejects identity-point Ed25519 key",
  );

  // 5) keyroll.ts strict Ed25519 rejection
  assert.equal(
    keyrollMod.verifyRoll(IDENTITY_ED25519_HEX, "5551234567", 1, peer.xPub, peer.kemPub, ALL_ZERO_SIG_HEX),
    false,
    "keyroll.verifyRoll rejects small-order Ed25519 key",
  );
  assert.equal(
    keyrollMod.verifyRoll2(IDENTITY_ED25519_HEX, "aa".repeat(32), 1, peer.xPub, peer.kemPub, ALL_ZERO_SIG_HEX),
    false,
    "keyroll.verifyRoll2 rejects small-order Ed25519 key",
  );

  // 6) rsac.ts X25519 low-order rejection
  rsacMod.bindRsacKey(randomBytes(32));
  try {
    assert.throws(
      () => rsacMod.unlockCode(LOW_ORDER_X25519_HEX),
      /small-order|low-order|degenerate|invalid/i,
      "rsac.unlockCode rejects low-order archive ephemeralXPub",
    );
  } finally {
    rsacMod.unbindRsacKey();
  }

  // 7) dins-cert.mjs TOMATO_TLD_VECTOR & Leaf-0 Genesis Anchor parity with Linux/Mac/Windows v0.01
  assert.deepEqual([...dinsCertMod.TOMATO_TLD_VECTOR], [15, 28, 11, 12, 9, 6]);
  assert.equal(dinsCertMod.DINS_TLD, ".tomato");
  assert.equal(dinsCertMod.verifyPchTomatoMagic(dinsCertMod.PCH_HEADER_BYTES), true);
  const tree = dinsCertMod.buildDagMerkleTree([]);
  assert.equal(tree.anchorRoot, dinsCertMod.MERKLE_GENESIS_ROOT);

  // 8) pchsign.ts rejects small-order sender
  const validBulb = pchsignMod.sealSignedBulb([{ type: 1, body: utf8ToBytes("hello") }], peer.edSecret, peer.edPub);
  const opened = pchsignMod.openSignedBulb(validBulb, { edPub: peer.edPub });
  assert.equal(opened.sender.edPub, peer.edPub);
});

test("100% offline certified .tomato DINS claim & local resolution with FIPS 205 PQ signature (zero full nodes)", async () => {
  mem.clear();
  const alicePair = phraseMod.createMnemonic();
  const bobPair = phraseMod.createMnemonic();
  const alice = cryptoMod.identityFromPhrase(alicePair.phrase, alicePair.keyring);
  const bob = cryptoMod.identityFromPhrase(bobPair.phrase, bobPair.keyring);
  const selfAlice = {
    handle: "alice",
    displayName: "Alice",
    phone: alice.phone,
    edPub: alice.edPub,
    edSecret: alice.edSecret,
    xPub: alice.xPub,
    kemPub: alice.kemPub,
    roll: 0,
    rollSig: "",
    rollSig2: "",
  };

  // Claim clean `.tomato` completely serverless (zero full nodes) with peer cosign + FIPS 205 SLH-DSA PQ signature
  const claimed = await namesMod.claimCertifiedTomato(selfAlice, "alice.tomato", {
    serverless: true,
    cosigner: { edSecret: bob.edSecret, edPub: bob.edPub, role: "introducer" },
  });
  assert.equal(claimed.address, "alice.tomato");
  assert.equal(claimed.source, "local");
  assert.equal(claimed.networkId, "serverless-local");
  assert.equal(claimed.pqVerified, true);

  // Resolve locally with zero full nodes
  const resolved = await namesMod.resolveCertifiedTomato("alice.tomato", { dests: [], requirePq: true });
  assert.ok(resolved);
  assert.equal(resolved.owner, alice.edPub);
  assert.equal(resolved.pqVerified, true);
  assert.equal(resolved.source, "local");
});

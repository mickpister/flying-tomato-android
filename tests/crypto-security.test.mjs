// Security & cryptographic hardening unit tests (Squad A: ROLE-04..08).
// Covers Double Ratchet simultaneous init & atomic AEAD, SeedCert trust enforcement,
// fault.ts DLP scrubbing & zero-PII metrics ring buffer, zkroll unlinkability & zk.mjs parity,
// Argon2id vault KDF bounds, media frame AAD, phrase entropy mixing, and store.ts session/vault hygiene.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const test2Zk = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR, "zk.mjs")
  : fs.existsSync(path.resolve(root, "../flying-tomato-full-node/zk.mjs"))
    ? path.resolve(root, "../flying-tomato-full-node/zk.mjs")
    : path.resolve(root, "../tomato-test-2/zk.mjs");

// Minimal in-memory localStorage for Node execution.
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

const cryptoMod = await load("crypto.ts");
const phraseMod = await load("phrase.ts");
const ratchetMod = await load("ratchet.ts");
const seedCertMod = await load("seed-cert.ts");
const zkrollMod = await load("zkroll.ts");
const faultMod = await load("fault.ts");
const vaultMod = await load("vault.ts");
const pinMod = await load("pin.ts");
const presenceMod = await load("presence.ts");
const keyrollMod = await load("keyroll.ts");
const storeMod = await load("store.ts");

// ---------------------------------------------------------------------------
// 1. Double Ratchet: simultaneous initiation & atomic AEAD failure handling
// ---------------------------------------------------------------------------

test("Double Ratchet: simultaneous initiation succeeds regardless of pubkey ordering and continues multi-turn", () => {
  // Run across both pubkey orderings (A < B and A > B) so tie-breaker is exercised both ways.
  const alicePhrase = phraseMod.createMnemonic();
  const bobPhrase = phraseMod.createMnemonic();

  const pair1 = x25519.keygen();
  const pair2 = x25519.keygen();
  const pub1 = bytesToHex(pair1.publicKey);
  const pub2 = bytesToHex(pair2.publicKey);
  const sec1 = bytesToHex(pair1.secretKey);
  const sec2 = bytesToHex(pair2.secretKey);

  const cases = [
    { name: "Alice < Bob", aSec: pub1 < pub2 ? sec1 : sec2, aPub: pub1 < pub2 ? pub1 : pub2, bSec: pub1 < pub2 ? sec2 : sec1, bPub: pub1 < pub2 ? pub2 : pub1 },
    { name: "Alice > Bob", aSec: pub1 > pub2 ? sec1 : sec2, aPub: pub1 > pub2 ? pub1 : pub2, bSec: pub1 > pub2 ? sec2 : sec1, bPub: pub1 > pub2 ? pub2 : pub1 },
  ];

  for (const c of cases) {
    let aBlob = undefined;
    let bBlob = undefined;

    // BOTH Alice and Bob send two concurrent messages BEFORE either has received anything!
    const a1 = ratchetMod.sealRatchet(alicePhrase.phrase, alicePhrase.keyring, aBlob, "bob", c.aSec, c.aPub, c.bPub, "A1 hello");
    aBlob = a1.blob;
    const a2 = ratchetMod.sealRatchet(alicePhrase.phrase, alicePhrase.keyring, aBlob, "bob", c.aSec, c.aPub, c.bPub, "A2 concurrent");
    aBlob = a2.blob;

    const b1 = ratchetMod.sealRatchet(bobPhrase.phrase, bobPhrase.keyring, bBlob, "alice", c.bSec, c.bPub, c.aPub, "B1 hello");
    bBlob = b1.blob;
    const b2 = ratchetMod.sealRatchet(bobPhrase.phrase, bobPhrase.keyring, bBlob, "alice", c.bSec, c.bPub, c.aPub, "B2 concurrent");
    bBlob = b2.blob;

    // Now Bob receives A1 (out of order: A2 first, then A1!)
    const rA2 = ratchetMod.openRatchet(bobPhrase.phrase, bobPhrase.keyring, bBlob, "alice", c.bSec, c.bPub, c.aPub, a2.payload);
    bBlob = rA2.blob;
    assert.equal(rA2.text, "A2 concurrent", `${c.name}: Bob opens A2`);

    const rA1 = ratchetMod.openRatchet(bobPhrase.phrase, bobPhrase.keyring, bBlob, "alice", c.bSec, c.bPub, c.aPub, a1.payload);
    bBlob = rA1.blob;
    assert.equal(rA1.text, "A1 hello", `${c.name}: Bob opens skipped A1`);

    // And Alice receives B1 and B2
    const rB1 = ratchetMod.openRatchet(alicePhrase.phrase, alicePhrase.keyring, aBlob, "bob", c.aSec, c.aPub, c.bPub, b1.payload);
    aBlob = rB1.blob;
    assert.equal(rB1.text, "B1 hello", `${c.name}: Alice opens B1`);

    const rB2 = ratchetMod.openRatchet(alicePhrase.phrase, alicePhrase.keyring, aBlob, "bob", c.aSec, c.aPub, c.bPub, b2.payload);
    aBlob = rB2.blob;
    assert.equal(rB2.text, "B2 concurrent", `${c.name}: Alice opens B2`);

    // Subsequent multi-turn DH ratcheting back and forth
    const b3 = ratchetMod.sealRatchet(bobPhrase.phrase, bobPhrase.keyring, bBlob, "alice", c.bSec, c.bPub, c.aPub, "B3 after ratchet");
    bBlob = b3.blob;
    const rB3 = ratchetMod.openRatchet(alicePhrase.phrase, alicePhrase.keyring, aBlob, "bob", c.aSec, c.aPub, c.bPub, b3.payload);
    aBlob = rB3.blob;
    assert.equal(rB3.text, "B3 after ratchet", `${c.name}: Alice opens B3`);

    const a3 = ratchetMod.sealRatchet(alicePhrase.phrase, alicePhrase.keyring, aBlob, "bob", c.aSec, c.aPub, c.bPub, "A3 after ratchet");
    aBlob = a3.blob;
    const rA3 = ratchetMod.openRatchet(bobPhrase.phrase, bobPhrase.keyring, bBlob, "alice", c.bSec, c.bPub, c.aPub, a3.payload);
    bBlob = rA3.blob;
    assert.equal(rA3.text, "A3 after ratchet", `${c.name}: Bob opens A3`);
  }
});

test("Double Ratchet: failed AEAD decryption does not mutate or corrupt persisted ratchet state", () => {
  const aPhrase = phraseMod.createMnemonic();
  const bPhrase = phraseMod.createMnemonic();
  const aKey = x25519.keygen();
  const bKey = x25519.keygen();
  const aSec = bytesToHex(aKey.secretKey);
  const aPub = bytesToHex(aKey.publicKey);
  const bSec = bytesToHex(bKey.secretKey);
  const bPub = bytesToHex(bKey.publicKey);

  const m1 = ratchetMod.sealRatchet(aPhrase.phrase, aPhrase.keyring, undefined, "bob", aSec, aPub, bPub, "first legitimate");
  const m2 = ratchetMod.sealRatchet(aPhrase.phrase, aPhrase.keyring, m1.blob, "bob", aSec, aPub, bPub, "second legitimate");

  // Bob opens m1 cleanly
  const r1 = ratchetMod.openRatchet(bPhrase.phrase, bPhrase.keyring, undefined, "alice", bSec, bPub, aPub, m1.payload);
  assert.equal(r1.text, "first legitimate");
  const savedBlobBeforeAttack = r1.blob;

  // Attacker tampers with ciphertext of m2 and also crafts a forged DH-ratchet packet
  const rawPacket = JSON.parse(new TextDecoder().decode(cryptoMod.b64ToBytes(m2.payload.slice(4))));
  const tamperedCt = { ...rawPacket, ct: (rawPacket.ct.slice(0, 2) === "ff" ? "00" : "ff") + rawPacket.ct.slice(2) };
  const tamperedPayload = `dr1:${cryptoMod.bytesToB64(utf8ToBytes(JSON.stringify(tamperedCt)))}`;

  const forgedDh = bytesToHex(x25519.keygen().publicKey);
  const forgedPacket = { ...rawPacket, dh: forgedDh, pn: 5, n: 10 };
  const forgedPayload = `dr1:${cryptoMod.bytesToB64(utf8ToBytes(JSON.stringify(forgedPacket)))}`;

  assert.throws(() => ratchetMod.openRatchet(bPhrase.phrase, bPhrase.keyring, savedBlobBeforeAttack, "alice", bSec, bPub, aPub, tamperedPayload));
  assert.throws(() => ratchetMod.openRatchet(bPhrase.phrase, bPhrase.keyring, savedBlobBeforeAttack, "alice", bSec, bPub, aPub, forgedPayload));

  // Legitimate m2 still decrypts cleanly using the unchanged blob
  const r2 = ratchetMod.openRatchet(bPhrase.phrase, bPhrase.keyring, savedBlobBeforeAttack, "alice", bSec, bPub, aPub, m2.payload);
  assert.equal(r2.text, "second legitimate");
});

// ---------------------------------------------------------------------------
// 2. SeedCert: self-signed trust bypass eliminated
// ---------------------------------------------------------------------------

test("SeedCert: self-signed arbitrary certificate is rejected; trusted node certificate is accepted", () => {
  mem.clear();
  const dest = "A".repeat(140);
  const makeCert = (handle, keypair, exp = Date.now() + 3600_000) => {
    const nodePub = bytesToHex(keypair.publicKey);
    const msg = utf8ToBytes(`flying-tomato-seed-v1|${handle}|${nodePub}|${dest}|${exp}`);
    const sig = bytesToHex(ed25519.sign(msg, keypair.secretKey));
    return { v: 1, role: "seed", handle, nodePub, dest, exp, sig };
  };

  // Self-signed attacker keypair (never trusted)
  const attacker = ed25519.keygen();
  const selfSigned = makeCert("alice", attacker);

  assert.equal(seedCertMod.readTrustedSeedPubs().length, 0);
  assert.equal(seedCertMod.seedCertValid(selfSigned, "alice"), false, "untrusted self-signed cert must be rejected");
  assert.throws(() => seedCertMod.writeSeedCert(selfSigned, "alice"), /does not check/);

  // Even if stuffed directly into localStorage, seedExempt must reject it
  localStorage.setItem("flying-tomato.seed-cert.v1", JSON.stringify(selfSigned));
  assert.equal(seedCertMod.seedExempt("alice"), false, "stored untrusted cert must not grant fee exemption");

  // Trusted node keypair
  const trustedNode = ed25519.keygen();
  const trustedPub = bytesToHex(trustedNode.publicKey);
  seedCertMod.trustSeedNode(trustedPub);
  assert.deepEqual(seedCertMod.readTrustedSeedPubs(), [trustedPub]);

  // Self-signed cert still rejected even after another node is trusted
  assert.equal(seedCertMod.seedCertValid(selfSigned, "alice"), false);
  assert.equal(seedCertMod.seedExempt("alice"), false);

  // Legitimate cert signed by trusted node succeeds
  const validCert = makeCert("alice", trustedNode);
  assert.equal(seedCertMod.seedCertValid(validCert, "alice"), true);
  seedCertMod.writeSeedCert(validCert, "alice");
  assert.equal(seedCertMod.seedExempt("alice"), true);
  assert.equal(seedCertMod.seedExempt("bob"), false, "handle mismatch must be rejected");
  assert.equal(seedCertMod.seedCertValid(validCert, "alice", []), false, "explicit empty trustedPubs must reject");
});

// ---------------------------------------------------------------------------
// 3. fault.ts: DLP scrubbing & zero-PII diagnostic ring buffer
// ---------------------------------------------------------------------------

test("fault.ts: clip() and recordFault() redact prefixed mnemonics, wallet markers, hex keys, and addresses", () => {
  mem.clear();
  const pair = phraseMod.createMnemonic();
  const prefixedMnemonic = `Error: Vault open failed for phrase: ${pair.phrase} (retry=1)`;

  assert.equal(faultMod.clip(prefixedMnemonic), "[withheld]");
  assert.equal(faultMod.clip("Crash dumping -----FLYINGTOMATO-WALLET-DAT----- header"), "[withheld]");
  assert.equal(faultMod.clip("Crash dumping FLYING-TOMATO-WALLET-DAT blob"), "[withheld]");

  const hexSecret = "ab".repeat(32);
  const ethAddr = "0x1234567890abcdef1234567890abcdef12345678";
  const btcAddr = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
  const scrubbed = faultMod.clip(`Failed signing key=${hexSecret} eth=${ethAddr} btc=${btcAddr}`);
  assert.ok(!scrubbed.includes(hexSecret), "64+ hex secret must be redacted");
  assert.ok(!scrubbed.includes(ethAddr), "0x address must be redacted");
  assert.ok(!scrubbed.includes(btcAddr), "bc1q address must be redacted");
  assert.ok(scrubbed.includes("[hex-redacted]") && scrubbed.includes("[addr-redacted]"));

  // recordFault must NOT persist withheld mnemonic or wallet marker errors
  faultMod.recordFault("vault", new Error(prefixedMnemonic));
  faultMod.recordFault("wallet", new Error("Failed reading FLYINGTOMATO-WALLET-DAT"));
  assert.equal(localStorage.getItem("flyingtomato.error.log.v1"), null);

  // Normal sanitized error IS recorded without secrets
  faultMod.recordFault("net", new Error(`Timeout talking to ${ethAddr}`));
  const log = faultMod.faultText();
  assert.ok(log.includes("Timeout talking to [addr-redacted]"));
  assert.ok(!log.includes(ethAddr));
});

test("fault.ts: zero-PII diagnostic ring buffer caps at 500 entries and scrubs inputs", () => {
  mem.clear();
  faultMod.clearMetrics();
  assert.deepEqual(faultMod.readMetrics(), []);

  const pair = phraseMod.createMnemonic();
  faultMod.recordMetric("crypto", "vault_open", "ok", 12.345, {
    note: `leaked ${pair.phrase}`,
    secret: "cd".repeat(32),
    attempts: 1,
    ok: true,
  });
  const first = faultMod.readMetrics();
  assert.equal(first.length, 1);
  assert.equal(first[0].durationMs, 12.35);
  assert.equal(first[0].metrics.note, "[withheld]");
  assert.equal(first[0].metrics.secret, "[hex-redacted]");
  assert.equal(first[0].metrics.attempts, 1);
  assert.equal(first[0].metrics.ok, true);

  // Fill past 500 to verify ring buffer cap
  for (let i = 0; i < 520; i++) {
    faultMod.recordMetric("ratchet", `evt_${i}`, "ok", i);
  }
  const all = faultMod.readMetrics();
  assert.equal(all.length, 500);
  assert.equal(all[0].eventCode, "evt_20");
  assert.equal(all[499].eventCode, "evt_519");

  faultMod.clearMetrics();
  assert.deepEqual(faultMod.readMetrics(), []);
});

// ---------------------------------------------------------------------------
// 4. zkroll.ts: randomized 141B/65B unlinkable commitments & zk.mjs parity
// ---------------------------------------------------------------------------

test("zkroll.ts: commitments are 141B/65B, unlinkable across calls, and verify with both zkroll and tomato-test-2/zk.mjs", async () => {
  const secret = randomBytes(32);
  const c1 = zkrollMod.commit("5551234567", "alice", secret);
  const c2 = zkrollMod.commit("5551234567", "alice", secret);

  assert.equal(c1.length, 282, "commitment must remain strictly 141 bytes (282 hex)");
  assert.equal(c2.length, 282, "commitment must remain strictly 141 bytes (282 hex)");
  assert.notEqual(c1, c2, "repeated commitments must be unlinkable");
  assert.notEqual(c1.slice(0, 66), c2.slice(0, 66), "curve point C must also be randomized/unlinkable");
  assert.notEqual(c1.slice(66, 90), c2.slice(66, 90), "12-byte GCM nonce must be randomized");

  const p1 = zkrollMod.prove(secret, c1, "order|1");
  const p2 = zkrollMod.prove(secret, c2, "order|2");
  assert.equal(p1.length, 130, "proof must remain strictly 65 bytes (130 hex)");
  assert.equal(p2.length, 130, "proof must remain strictly 65 bytes (130 hex)");

  assert.equal(zkrollMod.verify(c1, "order|1", p1), true);
  assert.equal(zkrollMod.verify(c2, "order|2", p2), true);
  assert.equal(zkrollMod.verify(c1, "order|2", p1), false, "proof must remain context-bound");
  assert.equal(zkrollMod.verify(c2, "order|1", p1), false, "proof must remain commitment-bound");

  if (fs.existsSync(test2Zk)) {
    const { verifyProof, COMMITMENT_BYTES, PROOF_BYTES } = await import(test2Zk);
    assert.equal(COMMITMENT_BYTES, 141);
    assert.equal(PROOF_BYTES, 65);
    assert.equal(verifyProof(c1, "order|1", p1), true, "tomato-test-2/zk.mjs must verify c1/p1");
    assert.equal(verifyProof(c2, "order|2", p2), true, "tomato-test-2/zk.mjs must verify c2/p2");
    assert.equal(verifyProof(c1, "wrong-ctx", p1), false);
  }
});

// ---------------------------------------------------------------------------
// 5. crypto.ts & phrase.ts: Argon2id KDF bounds, media frame AAD, entropy mixing
// ---------------------------------------------------------------------------

test("crypto.ts: openVault() rejects out-of-bounds Argon2id t/m/p parameters immediately", async () => {
  const pair = phraseMod.createMnemonic();
  const baseVault = {
    v: 1,
    kdf: "argon2id",
    t: 2,
    m: 16384,
    p: 1,
    salt: "11".repeat(16),
    nonce: "22".repeat(12),
    ct: "33".repeat(32),
  };

  const badParams = [
    { t: 0 },
    { t: 17 },
    { t: 999999 },
    { m: 512 },
    { m: 131072 },
    { m: 99999999 },
    { p: 0 },
    { p: 5 },
    { t: 1.5 },
    { kdf: "pbkdf2" },
  ];
  for (const patch of badParams) {
    await assert.rejects(
      cryptoMod.openVault(pair.phrase, pair.keyring, { ...baseVault, ...patch }),
      /invalid KDF parameters/i,
      `must reject tampered KDF patch ${JSON.stringify(patch)}`,
    );
  }
});

test("crypto.ts: sealFrame/openFrame binds seq as AAD and rejects tampered seq while supporting legacy frames", () => {
  const session = cryptoMod.openMediaSession();
  const pcm = utf8ToBytes("voice-pcm-sample-001");
  const frame = cryptoMod.sealFrame(session, pcm);
  assert.equal(frame.seq, 0);

  // Valid frame opens cleanly
  assert.deepEqual(cryptoMod.openFrame(session, frame), pcm);

  // Tampered sequence number fails GCM verification
  assert.throws(() => cryptoMod.openFrame(session, { ...frame, seq: 1 }));
  // Stripped sequence number fails GCM verification
  assert.throws(() => cryptoMod.openFrame(session, { nonce: frame.nonce, ct: frame.ct }));

  // Backwards-compatible legacy frame (sealed without AAD) still opens
  const legacy = cryptoMod.sealAes(session.key, pcm);
  assert.deepEqual(cryptoMod.openFrame(session, { seq: 0, nonce: legacy.nonce, ct: legacy.ct }), pcm);
  assert.deepEqual(cryptoMod.openFrame(session, legacy), pcm);
  cryptoMod.destroyMediaSession(session);
});

test("phrase.ts: createMnemonic(pool) always mixes fresh OS CSPRNG entropy with caller pool", () => {
  const lowEntropyPool = new Uint8Array(32).fill(0);
  const p1 = phraseMod.createMnemonic(lowEntropyPool);
  const p2 = phraseMod.createMnemonic(lowEntropyPool);
  assert.notEqual(p1.phrase, p2.phrase, "identical low-entropy pools must still yield distinct random mnemonics");
  assert.equal(phraseMod.mnemonicState(p1.phrase, p1.keyring), "ok");
  assert.equal(phraseMod.mnemonicState(p2.phrase, p2.keyring), "ok");
});

// ---------------------------------------------------------------------------
// 6. store.ts: no pinHold bypass, holdPhrase lifecycle, discard cleanup,
//    rotateDevice preserves edPub + increments roll + clears stale PinBox,
//    DIR_KEY encrypts letter.plain & circle keys at rest, forged drop guard
// ---------------------------------------------------------------------------

test("store.ts: no pinHold in source, unlockBio rejects missing key, holdPhrase/forgetPin/rotateDevice/discard/at-rest encryption", async () => {
  const storeSource = fs.readFileSync(path.join(root, "src/lib/flyingtomato/store.ts"), "utf8");
  assert.ok(!/\bpinHold\b/.test(storeSource), "pinHold must be completely removed from store.ts");

  mem.clear();
  let nativeLockKey = null;
  let clearLockKeyCalled = 0;
  globalThis.Tomato = {
    saveLockKey: (hex) => {
      nativeLockKey = hex;
    },
    clearLockKey: () => {
      clearLockKeyCalled += 1;
      nativeLockKey = null;
    },
  };

  const s = () => storeMod.useFlyingTomato.getState();
  const pair = phraseMod.createMnemonic();
  const tunnel = "correct-horse-99";
  await s().establish(
    { mnemonic: pair.phrase, keyring: pair.keyring, tunnel, handle: "secuser", displayName: "Sec User" },
    () => {},
  );

  // holdPhrase active while unlocked
  assert.equal(vaultMod.phraseMaterial(pair.phrase), true);

  const initialSecrets = s().secrets;
  assert.ok(initialSecrets);
  const originalEdPub = initialSecrets.edPub;
  const originalEdSecret = initialSecrets.edSecret;
  const originalXPub = initialSecrets.xPub;
  const originalKemPub = initialSecrets.kemPub;

  // Create a circle and verify epoch keyHex is NOT stored in plaintext in DIR_KEY
  const peerKeys = cryptoMod.generateAgreement();
  const friendPeer = {
    address: "friend@flyingtomato",
    name: "Friend",
    role: "Handset",
    about: "",
    trusted: true,
    xSecret: "",
    xPub: peerKeys.xPub,
    kemSecret: "",
    kemPub: peerKeys.kemPub,
    edPub: peerKeys.edPub,
  };
  storeMod.useFlyingTomato.setState({ peers: [...s().peers, friendPeer] });
  s().createCircle("Secret Circle", [friendPeer.address]);
  const circle = s().circles.find((c) => c.name === "Secret Circle");
  assert.ok(circle);
  const plainCircleKey = circle.epochs[0].keyHex;
  assert.match(plainCircleKey, /^[0-9a-f]{64}$/);
  const rawDirAfterCircle = localStorage.getItem("flyingtomato.dir.v1") || "";
  assert.ok(!rawDirAfterCircle.includes(plainCircleKey), "circle epoch keyHex must be encrypted at rest in DIR_KEY");

  // Guard against forged unsigned non-dr1 direct drop injected into mailbox
  const forgedEnv = cryptoMod.sealHybrid("FORGED PLAINTEXT DROP", initialSecrets.xPub, initialSecrets.kemPub);
  presenceMod.postDrop({
    id: "forged-drop-1",
    from: friendPeer.address,
    to: "secuser@flyingtomato",
    at: Date.now(),
    hops: [],
    envelope: forgedEnv,
  });
  s().refresh();
  assert.ok(
    !s().letters.some((l) => l.id === "forged-drop-1"),
    "unauthenticated non-dr1 forged direct drop must be rejected by absorbMailbox",
  );

  // Set PIN, pinLock, verify unlockBio() with NO key fails (no pinHold bypass!), and holdPhrase cleared
  await s().setPin("123456", "screen-pass-99");
  assert.equal(pinMod.hasPinBox(), true);
  assert.ok(nativeLockKey);

  s().pinLock();
  assert.equal(s().phase, "pin");
  assert.equal(s().secrets, null);
  assert.equal(s().circles.length, 0, "decrypted circles cleared from memory while locked");
  assert.equal(vaultMod.phraseMaterial(pair.phrase.slice(0, 10)), false);

  // Attempt biometric unlock with no keyHex -> MUST stay locked!
  s().unlockBio();
  assert.equal(s().phase, "pin", "unlockBio without keyHex must NOT bypass lock");
  assert.equal(s().secrets, null);

  // Unlock with valid biometric keyHex -> restores session and decrypts circle keyHex transparently
  s().unlockBio(nativeLockKey);
  assert.equal(s().phase, "ready");
  assert.equal(s().circles[0].epochs[0].keyHex, plainCircleKey, "circle keyHex decrypted cleanly after unlockBio");

  // rotateDevice: preserves edPub/edSecret, rotates xPub/kemPub, increments roll to 2, invalidates stale PinBox
  await s().rotateDevice(tunnel, "Phone Two");
  const rotated = s().secrets;
  assert.ok(rotated);
  assert.equal(rotated.edPub, originalEdPub, "rotateDevice MUST preserve edPub");
  assert.equal(rotated.edSecret, originalEdSecret, "rotateDevice MUST preserve edSecret");
  assert.notEqual(rotated.xPub, originalXPub, "rotateDevice MUST rotate xPub");
  assert.notEqual(rotated.kemPub, originalKemPub, "rotateDevice MUST rotate kemPub");
  assert.equal(pinMod.hasPinBox(), false, "rotateDevice MUST invalidate stale PinBox");
  assert.ok(clearLockKeyCalled >= 1, "rotateDevice clears stale native lock key");
  const dirAfterRotate = JSON.parse(localStorage.getItem("flyingtomato.dir.v1"));
  assert.equal(dirAfterRotate.roll, 2, "roll counter must increment monotonically to 2");

  // Announcement has valid roll=2 signature under preserved edPub
  const card = presenceMod.readAnnouncements().find((c) => c.address === "secuser@flyingtomato");
  assert.ok(card);
  assert.equal(card.roll, 2);
  assert.equal(card.edPub, originalEdPub);
  assert.equal(card.xPub, rotated.xPub);
  assert.equal(keyrollMod.verifyRoll(card.edPub, card.phone, card.roll, card.xPub, card.kemPub, card.rollSig), true);

  // forgetPin clears PIN box and transitions to "locked" (24-word recovery gate)
  await s().setPin("654321", "screen-pass-2");
  assert.equal(pinMod.hasPinBox(), true);
  s().pinLock();
  assert.equal(s().phase, "pin");
  s().forgetPin();
  assert.equal(s().phase, "locked");
  assert.equal(pinMod.hasPinBox(), false);

  // Unseal back with 24 words after rotation -> loads rotated keys!
  await s().unseal(pair.phrase, pair.keyring, () => {});
  assert.equal(s().phase, "ready");
  assert.equal(s().secrets.edPub, originalEdPub);
  assert.equal(s().secrets.xPub, rotated.xPub);

  // Populate extra keys that discard() MUST remove
  localStorage.setItem("flyingtomato.pin.box.v2", JSON.stringify({ v: 3 }));
  localStorage.setItem("tomato.device", "anchor-hash");
  localStorage.setItem("flyingtomato.phonebook.v1", "[]");
  localStorage.setItem("flyingtomato.names.v1", "[]");
  localStorage.setItem("flyingtomato.sentnotes.v1", "[]");
  localStorage.setItem("flyingtomato.error.log.v1", "[]");

  s().discard();
  assert.equal(s().phase, "locked");
  assert.equal(s().hasVault, false);
  for (const key of [
    "flyingtomato.vault.v1",
    "flyingtomato.dir.v1",
    "flyingtomato.pin.box.v2",
    "tomato.device",
    "flyingtomato.phonebook.v1",
    "flyingtomato.names.v1",
    "flyingtomato.sentnotes.v1",
    "flyingtomato.error.log.v1",
  ]) {
    assert.equal(localStorage.getItem(key), null, `discard() must delete ${key}`);
  }
  delete globalThis.Tomato;
});

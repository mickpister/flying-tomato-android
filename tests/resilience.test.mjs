// Backups, restore and identity anchors: what the phrase alone, a container alone, and both together can do.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { CONTAINER, closeAll, container, data, haveNode, on, phone, phones } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";
const A = haveNode ? await phone("alice") : null;

const ringKey = new Uint8Array(32).fill(7);
const phraseKey = new Uint8Array(32).fill(9);
const otherPhraseKey = new Uint8Array(32).fill(10);
const friend = { edPub: bytesToHex(ed25519.getPublicKey(new Uint8Array(32).fill(0xab))), xPub: "cd".repeat(32), kemPub: "ef".repeat(64), handle: "zelda" };

function mirrorBytes() {
  const dir = path.join(data, "mirror", "blocks");
  return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), "latin1")).join("\n") : "";
}

test("a keyring backup on the person's own container needs both the container copy and the phrase", { skip }, async () => {
  on(A);
  const token = container.adminToken();
  const self = { edSecret: A.self.edSecret, edPub: A.self.edPub, xPub: A.self.xPub, kemPub: A.self.kemPub, handle: A.self.handle };
  A.keyring.bindKeyring(ringKey, self);
  assert.ok(A.keyring.signContact("zelda@flyingtomato", friend));
  A.backup.bindBackupKey(phraseKey);
  assert.ok((await A.backup.backupKeyring(CONTAINER, token)) > 100);
  const held = mirrorBytes();
  assert.ok(held.length > 0, "the container holds the backup");
  assert.ok(!held.includes("zelda") && !held.includes(friend.edPub), "the container holds ciphertext only");

  // a wrong admin token is refused before anything is read
  await assert.rejects(A.backup.restoreKeyringFrom(CONTAINER, "0".repeat(64)), /refused that admin token/);

  // the phone is wiped: the same phrase opens the container copy and the contact comes back
  A.keyring.unbindKeyring();
  A.store.delete("flyingtomato.keyring.v1");
  A.keyring.bindKeyring(ringKey, self);
  assert.equal(A.keyring.standing("zelda@flyingtomato"), "none");
  assert.equal(await A.backup.restoreKeyringFrom(CONTAINER, token), 1);
  assert.equal(A.keyring.standing("zelda@flyingtomato"), "signed-by-me");
  // a second restore adds nothing and never rolls a contact back
  assert.equal(await A.backup.restoreKeyringFrom(CONTAINER, token), 0);

  // the container copy alone: another phrase cannot open it
  A.backup.bindBackupKey(otherPhraseKey);
  await assert.rejects(A.backup.restoreKeyringFrom(CONTAINER, token), /opens only with the recovery phrase that made it/);
  // the phrase alone: nothing on a container means nothing to restore
  A.backup.bindBackupKey(phraseKey);
  await assert.rejects(A.backup.restoreFrom(CONTAINER, token, "never-backed-up"), /not on this container/);
  // signed out: no key, no backup
  A.backup.unbindBackupKey();
  await assert.rejects(A.backup.backupKeyring(CONTAINER, token), /Open your account first/);
});

test("a file backup is sealed under the phrase key and bound to its name", { skip }, async () => {
  on(A);
  const token = container.adminToken();
  A.backup.bindBackupKey(phraseKey);
  const plain = new TextEncoder().encode("private notes: the spare key is under the mat");
  await A.backup.backupTo(CONTAINER, token, "notes.txt", plain);
  assert.ok(!mirrorBytes().includes("spare key"), "the file is not readable on the container");
  assert.deepEqual(await A.backup.restoreFrom(CONTAINER, token, "notes.txt"), plain);
  const sealed = A.backup.sealBackup(phraseKey, "a.txt", plain);
  assert.throws(() => A.backup.openBackup(phraseKey, "b.txt", sealed), /opens only with the recovery phrase/);
  assert.throws(() => A.backup.openBackup(phraseKey, "a.txt", plain), /not a Flying Tomato backup/);
  A.backup.unbindBackupKey();
});

test("wallet.dat opens only with the phrase that sealed it, and an imported key lives only in the file", { skip }, async () => {
  on(A);
  const wallets = await A.load("wallets.ts");
  const phrase = await A.load("phrase.ts");
  const mine = phrase.createMnemonic();
  const theirs = phrase.createMnemonic();
  const derived = wallets.deriveRecord(mine.phrase, mine.keyring, "eth", 0);
  const history = { v: 1, records: [derived] };
  const imported = wallets.importRecord(history, "11".repeat(32));
  history.records.push(imported);
  const file = wallets.sealWalletDat(mine.phrase, mine.keyring, history);
  assert.ok(!file.includes("11".repeat(32)) && !file.includes(derived.address.slice(2)), "the file is ciphertext");

  // file and phrase together: every record opens, including the imported key
  const opened = wallets.openWalletDat(mine.phrase, mine.keyring, file);
  assert.equal(opened.records.length, 2);
  const key = wallets.spendKey(mine.phrase, mine.keyring, opened.records[1]);
  assert.equal(Buffer.from(key).toString("hex"), "11".repeat(32));
  // the file without its phrase
  assert.throws(() => wallets.openWalletDat(theirs.phrase, theirs.keyring, file), /does not open that wallet file/);
  // the phrase without the file: a derived account can be rebuilt, the imported key cannot, and nothing else opens
  assert.equal(wallets.deriveRecord(mine.phrase, mine.keyring, "eth", 0).address, derived.address);
  assert.throws(() => wallets.openWalletDat(mine.phrase, mine.keyring, "{}"), /not a Flying Tomato wallet history/);
  // a record from the file cannot be spent with another phrase
  assert.throws(() => wallets.spendKey(theirs.phrase, theirs.keyring, derived), /does not match this phrase/);
});

test("the RSA-4096 root signs the handset certificate; CA is false below the root; a tampered chain is refused", { skip }, async () => {
  on(A);
  const c = A.crypto;
  const rsa = await c.generateRsa4096();
  const spki = c.bytesToB64(rsa.spki);
  const fp = c.fingerprint(rsa.spki);
  const root = await c.signCert(c.rootUnsigned("Alice <alice@flyingtomato>", rsa.spki, fp), rsa.pkcs8);
  const device = await c.signCert(c.endpointUnsigned("Alice <alice@flyingtomato>", "This handset", A.self.edPub, fp), rsa.pkcs8);
  assert.equal(root.ca, true);
  assert.equal(device.ca, false);
  assert.equal(await c.verifyChain([root, device], spki), true);
  // a device certificate that claims CA, even if signed by the root, is refused
  const caDevice = await c.signCert({ ...c.endpointUnsigned("x", "This handset", A.self.edPub, fp), ca: true }, rsa.pkcs8);
  assert.equal(await c.verifyChain([root, caDevice], spki), false);
  // a field changed after signing
  assert.equal(await c.verifyChain([root, { ...device, publicKey: "00".repeat(32) }], spki), false);
  // signed by another root
  const other = await c.generateRsa4096();
  const foreign = await c.signCert(c.endpointUnsigned("x", "This handset", A.self.edPub, fp), other.pkcs8);
  assert.equal(await c.verifyChain([root, foreign], spki), false);
  // no root, two roots, or the wrong root key
  assert.equal(await c.verifyChain([device], spki), false);
  assert.equal(await c.verifyChain([root, root, device], spki), false);
  assert.equal(await c.verifyChain([root, device], c.bytesToB64(other.spki)), false);
});

test("a card carries the user child hash and the root fingerprint, both under its signature, and both are checked", { skip }, async () => {
  on(A);
  const contract = await A.load("contract.mjs");
  const child = await A.load("child.ts");
  assert.equal(contract.childOf(A.self.edPub), child.childHash(A.self.edPub), "the same value market shops carry");
  const root = "12".repeat(32);
  const card = A.rollup.buildCard({ ...A.self, root }, []);
  assert.equal(card.child, child.childHash(A.self.edPub));
  assert.equal(card.root, root);
  assert.deepEqual(A.rollup.openSignedCard(JSON.parse(A.rollup.signCard(card, A.self.edSecret))), card);
  // a card that names someone else's child hash is refused even when its own key signed it
  const lying = { ...card, child: contract.childOf("ab".repeat(32)) };
  assert.equal(A.rollup.openSignedCard(JSON.parse(A.rollup.signCard(lying, A.self.edSecret))), null);
  // a changed root after signing breaks the signature
  const signed = JSON.parse(A.rollup.signCard(card, A.self.edSecret));
  signed.card.root = "34".repeat(32);
  assert.equal(A.rollup.openSignedCard(signed), null);
  // the phone book knows this name under another root: the card is not remembered
  A.store.set("flyingtomato.phonebook.v1", JSON.stringify([{ phone: "5550000000", handle: card.handle, displayName: "x", address: `${card.handle}@flyingtomato`, xPub: card.xPub, kemPub: card.kemPub, edPub: card.edPub, root: "56".repeat(32), roll: 1 }]));
  assert.equal(A.rollup.rememberCard(card), false);
  A.store.set("flyingtomato.phonebook.v1", JSON.stringify([{ phone: "5550000000", handle: card.handle, displayName: "x", address: `${card.handle}@flyingtomato`, xPub: card.xPub, kemPub: card.kemPub, edPub: card.edPub, root, roll: 1 }]));
  assert.equal(A.rollup.rememberCard(card), true);
  A.store.delete("flyingtomato.phonebook.v1");
});

test("a storm bulb names its sender's child hash; one that does not match the sender's card is refused; PCH_NET is unchanged", { skip }, async () => {
  on(A);
  const pch = await A.load("pch.ts");
  const signed = await A.load("pchsign.ts");
  const contract = await A.load("contract.mjs");
  const cloves = [{ type: 1, body: new TextEncoder().encode(JSON.stringify({ id: "x", kbps: 40 })) }];
  const bulb = signed.sealSignedBulb(cloves, A.self.edSecret, A.self.edPub);
  const rows = [];
  for (let i = 0; i < 8; i++) rows.push((bulb[4 + i * 2] << 8) | bulb[5 + i * 2]);
  assert.deepEqual(rows, [0xe86b, 0x1463, 0x1e11, 0x1a88, 0xc4de, 0xeb09, 0x133e, 0xd9f7]);
  const card = { edPub: A.self.edPub, child: contract.childOf(A.self.edPub) };
  const opened = signed.openSignedBulb(bulb, card);
  assert.equal(opened.sender.child, card.child);
  assert.deepEqual(opened.cloves.map((c) => [c.type, [...c.body]]), cloves.map((c) => [c.type, [...c.body]]));
  // the card on file is someone else's
  assert.throws(() => signed.openSignedBulb(bulb, { edPub: "ab".repeat(32) }), /not from the person it names/);
  assert.throws(() => signed.openSignedBulb(bulb, { ...card, child: contract.childOf("ab".repeat(32)) }), /not from the person it names/);
  // a clove changed on the way
  const bent = new Uint8Array(bulb);
  bent[bent.length - 3] ^= 1;
  assert.throws(() => signed.openSignedBulb(bent, card), /not from the person it names/);
  // an old bulb with no sender
  assert.throws(() => signed.openSignedBulb(pch.sealBulb(cloves), card), /does not name its sender/);
  assert.throws(() => signed.openSignedBulb(bulb, card, Date.now() + 3_600_000), /too old/);
});

// ------------------------------------------------ restore on a fresh install

async function signInFromPhrase(p, pair, handle) {
  on(p);
  const store = await p.load("store.ts");
  const crypto = await p.load("crypto.ts");
  const mesh = await p.load("mesh.ts");
  const endpoint = crypto.identityFromPhrase(pair.phrase, pair.keyring);
  const secrets = { mnemonic: pair.phrase, keyring: pair.keyring, handle, displayName: handle.toUpperCase(), vaultSalt: "s", ...endpoint, tunnelSalt: "", tunnelNonce: "", tunnelCt: "", rsaSpki: btoa("spki-" + handle) };
  p.seeds.addSeed(CONTAINER, "mine");
  store.useFlyingTomato.setState({ secrets, phase: "ready", relays: mesh.createMesh().relays });
  store.useFlyingTomato.getState().pulse();
  const dir = p.dir;
  for (let i = 0; i < 200 && !(dir.listingStatus().reachable > 0); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(dir.listingStatus().reachable > 0, `published: ${dir.listingStatus().error ?? ""}`);
  return { store, secrets };
}

test("restoring the 24 words on a fresh install brings back the same number, tokens, address and, from the own container, the contacts", { skip }, async () => {
  const phrase = await A.load("phrase.ts");
  const seed = await A.load("seed.ts");
  const pair = phrase.createMnemonic();
  const token = container.adminToken();

  const first = await phone("rhea");
  const one = await signInFromPhrase(first, pair, "rhea");
  const before = JSON.parse(fs.readFileSync(path.join(data, "disc", `${one.secrets.edPub}.json`), "utf8"));
  const anchorBefore = first.anchor;
  assert.ok(anchorBefore && anchorBefore.length > 600, "the phrase-derived address went to the router");
  assert.ok(first.keyring.signContact("zelda@flyingtomato", friend));
  await first.backup.backupKeyring(CONTAINER, token);
  first.off = true;

  // a new phone: its own storage and its own copy of the app, nothing carried over but the words
  const second = await phone("rhea-new");
  assert.equal(second.store.size, 0);
  const two = await signInFromPhrase(second, pair, "rhea");
  assert.equal(two.secrets.edPub, one.secrets.edPub, "the same signing key");
  assert.equal(seed.phoneFromMnemonic(pair.phrase, pair.keyring), seed.phoneFromMnemonic(two.secrets.mnemonic, two.secrets.keyring));
  assert.equal(second.anchor, anchorBefore, "the same I2P address is handed to the router");
  const after = JSON.parse(fs.readFileSync(path.join(data, "disc", `${two.secrets.edPub}.json`), "utf8"));
  assert.equal(after.th, before.th, "the same handle token");
  assert.equal(after.tp, before.tp, "the same number token");
  assert.equal(after.card.child, before.card.child);

  // contacts are not in the words: they come back from the person's own container, opened with the words
  on(second);
  assert.equal(second.keyring.standing("zelda@flyingtomato"), "none");
  assert.equal(await second.backup.restoreKeyringFrom(CONTAINER, token), 1);
  assert.equal(second.keyring.standing("zelda@flyingtomato"), "signed-by-me");
});

// ------------------------------------------------------------ screen lock

test("the PIN lock closes the keyring and presence; PIN and fingerprint unlock both bring them back; wrong tries wait", { skip }, async () => {
  const phrase = await A.load("phrase.ts");
  const L = await phone("lena");
  const { store } = await signInFromPhrase(L, phrase.createMnemonic(), "lena");
  const s = () => store.useFlyingTomato.getState();
  const anchor = L.anchor;
  await s().setPin("123456", "screen-pass");
  assert.equal(JSON.parse(L.store.get("flyingtomato.pin.box.v2")).v, 3, "a new box is stretched with Argon2id");
  assert.ok(L.lockKey, "the fingerprint unlock got its key");
  assert.equal(L.present, true);
  assert.equal(L.keyring.keyringOpen(), true);

  s().pinLock();
  assert.equal(s().phase, "pin");
  assert.equal(L.present, false, "a PIN-locked phone answers pings as away");
  assert.equal(L.keyring.keyringOpen(), false, "the keyring is closed");
  assert.equal(L.backup.backupReady(), false);

  // wrong tries: five are free, then the screen asks to wait
  for (let i = 1; i <= 4; i++) await assert.rejects(s().unlockPin("000000", "screen-pass"), /^Error: Wrong PIN or password\.$/);
  await assert.rejects(s().unlockPin("000000", "screen-pass"), /Try again in 30 seconds/);
  await assert.rejects(s().unlockPin("123456", "screen-pass"), /Too many wrong tries/);
  const dir = JSON.parse(L.store.get("flyingtomato.dir.v1"));
  assert.equal(dir.pin.fails, 5);
  dir.pin.until = Date.now() - 1;
  L.store.set("flyingtomato.dir.v1", JSON.stringify(dir));

  L.anchor = null;
  await s().unlockPin("123456", "screen-pass");
  assert.equal(s().phase, "ready");
  assert.equal(L.present, true);
  assert.equal(L.keyring.keyringOpen(), true);
  assert.equal(L.anchor, anchor, "the phrase-anchored address is handed to the router again");
  assert.equal(JSON.parse(L.store.get("flyingtomato.dir.v1")).pin.fails, 0);

  // fingerprint unlock opens the same session
  s().pinLock();
  assert.equal(L.present, false);
  L.anchor = null;
  s().unlockBio(L.lockKey);
  assert.equal(s().phase, "ready");
  assert.equal(L.present, true);
  assert.equal(L.keyring.keyringOpen(), true);
  assert.equal(L.backup.backupReady(), true);
  assert.equal(L.anchor, anchor);
});

test("an older unstretched PIN box still opens once and is sealed again with Argon2id", { skip }, async () => {
  const L = phones.find((p) => p.name === "lena");
  on(L);
  const { sha512 } = await import("@noble/hashes/sha2.js");
  const { bytesToHex, concatBytes, randomBytes, utf8ToBytes } = await import("@noble/hashes/utils.js");
  const store = await L.load("store.ts");
  const s = () => store.useFlyingTomato.getState();
  const secrets = s().secrets;
  s().pinLock();
  const salt = randomBytes(32);
  const pub = randomBytes(33);
  const key = sha512(concatBytes(utf8ToBytes("flying-tomato-lock-v2"), salt, utf8ToBytes("654321"), utf8ToBytes("older-pass"), pub)).slice(0, 32);
  const sealed = L.crypto.sealAes(key, utf8ToBytes(JSON.stringify(secrets)));
  L.store.set("flyingtomato.pin.box.v2", JSON.stringify({ v: 2, salt: bytesToHex(salt), pub: bytesToHex(pub), nonce: sealed.nonce, ct: sealed.ct }));
  L.lockKey = null;
  await s().unlockPin("654321", "older-pass");
  assert.equal(s().phase, "ready");
  assert.equal(JSON.parse(L.store.get("flyingtomato.pin.box.v2")).v, 3);
  assert.ok(L.lockKey && L.lockKey !== bytesToHex(key), "the fingerprint unlock was handed the new key");
  s().pinLock();
  await s().unlockPin("654321", "older-pass");
  assert.equal(s().phase, "ready");
});

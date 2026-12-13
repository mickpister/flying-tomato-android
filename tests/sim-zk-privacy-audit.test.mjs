// Canary-secret Zero-Knowledge Privacy Audit:
// Embeds unique canary secrets for:
//   - phone numbers (10-digit + formatted)
//   - private @handle
//   - circle title
//   - direct message body, circle message body, private live-thread room title & body
//   - clean .tomato DINS name
//   - 24-word recovery phrase
//   - encrypted Data Swarm file plaintext
// Taps EVERY container route (request URL/method/body + response body), recursively scans EVERY byte in
// container DATA/, and scans EVERY key/value in phone localStorage after lock() AND after discard().
// Asserts ZERO plaintext canary leaks!
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { CONTAINER, closeAll, container, data, haveNode, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling tomato-test-2 checkout is not present";

// Tap EVERY container route invocation (request URL, body, AND response JSON).
const tappedTraffic = [];
if (haveNode && globalThis.Tomato?.dinsAsk) {
  globalThis.Tomato.dinsAsk = (ticket, method, _dest, p, body) => {
    const answer = globalThis.__ftDins;
    setImmediate(async () => {
      let text;
      try {
        text = JSON.stringify(await container.route(method, new URL(p, "http://x.invalid"), JSON.parse(body || "{}")));
      } catch (err) {
        text = JSON.stringify({ error: err.message });
      }
      tappedTraffic.push({ method, path: p, req: String(body || ""), res: text });
      answer(ticket, text);
    });
  };
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function assertNoCanary(haystack, canaries, where) {
  const lower = haystack.toLowerCase();
  for (const [label, secret] of Object.entries(canaries)) {
    assert.ok(secret && secret.length >= 6, `canary ${label} must be non-empty`);
    assert.ok(
      !haystack.includes(secret) && !lower.includes(secret.toLowerCase()),
      `ZERO-KNOWLEDGE PRIVACY VIOLATION: canary "${label}" (${secret}) leaked in ${where}!`,
    );
  }
}

async function pulsePhone(p) {
  on(p);
  p.dir.unbindIdentity();
  p.st.useFlyingTomato.getState().pulse();
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 15));
}

test("ZK Privacy Audit: zero plaintext canary leaks across container routes, container DATA/, locked localStorage, and discarded phone", { skip }, async () => {
  const A = await phone("privcanaryx");
  const B = await phone("auditorpeer");

  for (const p of [A, B]) {
    on(p);
    p.st = await p.load("store.ts");
    p.phraseMod = await p.load("phrase.ts");
    p.meshMod = await p.load("mesh.ts");
    p.presence = await p.load("presence.ts");
    p.seedMod = await p.load("seed.ts");
    p.liveThread = await p.load("live-thread.ts");
    p.fullnode = await p.load("fullnode.ts");
    p.dinsCert = await p.load("dins-cert.mjs");
    p.contract = await p.load("contract.mjs");
    p.zkroll = await p.load("zkroll.ts");
    p.pair = p.phraseMod.createMnemonic();
  }

  // Establish Alice as PRIVATE (listed: false) with real RSA-4096 root & Argon2id vault!
  on(A);
  A.presence.setPrivate(true);
  A.seeds.addSeed(CONTAINER, "audit-container", { own: true });
  await A.st.useFlyingTomato.getState().establish(
    {
      mnemonic: A.pair.phrase,
      keyring: A.pair.keyring,
      tunnel: "audit-tunnel-42",
      handle: "privcanaryx",
      displayName: "PrivCanaryX",
    },
    () => {},
  );
  A.secrets = A.st.useFlyingTomato.getState().secrets;
  A.addr = "privcanaryx@flyingtomato";
  const alicePhone = A.seedMod.phoneFromMnemonic(A.pair.phrase, A.pair.keyring);

  // Establish Bob (private too, with container configured)
  on(B);
  B.presence.setPrivate(true);
  B.seeds.addSeed(CONTAINER, "audit-container");
  const bEndpoint = B.crypto.identityFromPhrase(B.pair.phrase, B.pair.keyring);
  B.secrets = {
    mnemonic: B.pair.phrase,
    keyring: B.pair.keyring,
    handle: "auditorpeer",
    displayName: "AuditorPeer",
    vaultSalt: "s",
    ...bEndpoint,
    tunnelSalt: "",
    tunnelNonce: "",
    tunnelCt: "",
    rsaSpki: btoa("spki-auditorpeer"),
  };
  B.addr = "auditorpeer@flyingtomato";
  B.st.useFlyingTomato.setState({ secrets: B.secrets, phase: "ready", relays: B.meshMod.createMesh().relays });
  B.st.useFlyingTomato.getState().pulse();
  const bobPhone = B.seedMod.phoneFromMnemonic(B.pair.phrase, B.pair.keyring);

  // Wait for both private records to finish publishing to the container
  for (const p of [A, B]) {
    on(p);
    for (let i = 0; i < 200 && !(p.dir.listingStatus().reachable > 0); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(p.dir.listingStatus().reachable > 0, `${p.name} published private record to container`);
  }

  // Define all unique canaries
  const phraseWords = A.pair.phrase.split(" ");
  const phraseChunk = phraseWords.slice(0, 4).join(" ");
  const CIRCLE_TITLE = "CANARY-CIRCLE-OMEGA-9941";
  const DM_CANARY = "CANARY-DM-SECRET-7721";
  const CIRCLE_MSG_CANARY = "CANARY-CIRCLE-MSG-8832";
  const THREAD_TITLE = "CANARY-THREAD-ROOM-5519";
  const THREAD_MSG = "CANARY-THREAD-MSG-6628";
  const SWARM_PLAINTEXT = "CANARY-SWARM-FILE-4409-PAYLOAD";
  const TOMATO_SUB = "secretvault.privcanaryx.tomato";

  const ALL_CANARIES = {
    alicePhone,
    bobPhone,
    privateHandle: "privcanaryx",
    bobPrivateHandle: "auditorpeer",
    circleTitle: CIRCLE_TITLE,
    dmBody: DM_CANARY,
    circleBody: CIRCLE_MSG_CANARY,
    threadTitle: THREAD_TITLE,
    threadBody: THREAD_MSG,
    tomatoName: TOMATO_SUB,
    phraseFull: A.pair.phrase,
    phraseChunk,
    swarmPlaintext: SWARM_PLAINTEXT,
  };

  // 1. Search private @handle and phone number through container (P0-4: NEVER send plaintext q!)
  on(B);
  const foundByHandle = await B.rollup.find("@privcanaryx");
  assert.equal(foundByHandle.found.length, 1, "private @handle found via blinded th");
  assert.equal(foundByHandle.found[0].listed, false);
  const foundBare = await B.rollup.find("privcanaryx");
  assert.equal(foundBare.found.length, 1, "private bare handle found via blinded th");
  const foundByPhone = await B.rollup.find(alicePhone);
  assert.equal(foundByPhone.found.length, 1, "private phone found via blinded tp");
  // Also search a non-existent private handle without @ to ensure roster fetch sends NO q!
  await B.rollup.find("nonexistentprivcan");
  for (const hit of tappedTraffic) {
    if (hit.path === "/v1/discover" && hit.req.includes('"mode":"roster"')) {
      assert.ok(!hit.req.includes('"q":'), `mode: roster MUST NEVER carry plaintext q: ${hit.req}`);
    }
  }

  // 2. Mutual introduction between Alice & Bob through the container (turn B off/on to force container mailbox)
  on(A);
  await A.dir.exchangeCards(B.b32);
  const ab = A.keyring.signContact(B.addr, { edPub: B.secrets.edPub, xPub: B.secrets.xPub, kemPub: B.secrets.kemPub, handle: "auditorpeer" });
  on(B);
  const ba = B.keyring.signContact(A.addr, { edPub: A.secrets.edPub, xPub: A.secrets.xPub, kemPub: A.secrets.kemPub, handle: "privcanaryx" });
  B.keyring.acceptCertOfMe(A.addr, ab);
  on(A);
  A.keyring.acceptCertOfMe(B.addr, ba);
  for (const [x, y] of [[A, B], [B, A]]) {
    on(x);
    const s = x.st.useFlyingTomato.getState();
    const peer = { address: y.addr, name: y.secrets.displayName, role: "Handset", about: "", trusted: true, xSecret: "", xPub: y.secrets.xPub, kemSecret: "", kemPub: y.secrets.kemPub, edPub: y.secrets.edPub };
    const peers = [...s.peers.filter((row) => row.address !== y.addr), peer];
    localStorage.setItem("flyingtomato.mesh.v1", JSON.stringify({ relays: s.relays, peers }));
    x.st.useFlyingTomato.setState({ peers });
  }

  // 3. Send Direct Message, Circle definition (with canary title!), Circle message, and Private Room line VIA CONTAINER MAILBOX (B.off = true)!
  B.off = true;
  on(A);
  await A.st.useFlyingTomato.getState().sendDirect(B.addr, DM_CANARY);
  A.st.useFlyingTomato.getState().createCircle(CIRCLE_TITLE, [B.addr]);
  const circle = A.st.useFlyingTomato.getState().circles.find((c) => c.name === CIRCLE_TITLE);
  assert.ok(circle);
  A.st.useFlyingTomato.getState().sendCircle(circle.id, CIRCLE_MSG_CANARY);

  // Private live-thread room persisted locally AND line sent via container mailbox
  const room = {
    id: "room-canary-1",
    title: THREAD_TITLE,
    visibility: "private",
    sizeMb: 8,
    host: "privcanaryx",
    hostAddress: A.addr,
    xPub: A.secrets.xPub,
    kemPub: A.secrets.kemPub,
    lines: [],
  };
  A.liveThread.upsert(room);
  const sealedRoomLine = A.crypto.sealHybrid(
    JSON.stringify({ thread: room.id, from: A.addr, text: THREAD_MSG }),
    B.secrets.xPub,
    B.secrets.kemPub,
  );
  await A.dir.publishDrop(A.secrets.edSecret, B.addr, JSON.stringify({ thread: room.id, envelope: sealedRoomLine }));

  await new Promise((r) => setTimeout(r, 120));
  // Verify container mailbox actually received the hybrid-sealed drops!
  assert.ok(fs.existsSync(path.join(data, "mailbox", `${B.secrets.edPub}.json`)), "container mailbox holds drops for offline Bob");

  // Turn Bob ON, pull and verify Bob receives everything cleanly + verify forged room signer is rejected!
  B.off = false;
  await pulsePhone(B);
  on(B);
  assert.ok(B.st.useFlyingTomato.getState().threads.find((t) => t.id === A.addr)?.messages.some((m) => m.body === DM_CANARY));
  assert.ok(B.st.useFlyingTomato.getState().circles.some((c) => c.name === CIRCLE_TITLE));
  assert.ok(B.st.useFlyingTomato.getState().threads.find((t) => t.id === circle.id)?.messages.some((m) => m.body === CIRCLE_MSG_CANARY));

  // Verify live-thread takePrivate accepts authentic wire signer AND rejects spoofed `from`!
  const bRoom = { ...room, lines: [] };
  const taken = await B.liveThread.takePrivate(bRoom, { address: B.addr, xSecret: B.secrets.xSecret, kemSecret: B.secrets.kemSecret });
  assert.ok(taken.lines.some((l) => l.text === THREAD_MSG), "authentic signed private room drop accepted by takePrivate");

  // Spoof test: Alice sends a room drop claiming `from: "nobody@flyingtomato"` (mismatch with Alice's edPub!)
  on(A);
  const spoofEnv = A.crypto.sealHybrid(
    JSON.stringify({ thread: room.id, from: "imposter@flyingtomato", text: "SPOOFED-LINE" }),
    B.secrets.xPub,
    B.secrets.kemPub,
  );
  await A.dir.publishDrop(A.secrets.edSecret, B.addr, JSON.stringify({ thread: room.id, envelope: spoofEnv }));
  on(B);
  B.dir.unbindIdentity();
  B.dir.bindIdentity({ handle: "auditorpeer", displayName: "AuditorPeer", phone: bobPhone, edSecret: B.secrets.edSecret, edPub: B.secrets.edPub, xPub: B.secrets.xPub, kemPub: B.secrets.kemPub }, B.secrets);
  const afterSpoof = await B.liveThread.takePrivate(taken, { address: B.addr, xSecret: B.secrets.xSecret, kemSecret: B.secrets.kemSecret });
  assert.ok(!afterSpoof.lines.some((l) => l.text === "SPOOFED-LINE"), "takePrivate MUST reject room drop whose signer != expected edPub");

  // 4. Bind clean .tomato DINS address via blinded FTPK + publish sealed key block + publish encrypted Swarm file
  on(A);
  const report = await A.fullnode.nodeReport(CONTAINER);
  assert.equal(report.ok, true);
  await A.fullnode.publishSealedKeys(
    CONTAINER,
    { edSecret: A.secrets.edSecret, edPub: A.secrets.edPub, handle: "privcanaryx", phone: alicePhone },
    { card: { edPub: A.secrets.edPub, handle: "privcanaryx" }, dins: `dins://${TOMATO_SUB}` },
    report.networkId,
  );
  const rootCert = bytesToHex(sha256(utf8ToBytes("audit-root-cert")));
  const childHash = A.contract.childOf(A.secrets.edPub);
  const zkSecret = sha256(new Uint8Array(Buffer.from(A.secrets.edSecret, "hex")));
  const zkCommitment = A.zkroll.commit(alicePhone, "privcanaryx", zkSecret);
  const zkContext = A.dinsCert.parentalZkContext({ childHash, rootCert, epoch: report.epoch, pchHeaderHex: A.dinsCert.PCH_HEADER_HEX });
  const zkProof = A.zkroll.prove(zkSecret, zkCommitment, zkContext);
  const parental = A.dinsCert.makeParentalIdentity({
    handle: "privcanaryx",
    edSecret: A.secrets.edSecret,
    edPub: A.secrets.edPub,
    rootCert,
    epoch: report.epoch,
    zkCommitment,
    zkProof,
    zkContext,
  });
  const item = A.dinsCert.entangleDins({
    kind: "storage",
    name: "secretvault",
    childHash,
    rootCert,
    parentDins: parental.address,
    parentalHash: parental.parentalHash,
    containerSize: 8192,
  });
  assert.equal(item.address, TOMATO_SUB);
  const skey = A.dinsCert.deriveStoragePathway(new Uint8Array(Buffer.from(A.secrets.edSecret, "hex")), item, report.epoch);
  const single = A.dinsCert.makeEpochKeyringCert({
    parental,
    item,
    epoch: report.epoch,
    rootCert,
    childHash,
    signerEdSecret: A.secrets.edSecret,
    signerEdPub: A.secrets.edPub,
    storageKeyCommitment: A.dinsCert.storageCommitmentOf(skey, item, report.epoch),
    pchDigest: A.dinsCert.pchCloveDigest([]),
  });
  const multi = A.dinsCert.cosignEpochCert(single, { cosignerEdSecret: B.secrets.edSecret, cosignerEdPub: B.secrets.edPub, role: "introducer" });
  const boundDins = await A.fullnode.bindBlindedDins(CONTAINER, A.secrets, multi, { net: report.networkId });
  assert.equal(boundDins.ok, true);

  // Encrypted Data Swarm upload containing SWARM_PLAINTEXT
  const swarmRef = await A.files.sealFile(utf8ToBytes(SWARM_PLAINTEXT), "canary.txt", "text/plain");
  await A.files.publishSwarmFile(swarmRef, [CONTAINER]);

  // -------------------------------------------------------------------------
  // AUDIT 1: Every tapped container route (URL, request body, response body)
  // -------------------------------------------------------------------------
  assert.ok(tappedTraffic.length >= 10, `expected >= 10 container route calls, got ${tappedTraffic.length}`);
  for (const hit of tappedTraffic) {
    assertNoCanary(`${hit.method} ${hit.path}\nREQ:${hit.req}\nRES:${hit.res}`, ALL_CANARIES, `container route ${hit.method} ${hit.path}`);
  }

  // -------------------------------------------------------------------------
  // AUDIT 2: Recursively scan EVERY byte in container DATA/
  // -------------------------------------------------------------------------
  const dataFiles = walkFiles(data);
  assert.ok(dataFiles.length >= 5, `expected container DATA/ files, found ${dataFiles.length}`);
  for (const file of dataFiles) {
    const raw = fs.readFileSync(file);
    assertNoCanary(raw.toString("utf8"), ALL_CANARIES, `container DATA/ file (utf8) ${path.relative(data, file)}`);
    assertNoCanary(raw.toString("latin1"), ALL_CANARIES, `container DATA/ file (latin1) ${path.relative(data, file)}`);
  }

  // -------------------------------------------------------------------------
  // AUDIT 3: Phone localStorage after lock()
  // -------------------------------------------------------------------------
  on(A);
  A.st.useFlyingTomato.getState().lock();
  assert.equal(A.st.useFlyingTomato.getState().phase, "locked");
  assert.deepEqual(A.liveThread.loadRooms(), [], "live-thread rooms unreadable while locked");
  assert.throws(() => A.liveThread.saveRooms([]), /locked/i, "live-thread refuses writes while locked");

  const lockedStorageDump = [...A.store.entries()].map(([k, v]) => `${k}=${v}`).join("\n");
  const LOCKED_SECRET_CANARIES = {
    phraseFull: A.pair.phrase,
    phraseChunk,
    circleTitle: CIRCLE_TITLE,
    dmBody: DM_CANARY,
    circleBody: CIRCLE_MSG_CANARY,
    threadTitle: THREAD_TITLE,
    threadBody: THREAD_MSG,
    swarmPlaintext: SWARM_PLAINTEXT,
  };
  assertNoCanary(lockedStorageDump, LOCKED_SECRET_CANARIES, "phone A localStorage while locked");

  // -------------------------------------------------------------------------
  // AUDIT 4: Phone localStorage + IndexedDB after discard()
  // -------------------------------------------------------------------------
  const deletedDbs = [];
  globalThis.indexedDB = {
    deleteDatabase: (name) => {
      deletedDbs.push(name);
      return {};
    },
  };
  on(A);
  A.st.useFlyingTomato.getState().discard();
  assert.ok(deletedDbs.includes("flyingtomato-files"), "discard() must delete IndexedDB flyingtomato-files");
  for (const k of A.store.keys()) {
    assert.ok(
      !k.startsWith("flyingtomato.") && !k.startsWith("flying-tomato.") && !k.startsWith("tomato."),
      `discard() left behind storage key: ${k}`,
    );
  }
  const discardedStorageDump = [...A.store.entries()].map(([k, v]) => `${k}=${v}`).join("\n");
  assertNoCanary(discardedStorageDump, ALL_CANARIES, "phone A localStorage after discard()");

  delete globalThis.indexedDB;
});

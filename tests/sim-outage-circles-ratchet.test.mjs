// End-to-end simulation: 3 phones + live container -> mutual intro -> multi-turn Double Ratchet +
// rotateDevice (roll increments!) -> Circle messaging + add/remove/leave & epoch key rotation ->
// MID-SESSION CONTAINER OUTAGE (prove uninterrupted serverless P2P chat, Circle messaging, direct file
// transfer with AAD, gossip discovery, storm P2P fallback, and bounded note retry queue) ->
// RESTORE CONTAINER (prove offline mailbox catch-up + encrypted RS(4+2) Data Swarm file recovery with
// 2 missing shards per stripe + live /v1/storm + cleanMarket signature/proof preservation).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { CONTAINER, closeAll, container, data, haveNode, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling tomato-test-2 checkout is not present";

// Wrap Tomato.dinsAsk so we can kill & restore the container mid-session and simulate RS(4+2) shard loss.
let containerDown = false;
let dropSwarmShards = false;
let droppedSwarmShardsCount = 0;
if (haveNode && globalThis.Tomato?.dinsAsk) {
  const realDinsAsk = globalThis.Tomato.dinsAsk;
  globalThis.Tomato.dinsAsk = (ticket, method, dest, p, body) => {
    if (containerDown) {
      const answer = globalThis.__ftDins;
      setImmediate(() => answer(ticket, JSON.stringify({ error: "The container did not answer." })));
      return;
    }
    if (dropSwarmShards && method === "GET" && p.startsWith("/v1/swarm/")) {
      const answer = globalThis.__ftDins;
      setImmediate(async () => {
        let text;
        try {
          const reply = await container.route(method, new URL(p, "http://x.invalid"), JSON.parse(body || "{}"));
          if (Array.isArray(reply?.cells)) {
            // Drop shard 0 and shard 1 of EVERY stripe (byte index 2 in 512B cell header = shard index).
            const kept = [];
            for (const hex of reply.cells) {
              const shard = parseInt(hex.slice(4, 6), 16);
              if (shard === 0 || shard === 1) {
                droppedSwarmShardsCount += 1;
                continue;
              }
              kept.push(hex);
            }
            text = JSON.stringify({ ...reply, cells: kept });
          } else {
            text = JSON.stringify(reply);
          }
        } catch (err) {
          text = JSON.stringify({ error: err.message });
        }
        answer(ticket, text);
      });
      return;
    }
    return realDinsAsk(ticket, method, dest, p, body);
  };
}

async function createStorePhone(name, { useEstablish = false, tunnel = "correct-horse-99" } = {}) {
  const p = await phone(name);
  on(p);
  p.st = await p.load("store.ts");
  p.phraseMod = await p.load("phrase.ts");
  p.meshMod = await p.load("mesh.ts");
  p.gossip = await p.load("gossip.ts");
  p.fullnode = await p.load("fullnode.ts");
  p.storm = await p.load("storm.ts");
  p.presence = await p.load("presence.ts");
  p.pair = p.phraseMod.createMnemonic();
  if (useEstablish) {
    await p.st.useFlyingTomato.getState().establish(
      {
        mnemonic: p.pair.phrase,
        keyring: p.pair.keyring,
        tunnel,
        handle: name,
        displayName: name.toUpperCase(),
      },
      () => {},
    );
    p.secrets = p.st.useFlyingTomato.getState().secrets;
  } else {
    const endpoint = p.crypto.identityFromPhrase(p.pair.phrase, p.pair.keyring);
    p.secrets = {
      mnemonic: p.pair.phrase,
      keyring: p.pair.keyring,
      handle: name,
      displayName: name.toUpperCase(),
      vaultSalt: "s",
      ...endpoint,
      tunnelSalt: "",
      tunnelNonce: "",
      tunnelCt: "",
      rsaSpki: btoa("spki-" + name),
    };
    p.st.useFlyingTomato.setState({ secrets: p.secrets, phase: "ready", relays: p.meshMod.createMesh().relays });
    p.st.useFlyingTomato.getState().pulse();
  }
  p.addr = `${name}@flyingtomato`;
  p.keyCard = () => {
    const cur = p.st.useFlyingTomato.getState().secrets;
    return { edPub: cur.edPub, xPub: cur.xPub, kemPub: cur.kemPub, handle: name };
  };
  return p;
}

async function runPulse(p) {
  on(p);
  // Reset pump throttle by rebinding via pulse so test does not wait 7 seconds between pulses.
  p.dir.unbindIdentity();
  p.st.useFlyingTomato.getState().pulse();
  const waitMs = containerDown ? 1800 : 375;
  const steps = Math.ceil(waitMs / 25);
  for (let i = 0; i < steps; i++) await new Promise((r) => setTimeout(r, 25));
}

async function settlePair(a, b, rounds = 5) {
  for (let i = 0; i < rounds; i++) {
    await runPulse(a);
    await new Promise((r) => setTimeout(r, 40));
    await runPulse(b);
    await new Promise((r) => setTimeout(r, 40));
  }
}

async function mutualIntroduce(a, b) {
  on(a);
  await a.dir.exchangeCards(b.b32);
  await a.st.useFlyingTomato.getState().introduce(b.addr, b.name.toUpperCase());
  await settlePair(a, b, 3);
  on(b);
  const invite = b.st.useFlyingTomato.getState().invites.find((row) => row.from === a.addr && !row.answer);
  assert.ok(invite, `${b.name} received hello invite from ${a.name}`);
  b.st.useFlyingTomato.getState().answer(invite.id, "yes");
  await new Promise((r) => setTimeout(r, 60));
  await settlePair(a, b, 5);
  on(a);
  assert.equal(a.keyring.standing(b.addr), "mutual", `${a.name} has mutual standing with ${b.name}`);
  on(b);
  assert.equal(b.keyring.standing(a.addr), "mutual", `${b.name} has mutual standing with ${a.name}`);
}

const bytesOf = (n, seed) => new Uint8Array(n).map((_, i) => (i * 17 + seed) & 255);

test("full 3-phone lifecycle across container outage, ratchet, rotateDevice, circles, gossip, and RS(4+2) swarm recovery", { skip }, async () => {
  const tunnel = "correct-horse-99";
  const A = await createStorePhone("alicesim", { useEstablish: true, tunnel });
  const B = await createStorePhone("bobbysim");
  const C = await createStorePhone("carolsim");
  const D = await createStorePhone("dianasim");

  // Configure live container for A, B, C (A marks it as own container so lazy nodeReport + publishIntroductionKeyBlock runs).
  on(A);
  A.seeds.addSeed(CONTAINER, "my-node", { own: true });
  on(B);
  B.seeds.addSeed(CONTAINER, "shared-node");
  on(C);
  C.seeds.addSeed(CONTAINER, "shared-node");

  // -------------------------------------------------------------------------
  // 1. Introduction Gate enforcement + Mutual Introduction + Lazy nodeReport()
  // -------------------------------------------------------------------------
  on(A);
  await A.dir.exchangeCards(B.b32);
  // B's card is known, NOT yet mutually introduced -> direct send MUST be rejected even if peer appears in peers.
  const bKeys = B.keyCard();
  A.st.useFlyingTomato.setState({
    peers: [
      ...A.st.useFlyingTomato.getState().peers,
      {
        address: B.addr,
        name: "BOBBYSIM",
        role: "Handset",
        about: "",
        trusted: true,
        xSecret: "",
        xPub: bKeys.xPub,
        kemSecret: "",
        kemPub: bKeys.kemPub,
        edPub: bKeys.edPub,
      },
    ],
  });
  await assert.rejects(
    A.st.useFlyingTomato.getState().sendDirect(B.addr, "unintroduced message"),
    /Introduction|mutual/i,
    "sendDirect must enforce mutual introduction before messaging a discovered peer",
  );
  // Clean up unintroduced peer entry before running real mutual intro
  A.st.useFlyingTomato.setState({
    peers: A.st.useFlyingTomato.getState().peers.filter((p) => p.address !== B.addr),
  });

  // Real mutual introductions: A <-> B, A <-> C, B <-> D
  await mutualIntroduce(A, B);
  await mutualIntroduce(A, C);
  await mutualIntroduce(B, D);

  // Verify lazy nodeReport() ran on A's own container and published Alice's sealed key block on mutual standing!
  await new Promise((r) => setTimeout(r, 120));
  on(A);
  assert.ok(A.fullnode.knownNode(CONTAINER).report?.ok, "lazy nodeReport() populated A's own container report");
  on(B);
  const looked = await B.fullnode.lookupSealedKeys([CONTAINER], "h", "alicesim");
  assert.ok(looked, "Alice's sealed introduction key block was published to her own container");
  assert.equal(looked.edPub, A.st.useFlyingTomato.getState().secrets.edPub);

  // -------------------------------------------------------------------------
  // 2. Multi-turn Double Ratchet + rotateDevice (roll increments!)
  // -------------------------------------------------------------------------
  on(A);
  await A.st.useFlyingTomato.getState().sendDirect(B.addr, "ratchet-turn-1 from Alice");
  await settlePair(A, B, 2);
  on(B);
  assert.ok(
    B.st.useFlyingTomato.getState().threads.find((t) => t.id === A.addr)?.messages.some((m) => m.body === "ratchet-turn-1 from Alice"),
    "Bobby opens turn 1",
  );

  await B.st.useFlyingTomato.getState().sendDirect(A.addr, "ratchet-turn-2 from Bobby");
  await settlePair(B, A, 2);
  on(A);
  assert.ok(
    A.st.useFlyingTomato.getState().threads.find((t) => t.id === B.addr)?.messages.some((m) => m.body === "ratchet-turn-2 from Bobby"),
    "Alice opens turn 2",
  );

  await A.st.useFlyingTomato.getState().sendDirect(B.addr, "ratchet-turn-3 from Alice");
  await settlePair(A, B, 2);
  on(B);
  assert.ok(
    B.st.useFlyingTomato.getState().threads.find((t) => t.id === A.addr)?.messages.some((m) => m.body === "ratchet-turn-3 from Alice"),
    "Bobby opens turn 3",
  );

  // Rotate Alice's device agreement keys -> verify roll increments in rollup AND card AND container!
  on(A);
  assert.equal(A.rollup.currentRoll(), 1, "initial rollup roll is 1");
  const edPubBefore = A.st.useFlyingTomato.getState().secrets.edPub;
  const xPubBefore = A.st.useFlyingTomato.getState().secrets.xPub;
  await A.st.useFlyingTomato.getState().rotateDevice(tunnel, "Field Handset 2");
  assert.equal(A.rollup.currentRoll(), 2, "rotateDevice() must call bumpRoll() so rollup roll increments to 2");
  const rotatedSecrets = A.st.useFlyingTomato.getState().secrets;
  assert.equal(rotatedSecrets.edPub, edPubBefore, "edPub preserved across rotation");
  assert.notEqual(rotatedSecrets.xPub, xPubBefore, "xPub rotated");
  const publishedCard = A.rollup.buildCard(A.dir.boundSelf());
  assert.equal(publishedCard.roll, 2, "buildCard() emits incremented roll: 2");
  // Wait briefly for syncListing to push roll=2 to the container
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 25));
    const recFile = path.join(data, "disc", `${edPubBefore}.json`);
    if (fs.existsSync(recFile) && JSON.parse(fs.readFileSync(recFile, "utf8"))?.card?.roll === 2) break;
  }
  const onDiskCard = JSON.parse(fs.readFileSync(path.join(data, "disc", `${edPubBefore}.json`), "utf8"));
  assert.equal(onDiskCard.card.roll, 2, "container discovery record updated with roll=2");

  // Verify silent direct card swap is refused after key rotation (keyring anti-MITM invariant),
  // then propagate Alice's rotated keys via the authenticated "keys" note + user approval (signContact replace).
  on(A);
  await assert.rejects(A.dir.exchangeCards(B.b32), /did not answer|refused/i, "silent card swap cannot silently alter a signed contact's keys");
  for (const peerPhone of [B, C]) {
    on(A);
    const updatedCard = A.rollup.buildCard(A.dir.boundSelf());
    const phoneNum = A.st.useFlyingTomato.getState().profile.phone;
    const rollSig = (await A.load("keyroll.ts")).signRoll(rotatedSecrets.edSecret, phoneNum, updatedCard.roll, rotatedSecrets.xPub, rotatedSecrets.kemPub);
    await A.dir.publishNote(rotatedSecrets.edSecret, {
      type: "keys",
      from: A.addr,
      fromName: "ALICESIM",
      to: peerPhone.addr,
      peer: updatedCard,
      card: {
        address: A.addr,
        handle: "alicesim",
        displayName: "ALICESIM",
        xPub: rotatedSecrets.xPub,
        kemPub: rotatedSecrets.kemPub,
        edPub: rotatedSecrets.edPub,
        phone: phoneNum,
        roll: updatedCard.roll,
        root: A.st.useFlyingTomato.getState().profile.rootFingerprint,
        rollSig,
        at: Date.now(),
        listed: true,
      },
    });
    await runPulse(peerPhone);
    on(peerPhone);
    const keyInv = peerPhone.st.useFlyingTomato.getState().invites.find((inv) => inv.from === A.addr && inv.stage === "keys" && !inv.answer);
    if (keyInv) {
      peerPhone.st.useFlyingTomato.getState().answer(keyInv.id, "yes");
      await new Promise((r) => setTimeout(r, 60));
    }
    await settlePair(A, peerPhone, 3);
    on(peerPhone);
    assert.equal(
      peerPhone.st.useFlyingTomato.getState().peers.find((p) => p.address === A.addr)?.xPub,
      rotatedSecrets.xPub,
      `${peerPhone.name} updated Alice's rotated xPub after key approval`,
    );
  }

  // -------------------------------------------------------------------------
  // 3. Circle messaging + member removal & epoch rotation + add/leave
  // -------------------------------------------------------------------------
  on(A);
  A.st.useFlyingTomato.getState().createCircle("Field Ops", [B.addr, C.addr]);
  const circle1 = A.st.useFlyingTomato.getState().circles.find((c) => c.name === "Field Ops");
  assert.ok(circle1);
  await new Promise((r) => setTimeout(r, 80));
  await runPulse(B);
  await runPulse(C);

  on(A);
  A.st.useFlyingTomato.getState().sendCircle(circle1.id, "epoch-1 briefing");
  await new Promise((r) => setTimeout(r, 80));
  await runPulse(B);
  await runPulse(C);
  on(B);
  assert.ok(B.st.useFlyingTomato.getState().threads.find((t) => t.id === circle1.id)?.messages.some((m) => m.body === "epoch-1 briefing"));
  on(C);
  assert.ok(C.st.useFlyingTomato.getState().threads.find((t) => t.id === circle1.id)?.messages.some((m) => m.body === "epoch-1 briefing"));

  // Evict Carol -> epoch 2 rotation
  on(A);
  A.st.useFlyingTomato.getState().removeMember(circle1.id, C.addr);
  const circle2 = A.st.useFlyingTomato.getState().circles.find((c) => c.id === circle1.id);
  assert.equal(circle2.epochs.at(-1).n, 2);
  assert.equal(A.st.memberCanOpen(circle2, 2, C.secrets, C.addr), false, "evicted Carol cannot open epoch 2 key wrap");
  assert.equal(A.st.memberCanOpen(circle2, 2, B.secrets, B.addr), true, "remaining Bobby opens epoch 2 key wrap");

  await new Promise((r) => setTimeout(r, 80));
  await runPulse(B);
  await runPulse(C);

  on(A);
  A.st.useFlyingTomato.getState().sendCircle(circle1.id, "epoch-2 confidential post-eviction");
  await new Promise((r) => setTimeout(r, 80));
  await runPulse(B);
  await runPulse(C);

  on(B);
  assert.ok(
    B.st.useFlyingTomato.getState().threads.find((t) => t.id === circle1.id)?.messages.some((m) => m.body === "epoch-2 confidential post-eviction"),
    "Bobby reads epoch-2 message",
  );
  on(C);
  const carolThread = C.st.useFlyingTomato.getState().threads.find((t) => t.id === circle1.id);
  assert.ok(
    !carolThread?.messages.some((m) => m.body === "epoch-2 confidential post-eviction"),
    "evicted Carol MUST NOT decrypt epoch-2 message",
  );
  // Even if Carol manually tries to open the raw epoch-2 ciphertext using her epoch-1 key, decryption throws!
  const carolEpoch1Key = C.st.useFlyingTomato.getState().circles.find((c) => c.id === circle1.id).epochs[0].keyHex;
  on(A);
  const epoch2Letter = A.st.useFlyingTomato.getState().letters.find((l) => l.thread === circle1.id && l.groupEpoch === 2);
  assert.ok(epoch2Letter);
  assert.throws(() => C.crypto.openAes(C.crypto.hexToBytes(carolEpoch1Key), epoch2Letter.groupNonce, epoch2Letter.groupCt));

  // Verify addCircleMember (re-adds Carol at epoch 3 without leaking epoch 2) and leaveCircle
  on(A);
  A.st.useFlyingTomato.getState().addCircleMember(circle1.id, C.addr);
  await new Promise((r) => setTimeout(r, 80));
  await runPulse(C);
  on(C);
  const carolCircle3 = C.st.useFlyingTomato.getState().circles.find((c) => c.id === circle1.id);
  assert.ok(carolCircle3.epochs.some((e) => e.n === 3), "Carol received epoch 3 upon re-add");
  assert.ok(!carolCircle3.epochs.some((e) => e.n === 2), "Carol was NOT granted epoch 2 historical key");
  C.st.useFlyingTomato.getState().leaveCircle(circle1.id);
  assert.equal(C.st.useFlyingTomato.getState().circles.some((c) => c.id === circle1.id), false, "Carol left the circle locally");
  await new Promise((r) => setTimeout(r, 80));
  await runPulse(A);
  await runPulse(B);
  on(A);
  assert.equal(A.st.useFlyingTomato.getState().circles.find((c) => c.id === circle1.id).epochs.at(-1).n, 4, "Alice rotated to epoch 4 after Carol left");

  // -------------------------------------------------------------------------
  // 4. KILL CONTAINER MID-SESSION -> Uninterrupted Serverless P2P!
  // -------------------------------------------------------------------------
  containerDown = true;

  // Verify container is genuinely dead
  on(A);
  await assert.rejects(A.fullnode.nodeReport(CONTAINER), /did not answer/);

  // 4a. Serverless P2P direct chat (after key rotation, container dead!)
  on(B);
  await B.st.useFlyingTomato.getState().sendDirect(A.addr, "serverless-dm while container is dead");
  await settlePair(B, A, 2);
  on(A);
  assert.ok(
    A.st.useFlyingTomato.getState().threads.find((t) => t.id === B.addr)?.messages.some((m) => m.body === "serverless-dm while container is dead"),
    "Alice received direct P2P message with container killed",
  );

  // 4b. Serverless P2P Circle messaging with container dead!
  on(A);
  A.st.useFlyingTomato.getState().sendCircle(circle1.id, "serverless-circle-msg during outage");
  await new Promise((r) => setTimeout(r, 80));
  await runPulse(B);
  on(B);
  assert.ok(
    B.st.useFlyingTomato.getState().threads.find((t) => t.id === circle1.id)?.messages.some((m) => m.body === "serverless-circle-msg during outage"),
    "Bobby received Circle message with container killed",
  );

  // 4c. Serverless direct file transfer + AES-GCM AAD tamper rejection
  on(A);
  const directBytes = bytesOf(120_000, 42);
  const directRef = await A.dir.shareFileTo(B.addr, directBytes, "outage-doc.bin", "application/octet-stream");
  on(B);
  assert.equal(await B.dir.fetchFileFrom(A.addr, directRef), true, "direct P2P file transfer succeeds while container is dead");
  const gotDirect = await B.files.openFile(directRef);
  assert.deepEqual(gotDirect, directBytes, "direct file matches byte-for-byte");
  // Tampering name or mime MUST fail AES-GCM AAD authentication!
  await assert.rejects(
    B.files.openFile({ ...directRef, name: "evil.exe" }),
    /tag|invalid|decrypt/i,
    "tampered ref.name must fail AES-GCM AAD verification",
  );
  await assert.rejects(
    B.files.openFile({ ...directRef, mime: "text/html" }),
    /tag|invalid|decrypt/i,
    "tampered ref.mime must fail AES-GCM AAD verification",
  );

  // 4d. Serverless Gossip discovery (Alice finds Diana via Bobby with container dead!)
  for (const p of [A, B, D]) {
    on(p);
    p.gossip.setGossipEnabled(true);
    p.presence.setPrivate(false);
  }
  on(A);
  let foundViaGossip = await A.gossip.findViaContacts("@dianasim", A.dir.boundSelf(), 0);
  if (foundViaGossip.length === 0) {
    await new Promise((r) => setTimeout(r, 600));
    on(A);
    foundViaGossip = await A.gossip.findViaContacts("@dianasim", A.dir.boundSelf(), 0);
  }
  assert.equal(foundViaGossip.length, 1, "Alice discovered Diana via gossip with container dead");
  assert.equal(foundViaGossip[0].handle, "dianasim");
  assert.equal(foundViaGossip[0].direct, D.dest);

  // 4e. Bounded retry queue for failed serverless sendNote when peer is temporarily off
  C.off = true;
  on(A);
  const okWhileOff = await A.dir.publishNote(A.st.useFlyingTomato.getState().secrets.edSecret, {
    type: "receipt",
    from: A.addr,
    fromName: "ALICESIM",
    to: C.addr,
    id: "rcpt-retry-1",
  });
  assert.equal(okWhileOff, false, "note fails while C is off and container is dead");
  assert.ok(A.dir.noteOutboxCount() >= 1, "failed note queued in bounded retry queue");
  C.off = false;
  await A.dir.flushOutbox(true);
  assert.equal(A.dir.noteOutboxCount(), 0, "queued note delivered once C came back online");

  // 4f. Serverless storm P2P fallback while container is dead
  on(A);
  await A.dir.publishStorm(A.st.useFlyingTomato.getState().secrets.edSecret, A.storm.bandwidthBulb({ id: A.addr, kbps: 48 }));
  const localStorm = await A.dir.pullStorm();
  assert.ok(localStorm.some((row) => row.id === A.addr && row.kbps === 48), "storm P2P fallback returns local contributor while container is dead");

  // -------------------------------------------------------------------------
  // 5. RESTORE CONTAINER -> Offline Mailbox Catch-Up + RS(4+2) Swarm File Recovery!
  // -------------------------------------------------------------------------
  containerDown = false;

  // 5a. Offline mailbox catch-up: turn Bobby OFF, Alice sends message, turn Bobby ON
  B.off = true;
  on(A);
  await A.st.useFlyingTomato.getState().sendDirect(B.addr, "offline-catchup-via-mailbox");
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(fs.existsSync(path.join(data, "mailbox", `${B.secrets.edPub}.json`)), "offline drop stored in container mailbox");
  B.off = false;
  await runPulse(B);
  on(B);
  assert.ok(
    B.st.useFlyingTomato.getState().threads.find((t) => t.id === A.addr)?.messages.some((m) => m.body === "offline-catchup-via-mailbox"),
    "Bobby caught up on offline mailbox message after container restored",
  );

  // 5b. Encrypted Data Swarm file sharing (multi-piece > 468,000 B AND RS(4+2) recovery with 2 missing shards per stripe!)
  on(A);
  const largeBytes = bytesOf(520_000, 99); // > 468,000 B -> spans 2 swarm pieces!
  const sealedLarge = await A.files.sealFile(largeBytes, "archive.dat", "application/octet-stream");
  const published = await A.files.publishSwarmFile(sealedLarge, [CONTAINER]);
  assert.equal(published.pieces.length, 2, "520 KB file splits into 2 pieces <= 468,000 B");
  assert.equal(published.uploaded, 1);
  assert.ok(A.files.isFileRef(published.ref));

  // Simulate catastrophic 2-shard loss per stripe (drop shard 0 AND shard 1 of EVERY stripe in /v1/swarm/:id!)
  // while Alice's phone is completely OFF, proving RS(4+2) parity recovery across multi-piece swarm files!
  dropSwarmShards = true;
  droppedSwarmShardsCount = 0;
  A.off = true;
  on(B);
  const fetched = await B.dir.fetchFileFrom(A.addr, published.ref);
  dropSwarmShards = false;
  assert.equal(fetched, true, "fetchFileFrom falls back to fetchSwarmFile while sender is offline and recovers despite 2 missing shards/stripe");
  assert.ok(droppedSwarmShardsCount >= 500, `dropped ${droppedSwarmShardsCount} data shards (2 per stripe) and still recovered via RS(4+2) parity`);
  const recoveredLarge = await B.files.openFile(published.ref);
  assert.ok(recoveredLarge, "recovered multi-piece swarm file decrypts cleanly");
  assert.equal(recoveredLarge.length, largeBytes.length);
  assert.deepEqual(recoveredLarge.subarray(0, 128), largeBytes.subarray(0, 128));
  assert.deepEqual(recoveredLarge.subarray(-128), largeBytes.subarray(-128));
  A.off = false;

  // 5c. Live container /v1/storm + cleanMarket preservation + legacyClearnet()===false
  on(B);
  assert.equal(B.dir.legacyClearnet(), false, "legacyClearnet() remains strictly false");
  await B.dir.publishStorm(B.secrets.edSecret, B.storm.bandwidthBulb({ id: B.addr, kbps: 64 }));
  on(C);
  const liveStorm = await C.dir.pullStorm();
  assert.ok(liveStorm.reduce((s, r) => s + r.kbps, 0) >= 64, "pullStorm reads live container /v1/storm pool");

  const cleaned = B.dir.cleanMarket({
    v: 1,
    id: "shop-1",
    host: "bobbysim",
    child: "ab".repeat(64),
    title: "Bobby's Shop",
    items: [{ id: "i1", name: "Item", kind: "digital", price: "0.1", unit: "SOL", image: "" }],
    edPub: B.secrets.edPub,
    sig: "cd".repeat(64),
    proof: { chain: "sol", tx: "sig123", payer: "payer123" },
  });
  assert.equal(cleaned.edPub, B.secrets.edPub, "cleanMarket preserves edPub");
  assert.equal(cleaned.sig, "cd".repeat(64), "cleanMarket preserves sig");
  assert.deepEqual(cleaned.proof, { chain: "sol", tx: "sig123", payer: "payer123" }, "cleanMarket preserves proof");
});

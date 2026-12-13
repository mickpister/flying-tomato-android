// Calls and bandwidth: relayed calls through a container that sees only ciphertext, the measured slot cap and its
// refusal, group calls of up to 10, the call screen's states, the router's bandwidth class from measurements, and the
// jitter buffer against the fake bridge's latency, jitter and loss.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { CONTAINER, closeAll, haveNode, net, nodeDir, on, phone, relays } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";
const R = haveNode ? await import(pathToFileURL(path.join(nodeDir, "relay.mjs")).href) : null;

const C = haveNode ? await phone("cora") : null;
const D = haveNode ? await phone("dov") : null;
const E = haveNode ? await phone("ezra") : null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const box = { relay: null, seen: [] };

/** x knows y's card (with or without y's direct address) and both signed each other's keys. */
function contacts(x, y, direct) {
  on(x);
  x.rollup.rememberCard({ ...y.rollup.buildCard(y.self, [CONTAINER]), ...(direct ? { direct: y.dest } : {}) }, { pin: true });
  x.keyring.signContact(y.address, { edPub: y.self.edPub, xPub: y.self.xPub, kemPub: y.self.kemPub, handle: y.self.handle });
}

const heard = new Map();
if (haveNode) {
  box.relay = new R.Relay({ uploadKbps: 2000 }); // 12 slots
  relays.set(CONTAINER, box);
  for (const p of [C, D, E]) {
    on(p);
    p.signIn();
    p.seeds.addSeed(CONTAINER, "test");
    p.keyring.bindKeyring(new Uint8Array(32).fill(p.name.length + 40), { edSecret: p.self.edSecret, edPub: p.self.edPub, xPub: p.self.xPub, kemPub: p.self.kemPub, handle: p.self.handle });
    p.bw = await p.load("bandwidth.ts");
    p.jitter = await p.load("jitter.ts");
    p.relayc = await p.load("relay.ts");
    p.calls = await p.load("callstatus.ts");
    heard.set(p, []);
    p.dir.joinCallRelay(p.self.edSecret, p.address, (packet) => heard.get(p).push(packet));
  }
  // nobody publishes a direct address: every call between them must go through the container
  for (const [x, y] of [[C, D], [D, C], [C, E], [E, C], [D, E], [E, D]]) contacts(x, y, false);
}
const kinds = (p) => heard.get(p).map((x) => x.kind);

test("the measured capacity formula: min(50, floor(upload x 0.6 / 100)), 15 until measured; a room of n takes n(n-1)/2", { skip }, () => {
  assert.equal(R.slotsFor(0), 15);
  assert.equal(R.slotsFor(undefined), 15);
  assert.equal(R.slotsFor(1000), 6);
  assert.equal(R.slotsFor(2500), 15);
  assert.equal(R.slotsFor(8333), 49);
  assert.equal(R.slotsFor(100_000), 50);
  assert.equal(R.slotsFor(100), 0);
  assert.equal(R.costOf(2), 1);
  assert.equal(R.costOf(10), 45);
  assert.equal(new R.Relay().status().measured, "default");
  assert.equal(new R.Relay({ operatorKbps: 5000 }).status().slots, 30);
});

test("a relayed call: invite by sealed note, frames through the container, which sees only ciphertext", { skip }, async () => {
  on(C);
  C.dir.pushCall({ kind: "offer", from: C.address, to: D.address, fromName: "Cora", envelope: { sealed: "for dov only" } });
  for (let i = 0; i < 100 && C.dir.callStatus(D.address)?.phase !== "ringing"; i++) await wait(20);
  assert.deepEqual({ ...C.dir.callStatus(D.address), at: 0 }, { key: D.address, at: 0, phase: "ringing", route: "relayed", outgoing: true });
  assert.equal(box.relay.status().used, 1);
  on(D);
  await D.dir.pollCalls(); // the invite waits in dov's container mailbox
  assert.deepEqual(kinds(D), ["offer"]);
  const offer = heard.get(D)[0];
  assert.equal(offer.via.seat, 1);
  assert.deepEqual(offer.members, [C.address, D.address]);
  assert.equal(D.dir.callStatus(C.address).phase, "ringing");
  assert.equal(D.dir.callStatus(C.address).route, "relayed");
  D.dir.pushCall({ kind: "answer", from: D.address, to: C.address });
  for (let i = 0; i < 100 && C.dir.callStatus(D.address)?.phase !== "connected"; i++) await wait(20);
  assert.equal(C.dir.callStatus(D.address).phase, "connected");
  assert.equal(C.dir.callStatus(D.address).route, "relayed");
  const SECRET = "opus-frame-payload-that-must-stay-sealed";
  on(C);
  for (let seq = 0; seq < 10; seq++) C.dir.pushCall({ kind: "frame", from: C.address, to: D.address, seq, nonce: "n", ct: SECRET });
  on(D);
  D.dir.pushCall({ kind: "frame", from: D.address, to: C.address, seq: 0, nonce: "n", ct: SECRET });
  await wait(80);
  assert.equal(heard.get(D).filter((p) => p.kind === "frame").length, 10);
  assert.equal(heard.get(C).filter((p) => p.kind === "frame").length, 1);

  // everything the container was handed: relay lines of base64 ciphertext and pings, nothing readable
  assert.ok(box.seen.length >= 12);
  const all = box.seen.join("\n");
  for (const secret of [SECRET, "frame", "answer", "cora", "dov", "flyingtomato", C.self.edPub, D.self.edPub, offer.via.key]) {
    assert.ok(!all.includes(secret), `the container never sees ${secret.slice(0, 20)}`);
  }
  for (const line of box.seen) assert.match(line, /^FT1 (relay [0-9*] [A-Za-z0-9+/=]+|rtt-ping \d+)$/);
  // and a frame the container alters does not open: it is dropped, not played
  const tampered = box.seen.find((l) => l.startsWith("FT1 relay 1 "));
  const payload = tampered.split(" ")[3];
  on(C);
  assert.equal(C.relayc.openFrom(offer.via.key, payload.slice(0, -4) + (payload.endsWith("AAAA") ? "BBBB" : "AAAA")), null);
});

test("a full container refuses a new call in plain words and the running call is not degraded", { skip }, async () => {
  box.relay.samples = [200]; // measured: 200 kbit/s -> 1 slot, and the call above holds it
  assert.deepEqual([box.relay.status().slots, box.relay.status().free], [1, 0]);
  on(C);
  C.dir.pushCall({ kind: "offer", from: C.address, to: E.address, fromName: "Cora", envelope: {} });
  for (let i = 0; i < 100 && C.dir.callStatus(E.address)?.phase !== "full"; i++) await wait(20);
  const st = C.dir.callStatus(E.address);
  assert.equal(st.phase, "full");
  assert.equal(st.message, "This container is carrying as many calls as it can. Try a direct call or another container.");
  assert.deepEqual(C.calls.describeCall(st).actions, ["try-direct", "retry", "dismiss"]);
  assert.equal(box.relay.status().refused, 1);
  // the running call still carries every frame
  const before = heard.get(D).filter((p) => p.kind === "frame").length;
  for (let seq = 10; seq < 20; seq++) C.dir.pushCall({ kind: "frame", from: C.address, to: D.address, seq, nonce: "n", ct: "c" });
  await wait(80);
  assert.equal(heard.get(D).filter((p) => p.kind === "frame").length, before + 10);
  // "Try a direct call" with no direct address says so, plainly
  C.dir.pushCall({ kind: "offer", from: C.address, to: E.address, fromName: "Cora", envelope: {}, prefer: "direct" });
  for (let i = 0; i < 100 && C.dir.callStatus(E.address)?.phase === "full"; i++) await wait(20);
  assert.equal(C.dir.callStatus(E.address).phase, "no-direct");
  // hanging up frees the slot
  C.dir.pushCall({ kind: "hangup", from: C.address, to: D.address });
  for (let i = 0; i < 100 && box.relay.status().used > 0; i++) await wait(20);
  assert.equal(box.relay.status().used, 0);
  assert.equal(C.dir.callStatus(D.address).phase, "ended");
  box.relay.samples = [];
});

test("busy and declined reach the caller as their own states", { skip }, async () => {
  box.relay.samples = [5000];
  on(C);
  C.dir.pushCall({ kind: "offer", from: C.address, to: D.address, fromName: "Cora", envelope: {} });
  for (let i = 0; i < 100 && C.dir.callStatus(D.address)?.phase !== "ringing"; i++) await wait(20);
  on(D);
  await D.dir.pollCalls();
  D.dir.pushCall({ kind: "decline", from: D.address, to: C.address });
  for (let i = 0; i < 100 && C.dir.callStatus(D.address)?.phase !== "declined"; i++) await wait(20);
  assert.equal(C.dir.callStatus(D.address).phase, "declined");
  assert.equal(C.calls.describeCall(C.dir.callStatus(D.address)).title, "Declined");

  // dov is on a call with ezra; cora's call gets "busy" back
  on(E);
  E.dir.pushCall({ kind: "offer", from: E.address, to: D.address, fromName: "Ezra", envelope: {} });
  for (let i = 0; i < 100 && E.dir.callStatus(D.address)?.phase !== "ringing"; i++) await wait(20);
  on(D);
  await D.dir.pollCalls();
  D.dir.pushCall({ kind: "answer", from: D.address, to: E.address });
  for (let i = 0; i < 100 && E.dir.callStatus(D.address)?.phase !== "connected"; i++) await wait(20);
  on(C);
  C.dir.pushCall({ kind: "offer", from: C.address, to: D.address, fromName: "Cora", envelope: {} });
  for (let i = 0; i < 100 && C.dir.callStatus(D.address)?.phase !== "ringing"; i++) await wait(20);
  on(D);
  await D.dir.pollCalls();
  for (let i = 0; i < 100 && C.dir.callStatus(D.address)?.phase !== "busy"; i++) await wait(20);
  assert.equal(C.dir.callStatus(D.address).phase, "busy");
  on(E);
  E.dir.pushCall({ kind: "hangup", from: E.address, to: D.address });
  await wait(50);
});

test("group fan-out: a room of 10 carries each sender's frame to the 9 others; the 11th is refused", { skip }, async () => {
  box.relay.samples = [10_000]; // 50 slots: a room of 10 takes 45
  for (let i = 0; i < 50 && box.relay.status().used > 0; i++) await wait(20);
  assert.equal(box.relay.status().used, 0, "every earlier call gave its slots back");
  on(C);
  const t = C.relayc.newTicket(CONTAINER, 10);
  const got = Array.from({ length: 10 }, () => []);
  const links = [];
  for (let seat = 0; seat < 10; seat++) links.push(await C.relayc.joinRelay(t, seat, (from, plain) => got[seat].push(`${from}:${plain}`)));
  assert.equal(box.relay.status().used, 45);
  await assert.rejects(C.relayc.joinRelay(t, 10, () => undefined), (err) => err.reason === "too-many" && err.message === "A group call holds up to 10 people. This one is full.");
  await assert.rejects(C.relayc.joinRelay(C.relayc.newTicket(CONTAINER, 11), 0, () => undefined), /up to 10 people/);
  // a second room of 10 does not fit beside the first: refused, and the first keeps working
  await assert.rejects(C.relayc.joinRelay(C.relayc.newTicket(CONTAINER, 10), 0, () => undefined), (err) => err.reason === "full");
  for (const [seat, link] of links.entries()) link.send("*", `hello from ${seat}`);
  await wait(80);
  for (let seat = 0; seat < 10; seat++) {
    assert.equal(got[seat].length, 9, `seat ${seat} heard the 9 others`);
    assert.ok(!got[seat].some((row) => row.startsWith(`${seat}:`)), "nobody hears themself");
  }
  for (const link of links) link.close();
  await wait(30);
  assert.equal(box.relay.status().used, 0);

  // the phone refuses an 11th person before it sends anything
  const many = Array.from({ length: 10 }, (_, i) => `p${i}@flyingtomato`);
  await assert.rejects(C.dir.placeGroupCall(many, {}), /up to 10 people/);
  const st = C.dir.callStatuses().find((s) => s.phase === "too-many");
  assert.match(st.message, /You picked 11 people/);
});

async function groupOfThree(route) {
  on(C);
  const offers = Object.fromEntries([D, E].map((p) => [p.address, { kind: "offer", from: C.address, to: p.address, fromName: "Cora", envelope: {} }]));
  const id = await C.dir.placeGroupCall([D.address, E.address], offers, route === "direct" ? "direct" : undefined);
  assert.equal(C.dir.callStatus(id).phase, "ringing", JSON.stringify(C.dir.callStatus(id)));
  assert.equal(C.dir.callStatus(id).route, route === "direct" ? "direct" : "relayed");
  for (const p of [D, E]) {
    on(p);
    if (route !== "direct") await p.dir.pollCalls();
    for (let i = 0; i < 50 && !heard.get(p).some((x) => x.group === id); i++) await wait(20);
    assert.ok(heard.get(p).some((x) => x.kind === "offer" && x.group === id));
    p.dir.pushCall({ kind: "answer", from: p.address, to: "*", group: id });
  }
  await wait(100);
  assert.equal(C.dir.callStatus(id).phase, "connected");
  on(D);
  D.dir.pushCall({ kind: "frame", from: D.address, to: "*", group: id, seq: 1, nonce: "n", ct: "d" });
  on(E);
  E.dir.pushCall({ kind: "frame", from: E.address, to: "*", group: id, seq: 1, nonce: "n", ct: "e" });
  on(C);
  C.dir.pushCall({ kind: "frame", from: C.address, to: "*", group: id, seq: 1, nonce: "n", ct: "c" });
  await wait(150);
  const frames = (p) => heard.get(p).filter((x) => x.kind === "frame" && x.group === id).map((x) => x.ct).sort();
  assert.deepEqual(frames(C), ["d", "e"]);
  assert.deepEqual(frames(D), ["c", "e"]);
  assert.deepEqual(frames(E), ["c", "d"]);
  on(C);
  C.dir.pushCall({ kind: "hangup", from: C.address, to: "*", group: id });
  await wait(100);
  on(D);
  assert.equal(D.dir.callStatus(id).phase, "ended");
}

test("a group of three through the container: every frame reaches the two others", { skip }, async () => {
  await groupOfThree("relay");
});

test("a group of three with no container: the host's phone passes frames between its contacts", { skip }, async () => {
  // direct addresses now known to the host and from the members to the host
  for (const [x, y] of [[C, D], [C, E], [D, C], [E, C]]) contacts(x, y, true);
  await groupOfThree("direct");
});

test("the router's bandwidth class comes from measured upload, and changes only when the class does", { skip }, () => {
  on(C);
  const bw = C.bw;
  assert.equal(bw.chooseClass(5000, 2, "L"), "L", "too few samples: no change");
  assert.equal(bw.chooseClass(200, 5, "L"), "L");
  assert.equal(bw.chooseClass(3000, 5, "L"), "O");
  assert.equal(bw.chooseClass(30_000, 5, "L"), "P");
  assert.equal(bw.chooseClass(1800, 5, "O"), "O", "inside the margin: stays");
  assert.equal(bw.chooseClass(1200, 5, "O"), "L");
  const asked = [];
  globalThis.Tomato.i2pBandwidth = (cls) => {
    asked.push(cls);
    return "changed";
  };
  bw.resetBandwidth();
  for (const kbps of [3000, 3200, 2900]) bw.noteThroughput("up", (kbps * 1000) / 8, 1_000_000);
  bw.noteThroughput("up", 10_000_000, 1000); // too short to count
  for (const kbps of [3100, 3300]) bw.noteThroughput("up", (kbps * 1000) / 8, 1_000_000);
  assert.deepEqual(asked, ["O"], "asked once, when the third sample made it O");
  assert.equal(bw.bandwidthStatus().cls, "O");
  assert.equal(bw.bandwidthStatus().applied, "O");
  assert.equal(bw.bandwidthStatus().upSamples, 5);
  delete globalThis.Tomato.i2pBandwidth;
});

test("a probe measures the container's upload (its slots) and this phone's upload, paced by acks", { skip }, async () => {
  box.relay.samples = [];
  net.latencyMs = 5;
  on(C);
  C.bw.resetBandwidth();
  const out = await C.relayc.probeContainer(CONTAINER, 120 * 1024);
  net.latencyMs = 0;
  assert.ok(out.downKbps > 0 && out.upKbps > 0, JSON.stringify(out));
  assert.equal(box.relay.status().measured, "probe");
  assert.equal(box.relay.status().uploadKbps, out.downKbps);
  assert.equal(box.relay.status().slots, R.slotsFor(out.downKbps));
  assert.ok(out.rttMs >= 10, `round trip ${out.rttMs} ms over a 5 ms each-way link`);
});

/** Plays a recorded arrival trace through a jitter buffer on a 20 ms clock. */
function playout(J, arrivals, rtt) {
  const buf = new J.JitterBuffer(20, rtt);
  const start = arrivals[0].at;
  const end = arrivals.at(-1).at + 3000;
  let i = 0;
  let maxTarget = 0;
  let live = null; // the stats while audio was still arriving, before the call's end drains the buffer
  for (let t = start; t <= end; t += 20) {
    while (i < arrivals.length && arrivals[i].at <= t) {
      buf.push(arrivals[i].seq, arrivals[i].seq, arrivals[i].at);
      i += 1;
    }
    buf.pop();
    if (i < arrivals.length) {
      live = buf.stats();
      maxTarget = Math.max(maxTarget, live.targetMs);
    }
  }
  return { ...buf.stats(), targetMs: live.targetMs, underruns: live.underruns, maxTarget };
}

async function trace(latencyMs, jitterMs, loss) {
  for (const [x, y] of [[C, D], [D, C]]) contacts(x, y, true);
  Object.assign(net, { latencyMs, jitterMs, loss, lossOf: (line) => line.includes('"kind":"frame"'), seed: 7 });
  heard.set(D, []);
  on(C);
  C.dir.pushCall({ kind: "offer", from: C.address, to: D.address, fromName: "Cora", envelope: {}, prefer: "direct" });
  for (let i = 0; i < 300 && C.dir.callStatus(D.address)?.phase !== "ringing"; i++) await wait(10);
  const arrivals = [];
  const sink = heard.get(D);
  const origPush = sink.push.bind(sink);
  sink.push = (p) => {
    if (p.kind === "frame") arrivals.push({ seq: p.seq, at: Date.now() });
    return origPush(p);
  };
  for (let seq = 0; seq < 120; seq++) {
    on(C);
    C.dir.pushCall({ kind: "frame", from: C.address, to: D.address, seq, nonce: "n", ct: "c" });
    await wait(20);
  }
  await wait(latencyMs + jitterMs + 200);
  on(D);
  const rtt = D.dir.callRtt(C.address) || C.dir.callRtt(D.address);
  on(C);
  C.dir.pushCall({ kind: "hangup", from: C.address, to: D.address });
  Object.assign(net, { latencyMs: 0, jitterMs: 0, loss: 0, lossOf: null });
  await wait(50);
  return { arrivals, rtt };
}

test("the jitter buffer sizes itself from the measured round trip and the link's jitter, and keeps audio flowing", { skip }, async () => {
  const fast = await trace(2, 0, 0);
  const slow = await trace(400, 300, 0.03);
  assert.ok(slow.rtt >= 800, `measured round trip ${slow.rtt} ms on a 400 ms each-way link`);
  assert.ok(slow.arrivals.length < 120 && slow.arrivals.length > 100, "some frames were lost on the way");
  const quick = playout(C.jitter, fast.arrivals, fast.rtt);
  const late = playout(C.jitter, slow.arrivals, slow.rtt);
  // the sender's 20 ms timer drifts when the machine is busy, so "small" has headroom; the slow link is what matters
  assert.ok(quick.targetMs <= 200, `a fast link keeps a small buffer (${quick.targetMs} ms)`);
  assert.ok(late.maxTarget >= Math.round(0.3 * slow.rtt), `the slow link's buffer (${late.maxTarget} ms) covers 30% of its ${slow.rtt} ms round trip`);
  assert.ok(late.maxTarget >= quick.targetMs + 150, `the slow link holds clearly more audio (${late.maxTarget} vs ${quick.targetMs} ms)`);
  const played = late.played + late.concealed;
  assert.ok(played >= 110, `nearly every frame slot was filled (${played})`);
  assert.ok(late.underruns <= 3, `few rebuffers (${late.underruns})`);
  assert.ok(late.concealed <= 10, `lost frames concealed (${late.concealed})`);
});

test("every call state has words and an action", { skip }, () => {
  on(C);
  const phases = ["idle", "connecting", "ringing", "connected", "no-direct", "declined", "busy", "full", "too-many", "failed", "ended"];
  for (const phase of phases) {
    for (const route of ["direct", "relayed"]) {
      const d = C.calls.describeCall({ phase, route, outgoing: true });
      assert.ok(d.title && d.detail && d.actions.length > 0, phase);
    }
  }
  assert.equal(C.calls.describeCall({ phase: "connected", route: "direct" }).title, "Connected directly");
  assert.equal(C.calls.describeCall({ phase: "connected", route: "relayed" }).title, "Connected through your container");
  assert.match(C.calls.DELAY_NOTE, /gaming does not work/);
});

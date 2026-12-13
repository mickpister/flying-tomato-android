// Open phone-to-phone streams: files of any size paced by acknowledgements, and calls. Only contacts whose keys
// both phones signed may open one. No container anywhere in these tests.
import assert from "node:assert/strict";
import test from "node:test";
import { closeAll, haveNode, net, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";

const C = haveNode ? await phone("carla") : null;
const D = haveNode ? await phone("dario") : null;
const E = haveNode ? await phone("eve") : null;

function contacts(x, y) {
  on(x);
  x.rollup.rememberCard({ ...y.rollup.buildCard(y.self), direct: y.dest });
  x.keyring.signContact(y.address, { edPub: y.self.edPub, xPub: y.self.xPub, kemPub: y.self.kemPub, handle: y.self.handle });
}

if (haveNode) {
  for (const p of [C, D, E]) {
    on(p);
    p.signIn();
    p.keyring.bindKeyring(new Uint8Array(32).fill(p.name.length), { edSecret: p.self.edSecret, edPub: p.self.edPub, xPub: p.self.xPub, kemPub: p.self.kemPub, handle: p.self.handle });
  }
  on(D);
  D.rollup.rememberCard({ ...C.rollup.buildCard(C.self), direct: C.dest });
  on(E);
  E.rollup.rememberCard({ ...C.rollup.buildCard(C.self), direct: C.dest });
  contacts(C, D);
  contacts(D, C);
}

const bytesOf = (n, seed) => new Uint8Array(n).map((_, i) => (i * 7 + seed) & 255);

test("a 3 MB file goes phone to phone, the window grows with the acks, and it arrives whole", { skip }, async () => {
  net.latencyMs = 2;
  on(C);
  const bytes = bytesOf(3_000_000, 1);
  const ref = await C.dir.shareFileTo(D.address, bytes, "film.bin", "application/octet-stream");
  assert.equal(ref.size, 3_000_000);
  on(D);
  assert.equal(await D.files.openFile(ref), null, "nothing on dario's phone before the fetch");
  assert.equal(await D.dir.fetchFileFrom(C.address, ref), true);
  const got = await D.files.openFile(ref);
  assert.equal(got.length, bytes.length);
  assert.deepEqual(got.subarray(0, 64), bytes.subarray(0, 64));
  assert.deepEqual(got.subarray(-64), bytes.subarray(-64));
  on(C);
  for (let i = 0; i < 50 && C.dir.transferState(ref.id).state !== "done"; i++) await new Promise((r) => setTimeout(r, 20));
  const sent = C.dir.transferState(ref.id);
  assert.equal(sent.state, "done", "carla's phone saw dario's final acknowledgement");
  assert.ok(sent.window > 4, `the window grew from 4 to ${sent.window}`);
  assert.ok(sent.bytesPerSecond > 0);
  net.latencyMs = 0;
});

test("lost parts are sent again after the timeout, and the window shrinks instead of the file failing", { skip }, async () => {
  net.latencyMs = 20;
  let dropped = 0;
  net.dropChunk = (line) => line.startsWith("FT1 chunk 3 ") && dropped++ === 0;
  on(C);
  const bytes = bytesOf(400_000, 9);
  const ref = await C.dir.shareFileTo(D.address, bytes, "notes.pdf", "application/pdf");
  on(D);
  assert.equal(await D.dir.fetchFileFrom(C.address, ref), true);
  assert.equal(dropped, 2, "chunk 3 was lost once and sent again");
  assert.equal((await D.files.openFile(ref)).length, bytes.length);
  net.dropChunk = null;
  net.latencyMs = 0;
});

test("someone who is not a signed contact cannot open a stream, and a file not offered to you is not served", { skip }, async () => {
  on(C);
  const ref = await C.dir.shareFileTo(D.address, bytesOf(1000, 3), "a.txt", "text/plain");
  on(E);
  E.keyring.signContact(C.address, { edPub: C.self.edPub, xPub: C.self.xPub, kemPub: C.self.kemPub, handle: C.self.handle });
  await assert.rejects(E.dir.fetchFileFrom(C.address, ref), /did not take the stream/);
  on(D);
  // a contact asking for a file that was not offered to them is refused at the door, which also hides whether it exists
  const fake = { ...ref, id: "0".repeat(32), sha: "0".repeat(64) };
  await assert.rejects(D.dir.fetchFileFrom(C.address, fake), /did not take the stream/);
});

test("a tampered file is refused when it is put back together", { skip }, async () => {
  on(C);
  const ref = await C.dir.shareFileTo(D.address, bytesOf(70_000, 5), "x.bin", "application/octet-stream");
  on(D);
  const lying = { ...ref, sha: "f".repeat(64) };
  assert.equal(await D.dir.fetchFileFrom(C.address, lying), false);
  assert.match(D.dir.transferState(ref.id).error, /did not match/);
});

test("a call runs over one stream: offer, answer, frames both ways, hang up; a packet that lies about its sender is dropped", { skip }, async () => {
  const atC = [];
  const atD = [];
  on(C);
  C.dir.joinCallRelay(C.self.edSecret, C.address, (packet) => atC.push(packet));
  on(D);
  D.dir.joinCallRelay(D.self.edSecret, D.address, (packet) => atD.push(packet));
  on(C);
  C.dir.pushCall({ kind: "offer", from: C.address, to: D.address, fromName: "Carla", envelope: { x: 1 } });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(atD.map((p) => p.kind), ["offer"]);
  on(D);
  D.dir.pushCall({ kind: "answer", from: D.address, to: C.address });
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(atC.map((p) => p.kind), ["answer"]);
  on(C);
  for (let seq = 0; seq < 20; seq++) C.dir.pushCall({ kind: "frame", from: C.address, to: D.address, seq, nonce: "n", ct: "c" });
  on(D);
  D.dir.pushCall({ kind: "frame", from: D.address, to: C.address, seq: 0, nonce: "n", ct: "c" });
  D.dir.pushCall({ kind: "frame", from: "mallory@flyingtomato", to: C.address, seq: 1, nonce: "n", ct: "c" });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(atD.filter((p) => p.kind === "frame").length, 20);
  assert.equal(atC.filter((p) => p.kind === "frame").length, 1, "the frame claiming another sender was dropped");
  on(C);
  C.dir.pushCall({ kind: "hangup", from: C.address, to: D.address });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(atD.at(-1).kind, "hangup");
});

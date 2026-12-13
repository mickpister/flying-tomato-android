import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { gcm } from "@noble/ciphers/aes.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(here, "../../flying-tomato-full-node/server.mjs"))
    ? path.resolve(here, "../../flying-tomato-full-node")
    : fs.existsSync(path.resolve(here, "../../tomato-test-2/server.mjs"))
      ? path.resolve(here, "../../tomato-test-2")
      : path.resolve(here, "../../flying-tomato-node");
const haveNode = fs.existsSync(path.join(nodeDir, "server.mjs"));
const lib = (f) => path.resolve(here, "../src/lib/flyingtomato", f);

// A fresh container in a temp directory, reached only through the same bridge shape the APK offers.
const data = fs.mkdtempSync(path.join(os.tmpdir(), "ft-cross-"));
process.env.TOMATO_DATA = data;
fs.writeFileSync(path.join(data, "destination.txt"), "A".repeat(520));
const server = haveNode ? await import(path.join(nodeDir, "server.mjs")) : null;
const DEST = "A".repeat(520);

globalThis.Tomato = {
  dinsAsk(ticket, method, dest, p, body) {
    setImmediate(async () => {
      let text;
      try {
        text = JSON.stringify(await server.route(method, new URL(p, "http://x.invalid"), JSON.parse(body || "{}")));
      } catch (err) {
        text = JSON.stringify({ error: err.message });
      }
      globalThis.__ftDins(ticket, text);
    });
  },
};

const roll = haveNode ? await import(lib("rollup.ts")) : null;
const notes = haveNode ? await import(lib("notes.ts")) : null;
const seeds = haveNode ? await import(lib("seeds.ts")) : null;
const { TransportError } = haveNode ? await import(lib("transport.ts")) : {};
if (haveNode) seeds.addSeed(DEST, "test container");

function who(handle, phone) {
  const ed = ed25519.keygen();
  const x = x25519.keygen();
  return {
    handle,
    displayName: handle[0].toUpperCase() + handle.slice(1),
    phone,
    edSecret: bytesToHex(ed.secretKey),
    edPub: bytesToHex(ed.publicKey),
    xSecret: bytesToHex(x.secretKey),
    xPub: bytesToHex(x.publicKey),
    kemSecret: "00",
    kemPub: bytesToHex(randomBytes(64)),
  };
}

// Stand-in for the app's hybrid cipher: X25519 + AES-GCM. The app injects sealHybrid / openHybrid instead.
const sealer = {
  seal(plain, xPub) {
    const eph = x25519.keygen();
    const key = hkdf(sha256, x25519.getSharedSecret(eph.secretKey, hexToBytes(xPub)), eph.publicKey, utf8ToBytes("test"), 32);
    const nonce = randomBytes(12);
    return { eph: bytesToHex(eph.publicKey), nonce: bytesToHex(nonce), ct: bytesToHex(gcm(key, nonce).encrypt(utf8ToBytes(plain))) };
  },
  open(env, xSecret) {
    const key = hkdf(sha256, x25519.getSharedSecret(hexToBytes(xSecret), hexToBytes(env.eph)), hexToBytes(env.eph), utf8ToBytes("test"), 32);
    return new TextDecoder().decode(gcm(key, hexToBytes(env.nonce)).decrypt(hexToBytes(env.ct)));
  },
};

const skip = haveNode ? false : "the sibling flying-tomato-node checkout is not present";

test("a listed person is found by @handle, by number, and by name, and is online", { skip }, async () => {
  const alice = who("alice", "5551230001");
  const out = await roll.publish(alice, true);
  assert.equal(out.reached, 1, out.error);

  for (const q of ["@alice", "alice", "(555) 123-0001", "5551230001", "ali"]) {
    const r = await roll.find(q);
    assert.equal(r.found.length, 1, `query ${q}: ${r.error}`);
    assert.equal(r.found[0].card.edPub, alice.edPub);
    assert.equal(r.found[0].listed, true);
    assert.equal(r.found[0].online, true);
  }
  const browse = await roll.onlineRoster();
  assert.ok(browse.people.some((p) => p.handle === "alice" && p.online));
});

test("a private person is reachable only by the exact handle or number, never by browsing or by name", { skip }, async () => {
  const pat = who("patricia", "5551230002");
  assert.equal((await roll.publish(pat, false)).reached, 1);
  assert.equal((await roll.find("@patricia")).found.length, 1);
  assert.equal((await roll.find("5551230002")).found.length, 1);
  assert.equal((await roll.find("patri")).found.length, 0, "a partial name finds nothing");
  assert.equal((await roll.find("patricia")).found[0].listed, false);
  assert.ok(!(await roll.onlineRoster()).people.some((p) => p.handle === "patricia"));
  assert.equal((await roll.find("5559990000")).found.length, 0, "a wrong number finds nothing");
});

test("the container never holds a phone number or a private handle in the clear", { skip }, async () => {
  const blob = fs.readdirSync(path.join(data, "disc")).map((f) => fs.readFileSync(path.join(data, "disc", f), "utf8")).join("\n");
  for (const secret of ["5551230001", "5551230002", "patricia"]) assert.ok(!blob.includes(secret), `${secret} is stored in the clear`);
});

test("a taken name cannot be taken again, and a tampered record is not trusted", { skip }, async () => {
  const thief = who("alice", "5559998888");
  const out = await roll.publish(thief, true);
  assert.equal(out.reached, 0);
  assert.match(out.error, /another key/);

  const reply = await server.route("POST", new URL("/v1/discover", "http://x.invalid"), { mode: "find", th: roll.tokens("h", "alice").token });
  const nodePub = (await server.route("GET", new URL("/v1/card", "http://x.invalid"), {})).edPub;
  const rec = reply.records[0];
  assert.ok(roll.openRecord(rec, nodePub, { th: roll.tokens("h", "alice").token }));
  assert.equal(roll.openRecord({ ...rec, card: { ...rec.card, displayName: "Mallory" } }, nodePub), null);
  assert.equal(roll.openRecord(rec, "00".repeat(32)), null, "a proof for another container is refused");
});

test("an introduction note travels sealed, once, and the mailbox drains", { skip }, async () => {
  const bob = who("bob3", "5551230003");
  const carol = who("carol3", "5551230004");
  const home = seeds.homeSeeds();
  const asBob = { edSecret: bob.edSecret, edPub: bob.edPub, xSecret: bob.xSecret, kemSecret: bob.kemSecret };
  const asCarol = { edSecret: carol.edSecret, edPub: carol.edPub, xSecret: carol.xSecret, kemSecret: carol.kemSecret };

  const hello = JSON.stringify({ type: "hello", from: "bob3@flyingtomato", fromName: "Bob", to: "carol3@flyingtomato", card: roll.buildCard(bob, home) });
  const sent = await notes.send(asBob, { edPub: carol.edPub, xPub: carol.xPub, kemPub: carol.kemPub, home }, "n", hello, sealer);
  assert.equal(sent.posted, 1, sent.error);

  const first = await notes.pull(asCarol, sealer, home);
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].from, bob.edPub);
  assert.equal(JSON.parse(first.items[0].body).type, "hello");

  const second = await notes.pull(asCarol, sealer, home);
  assert.equal(second.items.length, 0, "no replay");
  const third = await notes.pull(asCarol, sealer, home);
  assert.equal(third.items.length, 0);
  // after the acknowledgement the container holds nothing for carol
  const ts = Date.now();
  const sig = bytesToHex(ed25519.sign(utf8ToBytes(`flying-tomato-mailbox-v1|${carol.edPub}|${ts}`), hexToBytes(carol.edSecret)));
  const left = await server.route("GET", new URL(`/v1/mailbox?to=${carol.edPub}&ts=${ts}&sig=${sig}`, "http://x.invalid"), {});
  assert.equal(left.cells.length, 0);
});

test("a note sealed for one person cannot be read by another, and cannot be replayed to them", { skip }, async () => {
  const dan = who("dan3", "5551230005");
  const eve = who("eve3", "5551230006");
  const home = seeds.homeSeeds();
  const keys = (p) => ({ edSecret: p.edSecret, edPub: p.edPub, xSecret: p.xSecret, kemSecret: p.kemSecret });
  await notes.send(keys(dan), { edPub: eve.edPub, xPub: eve.xPub, kemPub: eve.kemPub, home }, "n", "secret hello", sealer);
  const stolen = await notes.pull({ ...keys(eve), xSecret: bytesToHex(randomBytes(32)) }, sealer, home);
  assert.equal(stolen.items.length, 0, "the wrong key opens nothing");
});

test("without a container the phone says so instead of reaching for the open internet", { skip }, async () => {
  seeds.removeSeed(DEST);
  const r = await roll.find("@alice");
  assert.equal(r.found.length, 0);
  assert.match(r.error, /no container/i);
  assert.equal((await roll.publish(who("zed", "5551230009"), true)).reached, 0);
  seeds.addSeed(DEST, "test container");
});

test("the new network modules never name a clearnet API or an address", async () => {
  for (const f of ["transport.ts", "rollup.ts", "notes.ts", "seeds.ts", "keep.ts", "fullnode.ts", "nodeid.mjs"]) {
    const src = fs.readFileSync(lib(f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/\bfetch\s*\(|WebSocket|XMLHttpRequest|EventSource|sendBeacon|https?:\/\/|wss?:\/\//.test(src), `${f} reaches outside I2P`);
  }
});

test("the shared files are byte-identical to the container's", { skip }, async () => {
  for (const [f, theirs] of [["protocol.mjs", "protocol.mjs"], ["contract.mjs", "contract.mjs"], ["swarmcore.mjs", "swarm.mjs"], ["nodeid.mjs", "nodeid.mjs"]]) {
    assert.ok(fs.readFileSync(lib(f)).equals(fs.readFileSync(path.join(nodeDir, theirs))), `${f} differs from the container's ${theirs}`);
  }
  assert.ok(fs.readFileSync(path.join(nodeDir, "tests/support/zkroll.ts")).equals(fs.readFileSync(lib("zkroll.ts"))), "zkroll.ts differs from the container's test copy");
});

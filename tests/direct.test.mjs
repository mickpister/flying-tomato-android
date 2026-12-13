// Phone-to-phone rules that need no screen: the phrase-anchored I2P key, the one-line protocol, signed cards.
// When an i2pd with SAM on 127.0.0.1:7656 is running, the key layout is also checked against the real router.
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { b32Of, b32OfDestination, fromI2pBase64, i2pInfo, i2pKeysFrom, isDestination, DEST_BYTES, PRIV_BYTES } from "../src/lib/flyingtomato/i2pkey.ts";
import { answerLine, LINE_MAX } from "../src/lib/flyingtomato/direct.ts";

const material = (seed) => new Uint8Array(96).map((_, i) => (i * 31 + seed) & 255);

test("the phrase-derived key has i2pd's type 7 / crypto 4 layout and is the same every time", () => {
  const a = i2pKeysFrom(material(1));
  const b = i2pKeysFrom(material(1));
  const c = i2pKeysFrom(material(2));
  assert.deepEqual(a, b);
  assert.notEqual(a.dest, c.dest);
  const dest = fromI2pBase64(a.dest);
  const priv = fromI2pBase64(a.priv);
  assert.equal(dest.length, DEST_BYTES);
  assert.equal(priv.length, PRIV_BYTES);
  assert.deepEqual([...dest.subarray(384)], [5, 0, 4, 0, 7, 0, 4]);
  assert.deepEqual(priv.subarray(0, DEST_BYTES), dest);
  assert.deepEqual(ed25519.getPublicKey(priv.subarray(PRIV_BYTES - 32)), dest.subarray(352, 384));
  assert.match(a.b32, /^[a-z2-7]{52}\.b32\.i2p$/);
  assert.equal(b32OfDestination(a.dest), a.b32);
  assert.equal(b32Of(dest), a.b32);
  assert.ok(isDestination(a.dest));
  assert.ok(!isDestination(a.b32));
  assert.ok(!isDestination("x".repeat(500) + "!"));
  assert.equal(i2pInfo(0), "flying-tomato/i2p/v1");
  assert.equal(i2pInfo(3), "flying-tomato/i2p/v1/3");
  assert.throws(() => i2pInfo(-1));
});

const handlers = (over = {}) => ({ present: () => true, wire: () => true, card: () => '{"card":1}', ...over });

test("every inbound line gets exactly one reply line, and nothing else answers", () => {
  assert.equal(answerLine("FT1 ping", handlers()), "FT1 pong");
  assert.equal(answerLine("FT1 ping", handlers({ present: () => false })), "FT1 away");
  assert.equal(answerLine("FT1 card {}", handlers({ present: () => false })), "FT1 away");
  assert.equal(answerLine("FT1 card {}", handlers()), 'FT1 card {"card":1}');
  assert.equal(answerLine("FT1 card {}", handlers({ card: () => null })), "FT1 refused");
  assert.equal(answerLine("FT1 wire {}", handlers()), "FT1 accepted");
  assert.equal(answerLine("FT1 wire {}", handlers({ wire: () => false })), "FT1 refused");
  assert.equal(answerLine("FT1 wire not-json", handlers({ wire: (raw) => raw !== undefined })), "FT1 refused");
  assert.equal(answerLine("FT1 wire {}", handlers({ wire: () => { throw new Error("x"); } })), "FT1 refused");
  assert.equal(answerLine("FT1 hello @alice", handlers()), "FT1 accepted");
  assert.equal(answerLine("FT1 shell rm", handlers()), "FT1 unknown");
  assert.equal(answerLine("GET / HTTP/1.1", handlers()), "FT1 unknown");
  assert.equal(answerLine(`FT1 wire ${"x".repeat(LINE_MAX)}`, handlers()), "FT1 unknown");
});

test("the direct module opens no connection of its own", async () => {
  const fs = await import("node:fs");
  for (const file of ["direct.ts", "i2pkey.ts"]) {
    const text = fs.readFileSync(new URL(`../src/lib/flyingtomato/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /\bfetch\(|WebSocket|XMLHttpRequest|https?:\/\//, file);
  }
});

// ------------------------------------------------------------- real router

const samUp = await new Promise((resolve) => {
  const s = net.connect(7656, "127.0.0.1");
  s.once("connect", () => (s.destroy(), resolve(true)));
  s.once("error", () => resolve(false));
});
const noRouter = samUp ? false : "no i2pd with SAM on 127.0.0.1:7656";

function samLines(commands, ms = 45000) {
  return new Promise((resolve, reject) => {
    const s = net.connect(7656, "127.0.0.1");
    let buf = "";
    const out = [];
    let i = 0;
    const next = () => (i < commands.length ? s.write(`${commands[i++]}\n`) : (s.destroy(), resolve(out)));
    s.on("connect", next);
    s.on("data", (d) => {
      buf += d;
      let at;
      while ((at = buf.indexOf("\n")) >= 0) {
        out.push(buf.slice(0, at));
        buf = buf.slice(at + 1);
        next();
      }
    });
    s.on("error", reject);
    setTimeout(() => (s.destroy(), reject(new Error(`SAM timeout after ${JSON.stringify(out)}`))), ms);
  });
}

test("i2pd's own generated keys share our layout", { skip: noRouter }, async () => {
  const [, made] = await samLines(["HELLO VERSION MIN=3.1 MAX=3.1", "DEST GENERATE SIGNATURE_TYPE=7 CRYPTO_TYPE=4"]);
  const pub = fromI2pBase64(/PUB=(\S+)/.exec(made)[1]);
  const priv = fromI2pBase64(/PRIV=(\S+)/.exec(made)[1]);
  assert.equal(pub.length, DEST_BYTES);
  assert.equal(priv.length, PRIV_BYTES);
  assert.deepEqual([...pub.subarray(384)], [5, 0, 4, 0, 7, 0, 4]);
  assert.deepEqual(ed25519.getPublicKey(priv.subarray(PRIV_BYTES - 32)), pub.subarray(352, 384));
});

test("i2pd opens a session on the phrase-derived key and names it exactly as we computed", { skip: noRouter }, async () => {
  const keys = i2pKeysFrom(material(Date.now() & 255));
  const id = `t${Date.now() % 1e6}`;
  // zero-hop tunnels so the session is ready without other routers; the app itself never sets these
  const [, created, named] = await samLines([
    "HELLO VERSION MIN=3.1 MAX=3.1",
    `SESSION CREATE STYLE=STREAM ID=${id} DESTINATION=${keys.priv} SIGNATURE_TYPE=7 inbound.length=0 outbound.length=0`,
    "NAMING LOOKUP NAME=ME",
  ]);
  assert.match(created, /RESULT=OK/);
  assert.equal(/VALUE=(\S+)/.exec(named)?.[1], keys.dest);
});

test("a silent accept gets no status line, so both sides accept with SILENT=false", { skip: noRouter }, async () => {
  const id = `s${Date.now() % 1e6}`;
  const keys = i2pKeysFrom(material(7));
  const control = net.connect(7656, "127.0.0.1");
  let got = "";
  control.on("data", (d) => (got += d));
  control.write("HELLO VERSION MIN=3.1 MAX=3.1\n");
  control.write(`SESSION CREATE STYLE=STREAM ID=${id} DESTINATION=${keys.priv} SIGNATURE_TYPE=7 inbound.length=0 outbound.length=0\n`);
  await new Promise((resolve, reject) => {
    const t = setInterval(() => /SESSION STATUS/.test(got) && (clearInterval(t), resolve()), 100);
    setTimeout(() => (clearInterval(t), reject(new Error(got))), 45000);
  });
  const quiet = await samLines(["HELLO VERSION MIN=3.1 MAX=3.1", `STREAM ACCEPT ID=${id} SILENT=true`], 3000).catch((err) => err.message);
  assert.match(String(quiet), /timeout/i, "a silent accept must not answer");
  const loud = await samLines(["HELLO VERSION MIN=3.1 MAX=3.1", `STREAM ACCEPT ID=${id} SILENT=false`], 5000);
  assert.match(loud[1], /RESULT=OK/);
  control.destroy();
});

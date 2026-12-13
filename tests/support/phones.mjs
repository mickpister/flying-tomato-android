// Phones for tests: each has its own copy of the app's modules (its own Vite module graph) and its own storage,
// joined by the same bridge shape the APK offers: i2pAsk and __i2pLine for one-line exchanges, i2pStreamOpen,
// i2pStreamWrite and __i2pStream for open streams. Optional latency and loss on streams. Also the container's real
// route() behind dinsAsk, for the container fallback.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
export const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(root, "../flying-tomato-full-node/server.mjs"))
    ? path.resolve(root, "../flying-tomato-full-node")
    : fs.existsSync(path.resolve(root, "../tomato-test-2/server.mjs"))
      ? path.resolve(root, "../tomato-test-2")
      : path.resolve(root, "../flying-tomato-node");
export const haveNode = fs.existsSync(path.join(nodeDir, "server.mjs"));

// ------------------------------------------------------------ the two phones

let active = null;
const storage = {
  getItem: (k) => active.store.get(k) ?? null,
  setItem: (k, v) => void active.store.set(k, String(v)),
  removeItem: (k) => void active.store.delete(k),
  key: (i) => [...active.store.keys()][i] ?? null,
  get length() {
    return active.store.size;
  },
};
globalThis.localStorage = storage;
globalThis.sessionStorage = storage;

export const data = fs.mkdtempSync(path.join(os.tmpdir(), "ft-p2p-"));
process.env.TOMATO_DATA = data;
export const CONTAINER = "C".repeat(520);
fs.writeFileSync(path.join(data, "destination.txt"), CONTAINER);
export const container = haveNode ? await import(path.join(nodeDir, "server.mjs")) : null;

/** More containers, each with its own data directory and module instance, reached at their own destination. */
const moreContainers = new Map();
export async function addContainer(dest) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ft-more-"));
  fs.writeFileSync(path.join(dir, "destination.txt"), dest);
  const before = process.env.TOMATO_DATA;
  process.env.TOMATO_DATA = dir;
  try {
    const server = await import(`${path.join(nodeDir, "server.mjs")}?more=${moreContainers.size + 1}`);
    moreContainers.set(dest, { server, data: dir });
    return { server, data: dir };
  } finally {
    process.env.TOMATO_DATA = before;
  }
}

export const phones = [];
export const net = { latencyMs: 0, dropChunk: null, jitterMs: 0, loss: 0, lossOf: null, seed: 1 };
/** Containers that take line streams (relayed calls, probes): destination -> { relay, seen }. */
export const relays = new Map();
// A small seeded generator, so a test with jitter and loss runs the same way every time.
const rand = () => {
  net.seed = (net.seed * 1103515245 + 12345) & 0x7fffffff;
  return net.seed / 0x7fffffff;
};
const delay = () => net.latencyMs + (net.jitterMs ? rand() * net.jitterMs : 0);
/** I2P streams are ordered: a line never overtakes the one before it, so jitter shows up as bunching, not reordering. */
const ordered = (link) => {
  const at = Math.max(link.last || 0, Date.now() + delay());
  link.last = at;
  return Math.max(0, at - Date.now());
};
const lost = (line) => net.loss > 0 && (net.lossOf ? net.lossOf(line) : true) && rand() < net.loss;
export const on = (phone) => {
  active = phone;
};

const streams = new Map();
let streamSeq = 0;

globalThis.Tomato = {
  i2pStatus: () => JSON.stringify({ b32: active.b32, destination: active.dest, anchored: true, anchorError: "", acceptors: 3, present: active.present, error: "" }),
  i2pPresent: (flag) => {
    active.present = flag;
  },
  saveLockKey: (hex) => {
    active.lockKey = hex;
  },
  i2pAnchor: (priv) => {
    active.anchor = priv;
    return "changed";
  },
  i2pAsk(ticket, dest, line) {
    const from = active;
    const answer = globalThis.__ftDins; // the calling module's resolver, as the page has it at call time
    from.sent.push(line.slice(0, 9));
    setImmediate(() => {
      const target = phones.find((p) => p.dest === dest || p.b32 === dest);
      let reply = "FT1 unreachable";
      if (target && !target.off) {
        on(target);
        // what I2pNode.answer does before asking the page
        reply = !target.present && line === "FT1 ping" ? "FT1 away" : target.line(line);
        on(from);
      }
      answer(ticket, reply);
    });
  },
  i2pStreamOpen(ticket, dest, first) {
    const from = active;
    const answer = globalThis.__ftDins;
    setImmediate(() => {
      const box = relays.get(dest);
      if (box) {
        // A container's SAM stream: the relay answers the first line and then reads lines, as serveLines does.
        const outId = `o${(streamSeq += 1)}`;
        const back = { last: 0 };
        const peer = {
          send(line) {
            if (!streams.has(outId)) return false;
            setTimeout(() => {
              const prev = active;
              on(from);
              from.stream(outId, line);
              on(prev);
            }, ordered(back));
            return true;
          },
          close() {
            if (!streams.has(outId)) return;
            streams.delete(outId);
            setTimeout(() => {
              const prev = active;
              on(from);
              from.stream(outId, null);
              on(prev);
            }, net.latencyMs);
          },
        };
        const kept = box.relay.accept(first, peer);
        if (!kept.line) return answer(ticket, kept.reply);
        streams.set(outId, { relay: kept, box });
        return answer(ticket, `FT1 open ${outId} ${kept.reply}`);
      }
      const target = phones.find((p) => p.dest === dest || p.b32 === dest);
      if (!target || target.off) return answer(ticket, "FT1 unreachable");
      const inId = `i${(streamSeq += 1)}`;
      on(target);
      const reply = target.line(first, inId);
      on(from);
      if (!reply.startsWith("FT1 stream-ok")) return answer(ticket, reply);
      const outId = `o${(streamSeq += 1)}`;
      streams.set(outId, { to: target, peer: inId });
      streams.set(inId, { to: from, peer: outId });
      answer(ticket, `FT1 open ${outId} ${reply}`);
    });
  },
  i2pStreamWrite(id, line) {
    const link = streams.get(id);
    if (!link) return false;
    if (net.dropChunk && line.startsWith("FT1 chunk ") && net.dropChunk(line)) return true; // lost on the way
    if (lost(line)) return true;
    if (link.relay) {
      link.box.seen.push(line);
      setTimeout(() => link.relay.line(line), ordered(link));
      return true;
    }
    setTimeout(() => {
      const prev = active;
      on(link.to);
      link.to.stream(link.peer, line);
      on(prev);
    }, ordered(link));
    return true;
  },
  i2pStreamClose(id) {
    const link = streams.get(id);
    if (!link) return;
    streams.delete(id);
    if (link.relay) {
      setTimeout(() => link.relay.end?.(), net.latencyMs);
      return;
    }
    streams.delete(link.peer);
    setTimeout(() => {
      const prev = active;
      on(link.to);
      link.to.stream(link.peer, null);
      on(prev);
    }, net.latencyMs);
  },
  dinsAsk(ticket, method, dest, p, body) {
    const answer = globalThis.__ftDins;
    setImmediate(async () => {
      let text;
      try {
        const target = moreContainers.get(dest)?.server ?? container;
        if (!target) throw new Error("The container did not answer.");
        text = JSON.stringify(await target.route(method, new URL(p, "http://x.invalid"), JSON.parse(body || "{}")));
      } catch (err) {
        text = JSON.stringify({ error: err.message });
      }
      answer(ticket, text);
    });
  },
};

export const servers = [];
export const closeAll = () => Promise.all(servers.map((s) => s.close()));

export async function phone(name) {
  const p = { name, store: new Map(), present: false, off: false, sent: [] };
  phones.push(p);
  on(p);
  const vite = await createServer({ root, configFile: false, resolve: { alias: { "@": path.join(root, "src") } }, server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true } });
  servers.push(vite);
  const load = (f) => vite.ssrLoadModule(`/src/lib/flyingtomato/${f}`);
  p.crypto = await load("crypto.ts");
  p.dir = await load("directory.ts");
  p.notes = await load("notes.ts");
  p.rollup = await load("rollup.ts");
  p.seeds = await load("seeds.ts");
  p.i2pkey = await load("i2pkey.ts");
  p.line = globalThis.__i2pLine; // installed by directory.ts as it loads
  p.stream = globalThis.__i2pStream; // installed by stream.ts as it loads
  p.files = await load("files.ts");
  p.keyring = await load("keyring.ts");
  p.blobs = await load("blobstore.ts");
  p.backup = await load("backup.ts");
  p.load = load;
  p.server = vite;
  const keys = p.i2pkey.i2pKeysFrom(new Uint8Array(96).map((_, i) => (i * 13 + name.length * 7 + name.charCodeAt(0)) & 255));
  p.dest = keys.dest;
  p.b32 = keys.b32;
  const k = p.crypto.generateAgreement();
  p.self = { handle: name, displayName: name.toUpperCase(), phone: name === "alice" ? "5551000001" : name === "bobby" ? "5551000002" : "5551000003", edSecret: k.edSecret, edPub: k.edPub, xPub: k.xPub, kemPub: k.kemPub };
  p.keys = { xSecret: k.xSecret, kemSecret: k.kemSecret };
  p.address = `${name}@flyingtomato`;
  p.signIn = () => {
    on(p);
    p.dir.bindIdentity(p.self, p.keys);
  };
  p.signOut = () => {
    on(p);
    p.dir.unbindIdentity();
  };
  return p;
}


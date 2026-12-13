// Governance checks: the robustness docs and the leak vectors are the same in both repositories, the workplan
// counts match its items, and the phone's phrase and wallet gate agrees with every shared leak vector.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(root, "../flying-tomato-full-node/server.mjs"))
    ? path.resolve(root, "../flying-tomato-full-node")
    : fs.existsSync(path.resolve(root, "../tomato-test-2/server.mjs"))
      ? path.resolve(root, "../tomato-test-2")
      : path.resolve(root, "../flying-tomato-node");
const haveNode = fs.existsSync(path.join(nodeDir, "server.mjs"));
const skip = haveNode ? false : "the sibling flying-tomato-full-node checkout is not present";

export const MIRRORED = ["docs/robustness/ANCHOR.json", "docs/robustness/CHANGELOG.md", "docs/robustness/WORKPLAN.json", "docs/robustness/SCHEMATIC.md", "tests/leak-vectors.json"];

test("robustness docs and leak vectors are byte-identical to the container repo's", { skip }, () => {
  for (const f of MIRRORED) assert.ok(fs.readFileSync(path.join(root, f)).equals(fs.readFileSync(path.join(nodeDir, f))), `${f} differs from the container repo's copy`);
});

test("workplan counts match its items and every closed item names evidence", () => {
  const plan = JSON.parse(fs.readFileSync(path.join(root, "docs/robustness/WORKPLAN.json"), "utf8"));
  assert.ok(plan.items.length >= 150);
  assert.deepEqual(plan.items.map((item) => item.id), plan.items.map((_, i) => i + 1), "items are numbered 1, 2, 3 ... with no gaps");
  const counts = { done: 0, partial: 0, open: 0 };
  for (const item of plan.items) {
    assert.ok(item.status in counts, `item ${item.id} has status ${item.status}`);
    counts[item.status] += 1;
    if (item.status === "done") assert.ok(item.evidence, `item ${item.id} is done without evidence`);
    if (item.status === "partial") assert.ok(item.acceptance || item.evidence, `item ${item.id} is partial without an owner action`);
  }
  assert.deepEqual(plan.counts, counts);
});

test("the phone's phrase and wallet gate agrees with every shared leak vector", async () => {
  const vite = await createServer({ root, configFile: false, server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom", logLevel: "silent", optimizeDeps: { noDiscovery: true } });
  try {
    const vault = await vite.ssrLoadModule("/src/lib/flyingtomato/vault.ts");
    const { vectors } = JSON.parse(fs.readFileSync(path.join(root, "tests/leak-vectors.json"), "utf8"));
    for (const v of vectors) {
      assert.equal(vault.phraseMaterial(v.text), v.phrase, `phrase: ${v.text}`);
      let wallet = false;
      try {
        vault.assertClear(v.text);
      } catch (err) {
        wallet = /wallet file/.test(err.message);
      }
      assert.equal(wallet, v.wallet, `wallet: ${v.text}`);
    }
  } finally {
    await vite.close();
  }
});

test("one command runs every phone check", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.match(pkg.scripts.check, /typecheck:ft/);
  assert.match(pkg.scripts.check, /test:ft/);
  for (const f of fs.readdirSync(here).filter((f) => f.endsWith(".test.mjs"))) assert.ok(pkg.scripts["test:ft"].includes(`tests/${f}`), `${f} is not in test:ft`);
});

// Modules added by the robustness work. None may open a connection of its own: the only way off the phone is
// transport.ts, direct.ts and stream.ts through the I2P bridge.
export const NEW_MODULES = ["backup.ts", "pchsign.ts", "offload.ts", "discovery.worker.ts", "gossip.ts", "dins-cert.mjs"];

test("modules added by the robustness work open no connection and name no clearnet address", () => {
  for (const f of NEW_MODULES) {
    const src = fs.readFileSync(path.join(root, "src/lib/flyingtomato", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/\bfetch\s*\(|WebSocket|XMLHttpRequest|EventSource|sendBeacon|https?:\/\/|wss?:\/\//.test(src), `${f} reaches outside I2P`);
  }
});

test("the README covers build, checks, direct reach and the optional container", () => {
  const readme = fs.readFileSync(path.join(root, "README.md"), "utf8");
  for (const words of ["## Build", "npm run build:android", "assemblePhoneDebug", "## Phone to phone, container optional", "## Checks", "npm run check", "testPhoneDebugUnitTest"]) assert.ok(readme.includes(words), `README lacks ${words}`);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.ok(pkg.scripts["build:android"] && pkg.scripts.check);
});

test("every bootstrap container destination parses as an I2P destination", async () => {
  const seeds = await import("../src/lib/flyingtomato/seeds.ts");
  for (const dest of seeds.BOOTSTRAP_SEEDS) {
    assert.ok(seeds.destOk(dest), `not a destination: ${dest.slice(0, 20)}`);
    const bytes = Buffer.from(dest.replace(/-/g, "+").replace(/~/g, "/"), "base64");
    assert.ok(bytes.length >= 387, "a destination is at least 387 bytes");
  }
});

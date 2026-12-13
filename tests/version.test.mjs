// Release version check: the phone's package version, the container's package version, the Android
// versionName and the robustness anchor's "release" are the same string. protocol.mjs VERSION is a frozen
// wire constant and is not a release number.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : fs.existsSync(path.resolve(root, "../flying-tomato-full-node/package.json"))
    ? path.resolve(root, "../flying-tomato-full-node")
    : fs.existsSync(path.resolve(root, "../tomato-test-2/package.json"))
      ? path.resolve(root, "../tomato-test-2")
      : path.resolve(root, "../flying-tomato-node");
const haveNode = fs.existsSync(path.join(nodeDir, "package.json"));
const SEMVER = /^\d+\.\d+(?:\.\d+)?$/;

const pkg = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).version;
const gradle = () => {
  const text = fs.readFileSync(path.join(root, "android/app/build.gradle.kts"), "utf8");
  const name = /versionName\s*=\s*"([^"]*)"/.exec(text);
  const code = /versionCode\s*=\s*(\d+)/.exec(text);
  assert.ok(name && code, "build.gradle.kts has no versionName or versionCode");
  return { name: name[1], code: Number(code[1]) };
};

test("phone package version, Android versionName and anchor release agree", () => {
  const version = pkg(root);
  assert.match(version ?? "", SEMVER, "phone package.json has no x.y.z version");
  const { name, code } = gradle();
  assert.equal(name, version, "Android versionName differs from the phone package version");
  assert.ok(Number.isInteger(code) && code >= 1);
  const anchor = JSON.parse(fs.readFileSync(path.join(root, "docs/robustness/ANCHOR.json"), "utf8"));
  assert.equal(anchor.release, version, "ANCHOR.json release differs from the phone package version");
});

test("the container's package version is the phone's", { skip: haveNode ? false : "the sibling flying-tomato-node checkout is not present" }, () => {
  assert.equal(pkg(nodeDir), pkg(root), "flying-tomato-node package.json version differs from the phone's");
});

test("protocol VERSION stays the frozen wire constant", async () => {
  const { VERSION } = await import("../src/lib/flyingtomato/protocol.mjs");
  assert.equal(VERSION, "0.01");
});

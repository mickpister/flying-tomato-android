// Android verification of shared X25519MLKEM768 DINS-to-IP bridge, full Uniswap v3/Universal Router multi-hop,
// and Signal-grade bidirectional VoIP telephony engine (100% SHA-256 identical to Linux/macOS/Windows v0.01).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import {
  BRIDGE_PROTOCOL,
  RELAY_REGISTRY,
  UNIVERSAL_ROUTER_COMMANDS,
  applySlippage,
  computeByzantineMedianPrice,
  decodeV3Path,
  deriveBridgeKemFromEdSecret,
  encodeExactInputMultiHop,
  encodeMulticallDeadline,
  encodeUniversalRouterExecute,
  encodeUniversalV3SwapInput,
  encodeV3Path,
  openBridgeRequest,
  openBridgeResponse,
  sealBridgeRequest,
  sealBridgeResponse,
} from "../src/lib/flyingtomato/dins-bridge.mjs";
import {
  AdaptiveJitterBuffer,
  acceptCallOffer,
  completeCallHandshake,
  createCallOffer,
  destroyCallSession,
  generateDtmfFrame,
  openVoiceFrame,
  rekeyCallEpoch,
  sealVoiceFrame,
} from "../src/lib/flyingtomato/voip-engine.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const nodeDir = process.env.TOMATO_NODE_DIR
  ? path.resolve(process.env.TOMATO_NODE_DIR)
  : path.resolve(root, "../flying-tomato-full-node");

test("dins-bridge.mjs and voip-engine.mjs are SHA-256 byte-identical to sibling full-node repo", { skip: fs.existsSync(path.join(nodeDir, "dins-bridge.mjs")) ? false : "sibling full-node absent" }, () => {
  for (const f of ["dins-bridge.mjs", "voip-engine.mjs"]) {
    assert.ok(
      fs.readFileSync(path.join(root, "src/lib/flyingtomato", f)).equals(fs.readFileSync(path.join(nodeDir, f))),
      `${f} differs from full-node copy`,
    );
  }
});

test("Android X25519MLKEM768 DINS Bridge + Multi-Hop Uniswap v3/Universal Router + Byzantine Price Oracle", () => {
  const bEd = randomBytes(32);
  const bEdPub = bytesToHex(ed25519.getPublicKey(bEd));
  const bX = randomBytes(32);
  const bXPub = bytesToHex(x25519.getPublicKey(bX));
  const bKem = deriveBridgeKemFromEdSecret(bytesToHex(bEd));

  const { envelope, session } = sealBridgeRequest({
    bridgeEdPub: bEdPub,
    bridgeXPub: bXPub,
    bridgeKemPub: bKem.kemPub,
    dins: "swap.uniswap.bridge.tomato",
    chain: "base",
    payload: { action: "uniswap.quote", chain: "base" },
  });
  assert.equal(envelope.proto, BRIDGE_PROTOCOL);
  const opened = openBridgeRequest(envelope, {
    bridgeEdPub: bEdPub,
    bridgeXSecret: bytesToHex(bX),
    bridgeKemSecret: bKem.kemSecret,
  });
  const res = sealBridgeResponse({
    resKey: opened.resKey,
    reqId: opened.reqId,
    dins: opened.dins,
    chain: opened.chain,
    bridgeEdSecret: bytesToHex(bEd),
    bridgeEdPub: bEdPub,
    result: { ok: true },
  });
  assert.equal(openBridgeResponse(res, session, bEdPub).ok, true);

  const u = RELAY_REGISTRY.base.uniswap;
  const pathHex = encodeV3Path([u.wbtc, u.wrapped, u.usdc], [3000, 500]);
  assert.equal(decodeV3Path(pathHex).tokens.length, 3);
  const minOut = applySlippage(5_000_000n, 50);
  const mc = encodeMulticallDeadline(1800000000, [
    encodeExactInputMultiHop({ pathHex, recipient: u.usdc, amountIn: 100000n, amountOutMinimum: minOut }),
  ]);
  assert.ok(mc.startsWith("0x5ae401dc"));
  const ur = encodeUniversalRouterExecute(
    [UNIVERSAL_ROUTER_COMMANDS.V3_SWAP_EXACT_IN],
    [encodeUniversalV3SwapInput({ recipient: u.usdc, amountIn: 100000n, amountOutMin: minOut, pathHex })],
    1800000000,
  );
  assert.ok(ur.startsWith("0x3593564c"));

  const med = computeByzantineMedianPrice([
    { source: "a", priceUsd: 100 },
    { source: "b", priceUsd: 100.5 },
    { source: "c", priceUsd: 99.8 },
    { source: "rogue", priceUsd: 50000 },
  ]);
  assert.equal(med.consensusOk, true);
});

test("Android Signal-Grade Bidirectional VoIP: X25519+ML-KEM-768 handshake, replay drop, PLC & epoch rekey", () => {
  const mk = (phone) => {
    const edSec = randomBytes(32);
    const edPub = bytesToHex(ed25519.getPublicKey(edSec));
    const xSec = ed25519.utils.toMontgomerySecret(edSec);
    const xPub = bytesToHex(ed25519.utils.toMontgomery(ed25519.getPublicKey(edSec)));
    const kem = deriveBridgeKemFromEdSecret(bytesToHex(edSec));
    return { edSecret: bytesToHex(edSec), edPub, xSecret: bytesToHex(xSec), xPub, kemSecret: kem.kemSecret, kemPub: kem.kemPub, phone };
  };
  const a = mk("5550001000");
  const b = mk("5550002000");
  const { offer, session: sa } = createCallOffer({ caller: a, callee: b });
  const { answer, session: sb } = acceptCallOffer(offer, b);
  completeCallHandshake(sa, answer);
  const f0 = sealVoiceFrame(sa, generateDtmfFrame("1"), { dtmf: "1" });
  sealVoiceFrame(sa, generateDtmfFrame("2")); // dropped
  const f2 = sealVoiceFrame(sa, generateDtmfFrame("3"));
  const f3 = sealVoiceFrame(sa, generateDtmfFrame("4"));
  const jb = new AdaptiveJitterBuffer({ targetFrames: 3, frameSamples: 320 });
  const o0 = openVoiceFrame(sb, f0);
  const o2 = openVoiceFrame(sb, f2);
  const o3 = openVoiceFrame(sb, f3);
  jb.push(o0.seq, o0.audio);
  jb.push(o2.seq, o2.audio);
  jb.push(o3.seq, o3.audio);
  assert.throws(() => openVoiceFrame(sb, f0), /Replayed/);
  assert.equal(jb.pop().plc, false);
  assert.equal(jb.pop().plc, true);
  assert.equal(jb.pop().plc, false);
  rekeyCallEpoch(sa);
  const fNext = sealVoiceFrame(sa, generateDtmfFrame("0"), { dtmf: "0" });
  assert.equal(openVoiceFrame(sb, fNext).epoch, 1);

  // Speculative epoch-fast-forward DoS defense: forged future epoch must NOT destroy active keys
  const forged = { ...fNext, epoch: 4, ct: "ab".repeat(48) };
  assert.throws(() => openVoiceFrame(sb, forged));
  assert.equal(sb.epoch, 1);
  const fAfterAttack = sealVoiceFrame(sa, generateDtmfFrame("7"), { dtmf: "7" });
  assert.equal(openVoiceFrame(sb, fAfterAttack).dtmf, "7");

  destroyCallSession(sa);
  destroyCallSession(sb);
});

test("Android React UI components wire voip-engine.mjs, X25519MLKEM768 DINS Bridge & Uniswap v3/Universal Router/Permit2", () => {
  const voiceTsx = fs.readFileSync(path.join(root, "src/components/flyingtomato/voice.tsx"), "utf8");
  for (const sym of ["VOIP_PROTOCOL", "createCallOffer", "acceptCallOffer", "completeCallHandshake", "rekeyCallEpoch", "AdaptiveJitterBuffer", "generateDtmfFrame", "computePcmRmsDb"]) {
    assert.ok(voiceTsx.includes(sym), `voice.tsx must wire ${sym}`);
  }

  const walletTsx = fs.readFileSync(path.join(root, "src/components/flyingtomato/wallet-panel.tsx"), "utf8");
  assert.ok(walletTsx.includes("DinsBridgePanel"), "wallet-panel.tsx must mount DinsBridgePanel");
  assert.ok(walletTsx.includes("UniswapRouteBuilder"), "wallet-panel.tsx must mount UniswapRouteBuilder");

  const bridgeTsx = fs.readFileSync(path.join(root, "src/components/flyingtomato/dins-bridge-panel.tsx"), "utf8");
  for (const sym of ["BRIDGE_PROTOCOL", "BRIDGE_TLS_GROUP", "RELAY_REGISTRY", "RELAY_SOURCES", "bridgeRouteTag", "sealBridgeRequest", "openBridgeResponse", "/v1/bridge/tunnel"]) {
    assert.ok(bridgeTsx.includes(sym), `dins-bridge-panel.tsx must wire ${sym}`);
  }

  const uniTsx = fs.readFileSync(path.join(root, "src/components/flyingtomato/uniswap-route-builder.tsx"), "utf8");
  for (const sym of ["PERMIT2_ADDRESS", "UNISWAP_FEE_TIERS", "encodeV3Path", "encodeUniversalRouterExecute", "encodePermit2Approve", "encodeMulticallDeadline", "decodeCalldata"]) {
    assert.ok(uniTsx.includes(sym), `uniswap-route-builder.tsx must wire ${sym}`);
  }
});

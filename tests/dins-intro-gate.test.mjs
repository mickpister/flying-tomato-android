// Phone-side verification of:
//  - Deterministic PCH magic-bit `.to ma to` (.tomato) Tomato Alphabet Schema
//  - Immutable 05/Dec/2026 Genesis Publication Anchor + SHA-256 Merkle Tree Leaf-0 inclusion proofs
//  - Clean human-readable `.tomato` / `sub.xyz.tomato` addresses + Bitcoin-style ownership proofs
//  - Crypto-agile Post-Quantum hybrid signature (Ed25519 + FIPS 205 SLH-DSA-SHA2-128f hash-based PQC)
//  - Introduction-only network entry gate & blinded opaque FTPK full-node DINS resolution (serverless when no full node)
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { slh_dsa_sha2_128f } from "@noble/post-quantum/slh-dsa.js";
import { childOf } from "../src/lib/flyingtomato/contract.mjs";
import { commit as zkCommit, prove as zkProve } from "../src/lib/flyingtomato/zkroll.ts";
import {
  DINS_CERT_CLOVE,
  GENESIS_ANCHOR,
  GENESIS_ANCHOR_HEX,
  GENESIS_FLOOR_MS,
  GENESIS_PUBLICATION_STATEMENT,
  MERKLE_GENESIS_ROOT,
  PCH_HEADER_BYTES,
  PCH_HEADER_HEX,
  checkIntroductionGate,
  cosignEpochCert,
  deriveStoragePathway,
  deriveTomatoTld,
  entangleDins,
  makeEpochKeyringCert,
  makeParentalIdentity,
  openEntangledStorage,
  parentalZkContext,
  pchCloveDigest,
  sealEntangledStorage,
  signTomatoOwnership,
  storageCommitmentOf,
  verifyGenesisAnchor,
  verifyPchTomatoMagic,
  verifyTomatoOwnership,
} from "../src/lib/flyingtomato/dins-cert.mjs";
import { CONTAINER, closeAll, haveNode, on, phone } from "./support/phones.mjs";

test.after(closeAll);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const skip = haveNode ? false : "the sibling tomato-test-2 checkout is not present";

function mkKey() {
  const k = ed25519.keygen();
  return { secret: bytesToHex(k.secretKey), pub: bytesToHex(k.publicKey), rawSecret: k.secretKey };
}

function mkParental(edSecret, edPub, handle, phoneNum, rootCert, epoch) {
  const childHash = childOf(edPub);
  const zkSecret = sha256(new Uint8Array(Buffer.from(edSecret, "hex")));
  const zkCommitment = zkCommit(phoneNum, handle, zkSecret);
  const zkContext = parentalZkContext({ childHash, rootCert, epoch, pchHeaderHex: PCH_HEADER_HEX });
  const zkProof = zkProve(zkSecret, zkCommitment, zkContext);
  return makeParentalIdentity({
    handle,
    edSecret,
    edPub,
    rootCert,
    epoch,
    zkCommitment,
    zkProof,
    zkContext,
  });
}

test("dins-cert.mjs opens no sockets, references no clearnet URLs, derives .to ma to, and locks the 05/Dec/2026 Genesis Anchor", () => {
  const src = fs
    .readFileSync(path.join(root, "src/lib/flyingtomato/dins-cert.mjs"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bfetch\s*\(|WebSocket|XMLHttpRequest|EventSource|sendBeacon|https?:\/\/|wss?:\/\//.test(src));

  const { syllables, tld } = deriveTomatoTld(PCH_HEADER_BYTES);
  assert.deepEqual(syllables, ["to", "ma", "to"]);
  assert.equal(tld, ".tomato");
  assert.equal(verifyPchTomatoMagic(PCH_HEADER_BYTES), true);
  assert.equal(GENESIS_PUBLICATION_STATEMENT, "The Times 05/Dec/2026 Q-Day: are AI and quantum computing about to break the internet?");
  assert.equal(verifyGenesisAnchor(GENESIS_ANCHOR), true);
});

test("Introduction Gate, clean .tomato addresses, serverless storage, and hybrid Ed25519 + SLH-DSA (FIPS 205) PQ ownership proof", () => {
  assert.equal(checkIntroductionGate({ standing: "none" }).allowed, false);
  assert.equal(checkIntroductionGate({ standing: "signed-by-me" }).allowed, false);
  assert.equal(checkIntroductionGate({ standing: "mutual" }).allowed, true);

  const alice = mkKey();
  const bob = mkKey();
  const childHash = childOf(alice.pub);
  const rootCert = bytesToHex(sha256(utf8ToBytes("rsa-root-phone")));
  const parental = mkParental(alice.secret, alice.pub, "alicephone", "5552020001", rootCert, 2);
  assert.equal(parental.address, "alicephone.tomato");
  assert.equal(parental.dins, "dins://alicephone.tomato");

  const item = entangleDins({
    kind: "function",
    name: "wallet-sync",
    childHash,
    rootCert,
    parentDins: parental.address,
    parentalHash: parental.parentalHash,
    containerSize: 4096,
  });
  assert.equal(item.address, "wallet-sync.alicephone.tomato");
  assert.equal(item.dins, "dins://wallet-sync.alicephone.tomato");

  const key = deriveStoragePathway(alice.rawSecret, item, 2);
  const single = makeEpochKeyringCert({
    parental,
    item,
    epoch: 2,
    rootCert,
    childHash,
    signerEdSecret: alice.secret,
    signerEdPub: alice.pub,
    storageKeyCommitment: storageCommitmentOf(key, item, 2),
  });
  assert.equal(checkIntroductionGate({ cert: single }).allowed, false);
  const multi = cosignEpochCert(single, { cosignerEdSecret: bob.secret, cosignerEdPub: bob.pub, role: "peer" });
  assert.equal(checkIntroductionGate({ cert: multi }).allowed, true);

  // Hybrid Post-Quantum ownership proof (Ed25519 + hash-based FIPS 205 SLH-DSA-SHA2-128f)
  const pqKeys = slh_dsa_sha2_128f.keygen();
  const baseOwn = signTomatoOwnership(multi, alice.secret);
  const pqSigBytes = slh_dsa_sha2_128f.sign(hexToBytes(baseOwn.digestHex), pqKeys.secretKey);
  const hybridOwn = signTomatoOwnership(multi, alice.secret, {
    pqSig: {
      alg: "slh-dsa-sha2-128f",
      pub: bytesToHex(pqKeys.publicKey),
      sig: bytesToHex(pqSigBytes),
    },
  });
  const verifySlh = (digest, pqSig) =>
    pqSig.alg === "slh-dsa-sha2-128f" && slh_dsa_sha2_128f.verify(hexToBytes(pqSig.sig), digest, hexToBytes(pqSig.pub));
  const ownCheck = verifyTomatoOwnership(hybridOwn, multi, { verifyPqSig: verifySlh, requirePq: true });
  assert.equal(ownCheck.ok, true, ownCheck.reason);
  assert.equal(ownCheck.sigAlg, "ed25519+slh-dsa-sha2-128f");
  assert.equal(ownCheck.pqVerified, true);

  // Entangled storage pathway works completely locally without any server.
  const sealed = sealEntangledStorage(alice.rawSecret, multi, "serverless-local-state");
  assert.equal(new TextDecoder().decode(openEntangledStorage(alice.rawSecret, multi, sealed)), "serverless-local-state");
});

test("phone fullnode.ts blinds .tomato ownership in opaque FTPK, verifies 05/Dec/2026 Merkle proofs + PQ sig, and stays serverless without a node", { skip }, async () => {
  const A = await phone("alicedins");
  const B = await phone("bobdins");
  on(A);
  const fullA = await A.load("fullnode.ts");
  A.signIn();
  on(B);
  const fullB = await B.load("fullnode.ts");
  B.signIn();

  // Serverless mode: no full node configured -> publishIntroductionKeyBlock is a clean no-op (returns 0)
  on(A);
  const zeroPublished = await fullA.publishIntroductionKeyBlock(
    { edSecret: A.self.edSecret, edPub: A.self.edPub, handle: A.self.handle, phone: A.self.phone },
    { card: { edPub: A.self.edPub, handle: A.self.handle } },
    [],
  );
  assert.equal(zeroPublished, 0);

  // Now attach a live full node container and verify node report + blinded FTPK keyserver + blinded DINS
  const report = await fullA.nodeReport(CONTAINER);
  assert.equal(report.ok, true);
  assert.ok(report.networkId);

  const count = await fullA.publishSealedKeys(
    CONTAINER,
    { edSecret: A.self.edSecret, edPub: A.self.edPub, handle: A.self.handle, phone: A.self.phone },
    { card: { edPub: A.self.edPub, handle: A.self.handle }, dins: `dins://${A.self.handle}.tomato` },
    report.networkId,
  );
  assert.equal(count, 2);

  on(B);
  const looked = await fullB.lookupSealedKeys([CONTAINER], "h", A.self.handle);
  assert.ok(looked);
  assert.equal(looked.format, "ftpk-pgp-v1");
  assert.equal(looked.edPub, A.self.edPub);

  // Bind a clean sub-nested .tomato address (`vault.alicedins.tomato`) as an opaque blinded FTPK block
  // with hybrid Ed25519 + FIPS 205 SLH-DSA signature, and verify SHA-256 Merkle proof on both phones
  on(A);
  const rootCert = bytesToHex(sha256(utf8ToBytes("phone-fullnode-root")));
  const childHash = childOf(A.self.edPub);
  const parental = mkParental(A.self.edSecret, A.self.edPub, A.self.handle, A.self.phone, rootCert, report.epoch);
  assert.equal(parental.address, `${A.self.handle}.tomato`);

  const item = entangleDins({
    kind: "storage",
    name: "vault",
    childHash,
    rootCert,
    parentDins: parental.address,
    parentalHash: parental.parentalHash,
    containerSize: 16384,
  });
  assert.equal(item.address, `vault.${A.self.handle}.tomato`);

  const skey = deriveStoragePathway(new Uint8Array(Buffer.from(A.self.edSecret, "hex")), item, report.epoch);
  const single = makeEpochKeyringCert({
    parental,
    item,
    epoch: report.epoch,
    rootCert,
    childHash,
    signerEdSecret: A.self.edSecret,
    signerEdPub: A.self.edPub,
    storageKeyCommitment: storageCommitmentOf(skey, item, report.epoch),
    pchDigest: pchCloveDigest([]),
  });
  // Unintroduced single-signer bind is refused locally before ever reaching the full node
  await assert.rejects(() => fullA.bindBlindedDins(CONTAINER, A.self, single, { net: report.networkId }), /Introduction required/);

  // Co-sign with Bob (Introduction multi-sig) + attach FIPS 205 SLH-DSA hybrid PQ signature
  const multi = cosignEpochCert(single, { cosignerEdSecret: B.self.edSecret, cosignerEdPub: B.self.edPub, role: "introducer" });
  const pqKeys = slh_dsa_sha2_128f.keygen();
  const baseOwn = signTomatoOwnership(multi, A.self.edSecret);
  const pqSig = {
    alg: "slh-dsa-sha2-128f",
    pub: bytesToHex(pqKeys.publicKey),
    sig: bytesToHex(slh_dsa_sha2_128f.sign(hexToBytes(baseOwn.digestHex), pqKeys.secretKey)),
  };

  const bound = await fullA.bindBlindedDins(CONTAINER, A.self, multi, { net: report.networkId, pqSig });
  assert.equal(bound.ok, true);
  assert.equal(bound.address, `vault.${A.self.handle}.tomato`);
  assert.ok(bound.merkleRoot);
  assert.ok((bound.firstSeen?.at ?? 0) >= GENESIS_FLOOR_MS);

  // Bob resolves by clean .tomato address (deriving blinded tk locally), verifies DAG path + Merkle proof + PQ sig!
  on(B);
  const verifySlh = (digest, sig) =>
    sig.alg === "slh-dsa-sha2-128f" && slh_dsa_sha2_128f.verify(hexToBytes(sig.sig), digest, hexToBytes(sig.pub));
  const resolved = await fullB.resolveBlindedDins([CONTAINER], `vault.${A.self.handle}.tomato`, {
    verifyPqSig: verifySlh,
    requirePq: true,
  });
  assert.ok(resolved);
  assert.equal(resolved.address, `vault.${A.self.handle}.tomato`);
  assert.equal(resolved.owner, A.self.edPub);
  assert.equal(resolved.id, bound.id);
  assert.equal(resolved.networkId, report.networkId);
  assert.equal(resolved.cert.parental.genesisAnchor, GENESIS_ANCHOR_HEX);
  assert.equal(resolved.cert.parental.merkleGenesisRoot, MERKLE_GENESIS_ROOT);

  // checkPath also verifies the SHA-256 Merkle inclusion proof pinned to 05/Dec/2026
  const pathCheck = await fullB.checkPath(CONTAINER, bound.id, report.networkId);
  assert.equal(pathCheck.ok, true, pathCheck.reason);
  assert.equal(pathCheck.onNetwork, true);
  assert.equal(pathCheck.merkleOk, true);
  assert.ok(pathCheck.merkleRoot);

  assert.equal(DINS_CERT_CLOVE, 7);
});

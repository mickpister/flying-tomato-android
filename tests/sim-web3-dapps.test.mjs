import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519 } from "@noble/curves/ed25519.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base58 } from "@scure/base";
import { createServer } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

const memStore = new Map();
globalThis.localStorage = {
  getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
  setItem: (k, v) => void memStore.set(k, String(v)),
  removeItem: (k) => void memStore.delete(k),
  clear: () => void memStore.clear(),
  key: (i) => [...memStore.keys()][i] ?? null,
  get length() {
    return memStore.size;
  },
};
globalThis.sessionStorage = globalThis.localStorage;

const vite = await createServer({
  root,
  configFile: false,
  resolve: { alias: { "@": path.join(root, "src") } },
  server: { middlewareMode: true, hmr: false, watch: null },
  appType: "custom",
  logLevel: "silent",
  optimizeDeps: { noDiscovery: true },
});
test.after(() => vite.close());

const load = (f) => vite.ssrLoadModule(`/src/lib/flyingtomato/${f}`);

const chains = await load("chains.ts");
const wallets = await load("wallets.ts");
const eip1193 = await load("eip1193.ts");
const web3Sign = await load("web3-sign.ts");
const permissions = await load("web3-permissions.ts");
const txDecode = await load("tx-decode.ts");
const tokens = await load("tokens.ts");
const txHistory = await load("tx-history.ts");
const solProviderMod = await load("solana-provider.ts");
const solStandardMod = await load("solana-wallet-standard.ts");
const uniswap = await load("uniswap.ts");
const phraseMod = await load("phrase.ts");

const TEST_PAIR = phraseMod.createMnemonic();
const TEST_MNEMONIC = TEST_PAIR.phrase;
const TEST_KEYRING = TEST_PAIR.keyring;
const BIP39_VECTOR = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

/** Minimal RLP decoder for verifying EIP-1559 transaction wire bytes. */
function decodeRlp(bytes, offset = 0) {
  const prefix = bytes[offset];
  if (prefix <= 0x7f) {
    return { value: bytes.subarray(offset, offset + 1), next: offset + 1, isList: false, raw: bytes.subarray(offset, offset + 1) };
  }
  if (prefix <= 0xb7) {
    const len = prefix - 0x80;
    const start = offset + 1;
    return { value: bytes.subarray(start, start + len), next: start + len, isList: false, raw: bytes.subarray(offset, start + len) };
  }
  if (prefix <= 0xbf) {
    const lenBytes = prefix - 0xb7;
    let len = 0;
    for (let i = 0; i < lenBytes; i++) len = (len << 8) | bytes[offset + 1 + i];
    const start = offset + 1 + lenBytes;
    return { value: bytes.subarray(start, start + len), next: start + len, isList: false, raw: bytes.subarray(offset, start + len) };
  }
  if (prefix <= 0xf7) {
    const len = prefix - 0xc0;
    const items = [];
    let cursor = offset + 1;
    const end = cursor + len;
    while (cursor < end) {
      const child = decodeRlp(bytes, cursor);
      items.push(child);
      cursor = child.next;
    }
    return { value: items, next: end, isList: true, raw: bytes.subarray(offset, end) };
  }
  const lenBytes = prefix - 0xf7;
  let len = 0;
  for (let i = 0; i < lenBytes; i++) len = (len << 8) | bytes[offset + 1 + i];
  const items = [];
  let cursor = offset + 1 + lenBytes;
  const end = cursor + len;
  while (cursor < end) {
    const child = decodeRlp(bytes, cursor);
    items.push(child);
    cursor = child.next;
  }
  return { value: items, next: end, isList: true, raw: bytes.subarray(offset, end) };
}

function buildMultiSignerSolanaTx(signerPubkeys, { versioned = true, preSignFirst = false, firstSignerSecret = null } = {}) {
  const numSigners = signerPubkeys.length;
  const header = new Uint8Array([numSigners, 0, 1]);
  const extraProgram = new Uint8Array(32); // System Program 111111...111111
  const accountCount = new Uint8Array([numSigners + 1]);
  const blockhash = new Uint8Array(32).fill(0x42);
  // 1 instruction: System Program transfer (opcode 2 + 1_000_000 lamports)
  const data = new Uint8Array([2, 0, 0, 0, 0x40, 0x42, 0x0f, 0x00, 0, 0, 0, 0]);
  const ix = concatBytes(new Uint8Array([1, numSigners, 2, 0, Math.min(1, numSigners - 1), data.length]), data);
  const prefix = versioned ? new Uint8Array([0x80]) : new Uint8Array([]);
  const message = concatBytes(prefix, header, accountCount, ...signerPubkeys, extraProgram, blockhash, ix);
  const tx = new Uint8Array(1 + numSigners * 64 + message.length);
  tx[0] = numSigners;
  if (preSignFirst && firstSignerSecret) {
    const sig0 = ed25519.sign(message, firstSignerSecret);
    tx.set(sig0, 1);
  }
  tx.set(message, 1 + numSigners * 64);
  return { tx, message };
}

// ---------------------------------------------------------------------------
// 1. P0-1: EIP-1559 RLP accessList encoding (0xc0, NOT 0x81 0xc0) & recovery
// ---------------------------------------------------------------------------

test("P0-1: signEip1559 encodes empty accessList as 0xc0 (never 0x81 0xc0), recovers signer, and supports contract deploy", () => {
  const ethRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "eth", 0);
  const privKey = wallets.spendKey(TEST_MNEMONIC, TEST_KEYRING, ethRecord);
  const signed = wallets.signEip1559({
    chainId: 1,
    nonce: 7n,
    maxPriorityFeePerGas: 2_000_000_000n,
    maxFeePerGas: 30_000_000_000n,
    gasLimit: 21_000n,
    to: hexToBytes("1111111111111111111111111111111111111111"),
    value: 100_000_000_000_000_000n,
    data: new Uint8Array(),
    privateKey: privKey,
  });

  const rawBytes = hexToBytes(signed.raw.slice(2));
  assert.equal(rawBytes[0], 0x02, "EIP-1559 type prefix must be 0x02");
  const outer = decodeRlp(rawBytes, 1);
  assert.equal(outer.isList, true);
  assert.equal(outer.value.length, 12, "signed EIP-1559 tx must have 12 RLP fields");

  // Field index 8 is accessList -> MUST be an empty RLP list (single byte 0xc0), NOT 0x81 0xc0!
  const accessListField = outer.value[8];
  assert.equal(accessListField.isList, true, "accessList must be encoded as an RLP list");
  assert.equal(bytesToHex(accessListField.raw), "c0", "empty accessList must be exact byte 0xc0");
  assert.equal(accessListField.value.length, 0);

  // Independently verify signature recovery against unsigned EIP-1559 payload
  const unsignedItems = [
    wallets.rlpInt(1n),
    wallets.rlpInt(7n),
    wallets.rlpInt(2_000_000_000n),
    wallets.rlpInt(30_000_000_000n),
    wallets.rlpInt(21_000n),
    hexToBytes("1111111111111111111111111111111111111111"),
    wallets.rlpInt(100_000_000_000_000_000n),
    new Uint8Array(),
    [],
  ];
  const signingHash = keccak_256(concatBytes(new Uint8Array([0x02]), wallets.rlp(unsignedItems)));
  const yParity = outer.value[9].value.length === 0 ? 0 : outer.value[9].value[0];
  const r = new Uint8Array(32);
  r.set(outer.value[10].value, 32 - outer.value[10].value.length);
  const s = new Uint8Array(32);
  s.set(outer.value[11].value, 32 - outer.value[11].value.length);
  const compactSig = new Uint8Array(65);
  compactSig[0] = yParity;
  compactSig.set(r, 1);
  compactSig.set(s, 33);
  const recoveredPub = secp256k1.recoverPublicKey(compactSig, signingHash, { prehash: false });
  assert.equal(bytesToHex(recoveredPub), bytesToHex(secp256k1.getPublicKey(privKey, true)));

  // Contract deployment (empty `to`) encodes `to` as empty byte string 0x80
  const deploySigned = wallets.signEip1559({
    chainId: 11155111,
    nonce: 0n,
    maxPriorityFeePerGas: 1_000_000_000n,
    maxFeePerGas: 10_000_000_000n,
    gasLimit: 200_000n,
    to: new Uint8Array(),
    value: 0n,
    data: hexToBytes("6080604052"),
    privateKey: privKey,
  });
  const deployDecoded = decodeRlp(hexToBytes(deploySigned.raw.slice(2)), 1);
  assert.equal(bytesToHex(deployDecoded.value[5].raw), "80", "contract deploy `to` must encode as 0x80");
  privKey.fill(0);
});

// ---------------------------------------------------------------------------
// 2. P0-6: Unified BIP-44 EVM, SLIP-0010 Solana, Legacy compat, Extended Import
// ---------------------------------------------------------------------------

test("P0-6: BIP-39/BIP-32 unified EVM derivation, SLIP-0010 Solana, legacy wallet.dat compatibility, and 0x/Solana importRecord", () => {
  // Standard BIP-39 vector produces MetaMask-canonical EVM address across ALL EVM chains
  const eth0 = wallets.deriveRecord(BIP39_VECTOR, "", "eth", 0);
  const sep0 = wallets.deriveRecord(BIP39_VECTOR, "", "sepolia", 0);
  const pol0 = wallets.deriveRecord(BIP39_VECTOR, "", "pol", 0);
  const arb0 = wallets.deriveRecord(BIP39_VECTOR, "", "arb", 0);
  const base0 = wallets.deriveRecord(BIP39_VECTOR, "", "base", 0);

  assert.equal(eth0.address, "0x9858EfFD232B4033E47d90003D41EC34EcaEda94");
  assert.equal(eth0.path, "m/44'/60'/0'/0/0");
  assert.equal(sep0.address, eth0.address);
  assert.equal(pol0.address, eth0.address);
  assert.equal(arb0.address, eth0.address);
  assert.equal(base0.address, eth0.address);

  // SLIP-0010 Solana derivation at m/44'/501'/0'/0'
  const sol0 = wallets.deriveRecord(BIP39_VECTOR, "", "sol", 0);
  assert.equal(sol0.path, "m/44'/501'/0'/0'");
  const solKey = wallets.spendKey(BIP39_VECTOR, "", sol0);
  assert.equal(base58.encode(ed25519.getPublicKey(solKey)), sol0.address);
  solKey.fill(0);

  // Legacy hmac-sha512 record remains 100% spendable & round-trips wallet.dat
  const legacyEth = wallets.deriveLegacyRecord(TEST_MNEMONIC, TEST_KEYRING, "eth", 0);
  assert.ok(legacyEth.path.startsWith("hmac-sha512/"));
  const sealed = wallets.sealWalletDat(TEST_MNEMONIC, TEST_KEYRING, { v: 1, records: [legacyEth] });
  const opened = wallets.openWalletDat(TEST_MNEMONIC, TEST_KEYRING, sealed);
  assert.equal(opened.records[0].address, legacyEth.address);

  // Extended importRecord: 0x-prefixed EVM key, Solana base58 64-byte keypair, Solana JSON byte array
  const history = { v: 1, records: [] };
  const imp0x = wallets.importRecord(history, `0x${"33".repeat(32)}`);
  assert.equal(imp0x.chain, "eth");
  assert.match(imp0x.address, /^0x[0-9a-fA-F]{40}$/);
  history.records.push(imp0x);

  const solPair1 = ed25519.keygen();
  const solFull1 = concatBytes(solPair1.secretKey, solPair1.publicKey);
  const impSolB58 = wallets.importRecord(history, base58.encode(solFull1));
  assert.equal(impSolB58.chain, "sol");
  assert.equal(impSolB58.address, base58.encode(solPair1.publicKey));
  const recoveredSol1 = wallets.spendKey(TEST_MNEMONIC, TEST_KEYRING, impSolB58);
  assert.equal(bytesToHex(recoveredSol1), bytesToHex(solPair1.secretKey));
  history.records.push(impSolB58);

  const solPair2 = ed25519.keygen();
  const solFull2 = concatBytes(solPair2.secretKey, solPair2.publicKey);
  const impSolJson = wallets.importRecord(history, JSON.stringify([...solFull2]));
  assert.equal(impSolJson.chain, "sol");
  assert.equal(impSolJson.address, base58.encode(solPair2.publicKey));
  const recoveredSol2 = wallets.spendKey(TEST_MNEMONIC, TEST_KEYRING, impSolJson);
  assert.equal(bytesToHex(recoveredSol2), bytesToHex(solPair2.secretKey));
});

// ---------------------------------------------------------------------------
// 3. End-to-End EVM dApp Simulation (EIP-1193/6963/3085/747/2255/1559/RPC)
// ---------------------------------------------------------------------------

test("EVM dApp simulation: multi-chain switch+add, permissions+revoke, watchAsset, eth_sign 4200, reject 4001, failover & sendEth", async () => {
  memStore.clear();
  const ethRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "eth", 0);
  let activeChainHex = "0x1";
  let rejectNext = false;

  const approve = async (req) => {
    if (rejectNext) {
      rejectNext = false;
      throw new eip1193.ProviderRpcError(4001, "User rejected the request.");
    }
    const m = req.method;
    if (m === "eth_requestAccounts") {
      permissions.grantEthAccounts("https://app.uniswap.org", [ethRecord.address], activeChainHex);
      return [ethRecord.address];
    }
    if (m === "wallet_requestPermissions") {
      permissions.grantEthAccounts("https://app.uniswap.org", [ethRecord.address], activeChainHex);
      return permissions.buildEip2255Permissions("https://app.uniswap.org", [ethRecord.address]);
    }
    if (m === "wallet_addEthereumChain" || m === "wallet_watchAsset") return true;
    if (m === "personal_sign") {
      return web3Sign.signPersonal(TEST_MNEMONIC, TEST_KEYRING, ethRecord, req.params[0]);
    }
    if (m === "eth_signTypedData_v3" || m === "eth_signTypedData_v4") {
      return web3Sign.signTypedV4(TEST_MNEMONIC, TEST_KEYRING, ethRecord, req.params[1], Number(BigInt(activeChainHex)));
    }
    if (m === "eth_signTransaction") {
      const signed = await web3Sign.signEthTransaction(TEST_MNEMONIC, TEST_KEYRING, ethRecord, {
        ...req.params[0],
        chainId: Number(BigInt(activeChainHex)),
      });
      return signed.raw;
    }
    if (m === "eth_sendTransaction") {
      return web3Sign.sendEth(TEST_MNEMONIC, TEST_KEYRING, ethRecord, {
        ...req.params[0],
        chainId: Number(BigInt(activeChainHex)),
      });
    }
    throw new Error(`Unexpected method ${m}`);
  };

  const provider = eip1193.createEthereumProvider(approve, {
    origin: "https://app.uniswap.org",
    onChainChanged: (hex) => {
      activeChainHex = hex;
    },
    onRevokePermissions: () => {
      permissions.revokeOrigin("https://app.uniswap.org", "eth");
    },
  });

  // Wait a microtask for connect event
  await new Promise((r) => queueMicrotask(r));
  assert.equal(provider.isConnected(), true);
  assert.equal(provider.chainId, "0x1");
  assert.equal(provider.networkVersion, "1");
  assert.equal(provider.selectedAddress, null);

  // Track events including once()
  const accountEvents = [];
  const chainEvents = [];
  let onceCount = 0;
  provider.on("accountsChanged", (accts) => accountEvents.push(accts));
  provider.on("chainChanged", (cid) => chainEvents.push(cid));
  provider.once("chainChanged", () => {
    onceCount += 1;
  });

  // 1. Connect via eth_requestAccounts
  const accounts = await provider.request({ method: "eth_requestAccounts" });
  assert.deepEqual(accounts, [ethRecord.address]);
  assert.equal(provider.selectedAddress, ethRecord.address);
  assert.deepEqual(accountEvents.at(-1), [ethRecord.address]);

  // 2. Multi-chain switching: Mainnet -> Polygon (137) -> Sepolia (11155111) -> unknown (4902)
  await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x89" }] });
  assert.equal(provider.chainId, "0x89");
  assert.equal(provider.networkVersion, "137");
  assert.equal(await provider.request({ method: "eth_chainId" }), "0x89");
  assert.equal(await provider.request({ method: "net_version" }), "137");

  await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xaa36a7" }] });
  assert.equal(provider.chainId, "0xaa36a7");
  assert.equal(provider.networkVersion, "11155111");
  assert.equal(onceCount, 1, "once() listener must fire only once");
  assert.deepEqual(chainEvents, ["0x89", "0xaa36a7"]);

  await assert.rejects(
    () => provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xdead" }] }),
    (err) => err.code === 4902,
  );

  // 3. EIP-3085 wallet_addEthereumChain adds custom chain (31337) & switches
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: "0x7a69",
        chainName: "Anvil Local",
        rpcUrls: ["http://127.0.0.1:8545"],
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      },
    ],
  });
  assert.equal(provider.chainId, "0x7a69");
  assert.equal(chains.chainByNumericId(31337)?.name, "Anvil Local");

  // Switch back to Polygon to verify unified EVM signing on chainId 137!
  await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x89" }] });
  const typedPolygon = JSON.stringify({
    primaryType: "Permit",
    domain: {
      name: "USD Coin",
      version: "2",
      chainId: 137,
      verifyingContract: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    },
    types: {
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    message: {
      owner: ethRecord.address,
      spender: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
      value: "1000000",
      nonce: "0",
      deadline: "1893456000",
    },
  });
  const sigV3 = await provider.request({ method: "eth_signTypedData_v3", params: [ethRecord.address, typedPolygon] });
  assert.match(sigV3, /^0x[0-9a-fA-F]{130}$/);

  // 4. EIP-747 wallet_watchAsset
  const watched = await provider.request({
    method: "wallet_watchAsset",
    params: {
      type: "ERC20",
      options: {
        address: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
        symbol: "USDC.e",
        decimals: 6,
      },
    },
  });
  assert.equal(watched, true);
  assert.ok(tokens.tokensForChain("pol", 137).some((t) => t.symbol === "USDC.e"));

  // 5. EIP-2255 wallet_requestPermissions, wallet_getPermissions, wallet_revokePermissions
  await provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
  assert.deepEqual(await provider.request({ method: "eth_accounts" }), []);
  assert.deepEqual(await provider.request({ method: "wallet_getPermissions" }), []);

  const grantedPerms = await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
  assert.equal(grantedPerms[0].parentCapability, "eth_accounts");
  assert.deepEqual(grantedPerms[0].caveats[0].value, [ethRecord.address]);
  assert.deepEqual(await provider.request({ method: "eth_accounts" }), [ethRecord.address]);

  // 6. Security: legacy eth_sign MUST be refused with code 4200
  await assert.rejects(
    () => provider.request({ method: "eth_sign", params: [ethRecord.address, `0x${"ab".repeat(32)}`] }),
    (err) => err.code === 4200,
  );

  // 7. User rejection returns code 4001
  rejectNext = true;
  await assert.rejects(
    () => provider.request({ method: "personal_sign", params: ["0x48656c6c6f", ethRecord.address] }),
    (err) => err.code === 4001,
  );

  // 8. RPC failover & upstream JSON-RPC error code preservation + eth_sendTransaction gas estimate & value: "0x"
  const prevFetch = globalThis.fetch;
  let fetchCount = 0;
  let sentRawTx = "";
  let estimateGasCalled = false;
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "eth_blockNumber") {
      fetchCount += 1;
      if (fetchCount === 1) return new Response("Service Unavailable", { status: 503 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x123456" }), { status: 200 });
    }
    if (body.method === "eth_call") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: 3, message: "execution reverted", data: "0x08c379a0" } }),
        { status: 200 },
      );
    }
    if (body.method === "eth_getTransactionCount") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x5" }), { status: 200 });
    }
    if (body.method === "eth_estimateGas") {
      estimateGasCalled = true;
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x186a0" }), { status: 200 }); // 100,000
    }
    if (body.method === "eth_feeHistory") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: body.id,
          result: { baseFeePerGas: ["0x3b9aca00"], reward: [["0x5f5e100", "0x3b9aca00", "0x77359400"]] },
        }),
        { status: 200 },
      );
    }
    if (body.method === "eth_sendRawTransaction") {
      sentRawTx = body.params[0];
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: `0x${"cd".repeat(32)}` }), { status: 200 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x1" }), { status: 200 });
  };
  try {
    const blockHex = await provider.request({ method: "eth_blockNumber" });
    assert.equal(blockHex, "0x123456", "RPC failover must recover from 503 on primary endpoint");

    await assert.rejects(
      () => provider.request({ method: "eth_call", params: [{ to: "0x0000000000000000000000000000000000000001", data: "0x" }, "latest"] }),
      (err) => err.code === 3 && err.data === "0x08c379a0",
    );

    // eth_sendTransaction with value: "0x" + calldata -> estimates gas + 20% buffer (120,000) & valid 0xc0 accessList
    const txHash = await provider.request({
      method: "eth_sendTransaction",
      params: [{ to: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", value: "0x", data: "0xa9059cbb" + "00".repeat(64) }],
    });
    assert.match(txHash, /^0x[0-9a-fA-F]{64}$/);
    assert.equal(estimateGasCalled, true);
    const decodedSent = decodeRlp(hexToBytes(sentRawTx.slice(2)), 1);
    assert.equal(BigInt(`0x${bytesToHex(decodedSent.value[0].value)}`), 137n, "tx must be signed for active Polygon chainId 137");
    assert.equal(BigInt(`0x${bytesToHex(decodedSent.value[4].value)}`), 120_000n, "gasLimit must be eth_estimateGas * 1.20");
    assert.equal(bytesToHex(decodedSent.value[8].raw), "c0", "sent EIP-1559 tx must encode empty accessList as 0xc0");

    // eth_signTransaction returns raw signed EIP-1559 tx
    const rawSigned = await provider.request({
      method: "eth_signTransaction",
      params: [{ to: "0x1111111111111111111111111111111111111111", value: "0xde0b6b3a7640000", nonce: "0xa", gas: "0x5208" }],
    });
    assert.match(rawSigned, /^0x02[0-9a-fA-F]+$/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ---------------------------------------------------------------------------
// 4. Calldata, EIP-712 & Solana Decoding (tx-decode.ts)
// ---------------------------------------------------------------------------

test("tx-decode: decodes unlimited ERC-20 approve, transfer, setApprovalForAll, Permit2, SwapRouter02, EIP-712 Permit & Solana tx", () => {
  const spender = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
  const approveMax = `0x095ea7b3${spender.slice(2).padStart(64, "0")}${"ff".repeat(32)}`;
  const dApprove = txDecode.decodeCalldata(approveMax);
  assert.equal(dApprove.name, "ERC-20 approve");
  assert.equal(dApprove.unlimited, true);
  assert.equal(dApprove.risk, "high");
  assert.match(dApprove.warning, /MAX_UINT256/i);

  const transferData = `0x${bytesToHex(tokens.encodeErc20Transfer(spender, 5_000_000n))}`;
  const dTransfer = txDecode.decodeCalldata(transferData, { tokenSymbol: "USDC", tokenDecimals: 6 });
  assert.equal(dTransfer.name, "ERC-20 transfer");
  assert.ok(dTransfer.summary.includes("5 USDC"));

  const setApprovalTrue = `0xa22cb465${spender.slice(2).padStart(64, "0")}${"0".repeat(63)}1`;
  const dNft = txDecode.decodeCalldata(setApprovalTrue);
  assert.equal(dNft.risk, "high");
  assert.match(dNft.warning, /ALL NFTs/i);

  const permit2Data = `0x87517c45${"11".repeat(20).padStart(64, "0")}${spender.slice(2).padStart(64, "0")}${"ff".repeat(20).padStart(64, "0")}${(1893456000n).toString(16).padStart(64, "0")}`;
  const dPermit2 = txDecode.decodeCalldata(permit2Data);
  assert.equal(dPermit2.name, "Permit2 approve");
  assert.equal(dPermit2.unlimited, true);

  const multicallData = `0x${bytesToHex(uniswap.encodeMulticallWithDeadline([new Uint8Array([1, 2, 3, 4])], 1893456000n))}`;
  const dMulti = txDecode.decodeCalldata(multicallData);
  assert.equal(dMulti.name, "SwapRouter02 multicall");

  const dTyped = txDecode.decodeTypedData({
    primaryType: "Permit",
    domain: { name: "USD Coin", version: "2", chainId: 1 },
    message: { owner: "0x1111111111111111111111111111111111111111", value: "1000000" },
  });
  assert.equal(dTyped.risk, "high");
  assert.match(dTyped.warning, /Permit/i);

  const k1 = ed25519.keygen();
  const k2 = ed25519.keygen();
  const { tx } = buildMultiSignerSolanaTx([k1.publicKey, k2.publicKey], { versioned: true });
  const dSol = txDecode.decodeSolanaTransaction(tx);
  assert.equal(dSol.version, "v0");
  assert.equal(dSol.numRequiredSignatures, 2);
  assert.equal(dSol.transfers.length, 1);
  assert.equal(dSol.transfers[0].lamports, 1_000_000n);
});

// ---------------------------------------------------------------------------
// 5. Tx History, Receipt Polling & RBF Speed-up / Cancel (tx-history.ts)
// ---------------------------------------------------------------------------

test("tx-history: persists txs, polls receipts, and performs RBF speed-up and cancel with bumped gas", async () => {
  txHistory.clearTxHistory();
  const ethRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "eth", 0);
  const origHash = `0x${"aa".repeat(32)}`;
  const rec = txHistory.recordTx({
    hash: origHash,
    chain: "eth",
    chainId: 1,
    kind: "evm",
    from: ethRecord.address,
    to: "0x1111111111111111111111111111111111111111",
    value: "0.1 ETH",
    symbol: "ETH",
    nonce: 12,
    maxFeePerGas: "20000000000",
    maxPriorityFeePerGas: "1000000000",
    gasLimit: "21000",
    rawValueWei: "100000000000000000",
  });
  assert.equal(rec.status, "pending");

  const prevFetch = globalThis.fetch;
  const broadcastRaw = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "eth_feeHistory") {
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: 1, result: { baseFeePerGas: ["0x3b9aca00"], reward: [["0x5f5e100", "0x3b9aca00", "0x59682f00"]] } }),
        { status: 200 },
      );
    }
    if (body.method === "eth_sendRawTransaction") {
      broadcastRaw.push(body.params[0]);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: `0x${"bb".repeat(32)}` }), { status: 200 });
    }
    if (body.method === "eth_getTransactionReceipt") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "0x1" } }), { status: 200 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
  };
  try {
    const spedUp = await txHistory.speedUpEthTx(TEST_MNEMONIC, TEST_KEYRING, ethRecord, rec);
    assert.equal(spedUp.nonce, 12);
    assert.ok(BigInt(spedUp.maxFeePerGas) >= 24_000_000_000n, "RBF speed-up must bump maxFeePerGas >= 20%");
    const afterSpeedUp = txHistory.readTxHistory();
    assert.equal(afterSpeedUp.find((t) => t.hash === origHash)?.status, "replaced");

    const cancelled = await txHistory.cancelEthTx(TEST_MNEMONIC, TEST_KEYRING, ethRecord, spedUp);
    assert.equal(cancelled.nonce, 12);
    assert.equal(cancelled.to.toLowerCase(), ethRecord.address.toLowerCase());
    assert.equal(txHistory.readTxHistory().find((t) => t.hash === spedUp.hash)?.status, "cancelled");

    const status = await txHistory.pollTxReceipt(cancelled);
    assert.equal(status, "confirmed");
    assert.equal(broadcastRaw.length >= 2, true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

// ---------------------------------------------------------------------------
// 6. Solana Wallet Standard, Phantom Parity, Multi-Signer, Base64 & Jupiter
// ---------------------------------------------------------------------------

test("Solana dApp simulation: Wallet Standard registration, onlyIfTrusted, signMessage, batched signAllTransactions, multi-signer v0, base64 broadcast & SPL/Jupiter", async () => {
  memStore.clear();
  const solRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "sol", 0);
  const solPubBytes = base58.decode(solRecord.address);
  const dappOrigin = "https://jup.ag";
  let promptCount = 0;

  const approve = async (req) => {
    if (req.method === "connect") {
      if (req.params?.onlyIfTrusted) {
        if (!permissions.isSolOriginTrusted(dappOrigin)) {
          throw new eip1193.ProviderRpcError(4001, "Origin not trusted");
        }
        return solRecord.address;
      }
      promptCount += 1;
      permissions.grantSolAccount(dappOrigin, solRecord.address);
      return solRecord.address;
    }
    promptCount += 1;
    if (req.method === "signMessage") {
      const sig = web3Sign.signSolanaMessage(TEST_MNEMONIC, TEST_KEYRING, solRecord, base58.decode(req.params.message));
      return base58.encode(sig);
    }
    if (req.method === "signTransaction") {
      const signed = web3Sign.signSolanaTransaction(TEST_MNEMONIC, TEST_KEYRING, solRecord, base58.decode(req.params.tx));
      return base58.encode(signed);
    }
    if (req.method === "signAllTransactions") {
      return req.params.txs.map((encoded) =>
        base58.encode(web3Sign.signSolanaTransaction(TEST_MNEMONIC, TEST_KEYRING, solRecord, base58.decode(encoded))),
      );
    }
    if (req.method === "signAndSendTransaction") {
      const signed = web3Sign.signSolanaTransaction(TEST_MNEMONIC, TEST_KEYRING, solRecord, base58.decode(req.params.tx));
      return solProviderMod.broadcastSolanaRaw(signed, req.params.sendOptions);
    }
    throw new Error(`Unexpected solana method ${req.method}`);
  };

  const solProvider = solProviderMod.createSolanaProvider(approve);

  // 1. Wallet Standard double-handshake (wallet-standard:register-wallet + wallet-standard:app-ready)
  const bus = new EventTarget();
  const discoveredEarly = [];
  bus.addEventListener("wallet-standard:register-wallet", (ev) => {
    ev.detail({ register: (w) => { discoveredEarly.push(w); return () => {}; } });
  });
  const reg = solStandardMod.registerSolanaWalletStandard(solProvider, bus);
  assert.equal(discoveredEarly.length, 1);
  assert.equal(discoveredEarly[0].name, "Flying Tomato");

  const discoveredLate = [];
  bus.dispatchEvent(
    new CustomEvent("wallet-standard:app-ready", {
      detail: { register: (w) => { discoveredLate.push(w); return () => {}; } },
    }),
  );
  assert.equal(discoveredLate.length, 1);
  const stdWallet = discoveredLate[0];

  // 2. onlyIfTrusted silent reject BEFORE trust, silent connect AFTER trust
  await assert.rejects(() => solProvider.connect({ onlyIfTrusted: true }), (err) => err.code === 4001);
  assert.equal(promptCount, 0);

  const wsConn = await stdWallet.features["standard:connect"].connect();
  assert.equal(wsConn.accounts[0].address, solRecord.address);
  assert.equal(promptCount, 1);

  const silentConn = await solProvider.connect({ onlyIfTrusted: true });
  assert.equal(silentConn.publicKey.toBase58(), solRecord.address);
  assert.equal(promptCount, 1, "silent onlyIfTrusted connect must not prompt again");

  // 3. signMessage returns { signature, publicKey } and verifies Ed25519
  const msgBytes = utf8ToBytes("Sign in to Jupiter DEX");
  const signedMsg = await solProvider.signMessage(msgBytes);
  assert.equal(signedMsg.publicKey.toBase58(), solRecord.address);
  assert.equal(ed25519.verify(signedMsg.signature, msgBytes, solPubBytes), true);

  // 4. Batched SINGLE-PROMPT signAllTransactions (3 txs -> 1 prompt!)
  const relayer = ed25519.keygen();
  const tx1 = buildMultiSignerSolanaTx([solPubBytes], { versioned: true });
  const tx2 = buildMultiSignerSolanaTx([relayer.publicKey, solPubBytes], {
    versioned: true,
    preSignFirst: true,
    firstSignerSecret: relayer.secretKey,
  });
  const tx3 = buildMultiSignerSolanaTx([relayer.publicKey, solPubBytes], {
    versioned: false,
    preSignFirst: true,
    firstSignerSecret: relayer.secretKey,
  });

  const promptsBeforeBatch = promptCount;
  const batchSigned = await solProvider.signAllTransactions([tx1.tx, tx2.tx, tx3.tx]);
  assert.equal(promptCount - promptsBeforeBatch, 1, "signAllTransactions MUST use a single batched prompt");
  assert.equal(batchSigned.length, 3);

  // Verify multi-signer v0 tx2: slot 0 preserves relayer signature AND slot 1 has our wallet signature!
  const signedTx2Bytes = batchSigned[1].serialize();
  assert.equal(ed25519.verify(signedTx2Bytes.subarray(1, 65), tx2.message, relayer.publicKey), true, "relayer slot 0 preserved");
  assert.equal(ed25519.verify(signedTx2Bytes.subarray(65, 129), tx2.message, solPubBytes), true, "wallet slot 1 valid");

  // Verify multi-signer legacy tx3 also works via wallets.signSolana directly
  const solSecret = wallets.spendKey(TEST_MNEMONIC, TEST_KEYRING, solRecord);
  const directSigned = wallets.signSolana(tx3.tx, solSecret, solPubBytes);
  solSecret.fill(0);
  assert.equal(ed25519.verify(directSigned.subarray(1, 65), tx3.message, relayer.publicKey), true);
  assert.equal(ed25519.verify(directSigned.subarray(65, 129), tx3.message, solPubBytes), true);

  // 5. broadcastSolanaRaw uses base64 encoding + sendOptions + RPC failover
  const prevFetch = globalThis.fetch;
  let solCalls = 0;
  let capturedSendParams = null;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("lite-api.jup.ag/swap/v1/quote")) {
      return new Response(JSON.stringify({ inputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", outAmount: "100000000", inAmount: "15000000" }), { status: 200 });
    }
    if (u.includes("lite-api.jup.ag/swap/v1/swap")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      assert.equal(body.prioritizationFeeLamports, "auto");
      return new Response(JSON.stringify({ swapTransaction: Buffer.from(tx1.tx).toString("base64") }), { status: 200 });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "sendTransaction") {
      solCalls += 1;
      capturedSendParams = body.params;
      if (solCalls === 1) return new Response("Rate limited", { status: 429 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: base58.encode(new Uint8Array(64).fill(3)) }), { status: 200 });
    }
    if (body.method === "simulateTransaction") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { err: null, unitsConsumed: 84210 } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
  };
  try {
    const sendRes = await solProvider.signAndSendTransaction(tx1.tx, { skipPreflight: true, maxRetries: 3 });
    assert.ok(sendRes.signature.length > 32);
    assert.equal(solCalls, 2, "must fail over to second Solana RPC after 429");
    assert.equal(capturedSendParams[1].encoding, "base64");
    assert.equal(capturedSendParams[1].skipPreflight, true);
    assert.equal(capturedSendParams[1].maxRetries, 3);

    // 6. SPL ATA PDA derivation + SPL TransferChecked tx builder
    const usdcMint = base58.decode("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    const recipient = ed25519.keygen().publicKey;
    const ata = tokens.deriveAssociatedTokenAddress(solPubBytes, usdcMint);
    assert.equal(ata.length, 32);
    assert.throws(() => ed25519.Point.fromBytes(ata), "ATA PDA must be off the Ed25519 curve");
    const splTx = tokens.buildSplTokenTransferTx({
      owner: solPubBytes,
      recipient,
      mint: usdcMint,
      amount: 25_000_000n,
      decimals: 6,
      blockhash: new Uint8Array(32).fill(7),
      createRecipientAta: true,
    });
    const parsedSpl = txDecode.decodeSolanaTransaction(splTx);
    assert.equal(parsedSpl.feePayer, solRecord.address);
    assert.equal(parsedSpl.instructionCount, 2, "createRecipientAta=true must include ATA create + TransferChecked");

    // 7. Jupiter SPL-to-SOL quote + simulateSolanaSwap with prioritizationFeeLamports: "auto"
    const usdcAsset = uniswap.assetById("sol", "USDC");
    const solAsset = uniswap.assetById("sol", "native");
    const jupQuote = await uniswap.quoteJupiterPair(usdcAsset, solAsset, "15", { slippageBps: 100 });
    assert.equal(jupQuote.pay.symbol, "USDC");
    assert.equal(jupQuote.receive.symbol, "SOL");
    assert.equal(jupQuote.slippageBps, 100);

    const edPair = ed25519.keygen();
    const simMsg = await uniswap.simulateSolanaSwap(
      jupQuote,
      solRecord,
      "5551234567",
      "alice",
      bytesToHex(edPair.secretKey),
    );
    assert.match(simMsg, /Simulation held.*84,210 CU/);
  } finally {
    globalThis.fetch = prevFetch;
  }

  reg.unregister();
});

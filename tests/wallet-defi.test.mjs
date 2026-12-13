import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex, concatBytes } from "@noble/hashes/utils.js";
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

const uniswap = await load("uniswap.ts");
const wallets = await load("wallets.ts");
const forum = await load("forum.ts");
const web3Sign = await load("web3-sign.ts");
const solProviderMod = await load("solana-provider.ts");
const market = await load("market.ts");
const gallery = await load("gallery.ts");
const phraseMod = await load("phrase.ts");

const generatedPair = phraseMod.createMnemonic();
const TEST_MNEMONIC = generatedPair.phrase;
const TEST_KEYRING = generatedPair.keyring;

function buildMockSolanaTx(feePayerBytes, { versioned = false, ixCount = 1 } = {}) {
  const header = new Uint8Array([1, 0, 1]);
  const accountCount = new Uint8Array([2]);
  const secondKey = new Uint8Array(32).fill(7);
  const blockhash = new Uint8Array(32).fill(9);
  const ixSection =
    ixCount === 0
      ? new Uint8Array([0])
      : new Uint8Array([ixCount, 1, 1, 0, 1, 0xaa]);
  const prefix = versioned ? new Uint8Array([0x80]) : new Uint8Array([]);
  const message = concatBytes(prefix, header, accountCount, feePayerBytes, secondKey, blockhash, ixSection);
  const tx = new Uint8Array(1 + 64 + message.length);
  tx[0] = 1;
  tx.set(message, 65);
  return { tx, message };
}

test("Uniswap v3 per-chain router/quoter registry resolves Base and mainnet addresses correctly", () => {
  assert.equal(uniswap.uniswapRouter("base"), "0x2626664c2603336E57B271c5C0b26F421741e481");
  assert.equal(uniswap.uniswapQuoter("base"), "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a");
  assert.equal(uniswap.uniswapRouter("eth"), "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45");
  assert.equal(uniswap.uniswapQuoter("eth"), "0x61fFE014bA17989E743c5F6cB21bF9697530B21e");
  for (const chain of ["eth", "pol", "arb", "op", "base"]) {
    assert.match(uniswap.uniswapRouter(chain), /^0x[0-9a-fA-F]{40}$/);
    assert.match(uniswap.uniswapQuoter(chain), /^0x[0-9a-fA-F]{40}$/);
  }
  assert.throws(() => uniswap.uniswapRouter("btc"), /not configured/);
});

test("SwapRouter02 swaps wrap calldata in multicall(uint256,bytes[]) with selector 0x5ae401dc and deadline", () => {
  const deadline = 1_750_000_300n;
  const inner = uniswap.encodeExactInputSingle(
    "0x4200000000000000000000000000000000000006",
    "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    500,
    "0x1111111111111111111111111111111111111111",
    1_000_000_000_000_000_000n,
    2_000_000_000n,
  );
  const encoded = uniswap.encodeMulticallWithDeadline([inner], deadline);
  const hex = bytesToHex(encoded);
  assert.equal(hex.slice(0, 8), "5ae401dc");
  assert.equal(BigInt(`0x${hex.slice(8, 72)}`), deadline);
  assert.equal(BigInt(`0x${hex.slice(72, 136)}`), 64n);
  assert.equal(BigInt(`0x${hex.slice(136, 200)}`), 1n);

  const built = uniswap.buildSwap(
    {
      fee: 500,
      fees: [500],
      tokens: ["0x4200000000000000000000000000000000000006", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"],
      amountOut: 2_000_000_000n,
      amountIn: 1_000_000_000_000_000_000n,
      text: "",
      pay: { id: "native", symbol: "ETH", decimals: 18, token: null },
      receive: { id: "USDC", symbol: "USDC", decimals: 6, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
      minimum: 1_980_000_000n,
      tomatoFee: 2_500_000_000_000_000n,
    },
    "0x1111111111111111111111111111111111111111",
    deadline,
  );
  assert.equal(bytesToHex(built).slice(0, 8), "5ae401dc");
});

test("validateSolanaSwapTx validates legacy & v0 swaps and rejects wrong fee-payer or malformed tx", () => {
  const solRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "sol", 0);
  const pubBytes = base58.decode(solRecord.address);
  const otherBytes = new Uint8Array(32).fill(42);

  const v0 = buildMockSolanaTx(pubBytes, { versioned: true });
  const parsedV0 = uniswap.validateSolanaSwapTx(v0.tx, solRecord.address);
  assert.equal(parsedV0.version, "v0");
  assert.equal(parsedV0.feePayer, solRecord.address);

  const legacy = buildMockSolanaTx(pubBytes, { versioned: false });
  const parsedLegacy = uniswap.validateSolanaSwapTx(legacy.tx, solRecord.address);
  assert.equal(parsedLegacy.version, "legacy");

  const wrongPayer = buildMockSolanaTx(otherBytes, { versioned: true });
  assert.throws(() => uniswap.validateSolanaSwapTx(wrongPayer.tx, solRecord.address), /fee payer does not match/);

  const noIx = buildMockSolanaTx(pubBytes, { versioned: true, ixCount: 0 });
  assert.throws(() => uniswap.validateSolanaSwapTx(noIx.tx, solRecord.address), /no instructions/);

  assert.throws(() => uniswap.validateSolanaSwapTx(new Uint8Array(10), solRecord.address), /truncated/);
});

test("quoteJupiter includes platformFeeBps when feeAccount is provided", async () => {
  const prevFetch = globalThis.fetch;
  let seenUrl = "";
  globalThis.fetch = async (url) => {
    seenUrl = String(url);
    return new Response(JSON.stringify({ outAmount: "150000000", inAmount: "1000000000" }), { status: 200 });
  };
  try {
    const q = await uniswap.quoteJupiter(
      "1",
      { symbol: "USDC", decimals: 6, token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
      "FeeAccount111111111111111111111111111111111",
    );
    assert.ok(seenUrl.includes(`platformFeeBps=${uniswap.TOMATO_FEE_BPS}`));
    assert.equal(q.feeAccount, "FeeAccount111111111111111111111111111111111");
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("majority() enforces real 2-of-N quorum consensus and throws on disagreement", () => {
  assert.equal(wallets.majority(["42", "99", "42"]), "42");
  assert.equal(wallets.majority(["1000", "1000"]), "1000");
  assert.equal(wallets.majority(["7"]), "7");
  assert.throws(() => wallets.majority(["1", "2", "3"]), /consensus failed/i);
  assert.throws(() => wallets.majority(["1", "2"]), /consensus failed/i);
  assert.throws(() => wallets.majority(["1", "1", "2", "2"]), /split evenly/i);
  assert.throws(() => wallets.majority([]), /did not answer/i);
});

test("importRecord() assigns non-colliding account indices separate from derived per-chain accounts", () => {
  const eth0 = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "eth", 0);
  const sol0 = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "sol", 0);
  const history = { v: 1, records: [eth0, sol0] };
  const imp1 = wallets.importRecord(history, "11".repeat(32));
  assert.ok(imp1.account >= 100_000, `expected imported account >= 100000, got ${imp1.account}`);
  history.records.push(imp1);
  const imp2 = wallets.importRecord(history, "22".repeat(32));
  assert.equal(imp2.account, imp1.account + 1);
});

test("proveSol polls until confirmed, checks TOMATO_SOL_FEE balance delta, and blocks replay via localStorage", async () => {
  const prevFetch = globalThis.fetch;
  forum.clearSeenTx();
  const payer = "Payer111111111111111111111111111111111111111";
  const goodSig = "5".repeat(88);
  let calls = 0;

  globalThis.fetch = async () => {
    calls += 1;
    // Simulate RPC returning null for first 2 calls before confirmation lands.
    if (calls <= 2) {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          meta: {
            err: null,
            preBalances: [500_000_000, 10_000_000],
            postBalances: [449_995_000, 60_000_000],
          },
          transaction: {
            message: {
              accountKeys: [{ pubkey: payer, signer: true }, { pubkey: uniswap.TOMATO_SOL_FEE, signer: false }],
              instructions: [
                {
                  program: "system",
                  parsed: {
                    type: "transfer",
                    info: { source: payer, destination: uniswap.TOMATO_SOL_FEE, lamports: 50_000_000 },
                  },
                },
              ],
            },
          },
        },
      }),
      { status: 200 },
    );
  };

  try {
    await forum.proveSol(goodSig, payer, forum.THREAD_LAMPORTS, { attempts: 5, initialDelayMs: 1, maxDelayMs: 2 });
    assert.ok(calls >= 3, "proveSol should have polled until confirmed");
    assert.equal(forum.hasSeenTx(goodSig), true);
    assert.ok((localStorage.getItem("tomato.forum.seenTx.v1") || "").includes(goodSig));

    // Replay with the same signature must be rejected.
    await assert.rejects(
      () => forum.proveSol(goodSig, payer, forum.THREAD_LAMPORTS, { attempts: 2, initialDelayMs: 1, maxDelayMs: 2 }),
      /already been used/i,
    );

    // Insufficient recipient balance delta must be rejected even if transfer instruction claims 50_000_000.
    const shortDeltaSig = "6".repeat(88);
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            meta: {
              err: null,
              preBalances: [500_000_000, 10_000_000],
              postBalances: [490_000_000, 20_000_000], // only +10_000_000 < 50_000_000
            },
            transaction: {
              message: {
                accountKeys: [payer, uniswap.TOMATO_SOL_FEE],
                instructions: [
                  {
                    program: "system",
                    parsed: {
                      type: "transfer",
                      info: { source: payer, destination: uniswap.TOMATO_SOL_FEE, lamports: 50_000_000 },
                    },
                  },
                ],
              },
            },
          },
        }),
        { status: 200 },
      );

    await assert.rejects(
      () => forum.proveSol(shortDeltaSig, payer, forum.THREAD_LAMPORTS, { attempts: 2, initialDelayMs: 1, maxDelayMs: 2 }),
      /does not pay/i,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("proveEth rejects unconfirmed mempool transactions and accepts once confirmed with status 0x1", async () => {
  const prevFetch = globalThis.fetch;
  forum.clearSeenTx();
  const payer = "0x1111111111111111111111111111111111111111";
  const pendingHash = `0x${"aa".repeat(32)}`;
  const confirmedHash = `0x${"bb".repeat(32)}`;
  const minWei = 10_000_000_000_000_000n;

  // 1. Unconfirmed mempool tx (receipt === null, tx exists) MUST be rejected!
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "eth_getTransactionReceipt") {
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: { from: payer, to: uniswap.TOMATO_FEE_RECIPIENT, value: `0x${minWei.toString(16)}` },
      }),
      { status: 200 },
    );
  };
  try {
    await assert.rejects(
      () => forum.proveEth(pendingHash, payer, minWei, { attempts: 2, initialDelayMs: 1, maxDelayMs: 2 }),
      /not confirmed on chain/i,
    );

    // 2. Confirmed receipt on 2nd polling round succeeds.
    let receiptCalls = 0;
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (body.method === "eth_getTransactionReceipt") {
        receiptCalls += 1;
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: receiptCalls >= 4 ? { status: "0x1" } : null }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: { from: payer, to: uniswap.TOMATO_FEE_RECIPIENT, value: `0x${minWei.toString(16)}` },
        }),
        { status: 200 },
      );
    };
    await forum.proveEth(confirmedHash, payer, minWei, { attempts: 4, initialDelayMs: 1, maxDelayMs: 2 });
    assert.equal(forum.hasSeenTx(confirmedHash), true);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("personal_sign decoding, EIP-712 chainId mismatch rejection, and Solana v0 tx detection/signing", async () => {
  // personal_sign decoding: only 0x + even hex chars treated as hex bytes.
  assert.equal(new TextDecoder().decode(web3Sign.decodePersonalMessage("0x48656c6c6f")), "Hello");
  assert.equal(new TextDecoder().decode(web3Sign.decodePersonalMessage("0xWelcome!")), "0xWelcome!");
  assert.equal(new TextDecoder().decode(web3Sign.decodePersonalMessage("0x123")), "0x123");
  assert.equal(new TextDecoder().decode(web3Sign.decodePersonalMessage("plain text")), "plain text");

  const ethRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "eth", 0);
  const sigUtf8 = web3Sign.signPersonal(TEST_MNEMONIC, TEST_KEYRING, ethRecord, "0xWelcome!");
  assert.match(sigUtf8, /^0x[0-9a-fA-F]{130}$/);

  // EIP-712 domain.chainId mismatch rejection.
  const makeTyped = (chainId) =>
    JSON.stringify({
      primaryType: "Mail",
      domain: { name: "Flying Tomato", version: "1", chainId },
      types: { Mail: [{ name: "contents", type: "string" }] },
      message: { contents: "hello" },
    });
  const okTypedSig = web3Sign.signTypedV4(TEST_MNEMONIC, TEST_KEYRING, ethRecord, makeTyped(1));
  assert.match(okTypedSig, /^0x[0-9a-fA-F]{130}$/);
  assert.throws(
    () => web3Sign.signTypedV4(TEST_MNEMONIC, TEST_KEYRING, ethRecord, makeTyped(137)),
    /does not match active chain ID/i,
  );

  // Solana v0 VersionedTransaction detection & signing.
  const solRecord = wallets.deriveRecord(TEST_MNEMONIC, TEST_KEYRING, "sol", 0);
  const pubBytes = base58.decode(solRecord.address);
  const { tx: v0Tx, message: v0Msg } = buildMockSolanaTx(pubBytes, { versioned: true });
  const parsed = web3Sign.parseSolanaTransaction(v0Tx);
  assert.equal(parsed.version, "v0");
  assert.equal(parsed.feePayer, solRecord.address);

  const signedV0 = web3Sign.signSolanaTransaction(TEST_MNEMONIC, TEST_KEYRING, solRecord, v0Tx);
  const sigBytes = signedV0.subarray(1, 65);
  assert.equal(ed25519.verify(sigBytes, v0Msg, pubBytes), true);

  // Solana provider returns version: 0 for v0 signed transaction.
  const provider = solProviderMod.createSolanaProvider(async (req) => {
    if (req.method === "signTransaction") {
      assert.equal(req.params.version, 0);
      return base58.encode(signedV0);
    }
    throw new Error("unexpected");
  });
  const outTx = await provider.signTransaction({ serialize: () => v0Tx });
  assert.equal(outTx.version, 0);
});

test("MarketCard preserves proof, sig, and edPub and verifies via shopSigned(); digitalOk enforces <=2.8MB and rejects video/*", () => {
  const ed = ed25519.keygen();
  const edSecret = bytesToHex(ed.secretKey);
  const edPub = bytesToHex(ed.publicKey);
  const shop = market.bindShop(edSecret, edPub, "alice", {
    id: "shop1234",
    title: "Alice Goods",
    items: [{ id: "item1", name: "Zine PDF", kind: "digital", price: "0.05", unit: "SOL" }],
    proof: { chain: "sol", tx: "9".repeat(88), payer: "Payer111111111111111111111111111111111111111" },
  });

  const card = market.cardOf(shop);
  assert.equal(card.edPub, edPub);
  assert.equal(card.sig, shop.sig);
  assert.deepEqual(card.proof, shop.proof);
  assert.equal(market.shopSigned(card), true);

  const tampered = { ...card, proof: { ...card.proof, tx: "8".repeat(88) } };
  assert.equal(market.shopSigned(tampered), false);

  const now = Date.now();
  const verified = market.filterVerifiedShops(
    [
      { ...card, at: now },
      { ...tampered, at: now },
      { ...card, id: "stale", at: now - 60_000 },
    ],
    "@alice",
    now,
  );
  assert.equal(verified.length, 1);
  assert.equal(verified[0].id, "shop1234");

  assert.equal(market.digitalOk("application/pdf", 2_800_000), true);
  assert.equal(market.digitalOk("application/pdf", 2_800_001), false);
  assert.equal(market.digitalOk("video/mp4", 1024), false);
  assert.equal(market.digitalOk("video/webm", 512), false);
});

test("Gallery resolves ipfs:// URIs cleanly and queries both SPL Token and Solana Token-2022", async () => {
  assert.equal(gallery.resolveMediaUri("ipfs://QmHash123/art.png"), "https://ipfs.io/ipfs/QmHash123/art.png");
  assert.equal(gallery.resolveMediaUri("ipfs://ipfs/QmHash123/art.png"), "https://ipfs.io/ipfs/QmHash123/art.png");
  assert.equal(gallery.resolveMediaUri("ar://TxId123"), "https://arweave.net/TxId123");
  assert.equal(gallery.resolveMediaUri("javascript:alert(1)"), undefined);
  assert.equal(gallery.resolveMediaUri("http://insecure.example/a.png"), undefined);

  const prevFetch = globalThis.fetch;
  const queriedPrograms = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    const programId = body.params?.[1]?.programId;
    queriedPrograms.push(programId);
    const mint =
      programId === gallery.SOLANA_TOKEN_2022_PROGRAM
        ? "Mint202211111111111111111111111111111111111"
        : "MintLegacy111111111111111111111111111111111";
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          value: [
            { account: { data: { parsed: { info: { mint, tokenAmount: { decimals: 0, uiAmount: 1 } } } } } },
          ],
        },
      }),
      { status: 200 },
    );
  };
  try {
    const pieces = await gallery.fetchGallery([{ chain: "sol", address: "Owner111111111111111111111111111111111111111" }]);
    assert.ok(queriedPrograms.includes(gallery.SOLANA_TOKEN_PROGRAM));
    assert.ok(queriedPrograms.includes(gallery.SOLANA_TOKEN_2022_PROGRAM));
    assert.equal(pieces.length, 2);
    assert.ok(pieces.some((p) => p.kind === "metaplex"));
    assert.ok(pieces.some((p) => p.kind === "token-2022"));
  } finally {
    globalThis.fetch = prevFetch;
  }
});

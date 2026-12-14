<p align="center">
  <img src="public/tomato-cover.png" alt="Flying Tomato" width="280">
</p>

# Flying Tomato — Sovereign Web3 Wallet, Zero-Knowledge Comms & Encrypted Data Swarm (Android / Handset Client)

Release **0.01** (wire protocol version **0.01**). One self-contained Android application and Web3 environment: a full **MetaMask (EVM) + Phantom (Solana)** Web3 wallet, **post-quantum end-to-end encrypted chat, Circles, and Opus voice**, **Reed-Solomon encrypted Data Swarm file sharing**, **clean `.tomato` zero-knowledge Decentralized Identity Naming System (DINS) naming**, and **RSAC remote control of an optional full-node container you run yourself** — all routed through an embedded I2P router (`i2pd`) right on the phone, engineered to remain **100% cryptographically intact even if every full node goes offline**.

Optional always-on native full-node companions (all standardized on **v0.01**):
- **Linux Full Node:** [flying-tomato-full-node](https://github.com/mickpister/flying-tomato-full-node)
- **macOS Full Node + Native Encrypted GUI:** [flying-tomato-full-node-mac](https://github.com/mickpister/flying-tomato-full-node-mac)
- **Windows Full Node + Native Encrypted GUI:** [flying-tomato-full-node-windows](https://github.com/mickpister/flying-tomato-full-node-windows)

---

## What's All This Flying Tomato Business?

Ever wonder why a winged pirate tomato is hurtling straight at the surveillance Internet?

Because the modern web still forces you to trade your IP address, your DNS history, your phone metadata, and your wallet activity to centralized gatekeepers—and even legacy anonymity tools like Tor still wrestle with centralized directory authorities, single-circuit traffic correlation, plaintext local overlays, and harvest-now-decrypt-later quantum eavesdropping.

**Flying Tomato (`v0.01`)** is a rebellious, post-quantum peer-to-peer network engineered from scratch to replace that fragile stack with one cohesive, zero-IP ecosystem—where a single **24-word recovery phrase** deterministically unlocks everything you need to communicate, browse, transact, and self-host without ever leaking your network location:

- **Sovereign `.tomato` DINS Naming (Zero ICANN, Zero IP):** The **Decentralized Identity Naming System (DINS)** maps human-readable addresses like `crazymonkey.tomato` or `dins://rebel.tomato` through blinded `scrypt` tokens and a Genesis-anchored Merkle-DAG (`05/Dec/2026` *Times* Genesis Leaf-0) with dual `Ed25519 + NIST FIPS 205 SLH-DSA-SHA2-128f` proofs. Sites default to **Private** (exact-address only) or opt in to **Public Searchable** discovery via embedded ZK-Gopher search.
- **Mandatory-Garlic VoDINS Calls & Messaging:** Real-time **Voice over DINS (`ft-vodins-pq-v1`)** and messaging run *always* over zero-knowledge garlic routing with hybrid `X25519 + ML-KEM-768` (FIPS 203) ratchets and constant-rate 160-byte cover padding—no clearnet fallback, no WebRTC IP leaks.
- **Self-Healing Garlic Data Swarms:** Files, mailboxes, and `.tomato` web pages are striped into blinded 512-byte **Reed-Solomon `RS(4,2)`** shards across a three-tier weighted fair queuing mesh (`0x1098` passive / `0xe9dc` active / `0xeadd` miner).
- **Post-Quantum DeFi & Blockchain Bridge:** Two-layer **`X25519MLKEM768`** (`0x11EC`) DINS-to-IP tunneling lets your local wallet fetch Chainlink/Uniswap v3 quotes and broadcast locally signed Ethereum, Bitcoin, and Solana transactions without your IP ever touching an RPC node—and without any relay ever seeing your keys.
- **Encrypted Debian Containers & Fail-Closed 15-VPN Exit Mesh:** Spin up two-level seed-derived **LUKS2** isolated Debian virtual machines to host live `.tomato` blogs or services, and browse clearnet or Debian APT mirrors strictly through a fail-closed **Private or Public Community VPN Exit Relay** (supporting 15 API-enabled VPN providers).

Curious? Pick a browser to explore `.tomato` sites in minutes, run a full node on Linux, macOS, or Windows to strengthen the mesh, install the serverless-resilient Android client, or dive into the **39-page Technical White Paper** by **Hastiin Hóyą́**.

### Explore the Flying Tomato `v0.01` Ecosystem

| Distribution | Platform / Role | Repository |
| :--- | :--- | :--- |
| **Linux Full Node** | Canonical Root — Full Node, Encrypted 14-Workspace GUI & `--headless` Server | [`mickpister/flying-tomato-full-node`](https://github.com/mickpister/flying-tomato-full-node) |
| **macOS Full Node** | Purely Native Apple Silicon/Intel Full Node, Swift `WKWebView` GUI & Headless Server | [`mickpister/flying-tomato-full-node-mac`](https://github.com/mickpister/flying-tomato-full-node-mac) |
| **Windows Full Node** | Purely Native Windows Full Node, Edge WebView2 + DPAPI GUI & Headless Server | [`mickpister/flying-tomato-full-node-windows`](https://github.com/mickpister/flying-tomato-full-node-windows) |
| **Android Handset** | Serverless-Resilient P2P Messenger, VoDINS Phone, Data Swarm & Web3 Wallet | [`mickpister/flying-tomato-android`](https://github.com/mickpister/flying-tomato-android) |
| **Linux Browser** | Dual-Mode `.tomato` DINS, ZK-Gopher Search & Fail-Closed Exit-Relay Browser (Debian/Ubuntu) | [`mickpister/flying-tomato-linux-browser`](https://github.com/mickpister/flying-tomato-linux-browser) |
| **Windows Browser** | Native Edge WebView2 + DPAPI `.tomato` DINS & Fail-Closed Exit-Relay Browser | [`mickpister/flying-tomato-windows-browser`](https://github.com/mickpister/flying-tomato-windows-browser) |
| **macOS Browser** | Native Cocoa `WKWebView` + Keychain `.tomato` DINS & Fail-Closed Exit-Relay Browser | [`mickpister/flying-tomato-mac-browser`](https://github.com/mickpister/flying-tomato-mac-browser) |
| **Bitcoin Full Node** | Standalone Post-Quantum Bitcoin Core (`2mato1z...` / Dual-Mode P2TR+Annex) with Embedded C++20 Flying Tomato Full Node | [`mickpister/bitcoin-flying-tomato`](https://github.com/mickpister/bitcoin-flying-tomato) |
| **Technical White Paper** | 39-Page Architecture Specification & Formal Proofs by **Hastiin Hóyą́** (9 TikZ Diagrams) | [`whitepaper/flying-tomato-whitepaper.pdf`](./whitepaper/flying-tomato-whitepaper.pdf) |

---

## What This Program Is & Why It Matters

Today's Web3 and communications stack is split into fragile silos:
- **Standard Web3 wallets** (MetaMask, Phantom, Rabby) sign blockchain transactions over clearnet HTTP/WebSocket RPCs that leak your IP address, device metadata, and transaction graph to third-party RPC providers and analytics endpoints — and offer no private messaging, no encrypted file swarm, no decentralized naming proof layer, and no self-hostable zero-knowledge node.
- **Encrypted messengers** (Signal, Session, Matrix) protect chat payloads, yet still depend on centralized directories, phone-number discovery servers, or lack a real multi-chain Web3 wallet and third-party dApp execution environment.
- **Public storage & naming networks** (IPFS, ENS, DNS) either expose public CIDs/IP addresses or tie human-readable names to public clearnet/on-chain metadata.

**Flying Tomato unifies all of these into a single sovereign, serverless-first, post-quantum-ready client:**
1. **100% Full-Node-Offline P2P Survivability:** Every phone embeds its own `i2pd` router. Even if **every full node on earth goes offline**, phones keep every hardened cryptographic primitive intact: deterministic 24-word → **10-digit telephone number** reproduction, direct peer-to-peer Double Ratchet + hybrid X25519/ML-KEM-768 messaging, Circles with forward-secret epoch rotation, phone-hosted star Opus voice calls, encrypted Data Swarm local file encryption/recovery, local certified `.tomato` DINS proofs, and the entire multi-chain Web3 wallet — with **zero server dependency**.
2. **Safe Offline Duplicate `@handle` Coexistence (`@bob`):** Without an online full node enforcing global first-seen uniqueness, two independent peers may both choose `@bob`. Android keeps both peers safely separated by their cryptographic identity (`edPub` and deterministically derived 10-digit telephone number) across the phonebook (`cardsByHandle` / `lookupPhone`), keyring (`signContactByKey` / `entriesByHandle` / `entryForEdPub`), directory search (deduplicated by `commitment`), and wallet transfers (refusing ambiguous `@handle` sends and requiring deterministic phone or verified wallet address). Because each peer's 10-digit telephone number is mathematically derived from their 24-word recovery phrase (`flying-tomato/phone/v1`), restoring the 24 words always reproduces the exact same 10-digit phone number and cryptographic keypair, and full-node phone registration succeeds even if an `@handle` collides (`409`).
3. **True third-party Web3 wallet parity:** Connects to third-party EVM and Solana dApps via standard **EIP-1193**, **EIP-6963**, **Phantom (`window.phantom.solana`)**, **Solana Wallet Standard v1.0.0**, Android `WebViewCompat` document-start injection, and `wc:` / `ethereum:` / `solana:` deep links.
4. **Hardened v0.01 Cryptographic Parity Across All 4 Platforms:** Byte-identical `protocol.mjs`, `contract.mjs`, `nodeid.mjs`, `dins-cert.mjs`, and `swarmcore.mjs` shared with Linux, macOS, and Windows `v0.01` nodes:
   - Strict RFC 8032 prime-order Ed25519 verification (`{ zip215: false }`, rejecting small-order/mixed-order torsion keys and non-canonical signatures via `isValidEdPub` / `verifyEdStrict`).
   - Strict X25519 all-zero shared-secret rejection (`assertNonZeroShared`) and immediate `finally`-block secret zeroization across hybrid envelopes, garlic routing, Double Ratchet, RSAC, and external wallet boxing.
   - **X25519 + ML-KEM-768 (FIPS 203)** hybrid encryption, **FIPS 205 `slh_dsa_sha2_128f`** hash-based post-quantum ownership signatures, **secp256k1 `zkroll` Schnorr zero-knowledge proofs**, **blinded `scrypt` (`N=2^14`) tokens**, and the **`05/Dec/2026` Genesis Publication Anchor** pinned into Leaf 0 of every SHA-256 Merkle proof.
   - Android native Java bridge hardening: SAM destination injection sanitization in `I2pNode.java`, `Locale.ROOT` normalization in `SeedGate.java`, HTTPS-only `shouldOverrideUrlLoading` guard on `dappView` in `MainActivity.java`, and `FLYING-TOMATO-WALLET-DAT` leak-rule parity in `LeakRule.java`.

---

## How Does It Compare to Existing Web3 Wallets? Is This the Next-Generation Web3 Environment?

**Do any existing Web3 wallets accomplish all of this today?** **No.** Individual tools solve single slices of the stack, but no mainstream Web3 wallet combines full MetaMask + Phantom dApp compatibility with an embedded I2P router, hybrid post-quantum E2EE messaging/Circles/voice, Reed-Solomon encrypted Data Swarm file sharing, blinded `.tomato` Merkle-DAG naming, and optional opaque PGP-equivalent Linux/macOS/Windows full-node companions:

| Capability | MetaMask / Rabby | Phantom | Status | Signal / Session | **Flying Tomato v0.01 (Handset + Optional Node)** |
|---|---|---|---|---|---|
| Multi-chain EVM (EIP-1193, EIP-6963, EIP-1559, EIP-712, ERC-20, custom chains/RPCs, RBF) | Yes | Partial (EVM subset) | Partial | No | **Yes** (unified BIP-44 EVM + L2s + Sepolia + ABI/EIP-712 calldata decoding) |
| Solana (Phantom API, **Wallet Standard v1.0.0**, legacy & v0 txs, SPL/Token-2022, Jupiter) | Snap only | Yes | No | No | **Yes** (native SLIP-0010 Ed25519 + Wallet Standard + multi-signer + SPL/Token-2022 + Jupiter) |
| Embedded I2P garlic router (`i2pd`) — zero clearnet chat/discovery relays | No | No | No (Waku) | Session: Oxen; Signal: clearnet | **Yes** (`libi2pd.so`, SAM `127.0.0.1` only, `legacyClearnet() === false`) |
| Post-quantum confidentiality & signatures | No | No | No | Signal: PQXDH | **Yes** (X25519 + **ML-KEM-768** FIPS 203 + **SLH-DSA-SHA2-128f** FIPS 205) |
| Zero-knowledge discovery & mutual Introduction Process gate | No | No | No | Sealed sender / Session ID | **Yes** (`zkroll` Schnorr 141B/65B + `scrypt` blinded tokens + mandatory mutual keyring) |
| Encrypted Data Swarm file sharing (512 B Reed-Solomon 4+2 parity recovery) | No | No | No | No | **Yes** (AES-256-GCM + RS(4,2) 512 B striping + 2-shard loss recovery + P2P/swarm fallback) |
| Human-readable `.tomato` / `sub.xyz.tomato` DINS + `05/Dec/2026` Genesis Merkle DAG | ENS (public on-chain) | SNS (public on-chain) | ENS | No | **Yes** (PCH magic-bit `.to ma to`, blinded FTPK on disk, SHA-256 Merkle Leaf 0 anchor) |
| Self-hostable zero-knowledge full node (Linux / macOS / Windows `v0.01`) | No | No | Optional Waku node | No | **Yes** (`flying-tomato-full-node`, RFC-4880 CRC-24 `ftpk-pgp-v1`, zero plaintext on disk) |

---

## Precisely How It Works (Architecture & Cryptography)

### 1. Deterministic Identity Root, 10-Digit Phone Number & Vault Security
- A 24-word recovery phrase + optional keyring deterministically derives (100% offline):
  - **Identity & comms keys:** Ed25519 signing key, X25519 DH key, **ML-KEM-768** post-quantum KEM key, **FIPS 205 `slh_dsa_sha2_128f`** post-quantum signing key, `childHash = SHA-512("flying-tomato/child/v1" || 0 || edPub)`, **deterministic 10-digit telephone number** (`flying-tomato/phone/v1`), and persistent I2P destination key.
  - **Web3 wallet keys:** Standard BIP-39 / BIP-32 unified EVM accounts (`m/44'/60'/0'/0/i`, sharing one `0x` address across Ethereum, Base, Arbitrum, Optimism, Polygon, Sepolia, and custom chains), SLIP-0010 Ed25519 Solana accounts (`m/44'/501'/i'/0'`), and Bitcoin accounts — alongside `FLYING-TOMATO-WALLET-DAT` encrypted history and `0x` / Solana base58 key import.
- **Screen Lock & At-Rest Encryption:** Reopening uses a 6-digit PIN + password (or Android biometric keystore via `MainActivity.Saver`, wiped cleanly by `clearLockKey()` on `forgetPin()`). Local vault, messages, Circle keys, and private threads are encrypted at rest with **Argon2id + AES-256-GCM**; `discard()` wipes all storage keys and IndexedDB.

### 2. Zero-Knowledge Discovery, Introduction Gate, Offline Duplicate Handles & Messaging
- **Zero-Knowledge Discovery (`zkroll.ts`, `rollup.ts`):** Handles and derived phone numbers are transformed via memory-hard `scrypt` (`N=2^14, r=8, p=1`) into blinded lookup tokens (`th`, `tp`) and AES-256-GCM seal keys, paired with a secp256k1 Schnorr proof (`141 B` commitment, `65 B` proof) bound to the target container and timestamp. Private `@handle` searches **never** transmit plaintext query strings to any server.
- **Strict Introduction Process Gate (`dins-cert.mjs`, `store.ts`, `keyring.ts`):** Network messaging, Circles, voice calls, file streams, and `.tomato` DINS bindings require completing the mutual cryptographic Introduction exchange (both parties sign each other's public keys).
- **Offline Duplicate `@handle` Safety (`phonebook.ts`, `keyring.ts`, `directory.ts`, `fullnode.ts`, `store.ts`):**
  - When full nodes are offline, two peers can independently claim `@bob`. `upsertBook(..., { allowDuplicateHandle: true })` and `signContactByKey(...)` store each peer under their unique cryptographic identity (`edPub` / derived 10-digit phone) so neither overwrites the other.
  - Spoofing an existing peer's deterministic 10-digit telephone number or `edPub` with mismatched keys still immediately raises `imposter: true`.
  - When reconnecting to a full node, `publishSealedKeys` registers the deterministic 10-digit phone number first (`["p", self.phone]`) and isolates handle lookup errors so a `409` handle collision never blocks phone registration.
  - `sendToHandle` refuses ambiguous wallet transfers whenever multiple distinct peers share an offline `@handle`.
- **Hybrid Post-Quantum E2EE Messaging & Circles (`notes.ts`, `ratchet.ts`, `store.ts`):**
  - 1:1 chats use **Double Ratchet** inside hybrid **X25519 + ML-KEM-768** outer sealing with strict X25519 all-zero rejection and packet format validation.
  - All `k: "d"` drops (direct messages, Circle rosters, Circle messages, private live threads) are **hybrid-sealed end-to-end** in `notes.ts`, and container fetches run in parallel (`Promise.allSettled`) with short timeouts so offline full nodes never delay direct P2P `INBOX_KEY` delivery.
  - Circles rotate group epoch keys automatically on member addition or removal (enforcing forward secrecy against evicted members).
  - Voice calls (`voice.tsx`, `opus.ts`, `directory.ts`) encode live Opus WASM audio inside `sealFrame`/`openFrame` AES-256-GCM frames with strict sequence-number AAD binding, automatically falling back to direct phone-hosted P2P star routing whenever full-node relays are unreachable.

### 3. PCH Magic-Bit `.to ma to` Schema, `05/Dec/2026` Genesis Anchor & Blinded `.tomato` DINS
- **Cryptographic TLD Derivation (`dins-cert.mjs`):** Consolidating the frozen 20-byte PCH message-start header (`50430001e86b14631e111a88c4deeb09133ed9f7`) through the public deterministic `TOMATO_ALPHABET` (`flying-tomato/pch-tomato-alphabet/v1`) + `TOMATO_TLD_VECTOR = [15, 28, 11, 12, 9, 6]` spells `["to", "ma", "to"]` → **`.tomato`**. Flipping any single bit breaks `.tomato` derivation.
- **Immutable `05/Dec/2026` Genesis Anchor (Anti-Backdating Lower Bound):**
  ```text
  STATEMENT           = "The Times 05/Dec/2026 Q-Day: are AI and quantum computing about to break the internet?"
  H1                  = SHA-512(PCH_HEADER_BYTES)
                      = e5003c3a32c9a260654053e5e802063d9483deaf180ea55569f9cddcbdef0842
                        ac7be9d4ec85a4f88a3b3f7d9369e9289ddc82d115ff6789830cb3b781bd0945
  GENESIS_ANCHOR      = SHA-512(SHA-512(H1 || UTF8(STATEMENT)))
                      = 6d8d8c4e02d96f809f3c7f4063ef736135c97ce3907e02203f59667efe43b753
                        957ac8921ccd0397bbf8a9f40ed3435419bb244dac10b6c8f8a3fb79b58b1b16
  MERKLE_GENESIS_ROOT = SHA-256(GENESIS_ANCHOR)
                      = 4c0d1f4e50228ec5f67fa2dab0b4c1b54ee8968c04de2f86c88a8586a470b62e
  ```
  - No network claim, parental identity, or certificate can carry a timestamp prior to `2026-12-05T00:00:00Z`.
  - Every full-node DAG entry is committed into an RFC-6962 domain-separated **SHA-256 binary Merkle tree** whose **Leaf 0 is permanently pinned to `MERKLE_GENESIS_ROOT`**. Phones verify compact `O(log N)` inclusion proofs + causal DAG paths + peer-floored first-seen timestamps directly in `fullnode.ts` and the **Node** screen.
- **Clean `.tomato` / `sub.xyz.tomato` Ownership Proofs + Offline Serverless Mode:**
  - Users hold clean, human-readable addresses (`alice.tomato`, `box.alice.tomato`, `mail.box.alice.tomato`) backed by a verified `ParentalIdentity`, multi-sig Introduction `EpochKeyringCert`, detached Ed25519 ownership signature, and **FIPS 205 `slh_dsa_sha2_128f`** post-quantum hybrid signature.
  - When a full node is reachable, `bindBlindedDins` / `resolveBlindedDins` persists the record inside an opaque PGP-equivalent `ftpk-pgp-v1` packet (RFC-4880 CRC-24, zero plaintext on server disk). When all full nodes are offline, `claimCertifiedTomato` and `resolveCertifiedTomato` seamlessly operate in `serverless-local` mode with full local cryptographic verification and cached site pages (`openSite`).

### 4. Encrypted Data Swarm File Sharing (`RS(4,2)` 512-Byte Cells)
- Every file shared via **Swarm Files** (`files-view.tsx`, `files.ts`, `swarmcore.mjs`) or **Seed Admin** (`seed-admin.tsx`) is **encrypted client-side with AES-256-GCM** (bound to `ft-file-v1|name|mime` AAD) before a single byte leaves the phone.
- Ciphertext is split into `<= 468 KB` pieces and **Reed-Solomon striped (4 data + 2 parity)** into **512-byte cells**. Any **4 of 6** cells per stripe rebuild the exact piece — surviving 2 missing or corrupted shards across containers/peers — with mandatory SHA-256 verification and automatic local-mode fallback when configured full nodes are offline.

### 5. Full MetaMask + Phantom Web3 Wallet & Third-Party dApp Runtime
- **EVM / MetaMask:** EIP-1193 + EIP-6963 provider discovery, dynamic multi-chain switching & adding (`wallet_switchEthereumChain`, `wallet_addEthereumChain`), `wallet_watchAsset`, EIP-2255 per-origin permissions (`web3-permissions.ts`), `eth_sendTransaction` with `eth_estimateGas` + 20% buffer & EIP-1559 RLP `0xc0` + RBF speed-up/cancel, `personal_sign`, `eth_signTypedData_v3`/`v4`, safe `4200` refusal of legacy `eth_sign`, ERC-20 token registry & transfers (`tokens.ts`), persisted tx history (`tx-history.ts`), and Uniswap v3 multicall swaps.
- **Solana / Phantom:** **Solana Wallet Standard v1.0.0** (`solana-wallet-standard.ts`) + `window.solana` / `window.phantom.solana` (`connect({ onlyIfTrusted })`, `signMessage` returning `{ signature, publicKey }`, batched `signAllTransactions`, `signTransaction` / `signAndSendTransaction` supporting legacy + v0 VersionedTransactions & multi-signer relayer slots), SPL & Token-2022 balances + ATA PDA transfers, and Jupiter SOL↔SPL & SPL↔SPL swaps with preflight simulation and auto priority fees.
- **Human-Readable Approval & Android Bridge:** `tx-decode.ts` decodes ERC-20 `approve` (flagging unlimited `MAX_UINT256`), `transfer`, Permit2, Uniswap calls, EIP-712 typed data, and Solana instructions before signing. On Android, `MainActivity.java` injects the full EVM + Solana shim at document start via `WebViewCompat.addDocumentStartJavaScript`, enforces HTTPS-only navigation on `dappView`, routes read-only RPCs silently via `__tomatoRpc`, enforces `Web3Approve` on state-changing calls, tears down closed dApps to `about:blank`, and accepts `wc:`, `ethereum:`, and `solana:` deep links.

---

## Repository Layout (Android / Handset Client)

```text
src/components/flyingtomato/   React UI screens (Wallet, dApp Browser, Chats/Circles, People, Voice,
                               Swarm Files, Certified .tomato Names, Node/Merkle Verifier, Route Lab,
                               Forum, Market, NFTs, Alerts, Seed Admin, Wiki)
src/lib/flyingtomato/          Protocol, crypto, zkroll, dins-cert.mjs, pq-sign.ts (FIPS 205 SLH-DSA),
                               swarmcore.mjs, files.ts, notes.ts, ratchet.ts, wallets.ts, eip1193.ts,
                               solana-provider.ts, solana-wallet-standard.ts, tokens.ts, tx-decode.ts,
                               tx-history.ts, web3-permissions.ts, uniswap.ts, fullnode.ts, store.ts
android/                       Android Gradle project (API 26+, versionName "0.01"), MainActivity
                               WebViewCompat bridge, AndroidManifest.xml, embedded libi2pd.so
android/web/                   Vite mobile entrypoint bundled into android/app/src/main/assets/www/
tests/                         24 unit, governance, crypto-hardening, offline-P2P & E2E simulation suites
docs/robustness/               Mirrored ANCHOR.json, CHANGELOG.md, SCHEMATIC.md, WORKPLAN.json
```

---

## What Stays on the Phone

The 24-word recovery phrase, private signing/wallet keys, PIN, password, plaintext messages, Circle keys, and unencrypted file payloads **never leave the device**. Container routes accept only public keys, blinded `scrypt` tokens, zero-knowledge proofs, and authenticated ciphertext.

---

## Build

The Android web bundle is compiled from `android/web` into `android/app/src/main/assets/www` and packaged into the Gradle project (`versionName "0.01"`, package `net.flyingtomato.handset`, Android 8.0 / API 26 or newer; native `libi2pd.so` executes directly from `nativeLibraryDir` for Android 10+ W^X SELinux compliance).

```sh
npm install
npm run build:android                 # web bundle into android/app/src/main/assets/www
cd android && ./gradlew assemblePhoneDebug
```

## Phone to phone, container optional

Every phone runs its own I2P router (`i2pd`, SAM on `127.0.0.1` only). Its I2P address and 10-digit telephone number are deterministically derived from the 24-word recovery phrase, like all signing and encryption keys, so restoring the 24 words reproduces the exact same phone number, keys, and I2P address completely offline. Phones reach each other directly over that router: a one-line protocol (`FT1`: `ping`, `hello`, `card`, `wire`) and persistent streams for calls and files. Nothing leaves the phone except through its own router.

A full-node container ([flying-tomato-full-node](https://github.com/mickpister/flying-tomato-full-node) on Linux, [flying-tomato-full-node-mac](https://github.com/mickpister/flying-tomato-full-node-mac) on macOS, or [flying-tomato-full-node-windows](https://github.com/mickpister/flying-tomato-full-node-windows) on Windows) is optional. Without one, invite links, duplicate offline `@handle` coexistence, chat, Circles, encrypted files, phone-hosted star voice calls, local certified `.tomato` proofs, and the entire multi-chain Web3 wallet continue working peer-to-peer with full cryptographic hardening intact. A container adds what a phone cannot do while it is off: an opaque mailbox for hybrid-sealed drops and notes, zero-knowledge discovery by blinded name or number, opaque PGP-equivalent `FTPK` key persistence, federated `.tomato` DINS Merkle-DAG resolution, encrypted 512 B RS(4,2) Data Swarm seeding, and sealed backups that open only with the recovery phrase.

## Checks

Every phone check, from the repository root:

```sh
npm run check            # typecheck:ft, then test:ft (all 24 tests/*.test.mjs suites + E2E simulations)
cd android && ./gradlew testPhoneDebugUnitTest   # JVM tests of the bridge rules (WireTest, LeakTest)
```

`npm run test:ft` resolves the sibling full-node repository automatically (`TOMATO_NODE_DIR` → `../flying-tomato-full-node`). Full simulation and hardening suites cover:
- `tests/offline-p2p-resilience.test.mjs` — 100% offline 24-word → 10-digit phone reproduction, duplicate offline `@bob` coexistence with imposter spoof detection, strict RFC 8032 Ed25519 + X25519 low-order rejection, and serverless `.tomato` PQ claim/resolution.
- `tests/sim-web3-dapps.test.mjs` — MetaMask EVM (EIP-1193/EIP-6963/EIP-1559/EIP-712/ERC-20/permissions) & Phantom Solana (Wallet Standard/legacy+v0/multi-signer/SPL) third-party dApp simulation.
- `tests/sim-outage-circles-ratchet.test.mjs` — Multi-phone Double Ratchet + key rotation + Circle eviction forward secrecy + full mid-session container outage serverless failover + encrypted Data Swarm recovery.
- `tests/sim-zk-privacy-audit.test.mjs` — End-to-end wire-tap and recursive disk/`localStorage` canary-secret audit verifying zero plaintext leaks before/after lock and `discard()`.
- `tests/dins-intro-gate.test.mjs` — PCH `.to ma to`, `05/Dec/2026` Genesis Anchor, SHA-256 Merkle proofs, blinded FTPK `.tomato` bind/resolve, and live FIPS 205 `slh_dsa_sha2_128f` post-quantum hybrid verification.

The robustness plan and its evidence are mirrored byte-identically in `docs/robustness/`.

## Help

Security review and protocol audits are welcome, especially where a mistake costs someone money or leaks an address:
- EIP-1559 RLP signing, unified BIP-44/SLIP-0010 derivation, Web3 approval decoding, and the 0.25% swap fee path.
- Garlic peel, hybrid-sealed drops, and 512-byte RS(4,2) swarm cells (byte-identical across Android, Linux, macOS, and Windows).
- Zero-knowledge discovery proofs (`zkroll` 141B/65B) and blinded `scrypt` tokens.
- The `i2pd` router packaged in the APK (must speak only to `127.0.0.1:7656`).
- `WebViewCompat` document-start injection and origin isolation in `MainActivity.java`.

Open an issue or a pull request. Never include a seed phrase, a private key, an admin token, or a GitHub token in an issue, pull request, or commit.

---

## Technical White Paper (`whitepaper/`)

The complete 38-page macro-level Flying Tomato `v0.01` technical white paper—with 8 native TikZ architecture diagrams (including a dedicated full-page Complete Network Model Schematic), formal cryptographic proofs, Android serverless P2P & L3 `VpnService` TUN bridge specification, and 34 verified references—is bundled in [`whitepaper/`](whitepaper/):

- Compiled PDF: [`whitepaper/flying-tomato-whitepaper.pdf`](whitepaper/flying-tomato-whitepaper.pdf)

---

## License, Attribution & Security

- **Author & Copyright:** `Copyright (c) 2026 Hastiin Hóyą́`
- **License:** Governed by the **Modified Conditional MIT License** in [`LICENSE`](./LICENSE), covering all software, internal cryptographic and networking functionality, forks, derivative works, and the Technical White Paper (`whitepaper/flying-tomato-whitepaper.pdf`). **Hastiin Hóyą́** retains full modification and revocation rights (with prior compliant releases grandfathered unless post-notification utilization is initiated, and permanent unfettered MIT rights reserved for non-commercial academic research and study with no financial gain).
- **Security Disclosures:** See [`SECURITY.md`](./SECURITY.md) for responsible cryptographic and zero-IP vulnerability reporting.

## Discoverability & Related Topics

`tor-alternative` · `tor-replacement` · `tor-browser-alternative` · `onion-routing-replacement` · `garlic-routing` · `i2p-network` · `anonymous-browser` · `darknet-browser` · `censorship-resistant-network` · `zero-ip-networking` · `post-quantum-cryptography` · `ml-kem-768` · `x25519mlkem768` · `slh-dsa` · `zero-knowledge-proofs` · `merkle-dag-ledger` · `end-to-end-encrypted-messenger` · `decentralized-dns` · `dins` · `tomato-domains` · `encrypted-voip` · `vodins` · `private-web-browser` · `luks2-encrypted-containers` · `vpn-exit-relay` · `p2p-mesh-network` · `reed-solomon-data-swarm` · `uniswap-v3-privacy` · `defi-privacy-bridge` · `sovereign-digital-identity`

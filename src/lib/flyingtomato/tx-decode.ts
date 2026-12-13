import { base58 } from "@scure/base";

export const MAX_UINT256 = (1n << 256n) - 1n;
export const UNLIMITED_THRESHOLD = 1n << 255n;
export const MAX_UINT160 = (1n << 160n) - 1n;
export const UNLIMITED_UINT160_THRESHOLD = 1n << 159n;

export type DecodedField = {
  label: string;
  value: string;
  mono?: boolean;
  warn?: boolean;
};

export type DecodedCalldata = {
  selector: string;
  name: string;
  summary: string;
  risk: "low" | "medium" | "high";
  warning?: string;
  unlimited?: boolean;
  fields: DecodedField[];
};

export type DecodedTypedData = {
  primaryType: string;
  domainName?: string;
  domainVersion?: string;
  domainChainId?: string;
  verifyingContract?: string;
  risk: "low" | "medium" | "high";
  warning?: string;
  fields: DecodedField[];
};

export type DecodedSolanaTransfer = {
  from?: string;
  to?: string;
  lamports?: bigint;
  program: string;
};

export type DecodedSolanaTx = {
  version: "legacy" | "v0";
  feePayer: string;
  numRequiredSignatures: number;
  signerKeys: string[];
  accountCount: number;
  instructionCount: number;
  programs: string[];
  transfers: DecodedSolanaTransfer[];
  summary: string;
  risk: "low" | "medium" | "high";
  warning?: string;
};

const KNOWN_SOLANA_PROGRAMS: Record<string, string> = {
  "11111111111111111111111111111111": "System Program",
  TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA: "SPL Token",
  TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb: "SPL Token-2022",
  ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL: "Associated Token",
  ComputeBudget111111111111111111111111111111: "Compute Budget",
  JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4: "Jupiter v6",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "Memo",
  whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc: "Orca Whirlpool",
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8": "Raydium AMM",
};

function readWordHex(bodyHex: string, index: number): string {
  const start = index * 64;
  return bodyHex.slice(start, start + 64);
}

function readWordUint(bodyHex: string, index: number): bigint | null {
  const word = readWordHex(bodyHex, index);
  if (word.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(word)) return null;
  return BigInt(`0x${word}`);
}

function readWordAddress(bodyHex: string, index: number): string | null {
  const word = readWordHex(bodyHex, index);
  if (word.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(word)) return null;
  return `0x${word.slice(24)}`;
}

function formatTokenAmount(raw: bigint, decimals?: number, symbol?: string): string {
  if (raw >= UNLIMITED_THRESHOLD) return "UNLIMITED (MAX_UINT256)";
  if (decimals == null) return raw.toString();
  const base = 10n ** BigInt(decimals);
  const whole = raw / base;
  const frac = (raw % base).toString().padStart(decimals, "0").replace(/0+$/, "").slice(0, 6);
  const num = frac ? `${whole}.${frac}` : whole.toString();
  return symbol ? `${num} ${symbol}` : num;
}

function formatTimestamp(sec: bigint): string {
  if (sec >= UNLIMITED_UINT160_THRESHOLD || sec > 4_102_444_800n) return `${sec.toString()} (far future / never)`;
  try {
    return new Date(Number(sec) * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC";
  } catch {
    return sec.toString();
  }
}

export function decodeCalldata(
  dataHex?: string,
  opts?: { tokenSymbol?: string; tokenDecimals?: number },
): DecodedCalldata | null {
  if (!dataHex || dataHex === "0x" || dataHex.length < 10) return null;
  const clean = dataHex.trim().replace(/^0x/i, "").toLowerCase();
  if (clean.length < 8 || !/^[0-9a-f]+$/.test(clean)) return null;
  const selector = `0x${clean.slice(0, 8)}`;
  const body = clean.slice(8);

  // ERC-20 approve(address spender, uint256 amount)
  if (selector === "0x095ea7b3") {
    const spender = readWordAddress(body, 0);
    const amount = readWordUint(body, 1);
    if (spender && amount != null) {
      const unlimited = amount >= UNLIMITED_THRESHOLD;
      const zero = amount === 0n;
      return {
        selector,
        name: "ERC-20 approve",
        summary: zero
          ? `Revoke token allowance for ${spender}`
          : unlimited
            ? `UNLIMITED token approval for ${spender}`
            : `Approve ${formatTokenAmount(amount, opts?.tokenDecimals, opts?.tokenSymbol)} for ${spender}`,
        risk: unlimited ? "high" : zero ? "low" : "medium",
        unlimited,
        warning: unlimited
          ? "WARNING: Unlimited approval (MAX_UINT256) allows this spender to drain your entire token balance."
          : undefined,
        fields: [
          { label: "Action", value: zero ? "Revoke ERC-20 Allowance" : "ERC-20 Approve" },
          { label: "Spender", value: spender, mono: true },
          {
            label: "Amount",
            value: formatTokenAmount(amount, opts?.tokenDecimals, opts?.tokenSymbol),
            warn: unlimited,
          },
        ],
      };
    }
  }

  // ERC-20 transfer(address to, uint256 amount)
  if (selector === "0xa9059cbb") {
    const to = readWordAddress(body, 0);
    const amount = readWordUint(body, 1);
    if (to && amount != null) {
      return {
        selector,
        name: "ERC-20 transfer",
        summary: `Transfer ${formatTokenAmount(amount, opts?.tokenDecimals, opts?.tokenSymbol)} to ${to}`,
        risk: "low",
        fields: [
          { label: "Action", value: "ERC-20 Transfer" },
          { label: "Recipient", value: to, mono: true },
          { label: "Amount", value: formatTokenAmount(amount, opts?.tokenDecimals, opts?.tokenSymbol) },
        ],
      };
    }
  }

  // ERC-20 transferFrom(address from, address to, uint256 amount)
  if (selector === "0x23b872dd") {
    const from = readWordAddress(body, 0);
    const to = readWordAddress(body, 1);
    const amount = readWordUint(body, 2);
    if (from && to && amount != null) {
      return {
        selector,
        name: "ERC-20 transferFrom",
        summary: `Transfer ${formatTokenAmount(amount, opts?.tokenDecimals, opts?.tokenSymbol)} from ${from} to ${to}`,
        risk: "medium",
        fields: [
          { label: "Action", value: "ERC-20 transferFrom" },
          { label: "From", value: from, mono: true },
          { label: "To", value: to, mono: true },
          { label: "Amount", value: formatTokenAmount(amount, opts?.tokenDecimals, opts?.tokenSymbol) },
        ],
      };
    }
  }

  // ERC-721 / ERC-1155 setApprovalForAll(address operator, bool approved)
  if (selector === "0xa22cb465") {
    const operator = readWordAddress(body, 0);
    const approvedWord = readWordUint(body, 1);
    if (operator && approvedWord != null) {
      const approved = approvedWord !== 0n;
      return {
        selector,
        name: "setApprovalForAll",
        summary: approved ? `Grant full NFT operator approval to ${operator}` : `Revoke NFT operator approval for ${operator}`,
        risk: approved ? "high" : "low",
        unlimited: approved,
        warning: approved
          ? "WARNING: setApprovalForAll(true) grants the operator full control to transfer ALL NFTs you own in this collection."
          : undefined,
        fields: [
          { label: "Action", value: "NFT setApprovalForAll" },
          { label: "Operator", value: operator, mono: true },
          { label: "Approved", value: approved ? "TRUE (all tokens)" : "FALSE (revoke)", warn: approved },
        ],
      };
    }
  }

  // Permit2 approve(address token, address spender, uint160 amount, uint48 expiration)
  if (selector === "0x87517c45") {
    const token = readWordAddress(body, 0);
    const spender = readWordAddress(body, 1);
    const amount = readWordUint(body, 2);
    const expiration = readWordUint(body, 3);
    if (token && spender && amount != null && expiration != null) {
      const unlimited = amount >= UNLIMITED_UINT160_THRESHOLD;
      return {
        selector,
        name: "Permit2 approve",
        summary: `Permit2 approve ${spender} on token ${token}`,
        risk: unlimited ? "high" : "medium",
        unlimited,
        warning: unlimited ? "WARNING: Unlimited Permit2 allowance (MAX_UINT160)." : undefined,
        fields: [
          { label: "Action", value: "Permit2 Approve" },
          { label: "Token", value: token, mono: true },
          { label: "Spender", value: spender, mono: true },
          { label: "Amount", value: unlimited ? "UNLIMITED (MAX_UINT160)" : amount.toString(), warn: unlimited },
          { label: "Expiration", value: formatTimestamp(expiration) },
        ],
      };
    }
  }

  // Uniswap SwapRouter02 multicall(uint256 deadline, bytes[] data)
  if (selector === "0x5ae401dc") {
    const deadline = readWordUint(body, 0);
    const arrayOffset = readWordUint(body, 1);
    const count = arrayOffset != null ? readWordUint(body, Number(arrayOffset / 32n)) : null;
    const fields: DecodedField[] = [{ label: "Action", value: "Uniswap SwapRouter02 multicall" }];
    if (deadline != null) fields.push({ label: "Deadline", value: formatTimestamp(deadline) });
    if (count != null) fields.push({ label: "Batched calls", value: count.toString() });
    return {
      selector,
      name: "SwapRouter02 multicall",
      summary: `Uniswap SwapRouter02 multicall (${count?.toString() ?? "?"} calls)`,
      risk: "medium",
      fields,
    };
  }

  // Uniswap SwapRouter02 exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))
  if (selector === "0x04e45aaf") {
    const tokenIn = readWordAddress(body, 0);
    const tokenOut = readWordAddress(body, 1);
    const fee = readWordUint(body, 2);
    const recipient = readWordAddress(body, 3);
    const amountIn = readWordUint(body, 4);
    const amountOutMin = readWordUint(body, 5);
    if (tokenIn && tokenOut && fee != null && recipient && amountIn != null && amountOutMin != null) {
      return {
        selector,
        name: "Uniswap exactInputSingle",
        summary: `Swap ${amountIn.toString()} of ${tokenIn} -> ${tokenOut}`,
        risk: "medium",
        fields: [
          { label: "Action", value: "Uniswap V3 exactInputSingle" },
          { label: "Token In", value: tokenIn, mono: true },
          { label: "Token Out", value: tokenOut, mono: true },
          { label: "Pool Fee", value: `${Number(fee) / 10000}%` },
          { label: "Recipient", value: recipient, mono: true },
          { label: "Amount In", value: amountIn.toString() },
          { label: "Min Out", value: amountOutMin.toString() },
        ],
      };
    }
  }

  // Uniswap SwapRouter02 exactInput((bytes,address,uint256,uint256))
  if (selector === "0xb858183f") {
    return {
      selector,
      name: "Uniswap exactInput",
      summary: "Uniswap V3 multi-hop exactInput swap",
      risk: "medium",
      fields: [
        { label: "Action", value: "Uniswap V3 exactInput (multi-hop)" },
        { label: "Calldata size", value: `${Math.floor(clean.length / 2)} bytes` },
      ],
    };
  }

  // Uniswap Universal Router execute(bytes commands, bytes[] inputs, uint256 deadline)
  if (selector === "0x3593564c") {
    const deadline = readWordUint(body, 2);
    return {
      selector,
      name: "Uniswap Universal Router execute",
      summary: "Uniswap Universal Router swap execution",
      risk: "medium",
      fields: [
        { label: "Action", value: "Uniswap Universal Router execute" },
        ...(deadline != null ? [{ label: "Deadline", value: formatTimestamp(deadline) }] : []),
        { label: "Calldata size", value: `${Math.floor(clean.length / 2)} bytes` },
      ],
    };
  }

  // WETH deposit() / withdraw(uint256) / unwrapWETH9(uint256,address)
  if (selector === "0xd0e30db0") {
    return {
      selector,
      name: "WETH deposit",
      summary: "Wrap ETH to WETH",
      risk: "low",
      fields: [{ label: "Action", value: "Wrap ETH (WETH deposit)" }],
    };
  }
  if (selector === "0x2e1a7d4d") {
    const wad = readWordUint(body, 0);
    return {
      selector,
      name: "WETH withdraw",
      summary: "Unwrap WETH to ETH",
      risk: "low",
      fields: [
        { label: "Action", value: "Unwrap WETH" },
        ...(wad != null ? [{ label: "Amount (wei)", value: wad.toString() }] : []),
      ],
    };
  }
  if (selector === "0x49404b7c") {
    const minAmount = readWordUint(body, 0);
    const recipient = readWordAddress(body, 1);
    return {
      selector,
      name: "unwrapWETH9",
      summary: `Unwrap WETH9 to ${recipient ?? "recipient"}`,
      risk: "low",
      fields: [
        { label: "Action", value: "unwrapWETH9" },
        ...(recipient ? [{ label: "Recipient", value: recipient, mono: true }] : []),
        ...(minAmount != null ? [{ label: "Min Amount", value: minAmount.toString() }] : []),
      ],
    };
  }

  const byteLen = Math.floor(clean.length / 2);
  return {
    selector,
    name: "Contract call",
    summary: `Unknown contract call ${selector} (${byteLen} bytes)`,
    risk: "medium",
    fields: [
      { label: "Selector", value: selector, mono: true, warn: true },
      { label: "Calldata size", value: `${byteLen} bytes` },
    ],
  };
}

function flattenTypedValue(value: unknown, prefix = "", out: DecodedField[] = [], depth = 0): DecodedField[] {
  if (out.length >= 16) return out;
  if (value == null || typeof value !== "object") {
    const text = String(value);
    out.push({
      label: prefix || "value",
      value: text.length > 90 ? `${text.slice(0, 90)}…` : text,
      mono: /^0x[0-9a-fA-F]+$/.test(text),
    });
    return out;
  }
  if (Array.isArray(value)) {
    out.push({ label: prefix || "items", value: `[${value.length} items]` });
    return out;
  }
  if (depth >= 2) {
    const raw = JSON.stringify(value);
    out.push({ label: prefix || "struct", value: raw.length > 90 ? `${raw.slice(0, 90)}…` : raw, mono: true });
    return out;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    flattenTypedValue(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  }
  return out;
}

export function decodeTypedData(typedJson: string | Record<string, unknown>): DecodedTypedData {
  const parsed = (typeof typedJson === "string" ? JSON.parse(typedJson) : typedJson) as {
    primaryType?: string;
    domain?: { name?: string; version?: string; chainId?: string | number; verifyingContract?: string };
    message?: Record<string, unknown>;
  };
  const primaryType = parsed.primaryType || "TypedData";
  const domainName = parsed.domain?.name;
  const domainVersion = parsed.domain?.version;
  const domainChainId = parsed.domain?.chainId != null ? String(parsed.domain.chainId) : undefined;
  const verifyingContract = parsed.domain?.verifyingContract;

  const fields: DecodedField[] = [];
  if (domainName) fields.push({ label: "Domain", value: domainVersion ? `${domainName} v${domainVersion}` : domainName });
  if (domainChainId) fields.push({ label: "Domain chainId", value: domainChainId });
  if (verifyingContract) fields.push({ label: "Contract", value: verifyingContract, mono: true });
  fields.push({ label: "Primary type", value: primaryType });

  let risk: "low" | "medium" | "high" = "low";
  let warning: string | undefined;

  const lowerType = primaryType.toLowerCase();
  if (lowerType.includes("permit")) {
    risk = "high";
    warning = "WARNING: Gasless Permit signature grants token spending permission off-chain. Verify spender and amount.";
  } else if (lowerType.includes("order")) {
    risk = "medium";
    warning = "Marketplace / swap order signature. Verify assets, amounts, and expiration.";
  }

  if (parsed.message && typeof parsed.message === "object") {
    flattenTypedValue(parsed.message, "", fields, 0);
  }

  return {
    primaryType,
    domainName,
    domainVersion,
    domainChainId,
    verifyingContract,
    risk,
    warning,
    fields,
  };
}

function readCompactU16(bytes: Uint8Array, offset: number): [number, number] {
  let length = 0;
  let shift = 0;
  let at = offset;
  while (at < bytes.length && shift <= 14) {
    const byte = bytes[at]!;
    at += 1;
    length |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return [length, at];
    shift += 7;
  }
  throw new Error("Truncated compact-u16 in Solana transaction.");
}

function readU64LE(bytes: Uint8Array, offset: number): bigint {
  let out = 0n;
  for (let i = 7; i >= 0; i -= 1) {
    out = (out << 8n) | BigInt(bytes[offset + i]!);
  }
  return out;
}

export function decodeSolanaTransaction(raw: Uint8Array): DecodedSolanaTx {
  if (!(raw instanceof Uint8Array) || raw.length < 68) {
    throw new Error("The Solana transaction is truncated.");
  }
  const [sigCount, sigOffset] = readCompactU16(raw, 0);
  const messageStart = sigOffset + sigCount * 64;
  if (sigCount < 1 || messageStart >= raw.length) {
    throw new Error("The Solana transaction has invalid signature slots.");
  }
  const message = raw.subarray(messageStart);
  const versioned = (message[0]! & 0x80) !== 0;
  const version: "legacy" | "v0" = versioned ? "v0" : "legacy";
  const headerOffset = versioned ? 1 : 0;
  const numRequiredSignatures = message[headerOffset]!;
  const [accountCount, keysStart] = readCompactU16(message, headerOffset + 3);
  if (accountCount < numRequiredSignatures || keysStart + accountCount * 32 + 32 > message.length) {
    throw new Error("The Solana transaction account keys or blockhash are truncated.");
  }
  const accounts: string[] = [];
  for (let i = 0; i < accountCount; i += 1) {
    accounts.push(base58.encode(message.subarray(keysStart + i * 32, keysStart + (i + 1) * 32)));
  }
  const feePayer = accounts[0]!;
  const signerKeys = accounts.slice(0, numRequiredSignatures);

  // Instructions start immediately after the 32-byte recent blockhash
  let cursor = keysStart + accountCount * 32 + 32;
  const programs = new Set<string>();
  const transfers: DecodedSolanaTransfer[] = [];
  let instructionCount = 0;

  if (cursor < message.length) {
    try {
      const [ixCount, afterIxCount] = readCompactU16(message, cursor);
      instructionCount = ixCount;
      cursor = afterIxCount;
      for (let i = 0; i < ixCount && cursor < message.length; i += 1) {
        const programIdIndex = message[cursor]!;
        cursor += 1;
        const [acctIdxCount, afterAcctCount] = readCompactU16(message, cursor);
        cursor = afterAcctCount;
        const acctIndices: number[] = [];
        for (let a = 0; a < acctIdxCount && cursor < message.length; a += 1) {
          acctIndices.push(message[cursor]!);
          cursor += 1;
        }
        const [dataLen, afterDataLen] = readCompactU16(message, cursor);
        cursor = afterDataLen;
        const ixData = message.subarray(cursor, cursor + dataLen);
        cursor += dataLen;

        const programAddr = accounts[programIdIndex] ?? `unknown#${programIdIndex}`;
        const programLabel = KNOWN_SOLANA_PROGRAMS[programAddr] ?? `${programAddr.slice(0, 6)}…${programAddr.slice(-4)}`;
        programs.add(programLabel);

        // System Program Transfer: opcode 2 (u32le) + lamports (u64le)
        if (
          programAddr === "11111111111111111111111111111111" &&
          ixData.length >= 12 &&
          ixData[0] === 2 &&
          ixData[1] === 0 &&
          ixData[2] === 0 &&
          ixData[3] === 0
        ) {
          const lamports = readU64LE(ixData, 4);
          transfers.push({
            from: accounts[acctIndices[0] ?? -1],
            to: accounts[acctIndices[1] ?? -1],
            lamports,
            program: "System Program",
          });
        }
      }
    } catch {
      // Partial decode still returns header/account info cleanly
    }
  }

  const programList = [...programs];
  const summary =
    transfers.length > 0
      ? `Transfer ${transfers
          .map((t) => `${Number(t.lamports ?? 0n) / 1e9} SOL to ${t.to ? `${t.to.slice(0, 6)}…${t.to.slice(-4)}` : "recipient"}`)
          .join(", ")}`
      : `${instructionCount} instruction${instructionCount === 1 ? "" : "s"} (${programList.join(", ") || "Solana"})`;

  const hasUnknown = programList.some((p) => p.includes("…") || p.startsWith("unknown#"));
  return {
    version,
    feePayer,
    numRequiredSignatures,
    signerKeys,
    accountCount,
    instructionCount,
    programs: programList,
    transfers,
    summary,
    risk: hasUnknown ? "medium" : "low",
    warning:
      numRequiredSignatures > 1
        ? `Multi-signer transaction (${numRequiredSignatures} required signers). Fee payer: ${feePayer.slice(0, 6)}…${feePayer.slice(-4)}.`
        : undefined,
  };
}

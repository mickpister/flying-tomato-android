import type { ChainId } from "./chains";

export type Piece = {
  id: string;
  chain: ChainId;
  name: string;
  kind: string;
  image?: string;
  owner: string;
};

const SCOUT: Partial<Record<ChainId, string>> = {
  eth: "https://eth.blockscout.com",
  pol: "https://polygon.blockscout.com",
  base: "https://base.blockscout.com",
  arb: "https://arbitrum.blockscout.com",
  op: "https://optimism.blockscout.com",
  gno: "https://gnosis.blockscout.com",
  scroll: "https://scroll.blockscout.com",
  celo: "https://celo.blockscout.com",
};

export const SOLANA_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const SOLANA_TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

/** Resolves ipfs:// and ar:// URIs to HTTPS gateways when the user explicitly opts in to loading external NFT media. */
export function resolveMediaUri(uri?: string): string | undefined {
  if (!uri || typeof uri !== "string") return undefined;
  const trimmed = uri.trim();
  if (!trimmed) return undefined;
  let candidate = trimmed;
  if (/^ipfs:\/\//i.test(candidate)) {
    const rest = candidate.replace(/^ipfs:\/\//i, "").replace(/^ipfs\//i, "").replace(/^\/+/, "");
    if (!rest) return undefined;
    candidate = `https://ipfs.io/ipfs/${rest}`;
  } else if (/^ar:\/\//i.test(candidate)) {
    const rest = candidate.replace(/^ar:\/\//i, "").replace(/^\/+/, "");
    if (!rest) return undefined;
    candidate = `https://arweave.net/${rest}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:") return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

type Row = { chain: ChainId; address: string };

export async function fetchGallery(rows: Row[]): Promise<Piece[]> {
  const groups = await Promise.all(rows.map((row) => one(row).catch(() => [] as Piece[])));
  const seen = new Set<string>();
  const pieces: Piece[] = [];
  for (const group of groups) {
    for (const piece of group) {
      if (seen.has(piece.id)) continue;
      seen.add(piece.id);
      pieces.push(piece);
    }
  }
  return pieces;
}

async function one(row: Row): Promise<Piece[]> {
  if (row.chain === "btc") return ordinals(row.address);
  if (row.chain === "sol") return solana(row.address);
  const host = SCOUT[row.chain];
  if (!host) return [];
  return scout(host, row.chain, row.address);
}

async function scout(host: string, chain: ChainId, address: string): Promise<Piece[]> {
  const url = `${host}/api/v2/addresses/${address}/nft?type=ERC-721,ERC-1155`;
  const response = await fetch(url);
  if (!response.ok) return [];
  const json = (await response.json()) as { items?: unknown[] };
  const pieces: Piece[] = [];
  for (const raw of json.items ?? []) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as {
      id?: string;
      token_type?: string;
      image_url?: string;
      metadata?: { name?: string; image?: string };
      token?: { name?: string; symbol?: string; type?: string };
      owner?: { hash?: string };
    };
    const owner = item.owner?.hash ?? address;
    if (owner.toLowerCase() !== address.toLowerCase()) continue;
    const id = `${chain}:${item.token?.name ?? "nft"}:${item.id ?? pieces.length}`;
    pieces.push({
      id,
      chain,
      name: item.metadata?.name || item.token?.name || item.token?.symbol || "Untitled",
      kind: item.token?.type || item.token_type || "ERC-721",
      image: item.image_url || item.metadata?.image,
      owner,
    });
  }
  return pieces;
}

async function ordinals(address: string): Promise<Piece[]> {
  const response = await fetch(`https://api.hiro.so/ordinals/v1/inscriptions?address=${address}&limit=24`);
  if (!response.ok) return [];
  const json = (await response.json()) as {
    results?: { id?: string; number?: number; content_type?: string; address?: string }[];
  };
  return (json.results ?? [])
    .filter((item) => item.id && (!item.address || item.address === address))
    .map((item) => ({
      id: `btc:${item.id}`,
      chain: "btc" as const,
      name: `Inscription ${item.number ?? item.id}`,
      kind: "ordinal",
      image: item.content_type?.startsWith("image/") ? `https://api.hiro.so/ordinals/v1/inscriptions/${item.id}/content` : undefined,
      owner: address,
    }));
}

async function solanaProgram(address: string, programId: string, kind: string): Promise<Piece[]> {
  const response = await fetch("https://api.mainnet-beta.solana.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getTokenAccountsByOwner",
      params: [address, { programId }, { encoding: "jsonParsed" }],
    }),
  });
  if (!response.ok) return [];
  const json = (await response.json()) as {
    result?: { value?: { account?: { data?: { parsed?: { info?: { mint?: string; tokenAmount?: { decimals?: number; uiAmount?: number } } } } } }[] };
  };
  const pieces: Piece[] = [];
  for (const row of json.result?.value ?? []) {
    const info = row.account?.data?.parsed?.info;
    const amount = info?.tokenAmount;
    if (!info?.mint || amount?.decimals !== 0 || amount.uiAmount !== 1) continue;
    pieces.push({
      id: `sol:${info.mint}`,
      chain: "sol",
      name: `${info.mint.slice(0, 4)}…${info.mint.slice(-4)}`,
      kind,
      owner: address,
    });
  }
  return pieces;
}

async function solana(address: string): Promise<Piece[]> {
  const results = await Promise.allSettled([
    solanaProgram(address, SOLANA_TOKEN_PROGRAM, "metaplex"),
    solanaProgram(address, SOLANA_TOKEN_2022_PROGRAM, "token-2022"),
  ]);
  const pieces: Piece[] = [];
  for (const item of results) {
    if (item.status === "fulfilled") pieces.push(...item.value);
  }
  return pieces;
}

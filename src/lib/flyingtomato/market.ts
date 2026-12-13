import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { childHash, signChild, verifyChild } from "./child";
import { readShops, writeContainer } from "./container";
import { publishMarket, pullMarket, type MarketCard as BaseMarketCard } from "./directory";
import { payInternalEth, proveSol, threadQuote } from "./forum";
import { TOMATO_SOL_FEE } from "./uniswap";
import { transferSolana, type PaymentProof, type WalletRecord } from "./wallets";

export const SHOP_LAMPORTS = 100_000_000n;
export const DIGITAL_MAX_BYTES = 2_800_000;
const IMAGE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/bmp", "image/avif", "image/apng"]);
const STALE_MS = 20_000;
const ORDERS_KEY = "tomato.market.orders.v1";

export type ShopItem = {
  id: string;
  name: string;
  kind: "digital" | "physical";
  price: string;
  unit: "SOL" | "ETH";
  image?: { mime: string; body: string };
  address?: string;
  digital?: { name: string; mime: string; body: string };
};

export type Shop = {
  id: string;
  title: string;
  host: string;
  edPub: string;
  child: string;
  sig: string;
  items: ShopItem[];
  proof: { chain: "sol" | "eth"; tx: string; payer: string; wei?: string };
};

export type SignedMarketCard = BaseMarketCard & {
  edPub: string;
  sig: string;
  proof: Shop["proof"];
};

export type BuyerOrder = {
  id: string;
  shopId: string;
  shopTitle: string;
  host: string;
  itemId: string;
  itemName: string;
  kind: "digital" | "physical";
  price: string;
  unit: "SOL" | "ETH";
  recipient: string;
  deliveryNote?: string;
  tx: string;
  at: number;
};

export function shopQuoteWei(threadWei: bigint): bigint {
  return threadWei * 2n;
}

export function imageOk(mime: string, bytes: number): boolean {
  return IMAGE.has(mime) && bytes > 0 && bytes <= 2 * 1024 * 1024;
}

export function digitalOk(mime: string, bytes: number): boolean {
  const cleanMime = (mime || "application/octet-stream").trim().toLowerCase();
  if (cleanMime.startsWith("video/")) return false;
  return bytes > 0 && bytes <= DIGITAL_MAX_BYTES;
}

function digest(body: string): string {
  return bytesToHex(sha256(utf8ToBytes(body))).slice(0, 64);
}

function keepItem(row: ShopItem): ShopItem | null {
  if (!row?.id || !row.name) return null;
  if (row.kind !== "digital" && row.kind !== "physical") return null;
  if (row.unit !== "SOL" && row.unit !== "ETH") return null;
  if (row.image && !imageOk(row.image.mime, Math.floor((row.image.body.length * 3) / 4))) return null;
  if (row.digital && !digitalOk(row.digital.mime, Math.floor((row.digital.body.length * 3) / 4))) return null;
  return {
    id: row.id.slice(0, 40),
    name: row.name.slice(0, 80),
    kind: row.kind,
    price: row.price.slice(0, 32),
    unit: row.unit,
    image: row.image,
    address: row.address?.slice(0, 300),
    digital: row.digital,
  };
}

export function keepShop(row: Shop): Shop | null {
  if (!row?.id || !row.host || !row.child || !row.proof?.tx || row.items.length > 15) return null;
  const items = row.items.map(keepItem).filter((item): item is ShopItem => item != null);
  return { ...row, title: row.title.slice(0, 80), items };
}

export function listShops(mnemonic: string, keyring: string): Shop[] {
  return readShops(mnemonic, keyring).map(keepShop).filter((shop): shop is Shop => shop != null);
}

export function saveShop(mnemonic: string, keyring: string, shop: Shop) {
  const clean = keepShop(shop);
  if (!clean) throw new Error("That marketplace is not valid.");
  const shops = listShops(mnemonic, keyring).filter((item) => item.id !== clean.id);
  shops.push(clean);
  writeContainer(mnemonic, keyring, shops);
}

export function cardOf(shop: Shop): SignedMarketCard {
  return {
    v: 1,
    id: shop.id,
    host: shop.host,
    child: shop.child,
    title: shop.title,
    edPub: shop.edPub,
    sig: shop.sig,
    proof: { ...shop.proof },
    items: shop.items.map((item) => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      price: item.price,
      unit: item.unit,
      image: item.image ? digest(item.image.body) : "",
    })),
  };
}

export function statementOf(shop: Pick<Shop, "id" | "child" | "proof">): string {
  return `market|${shop.child}|${shop.id}|${shop.proof.tx}`;
}

export function bindShop(edSecret: string, edPub: string, handle: string, shop: Omit<Shop, "child" | "sig" | "edPub" | "host">): Shop {
  const child = childHash(edPub);
  const next: Shop = { ...shop, host: handle, edPub, child, sig: "" };
  next.sig = signChild(edSecret, statementOf(next));
  return next;
}

export function shopSigned(shop: Pick<Shop, "id" | "child" | "edPub" | "sig" | "proof">): boolean {
  if (!shop?.id || !shop.child || !shop.edPub || !shop.sig || !shop.proof?.tx) return false;
  try {
    return shop.child === childHash(shop.edPub) && verifyChild(shop.edPub, statementOf(shop), shop.sig);
  } catch {
    return false;
  }
}

export async function payShopSol(mnemonic: string, keyring: string, record: WalletRecord): Promise<string> {
  const sig = await transferSolana(mnemonic, keyring, record, TOMATO_SOL_FEE, SHOP_LAMPORTS);
  await proveSol(sig, record.address, SHOP_LAMPORTS);
  return sig;
}

export async function payShopEth(mnemonic: string, keyring: string, record: WalletRecord): Promise<{ tx: string; wei: string }> {
  const quote = await threadQuote();
  const wei = shopQuoteWei(quote.ethWei);
  const tx = await payInternalEth(mnemonic, keyring, record, wei);
  return { tx, wei: wei.toString() };
}

export function proofFrom(shop: Shop): PaymentProof {
  return { id: shop.id, chain: shop.proof.chain, tx: shop.proof.tx, payer: shop.proof.payer, wei: shop.proof.wei, at: Date.now(), child: shop.child };
}

export async function seedShop(edSecret: string, shop: Shop): Promise<void> {
  if (!shopSigned(shop)) throw new Error("The child hash does not match this username.");
  await publishMarket(edSecret, cardOf(shop));
}

export function filterVerifiedShops(
  rows: (BaseMarketCard & Partial<Pick<SignedMarketCard, "edPub" | "sig" | "proof">> & { at: number })[],
  handle = "",
  now = Date.now(),
): (SignedMarketCard & { at: number })[] {
  const live = rows.filter((row): row is SignedMarketCard & { at: number } => {
    if (now - row.at >= STALE_MS) return false;
    if (!row.edPub || !row.sig || !row.proof?.tx) return false;
    return shopSigned({
      id: row.id,
      child: row.child,
      edPub: row.edPub,
      sig: row.sig,
      proof: row.proof,
    });
  });
  const needle = handle.trim().toLowerCase().replace(/^@/, "");
  if (!needle) return live;
  return live.filter((row) => row.host.toLowerCase() === needle);
}

export async function findShops(handle = ""): Promise<(SignedMarketCard & { at: number })[]> {
  const rows = await pullMarket();
  return filterVerifiedShops(rows, handle);
}

export function listOrders(): BuyerOrder[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const parsed = JSON.parse(localStorage.getItem(ORDERS_KEY) || "[]") as unknown;
    return Array.isArray(parsed) ? (parsed as BuyerOrder[]) : [];
  } catch {
    return [];
  }
}

export function recordOrder(order: BuyerOrder): BuyerOrder[] {
  const next = [order, ...listOrders().filter((item) => item.id !== order.id)].slice(0, 50);
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(ORDERS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

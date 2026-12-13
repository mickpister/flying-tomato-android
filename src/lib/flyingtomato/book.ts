import { sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { ChainId } from "./chains";
import { boundContext, handshake, handshakeOk, type Handshake } from "./escrow";
import { assertClear } from "./vault";
import { amountUnits, ownershipHolds, readBalance, signOwnership, type WalletRecord } from "./wallets";

export type BookOrder = {
  id: string;
  side: "bid" | "ask";
  chain: ChainId;
  tokenS: string;
  tokenB: string;
  address: string;
  amountS: string;
  amountB: string;
  validUntil: number;
  commitment: string;
  owner: string;
  handshake: Handshake;
  spendSig: string;
};

export function bookContext(order: Pick<BookOrder, "side" | "chain" | "tokenS" | "tokenB" | "address" | "amountS" | "amountB" | "validUntil">): string {
  return boundContext("book", [
    order.side,
    order.chain,
    order.tokenS,
    order.tokenB,
    order.address,
    order.amountS,
    order.amountB,
    String(order.validUntil),
  ]);
}

function orderHash(order: Omit<BookOrder, "id" | "commitment" | "owner" | "handshake" | "spendSig">): string {
  return bytesToHex(sha512(utf8ToBytes(bookContext(order))));
}

/** The offer is signed by the key that spends the address. A watched address cannot sign it. */
export async function commitOrder(
  order: Omit<BookOrder, "id" | "commitment" | "owner" | "handshake" | "spendSig">,
  owner: string,
  phone: string,
  edSecretHex: string,
  mnemonic: string,
  keyring: string,
  record: WalletRecord,
): Promise<BookOrder> {
  if (record.chain !== order.chain || record.address.toLowerCase() !== order.address.toLowerCase()) {
    throw new Error("The offer is not for an address this phone spends.");
  }
  const balance = await readBalance(order.chain, order.address);
  const size = amountUnits(order.amountS, balance.decimals);
  if (size == null || size <= 0n) throw new Error("Enter the amount you are offering.");
  if (size > balance.units) throw new Error("That offer is larger than the available balance.");
  const context = bookContext(order);
  const spendSig = signOwnership(mnemonic, keyring, record, context);
  if (!ownershipHolds(order.chain, order.address, context, spendSig)) {
    throw new Error("The address key did not sign this offer.");
  }
  const bound = handshake(phone, owner, edSecretHex, context);
  if (!handshakeOk(bound, context)) throw new Error("The handshake did not verify.");
  const commitment = orderHash(order);
  const made: BookOrder = { ...order, id: commitment.slice(0, 16), commitment, owner, handshake: bound, spendSig };
  assertClear(JSON.stringify(made));
  return made;
}

export function orderHashOf(order: BookOrder): string {
  return orderHash(order);
}

export function orderBound(order: BookOrder): boolean {
  const context = bookContext(order);
  return (
    orderHashOf(order) === order.commitment &&
    handshakeOk(order.handshake, context) &&
    ownershipHolds(order.chain, order.address, context, order.spendSig)
  );
}

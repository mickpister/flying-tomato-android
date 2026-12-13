import type { ChainId } from "./chains";

/** Canonical contracts. The address is the asset. An endpoint does not get to name a different one. */
export type Stable = {
  symbol: "USDC" | "USDT" | "DAI" | "USDe" | "PYUSD";
  decimals: number;
  token: string;
};

const BOOK: Partial<Record<ChainId, Stable[]>> = {
  eth: [
    { symbol: "USDC", decimals: 6, token: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
    { symbol: "USDT", decimals: 6, token: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
    { symbol: "DAI", decimals: 18, token: "0x6B175474E89094C44Da98b954EedeAC495271d0F" },
    { symbol: "USDe", decimals: 18, token: "0x4c9EDD5852cd905f086C759E8383e09bff1E68B3" },
    { symbol: "PYUSD", decimals: 6, token: "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8" },
  ],
  pol: [
    { symbol: "USDC", decimals: 6, token: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" },
    { symbol: "USDT", decimals: 6, token: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F" },
    { symbol: "DAI", decimals: 18, token: "0x8f3Cf7ad23Cd3CaDbD9735AFf958023239c6A063" },
  ],
  arb: [
    { symbol: "USDC", decimals: 6, token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
    { symbol: "USDT", decimals: 6, token: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" },
    { symbol: "DAI", decimals: 18, token: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1" },
  ],
  op: [
    { symbol: "USDC", decimals: 6, token: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" },
    { symbol: "USDT", decimals: 6, token: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58" },
    { symbol: "DAI", decimals: 18, token: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1" },
  ],
  base: [{ symbol: "USDC", decimals: 6, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
  sol: [
    { symbol: "USDC", decimals: 6, token: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" },
    { symbol: "USDT", decimals: 6, token: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" },
    { symbol: "PYUSD", decimals: 6, token: "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo" },
  ],
};

export function stablesOn(chain: ChainId): Stable[] {
  return BOOK[chain] ?? [];
}

export function stableBySymbol(chain: ChainId, symbol: string): Stable | null {
  return stablesOn(chain).find((item) => item.symbol === symbol) ?? null;
}

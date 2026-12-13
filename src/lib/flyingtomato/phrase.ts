import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { concatBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import rawWords from "./words.txt?raw";
import rawBip from "./bip39.txt?raw";

export const MIXER_LABEL = "keyword ring mixer";
export const PHRASE_WORDS = 24;
export const KEYRING_WORDS = 3;

const ENTROPY = 32;
const CHECKSUM = 4;
const PAYLOAD = ENTROPY + CHECKSUM;

let words: string[] | null = null;
let lookup: Map<string, number> | null = null;

export type PhrasePair = { phrase: string; keyring: string };

function list(): string[] {
  if (!words) words = rawWords.replace(/\r/g, "").split("\n").filter((word) => word.length >= 3);
  return words;
}

function index(): Map<string, number> {
  if (!lookup) lookup = new Map(list().map((word, at) => [word, at]));
  return lookup;
}

export function wordlistSize(): number {
  return list().length;
}

function normalize(phrase: string): string[] {
  return phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function reserved(root: string, face: string): Set<string> | null {
  const turned = reverseWord(root);
  if (turned === root || face.length === 0) return null;
  return new Set([face, root, turned]);
}

function takeUnique(canonical: string[], shown: string[]): boolean {
  const used = new Set<string>();
  if (canonical.length !== shown.length) return false;
  for (let i = 0; i < shown.length; i++) {
    const marks = reserved(canonical[i], shown[i]);
    if (!marks) return false;
    for (const mark of marks) if (used.has(mark)) return false;
    for (const mark of marks) used.add(mark);
  }
  return true;
}

function reverseWord(word: string): string {
  return [...word].reverse().join("");
}

function maskBit(mask: number, at: number): boolean {
  return ((mask >>> at) & 1) === 1;
}

function maskBytes(mask: number): Uint8Array {
  return new Uint8Array([(mask >>> 16) & 255, (mask >>> 8) & 255, mask & 255]);
}

function bytesToBig(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) + BigInt(byte);
  return value;
}

function bigToBytes(value: bigint, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

function digits(value: bigint, count: number): number[] {
  const radix = BigInt(list().length);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    out.push(Number(value % radix));
    value /= radix;
  }
  return out.reverse();
}

function undigits(parts: string[]): bigint | null {
  const radix = BigInt(list().length);
  let value = 0n;
  for (const word of parts) {
    const at = index().get(word);
    if (at === undefined) return null;
    value = value * radix + BigInt(at);
  }
  return value;
}

function phraseChecksum(entropy: Uint8Array, mask: number): Uint8Array {
  return sha256(concatBytes(utf8ToBytes("flying-tomato-phrase-v2"), entropy, maskBytes(mask))).slice(0, CHECKSUM);
}

function keyringChecksum(entropy: Uint8Array, mask: number): number {
  const sum = sha256(concatBytes(utf8ToBytes("flying-tomato-keyring-v1"), entropy, maskBytes(mask)));
  return (sum[0] << 8) | sum[1];
}

function encodeCanonical(entropy: Uint8Array, mask: number): string[] {
  const checksum = phraseChecksum(entropy, mask);
  const payload = new Uint8Array(PAYLOAD);
  payload.set(entropy);
  payload.set(checksum, ENTROPY);
  return digits(bytesToBig(payload), PHRASE_WORDS).map((digit) => list()[digit]);
}

function decodeCanonical(parts: string[], mask: number): Uint8Array | null {
  const value = undigits(parts);
  if (value === null || value >> BigInt(PAYLOAD * 8)) return null;
  const payload = bigToBytes(value, PAYLOAD);
  const entropy = payload.slice(0, ENTROPY);
  const checksum = payload.slice(ENTROPY);
  const expect = phraseChecksum(entropy, mask);
  for (let i = 0; i < CHECKSUM; i++) if (checksum[i] !== expect[i]) return null;
  return entropy;
}

function decodeKeyring(parts: string[]): { mask: number; sum: number } | null {
  if (parts.length !== KEYRING_WORDS) return null;
  const value = undigits(parts);
  if (value === null || value >= 1n << 40n) return null;
  return { mask: Number(value >> 16n), sum: Number(value & 0xffffn) };
}

function orientation(word: string): "forward" | "back" | "bad" {
  const rev = reverseWord(word);
  const here = index().has(word);
  const there = index().has(rev);
  if (here && (rev === word || !there)) return "forward";
  if (!here && there) return "back";
  return "bad";
}

function infer(phrase: string): { entropy: Uint8Array; mask: number } | null {
  const typed = normalize(phrase);
  if (typed.length !== PHRASE_WORDS) return null;
  let mask = 0;
  const canonical: string[] = [];
  for (let i = 0; i < PHRASE_WORDS; i++) {
    const way = orientation(typed[i]);
    if (way === "bad") return null;
    if (way === "back") {
      mask |= 1 << i;
      canonical.push(reverseWord(typed[i]));
    } else canonical.push(typed[i]);
  }
  const entropy = decodeCanonical(canonical, mask);
  return entropy ? { entropy, mask } : null;
}

function ringFrom(entropy: Uint8Array, mask: number): string {
  const sum = keyringChecksum(entropy, mask);
  const packed = (BigInt(mask) << 16n) | BigInt(sum);
  return digits(packed, KEYRING_WORDS).map((digit) => list()[digit]).join(" ");
}

export function keyringFromPhrase(phrase: string): string | null {
  const modern = openBip(phrase);
  if (modern) {
    modern.entropy.fill(0);
    return "";
  }
  const opened = infer(phrase);
  if (!opened) return null;
  try {
    return ringFrom(opened.entropy, opened.mask);
  } finally {
    opened.entropy.fill(0);
  }
}

export function openPhrase(phrase: string, keyring: string): { entropy: Uint8Array; mask: number } | null {
  if (!keyring.trim()) {
    const modern = openBip(phrase);
    if (modern) return modern;
    return infer(phrase);
  }
  const ring = decodeKeyring(normalize(keyring));
  const typed = normalize(phrase);
  if (!ring) return infer(phrase);
  if (typed.length !== PHRASE_WORDS) return null;
  const canonical: string[] = [];
  for (let i = 0; i < PHRASE_WORDS; i++) {
    const word = maskBit(ring.mask, i) ? reverseWord(typed[i]) : typed[i];
    if (!index().has(word)) return null;
    canonical.push(word);
  }
  const entropy = decodeCanonical(canonical, ring.mask);
  if (!entropy || keyringChecksum(entropy, ring.mask) !== ring.sum) {
    entropy?.fill(0);
    return null;
  }
  return { entropy, mask: ring.mask };
}

export function reversalFlags(phrase: string, keyring: string): boolean[] | null {
  const opened = openPhrase(phrase, keyring);
  if (!opened) return null;
  opened.entropy.fill(0);
  return Array.from({ length: PHRASE_WORDS }, (_, at) => maskBit(opened.mask, at));
}

export function mnemonicState(phrase: string, keyring = ""): "ok" | "count" | "checksum" {
  if (normalize(phrase).length !== PHRASE_WORDS) return "count";
  if (keyring.trim() && normalize(keyring).length !== KEYRING_WORDS) return "count";
  const opened = openPhrase(phrase, keyring);
  if (!opened) return "checksum";
  opened.entropy.fill(0);
  return "ok";
}

export function createMnemonic(pool?: Uint8Array): PhrasePair {
  const fresh = randomBytes(32);
  const mixed = pool && pool.byteLength > 0 ? concatBytes(fresh, pool) : fresh;
  const entropy = sha512(mixed).slice(0, ENTROPY);
  fresh.fill(0);
  if (mixed !== fresh) mixed.fill(0);
  const phrase = encodeBip(entropy);
  const opened = openBip(phrase);
  const same = opened !== null && opened.entropy.every((byte, at) => byte === entropy[at]);
  entropy.fill(0);
  opened?.entropy.fill(0);
  if (!same) throw new Error("Could not build a phrase.");
  return { phrase, keyring: "" };
}

const BIP_COUNT = 2048;
const TWO256 = 1n << 256n;

let bipWords: string[] | null = null;
let bipIndex: Map<string, number> | null = null;
let bipReverse: Int16Array | null = null;
let bipSpan = 0n;

function bip(): string[] {
  if (!bipWords) {
    const words = rawBip.replace(/\r/g, "").trim().split("\n");
    if (words.length !== BIP_COUNT || new Set(words).size !== BIP_COUNT) {
      throw new Error("Word list is not the 2048-word list.");
    }
    bipWords = words;
  }
  return bipWords;
}

function bipLookup(): Map<string, number> {
  if (!bipIndex) bipIndex = new Map(bip().map((word, at) => [word, at]));
  return bipIndex;
}

function bipRev(): Int16Array {
  if (!bipReverse) {
    const words = bip();
    const at = bipLookup();
    const rev = new Int16Array(BIP_COUNT).fill(-1);
    for (let i = 0; i < words.length; i++) {
      const other = at.get(reverseWord(words[i]));
      if (other !== undefined && other !== i) rev[i] = other;
    }
    bipReverse = rev;
  }
  return bipReverse;
}

function codeSpan(): bigint {
  if (bipSpan === 0n) {
    const rev = bipRev();
    let extras = 0;
    for (let i = 0; i < rev.length; i++) if (rev[i] > i) extras++;
    let width = BigInt(BIP_COUNT);
    let space = 1n;
    for (let i = 0; i < PHRASE_WORDS; i++) {
      space *= width;
      width -= 1n;
      if (extras > 0) {
        width -= 1n;
        extras--;
      }
    }
    bipSpan = space / TWO256;
    if (bipSpan < 2n) throw new Error("Word list is too small for a checked phrase.");
  }
  return bipSpan;
}

function freshDeck(): number[] {
  const deck = new Array<number>(BIP_COUNT);
  for (let i = 0; i < BIP_COUNT; i++) deck[i] = i;
  return deck;
}

function pull(deck: number[], digit: number): number {
  const pick = deck[digit];
  deck.splice(digit, 1);
  const other = bipRev()[pick];
  if (other >= 0) {
    const at = deck.indexOf(other);
    if (at >= 0) deck.splice(at, 1);
  }
  return pick;
}

function phraseValue(entropy: Uint8Array): bigint {
  let checksum = 0n;
  for (const byte of sha256(entropy)) checksum = (checksum << 8n) + BigInt(byte);
  return (checksum % codeSpan()) * TWO256 + bytesToBig(entropy);
}

function encodeBip(entropy: Uint8Array): string {
  let value = phraseValue(entropy);
  const deck = freshDeck();
  const words = bip();
  const shown: string[] = [];
  for (let i = 0; i < PHRASE_WORDS; i++) {
    const radix = BigInt(deck.length);
    const digit = Number(value % radix);
    value /= radix;
    shown.push(words[pull(deck, digit)]);
  }
  if (value !== 0n) throw new Error("Could not build a phrase.");
  return shown.join(" ");
}

function openBip(phrase: string): { entropy: Uint8Array; mask: number } | null {
  const typed = normalize(phrase);
  if (typed.length !== PHRASE_WORDS) return null;
  const at = bipLookup();
  const deck = freshDeck();
  const digits: number[] = [];
  const radices: number[] = [];
  for (const word of typed) {
    const index = at.get(word);
    if (index === undefined) return null;
    const digit = deck.indexOf(index);
    if (digit < 0) return null;
    digits.push(digit);
    radices.push(deck.length);
    pull(deck, digit);
  }
  let value = 0n;
  for (let i = digits.length - 1; i >= 0; i--) value = value * BigInt(radices[i]) + BigInt(digits[i]);
  if (value >= codeSpan() * TWO256) return null;
  const entropy = bigToBytes(value % TWO256, ENTROPY);
  let checksum = 0n;
  for (const byte of sha256(entropy)) checksum = (checksum << 8n) + BigInt(byte);
  if (checksum % codeSpan() !== value / TWO256) {
    entropy.fill(0);
    return null;
  }
  return { entropy, mask: 0 };
}

export function recoverySheet(phrase: string): string {
  return normalize(phrase).join(" ");
}

/** Paste is the 24 words only. Numbers are ignored. The mixer is rebuilt from which words are reversed. */
export function readRecoverySheet(text: string): { phrase: string; keyring: string } {
  const phrase = sheetTokens(text).slice(0, PHRASE_WORDS).join(" ");
  return { phrase, keyring: keyringFromPhrase(phrase) ?? "" };
}

function sheetTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((token) => token.replace(/^\d+\./, "").replace(/[^a-z]/g, ""))
    .filter((token) => token.length > 0);
}

export function phraseSeed(phrase: string, keyring: string): Uint8Array {
  const opened = openPhrase(phrase, keyring);
  if (!opened) throw new Error("This phrase does not match its reversal keyring.");
  const material = concatBytes(opened.entropy, maskBytes(opened.mask));
  try {
    return pbkdf2(sha512, material, utf8ToBytes("flying-tomato-seed-v2"), { c: 2048, dkLen: 64 });
  } finally {
    material.fill(0);
    opened.entropy.fill(0);
  }
}

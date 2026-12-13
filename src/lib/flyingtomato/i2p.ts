/**
 * I2P SAM v3 command lines and reply parsers. Nothing in this file opens a socket.
 *
 * The phone bridge must open the TCP socket. An Android WebView cannot open raw
 * TCP to 127.0.0.1:7656, and this module is what the WebView bundle would import,
 * so it does not import node:net and it does not dial. Native code outside the
 * WebView writes the strings from the builders to a real SAM bridge and passes
 * the router's reply lines to the parsers. This file is not that bridge. A reply
 * whose RESULT is not OK throws. No function here returns RESULT=OK unless that
 * text was in the line it was given.
 *
 * Default bridge address, which the socket owner must actually connect to:
 * 127.0.0.1:7656. After STREAM STATUS RESULT=OK the same socket is raw bytes.
 */

export const SAM_HOST = "127.0.0.1";
export const SAM_PORT = 7656;

const VERBS = ["HELLO REPLY", "SESSION STATUS", "NAMING REPLY", "STREAM STATUS"] as const;
export type SamVerb = (typeof VERBS)[number];

export type SamFields = Record<string, string>;

export type SamReply = {
  verb: SamVerb;
  fields: SamFields;
};

function assertToken(label: string, value: string, pattern: RegExp): void {
  if (!pattern.test(value)) throw new Error(`SAM ${label} is not a single token.`);
}

/** One SAM command line, including the trailing newline the router requires. */
function command(line: string): string {
  return `${line}\n`;
}

/**
 * HELLO VERSION. i2pd accepts 3.0 and 3.1 (`SAMVersionAcceptable` in SAM.cpp).
 * MIN=3.0 MAX=3.1 is the range that router will answer with RESULT=OK.
 */
export function buildHello(min = "3.0", max = "3.1"): string {
  assertToken("HELLO MIN", min, /^\d+\.\d+$/);
  assertToken("HELLO MAX", max, /^\d+\.\d+$/);
  return command(`HELLO VERSION MIN=${min} MAX=${max}`);
}

export type SessionStyle = "STREAM" | "DATAGRAM" | "RAW";

export function buildSessionCreate(options: {
  style: SessionStyle;
  id: string;
  destination?: string;
  signatureType?: number;
}): string {
  assertToken("session ID", options.id, /^[A-Za-z0-9_.-]{1,64}$/);
  const destination = options.destination ?? "TRANSIENT";
  if (destination !== "TRANSIENT") {
    assertToken("DESTINATION", destination, /^[A-Za-z0-9~-]+=*$/);
  }
  let line = `SESSION CREATE STYLE=${options.style} ID=${options.id} DESTINATION=${destination}`;
  if (options.signatureType != null) {
    if (!Number.isInteger(options.signatureType) || options.signatureType < 0) {
      throw new Error("SAM SIGNATURE_TYPE must be a non-negative integer.");
    }
    line += ` SIGNATURE_TYPE=${options.signatureType}`;
  }
  return command(line);
}

export function buildNamingLookup(name: string): string {
  assertToken("NAME", name, /^[^\s]+$/);
  return command(`NAMING LOOKUP NAME=${name}`);
}

export function buildStreamConnect(options: {
  id: string;
  destination: string;
  silent?: boolean;
}): string {
  assertToken("session ID", options.id, /^[A-Za-z0-9_.-]{1,64}$/);
  assertToken("DESTINATION", options.destination, /^[^\s]+$/);
  const silent = options.silent === true ? "true" : "false";
  return command(
    `STREAM CONNECT ID=${options.id} DESTINATION=${options.destination} SILENT=${silent}`,
  );
}

/**
 * Parse one SAM reply line. Quoted values (`MESSAGE="not ready"`) may contain
 * spaces. Unquoted values end at whitespace. `=` inside a value is kept.
 */
export function parseSamReply(line: string): SamReply {
  const text = line.replace(/\r?\n$/, "").trim();
  if (!text) throw new Error("SAM reply was empty.");
  const verb = VERBS.find((item) => text === item || text.startsWith(`${item} `));
  if (!verb) throw new Error(`SAM reply is not a known status line: ${text}`);
  const rest = text.slice(verb.length).trim();
  const fields: SamFields = {};
  let i = 0;
  while (i < rest.length) {
    while (rest[i] === " " || rest[i] === "\t") i += 1;
    if (i >= rest.length) break;
    const eq = rest.indexOf("=", i);
    if (eq <= i) throw new Error(`SAM ${verb} has a field without a value: ${text}`);
    const key = rest.slice(i, eq);
    if (!/^[A-Za-z0-9_.]+$/.test(key)) {
      throw new Error(`SAM ${verb} has a bad field name: ${text}`);
    }
    i = eq + 1;
    let value = "";
    if (rest[i] === '"') {
      i += 1;
      while (i < rest.length && rest[i] !== '"') {
        value += rest[i];
        i += 1;
      }
      if (rest[i] !== '"') throw new Error(`SAM ${verb} has an unclosed quote: ${text}`);
      i += 1;
    } else {
      const start = i;
      while (i < rest.length && rest[i] !== " " && rest[i] !== "\t") i += 1;
      value = rest.slice(start, i);
    }
    fields[key] = value;
  }
  if (!fields.RESULT) throw new Error(`SAM ${verb} was missing RESULT: ${text}`);
  return { verb, fields };
}

function refuse(reply: SamReply): void {
  if (reply.fields.RESULT === "OK") return;
  const message = reply.fields.MESSAGE ? ` MESSAGE=${reply.fields.MESSAGE}` : "";
  throw new Error(`SAM ${reply.verb} refused the command: RESULT=${reply.fields.RESULT}${message}`);
}

export type HelloReply = { result: "OK"; version: string };

export function parseHelloReply(line: string): HelloReply {
  const reply = parseSamReply(line);
  if (reply.verb !== "HELLO REPLY") throw new Error(`Expected HELLO REPLY, got ${reply.verb}.`);
  refuse(reply);
  const version = reply.fields.VERSION;
  if (!version) throw new Error("SAM HELLO REPLY RESULT=OK was missing VERSION.");
  return { result: "OK", version };
}

export type SessionStatus = { result: "OK"; destination: string };

export function parseSessionStatus(line: string): SessionStatus {
  const reply = parseSamReply(line);
  if (reply.verb !== "SESSION STATUS") {
    throw new Error(`Expected SESSION STATUS, got ${reply.verb}.`);
  }
  refuse(reply);
  const destination = reply.fields.DESTINATION;
  if (!destination) throw new Error("SAM SESSION STATUS RESULT=OK was missing DESTINATION.");
  return { result: "OK", destination };
}

export type NamingReply = { result: "OK"; name: string; value: string };

export function parseNamingReply(line: string): NamingReply {
  const reply = parseSamReply(line);
  if (reply.verb !== "NAMING REPLY") throw new Error(`Expected NAMING REPLY, got ${reply.verb}.`);
  refuse(reply);
  const name = reply.fields.NAME;
  const value = reply.fields.VALUE;
  if (!name || !value) throw new Error("SAM NAMING REPLY RESULT=OK was missing NAME or VALUE.");
  return { result: "OK", name, value };
}

export type StreamStatus = { result: "OK" };

export function parseStreamStatus(line: string): StreamStatus {
  const reply = parseSamReply(line);
  if (reply.verb !== "STREAM STATUS") throw new Error(`Expected STREAM STATUS, got ${reply.verb}.`);
  refuse(reply);
  return { result: "OK" };
}

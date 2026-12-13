const PREF = "tomato.alerts.v1";
const LINKS = "tomato.connections.v1";

export type AlertPrefs = {
  on: boolean;
  background: boolean;
  pay: boolean;
  people: boolean;
  market: boolean;
  forum: boolean;
  calls: boolean;
};

export type Party = {
  id: string;
  name: string;
  kind: "phantom" | "metamask" | "site";
  address: string;
  at: number;
};

const OFF: AlertPrefs = { on: false, background: false, pay: true, people: true, market: true, forum: true, calls: true };

export function readPrefs(): AlertPrefs {
  try {
    const parsed = JSON.parse(localStorage.getItem(PREF) || "") as Partial<AlertPrefs>;
    return { ...OFF, ...parsed, on: parsed.on === true, background: parsed.background === true };
  } catch {
    return { ...OFF };
  }
}

export function writePrefs(next: AlertPrefs) {
  localStorage.setItem(PREF, JSON.stringify(next));
}

export function readParties(): Party[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LINKS) || "[]") as Party[];
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === "string") : [];
  } catch {
    return [];
  }
}

export function noteParty(party: Omit<Party, "id" | "at">) {
  const next = readParties().filter((item) => item.address !== party.address || item.kind !== party.kind);
  next.unshift({ ...party, id: `${party.kind}:${party.address}`, at: Date.now() });
  localStorage.setItem(LINKS, JSON.stringify(next.slice(0, 40)));
}

export function dropParty(id: string) {
  localStorage.setItem(LINKS, JSON.stringify(readParties().filter((item) => item.id !== id)));
}

type Bridge = {
  notify?: (channel: string, title: string, body: string) => void;
  requestNotify?: () => void;
  keepAwake?: (on: boolean) => void;
  ring?: () => void;
  silence?: () => void;
  pickRingtone?: () => void;
};

function bridge(): Bridge | null {
  return (window as unknown as { Tomato?: Bridge }).Tomato ?? null;
}

export function ping(channel: keyof Omit<AlertPrefs, "on" | "background">, title: string, body: string) {
  const prefs = readPrefs();
  if (!prefs.on || !prefs[channel]) return;
  const waiting = readParties();
  const line = channel === "pay" && waiting.length ? `${body} A third party is still connected. You have not closed it.` : body;
  bridge()?.notify?.(channel, title, line);
}

export function askNotify() {
  bridge()?.requestNotify?.();
}

export function keepAwake(on: boolean) {
  bridge()?.keepAwake?.(on);
}

export function previewRing() {
  bridge()?.ring?.();
}

export function ring() {
  if (!readPrefs().on || !readPrefs().calls) return;
  bridge()?.ring?.();
}

export function silence() {
  bridge()?.silence?.();
}

export function pickRingtone() {
  bridge()?.pickRingtone?.();
}

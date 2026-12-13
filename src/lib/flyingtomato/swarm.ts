export {
  BODY,
  CELL,
  DATA,
  HEADER,
  PARITY,
  ingest,
  nextRate,
  packFrames,
  pickPaths,
  rarest,
  readCell,
  recover,
  score,
  stripe,
  takePacked,
  unpackFrames,
} from "./swarmcore.mjs";

type Battery = { charging: boolean };

/** A light phone seeds only while it is charging. No battery reading means it does not seed. */
export async function phoneCanSeed(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & { getBattery?: () => Promise<Battery> };
  try {
    const battery = await nav.getBattery?.();
    return battery?.charging === true;
  } catch {
    return false;
  }
}

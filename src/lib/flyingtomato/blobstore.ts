/**
 * Encrypted file bodies, kept out of localStorage. localStorage holds a few megabytes for the whole app, so a file
 * inside a chat letter used to cap files at 1 MB and could still fill it. IndexedDB's quota is a share of the
 * phone's free disk, so the limit on a file is the phone's own space, which the screens read with storageRoom().
 *
 * Only ciphertext is stored here. The key for each file travels inside the sealed chat letter that refers to it.
 */
type Row = { id: string; bytes: Uint8Array; at: number };

const DB = "flyingtomato-files";
const STORE = "files";
const memory = new Map<string, Row>();

function idb(): IDBFactory | null {
  try {
    return typeof indexedDB === "undefined" ? null : indexedDB;
  } catch {
    return null;
  }
}

let opening: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> | null {
  const factory = idb();
  if (!factory) return null;
  opening ??= new Promise((resolve, reject) => {
    const req = factory.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db()!.then(
    (handle) =>
      new Promise<T>((resolve, reject) => {
        const tx = handle.transaction(STORE, mode);
        const req = work(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error ?? new Error("The file store refused the write."));
        tx.onabort = () => reject(tx.error ?? new Error("There is no room for that file on this phone."));
      }),
  );
}

export async function putBlob(id: string, bytes: Uint8Array): Promise<void> {
  const row: Row = { id, bytes, at: Date.now() };
  if (!db()) {
    memory.set(id, row);
    return;
  }
  await run("readwrite", (store) => store.put(row));
}

export async function getBlob(id: string): Promise<Uint8Array | null> {
  if (!db()) return memory.get(id)?.bytes ?? null;
  const row = (await run("readonly", (store) => store.get(id))) as Row | undefined;
  return row?.bytes ?? null;
}

export async function hasBlob(id: string): Promise<boolean> {
  return (await getBlob(id)) !== null;
}

export async function dropBlob(id: string): Promise<void> {
  if (!db()) {
    memory.delete(id);
    return;
  }
  await run("readwrite", (store) => store.delete(id));
}

/** Bytes this phone can still take, as the browser reports it. Null when it does not say. */
export async function storageRoom(): Promise<number | null> {
  try {
    const nav = (globalThis as { navigator?: { storage?: { estimate?: () => Promise<{ quota?: number; usage?: number }> } } }).navigator;
    const est = await nav?.storage?.estimate?.();
    if (!est?.quota) return null;
    return Math.max(0, est.quota - (est.usage ?? 0));
  } catch {
    return null;
  }
}

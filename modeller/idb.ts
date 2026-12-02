// Tiny IndexedDB key/value store for the Modeller library (far more room than localStorage). Falls back to memory when blocked.
const open = () => new Promise<IDBDatabase>((ok, no) => {
  const r = indexedDB.open('motionex-modeller', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
let db: Promise<IDBDatabase> | null = null;
const mem = new Map<string, unknown>();
const store = async (mode: IDBTransactionMode) => (await (db ??= open())).transaction('kv', mode).objectStore('kv');
export const idb = {
  async get<T>(k: string): Promise<T | undefined> {
    try { const s = await store('readonly'); return await new Promise<T | undefined>((ok, no) => { const r = s.get(k); r.onsuccess = () => ok(r.result as T); r.onerror = () => no(r.error); }); } catch { return mem.get(k) as T | undefined; }
  },
  async set(k: string, v: unknown): Promise<void> {
    mem.set(k, v);
    try { const s = await store('readwrite'); await new Promise<void>((ok, no) => { const r = s.put(v, k); r.onsuccess = () => ok(); r.onerror = () => no(r.error); }); } catch { /* storage blocked: kept in memory for this session */ }
  },
};

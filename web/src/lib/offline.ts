import { useEffect, useState, useCallback } from 'react';
import { api, ApiError, errorText, upload } from './api';

/**
 * Offline fronta zaměstnanecké aplikace (IndexedDB).
 *
 * Každý zápis nese `clientId`, takže opakované odeslání po obnovení spojení
 * server rozpozná jako duplicitu a nic se nezapíše dvakrát. Operace se
 * odesílají v pořadí, v jakém vznikly (např. příchod → přestávka → odchod).
 */

export interface QueuedOp {
  id: string;
  method: 'POST' | 'PATCH';
  url: string;
  body: Record<string, unknown>;
  /** Lidsky čitelný popis pro přehled „Čeká na odeslání“. */
  label: string;
  createdAt: number;
  attempts: number;
  /** Server zápis odmítl (např. uzavřená stavba) – čeká na rozhodnutí uživatele. */
  failed?: string | null;
  /** Soubory (např. fotky účtenek) nahrané po vytvoření záznamu; `{id}` v adrese = id nového záznamu. */
  files?: Blob[];
  filesUrl?: string;
}

async function uploadAll(op: Pick<QueuedOp, 'files' | 'filesUrl'>, data: unknown) {
  const id = (data as { id?: string } | null)?.id;
  if (!op.files?.length || !op.filesUrl || !id) return;
  for (const f of op.files) await upload(op.filesUrl.replace('{id}', id), f, (f as File).name);
}

const DB = 'remeslnici-offline';
const STORE = 'ops';
const CACHE = 'cache';
const events = new EventTarget();

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CACHE)) db.createObjectStore(CACHE);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export function newClientId(prefix = 'app') {
  const rnd = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${rnd}`;
}

export async function listOps(): Promise<QueuedOp[]> {
  const all = (await tx<QueuedOp[]>(STORE, 'readonly', (s) => s.getAll() as IDBRequest<QueuedOp[]>)) ?? [];
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

async function putOp(op: QueuedOp) {
  await tx(STORE, 'readwrite', (s) => s.put(op));
  events.dispatchEvent(new Event('change'));
}

export async function removeOp(id: string) {
  await tx(STORE, 'readwrite', (s) => s.delete(id));
  events.dispatchEvent(new Event('change'));
}

/** Chyba spojení (ne odpověď serveru) – zápis půjde do fronty. */
export function isNetworkError(e: unknown) {
  return !(e instanceof ApiError) || e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504;
}

let syncing: Promise<{ sent: number; failed: number }> | null = null;

/** Odešle čekající operace v pořadí. Zastaví se při výpadku spojení. */
export function syncOps(): Promise<{ sent: number; failed: number }> {
  if (syncing) return syncing;
  syncing = (async () => {
    let sent = 0;
    let failed = 0;
    for (const op of await listOps()) {
      if (op.failed) { failed++; continue; }
      try {
        const data = await (op.method === 'POST' ? api.post(op.url, op.body) : api.patch(op.url, op.body));
        if (op.files?.length) {
          // Záznam už existuje (clientId) – fotky se nahrají jen jednou, pak se úkol z fronty odebere.
          await uploadAll(op, data);
        }
        await removeOp(op.id);
        sent++;
      } catch (e) {
        if (isNetworkError(e)) {
          await putOp({ ...op, attempts: op.attempts + 1 });
          break;
        }
        // Server zápis odmítl: necháme ho ve frontě s důvodem, uživatel rozhodne.
        await putOp({ ...op, attempts: op.attempts + 1, failed: errorText(e) });
        failed++;
      }
    }
    events.dispatchEvent(new Event('synced'));
    return { sent, failed };
  })().finally(() => { syncing = null; });
  return syncing;
}

/**
 * Zápis, který přežije výpadek signálu: zkusí odeslat hned, při chybě spojení
 * ho uloží do fronty. Vrací `queued: true`, pokud čeká na odeslání.
 */
export async function sendOrQueue<T>(method: 'POST' | 'PATCH', url: string, body: Record<string, unknown>, label: string, attach?: { files: Blob[]; url: string }): Promise<{ queued: boolean; data?: T }> {
  const withId = { clientId: newClientId(), ...body };
  const pending = (await listOps()).filter((o) => !o.failed);
  // Dokud ve frontě něco čeká, řadíme za to – pořadí operací musí zůstat zachované.
  if (navigator.onLine && pending.length === 0) {
    try {
      const data = await (method === 'POST' ? api.post<T>(url, withId) : api.patch<T>(url, withId));
      if (attach?.files.length) {
        try {
          await uploadAll({ files: attach.files, filesUrl: attach.url }, data);
        } catch (e) {
          if (!isNetworkError(e)) throw e;
          // Záznam je uložený, fotky dohraje fronta (opakovaný POST se stejným clientId vrátí tentýž záznam).
          await putOp({ id: withId.clientId as string, method, url, body: withId, label, createdAt: Date.now(), attempts: 0, failed: null, files: attach.files, filesUrl: attach.url });
          return { queued: true, data };
        }
      }
      return { queued: false, data };
    } catch (e) {
      if (!isNetworkError(e)) throw e;
    }
  }
  await putOp({ id: withId.clientId as string, method, url, body: withId, label, createdAt: Date.now(), attempts: 0, failed: null, ...(attach?.files.length ? { files: attach.files, filesUrl: attach.url } : {}) });
  if (navigator.onLine) void syncOps();
  return { queued: true };
}

/** Poslední známá data pro zobrazení bez signálu. */
export async function cacheSet(key: string, value: unknown) {
  try { await tx(CACHE, 'readwrite', (s) => s.put({ value, at: Date.now() }, key)); } catch { /* úložiště nedostupné */ }
}
export async function cacheGet<T>(key: string): Promise<{ value: T; at: number } | undefined> {
  try { return await tx<{ value: T; at: number }>(CACHE, 'readonly', (s) => s.get(key) as IDBRequest<{ value: T; at: number }>); } catch { return undefined; }
}
/** Smaže offline data (odhlášení na sdíleném zařízení). */
export async function clearOffline() {
  await tx(CACHE, 'readwrite', (s) => s.clear());
}

/** Načtení dat s offline zálohou: bez signálu vrátí poslední uloženou verzi. */
export function useCachedApi<T>(url: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState<number | null>(null);
  const [loading, setLoading] = useState(!!url);
  const reload = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try {
      const d = await api.get<T>(url);
      setData(d);
      setStale(null);
      setError(null);
      void cacheSet(url, d);
    } catch (e) {
      const c = isNetworkError(e) ? await cacheGet<T>(url) : undefined;
      if (c) {
        setData(c.value);
        setStale(c.at);
        setError(null);
      } else setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [url]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const h = () => void reload();
    events.addEventListener('synced', h);
    return () => events.removeEventListener('synced', h);
  }, [reload]);
  return { data, error, loading, stale, reload, setData };
}

/** Stav spojení a fronty pro zobrazení v aplikaci. */
export function useOfflineQueue() {
  const [ops, setOps] = useState<QueuedOp[]>([]);
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const refresh = () => void listOps().then(setOps).catch(() => setOps([]));
    const on = () => { setOnline(true); void syncOps(); };
    const off = () => setOnline(false);
    refresh();
    events.addEventListener('change', refresh);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    // Pravidelný pokus o odeslání (signál se mohl vrátit bez události „online“).
    const t = setInterval(() => { if (navigator.onLine) void syncOps(); }, 30_000);
    if (navigator.onLine) void syncOps();
    return () => {
      events.removeEventListener('change', refresh);
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      clearInterval(t);
    };
  }, []);
  return { ops, online, pending: ops.filter((o) => !o.failed).length, failed: ops.filter((o) => o.failed), sync: syncOps, remove: removeOp };
}

export function onSynced(fn: () => void) {
  events.addEventListener('synced', fn);
  return () => events.removeEventListener('synced', fn);
}

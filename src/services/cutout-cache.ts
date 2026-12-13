import { CUTOUT_MAX_SIZE } from '../shared/constants';
import { evaluatePageGate } from '../shared/page-gate';
import { blobDigest } from './content-digest';
import { normalizeBaseUrl, SERVER_ROUTES } from './server-api';

const DB_NAME = 'aiee-cutout-cache';
const STORE = 'results';
const BY_ACCESS = 'access';
// Bump when the backend model, output format, or input preparation changes.
const PIPELINE_VERSION = 1;

interface CutoutImage {
  blob: Blob;
  width: number;
  height: number;
}

interface StoredCutout extends CutoutImage {
  id: string;
  bytes: number;
  accessedAt: number;
  expiresAt: number;
}

interface CacheSettings {
  sourceUrl: string;
  baseUrl: string;
  username: string;
}

interface CachePorts {
  get(id: string): Promise<CutoutImage | null>;
  put(id: string, image: CutoutImage): Promise<void>;
  clear(): Promise<void>;
}

function completed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? Error('Cutout cache transaction aborted'));
  });
}

/** Separate from session blobs, so eviction can never remove a session material. */
export function createCutoutCache({
  factory = globalThis.indexedDB, now = Date.now, maxEntries = 320, maxBytes = 128 * 1024 ** 2,
  maxAgeMs = 30 * 24 * 60 * 60 * 1000,
}: {
  factory?: IDBFactory; now?: () => number; maxEntries?: number; maxBytes?: number; maxAgeMs?: number;
} = {}): CachePorts {
  let connection: Promise<IDBDatabase> | undefined;
  function open() {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!factory) return reject(Error('IndexedDB unavailable'));
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(STORE, {keyPath: 'id'});
        // Use a key cursor to read metadata without loading all cached PNGs.
        store.createIndex(BY_ACCESS, ['accessedAt', 'id', 'bytes', 'expiresAt']);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(Error('Cutout cache database open blocked'));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); connection = undefined; };
        db.onclose = () => { connection = undefined; };
        resolve(db);
      };
    }).catch(error => {
      connection = undefined;
      throw error;
    });
    return connection;
  }

  async function transaction() {
    return (await open()).transaction(STORE, 'readwrite');
  }

  return {
    async get(id) {
      const tx = await transaction();
      const done = completed(tx);
      const store = tx.objectStore(STORE);
      const request = store.get(id);
      let found: CutoutImage | null = null;
      request.onsuccess = () => {
        const entry = request.result as StoredCutout | undefined;
        if (!entry) return;
        const at = now();
        if (entry.expiresAt <= at || !entry.blob?.size || entry.blob.size !== entry.bytes ||
            !Number.isFinite(entry.width) || !Number.isFinite(entry.height)) {
          store.delete(id);
          return;
        }
        found = {blob: entry.blob, width: entry.width, height: entry.height};
        store.put({...entry, accessedAt: at});
      };
      await done;
      return found;
    },

    async put(id, image) {
      if (!image.blob.size || image.blob.size > maxBytes || maxEntries < 1 || maxAgeMs < 1 ||
          image.width < 1 || image.height < 1) return;
      const tx = await transaction();
      const done = completed(tx);
      const store = tx.objectStore(STORE);
      const at = now();
      const bytes = image.blob.size;
      store.put({...image, id, bytes, accessedAt: at, expiresAt: at + maxAgeMs} satisfies StoredCutout);
      const request = store.index(BY_ACCESS).openKeyCursor();
      const retained: {id: string; bytes: number}[] = [];
      let total = bytes;
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          const [, key, weight, expires] = cursor.key as [number, string, number, number];
          if (expires <= at) store.delete(key);
          else if (key !== id) {
            retained.push({id: key, bytes: weight});
            total += weight;
          }
          cursor.continue();
          return;
        }
        let count = retained.length + 1;
        for (const entry of retained) {
          if (count <= maxEntries && total <= maxBytes) break;
          store.delete(entry.id);
          count--;
          total -= entry.bytes;
        }
      };
      await done;
    },

    async clear() {
      const tx = await transaction();
      const done = completed(tx);
      tx.objectStore(STORE).clear();
      await done;
    },
  };
}

async function cutoutKey(digest: string, mimeType: string, settings: CacheSettings): Promise<string> {
  const source = evaluatePageGate(settings.sourceUrl);
  if (!source.ok || !digest || !settings.username.trim()) return '';
  const shop = source.url.searchParams.getAll('channelId');
  if (shop.length !== 1 || !/^\d+$/.test(shop[0])) return '';
  return blobDigest(new Blob([JSON.stringify([
    PIPELINE_VERSION, CUTOUT_MAX_SIZE, SERVER_ROUTES.removeBackground, source.url.origin, shop[0],
    normalizeBaseUrl(settings.baseUrl), settings.username.trim(), mimeType, digest,
  ])]));
}

/** The queue always runs the existing producer if the optional cache cannot serve the image. */
export async function resolveCutout(
  original: Blob,
  settings: CacheSettings,
  produce: () => Promise<CutoutImage>,
  cache: CachePorts,
): Promise<CutoutImage & {digest: string; reused: boolean}> {
  const digest = await blobDigest(original);
  const key = await cutoutKey(digest, original.type, settings);
  const cached = key ? await cache.get(key).catch(() => null) : null;
  if (cached) return {...cached, digest, reused: true};
  const result = await produce();
  if (key) await cache.put(key, result).catch(() => undefined);
  return {...result, digest, reused: false};
}

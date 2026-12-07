import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { storedHead } from '../../src/cache-lifecycle.js';
import type { CacheCounts } from '../../types.js';
import type { AssetV2 } from './contract.js';

type Key = [scope: string, hash: string];
type Gen = [scope: string, hash: string, id: string];
export interface Stage {
  id: string;
  size: number;
  length: number;
  count: number;
  etag: string | null;
  prefixHash: string;
  busy: boolean;
  resumable: boolean;
}

export class InvalidBytes extends Error {}
export class WriterSuperseded extends Error {}

const emptyHash = bytesToHex(sha256(new Uint8Array()));
function fresh(size: number): Stage {
  return { id: crypto.randomUUID(), size, length: 0, count: 0, etag: null, prefixHash: emptyHash, busy: true, resumable: true };
}
function children(prefix: IDBValidKey[]) {
  return IDBKeyRange.bound(prefix, [...prefix, []]);
}
function exceptGeneration(store: IDBObjectStore, key: Key, gen: Gen) {
  store.delete(IDBKeyRange.bound(key, gen, false, true));
  store.delete(IDBKeyRange.bound([...gen, []], [...key, []], true, false));
}

export function openHotfixStore(name: string) {
  let connection: Promise<IDBDatabase> | undefined;
  function database() {
    if (!connection) connection = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(name, 1);
      let blocked = false;
      req.onupgradeneeded = () => {
        for (const s of ['heads', 'manifests', 'ready', 'stages', 'chunks']) req.result.createObjectStore(s);
      };
      req.onblocked = () => { blocked = true; reject(new Error('Hotfix database upgrade blocked by another page')); };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        if (blocked) { db.close(); return; }
        db.onversionchange = () => { db.close(); connection = undefined; };
        db.onclose = () => { connection = undefined; };
        resolve(db);
      };
    }).catch(error => { connection = undefined; throw error; });
    return connection;
  }

  // IndexedDB may abort after a request succeeds. A result is observable only on commit.
  async function transaction<T = void>(stores: string[], mode: IDBTransactionMode,
    run: (tx: IDBTransaction, result: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
    const db = await database();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let value: T;
      let cause: unknown;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(cause ?? tx.error ?? new Error('Hotfix database transaction aborted'));
      const fail = (error: unknown) => { cause = error; tx.abort(); };
      try { run(tx, result => { value = result; }, fail); } catch (error) { fail(error); }
    });
  }

  function get<T>(store: string, key: IDBValidKey) {
    return transaction<T | null>([store], 'readonly', (tx, done) => {
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => done(req.result ?? null);
    });
  }

  // A ready marker pins an immutable generation. Read all chunks in one snapshot.
  function scan(key: Key, stage: Stage, accept: (bytes: Uint8Array, offset: number) => void) {
    return transaction(['chunks'], 'readonly', (tx, _, fail) => {
      const cursor = tx.objectStore('chunks').openCursor(children([...key, stage.id]));
      let length = 0, count = 0;
      cursor.onsuccess = () => {
        const c = cursor.result;
        if (!c) {
          if (count !== stage.count || length !== stage.length) fail(new InvalidBytes('Incomplete stored chunks'));
          return;
        }
        const bytes: unknown = c.value;
        if ((c.key as IDBValidKey[])[3] !== count || !(bytes instanceof Uint8Array) ||
            !bytes.length || bytes.length > stage.length - length) {
          fail(new InvalidBytes('Invalid stored chunk'));
          return;
        }
        try { accept(bytes, length); } catch (error) { fail(error as Error); return; }
        length += bytes.length;
        count++;
        c.continue();
      };
    });
  }

  async function invalidate(key: Key, expected?: { id: unknown }) {
    await transaction(['ready', 'chunks'], 'readwrite', tx => {
      const ready = tx.objectStore('ready');
      const req = ready.openCursor(key);
      req.onsuccess = () => {
        const cursor = req.result;
        const id = cursor?.value?.id;
        if (cursor && (!expected || expected.id === id)) {
          cursor.delete();
          if (typeof id === 'string') tx.objectStore('chunks').delete(children([...key, id]));
        }
      };
    });
  }

  async function verified(key: Key, asset: AssetV2, collect: boolean) {
    const entry = await transaction<{ value: Stage } | null>(['ready'], 'readonly', (tx, done) => {
      const req = tx.objectStore('ready').openCursor(key);
      req.onsuccess = () => done(req.result ? { value: req.result.value } : null);
    });
    if (!entry) return null;
    const stage = entry.value;
    try {
      if (typeof stage?.id !== 'string') throw new InvalidBytes('Invalid cached generation');
      if (stage.length !== asset.size) throw new InvalidBytes('Cached object size mismatch');
      const result = collect ? new Uint8Array(asset.size) : true;
      const digest = sha256.create();
      await scan(key, stage, (bytes, offset) => {
        digest.update(bytes);
        if (result !== true) result.set(bytes, offset);
      });
      if (bytesToHex(digest.digest()) !== asset.sha256) throw new InvalidBytes('Cached object SHA-256 mismatch');
      return result;
    } catch (error) {
      if (!(error instanceof InvalidBytes)) throw error;
      await invalidate(key, { id: stage?.id });
      return null;
    }
  }

  return {
    readHead(scope: string) {
      return transaction<string | null>(['heads'], 'readonly', (tx, done) => {
        const req = tx.objectStore('heads').openCursor(scope);
        req.onsuccess = () => done(req.result ? storedHead(req.result.value) : null);
      });
    },
    swapHead(scope: string, expected: string | null, next: string) {
      return transaction<boolean>(['heads'], 'readwrite', (tx, done) => {
        const store = tx.objectStore('heads');
        const req = store.openCursor(scope);
        req.onsuccess = () => {
          const match = (req.result ? storedHead(req.result.value) : null) === expected;
          if (match) store.put(next, scope);
          done(match);
        };
      });
    },
    readCachedManifest(scope: string, hash: string) { return get<Uint8Array>('manifests', [scope, hash]); },
    async writeCachedManifest(scope: string, hash: string, bytes: Uint8Array) {
      const snapshot = new Uint8Array(bytes);
      await transaction(['manifests'], 'readwrite', tx => { tx.objectStore('manifests').put(snapshot, [scope, hash]); });
    },
    async hasObject(scope: string, asset: AssetV2) { return (await verified([scope, asset.sha256], asset, false)) === true; },
    async readObject(scope: string, asset: AssetV2) {
      const result = await verified([scope, asset.sha256], asset, true);
      if (!(result instanceof Uint8Array)) throw new InvalidBytes('Verified object unavailable: ' + asset.sha256);
      return result;
    },
    invalidateObject(scope: string, asset: AssetV2) { return invalidate([scope, asset.sha256]); },

    // A writer with a Web Lock can adopt a crashed generation. Without locks, an apparent
    // writer might still be live in another tab. Fork its committed prefix in a single transaction.
    begin(key: Key, size: number, coordinated: boolean) {
      return transaction<Stage>(['ready', 'stages', 'chunks'], 'readwrite', (tx, done, fail) => {
        const ready = tx.objectStore('ready').getKey(key);
        ready.onsuccess = () => {
          if (ready.result) { fail(new WriterSuperseded()); return; }
          const stages = tx.objectStore('stages');
          const req = stages.getAll(children(key));
          req.onsuccess = () => {
            const candidates: Stage[] = req.result;
            const previous = candidates.find(s => s?.resumable && typeof s.id === 'string' && s.size === size &&
              typeof s.etag === 'string' && Number.isSafeInteger(s.length) && s.length > 0);
            const stage = previous ? { ...previous, busy: true } : fresh(size);
            if (previous?.busy && !coordinated) {
              previous.resumable = false;
              stages.put(previous, [...key, previous.id]);
              stage.id = crypto.randomUUID();
              const chunks = tx.objectStore('chunks');
              const cursor = chunks.openCursor(children([...key, previous.id]));
              cursor.onsuccess = () => {
                const c = cursor.result;
                if (c) { chunks.put(c.value, [...key, stage.id, (c.key as IDBValidKey[])[3]]); c.continue(); }
              };
            }
            stages.put(stage, [...key, stage.id]);
            done(stage);
          };
        };
      });
    },
    scan,
    // A full replacement clears both the checkpoint and the old chunks atomically.
    save(key: Key, stage: Stage, bytes?: Uint8Array) {
      return transaction(['stages', 'chunks'], 'readwrite', (tx, _, fail) => {
        const gen = [...key, stage.id];
        const stages = tx.objectStore('stages');
        const req = stages.get(gen);
        req.onsuccess = () => {
          if (!req.result) { fail(new WriterSuperseded()); return; }
          const chunks = tx.objectStore('chunks');
          if (bytes) chunks.put(bytes, [...gen, stage.count - 1]);
          else chunks.delete(children(gen));
          stages.put({ ...stage, resumable: req.result.resumable }, gen);
        };
      });
    },
    finish(key: Key, stage: Stage) {
      return transaction(['ready', 'stages', 'chunks'], 'readwrite', (tx, _, fail) => {
        const gen: Gen = [...key, stage.id];
        const stages = tx.objectStore('stages');
        const req = stages.getKey(gen);
        req.onsuccess = () => {
          if (!req.result) { fail(new WriterSuperseded()); return; }
          tx.objectStore('ready').put(stage, key);
          stages.delete(children(key));
          exceptGeneration(tx.objectStore('chunks'), key, gen);
        };
      });
    },
    abandon(key: Key, stage: Stage, discard: boolean) {
      return transaction(['stages', 'chunks'], 'readwrite', tx => {
        const gen = [...key, stage.id];
        const stages = tx.objectStore('stages');
        const req = stages.get(gen);
        req.onsuccess = () => {
          const saved: Stage | undefined = req.result;
          if (!saved) return;
          if (!discard && saved.resumable && saved.etag && saved.length > 0) {
            stages.put({ ...saved, busy: false }, gen);
          } else {
            stages.delete(gen);
            tx.objectStore('chunks').delete(children(gen));
          }
        };
      });
    },
    sweep(scope: string, retained: ReadonlySet<string>) {
      return transaction<CacheCounts>(['ready', 'stages', 'chunks'], 'readwrite', (tx, done) => {
        const range = children([scope]);
        const counts = { deletedFiles: 0, deletedBytes: 0 };
        const keep = new Map<string, string>();
        const removed = new Set<string>();
        function markRemoved(id: string) {
          removed.add(id);
          counts.deletedFiles = removed.size;
        }
        const ready = tx.objectStore('ready').openCursor(range);
        ready.onsuccess = () => {
          const c = ready.result;
          if (c) {
            const hash = (c.key as Key)[1];
            if (retained.has(hash)) keep.set(hash, c.value.id);
            else { c.delete(); markRemoved(c.value?.id); }
            c.continue();
            return;
          }
          const stages = tx.objectStore('stages').openCursor(range);
          stages.onsuccess = () => {
            const s = stages.result;
            if (s) { markRemoved(s.value?.id); s.delete(); s.continue(); }
          };
          const chunks = tx.objectStore('chunks').openCursor(range);
          chunks.onsuccess = () => {
            const chunk = chunks.result;
            if (chunk) {
              const [, hash, id] = chunk.key as Gen;
              if (keep.get(hash) !== id) {
                counts.deletedBytes += chunk.value.byteLength;
                markRemoved(id);
                chunk.delete();
              }
              chunk.continue();
            }
          };
        };
        done(counts);
      });
    },
  };
}
export type HotfixStore = ReturnType<typeof openHotfixStore>;

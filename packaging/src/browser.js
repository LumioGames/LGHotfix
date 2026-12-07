import { acquireWebLock, storedHead } from './cache-lifecycle.js';
import { assetBaseUrl } from './asset-base.js';
import { currentPath, objectPath } from './protocol.js';

export function createHttpTransport(baseUrl, fetchImpl = globalThis.fetch) {
  const base = assetBaseUrl(baseUrl);
  if (typeof fetchImpl !== 'function') throw new Error('当前宿主缺少 fetch');

  async function get(path, cache) {
    const response = await fetchImpl(base + path, { method: 'GET', cache, credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error('资源请求失败 HTTP ' + response.status + ' ' + path);
    return response;
  }

  return {
    async readCurrent(scope) { return (await get(currentPath(scope), 'no-cache')).text(); },
    async readObject(scope, hash) {
      return new Uint8Array(await (await get(objectPath(hash), 'default')).arrayBuffer());
    },
  };
}

export function createBrowserStore(databaseName = 'game-update-kit-v1') {
  databaseName = String(databaseName);
  let locks;
  try {
    if (globalThis.indexedDB && typeof globalThis.IDBKeyRange?.bound === 'function') locks = globalThis.navigator?.locks;
  } catch { /* 部分沙箱拒绝访问宿主的存储或锁。 */ }
  const coordinated = typeof locks?.request === 'function';
  // 无锁的旧客户端和 iframe 可能共用此数据库。独立键空间让它们的读写不会与回收交错。
  const dataScope = key => coordinated ? '@locked-v1/' + key : key;
  let connection;
  function database() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const idb = globalThis.indexedDB;
        if (!idb) throw new Error('当前宿主缺少 IndexedDB');
        const request = idb.open(databaseName, 1);
        let blocked = false;
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('heads');
          db.createObjectStore('blobs');
        };
        request.onsuccess = () => {
          const db = request.result;
          if (blocked) { db.close(); return; }
          db.onversionchange = () => { db.close(); connection = undefined; };
          db.onclose = () => { connection = undefined; };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => {
          blocked = true;
          reject(new Error('其他窗口占用了资源数据库，请关闭旧窗口后重试'));
        };
      }).catch(error => {
        connection = undefined;
        throw error;
      });
    }
    return connection;
  }

  async function transact(name, mode, run) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      let result;
      // request.onsuccess 早于磁盘提交；配额不足时事务仍会回滚。
      tx.oncomplete = () => resolve(result?.());
      tx.onabort = () => reject(tx.error ?? new Error('资源数据库事务已中止'));
      try {
        result = run(tx.objectStore(name));
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  }

  function cursorHead(cursor) {
    // 游标区分缺少这个键与已持久化的 null、undefined 或其他非文本值。
    return cursor ? storedHead(cursor.value) : null;
  }

  const maintenance = coordinated ? {
    acquire(scopeKey, mode) {
      const name = 'game-update-kit/v1/' + JSON.stringify([databaseName, scopeKey]);
      return acquireWebLock(locks, name, mode);
    },
    sweep(scopeKey, retained) {
      const scope = dataScope(scopeKey);
      const range = IDBKeyRange.bound([scope, ''], [scope, '\uffff']);
      return transact('blobs', 'readwrite', store => {
        const count = { deletedFiles: 0, deletedBytes: 0 };
        const request = store.openCursor(range);
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const hash = cursor.key[1];
          if (cursor.key.length === 2 && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) && !retained.has(hash)) {
            const size = cursor.value?.byteLength;
            if (Number.isSafeInteger(size) && size >= 0) {
              cursor.delete();
              count.deletedFiles++;
              count.deletedBytes += size;
            }
          }
          cursor.continue();
        };
        return () => count;
      });
    },
  } : undefined;

  return {
    maintenance,
    readHead(scopeKey) {
      return transact('heads', 'readonly', store => {
        const request = store.openCursor(dataScope(scopeKey));
        return () => cursorHead(request.result);
      });
    },
    swapHead(scopeKey, expected, next) {
      return transact('heads', 'readwrite', store => {
        const request = store.openCursor(dataScope(scopeKey));
        let exchanged = false;
        request.onsuccess = () => {
          if (cursorHead(request.result) === expected) {
            store.put(next, dataScope(scopeKey));
            exchanged = true;
          }
        };
        return () => exchanged;
      });
    },
    readBlob(scopeKey, hash) {
      return transact('blobs', 'readonly', store => {
        const request = store.get([dataScope(scopeKey), hash]);
        return () => request.result ?? null;
      });
    },
    writeBlob(scopeKey, hash, bytes) {
      return transact('blobs', 'readwrite', store => { store.put(bytes, [dataScope(scopeKey), hash]); });
    },
  };
}

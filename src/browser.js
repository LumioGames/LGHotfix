import { currentPath, objectPath } from './protocol.js';

export function createHttpTransport(baseUrl, fetchImpl = globalThis.fetch) {
  const base = new URL(baseUrl);
  const loopback = base.hostname === 'localhost' || base.hostname === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) {
    throw new Error('资源地址需要 HTTPS，HTTP 仅用于本机回环地址');
  }
  if (base.username || base.password || base.href.includes('?') || base.href.includes('#')) {
    throw new Error('资源基址不能含凭据、查询或片段');
  }
  if (typeof fetchImpl !== 'function') throw new Error('当前宿主缺少 fetch');
  if (!base.pathname.endsWith('/')) base.pathname += '/';

  async function get(path, cache) {
    const response = await fetchImpl(new URL(path, base).href, { method: 'GET', cache, credentials: 'omit', redirect: 'error' });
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

  function read(name, key) {
    return transact(name, 'readonly', store => {
      const request = store.get(key);
      return () => request.result ?? null;
    });
  }

  return {
    readHead(scopeKey) { return read('heads', scopeKey); },
    swapHead(scopeKey, expected, next) {
      return transact('heads', 'readwrite', store => {
        const request = store.get(scopeKey);
        let exchanged = false;
        request.onsuccess = () => {
          if ((request.result ?? null) === expected) {
            store.put(next, scopeKey);
            exchanged = true;
          }
        };
        return () => exchanged;
      });
    },
    readBlob(scopeKey, hash) { return read('blobs', [scopeKey, hash]); },
    writeBlob(scopeKey, hash, bytes) {
      return transact('blobs', 'readwrite', store => { store.put(bytes, [scopeKey, hash]); });
    },
  };
}

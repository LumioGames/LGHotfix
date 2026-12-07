import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { createAssets } from '@lumiogames/update-kit/assets';
import { createBrowserStore } from '@lumiogames/update-kit/browser';
import { createMiniStore } from '@lumiogames/update-kit/mini';
import { miniFiles } from './support/mini-files.js';

const scope = { app: 'game', target: 'web', channel: 'test', abi: 1 };
const key = 'game/web/test/1';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const crypto = { digest, verify: (_, bytes, signature) => verify(null, bytes, publicKey, Buffer.from(signature, 'hex')) };

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

// 在没有 navigator.locks 的 Node 上也能重放锁争用。浏览器实际跨页行为由浏览器验收覆盖。
function webLocks() {
  const held = new Map();
  return {
    async request(key, { mode, ifAvailable }, callback) {
      let group;
      while ((group = held.get(key)) && (group.exclusive || mode === 'exclusive')) {
        if (ifAvailable) return callback(null);
        await group.done.promise;
      }
      if (!group) {
        group = { count: 0, exclusive: mode === 'exclusive', done: deferred() };
        held.set(key, group);
      }
      group.count++;
      try { return await callback({ name: key, mode }); }
      finally {
        if (!--group.count) { held.delete(key); group.done.resolve(); }
      }
    },
  };
}

function setLocks(t, locks) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'navigator', descriptor);
    else delete globalThis.navigator;
  });
}

function edition(sequence, n, releaseScope = scope) {
  const bytes = new Uint8Array([n, n]);
  const item = { id: 'tile', type: 'image/png', size: bytes.length, sha256: digest(bytes) };
  const manifest = { ...releaseScope, sequence, format: 1, release: 'r' + sequence, assets: [item] };
  const payload = JSON.stringify(manifest);
  const signed = JSON.stringify({ keyId: 'k', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('hex') });
  return { manifest, bytes, item, signed };
}

function fixture(databaseOrStore, releaseScope = scope) {
  const store = typeof databaseOrStore === 'string' ? createBrowserStore(databaseOrStore) : databaseOrStore;
  const base = edition(0, 0, releaseScope);
  const remote = {
    value: edition(1, 1, releaseScope),
    async readCurrent() { return remote.value.signed; },
    async readObject() { return remote.value.bytes; },
  };
  const options = { scope: releaseScope, bundled: base.manifest, readBundled: () => base.bytes, store, transport: remote, crypto };
  return { updates: createAssets(options), options, store, base, remote };
}

function putRawIdbHead(name, raw) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('heads', 'readwrite');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
      tx.objectStore('heads').put(raw, '@locked-v1/' + key);
    };
  });
}

for (const host of ['IndexedDB', '小游戏']) {
  test(host + ' 非文本版本入口回退并停止回收，签名完整才可修复，并发较新版本获胜', async t => {
    const db = 'compact-non-string-head';
    const mini = host === '小游戏' ? await miniFiles(t, { managed: true }) : null;
    const gameScope = mini ? { ...scope, target: 'wechat' } : scope;
    const cacheKey = [gameScope.app, gameScope.target, gameScope.channel, gameScope.abi].join('/');
    setLocks(t, webLocks());
    const instance = () => fixture(mini ? createMiniStore(mini.api, { singleRuntime: true }) : db, gameScope);
    const first = instance(), second = instance();
    assert.equal(await first.store.readHead(cacheKey), null);
    const corrupt = raw => mini
      ? mini.storage.set('update-kit/managed-v1/' + cacheKey + '/head', raw)
      : putRawIdbHead(db, raw);
    for (const raw of [{ bad: 1 }, false, null, undefined]) {
      await corrupt(raw);
      const before = await first.store.readHead(cacheKey);
      assert.equal(typeof before, 'string');
      assert.equal(await second.store.readHead(cacheKey), before);
      assert.equal(await first.store.swapHead(cacheKey, null, first.remote.value.signed), false);
    }
    const orphan = edition(9, 9, gameScope);
    await first.store.writeBlob(cacheKey, orphan.item.sha256, orphan.bytes);
    const fallback = await first.updates.open();
    assert.equal(fallback.source, 'bundled');
    assert.ok(fallback.warning);
    assert.deepEqual(await fallback.read('tile'), first.base.bytes);
    assert.equal((await second.updates.compact()).status, 'busy');
    await fallback.close();
    await assert.rejects(second.updates.compact());
    assert.deepEqual(await first.store.readBlob(cacheKey, orphan.item.sha256), orphan.bytes);

    const entered = deferred(), resume = deferred();
    first.remote.readObject = async () => { entered.resolve(); await resume.promise; return first.remote.value.bytes; };
    const installing = first.updates.stage();
    await entered.promise;
    second.remote.value = edition(2, 2, gameScope);
    assert.equal((await second.updates.stage()).status, 'ready');
    resume.resolve();
    assert.equal((await installing).status, 'superseded');
    assert.equal(await first.store.readHead(cacheKey), second.remote.value.signed);

    await corrupt({ bad: 2 });
    const previous = await first.store.readHead(cacheKey);
    first.remote.value = edition(3, 3, gameScope);
    first.remote.readObject = async () => Uint8Array.of(0);
    await assert.rejects(first.updates.stage(), /SHA-256/);
    assert.equal(await first.store.readHead(cacheKey), previous);
    first.remote.readObject = async () => first.remote.value.bytes;
    assert.equal((await first.updates.stage()).status, 'ready');
    const ready = await second.updates.open();
    assert.equal(ready.source, 'cache');
    assert.deepEqual(await ready.read('tile'), first.remote.value.bytes);
    await ready.close();
    if (mini) {
      mini.api.getStorageSync = () => { throw Error('storage permission denied'); };
      await assert.rejects(first.updates.stage(), /permission denied/);
      await assert.rejects(first.updates.compact(), /permission denied/);
    }
  });
}

for (const [shape, corruptPointer] of [['对象', { bad: true }], ['路径字符串', '../../player-save'], ['已存的 null', null]]) {
  test('小游戏哈希指针损坏为' + shape + '时保留副本，原子修复后下一局可读', async t => {
    const mini = await miniFiles(t, { managed: true, replace: false });
    const gameScope = { ...scope, target: 'wechat' };
    const cacheKey = 'game/wechat/test/1';
    const store = createMiniStore(mini.api, { singleRuntime: true });
    const { base, remote, updates } = fixture(store, gameScope);
    const release = remote.value;
    const hash = release.item.sha256;
    const pointer = 'update-kit/managed-v1/' + cacheKey + '/objects/' + hash;
    const canonical = path.join(mini.root, pointer);
    const dir = path.dirname(canonical);
    await updates.stage();
    const userFile = path.join(dir, 'player-save');
    await fs.writeFile(userFile, 'player bytes');
    await fs.writeFile(canonical + '.a-b-c.blob', Uint8Array.of(8));
    await fs.writeFile(canonical + '.d-e-f.tmp', Uint8Array.of(9));
    const before = await fs.readdir(dir);
    mini.storage.set(pointer, corruptPointer);
    const readFile = mini.system.readFile;
    mini.system.readFile = () => assert.fail('损坏的指针不得传给文件系统');
    assert.equal(await store.readBlob(cacheKey, hash), null);
    mini.system.readFile = readFile;
    const fallback = await updates.open();
    assert.equal(fallback.source, 'bundled');
    assert.ok(fallback.warning);
    assert.deepEqual(await fallback.read('tile'), base.bytes);
    assert.equal((await updates.compact()).status, 'busy');
    await fallback.close();
    assert.deepEqual(await updates.compact(), { status: 'compacted', deletedFiles: 0, deletedBytes: 0 });
    assert.deepEqual(await fs.readdir(dir), before);

    let fetches = 0;
    const save = mini.api.setStorageSync;
    remote.readObject = async () => { fetches++; return release.bytes; };
    mini.api.setStorageSync = (key, value) => {
      if (key === pointer) throw Error('pointer quota reached');
      save(key, value);
    };
    await assert.rejects(updates.stage(), /pointer quota reached/);
    assert.deepEqual(await fs.readdir(dir), before);
    assert.equal(mini.storage.get(pointer), corruptPointer);
    assert.equal(await store.readHead(cacheKey), release.signed);
    mini.api.setStorageSync = save;
    const staged = await updates.stage();
    assert.equal(staged.status, 'ready');
    assert.equal(staged.downloadedFiles, 1);
    assert.equal(fetches, 2);
    assert.equal(typeof mini.storage.get(pointer), 'string');
    assert.notEqual(mini.storage.get(pointer), corruptPointer);
    const ready = await updates.open();
    assert.equal(ready.source, 'cache');
    assert.deepEqual(await ready.read('tile'), release.bytes);
    await ready.close();
    assert.deepEqual(await updates.compact(), { status: 'compacted', deletedFiles: 3, deletedBytes: 4 });
    assert.equal(await fs.readFile(userFile, 'utf8'), 'player bytes');
    assert.equal(mini.storage.get('game.save'), 'untouched');
  });
}

test('活动会话锁住旧版；关闭以后按本 scope 回收，保留可玩首包与当前发行', async t => {
  setLocks(t, webLocks());
  const a = fixture('compact-views'), b = fixture('compact-views');
  const old = a.remote.value, next = edition(2, 2);
  await a.updates.stage();
  const session = await a.updates.open();
  b.remote.value = next;
  await b.updates.stage();
  await b.store.writeBlob(key, b.base.item.sha256, b.base.bytes);
  await b.store.writeBlob('other/web/test/1', old.item.sha256, old.bytes);
  assert.deepEqual(await b.updates.compact(), { status: 'busy', deletedFiles: 0, deletedBytes: 0 });
  assert.deepEqual(await session.read('tile'), old.bytes);
  await Promise.all([session.close(), session.close()]);
  assert.deepEqual(await b.updates.compact(), { status: 'compacted', deletedFiles: 1, deletedBytes: old.bytes.length });
  await assert.rejects(session.read('tile'), /关闭|closed/i);
  assert.equal(await b.store.readBlob(key, old.item.sha256), null);
  assert.deepEqual(await b.store.readBlob(key, b.base.item.sha256), b.base.bytes);
  assert.deepEqual(await b.store.readBlob('other/web/test/1', old.item.sha256), old.bytes);
  assert.deepEqual(await b.store.readBlob(key, next.item.sha256), next.bytes);
  assert.deepEqual(await b.updates.compact(), { status: 'compacted', deletedFiles: 0, deletedBytes: 0 });
});

test('会话关闭等待读取结束，关闭后不接收新的读取', async t => {
  setLocks(t, webLocks());
  const f = fixture('compact-pending-read');
  const started = deferred(), resume = deferred();
  const u = createAssets({ ...f.options, async readBundled() {
    started.resolve(); await resume.promise; return f.base.bytes;
  } });
  const session = await u.open();
  const read = session.read('tile');
  await started.promise;
  const closing = session.close();
  await assert.rejects(session.read('tile'), /关闭|closed/i);
  assert.equal((await f.updates.compact()).status, 'busy');
  resume.resolve();
  assert.deepEqual(await read, f.base.bytes);
  await closing;
  assert.equal((await f.updates.compact()).status, 'compacted');
});

test('下载进行中不可回收，失败会释放使用权', async t => {
  setLocks(t, webLocks());
  const f = fixture('compact-failed-stage');
  const entered = deferred(), resume = deferred();
  f.remote.readObject = async () => { entered.resolve(); await resume.promise; throw Error('断线'); };
  const stage = f.updates.stage();
  await entered.promise;
  assert.equal((await f.updates.compact()).status, 'busy');
  resume.resolve();
  await assert.rejects(stage, /断线/);
  assert.equal((await f.updates.compact()).status, 'compacted');
});

test('损坏的签名或同序冲突不删除任何字节，随后可以重新取得维护锁', async t => {
  setLocks(t, webLocks());
  const f = fixture('compact-tamper');
  const orphan = edition(8, 8);
  await f.store.writeBlob(key, orphan.item.sha256, orphan.bytes);
  for (const bad of ['broken', edition(0, 9).signed]) {
    const before = await f.store.readHead(key);
    assert.equal(await f.store.swapHead(key, before, bad), true);
    await assert.rejects(f.updates.compact());
    assert.deepEqual(await f.store.readBlob(key, orphan.item.sha256), orphan.bytes);
  }
  const previous = await f.store.readHead(key);
  await f.store.swapHead(key, previous, f.remote.value.signed);
  assert.equal((await f.updates.compact()).deletedFiles, 1);
});

test('没有跨上下文锁的存储明确不支持回收，旧式四方法存储照常读写', async t => {
  setLocks(t, undefined);
  const f = fixture('compact-unsupported');
  const { readHead, swapHead, readBlob, writeBlob } = f.store;
  for (const store of [f.store, { readHead, swapHead, readBlob, writeBlob }]) {
    const u = createAssets({ ...f.options, store });
    await u.stage();
    const session = await u.open();
    assert.deepEqual(await session.read('tile'), f.remote.value.bytes);
    await session.close();
    assert.deepEqual(await u.compact(), { status: 'unsupported', deletedFiles: 0, deletedBytes: 0 });
  }
});

test('同一数据库里的无锁客户端保留自己的会话，独立于有锁客户端的回收', async t => {
  const locks = webLocks();
  setLocks(t, undefined);
  const old = fixture('compact-mixed-coordination');
  await old.updates.stage();
  const session = await old.updates.open();
  globalThis.navigator.locks = locks;
  const coordinated = fixture('compact-mixed-coordination');
  assert.equal(await coordinated.store.readHead(key), null);
  const next = edition(2, 2);
  coordinated.remote.value = next;
  await coordinated.updates.stage();
  await coordinated.store.writeBlob(key, old.remote.value.item.sha256, old.remote.value.bytes);
  assert.equal((await coordinated.updates.compact()).deletedFiles, 1);
  assert.equal(await coordinated.store.readBlob(key, old.remote.value.item.sha256), null);
  assert.deepEqual(await session.read('tile'), old.remote.value.bytes);
  await session.close();
});

test('访问共享锁失败时仍能读首包，禁用原生锁的上下文报告无法回收', async t => {
  setLocks(t, { request() { return Promise.reject(new DOMException('disabled', 'SecurityError')); } });
  const f = fixture('compact-host-denied');
  f.store.readHead = async () => { throw Error('不应读缓存'); };
  const session = await f.updates.open();
  assert.equal(session.source, 'bundled');
  assert.match(session.warning, /disabled/);
  assert.deepEqual(await session.read('tile'), f.base.bytes);
  await session.close();
  assert.deepEqual(await f.updates.compact(), { status: 'unsupported', deletedFiles: 0, deletedBytes: 0 });
});

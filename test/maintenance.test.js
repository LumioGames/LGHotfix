import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { createAssets } from '../src/assets.js';
import { createBrowserStore } from '../src/browser.js';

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

function edition(sequence, n) {
  const bytes = new Uint8Array([n, n]);
  const item = { id: 'tile', type: 'image/png', size: bytes.length, sha256: digest(bytes) };
  const manifest = { ...scope, sequence, format: 1, release: 'r' + sequence, assets: [item] };
  const payload = JSON.stringify(manifest);
  const signed = JSON.stringify({ keyId: 'k', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('hex') });
  return { manifest, bytes, item, signed };
}

function fixture(db) {
  const store = createBrowserStore(db);
  const base = edition(0, 0);
  const remote = {
    value: edition(1, 1),
    async readCurrent() { return remote.value.signed; },
    async readObject() { return remote.value.bytes; },
  };
  const options = { scope, bundled: base.manifest, readBundled: () => base.bytes, store, transport: remote, crypto };
  return { updates: createAssets(options), options, store, base, remote };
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

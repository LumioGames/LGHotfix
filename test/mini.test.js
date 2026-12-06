import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createMiniStore, createMiniTransport } from '@lumiogames/update-kit/mini';
import assert from 'node:assert/strict';
import test from 'node:test';
import { assetBaseUrl } from '../src/asset-base.js';

test('资源使用固定 HTTPS 基址，允许回环 HTTP，兼容没有 URL 全局的小游戏', () => {
  const saved = globalThis.URL;
  try {
    delete globalThis.URL;
    assert.equal(assetBaseUrl('https://cdn.example.test/release'), 'https://cdn.example.test/release/');
    assert.equal(assetBaseUrl('https://cdn.example.test/'), 'https://cdn.example.test/');
    for (const host of ['localhost:1234', '127.0.0.1:9876', '[::1]:80']) {
      assert.equal(assetBaseUrl('http://' + host + '/'), 'http://' + host + '/');
    }
    for (const base of ['file:///a', '//example.test', 'https://abc@cdn.example.test', 'https://cdn.example.test\\x',
      'https://cdn.example.test/x?y=1', 'https://cdn.example.test/#a', 'https://cdn.example.test/a/../b',
      'https://cdn.example.test/%2e%2e', 'https://cdn.example.test/a%2Fb', 'https://cdn.example.test/%252F',
      'http://127.example.org', 'http://localhost.example.test', 'http://[::2]', 'https://cdn.example.test:99999/']) {
      assert.throws(() => assetBaseUrl(base), base);
    }
  } finally {
    globalThis.URL = saved;
  }
});



const scope = { app: 'game', target: 'wechat', channel: 'stable', abi: 1 };
const scopeKey = 'game/wechat/stable/1';
const hash = 'ab'.repeat(32);

test('原生请求区分文本与字节，解析过外信封的宿主仍保留原始签名 payload', async () => {
  const requests = [];
  const envelope = { keyId: 'k', payload: '{  "name": "你好" }', signature: '00' };
  const api = { request(o) {
    requests.push(o);
    o.success({ statusCode: 200, data: o.responseType === 'arraybuffer'
      ? new Uint8Array([7, 6, 5]).subarray(1, 2) : envelope });
  } };
  const io = createMiniTransport(api, 'https://assets.example.test/game/');
  assert.deepEqual(JSON.parse(await io.readCurrent(scope)), envelope);
  assert.deepEqual(await io.readObject(scope, hash), Uint8Array.of(6));
  assert.equal(requests[0].url, 'https://assets.example.test/game/channels/game/wechat/stable/1/current.json');
  assert.equal(requests[0].dataType, 'text');
  assert.equal(requests[1].url, 'https://assets.example.test/game/objects/' + hash);
  api.request = (o) => o.success({ statusCode: 200, data: 'raw json text' });
  assert.equal(await io.readCurrent(scope), 'raw json text');
  await assert.rejects(io.readObject(scope, hash), /字节|二进制/);
});

test('原生网络失败和错误响应带原因，非法路径在请求前被拒绝', async () => {
  let count = 0;
  const api = { request(o) { count++; o.fail({ errMsg: 'request:fail domain not allowed' }); } };
  const io = createMiniTransport(api, 'https://assets.example.test');
  await assert.rejects(io.readCurrent(scope), /domain not allowed/);
  api.request = (o) => { count++; o.success({ statusCode: 404, data: 'missing' }); };
  await assert.rejects(io.readObject(scope, hash), /404/);
  await assert.rejects(io.readObject(scope, '../blob'));
  await assert.rejects(io.readCurrent({ ...scope, channel: '../../other' }));
  assert.equal(count, 2);
});

async function miniFiles(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'mini-store-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map([['game.save', 'untouched']]);
  const writes = [];
  const call = (o, operation) => operation().then((value) => o.success(value ?? {}), (e) => o.fail(e));
  const system = {
    mkdir: (o) => call(o, () => fs.mkdir(o.dirPath, { recursive: o.recursive })),
    readFile: (o) => call(o, async () => ({ data: await fs.readFile(o.filePath) })),
    writeFile: (o) => call(o, async () => { writes.push(o.filePath); await fs.writeFile(o.filePath, new Uint8Array(o.data)); }),
    rename: (o) => call(o, () => fs.rename(o.oldPath, o.newPath)),
    unlink: (o) => call(o, () => fs.unlink(o.filePath)),
  };
  const api = {
    env: { USER_DATA_PATH: root }, getFileSystemManager: () => system,
    getStorageSync: (key) => storage.get(key) ?? '',
    setStorageSync: (key, value) => { storage.set(key, value); },
  };
  return { system, api, storage, writes };
}

test('小游戏字节在重新打开后可读，多实例临时文件互不冲突，视图按精确范围持久化', async (t) => {
  const { api, writes } = await miniFiles(t);
  const first = createMiniStore(api);
  const second = createMiniStore(api);
  assert.equal(await first.readBlob(scopeKey, hash), null);
  const slice = Uint8Array.of(0, 1, 2, 0).subarray(1, 3);
  await Promise.all([first.writeBlob(scopeKey, hash, slice), second.writeBlob(scopeKey, hash, slice)]);
  assert.equal(new Set(writes).size, 2);
  assert.deepEqual(await second.readBlob(scopeKey, hash), Uint8Array.of(1, 2));
  assert.equal(await first.readBlob('another/wechat/stable/1', hash), null);
  await assert.rejects(first.readBlob('../../escape', hash));
  await assert.rejects(first.readBlob(scopeKey, '../bin'));
});

test('小游戏同一进程两个实例对相同的 head 只能完成一次比较交换', async (t) => {
  const { api, storage } = await miniFiles(t);
  const first = createMiniStore(api);
  const second = createMiniStore(api);
  assert.equal(await first.readHead(scopeKey), null);
  const saved = await Promise.all([first.swapHead(scopeKey, null, 'first'), second.swapHead(scopeKey, null, 'second')]);
  assert.equal(saved.filter(Boolean).length, 1);
  assert.ok(['first', 'second'].includes(await first.readHead(scopeKey)));
  assert.equal(storage.get('game.save'), 'untouched');
  assert.equal(await second.readHead('game/wechat/test/1'), null);
  api.setStorageSync = () => { throw Error('quota exceeded'); };
  await assert.rejects(first.swapHead('game/wechat/test/1', null, 'candidate'), /quota exceeded/);
  assert.equal(await second.readHead('game/wechat/test/1'), null);
});

test('文件不存在返回未缓存，读权限失败和写入配额错误向调用方报告', async (t) => {
  const { api, system } = await miniFiles(t);
  const store = createMiniStore(api);
  system.readFile = (o) => o.fail({ errno: 1300002, errMsg: 'readFile:fail' });
  assert.equal(await store.readBlob(scopeKey, hash), null);
  system.readFile = (o) => o.fail({ errno: 1300013, errMsg: 'readFile:fail permission denied' });
  await assert.rejects(store.readBlob(scopeKey, hash), /permission denied/);
  system.writeFile = (o) => o.fail({ errMsg: 'writeFile:fail quota reached' });
  await assert.rejects(store.writeBlob(scopeKey, hash, Uint8Array.of(3)), /quota reached/);
});

test('替换文件失败时读取旧对象仍然得到同一字节', async (t) => {
  const { api, system } = await miniFiles(t);
  const store = createMiniStore(api);
  await store.writeBlob(scopeKey, hash, Uint8Array.of(10));
  system.rename = (o) => o.fail({ errMsg: 'rename:fail permission denied' });
  await assert.rejects(store.writeBlob(scopeKey, hash, Uint8Array.of(11)), /permission denied/);
  assert.deepEqual(await store.readBlob(scopeKey, hash), Uint8Array.of(10));
});

test('禁止覆盖的宿主可修复损坏的哈希缓存，同时保留发布中断前可读的对象', async (t) => {
  const { api, system } = await miniFiles(t);
  const store = createMiniStore(api);
  const nativeRename = system.rename;
  system.rename = (o) => fs.stat(o.newPath).then(
    () => o.fail({ errno: 1301005, errMsg: 'rename:fail' }),
    () => nativeRename(o),
  );
  await store.writeBlob(scopeKey, hash, Uint8Array.of(1));
  await store.writeBlob(scopeKey, hash, Uint8Array.of(2));
  assert.deepEqual(await createMiniStore(api).readBlob(scopeKey, hash), Uint8Array.of(2));
  await store.writeBlob(scopeKey, hash, Uint8Array.of(2));
  const original = api.setStorageSync;
  api.setStorageSync = () => { throw Error('storage quota reached'); };
  await assert.rejects(store.writeBlob(scopeKey, hash, Uint8Array.of(3)), /quota reached/);
  api.setStorageSync = original;
  assert.deepEqual(await createMiniStore(api).readBlob(scopeKey, hash), Uint8Array.of(2));
});

test('小游戏仅在能够协调唯一写入运行时并提供维护接口时才回收', async t => {
  const { api, system, storage } = await miniFiles(t);
  assert.equal(createMiniStore(api, { singleRuntime: true }).maintenance, undefined);
  system.readdir = o => fs.readdir(o.dirPath).then(files => o.success({ files }), o.fail);
  system.stat = o => fs.stat(o.path).then(stats => o.success({ stats }), o.fail);
  api.removeStorageSync = key => { storage.delete(key); };
  const legacy = createMiniStore(api);
  assert.equal(legacy.maintenance, undefined);
  await legacy.writeBlob(scopeKey, hash, Uint8Array.of(7));
  const first = createMiniStore(api, { singleRuntime: true });
  const second = createMiniStore(api, { singleRuntime: true });
  assert.equal(await first.readBlob(scopeKey, hash), null);
  assert.deepEqual(await first.maintenance.sweep(scopeKey, new Set()), { deletedFiles: 0, deletedBytes: 0 });
  assert.deepEqual(await legacy.readBlob(scopeKey, hash), Uint8Array.of(7));
  const using = await first.maintenance.acquire(scopeKey, 'shared');
  assert.equal(await second.maintenance.acquire(scopeKey, 'exclusive'), null);
  await using();
  const locked = await second.maintenance.acquire(scopeKey, 'exclusive');
  assert.equal(typeof locked, 'function');
  const waiting = first.maintenance.acquire(scopeKey, 'shared');
  await locked();
  await (await waiting)();
});

test('小游戏保留活动摘要的正确修复副本，清理其他摘要及其指针，忽略用户文件', async t => {
  const { api, system, storage } = await miniFiles(t);
  system.readdir = o => fs.readdir(o.dirPath).then(files => o.success({ files }), o.fail);
  system.stat = o => fs.stat(o.path).then(stats => o.success({ stats }), o.fail);
  api.removeStorageSync = key => { storage.delete(key); };
  const original = system.rename;
  system.rename = o => fs.stat(o.newPath).then(
    () => o.fail({ errno: 1301005, errMsg: 'rename:fail' }), () => original(o),
  );
  const store = createMiniStore(api, { singleRuntime: true });
  const kept = '1'.repeat(64), dropped = '2'.repeat(64);
  for (const id of [kept, dropped]) {
    await store.writeBlob(scopeKey, id, Uint8Array.of(1));
    await store.writeBlob(scopeKey, id, Uint8Array.of(2, 3));
  }
  const dir = path.join(api.env.USER_DATA_PATH, 'update-kit/managed-v1', scopeKey, 'objects');
  await fs.writeFile(path.join(dir, dropped + '.a-b-c.tmp'), Uint8Array.of(4));
  await fs.writeFile(path.join(dir, 'save-v1'), 'player');
  await store.writeBlob('another/wechat/stable/1', dropped, Uint8Array.of(9));
  const stats = await store.maintenance.sweep(scopeKey, new Set([kept]));
  assert.deepEqual(stats, { deletedFiles: 4, deletedBytes: 5 });
  assert.deepEqual(await store.readBlob(scopeKey, kept), Uint8Array.of(2, 3));
  assert.equal(await store.readBlob(scopeKey, dropped), null);
  assert.equal(storage.has('update-kit/managed-v1/' + scopeKey + '/objects/' + dropped), false);
  assert.equal(await fs.readFile(path.join(dir, 'save-v1'), 'utf8'), 'player');
  assert.deepEqual(await store.readBlob('another/wechat/stable/1', dropped), Uint8Array.of(9));
  assert.equal(storage.get('game.save'), 'untouched');
  assert.deepEqual(await store.maintenance.sweep(scopeKey, new Set([kept])), { deletedFiles: 0, deletedBytes: 0 });
});

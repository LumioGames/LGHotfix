import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, readdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { miniFiles } from './support/mini-files.js';
import { createMiniStore } from '../packaging/src/mini.js';
import { createDesktopHotfixHost, readDesktopBundle } from '../packaging/src/desktop.js';
import { createWeChatHotfixHost, readWeChatBundle } from '../packaging/src/wechat.js';
import { isHotfixTransportError } from '../packaging/src/hotfix/business.js';
import { bundledObjectPath, manifestPath, MAX_MANIFEST_BYTES, MAX_PROBE_BYTES } from '../packaging/src/hotfix/protocol.js';

const baseUrl = 'https://cdn.test/path';
const digest = data => createHash('sha256').update(data).digest('hex');
const crypto = { digest };
const data = Uint8Array.of(1, 2, 3, 4);
const asset = { id: 'file', group: 'boot', deps: [], type: 'application/octet-stream', ext: 'bin',
  kind: 'data', sha256: digest(data), size: data.length };
const codes = [
  { ...asset, kind: 'bytecode', type: 'application/vnd.lumio.lgbc', ext: 'lgbc' },
  { ...asset, kind: 'script', type: 'text/javascript', ext: 'mjs' },
];
const catalog = Uint8Array.from(Buffer.from('{"label":"雪🌏"}'));
const hash = digest(catalog);
const envelope = '{"keyId":"test","payload":"第一版🌏"}';
const probe = Uint8Array.from(Buffer.from(envelope));

async function fixture(t, target) {
  const wx = target === 'wechat';
  const files = await miniFiles(t, { replace: false, managed: true });
  const { api, root } = files;
  const scope = { app: 'demo', target, channel: 'stable', abi: 1 };
  const key = 'demo/' + target + '/stable/1';
  const calls = [];
  const replies = [];
  function reply(url) {
    calls.push(url);
    assert.ok(replies.length, 'unexpected request ' + url);
    return replies.shift();
  }
  api.request = options => {
    assert.equal(options.responseType, 'arraybuffer');
    assert.equal(options.redirect, 'manual');
    const { body = data, status = 200, headers, profile, error } = reply(options.url);
    if (error) options.fail({ errMsg: error });
    else options.success({ statusCode: status, data: body.slice().buffer, header: headers, profile });
  };
  const fetch = async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    const { body = data, status = 200, headers, error } = reply(url);
    if (error) throw new Error(error);
    return new Response(body, { status, headers });
  };
  const open = (overrides = {}) => wx ? createWeChatHotfixHost({ api, baseUrl, crypto, ...overrides }) :
    createDesktopHotfixHost({ root, baseUrl, crypto, fetch, ...overrides });
  async function find(name) {
    const paths = (await readdir(root, { recursive: true })).filter(p => p.endsWith(name));
    assert.equal(paths.length, 1);
    return join(root, paths[0]);
  }
  return { ...files, open, host: open(), scope, key, calls, replies, find };
}

if (process.argv[2] === '--own-boot') {
  const host = createDesktopHotfixHost({ root: process.argv[3], baseUrl, crypto });
  const release = await host.acquireBoot(process.argv[4]);
  process.on('message', () => release());
  process.send('owned');
} else {
  for (const target of ['wechat', 'pc-direct']) {
    test(target + ' reads canonical paths, persists snapshots and reuses verified bytes across releases', async t => {
      const { open, host, scope, key, calls, replies } = await fixture(t, target);
      replies.push({ body: probe }, { body: catalog }, {});
      assert.equal(await host.readVersion(scope), envelope);
      const bytes = await host.readManifest(hash, catalog.length);
      assert.deepEqual(bytes, catalog);
      const writing = host.writeCachedManifest(key, hash, bytes);
      bytes.fill(0);
      await writing;
      const progress = [];
      await host.obtainObject(key, asset, { onProgress: n => progress.push(n) });
      assert.equal(progress.at(-1), data.length);
      const reopened = open();
      assert.equal(await reopened.hasObject(key, asset), true);
      assert.deepEqual(await reopened.readCachedManifest(key, hash), catalog);
      assert.deepEqual(await reopened.readObject(key, asset), data);
      await reopened.obtainObject(key, { ...asset, id: 'alias' }, {});
      assert.deepEqual(calls, [baseUrl + '/channels/' + key + '/version.json',
        baseUrl + '/' + manifestPath(hash), baseUrl + '/objects/' + asset.sha256]);
      await reopened.invalidateObject(key, asset);
      assert.equal(await host.verifyObject(key, asset), false);
    });

    test(target + ' rejects invalid responses, short and oversized data, and wrong SHA-256 before caching', async t => {
      const { host, key, replies, scope, calls } = await fixture(t, target);
      replies.push({ body: new Uint8Array(MAX_PROBE_BYTES + 1) }, { body: Uint8Array.of(0xff) }, { error: 'offline' });
      await assert.rejects(host.readVersion(scope), /size|limit/i);
      await assert.rejects(host.readVersion(scope), /utf-?8|encoded/i);
      await assert.rejects(host.readVersion(scope), /offline/);
      for (const size of [0, -1, MAX_MANIFEST_BYTES + 1]) await assert.rejects(host.readManifest(hash, size));
      assert.equal(calls.length, 3);
      replies.push({ body: catalog.slice(1) }, { body: new Uint8Array(catalog.length) });
      await assert.rejects(host.readManifest(hash, catalog.length), /size|length/i);
      await assert.rejects(host.readManifest(hash, catalog.length), /SHA-256/);
      await assert.rejects(host.writeCachedManifest(key, hash, data), /SHA-256/);
      assert.equal(await host.readCachedManifest(key, hash), null);
      for (const bad of [
        { status: 302 }, { status: 206 }, { status: 500 }, { headers: { 'Content-Range': 'bytes 0-3/4' } },
        { headers: { 'Content-Length': '5' } }, { body: data.slice(1) }, { body: new Uint8Array(5) },
        { body: new Uint8Array(4) },
      ]) {
        replies.push(bad);
        await assert.rejects(host.obtainObject(key, asset, {}));
        assert.equal(await host.hasObject(key, asset), false);
      }
      const empty = { ...asset, sha256: digest(new Uint8Array()), size: 0 };
      replies.push({ body: new Uint8Array() });
      await host.obtainObject(key, empty, {});
      assert.deepEqual(await host.readObject(key, empty), new Uint8Array());
    });

    test(target + ' distinguishes corrupt bytes from I/O errors and repairs non-overwritable cached files', async t => {
      const { host, key, replies, find } = await fixture(t, target);
      replies.push({}, {});
      await host.obtainObject(key, asset, {});
      await host.writeCachedManifest(key, hash, catalog);
      await writeFile(await find(bundledObjectPath(asset)), new Uint8Array(data.length));
      await writeFile(await find(manifestPath(hash)), new Uint8Array(catalog.length));
      assert.equal(await host.verifyObject(key, asset), false);
      await assert.rejects(host.readObject(key, asset));
      assert.equal(await host.readCachedManifest(key, hash), null);
      await host.obtainObject(key, asset, {});
      await host.writeCachedManifest(key, hash, catalog);
      assert.deepEqual(await host.readObject(key, asset), data);
      assert.deepEqual(await host.readCachedManifest(key, hash), catalog);
    });

    test(target + ' isolates cache, boot locks and atomic journal updates by full scope, including app', async t => {
      const { host, open, key, replies } = await fixture(t, target);
      const second = open();
      const release = await host.acquireBoot(key);
      try {
        await assert.rejects(second.acquireBoot(key), /boot|busy|启动/i);
        const result = await Promise.all([host.swapHead(key, null, 'x'), second.swapHead(key, null, 'y')]);
        assert.equal(result.filter(Boolean).length, 1);
        const winner = result[0] ? 'x' : 'y';
        assert.equal(await open().readHead(key), winner);
        assert.equal(await host.swapHead(key, 'stale', 'bad'), false);
        assert.equal(await second.swapHead(key, winner, 'confirmed'), true);
        replies.push({});
        await host.obtainObject(key, asset, {});
        await host.writeCachedManifest(key, hash, catalog);
        for (const other of [key.replace('demo', 'other'), key.replace(target, 'web'),
          key.replace('stable', 'beta'), key.replace('/1', '/2')]) {
          const finish = await second.acquireBoot(other);
          await finish();
          assert.equal(await second.readHead(other), null);
          assert.equal(await second.readCachedManifest(other, hash), null);
          assert.equal(await second.hasObject(other, asset), false);
        }
      } finally { await release(); }
      const again = await second.acquireBoot(key);
      await release();
      await assert.rejects(host.acquireBoot(key));
      await again();
      assert.equal(await open().readHead(key), 'confirmed');
    });

    test(target + ' compares against the actual journal even while stale swaps contend', async t => {
      const { host, open, key } = await fixture(t, target);
      assert.equal(await host.swapHead(key, null, 'current'), true);
      const stale = Array.from({ length: 6 }, () => open().swapHead(key, 'stale', 'wrong'));
      const results = await Promise.all([...stale, host.swapHead(key, 'current', 'valid')]);
      assert.deepEqual(results, [false, false, false, false, false, false, true]);
      assert.equal(await host.readHead(key), 'valid');
    });

    test(target + ' rejects ambiguous source URLs, unsafe local paths and pre-aborted requests', async t => {
      const { host, key, scope, open, calls } = await fixture(t, target);
      for (const url of ['http://cdn.test', 'https://cdn.test/%2E%2E', 'https://cdn.test/a%2fb']) {
        assert.throws(() => open({ baseUrl: url }));
      }
      for (const bad of ['../x', key + '/extra', key + '.0', key.replace('demo', 'CON')]) {
        await assert.rejects(host.acquireBoot(bad));
        await assert.rejects(host.readHead(bad));
        await assert.rejects(host.writeCachedManifest(bad, hash, catalog));
        await assert.rejects(host.obtainObject(bad, asset, {}));
      }
      await assert.rejects(host.readManifest('../manifest', 3));
      await assert.rejects(host.readCachedManifest(key, '../manifest'));
      await assert.rejects(host.obtainObject(key, { ...asset, sha256: '../asset' }, {}));
      await assert.rejects(host.obtainObject(key, { ...asset, ext: '../bin' }, {}));
      const signal = AbortSignal.abort();
      await assert.rejects(host.readVersion(scope, signal), { name: 'AbortError' });
      await assert.rejects(host.readManifest(hash, catalog.length, signal), { name: 'AbortError' });
      await assert.rejects(host.obtainObject(key, asset, { signal }), { name: 'AbortError' });
      assert.deepEqual(calls, []);
    });
  }

  test('WeChat reads UTF-8 without browser globals and separates business from both format 1 stores', async t => {
    const { api, host, scope, key, replies, storage } = await fixture(t, 'wechat');
    const managed = createMiniStore(api, { singleRuntime: true });
    await managed.swapHead(key, null, 'managed');
    await managed.writeBlob(key, asset.sha256, data);
    const legacy = createMiniStore(api);
    await legacy.swapHead(key, null, 'legacy');
    await legacy.writeBlob(key, asset.sha256, data);
    assert.equal(await host.readHead(key), null);
    assert.equal(await host.hasObject(key, asset), false);
    await host.swapHead(key, null, 'boot');
    assert.equal(await legacy.readHead(key), 'legacy');
    assert.equal(await managed.readHead(key), 'managed');
    assert.equal(storage.get('game.save'), 'untouched');
    replies.push({ body: probe }, { profile: { redirectStart: 1, redirectEnd: 2 } });
    const { TextDecoder, TextEncoder, URL } = globalThis;
    try {
      Object.assign(globalThis, { TextDecoder: undefined, TextEncoder: undefined, URL: undefined });
      assert.equal(await host.readVersion(scope), envelope);
      await assert.rejects(host.readVersion(scope), /redirect/i);
    } finally { Object.assign(globalThis, { TextDecoder, TextEncoder, URL }); }
  });

  test('WeChat reads only package-relative bundle paths and rejects invalid UTF-8, size and file errors', async () => {
    const files = new Map([
      ['client-bundle/version.json', probe], ['client-bundle/bundled-catalog.json', catalog],
      ['client-bundle/' + bundledObjectPath(asset), data],
    ]);
    const reads = [];
    const api = { getFileSystemManager: () => ({
      readFile({ filePath, success, fail }) {
        reads.push(filePath);
        const bytes = files.get(filePath);
        if (!bytes) fail({ errMsg: 'no such file' });
        else success({ data: bytes.buffer });
      },
    }) };
    for (const path of ['', './client-bundle', '/root', 'wxfile://app', '../app', 'a//b', 'a/%2e%2e', 'a/../b']) {
      await assert.rejects(readWeChatBundle(api, path));
    }
    assert.deepEqual(reads, []);
    const { TextDecoder } = globalThis;
    try {
      globalThis.TextDecoder = undefined;
      const bundle = await readWeChatBundle(api);
      assert.equal(bundle.envelope, envelope);
      assert.deepEqual(bundle.manifestBytes, catalog);
      assert.deepEqual(await bundle.read(asset), data);
      assert.equal(await bundle.uri(asset), 'client-bundle/' + bundledObjectPath(asset));
      for (const code of codes) assert.equal(await bundle.uri(code), undefined);
      await assert.rejects(bundle.read({ ...asset, ext: '../bin' }));
      assert.deepEqual(reads, [...files.keys()]);
      files.set('client-bundle/version.json', Uint8Array.of(0xff));
      await assert.rejects(readWeChatBundle(api), /UTF-8/);
    } finally { globalThis.TextDecoder = TextDecoder; }
    await assert.rejects(readWeChatBundle(api, 'base/package'), /no such file/);
    files.set('base/package/version.json', new Uint8Array(MAX_PROBE_BYTES + 1));
    await assert.rejects(readWeChatBundle(api, 'base/package'), /size|limit/i);
    files.set('base/package/version.json', probe);
    files.set('base/package/bundled-catalog.json', new Uint8Array(MAX_MANIFEST_BYTES + 1));
    await assert.rejects(readWeChatBundle(api, 'base/package'), /size|limit/i);
    files.set('base/package/bundled-catalog.json', catalog);
    assert.equal((await readWeChatBundle(api, 'base/package')).envelope, envelope);
  });

  test('WeChat exposes only verified data paths and keeps native audio suffixes after repair', async t => {
    const { host, open, key, replies } = await fixture(t, 'wechat');
    for (const [type, ext] of [['audio/mpeg', 'mp3'], ['audio/wav', 'wav']]) {
      const audio = { ...asset, type, ext };
      replies.push({}, {});
      await host.obtainObject(key, audio, {});
      const path = await host.objectUri(key, audio);
      assert.ok(path.endsWith(bundledObjectPath(audio)));
      assert.deepEqual(new Uint8Array(await readFile(path)), data);
      await writeFile(path, new Uint8Array(data.length));
      await assert.rejects(host.objectUri(key, audio));
      await host.obtainObject(key, audio, {});
      const repaired = await open().objectUri(key, audio);
      assert.notEqual(repaired, path);
      assert.ok(repaired.endsWith('.' + ext));
      assert.deepEqual(new Uint8Array(await readFile(repaired)), data);
      await assert.rejects(host.objectUri(key.replace('demo', 'other'), audio));
    }
    for (const code of codes) {
      replies.push({});
      await host.obtainObject(key, code, {});
      await assert.rejects(host.objectUri(key, code));
    }
  });

  test('WeChat session prefetch + resolve + readBytes skips duplicate host SHA-256 while still catching tampered bytes', async t => {
    const { host, key, scope, replies } = await fixture(t, 'wechat');
    const audio = { ...asset, id: 'audio/voice-clips', group: 'preload', type: 'application/json', ext: 'json' };
    replies.push({});
    await host.obtainObject(key, audio, {});
    let digests = 0;
    const countingCrypto = {
      async digest(bytes) { digests++; return digest(bytes); },
      verify: () => true,
    };
    const { createHotfixClient } = await import('@lumiogames/update-kit/hotfix');
    const manifest = {
      format: 2, ...scope, sequence: 1, release: 'v1',
      groups: {
        boot: { policy: 'required', order: 0, bundled: true, evictable: false },
        preload: { policy: 'preload', order: 1, bundled: false, evictable: true },
      },
      assets: [audio],
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const probe = {
      format: 2, ...scope, sequence: 1, release: 'v1', minProgramVersion: '1.0.0',
      manifestSize: manifestBytes.length, manifestSha256: digest(manifestBytes),
    };
    const envStr = JSON.stringify({ keyId: 'k', payload: JSON.stringify(probe), signature: '00'.repeat(64) });
    let hostVerifies = 0;
    const origVerify = host.verifyObject.bind(host);
    const clientHost = {
      ...host,
      verifyObject: async (...args) => { hostVerifies++; return origVerify(...args); },
      readVersion: async () => envStr,
      readHead: async () => null,
      swapHead: async () => true,
      readCachedManifest: async () => null,
      writeCachedManifest: async () => {},
    };
    const { session } = await createHotfixClient({
      scope, programVersion: '1.0.0', approvedAssets: true, crypto: countingCrypto, host: clientHost,
      bundled: { envelope: envStr, manifestBytes, read: () => { throw new Error('unexpected'); } },
    }).start();
    digests = 0;
    hostVerifies = 0;
    await session.prefetch();
    assert.equal(hostVerifies, 1, 'prefetch 仅应校验一次落盘对象');
    const afterPrefetch = digests;
    const handle = await session.resolve('audio/voice-clips');
    assert.equal(hostVerifies, 1, 'resolve 与 objectUri 不得重复触发 verifyObject');
    assert.ok(handle.uri?.endsWith(bundledObjectPath(audio)));
    const readBack = await handle.readBytes();
    assert.deepEqual(readBack, data);
    assert.equal(digests - afterPrefetch, 1, 'resolve + readBytes 仅应在消费端校验一次 SHA-256');
    // 落盘篡改后，readBytes 仍必须捕获并拒绝
    await writeFile(handle.uri, new Uint8Array(data.length));
    await assert.rejects(handle.readBytes(), /SHA-256/);
    await handle.release();
    await session.close();
  });

  test('WeChat refuses a redirect header and propagates an unsuccessful atomic rename', async t => {
    const { host, scope, key, system, api, root, replies } = await fixture(t, 'wechat');
    const request = api.request;
    let aborted = false;
    api.request = () => ({
      onHeadersReceived(fn) { fn({ header: { Location: 'https://other.test' } }); },
      abort() { aborted = true; },
    });
    await assert.rejects(host.readVersion(scope), /redirect/i);
    assert.equal(aborted, true);
    api.request = options => ({
      onHeadersReceived(fn) {
        fn({ statusCode: 302, header: {} });
        options.success({ statusCode: 200, data: probe.buffer });
      },
    });
    await assert.rejects(host.readVersion(scope), /302|redirect/i);
    api.request = request;
    replies.push({});
    system.rename = o => o.fail({ errMsg: 'quota exceeded' });
    await assert.rejects(host.obtainObject(key, asset, {}), /quota/);
    assert.equal(await host.hasObject(key, asset), false);
    assert.ok((await readdir(root, { recursive: true })).every(path => !path.endsWith('.tmp')));
  });

  test('WeChat does not promote partial writes even if the native callback reported success', async t => {
    const { host, key, system, root, replies } = await fixture(t, 'wechat');
    const write = system.writeFile;
    system.writeFile = o => write({ ...o, data: o.data.slice(1) });
    replies.push({});
    await assert.rejects(host.obtainObject(key, asset, {}));
    await assert.rejects(host.writeCachedManifest(key, hash, catalog));
    assert.equal(await host.hasObject(key, asset), false);
    assert.equal(await host.readCachedManifest(key, hash), null);
    const files = await readdir(root, { recursive: true });
    assert.ok(files.every(path => !/\.(tmp|bin|json)$/.test(path)));
  });

  test('WeChat aborts the request task, tolerates late callbacks and propagates storage failures', async t => {
    const { host, api, scope, key, system } = await fixture(t, 'wechat');
    const controller = new AbortController();
    let aborted = false, callback;
    api.request = options => {
      callback = options.success;
      return { abort() { aborted = true; options.fail({ errMsg: 'request:fail abort' }); } };
    };
    const pending = host.readVersion(scope, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(aborted, true);
    callback({ statusCode: 200, data: probe.buffer });
    system.readFile = o => o.fail({ errMsg: 'permission denied' });
    await assert.rejects(host.hasObject(key, asset), /permission denied/);
    api.setStorageSync = () => { throw new Error('quota'); };
    await assert.rejects(host.swapHead(key, null, 'bad'), /quota/);
    assert.equal(await host.readHead(key), null);
  });

  test('WeChat offline-mode and transport failures carry structured transport flags while HTTP and abort errors do not', async t => {
    const { host, api, scope, replies } = await fixture(t, 'wechat');
    api.request = options => { options.fail({ errMsg: "api can't use in offline mode" }); };
    await assert.rejects(host.readVersion(scope), err => {
      assert.match(err.message, /微信资源请求失败 api can't use in offline mode/);
      assert.equal(err.hotfixTransport, true);
      assert.equal(err.code, 'hotfix.offline');
      assert.equal(isHotfixTransportError(err), true);
      return true;
    });

    api.request = () => { throw new Error("api can't use in offline mode"); };
    await assert.rejects(host.readVersion(scope), err => {
      assert.equal(err.hotfixTransport, true);
      assert.equal(err.code, 'hotfix.offline');
      assert.equal(isHotfixTransportError(err), true);
      return true;
    });

    api.request = options => { options.fail({ errMsg: 'request:fail timeout' }); };
    await assert.rejects(host.readVersion(scope), err => {
      assert.equal(err.hotfixTransport, true);
      assert.equal(err.code, 'hotfix.transport');
      assert.equal(isHotfixTransportError(err), true);
      return true;
    });

    api.request = options => { options.fail({ errMsg: 'request:fail abort' }); };
    await assert.rejects(host.readVersion(scope), err => {
      assert.equal(err.hotfixTransport, undefined);
      assert.equal(isHotfixTransportError(err), false);
      return true;
    });

    api.request = options => { options.success({ statusCode: 503, data: new ArrayBuffer(0) }); };
    await assert.rejects(host.readVersion(scope), err => {
      assert.match(err.message, /Hotfix HTTP 503/);
      assert.equal(err.hotfixTransport, undefined);
      assert.equal(isHotfixTransportError(err), false);
      return true;
    });

    assert.equal(isHotfixTransportError(new Error('Invalid signature')), false);
    assert.equal(isHotfixTransportError(new Error('QuotaExceededError')), false);
    assert.equal(replies.length, 0);
  });

  test('desktop fetch receives the signal and cancels a streaming response at the byte limit', async t => {
    const { open, scope } = await fixture(t, 'pc-direct');
    const controller = new AbortController();
    let cancelled = false;
    const host = open({ fetch: async (_, { signal }) => {
      assert.equal(signal, controller.signal);
      return new Response(new ReadableStream({
        start(stream) { stream.enqueue(new Uint8Array(MAX_PROBE_BYTES + 1)); },
        cancel() { cancelled = true; },
      }));
    } });
    await assert.rejects(host.readVersion(scope, controller.signal), /size|limit/i);
    assert.equal(cancelled, true);
  });

  test('desktop releases a real process lock on unexpected exit', async t => {
    const { host, root, key } = await fixture(t, 'pc-direct');
    const child = fork(fileURLToPath(import.meta.url), ['--own-boot', root, key], { execArgv: [], env: {} });
    const exit = once(child, 'exit');
    t.after(() => { if (!child.killed) child.kill(); });
    assert.deepEqual(await Promise.race([once(child, 'message').then(([message]) => message), exit]), 'owned');
    await assert.rejects(host.acquireBoot(key), /boot|busy|启动/i);
    child.kill('SIGKILL');
    await exit;
    const release = await host.acquireBoot(key);
    await release();
  });

  test('desktop reads client-bundle layout, bounds metadata and rejects links outside it', async t => {
    const { root } = await fixture(t, 'pc-direct');
    const path = join(root, bundledObjectPath(asset));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(join(root, 'version.json'), probe);
    await writeFile(join(root, 'bundled-catalog.json'), catalog);
    await writeFile(path, data);
    const bundle = await readDesktopBundle(root);
    assert.equal(bundle.envelope, envelope);
    assert.deepEqual(bundle.manifestBytes, catalog);
    assert.deepEqual(await bundle.read(asset), data);
    await assert.rejects(bundle.read({ ...asset, ext: '../bin' }));
    const linkAsset = { ...asset, ext: 'bundle' };
    await symlink(path, join(root, bundledObjectPath(linkAsset)));
    await assert.rejects(bundle.read(linkAsset));
    await writeFile(join(root, 'version.json'), new Uint8Array(MAX_PROBE_BYTES + 1));
    await assert.rejects(readDesktopBundle(root));
  });

  test('desktop rejects symlinked cache directories and releases CAS ownership after a failed write', async t => {
    const { host, root, key, replies } = await fixture(t, 'pc-direct');
    await host.writeCachedManifest(key, hash, catalog);
    const app = (await readdir(root, { recursive: true })).find(p => p.endsWith('/demo'));
    const dir = join(root, dirname(app));
    await symlink(join(root, app), join(dir, 'other'), 'junction');
    await assert.rejects(host.readCachedManifest(key.replace('demo', 'other'), hash));
    replies.push({});
    await assert.rejects(host.obtainObject(key.replace('demo', 'other'), asset, {}));
    assert.equal(await host.hasObject(key, asset), false);
    const head = join(dir, key, 'head');
    const manifest = join(dir, key, manifestPath(hash));
    await symlink(manifest, head);
    await assert.rejects(host.swapHead(key, null, 'bad'));
    assert.deepEqual(new Uint8Array(await readFile(manifest)), catalog);
    await unlink(head);
    await assert.rejects(host.swapHead(key, null, null));
    assert.equal(await host.swapHead(key, null, 'valid'), true);
    assert.equal(await host.readHead(key), 'valid');
  });
}

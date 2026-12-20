import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { acquireRuntimeLock } from '../packaging/src/cache-lifecycle.js';
import { createWebCrypto, scopePath } from '../packaging/src/protocol.js';
import { compileBusiness } from '../packaging/src/publish/compile.js';
import { mergeConfig, startBusiness } from '../packaging/src/hotfix/business.js';
import { bundledAssets, bundledObjectPath } from '../packaging/src/hotfix/protocol.js';
import { device as nativeDevice } from './support/business-device.js';

const keys = generateKeyPairSync('ed25519');
const crypto = createWebCrypto({ test: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex') });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const webScope = { app: 'shop', target: 'web', channel: 'test', abi: 1 };
const boot = { policy: 'required', order: 0, bundled: true, evictable: false };
const defaults = { tuning: { shop: { price: 5, currency: 'coin' }, tabs: [1, 2] } };
const frame = ({ vm }) => vm.frame({ count: 3 }).result;
const invoke = context => { frame(context); };

function release(sequence, options = {}, scope = webScope) {
  const { version = sequence, min = '1.0.0', config = { shop: { price: version }, tabs: [version], event: true },
    configId = 'tuning', configGroup = 'boot', script = 'input("count") * config("tuning", "shop.price") + ' + version,
    code = compileBusiness('export function frame() { return ' + script + '; }') } = options;
  const header = { format: 2, ...scope, sequence, release: 'v' + sequence };
  const files = new Map();
  const groups = { boot, extra: { ...boot, policy: 'on-demand', bundled: false } };
  const asset = (id, group, kind, type, ext, bytes) => {
    const sha256 = digest(bytes);
    files.set(sha256, bytes);
    return { id, group, kind, type, ext, size: bytes.length, sha256, deps: [] };
  };
  const assets = [
    asset(configId, configGroup, 'data', 'application/json', 'json', Buffer.from(JSON.stringify(config))),
    asset('file', 'boot', 'data', 'application/octet-stream', 'bin', Buffer.of(0, version, 255)),
    asset('extra', 'extra', 'data', 'application/octet-stream', 'bin', Buffer.of(version)),
  ];
  if (code) assets.push(asset('code', 'boot', 'bytecode', 'application/vnd.lumio.lgbc', 'lgbc', code));
  const manifestBytes = Buffer.from(JSON.stringify({ ...header, groups, assets }));
  const hash = digest(manifestBytes);
  const payload = JSON.stringify({ ...header, minProgramVersion: min, manifestSha256: hash, manifestSize: manifestBytes.length });
  const signature = sign(null, Buffer.from(payload), keys.privateKey).toString('hex');
  return { hash, envelope: JSON.stringify({ keyId: 'test', payload, signature }), manifestBytes, files, read: a => files.get(a.sha256) };
}

// Low-level storage and transport only. Every run verifies real signatures, pins a real session and interprets LGBC.
function device(remote, bundled = release(1), scope = webScope) {
  const objects = new Map(), cached = new Map();
  const calls = [], bootKey = Symbol(), cacheKey = Symbol();
  const host = {
    head: null, remote,
    async acquireBoot(key) {
      assert.equal(key, scopePath(scope));
      const unlock = await acquireRuntimeLock(bootKey, 'exclusive');
      if (!unlock) throw new Error('Boot busy');
      return unlock;
    },
    async readHead() { return this.head; },
    async swapHead(_, expected, next) {
      if (expected !== this.head) return false;
      this.head = next;
      return true;
    },
    async readVersion() { calls.push('version'); return this.remote.envelope; },
    async readManifest(hash) { calls.push('manifest'); assert.equal(hash, this.remote.hash); return this.remote.manifestBytes; },
    async readCachedManifest(_, hash) { return cached.get(hash) ?? null; },
    async writeCachedManifest(_, hash, bytes) { cached.set(hash, bytes); },
    async hasObject(_, a) { return objects.has(a.sha256); },
    async obtainObject(_, a) {
      calls.push(a.id);
      const bytes = this.remote.files.get(a.sha256);
      if (!bytes || digest(bytes) !== a.sha256) throw new Error('Downloaded SHA-256 mismatch');
      objects.set(a.sha256, bytes);
    },
    async readObject(_, a) { return objects.get(a.sha256); },
    async invalidateObject(_, a) { objects.delete(a.sha256); },
    maintenance: { acquire: (_, mode) => acquireRuntimeLock(cacheKey, mode) },
  };
  const start = options => startBusiness({ scope, crypto, host, bundled, defaults, programVersion: '1.0.0',
    allowBytecode: true, boot: invoke, ...options });
  async function ready(sequence, options) {
    const game = await start(options);
    assert.equal(game.status, 'ready');
    assert.equal(game.session.manifest.sequence, sequence);
    await game.session.close();
    return game;
  }
  async function released() {
    for (const key of [bootKey, cacheKey]) {
      const unlock = await acquireRuntimeLock(key, 'exclusive');
      assert.ok(unlock, 'boot or cache lease leaked');
      await unlock();
    }
  }
  return { host, start, ready, calls, cached, objects, released };
}

test('mergeConfig retains nested defaults, accepts new fields and replaces arrays with independent values', () => {
  const original = { shop: { price: 5, currency: 'coin' }, tabs: [1, 2], active: false, icon: null };
  const patch = { shop: { price: 9 }, tabs: [{ enabled: true }], event: { id: 'autumn' } };
  const merged = mergeConfig(original, patch);
  original.shop.currency = 'gem';
  patch.tabs[0].enabled = false;
  patch.event.id = 'winter';
  assert.deepEqual(merged, { shop: { price: 9, currency: 'coin' }, active: false, icon: null,
    tabs: [{ enabled: true }], event: { id: 'autumn' } });
  assert.deepEqual(mergeConfig({ old: 1 }, { renamed: 2 }), { old: 1, renamed: 2 });
});

test('mergeConfig rejects changed types, cycles, non-JSON values, prototype keys and getters in either input', () => {
  for (const [a, b] of [[null, {}], [[], {}], [1, '1'], [true, 1], [{ x: 1 }, null]]) {
    assert.throws(() => mergeConfig({ x: a }, { x: b }), /type|config/i);
  }
  const cycle = {};
  cycle.self = cycle;
  let called = false;
  for (const value of [NaN, Infinity, 1n, undefined, () => {}, Symbol(), new Date(), new Array(3), cycle,
    Object.create({ x: 1 }), { get value() { called = true; return 1; } },
    ...['constructor', '__proto__', 'prototype'].map(key => [{ [key]: { unsafe: 1 } }])]) {
    assert.throws(() => mergeConfig({}, { nested: value }));
    assert.throws(() => mergeConfig({ nested: value }, {}));
  }
  assert.equal(called, false);
  assert.equal({}.unsafe, undefined);
});

test('a verified first frame confirms a pinned release, later sessions cannot replace it', async () => {
  const f = device(release(2));
  const steps = [];
  const game = await f.start({
    validateConfig(configs) {
      assert.deepEqual(configs, { tuning: { shop: { price: 2, currency: 'coin' }, tabs: [2], event: true } });
      steps.push('config');
    },
    async boot(context, signal) {
      assert.equal(signal.aborted, false);
      steps.push(frame(context));
      await assert.rejects(f.start(), /busy/i);
    },
  });
  assert.deepEqual(steps, ['config', 8]);
  f.host.remote = release(3);
  assert.equal(frame(await f.ready(3)), 12);
  assert.equal(frame(game), 8);
  const file = await game.session.resolve('file');
  assert.deepEqual([...await file.readBytes()], [0, 2, 255]);
  await file.release();
  await game.session.close();
  await f.released();
});

test('first offline start uses the bundle and never downloads optional files', async () => {
  const f = device(release(2));
  const game = await f.start({ offline: true });
  assert.equal(frame(game), 4);
  await assert.rejects(game.session.resolve('extra'), /offline/i);
  assert.deepEqual(f.calls, []);
  await game.session.close();
  await f.released();
});

test('permission, incompatible program, rejected signatures, manifest and download errors leave the candidate retryable', async () => {
  const valid = release(2);
  const f = device(valid);
  let attempts = 0;
  const start = options => f.start({ boot(context) { attempts++; invoke(context); }, ...options });
  await assert.rejects(start({ allowBytecode: false, allowScripts: true }), /bytecode|authoriz/i);
  assert.deepEqual(f.calls, []);
  f.host.remote = release(2, { min: '2.0.0' });
  assert.deepEqual(await start(), { status: 'force-program-update', minProgramVersion: '2.0.0' });
  assert.deepEqual(f.calls, ['version']);
  f.host.remote = { ...valid, envelope: JSON.stringify({ ...JSON.parse(valid.envelope), signature: '0'.repeat(128) }) };
  await assert.rejects(start(), /签名|signature/i);
  f.host.remote = { ...valid, manifestBytes: Buffer.alloc(valid.manifestBytes.length) };
  await assert.rejects(start(), /SHA-256/i);
  f.host.remote = { ...valid, files: new Map() };
  await assert.rejects(start(), /SHA-256/i);
  const readVersion = f.host.readVersion;
  f.host.readVersion = async () => { throw new Error('disconnected'); };
  await assert.rejects(start(), /disconnected/i);
  assert.equal(attempts, 0);
  assert.equal(f.host.head, null);
  f.host.readVersion = readVersion;
  f.host.remote = valid;
  await f.ready(2);
  await f.released();
});

test('a failed upgrade restores the verified local session, blocks stale sequences, detects conflicts and accepts a new signed rollback', async () => {
  const f = device(release(2));
  await f.ready(2);
  f.host.remote = release(4);
  const attempts = [];
  const game = await f.start({ async boot(context) {
    attempts.push(frame(context));
    if (context.session.manifest.sequence === 4) {
      f.calls.length = 0;
      throw new Error('first paint failed');
    }
  } });
  assert.deepEqual(attempts, [16, 8]);
  assert.match(game.recovery, /first paint/i);
  assert.deepEqual(f.calls, []);
  const oldFile = await game.session.resolve('file');
  assert.deepEqual([...await oldFile.readBytes()], [0, 2, 255]);
  await oldFile.release();
  await game.session.close();
  assert.ok((await f.ready(2)).recovery);
  f.host.remote = release(3);
  assert.ok((await f.ready(2)).recovery);
  for (const sequence of [1, 2, 4]) {
    f.host.remote = release(sequence, { min: '3.0.0' });
    await assert.rejects(f.start(), /conflict/i);
  }
  f.host.remote = release(5, { version: 1 });
  f.calls.length = 0;
  assert.equal(frame(await f.ready(5)), 4);
  assert.deepEqual(f.calls, ['version', 'manifest']);
  f.host.remote = release(2);
  assert.equal((await f.ready(5)).recovery, undefined);
  await f.released();
});

for (const [label, changes, pattern] of [
  ['renamed config', { configId: 'new-tuning' }, /tuning/i],
  ['lazy config', { configGroup: 'extra' }, /tuning|required/i],
  ['changed config type', { config: { shop: { price: 'free' } } }, /type|config/i],
  ['invalid config value', { config: { shop: { price: 0 } } }, /price/i],
  ['unsafe config', { config: JSON.parse('{"nested":{"__proto__":{}}}') }, /proto|unsafe/i],
  ['missing bytecode', { code: null }, /bytecode|entry/i],
  ['malformed bytecode', { code: Buffer.of(1, 2) }, /bytecode|LGBC/i],
  ['VM limit', { script: '1 / 0' }, /finite/i],
]) {
  test(label + ' quarantines the candidate and the bundle can start offline', async () => {
    const f = device(release(2, changes));
    const game = await f.ready(1, { validateConfig({ tuning }) {
      if (tuning.shop.price <= 0) throw new Error('invalid price');
    } });
    assert.match(game.recovery, pattern);
    assert.ok((await f.ready(1)).recovery);
    await f.released();
  });
}

test('a fulfilled boot without a frame is not a health confirmation', async () => {
  const f = device(release(2));
  const game = await f.ready(1, { boot(context) {
    if (context.session.manifest.sequence === 1) invoke(context);
  } });
  assert.match(game.recovery, /frame/i);
  await assert.rejects(f.start({ offline: true, boot() {} }), /frame/i);
  await f.released();
});

test('closing the process before confirmation rolls back without a probe, later signed fixes work', async () => {
  const f = device(release(2));
  let crash;
  await f.ready(2, { boot(context) { invoke(context); crash = f.host.head; } });
  f.host.head = crash;
  f.host.remote = release(3);
  f.calls.length = 0;
  assert.match((await f.ready(1)).recovery, /interrupt|confirm/i);
  assert.deepEqual(f.calls, []);
  await f.ready(3);
  // An installation upgrade supersedes both the interrupted candidate and old good version.
  f.host.head = crash;
  await f.ready(4, { offline: true, bundled: release(4) });
  await f.released();
});

test('the healthy release and a quarantined envelope are reverified on every use', async () => {
  const two = release(2), three = release(3);
  const f = device(two);
  await f.ready(2);
  f.host.remote = three;
  await f.ready(2, { boot(context) {
    if (context.session.manifest.sequence === 3) throw new Error('broken');
    invoke(context);
  } });
  const verified = new Set();
  const spy = { ...crypto, async verify(...args) {
    verified.add(Buffer.from(args[1]).toString());
    return crypto.verify(...args);
  } };
  await f.ready(2, { offline: true, crypto: spy });
  for (const release of [two, three]) assert.ok(verified.has(JSON.parse(release.envelope).payload));
  const saved = JSON.parse(f.host.head);
  f.host.head = JSON.stringify({ ...saved, blocked: release(2, { version: 7 }).envelope });
  await assert.rejects(f.start({ offline: true }), /conflict/i);
  const forged = { ...JSON.parse(three.envelope), signature: '0'.repeat(128) };
  f.host.head = JSON.stringify({ ...saved, good: JSON.stringify(forged) });
  assert.ok((await f.ready(1, { offline: true })).recovery);
  f.host.head = 'damaged';
  assert.ok((await f.ready(1, { offline: true })).recovery);
  await f.released();
});

test('timeout revokes late work and releases even a retained first-frame handle before booting the bundle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = device(release(2));
  const started = Promise.withResolvers();
  const later = Promise.withResolvers();
  let failed, token, handle;
  const pending = f.start({ timeoutMs: 100, async boot(context, signal) {
    invoke(context);
    if (context.session.manifest.sequence === 1) return;
    failed = context;
    token = signal;
    handle = await context.session.resolve('file');
    started.resolve();
    await later.promise;
  } });
  await started.promise;
  await assert.rejects(f.start(), /busy/i);
  t.mock.timers.tick(100);
  const game = await pending;
  assert.equal(frame(game), 4);
  assert.match(game.recovery, /timeout|timed out/i);
  assert.equal(token.aborted, true);
  assert.throws(() => frame(failed));
  await assert.rejects(handle.readBytes(), /closed/i);
  await assert.rejects(failed.session.resolve('file'));
  later.resolve();
  await game.session.close();
  assert.ok((await f.ready(1)).recovery);
  await f.released();
});

test('external cancellation during boot leaves an otherwise valid candidate retryable', async () => {
  const f = device(release(2));
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const pending = f.start({ signal: controller.signal, boot(context, signal) {
    invoke(context);
    started.resolve(signal);
    return new Promise(() => {});
  } });
  const token = await started.promise;
  controller.abort(new Error('user stopped'));
  await assert.rejects(pending, /user stopped/i);
  assert.equal(token.aborted, true);
  await f.ready(2);
  await f.released();
});

test('CAS failure at prepare or confirmation fails visibly, closes the session and never overwrites a competing head', async () => {
  for (const failAt of [1, 2]) {
    const f = device(release(2));
    let writes = 0, frames = 0;
    const swap = f.host.swapHead;
    f.host.swapHead = async function (...args) {
      if (++writes === failAt) this.head = 'competing head';
      return swap.apply(this, args);
    };
    await assert.rejects(f.start({ boot(context) { frames++; invoke(context); } }), /CAS|changed|conflict/i);
    assert.equal(frames, failAt - 1);
    assert.equal(f.host.head, 'competing head');
    await f.released();
  }
});

test('mount resumes only the staged image, persists the recovery reason and does not quarantine healthy cold navigation', async () => {
  const two = release(2), three = release(3);
  const f = device(two);
  let active = null, attempts = 0;
  const mount = {
    current: async () => active,
    async activate(image) {
      assert.equal(image.manifestSha256, digest(image.manifestBytes));
      assert.ok(f.host.head);
      assert.equal(image.envelope, image.manifestSha256 === two.hash ? two.envelope : three.envelope);
      await assert.rejects(f.start(), /busy/i);
    },
  };
  const options = { mount, boot(context) {
    attempts++;
    invoke(context);
    if (context.session.manifest.sequence === 3) throw new Error('broken paint');
  } };
  async function switchTo(expected) {
    const reload = await f.start(options);
    assert.equal(reload.status, 'reloading');
    assert.equal(reload.manifestSha256, expected.hash);
    await f.released();
    active = reload.manifestSha256;
    return reload;
  }
  await switchTo(two);
  assert.equal(attempts, 0);
  f.calls.length = 0;
  f.host.remote = three;
  await f.ready(2, options);
  assert.deepEqual(f.calls, []);
  await switchTo(three);
  f.calls.length = 0;
  assert.ok((await switchTo(two)).recovery);
  assert.ok((await f.ready(2, options)).recovery);
  assert.equal(attempts, 3);
  assert.deepEqual(f.calls, []);
  active = null;
  await switchTo(two);
  f.calls.length = 0;
  await f.ready(2, options);
  assert.deepEqual(f.calls, []);
  await f.released();
});

test('an interrupted activation returns to the trusted installed root without repeatedly changing roots', async () => {
  const f = device(release(2));
  const mount = { current: async () => null, async activate() {} };
  assert.equal((await f.start({ mount })).status, 'reloading');
  f.calls.length = 0;
  assert.ok((await f.ready(1, { mount })).recovery);
  assert.deepEqual(f.calls, []);
  assert.ok((await f.ready(1, { mount })).recovery);
  await f.released();
});

test('a network fault while obtaining an optional first-frame asset does not quarantine the signed release', async () => {
  const two = release(2);
  const f = device(two);
  const obtain = f.host.obtainObject;
  f.host.obtainObject = async function (key, asset, options) {
    if (asset.id === 'extra') throw new Error('connection lost');
    return obtain.call(this, key, asset, options);
  };
  await assert.rejects(f.start({ async boot(context) {
    invoke(context);
    const extra = await context.session.resolve('extra');
    await extra.release();
  } }), /connection lost/i);
  f.host.obtainObject = obtain;
  await f.ready(2);
  await f.released();
});

for (const damage of ['missing catalog', 'missing object', 'corrupt object']) {
  test('cold recovery with ' + damage + ' uses the installed session and preserves both signed floors', async () => {
    const two = release(2), four = release(4);
    const f = device(two);
    await f.ready(2);
    let crash;
    f.host.remote = four;
    await f.ready(4, { boot(context) { invoke(context); crash = f.host.head; } });
    f.host.head = crash;
    const hash = digest(Buffer.of(0, 2, 255));
    if (damage === 'missing catalog') f.cached.delete(two.hash);
    else if (damage === 'missing object') f.objects.delete(hash);
    else f.objects.set(hash, Buffer.of(1, 2, 3));
    f.calls.length = 0;
    const restored = await f.ready(1);
    assert.match(restored.recovery, /4/);
    assert.deepEqual(f.calls, []);
    for (const sequence of [2, 4]) {
      f.host.remote = release(sequence, { version: 9 });
      await assert.rejects(f.start(), /conflict/i);
    }
    f.host.remote = release(3);
    assert.ok((await f.ready(1)).recovery);
    f.host.remote = release(5);
    await f.ready(5);
    await f.released();
  });
}

test('interrupted recovery navigation ends at the installed shell without losing a healthy release or repeating a switch', async () => {
  const two = release(2), four = release(4);
  const f = device(two);
  await f.ready(2);
  f.host.remote = four;
  const moves = [];
  let active = null;
  const mount = { current: async () => active, async activate(image) { moves.push(image.manifestSha256); } };
  assert.equal((await f.start({ mount })).manifestSha256, four.hash);
  active = four.hash;
  assert.equal((await f.start({ mount, boot() { throw new Error('broken'); } })).manifestSha256, two.hash);
  active = null;
  f.calls.length = 0;
  assert.match((await f.ready(1, { mount })).recovery, /4/);
  assert.deepEqual(moves, [four.hash, two.hash]);
  assert.deepEqual(f.calls, []);
  assert.ok((await f.ready(2, { offline: true })).recovery);
  await f.released();
});

test('recovery to the installed image across a reload preserves the newer signed good envelope', async () => {
  const two = release(2), four = release(4), one = release(1);
  const f = device(two, one);
  await f.ready(2);
  f.host.remote = four;
  let active = null;
  const mount = { current: async () => active, async activate() {} };
  assert.equal((await f.start({ mount })).manifestSha256, four.hash);
  active = four.hash;
  f.cached.delete(two.hash);
  f.calls.length = 0;
  assert.equal((await f.start({ mount, boot() { throw new Error('broken'); } })).manifestSha256, one.hash);
  active = one.hash;
  assert.match((await f.ready(1, { mount })).recovery, /4/);
  assert.deepEqual(f.calls, []);
  f.host.remote = release(2, { version: 7 });
  await assert.rejects(f.start(), /conflict/i);
  await f.released();
});

test('a stalled async validator shares the first-frame timeout and cannot boot the failed candidate later', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = device(release(2));
  const started = Promise.withResolvers(), gate = Promise.withResolvers();
  const attempts = [];
  const result = f.start({
    timeoutMs: 100,
    async validateConfig({ tuning }) {
      if (tuning.shop.price === 2) { started.resolve(); await gate.promise; }
    },
    boot(context) { attempts.push(frame(context)); },
  });
  await started.promise;
  t.mock.timers.tick(100);
  await Promise.resolve();
  gate.resolve();
  const game = await result;
  assert.match(game.recovery, /timeout/i);
  assert.deepEqual(attempts, [4]);
  await game.session.close();
  await f.released();
});

test('an incompatible pending release requests the required program, even after process interruption', async () => {
  const f = device(release(2, { min: '2.0.0' }));
  let crash;
  await f.ready(2, { programVersion: '2.0.0', boot(context) { invoke(context); crash = f.host.head; } });
  f.host.head = crash;
  f.calls.length = 0;
  assert.deepEqual(await f.start(), { status: 'force-program-update', minProgramVersion: '2.0.0' });
  assert.deepEqual(f.calls, []);
  await f.released();
});

test('minimal host globals and an opaque boot rejection still abort the failed callback and restore locally', async () => {
  const f = device(release(2));
  const { AbortController, TextDecoder, queueMicrotask } = globalThis;
  let failed;
  try {
    Object.assign(globalThis, { AbortController: undefined, TextDecoder: undefined, queueMicrotask: undefined });
    const result = await f.ready(1, { boot(context, signal) {
      invoke(context);
      if (context.session.manifest.sequence === 2) {
        failed = signal;
        throw Object.create(null);
      }
    } });
    assert.match(result.recovery, /failed/i);
    assert.equal(failed.aborted, true);
    await f.released();
  } finally { Object.assign(globalThis, { AbortController, TextDecoder, queueMicrotask }); }
});

test('expiry stops an in-flight first-frame fetch even with a separate caller signal', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = device(release(2));
  const transfer = Promise.withResolvers();
  const external = new AbortController();
  const original = f.host.obtainObject;
  f.host.obtainObject = async function (key, asset, request) {
    if (asset.id !== 'extra') return original.call(this, key, asset, request);
    transfer.resolve(request.signal);
    await new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason)));
  };
  const result = f.ready(1, { timeoutMs: 100, async boot(context) {
    invoke(context);
    if (context.session.manifest.sequence === 2) {
      const handle = await context.session.resolve('extra', { signal: external.signal });
      await handle.release();
    }
  } });
  const request = await transfer.promise;
  t.mock.timers.tick(100);
  assert.match((await result).recovery, /timeout/i);
  assert.equal(request.aborted, true);
  assert.equal(external.signal.aborted, false);
  await f.released();
});

// Native Filesystem operations use a real temporary directory. Only navigation and transport are simulated.
async function mobile(t, platform, changes) {
  const scope = { ...webScope, target: platform === 'ios' ? 'ios-app-store' : 'google-play' };
  const make = (sequence, options) => release(sequence, options, scope);
  const one = make(1), two = make(2, changes);
  const shell = { 'index.html': Buffer.from('<!doctype html>'),
    'client-bundle/version.json': Buffer.from(one.envelope), 'client-bundle/bundled-catalog.json': one.manifestBytes };
  for (const asset of bundledAssets(JSON.parse(one.manifestBytes))) {
    shell['client-bundle/' + bundledObjectPath(asset)] = one.read(asset);
  }
  const phone = await nativeDevice(t, platform);
  const { state } = phone;
  const f = device(two, one, scope);
  function options(overrides) {
    const mount = phone.mount(shell);
    return { mount, bundled: mount.bundled, approvedAssets: true, ...overrides };
  }
  const start = overrides => f.start(options(overrides));
  const ready = (sequence, overrides) => f.ready(sequence, options(overrides));
  async function navigate(expected, overrides) {
    const count = state.requests.length;
    const game = await start(overrides);
    assert.equal(game.status, 'reloading');
    assert.equal(game.manifestSha256, expected.hash);
    assert.equal(state.requests.length, count + 1);
    await f.released();
    state.loaded = state.requests.at(-1);
    assert.equal(await options().mount.current(scope), expected.hash);
    return game;
  }
  return { ...f, start, ready, navigate, make, one, two, state, filesystem: phone.options.filesystem,
    cold() { state.loaded = phone.installed; } };
}

for (const platform of ['ios', 'android']) {
  const name = 'mobile recovery ' + platform + ' ';

  test(name + 'first failed frame restores signed installation without requesting an uncached optional object', async t => {
    const f = await mobile(t, platform, { script: '1 / 0' });
    await f.navigate(f.two);
    const extra = JSON.parse(f.two.manifestBytes).assets.find(a => a.id === 'extra');
    assert.deepEqual(await readFile(join(f.state.loaded, 'hotfix', bundledObjectPath(extra))), f.two.read(extra));
    f.calls.length = 0;
    const rescue = await f.navigate(f.one, { offline: true });
    assert.match(rescue.recovery, /finite/i);
    const root = join(f.state.loaded, 'hotfix');
    assert.equal(await readFile(join(root, 'version.json'), 'utf8'), f.one.envelope);
    assert.deepEqual(await readFile(join(root, 'bundled-catalog.json')), f.one.manifestBytes);
    for (const asset of JSON.parse(f.one.manifestBytes).assets) {
      const path = join(root, bundledObjectPath(asset));
      if (asset.id === 'extra') await assert.rejects(readFile(path), { code: 'ENOENT' });
      else assert.deepEqual(await readFile(path), Buffer.from(f.one.read(asset)));
    }
    const restored = await f.ready(1, { offline: true });
    assert.equal(frame(restored), 4);
    assert.match(restored.recovery, /2/);
    assert.deepEqual(f.calls, []);
    f.cold();
    assert.match((await f.ready(1)).recovery, /2/);
    assert.equal(f.state.requests.length, 2);
    await f.released();
  });

  for (const damage of ['missing manifest', 'bad manifest', 'missing code', 'bad code', 'lost during first frame']) {
    test(name + damage + ' after navigation quarantines only the trial and resumes the confirmed root offline', async t => {
      const f = await mobile(t, platform);
      await f.navigate(f.two);
      await f.ready(2);
      const four = f.make(4);
      f.host.remote = four;
      await f.navigate(four);
      f.calls.length = 0;
      const code = JSON.parse(four.manifestBytes).assets.find(a => a.kind === 'bytecode');
      if (damage === 'missing manifest') f.cached.delete(four.hash);
      if (damage === 'bad manifest') f.cached.set(four.hash, Buffer.alloc(four.manifestBytes.length));
      if (damage === 'missing code') f.objects.delete(code.sha256);
      if (damage === 'bad code') f.objects.set(code.sha256, Buffer.alloc(code.size));
      if (damage === 'lost during first frame') {
        let reads = 0;
        const read = f.host.readObject;
        f.host.readObject = async (key, asset) => {
          if (asset.sha256 === code.sha256 && ++reads === 2) f.objects.delete(code.sha256);
          return read(key, asset);
        };
      }
      const rescue = await f.navigate(f.two);
      assert.match(rescue.recovery, /4.*unavailable/i);
      assert.match((await f.ready(2)).recovery, /4.*unavailable/i);
      assert.deepEqual(f.calls, []);
      f.host.remote = f.make(3);
      assert.match((await f.ready(2)).recovery, /4/);
      assert.equal(f.state.requests.length, 3);
      for (const sequence of [2, 4]) {
        f.host.remote = f.make(sequence, { version: 7 });
        await assert.rejects(f.start(), /conflict/i);
      }
      f.host.remote = f.make(5);
      await f.navigate(f.host.remote);
      assert.equal((await f.ready(5)).recovery, undefined);
      await f.released();
    });
  }

  test(name + 'first trial cache loss respects the program floor, download faults and cancellation', async t => {
    const f = await mobile(t, platform, { min: '2.0.0' });
    const upgraded = { programVersion: '2.0.0' };
    const obtain = f.host.obtainObject;
    f.host.obtainObject = async function (...args) {
      if (args[1].id === 'extra') throw new Error('optional transfer failed');
      return obtain.apply(this, args);
    };
    await assert.rejects(f.start(upgraded), /optional transfer failed/);
    await f.released();
    const stop = new AbortController();
    f.host.obtainObject = async function (...args) {
      await obtain.apply(this, args);
      if (args[1].id === 'extra') stop.abort(new Error('cancel staging'));
    };
    await assert.rejects(f.start({ ...upgraded, signal: stop.signal }), /cancel staging/);
    await f.released();
    assert.equal(f.state.requests.length, 0);
    assert.equal(f.state.renames.length, 0);
    assert.equal(JSON.parse(f.host.head).good, f.one.envelope);
    f.host.obtainObject = obtain;
    await f.navigate(f.two, upgraded);
    f.cached.delete(f.two.hash);
    f.calls.length = 0;
    assert.deepEqual(await f.start(), { status: 'force-program-update', minProgramVersion: '2.0.0' });
    assert.match((await f.navigate(f.one, upgraded)).recovery, /2.*unavailable/i);
    assert.match((await f.ready(1, upgraded)).recovery, /2.*unavailable/i);
    assert.deepEqual(f.calls, []);
    assert.match((await f.ready(1, upgraded)).recovery, /2/);
    assert.equal(f.state.requests.length, 2);
    await f.released();
  });

  test(name + 'cancelling the last disk check cannot activate a new root or replace the confirmed release', async t => {
    const f = await mobile(t, platform);
    await f.navigate(f.two);
    await f.ready(2);
    const stop = new AbortController();
    const read = f.filesystem.readFile;
    const before = f.state.writes.length;
    let checked = 0;
    f.host.remote = f.make(3);
    f.filesystem.readFile = async options => {
      const file = await read(options);
      if (f.state.renames.length === 2 && ++checked === f.state.writes.length - before) {
        stop.abort(new Error('cancel navigation'));
      }
      return file;
    };
    await assert.rejects(f.start({ signal: stop.signal }), /cancel navigation/);
    await f.released();
    assert.equal(f.state.requests.length, 1);
    assert.deepEqual(JSON.parse(f.host.head), { format: 1, good: f.two.envelope });
    await f.ready(2, { offline: true });
    await f.navigate(f.host.remote);
    await f.ready(3);
    assert.equal(f.state.renames.length, 2);
    await f.released();
  });

  test(name + 'online cold start refuses a damaged confirmed root and retains its signed floor', async t => {
    const f = await mobile(t, platform);
    await f.navigate(f.two);
    await f.ready(2);
    await writeFile(join(f.state.loaded, 'index.html'), 'damaged');
    for (let i = 0; i < 2; i++) {
      f.cold();
      const restored = await f.ready(1);
      assert.match(restored.recovery, /integrity mismatch index.html/i);
      assert.equal(f.state.requests.length, 1);
    }
    f.host.remote = f.make(2, { version: 7 });
    await assert.rejects(f.start(), /conflict/i);
    f.host.remote = f.make(3);
    await f.navigate(f.host.remote);
    assert.equal((await f.ready(3)).recovery, undefined);
    await f.released();
  });

  test(name + 'lost confirmed catalog on reentry restores the installation and allows online repair', async t => {
    const f = await mobile(t, platform);
    await f.navigate(f.two);
    await f.ready(2);
    f.cold();
    await f.navigate(f.two);
    f.calls.length = 0;
    f.cached.delete(f.two.hash);
    assert.match((await f.navigate(f.one)).recovery, /unavailable/i);
    assert.ok((await f.ready(1)).recovery);
    assert.deepEqual(f.calls, []);
    f.cold();
    await f.navigate(f.two);
    assert.equal((await f.ready(2)).recovery, undefined);
    await f.released();
  });

  test(name + 'a failed rescue navigation never repeats while the wrong image is loaded', async t => {
    const f = await mobile(t, platform, { script: '1 / 0' });
    await f.navigate(f.two);
    const wrong = f.state.loaded;
    await f.navigate(f.one);
    f.state.loaded = wrong;
    f.calls.length = 0;
    for (let i = 0; i < 2; i++) await assert.rejects(f.start(), /recovery navigation interrupted/i);
    assert.equal(f.state.requests.length, 2);
    f.cold();
    assert.match((await f.ready(1)).recovery, /2/);
    assert.deepEqual(f.calls, []);
    await f.released();
  });
}

test('startBusiness offlineFallback recovers natively from WeChat offline-mode transport errors without swallowing HTTP errors', async () => {
  const one = release(1);
  const f = device(one, one);
  f.host.readVersion = async () => {
    const err = new Error("微信资源请求失败 api can't use in offline mode");
    err.hotfixTransport = true;
    err.code = 'hotfix.offline';
    throw err;
  };
  await assert.rejects(f.start(), /api can't use in offline mode/);
  const offline = await f.ready(1, { offlineFallback: true });
  assert.equal(offline.offline, true);
  assert.match(offline.recovery ?? '', /offline: .*api can't use in offline mode/);
  await f.released();

  f.host.readVersion = async () => { throw new Error('Hotfix HTTP 503'); };
  await assert.rejects(f.start({ offlineFallback: true }), /Hotfix HTTP 503/);
  await f.released();
});

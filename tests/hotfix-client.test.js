import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import { acquireRuntimeLock } from '../packaging/src/cache-lifecycle.js';
import { validateManifestV2 } from '@lumiogames/update-kit/hotfix/protocol';

import { createHotfixClient } from '@lumiogames/update-kit/hotfix';
const keys = generateKeyPairSync('ed25519');
const crypto = createWebCrypto({ test: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex') });
const scope = { app: 'sample', target: 'web', channel: 'test', abi: 1 };
const groups = { boot: { policy: 'required' }, first: { policy: 'required' }, shared: { policy: 'on-demand' },
  trial: { policy: 'on-demand', bundled: true }, later: { policy: 'preload', order: 5 }, early: { policy: 'preload', order: 1 } };
const digest = data => createHash('sha256').update(data).digest('hex');
function envelope(probe) {
  const payload = JSON.stringify(probe);
  return JSON.stringify({ keyId: 'test', payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString('hex') });
}
function asset(id, group, data = id, deps = []) {
  return { id, group, deps, kind: 'data', type: 'application/json', ext: 'json', data };
}
function release(sequence, entries = [], opts = {}) {
  const identity = { format: 2, ...scope, ...opts.scope, sequence, release: 'v' + sequence };
  const files = new Map();
  const assets = entries.map(({ data, ...record }) => {
    const bytes = Buffer.from(data);
    files.set(digest(bytes), bytes);
    return { ...record, size: bytes.length, sha256: digest(bytes) };
  });
  const wire = { ...identity, groups: validateManifestV2({ ...identity, groups, assets: [] }).groups, assets };
  const manifestBytes = Buffer.from(JSON.stringify(wire));
  const probe = { ...identity, minProgramVersion: opts.min ?? '1.0.0', manifestSha256: digest(manifestBytes), manifestSize: manifestBytes.length };
  return { probe, envelope: envelope(probe), manifestBytes, files, read: a => files.get(a.sha256) };
}
function fixture(base, ...updates) {
  const manifests = new Map(), cached = new Map(), objects = new Map(), source = new Map();
  for (const r of [base, ...updates]) {
    manifests.set(r.probe.manifestSha256, r.manifestBytes);
    for (const [hash, data] of r.files) source.set(hash, data);
  }
  const requests = [], fetched = [], scopeKey = Symbol();
  const host = {
    head: null, remote: updates.at(-1) ?? base, probes: 0,
    async readHead() { return this.head; },
    async swapHead(_, expected, next) { if (this.head !== expected) return false; this.head = next; return true; },
    async readVersion() { this.probes++; return this.remote.envelope; },
    async readManifest(hash) { fetched.push(hash); return manifests.get(hash); },
    async readCachedManifest(_, hash) { return cached.get(hash) ?? null; },
    async writeCachedManifest(_, hash, bytes) { cached.set(hash, bytes); },
    async hasObject(_, a) { return objects.has(a.sha256); },
    async obtainObject(_, a, options) {
      requests.push(a.id);
      await this.transfer?.(a, options);
      objects.set(a.sha256, source.get(a.sha256));
    },
    async readObject(_, a) { return objects.get(a.sha256); },
    async invalidateObject(_, a) { objects.delete(a.sha256); },
    maintenance: {
      acquire: (_, mode) => acquireRuntimeLock(scopeKey, mode),
      async sweep(_, keep) {
        let deletedFiles = 0, deletedBytes = 0;
        for (const [hash, bytes] of objects) if (!keep.has(hash)) {
          objects.delete(hash); deletedFiles++; deletedBytes += bytes.length;
        }
        return { deletedFiles, deletedBytes };
      },
    },
  };
  return { host, requests, fetched, objects, cached, client: (opts = {}) => createHotfixClient({
    scope: { ...scope, target: base.probe.target }, programVersion: '1.10.0', bundled: base, crypto, host, ...opts }) };
}
const deferred = () => Promise.withResolvers();

test('starts through the public hotfix entry', () => assert.equal(typeof createHotfixClient, 'function'));

test('all required groups and shared dependencies are prepared, bundled aliases are reused and a successful start stays pinned', async () => {
  const base = release(1, [asset('renamed', 'trial', 'common')]);
  const next = release(2, [asset('a', 'boot', 'a', ['common']), asset('b', 'first', 'b', ['common']),
    asset('common', 'shared', 'common'), asset('alias', 'boot', 'a')]);
  const f = fixture(base, next);
  const client = f.client();
  const progress = [];
  const { session } = await client.start({ onProgress: e => progress.push(e) });
  assert.equal(session.manifest.sequence, 2);
  assert.equal(f.host.head, next.envelope);
  assert.deepEqual(f.requests.sort(), ['a', 'b']);
  assert.deepEqual(progress.at(-1), { loadedBytes: 8, totalBytes: 8 });
  assert.deepEqual(await session.getGroupStatus('boot'), { ready: true, loadedBytes: 7, totalBytes: 7 });
  const handle = await session.resolve('common');
  assert.equal(Buffer.from(await handle.readBytes()).toString(), 'common');
  await handle.release();
  f.host.remote = release(3);
  assert.equal((await client.start()).session, session);
  assert.equal(f.host.probes, 1);
  await session.close();
});

test('newer installed release beats stale force-update and rehydrates missing required objects without fetching manifest', async () => {
  const base = release(1), old = release(2, [], { min: '90.0.0' }), installed = release(3, [asset('required', 'boot')]);
  const f = fixture(base, old, installed);
  f.host.remote = old;
  f.host.head = installed.envelope;
  f.cached.set(installed.probe.manifestSha256, installed.manifestBytes);
  const { session } = await f.client().start();
  assert.equal(session.manifest.sequence, 3);
  assert.deepEqual(f.fetched, []);
  assert.deepEqual(f.requests, ['required']);
  await session.close();
});

test('force update precedes manifest fetch and conflicting signed same-sequence constraints fail', async () => {
  const base = release(1), next = release(2, [], { min: '1.11.0' });
  const f = fixture(base, next);
  assert.deepEqual(await f.client().start(), { status: 'force-program-update', minProgramVersion: '1.11.0' });
  assert.equal(f.host.head, null);
  assert.deepEqual(f.fetched, []);
  for (const changes of [{ minProgramVersion: '2.0.0' }, { release: 'conflict' }, { manifestSha256: 'f'.repeat(64) }]) {
    f.host.remote = { envelope: envelope({ ...base.probe, ...changes }) };
    await assert.rejects(f.client().start(), /conflict/i);
  }
});

test('bad signatures and changed manifest bytes cannot advance head; local corrupt metadata can recover on explicit start', async () => {
  const base = release(1), next = release(2);
  const f = fixture(base, next);
  const signed = JSON.parse(next.envelope);
  f.host.remote = { envelope: JSON.stringify({ ...signed, payload: signed.payload + ' ' }) };
  const client = f.client();
  await assert.rejects(client.start());
  assert.equal(f.host.head, null);
  f.host.remote = next;
  f.host.head = 'torn local record';
  const read = f.host.readManifest;
  f.host.readManifest = async () => base.manifestBytes;
  await assert.rejects(client.start(), /SHA-256|size/);
  assert.equal(f.host.head, 'torn local record');
  f.host.readManifest = read;
  f.cached.set(next.probe.manifestSha256, Buffer.from('bad cache'));
  const { session } = await client.start();
  assert.equal(session.manifest.sequence, 2);
  assert.equal(f.host.head, next.envelope);
  await session.close();
});

test('failed preparation is retried by the caller and a competing newer head is prepared before entering', async () => {
  const base = release(1), next = release(2, [asset('two', 'boot')]), winner = release(3, [asset('three', 'first')]);
  const f = fixture(base, next, winner);
  f.host.remote = next;
  f.host.transfer = () => { throw new Error('offline'); };
  const client = f.client();
  await assert.rejects(client.start(), /offline/);
  assert.equal(f.host.head, null);
  f.host.transfer = null;
  const swap = f.host.swapHead.bind(f.host);
  f.host.swapHead = async (...args) => {
    f.host.swapHead = swap;
    f.host.head = winner.envelope;
    f.cached.set(winner.probe.manifestSha256, winner.manifestBytes);
    return false;
  };
  const { session } = await client.start();
  assert.equal(session.manifest.sequence, 3);
  assert.deepEqual(f.requests, ['two', 'two', 'three']);
  assert.equal(f.host.probes, 2);
  await session.close();
});

test('prefetch joins foreground work, replays progress, promotes queued demand and detaches an individual subscriber', async () => {
  const base = release(1, [asset('a', 'early', 'abcdef'), asset('b', 'early'), asset('c', 'later')]);
  const f = fixture(base), started = deferred(), resume = deferred();
  f.host.transfer = async (a, o) => {
    if (a.id === 'a') { o.onProgress(3); started.resolve(o); await resume.promise; }
  };
  const { session } = await f.client().start();
  const bg = session.prefetch();
  const inFlight = await started.promise;
  const abort = new AbortController(), seen = [];
  const foreground = session.resolve('a', { signal: abort.signal, onProgress: p => seen.push(p.loadedBytes) });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(seen.includes(3));
  abort.abort();
  await assert.rejects(foreground, { name: 'AbortError' });
  assert.equal(inFlight.signal.aborted, false);
  const urgent = await session.resolve('c');
  assert.deepEqual(f.requests, ['a','c']);
  resume.resolve();
  await bg;
  assert.deepEqual(f.requests, ['a','c','b']);
  const count = seen.length;
  inFlight.onProgress(1);
  assert.equal(seen.length, count);
  await urgent.release();
  await session.close();
});

test('last cancellation drains old writer before retry; compact waits for owned handles and skips evictable groups', async () => {
  const base = release(1, [asset('sound', 'later')]);
  const f = fixture(base), entered = deferred(), cleanup = deferred();
  f.host.transfer = async (_, opts) => {
    if (!f.host.transfer) return;
    f.host.transfer = null;
    entered.resolve(opts.signal);
    await cleanup.promise;
    opts.signal.throwIfAborted();
  };
  const client = f.client();
  const { session } = await client.start();
  const abort = new AbortController();
  const pending = session.resolve('sound', { signal: abort.signal });
  const signal = await entered.promise;
  abort.abort();
  await assert.rejects(pending);
  assert.ok(signal.aborted);
  const again = session.resolve('sound');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.requests, ['sound']);
  cleanup.resolve();
  const handle = await again;
  const closing = session.close();
  assert.equal((await client.compact()).status, 'busy');
  const url = await handle.toBlobUrl();
  assert.equal(await (await fetch(url)).text(), 'sound');
  await handle.release();
  await assert.rejects(fetch(url));
  await closing;
  await assert.rejects(session.resolve('sound'));
  assert.deepEqual(await client.compact(), { status: 'compacted', deletedFiles: 1, deletedBytes: 5 });
  await assert.rejects(handle.readBytes());
});

test('consumption verifies cached bytes and explicit retry repairs the affected object', async () => {
  const base = release(1, [asset('audio', 'later')]);
  const f = fixture(base);
  const { session } = await f.client().start();
  const h = await session.resolve('audio');
  f.objects.set(h.asset.sha256, Buffer.from('xxxxx'));
  await assert.rejects(h.readBytes(), /integrity|SHA-256/i);
  await h.release();
  const fixed = await session.resolve('audio');
  assert.equal(Buffer.from(await fixed.readBytes()).toString(), 'audio');
  assert.deepEqual(f.requests, ['audio', 'audio']);
  await fixed.release();
  await session.close();
});

test('script authorization is target-specific and returns verified bytes only', async () => {
  const script = { ...asset('entry.mjs', 'boot'), kind: 'script', ext: 'mjs', type: 'text/javascript' };
  const web = fixture(release(1), release(2, [script]));
  await assert.rejects(web.client({ allowScripts: true }).start());
  const unity = { scope: { target: 'unity-windows' } };
  const f = fixture(release(1, [], unity), release(2, [script], unity));
  f.host.objectUri = () => 'file:///mutable.mjs';
  await assert.rejects(f.client({ approvedAssets: true }).start());
  const { session } = await f.client({ approvedAssets: true, allowScripts: true }).start();
  const h = await session.resolve('entry.mjs');
  assert.equal(h.uri, undefined);
  assert.equal(h.toBlobUrl, undefined);
  assert.equal(Buffer.from(await h.readBytes()).toString(), 'entry.mjs');
  await h.release();
  await session.close();
  const mini = fixture(release(1, [], { scope: { target: 'wechat' } }));
  await assert.rejects(async () => mini.client().start());
  assert.equal(mini.host.probes, 0);
});

test('concurrent starts share a probe and progress, an observer can cancel without revoking the remaining lease', async () => {
  const base = release(1, [asset('gate', 'boot')]);
  const f = fixture(base), client = f.client(), entered = deferred(), resume = deferred();
  f.host.transfer = async (_, options) => {
    options.onProgress(2);
    entered.resolve(options);
    await resume.promise;
  };
  const abort = new AbortController();
  const first = client.start({ signal: abort.signal });
  const transfer = await entered.promise;
  const seen = [];
  const second = client.start({ onProgress: p => seen.push(p) });
  abort.abort();
  await assert.rejects(first, { name: 'AbortError' });
  assert.equal(transfer.signal.aborted, false);
  assert.equal((await client.compact()).status, 'busy');
  resume.resolve();
  const { session } = await second;
  assert.deepEqual(seen[0], { loadedBytes: 2, totalBytes: 4 });
  assert.equal(f.host.probes, 1);
  assert.deepEqual(f.requests, ['gate']);
  await session.close();
});

test('two resolvers join before the first async presence check, old session reads its own optional bytes after a newer start', async () => {
  const v1 = release(1, [asset('late', 'shared', 'old')]);
  const v2 = release(2, [asset('late', 'shared', 'new')]);
  const f = fixture(v1, v2);
  f.host.remote = v1;
  const old = (await f.client().start()).session;
  f.host.remote = v2;
  const current = (await f.client().start()).session;
  let checks = 0;
  const entered = deferred(), resume = deferred();
  f.host.hasObject = async (_, a) => {
    checks++;
    entered.resolve();
    await resume.promise;
    return f.objects.has(a.sha256);
  };
  const oldOne = old.resolve('late');
  const oldTwo = old.resolve('late');
  await entered.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  resume.resolve();
  const handles = await Promise.all([oldOne, oldTwo, current.resolve('late')]);
  const values = await Promise.all(handles.map(async h => Buffer.from(await h.readBytes()).toString()));
  assert.deepEqual(values, ['old', 'old', 'new']);
  assert.equal(f.requests.length, 2);
  await Promise.all(handles.map(h => h.release()));
  await Promise.all([old.close(), current.close()]);
});

test('unreadable cached required object stops startup and can be repaired on the next attempt', async () => {
  const next = release(2, [asset('core', 'boot')]);
  const f = fixture(release(1), next), client = f.client();
  const hash = digest('core');
  f.objects.set(hash, Buffer.from('torn'));
  await assert.rejects(client.start(), /integrity|SHA-256/i);
  assert.equal(f.host.head, null);
  assert.equal(f.objects.has(hash), false);
  const { session } = await client.start();
  assert.equal(f.host.head, next.envelope);
  assert.deepEqual(f.requests, ['core']);
  await session.close();
});

test('failure before required persistence leaves candidate catalog uncommitted', async () => {
  const next = release(2, [asset('core', 'boot')]);
  const f = fixture(release(1), next);
  f.host.transfer = () => { throw new Error('quota exceeded'); };
  await assert.rejects(f.client().start(), /quota/);
  assert.equal(f.cached.has(next.probe.manifestSha256), false);
  assert.equal(f.host.head, null);
});

test('committing a newer bundled release leaves its catalog readable by another installed shell', async () => {
  const old = release(1), installed = release(3, [asset('core', 'boot')]);
  const f = fixture(old, installed);
  f.host.remote = old;
  const first = (await f.client({ bundled: installed }).start()).session;
  assert.equal(f.host.head, installed.envelope);
  const second = (await f.client().start()).session;
  assert.equal(second.manifest.sequence, 3);
  assert.deepEqual(f.fetched, []);
  await Promise.all([first.close(), second.close()]);
});

test('large required objects are verified once in their owning host before any whole-object read', async () => {
  const local = Buffer.alloc(2 * 1024 * 1024, 13), cached = Buffer.alloc(local.length, 27);
  const base = release(1, [asset('installed', 'trial', local)]);
  const next = release(2, [asset('renamed', 'boot', local), asset('cache-hit', 'first', cached),
    asset('cache-alias', 'boot', cached)]);
  const f = fixture(base, next), scanned = [], read = [];
  f.objects.set(digest(cached), cached);
  f.host.hasObject = () => assert.fail('full cache scan performed in addition to the verification bridge');
  f.host.verifyObject = async (_, a) => {
    scanned.push(a.sha256);
    const bytes = f.objects.get(a.sha256);
    return bytes?.length === a.size && digest(bytes) === a.sha256;
  };
  f.host.readObject = async (_, a) => { read.push(a.id); return f.objects.get(a.sha256); };
  const bundle = { ...base,
    verify(a) { scanned.push(a.sha256); return a.size === local.length && digest(base.read(a)) === a.sha256; },
    read(a) { read.push(a.id); return base.read(a); },
  };
  const { session } = await f.client({ bundled: bundle }).start();
  assert.deepEqual(scanned.sort(), [digest(local), digest(cached)].sort());
  assert.deepEqual(read, []);
  assert.deepEqual(f.requests, []);
  const h = await session.resolve('cache-hit');
  assert.deepEqual(scanned.sort(), [digest(local), digest(cached)].sort(), 'resolve must reuse session-verified cache without re-scanning');
  assert.deepEqual(await h.readBytes(), new Uint8Array(cached));
  assert.deepEqual(read, ['cache-hit']);
  await h.release();
  await session.close();
});

test('a failed bundled verification blocks startup and a host I/O failure is observable without a download', async () => {
  const base = release(1, [asset('on-disc', 'trial')]);
  const next = release(2, [asset('on-disc', 'boot')]);
  const f = fixture(base, next);
  await assert.rejects(f.client({ bundled: { ...base, verify: () => false } }).start(), /bundled.*integrity|integrity.*bundled/i);
  assert.equal(f.host.head, null);
  const disk = fixture(release(1), next);
  disk.host.verifyObject = () => { throw new Error('storage unavailable'); };
  await assert.rejects(disk.client().start(), /storage unavailable/);
  assert.deepEqual(disk.requests, []);
  assert.equal(disk.host.head, null);
});

test('script consumers still verify the bytes returned after an earlier host-side verification', async () => {
  const unity = { scope: { target: 'unity-windows' } };
  const script = { ...asset('entry.mjs', 'boot', '12345'), kind: 'script', ext: 'mjs', type: 'text/javascript' };
  const f = fixture(release(1, [], unity), release(2, [script], unity));
  let verified = 0;
  f.host.verifyObject = async () => { verified++; return true; };
  f.host.readObject = async () => Buffer.from('54321');
  const { session } = await f.client({ approvedAssets: true, allowScripts: true }).start();
  assert.equal(verified, 1);
  const h = await session.resolve('entry.mjs');
  await assert.rejects(h.readBytes(), /SHA-256/);
  await h.release();
  await session.close();
});

test('group status counts only verified optional bundled and cached objects, without downloading missing data', async () => {
  const base = release(1, [asset('local', 'trial', 'yes'), asset('torn', 'trial', 'bad'),
    asset('missing', 'trial', '---'), asset('alias', 'trial', 'yes')]);
  const next = release(2, ['yes','bad','---','yes','old','new'].map((data, i) => asset('chapter-' + i, 'later', data)));
  const f = fixture(base, next), reads = [];
  base.files.set(digest('bad'), Buffer.from('xxx'));
  base.files.delete(digest('---'));
  f.objects.set(digest('old'), Buffer.from('old'));
  f.objects.set(digest('new'), Buffer.from('xxx'));
  const bundle = { ...base, read(a) { reads.push(a.sha256); return base.files.get(a.sha256); } };
  const { session } = await f.client({ bundled: bundle }).start();
  assert.deepEqual(await session.getGroupStatus('later'), { ready: false, loadedBytes: 3, totalBytes: 15 });
  assert.deepEqual(reads, [], 'querying status must not invoke a potentially network-backed bundle reader');
  const handle = await session.resolve('chapter-0');
  await assert.rejects(session.resolve('chapter-1'), /SHA-256/);
  await assert.rejects(session.resolve('chapter-2'), /integrity/);
  const expected = { ready: false, loadedBytes: 6, totalBytes: 15 };
  assert.deepEqual(await session.getGroupStatus('later'), expected);
  assert.deepEqual(await session.getGroupStatus('later'), expected);
  assert.equal(reads.filter(h => h === digest('yes')).length, 1);
  base.files.set(digest('yes'), Buffer.from('xxx'));
  await assert.rejects(handle.readBytes(), /SHA-256/);
  await handle.release();
  assert.deepEqual(await session.getGroupStatus('later'), { ready: false, loadedBytes: 3, totalBytes: 15 });
  base.files.set(digest('yes'), Buffer.from('yes'));
  await (await session.resolve('chapter-0')).release();
  assert.deepEqual(await session.getGroupStatus('later'), expected);
  assert.deepEqual(f.requests, []);
  await session.close();
});

test('group status reuses verified bytes and propagates storage I/O errors on unknown objects', async () => {
  const base = release(1, [asset('start', 'boot', 'one'), asset('optional', 'shared', 'two')]);
  const f = fixture(base), reads = [];
  f.objects.set(digest('one'), Buffer.from('one'));
  f.objects.set(digest('two'), Buffer.from('two'));
  f.host.readObject = async (_, a) => {
    reads.push(a.id);
    if (a.id === 'optional') throw new Error('device offline');
    return f.objects.get(a.sha256);
  };
  const { session } = await f.client().start();
  assert.deepEqual(await session.getGroupStatus('boot'), { ready: true, loadedBytes: 3, totalBytes: 3 });
  await assert.rejects(session.getGroupStatus('shared'), /device offline/);
  assert.deepEqual(reads, ['start', 'optional']);
  assert.deepEqual(f.requests, []);
  await session.close();
});

test('polling status joins a local cache verification already in progress during group preparation', async () => {
  const f = fixture(release(1, [asset('clip', 'shared')]));
  f.objects.set(digest('clip'), Buffer.from('clip'));
  const { session } = await f.client().start();
  const entered = deferred(), resume = deferred();
  let reads = 0;
  f.host.readObject = async (_, a) => {
    reads++;
    entered.resolve();
    await resume.promise;
    return f.objects.get(a.sha256);
  };
  const prepare = session.ensureGroup('shared');
  await entered.promise;
  const status = session.getGroupStatus('shared');
  await new Promise(resolve => setImmediate(resolve));
  resume.resolve();
  await prepare;
  assert.deepEqual(await status, { ready: true, loadedBytes: 4, totalBytes: 4 });
  assert.equal(reads, 1);
  await session.close();
});

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { createWebCrypto } from '../packaging/src/protocol.js';
import { createHotfixClient } from '../packaging/src/hotfix/client.js';
import { bundledObjectPath, requiredAssets, validateManifestV2, verifyManifest } from '../packaging/src/hotfix/protocol.js';

const targets = ['web', 'lumio', 'ios-app-store', 'google-play', 'pc-direct', 'wechat'];
const scope = { app: 'demo', target: 'web', channel: 'test', abi: 1 };
const identity = { format: 2, ...scope, sequence: 1, release: '第一版🌍' };
const groups = { boot: { policy: 'required', order: 0, bundled: true, evictable: false } };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const code = Buffer.from('LGBC');
const entry = { id: 'logic/start.lgbc', group: 'boot', deps: [], kind: 'bytecode',
  type: 'application/vnd.lumio.lgbc', ext: 'lgbc', size: code.length, sha256: digest(code) };
const catalog = { ...identity, groups, assets: [entry] };
const keys = generateKeyPairSync('ed25519');
const crypto = createWebCrypto({ test: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex') });

function release(value, manifestBytes = Buffer.from(JSON.stringify(value))) {
  const { groups, assets, ...header } = value;
  const probe = { ...header, minProgramVersion: '1.0.0', manifestSize: manifestBytes.length, manifestSha256: digest(manifestBytes) };
  const payload = JSON.stringify(probe);
  const signature = sign(null, Buffer.from(payload), keys.privateKey).toString('hex');
  return { probe, manifestBytes, envelope: JSON.stringify({ keyId: 'test', payload, signature }) };
}

test('one authorized boot entry uses the canonical object path and required closure on every business target', () => {
  for (const target of targets) {
    const manifest = validateManifestV2({ ...catalog, target }, { ...scope, target }, false, true);
    assert.deepEqual(requiredAssets(manifest), [entry]);
    assert.equal(bundledObjectPath(manifest.assets[0]), 'objects/' + entry.sha256.slice(0, 2) + '/' + entry.sha256 + '.lgbc');
  }
});

test('bytecode permission requires literal true, independently of script and passive asset permissions', async () => {
  const { manifestBytes, probe } = release(catalog);
  for (const permission of [undefined, false, 1, 'true']) {
    assert.throws(() => validateManifestV2(catalog, scope, true, permission), /bytecode/i);
    await assert.rejects(verifyManifest(manifestBytes, probe, crypto, true, permission), /bytecode/i);
  }
  assert.deepEqual((await verifyManifest(manifestBytes, probe, crypto, false, true)).assets, [entry]);
  assert.throws(() => validateManifestV2({ ...catalog, assets: [{ ...entry, kind: 'data' }] }, scope, false, true), /MIME/);
  assert.deepEqual(validateManifestV2({ ...catalog, assets: [] }, scope).assets, []);
});

test('unapproved targets cannot opt into bytecode even when permitted to load scripts', () => {
  for (const target of ['unity-windows', 'unity-android-direct', 'wechat-miniprogram', 'steam', 'other']) {
    assert.throws(() => validateManifestV2({ ...catalog, target }, undefined, true, true), /bytecode/i);
  }
});

test('bytecode keeps portable IDs, a fixed physical format and a nonempty one MiB size limit', () => {
  const validate = changes => validateManifestV2({ ...catalog, assets: [{ ...entry, ...changes }] }, scope, false, true);
  for (const size of [1, 1024 * 1024]) assert.equal(validate({ size }).assets[0].size, size);
  for (const size of [-1, 0, 1.5, 1024 * 1024 + 1]) assert.throws(() => validate({ size }), /size/i);
  for (const id of ['../outside', 'logic.mjs', 'startup.dll']) assert.throws(() => validate({ id }), /ID/);
  for (const change of [{ type: 'application/octet-stream' }, { ext: 'bin' }, { ext: '../lgbc' }]) {
    assert.throws(() => validate(change), /MIME/);
    assert.throws(() => bundledObjectPath({ ...entry, ...change }), /extension/);
  }
  const alias = { ...entry, id: 'other', kind: 'data', type: 'application/octet-stream', ext: 'bin' };
  assert.throws(() => validateManifestV2({ ...catalog, assets: [entry, alias] }, scope, false, true), /physical/);
});

test('no bytecode outside required boot, duplicate entry aliases, or mixtures with scripts', () => {
  const validate = changes => validateManifestV2({ ...catalog, ...changes }, undefined, true, true);
  assert.throws(() => validate({ groups: { boot: { policy: 'preload' } } }), /boot/);
  assert.throws(() => validate({ groups: { tables: groups.boot }, assets: [{ ...entry, group: 'tables' }] }), /boot/);
  assert.throws(() => validate({ assets: [entry, { ...entry, id: 'second' }] }), /bytecode/i);
  const script = { ...entry, id: 'start.mjs', kind: 'script', type: 'text/javascript', ext: 'mjs', sha256: 'b'.repeat(64) };
  for (const target of [...targets, 'unity-windows']) {
    for (const assets of [[entry, script], [script, entry]]) assert.throws(() => validate({ target, assets }), /script|bytecode/i);
  }
  assert.equal(validate({ target: 'unity-windows', assets: [script] }).assets[0].kind, 'script');
});

test('pc-direct requires both asset and bytecode permissions, with no URI or blob for bundled code', async () => {
  const target = 'pc-direct';
  const bundled = { ...release({ ...catalog, target }), read: () => code, uri: () => 'file:///code' };
  const host = { readVersion: async () => bundled.envelope, readHead: async () => bundled.envelope };
  const start = (approvedAssets, allowBytecode) => createHotfixClient({
    scope: { ...scope, target }, programVersion: '1.0.0', crypto, host, bundled, approvedAssets, allowBytecode,
  }).start();
  await assert.rejects(start(false, true), /delivery/);
  await assert.rejects(start(true, false), /bytecode/i);
  const { session } = await start(true, true);
  const handle = await session.resolve(entry.id);
  assert.equal(handle.uri, undefined);
  assert.equal(handle.toBlobUrl, undefined);
  assert.deepEqual(Buffer.from(await handle.readBytes()), code);
  await handle.release();
  await session.close();
});

test('remote and cached bytecode require host consent and expose verified bytes only', async () => {
  const bundled = release({ ...catalog, assets: [] });
  const remote = release({ ...catalog, sequence: 2 });
  let cached = null;
  const host = {
    readVersion: async () => remote.envelope, readHead: async () => remote.envelope,
    readCachedManifest: async () => cached, readManifest: async () => remote.manifestBytes,
    writeCachedManifest: async (_, hash, bytes) => { cached = bytes; },
    hasObject: async () => true, readObject: async () => code, objectUri: async () => 'file:///remote',
  };
  const start = allowBytecode => createHotfixClient({
    scope, programVersion: '1.0.0', crypto, host, bundled, allowBytecode,
  }).start();
  await assert.rejects(start(), /bytecode/i);
  const { session } = await start(true);
  const handle = await session.resolve(entry.id);
  assert.equal(handle.uri, undefined);
  assert.equal(handle.toBlobUrl, undefined);
  assert.deepEqual(Buffer.from(await handle.readBytes()), code);
  await handle.release();
  await session.close();
  assert.ok(cached);
  await assert.rejects(start(false), /bytecode/i);
  host.readManifest = async () => assert.fail('verified cache must avoid a new manifest request');
  const reopened = await start(true);
  assert.equal(reopened.session.manifest.sequence, 2);
  await reopened.session.close();
});

test('without TextDecoder, strict UTF-8 accepts a BOM and all scalar widths and rejects malformed signed bytes', async () => {
  const original = globalThis.TextDecoder;
  try {
    globalThis.TextDecoder = undefined;
    const value = { ...catalog, assets: [], release: 'ASCII¢古🌐'.repeat(3000) + '\u{10ffff}' };
    const { manifestBytes, probe } = release(value, Buffer.from('\ufeff' + JSON.stringify(value)));
    assert.equal((await verifyManifest(manifestBytes, probe, crypto)).release, value.release);
    for (const invalid of [[0x80], [0xc0, 0x80], [0xc1, 0x81], [0xc2, 0x41], [0xe0, 0x80, 0x80],
      [0xed, 0xa0, 0x80], [0xf0, 0x8f, 0xbf, 0xbf], [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0xff]]) {
      const bytes = Buffer.concat([Buffer.from('{"release":"'), Buffer.from(invalid), Buffer.from('"}')]);
      await assert.rejects(verifyManifest(bytes, release(value, bytes).probe, crypto), /UTF-8/i);
    }
    const truncated = Buffer.from([0xf0, 0x9f, 0x8c]);
    await assert.rejects(verifyManifest(truncated, release(value, truncated).probe, crypto), /UTF-8/i);
  } finally {
    globalThis.TextDecoder = original;
  }
});

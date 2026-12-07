import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';

import * as api from '@lumiogames/update-kit/hotfix/protocol';
const scope = { app: 'demo', channel: 'stable', abi: 1, target: 'web' };
const identity = { format: 2, ...scope, sequence: 2, release: '第二版' };
const groups = { boot: { policy: 'required' }, tables: { policy: 'required' },
  shared: { policy: 'preload' }, trial: { policy: 'on-demand', bundled: true } };
const entry = (id, group, deps = []) => ({ id, group, deps, kind: 'data', type: 'application/json',
  ext: 'json', size: 3, sha256: 'a'.repeat(64) });
const assets = [entry('first', 'boot', ['common']), entry('table', 'tables', ['common']),
  entry('common', 'shared'), entry('demo', 'trial', ['common'])];
const catalog = { ...identity, groups, assets };
const pair = generateKeyPairSync('ed25519');
const crypto = createWebCrypto({ local: Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex') });
function envelope(value) {
  const payload = JSON.stringify(value, null, 2);
  return JSON.stringify({ keyId: 'local', payload, signature: sign(null, Buffer.from(payload), pair.privateKey).toString('hex') });
}
async function probeFor(bytes) {
  return { ...identity, minProgramVersion: '1.10.0', manifestSize: bytes.length, manifestSha256: await crypto.digest(bytes) };
}
test('format 2 protocol can verify a startup probe', () => {
  assert.equal(typeof api.verifyProbe, 'function', 'startup probe verification is missing');
});
test('group defaults are normalized; required and bundled closures retain distinct logical aliases', () => {
  const manifest = api.validateManifestV2(catalog, scope);
  assert.deepEqual(manifest.groups.boot, { ...groups.boot, bundled: false, order: 0, evictable: false });
  assert.equal(manifest.groups.shared.evictable, true);
  assert.deepEqual(new Set(api.requiredAssets(manifest).map(a => a.id)), new Set(['first','table','common']));
  assert.deepEqual(api.bundledAssets(manifest).map(a => a.id), ['common','demo']);
  assert.throws(() => manifest.assets[0].deps.push('mutable'));
  assert.throws(() => api.assetClosure(manifest, ['missing']));
  assert.equal(api.versionPath(scope), 'channels/demo/web/stable/1/version.json');
  assert.equal(api.manifestPath(assets[0].sha256), 'manifests/' + assets[0].sha256 + '.json');
  assert.equal(api.bundledObjectPath(assets[0]), 'objects/aa/' + assets[0].sha256 + '.json');
  assert.throws(() => api.bundledObjectPath({ ...assets[0], ext: '../js' }));
});
test('signed probe binds the exact bytes, scope, manifest length, hash, and release identity', async () => {
  const bytes = Buffer.from(JSON.stringify(api.validateManifestV2(catalog), null, 2));
  const probe = await probeFor(bytes);
  assert.deepEqual(await api.verifyProbe(envelope(probe), scope, crypto), probe);
  assert.deepEqual(await api.verifyManifest(bytes, probe, crypto), api.validateManifestV2(catalog));
  const signed = JSON.parse(envelope(probe));
  await assert.rejects(api.verifyProbe(JSON.stringify({ ...signed, payload: signed.payload + ' ' }), scope, crypto));
  await assert.rejects(api.verifyProbe(envelope(probe), { ...scope, abi: 2 }, crypto));
  for (const size of [0, -1, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(api.verifyProbe(envelope({ ...probe, manifestSize: size }), scope, crypto));
  }
  for (const change of [{ manifestSize: bytes.length - 1 }, { manifestSha256: 'b'.repeat(64) }, { release: '错版' },
      { app: 'other' }, { sequence: 3 }]) {
    await assert.rejects(api.verifyManifest(bytes, { ...probe, ...change }, crypto));
  }
  const unnormalized = Buffer.from(JSON.stringify(catalog));
  await assert.rejects(api.verifyManifest(unnormalized, await probeFor(unnormalized), crypto));
  const bad = Buffer.from(bytes);
  bad[bad.indexOf(Buffer.from('第二版'))] = 0xff;
  await assert.rejects(api.verifyManifest(bad, await probeFor(bad), crypto));
});
test('manifest rejects cycles, dangling references, duplicate identities and incompatible object metadata', () => {
  for (const changed of [[...assets, assets[0]], [{ ...assets[0], deps: ['missing'] }], [
      { ...assets[0], deps: ['common'] }, { ...assets[2], deps: ['first'] }], [
      ...assets, { ...assets[2], id: 'alias', size: 99 }], [{ ...assets[0], ext: 'jpg' }],
    [{ ...assets[0], size: Number.MAX_SAFE_INTEGER + 1 }]]) {
    assert.throws(() => api.validateManifestV2({ ...catalog, assets: changed }));
  }
  assert.throws(() => api.validateManifestV2({ ...catalog, groups: { '../boot': groups.boot } }));
});
test('script admission requires permitted target, local authorization and required boot group', () => {
  const script = { ...entry('main.mjs', 'boot'), type: 'text/javascript', ext: 'mjs', kind: 'script' };
  const manifest = { ...catalog, assets: [script], target: 'unity-windows' };
  for (const target of ['unity-windows', 'unity-android-direct']) {
    assert.equal(api.validateManifestV2({ ...manifest, target }, undefined, true).assets[0].kind, 'script');
  }
  for (const target of ['web','wechat','unity-ios','unity-android-store']) {
    assert.throws(() => api.validateManifestV2({ ...manifest, target }, undefined, true));
  }
  assert.throws(() => api.validateManifestV2(manifest));
  for (const change of [{ id: 'wrong.exe' }, { group: 'tables' }, { kind: 'data' }, { ext: 'js' }, { type: 'application/octet-stream' }]) {
    assert.throws(() => api.validateManifestV2({ ...manifest, assets: [{ ...script, ...change }] }, undefined, true));
  }
  assert.throws(() => api.validateManifestV2({ ...manifest, groups: { boot: { policy: 'preload' } } }, undefined, true));
});
test('minimum program versions compare integer triples and reject noncanonical input', () => {
  assert.ok(api.compareProgramVersions('1.10.0','1.9.99') > 0);
  assert.equal(api.compareProgramVersions('1.0.0','1.0.0'), 0);
  for (const v of ['01.0.0', '1.2', '1.0.-1', '1.0.0\n', '9007199254740992.0.0']) {
    assert.throws(() => api.compareProgramVersions(v, '0.0.0'));
  }
});

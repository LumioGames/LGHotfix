import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { createWebCrypto, scopePath } from '../packaging/src/protocol.js';
import { createCapacitorMount } from '../packaging/src/hotfix/capacitor.js';
import { createHotfixClient } from '../packaging/src/hotfix/client.js';
import { bundledObjectPath, validateManifestV2 } from '../packaging/src/hotfix/protocol.js';
import { device } from './support/business-device.js';

const targets = { ios: 'ios-app-store', android: 'google-play' };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const keys = generateKeyPairSync('ed25519');
const crypto = createWebCrypto({ test: Buffer.from(keys.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex') });

async function release(t, platform, sequence = 1) {
  const scope = { app: 'demo', target: targets[platform], channel: 'test', abi: 1 };
  const header = { ...scope, format: 2, sequence, release: '版本 ' + sequence };
  const groups = { boot: { policy: 'required', bundled: true }, optional: { policy: 'on-demand', bundled: true } };
  const objects = new Map();
  const asset = (id, bytes, code = false) => {
    objects.set(digest(bytes), bytes);
    return { id, deps: [], sha256: digest(bytes), size: bytes.length, ...(code
      ? { group: 'boot', kind: 'bytecode', type: 'application/vnd.lumio.lgbc', ext: 'lgbc' }
      : { group: 'optional', kind: 'data', type: 'application/octet-stream', ext: 'bin' }) };
  };
  const binary = Buffer.alloc(160_003, sequence);
  const assets = [asset('main.lgbc', Buffer.from([0, 255, sequence]), true),
    asset('extra/path', binary), asset('alias', binary), asset('empty', Buffer.alloc(0))];
  const manifest = validateManifestV2({ ...header, groups, assets }, scope, false, true);
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const manifestSha256 = digest(manifestBytes);
  const payload = JSON.stringify({ ...header, minProgramVersion: '1.0.0', manifestSize: manifestBytes.length, manifestSha256 });
  const signature = sign(null, Buffer.from(payload), keys.privateKey).toString('hex');
  const envelope = JSON.stringify({ keyId: 'test', payload, signature });
  const bundle = { 'version.json': Buffer.from(envelope), 'bundled-catalog.json': manifestBytes };
  for (const entry of assets) bundle[bundledObjectPath(entry)] = objects.get(entry.sha256);
  const host = { readHead: async () => envelope, readVersion: async () => envelope };
  const bundled = { envelope, manifestBytes, read: entry => objects.get(entry.sha256) };
  const { session } = await createHotfixClient({ scope, host, crypto, programVersion: '1.0.0', approvedAssets: true,
    allowBytecode: true, bundled }).start();
  t.after(() => session.close());
  return { scope, image: { session, envelope, manifestBytes, manifestSha256, crypto }, bundle };
}

function shellFor(bundle) {
  const shell = { 'index.html': Buffer.from('<script src="js/entry.js"></script>'), 'js/entry.js': Buffer.from('// 内置') };
  for (const [name, bytes] of Object.entries(bundle)) shell['client-bundle/' + name] = new Uint8Array(bytes);
  return shell;
}

for (const platform of Object.keys(targets)) {
  test(platform + ' stages the complete signed image once, navigates by native path and preserves the installed bundle', async t => {
    const original = await release(t, platform), next = await release(t, platform, 2);
    const shell = shellFor(original.bundle);
    const { home, state, mount } = await device(t, platform);
    const first = mount(shell);
    assert.equal(await first.current(original.scope), null);
    await first.activate(next.image);
    assert.equal(state.renames.length, 1);
    const { from, to, reads } = state.renames[0];
    assert.equal(basename(to), next.image.manifestSha256);
    assert.ok(to.includes('/' + scopePath(original.scope) + '/'));
    assert.deepEqual(state.requests, [join(home, to)]);
    assert.equal(await first.current(original.scope), null, 'requesting navigation alone does not prove reentry');

    const expected = { ...shell };
    for (const [name, bytes] of Object.entries(next.bundle)) expected['hotfix/' + name] = bytes;
    assert.equal(state.writes.length, Object.keys(expected).length, 'one physical file per distinct object');
    for (const [name, bytes] of Object.entries(expected)) {
      assert.ok(state.writes.includes(from + '/' + name));
      assert.ok(reads.includes(from + '/' + name), 'read back before rename: ' + name);
      assert.deepEqual(await readFile(join(home, to, name)), Buffer.from(bytes));
    }

    state.loaded = state.requests[0];
    const reloadedShell = {};
    for (const name of Object.keys(shell).reverse()) reloadedShell[name] = await readFile(join(state.loaded, name));
    const reloaded = mount(reloadedShell);
    assert.equal(await reloaded.current(original.scope), next.image.manifestSha256);
    assert.equal(await reloaded.current({ ...original.scope, channel: 'other' }), null);
    const { bundled } = reloaded;
    assert.equal(bundled.envelope, original.image.envelope);
    assert.deepEqual(Buffer.from(bundled.manifestBytes), original.image.manifestBytes);
    const oldCode = original.image.session.manifest.assets[0];
    const copy = await bundled.read(oldCode);
    copy.fill(0);
    assert.deepEqual(Buffer.from(await bundled.read(oldCode)), original.bundle[bundledObjectPath(oldCode)]);
    assert.throws(() => bundled.read(next.image.session.manifest.assets[0]), /client-bundle/);
  });

  test(platform + ' can restore an older root on a second cold start and isolates a changed shell', async t => {
    const original = await release(t, platform), next = await release(t, platform, 2);
    const shell = shellFor(original.bundle);
    const { state, installed, mount } = await device(t, platform);
    const source = mount(shell);
    const { scope } = original;
    const changed = { ...shell, 'js/entry.js': Buffer.from('// upgraded') };
    shell['js/entry.js'].fill(0);
    await source.activate(original.image);
    const [oldPath] = state.requests;
    assert.equal(await readFile(join(oldPath, 'js/entry.js'), 'utf8'), '// 内置');
    state.loaded = oldPath;
    await source.activate(next.image);
    state.loaded = state.requests[1];
    assert.equal(await source.current(scope), next.image.manifestSha256);
    assert.equal(await mount(changed).current(scope), null);
    state.loaded = installed;
    const cold = mount(shellFor(original.bundle));
    assert.equal(await cold.current(scope), null);
    const count = state.writes.length;
    await cold.activate(original.image);
    assert.equal(state.requests[2], oldPath);
    assert.equal(state.writes.length, count);
    assert.equal(state.renames.length, 2);
    await mount(changed).activate(original.image);
    assert.notEqual(state.requests[3], oldPath);
    assert.equal(await readFile(join(state.requests[3], 'js/entry.js'), 'utf8'), '// upgraded');
  });

  test(platform + ' rejects interrupted writes, damaged staged bytes and failed rename before navigation', async t => {
    const { image } = await release(t, platform);
    const { options: { filesystem }, state, home, mount } = await device(t, platform);
    const manager = mount(shellFor({}));
    const write = filesystem.writeFile, move = filesystem.rename;
    filesystem.writeFile = async options => {
      if (options.path.endsWith('.lgbc')) throw new Error('out of space');
      return write(options);
    };
    await assert.rejects(manager.activate(image), /out of space/);
    filesystem.writeFile = options => write(options.path.endsWith('.bin') ? { ...options, data: 'QQ==' } : options);
    await assert.rejects(manager.activate(image), /integrity|mismatch/i);
    filesystem.writeFile = write;
    filesystem.rename = async () => { throw new Error('power loss'); };
    await assert.rejects(manager.activate(image), /power loss/);
    assert.deepEqual([state.renames.length, state.requests.length], [0, 0]);
    const parent = dirname(dirname(join(home, state.writes[0])));
    assert.equal((await readdir(parent)).length, 0, 'only the failed stage is removed');
    filesystem.rename = move;
    await manager.activate(image);
    assert.deepEqual([state.renames.length, state.requests.length], [1, 1]);
  });

  test(platform + ' will not reuse an altered root, extra executable or missing file', async t => {
    const { image } = await release(t, platform);
    const { mount, state } = await device(t, platform);
    const manager = mount(shellFor({}));
    await manager.activate(image);
    const [root] = state.requests;
    for (const name of ['index.html', 'hotfix/version.json', 'hotfix/bundled-catalog.json',
      'hotfix/' + bundledObjectPath(image.session.manifest.assets[0])]) {
      const path = join(root, name);
      const bytes = await readFile(path);
      await writeFile(path, Buffer.alloc(bytes.length, 42));
      await assert.rejects(manager.activate(image), /integrity|mismatch/i);
      await writeFile(path, bytes);
    }
    await writeFile(join(root, 'js/untrusted.js'), 'bad');
    await assert.rejects(manager.activate(image), /unexpected|mismatch/i);
    await rm(join(root, 'js/untrusted.js'));
    await rm(join(root, 'js/entry.js'));
    await assert.rejects(manager.activate(image));
    assert.deepEqual([state.renames.length, state.requests.length], [1, 1]);
  });
}

test('only a private mobile directory and a non-conflicting installed shell can be mounted', async t => {
  const { mount, options } = await device(t, 'ios');
  const shell = shellFor({});
  for (const platform of ['web', 'desktop', 'IOS']) assert.throws(() => createCapacitorMount({ ...options, platform, shell }));
  for (const directory of [undefined, '', 'EXTERNAL', 'DOCUMENTS', '../root']) {
    assert.throws(() => createCapacitorMount({ ...options, directory, shell }));
  }
  assert.throws(() => mount({}), /index/);
  assert.throws(() => mount({ 'index.html': 'not bytes' }));
  for (const name of ['../a', 'js/../b', '/file', 'a//file', 'a%2ffile', 'a\\b', 'in?valid', 'file:/x',
    'hotfix', 'HotFix/version.json', 'INDEX.HTML', 'index.html/nested', 'JS/entry.js', 'js']) {
    assert.throws(() => mount({ ...shell, [name]: new Uint8Array() }), 'invalid shell name ' + name);
  }
  assert.throws(() => mount(shell).bundled, /client-bundle/);
});

test('checks signed metadata, scope, platform and resolved contents before exposing an image', async t => {
  const { image, scope } = await release(t, 'ios');
  const other = await release(t, 'android');
  const { state, mount } = await device(t, 'ios');
  const manager = mount(shellFor({}));
  await assert.rejects(manager.current(other.scope), /target|platform/i);
  await assert.rejects(manager.current({ ...scope, app: '../escape' }));
  await assert.rejects(manager.activate(other.image), /target|platform/i);
  const signed = JSON.parse(image.envelope);
  for (const changes of [{ manifestSha256: '../escape' }, { manifestSha256: 'a'.repeat(64) },
    { manifestBytes: other.image.manifestBytes }, { envelope: other.image.envelope },
    { envelope: JSON.stringify({ ...signed, payload: signed.payload + ' ' }) }]) {
    await assert.rejects(manager.activate({ ...image, ...changes }));
  }
  assert.equal(state.writes.length, 0);
  let released = 0;
  const session = { ...image.session, async resolve(id) {
    const handle = await image.session.resolve(id);
    return { ...handle, readBytes: async () => Buffer.alloc(handle.asset.size, 42),
      async release() { released++; await handle.release(); } };
  } };
  await assert.rejects(manager.activate({ ...image, session }), /integrity|mismatch/i);
  assert.ok(released > 0);
  assert.deepEqual([state.renames.length, state.requests.length], [0, 0]);
});

test('only accepts a canonical native destination from the private filesystem and an exact loaded path', async t => {
  const { image, scope } = await release(t, 'android');
  const { options: { filesystem }, mount, state } = await device(t, 'android');
  const manager = mount(shellFor({}));
  const getUri = filesystem.getUri;
  for (const uri of ['https://example.invalid/root', 'file://server/share', 'file:///home/../escape', 'file:///home/%2e%2e',
    'file:///foo%2fbar', 'file:///unrelated', 'file:///a?x', 'file:///a#x', 'file:///a%00b']) {
    filesystem.getUri = async () => ({ uri });
    await assert.rejects(manager.activate(image), undefined, 'unexpected destination ' + uri);
  }
  assert.equal(state.requests.length, 0);
  filesystem.getUri = getUri;
  await manager.activate(image);
  const [root] = state.requests;
  for (const path of ['/another' + root, root + '/extra', root + '.tmp', root.replace(image.manifestSha256, 'A'.repeat(64))]) {
    state.loaded = path;
    assert.equal(await manager.current(scope), null);
  }
  state.loaded = root + '/';
  assert.equal(await manager.current(scope), image.manifestSha256);
});

test('a final disk change between rename and the WebView call prevents navigation', async t => {
  const { image } = await release(t, 'ios');
  const { options: { filesystem }, mount, state, home } = await device(t, 'ios');
  const move = filesystem.rename;
  filesystem.rename = async options => {
    await move(options);
    await writeFile(join(home, options.to, 'index.html'), 'modified');
  };
  await assert.rejects(mount(shellFor({})).activate(image), /integrity|mismatch/i);
  assert.equal(state.requests.length, 0);
});

test('a session must match the signed catalog even when the release label and sequence are identical', async t => {
  const { image } = await release(t, 'ios');
  const { state, mount } = await device(t, 'ios');
  const manager = mount(shellFor({}));
  const { manifest } = image.session;
  const groups = { ...manifest.groups, optional: { ...manifest.groups.optional, policy: 'preload' } };
  const session = { ...image.session, manifest: validateManifestV2({ ...manifest, groups }, manifest, false, true) };
  await assert.rejects(manager.activate({ ...image, session }), /mismatch/);
  assert.equal(state.writes.length, 0);
  assert.equal(state.requests.length, 0);
});

test('a rejected navigation retains the complete immutable root and the previous loaded path', async t => {
  const { image, scope } = await release(t, 'android');
  const { state, mount, options: { webView } } = await device(t, 'android');
  const manager = mount(shellFor({}));
  const navigate = webView.setServerBasePath;
  webView.setServerBasePath = async () => { throw new Error('navigation rejected'); };
  await assert.rejects(manager.activate(image), /navigation rejected/);
  assert.equal(await manager.current(scope), null);
  webView.setServerBasePath = navigate;
  await manager.activate(image);
  assert.deepEqual([state.renames.length, state.requests.length], [1, 1]);
});

test('supports Capacitor Library and the private non-synced Library directory', async t => {
  const { image, scope } = await release(t, 'ios');
  for (const directory of ['LIBRARY', 'LIBRARY_NO_CLOUD']) {
    const { options, state } = await device(t, 'ios', directory);
    const manager = createCapacitorMount({ ...options, directory, shell: shellFor({}) });
    await manager.activate(image);
    state.loaded = state.requests[0];
    assert.equal(await manager.current(scope), image.manifestSha256);
  }
});

test('mobile recovery rejects a restore request that does not match the signed installed bundle', async t => {
  const original = await release(t, 'ios'), next = await release(t, 'ios', 2);
  const { state, mount } = await device(t, 'ios');
  const shell = shellFor(original.bundle);
  const restore = { ...next.image, restoreInstalled: true };
  await assert.rejects(mount(shell).activate(restore), /installed/i);
  await assert.rejects(mount({ ...shell, 'client-bundle/version.json': next.bundle['version.json'] })
    .activate(restore), /installed/i);
  const signed = JSON.parse(original.image.envelope);
  await assert.rejects(mount(shell).activate({ ...original.image, restoreInstalled: true,
    envelope: JSON.stringify({ ...signed, signature: '0'.repeat(128) }) }), /signature|签名/i);
  assert.equal(state.writes.length, 0);
  assert.equal(state.requests.length, 0);
});

test('mobile recovery retains bundled optional files and distinguishes the installed root from a full image', async t => {
  const { scope, image, bundle } = await release(t, 'android');
  const { state, mount } = await device(t, 'android');
  const manager = mount(shellFor(bundle));
  await manager.activate(image);
  await manager.activate({ ...image, restoreInstalled: true });
  const [full, installed] = state.requests;
  assert.notEqual(full, installed);
  state.loaded = installed;
  assert.equal(await manager.current(scope), image.manifestSha256);
  const extra = bundledObjectPath(image.session.manifest.assets.find(a => a.id === 'extra/path'));
  assert.deepEqual(await readFile(join(installed, 'hotfix', extra)), bundle[extra]);
  state.loaded = join(dirname(installed), 'a'.repeat(64));
  assert.equal(await manager.current(scope), null);
});

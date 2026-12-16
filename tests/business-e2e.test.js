import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import 'fake-indexeddb/auto';
import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
import { createWebBusinessHost } from '@lumiogames/update-kit/hotfix/browser';
import { createDesktopHotfixHost, readDesktopBundle } from '@lumiogames/update-kit/hotfix/desktop';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import { versionPath } from '@lumiogames/update-kit/hotfix/protocol';
import { defaults, scope, withBusinessReleases } from '../examples/business/releases.mjs';
import { firstFrame } from '../examples/business/inspect.mjs';
import { device } from './support/business-device.js';
import { wechatDevice } from './support/business-wechat.js';

async function application(t, demo, target) {
  const desktop = target === 'pc-direct';
  const platform = target === 'ios-app-store' ? 'ios' : 'android';
  const phone = desktop ? undefined : await device(t, platform);
  const crypto = createWebCrypto(demo.keys);
  const baseUrl = demo.base(platform === 'ios' ? 'cn' : 'global');
  const shell = { 'index.html': Buffer.from('<!doctype html><script src="shell.js"></script>'),
    'shell.js': Buffer.from('/* installed shell */'), ...await demo.installed(target) };
  async function start({ offline = false } = {}) {
    if (phone) phone.state.loaded = phone.installed;
    const attempts = [];
    let frame;
    let recovery;
    for (let navigation = 0; navigation < 4; navigation++) {
      const mount = phone?.mount(shell);
      const bundled = mount ? mount.bundled : await readDesktopBundle(demo.bundle(target));
      const host = desktop ? createDesktopHotfixHost({ root: join(demo.root, 'pc'), baseUrl, crypto })
        : createWebBusinessHost({ baseUrl, databaseName: demo.root, singleRuntime: true });
      const game = await startBusiness({
        host, scope: scope(target), crypto, bundled, defaults, programVersion: '1.0.0',
        allowBytecode: true, approvedAssets: true, mount, offline,
        async boot(context) {
          attempts.push(context.session.manifest.sequence);
          frame = await firstFrame(context, crypto);
        },
      });
      recovery ??= game.recovery;
      if (game.status === 'reloading') {
        const path = phone.state.requests.at(-1);
        assert.ok(path.endsWith('/' + game.manifestSha256));
        assert.equal(await readFile(join(path, 'index.html'), 'utf8'), shell['index.html'].toString());
        const bytes = await readFile(join(path, 'hotfix/bundled-catalog.json'));
        assert.equal(await crypto.digest(bytes), game.manifestSha256);
        phone.state.loaded = path;
        continue;
      }
      assert.equal(game.status, 'ready');
      await game.session.close();
      return { frame, recovery, attempts };
    }
    assert.fail('native root entered a reload loop');
  }
  return { start, phone };
}

async function expectRejected(path, alter, start, expected) {
  const original = await readFile(path);
  try {
    await writeFile(path, alter(Buffer.from(original)));
    await assert.rejects(start, expected);
  } finally { await writeFile(path, original); }
}

test('one signed build on two local regions upgrades business logic and content, quarantines a fault and rolls back', async t => {
  await withBusinessReleases(async demo => {
    const wx = await wechatDevice(t, demo);
    const devices = new Map([['wechat', wx]]);
    for (const target of ['pc-direct', 'ios-app-store', 'google-play']) {
      devices.set(target, await application(t, demo, target));
    }
    const good = new Map();
    await assert.rejects(() => wx.start({ allowed: false }), /bytecode|authorized|授权/i);
    for (const [candidate, sequence, total] of [[1, 1, 12], [2, 2, 14], [3, 3, 19], [4, 3, 19], [5, 5, 12]]) {
      if (candidate !== 1) await demo.publish(candidate);
      const manifest = await demo.manifest('wechat', candidate);
      const code = manifest.assets.find(a => a.kind === 'bytecode');
      if (candidate === 2) {
        const [cn] = demo.mirrors;
        await t.test('strict WeChat sandbox rejects signature, catalog and downloaded program corruption before execution', async () => {
          await expectRejected(join(cn, versionPath(scope('wechat'))), bytes =>
            JSON.stringify({ ...JSON.parse(bytes), signature: '0'.repeat(128) }), wx.start, /签名|signature/i);
          const envelope = JSON.parse(await readFile(join(cn, versionPath(scope('wechat'))), 'utf8'));
          const { manifestSha256 } = JSON.parse(envelope.payload);
          const corrupt = bytes => { bytes[0] ^= 1; return bytes; };
          await expectRejected(join(cn, 'manifests', manifestSha256 + '.json'), corrupt, wx.start, /SHA-256|integrity/i);
          await expectRejected(join(cn, 'objects', code.sha256), corrupt, wx.start, /SHA-256|integrity/i);
          assert.equal((await wx.start({ offline: true })).frame.sequence, 1);
        });
      }
      for (const [target, client] of devices) {
        await t.test(target + ' candidate ' + candidate + ' → ' + sequence, async () => {
          demo.requests.length = 0;
          if (candidate === 4 && target === 'pc-direct') {
            const file = fileURLToPath(new URL('./support/business-crash.mjs', import.meta.url));
            await assert.rejects(promisify(execFile)(process.execPath,
              [file, demo.root, demo.bundle(target), demo.base('global')]), error => error.code === 71);
            demo.requests.length = 0;
          }
          const { frame, recovery, attempts } = await client.start();
          assert.equal(frame.sequence, sequence);
          assert.equal(frame.result, total);
          assert.deepEqual(frame.commands, [1, 1, 0, 0, 1, 2, 2, total, 4, 8]);
          assert.deepEqual(frame.tuning, { shop: { price: sequence === 3 ? 5 : 4, currency: 'coin' },
            tabs: [1, 3], event: { enabled: true } });
          assert.deepEqual(frame.file, [0, 255, sequence === 3 ? 9 : 7]);
          const catalog = await demo.manifest(target, sequence);
          for (const [id, field] of [['image/customer', 'picture'], ['audio/greeting', 'audio']]) {
            assert.equal(frame[field], catalog.assets.find(a => a.id === id).sha256);
          }
          if (candidate === 1 || candidate === 5) assert.deepEqual(demo.downloads(), []);
          if (candidate === 2) {
            assert.deepEqual(demo.downloads(), [code.sha256], 'only the program changed');
            assert.deepEqual(frame.tuning, good.get(target).tuning);
            assert.notEqual(frame.result, good.get(target).result);
          }
          if (candidate === 3) {
            assert.notEqual(frame.picture, good.get(target).picture);
            assert.notEqual(frame.audio, good.get(target).audio);
            assert.notDeepEqual(frame.file, good.get(target).file);
            const prior = await demo.manifest(target, 2);
            const hashes = new Set(prior.assets.map(a => a.sha256));
            assert.deepEqual(demo.downloads().sort(), catalog.assets.map(a => a.sha256).filter(h => !hashes.has(h)).sort());
          }
          if (candidate === 4) {
            assert.ok(recovery);
            assert.deepEqual(attempts, target === 'pc-direct' ? [3] : [4, 3]);
            assert.deepEqual(frame, good.get(target));
            demo.requests.length = 0;
            const next = await client.start();
            assert.deepEqual(next.attempts, [3], 'the quarantined candidate was retried');
            assert.deepEqual(demo.downloads(), []);
          }
          if (candidate !== 4) good.set(target, frame);
          demo.requests.length = 0;
          assert.deepEqual((await client.start({ offline: true })).frame, frame);
          assert.equal(demo.requests.length, 0, 'offline recovery performed I/O to the CDN');
        });
      }
    }
    assert.equal(wx.storage.get('game.save'), 'untouched');
    assert.ok(wx.writes.length > 0);
    assert.ok(!wx.writes.some(file => /\.[cm]?js(?:$|\.)/i.test(file)));
    for (const { phone } of devices.values()) {
      if (phone) assert.ok(phone.state.renames.length >= 4);
    }
  });
});

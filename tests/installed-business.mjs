// Run after npm run packaging. The consumer imports only the public exports from the actual tarball.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fixtureRelease } from '../examples/fixtures.mjs';

const pkg = JSON.parse(await readFile('packaging/package.json', 'utf8'));
const tarball = resolve('lumiogames-update-kit-' + pkg.version + '.tgz');
const root = await mkdtemp(join(tmpdir(), 'lg-installed-'));
const installed = join(root, 'node_modules', pkg.name);
const execute = promisify(execFile);
const run = (program, args, env = process.env) => execute(program, args, { cwd: root, env });
const cli = (...args) => run(process.execPath, [join(installed, pkg.bin['game-update']), ...args], {
  PATH: process.env.PATH, TMPDIR: root, UPDATE_KIT_SIGNING_KEY_FILE: join(root, 'test.pem'),
});

try {
  await writeFile(join(root, 'package.json'), '{"private":true,"type":"module"}');
  const args = ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', tarball];
  if (process.env.npm_execpath) await run(process.execPath, [process.env.npm_execpath, ...args]);
  else await run('npm', args);
  const actual = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  assert.equal(actual.version, pkg.version);
  assert.deepEqual(actual.exports, pkg.exports);
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.equal(JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8')).version, version);
  }
  assert.match((await cli('--help')).stdout, /targets\.json/);

  // Use the first source and release blocks in the distributed guide, without running shell text from documentation.
  const guide = await readFile(join(installed, 'docs/business.md'), 'utf8');
  const block = language => guide.split('```' + language + '\n')[1].split('\n```')[0];
  const config = JSON.parse(block('json'));
  const { bytes } = await fixtureRelease(root, { app: config.app, channel: config.channel, target: 'web', abi: config.abi }, 1);
  const input = join(root, 'source-1');
  await writeFile(join(input, 'frame.ts'), block('ts'));
  await writeFile(join(input, 'tuning.json'), '{"shop":{"price":4}}');
  await writeFile(join(input, 'customer.png'), bytes.get('image/customer'));
  await writeFile(join(input, 'level.mapdata'), Uint8Array.of(0, 255, 7));
  await writeFile(join(input, 'business.json'), JSON.stringify(config));
  await cli('keygen', '--key-id', config.keyId, '--private', 'test.pem', '--public', 'trusted.json');
  await cli('pack', '--config', 'source-1/business.json', '--out', 'day1');
  const publish = dir => cli('publish', '--from', dir, '--keys', 'trusted.json', '--mirror', 'cn', '--mirror', 'global');
  await publish('day1');
  await cli('rollback', '--from', 'day1', '--sequence', '3', '--out', 'revert3');
  await publish('revert3');
  for (const target of config.targets) {
    const path = join('channels', config.app, target, config.channel, String(config.abi), 'version.json');
    const probe = await readFile(join(root, 'cn', path));
    assert.deepEqual(probe, await readFile(join(root, 'global', path)));
    assert.equal(JSON.parse(JSON.parse(probe).payload).sequence, 3);
  }

  await writeFile(join(root, 'verify.mjs'), `
    import assert from 'node:assert/strict';
    import { readFile } from 'node:fs/promises';
    import { fileURLToPath } from 'node:url';
    import { join } from 'node:path';
    import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
    import { createDesktopHotfixHost, readDesktopBundle } from '@lumiogames/update-kit/hotfix/desktop';
    import { createWebCrypto } from '@lumiogames/update-kit/protocol';
    const pkg = JSON.parse(await readFile('node_modules/@lumiogames/update-kit/package.json', 'utf8'));
    for (const key of Object.keys(pkg.exports)) {
      const name = pkg.name + key.slice(1);
      const entry = fileURLToPath(import.meta.resolve(name));
      assert.equal(entry, join(process.cwd(), 'node_modules', pkg.name, pkg.exports[key].default));
      await import(name);
    }
    const crypto = createWebCrypto(JSON.parse(await readFile('trusted.json', 'utf8')));
    const host = createDesktopHotfixHost({ root: join(process.cwd(), 'data'), crypto,
      baseUrl: 'https://example.invalid/market', fetch() { assert.fail('unexpected network call'); } });
    const game = await startBusiness({
      host, crypto, bundled: await readDesktopBundle('revert3/pc-direct/client-bundle'), offline: true,
      scope: { app: 'market', channel: 'test', abi: 2, target: 'pc-direct' }, programVersion: '1.0.0',
      allowBytecode: true, approvedAssets: true, defaults: { 'config/tuning': { shop: { price: 1 } } },
      boot({ vm }) { assert.equal(vm.frame({ orders: 3 }).result, 14); },
    });
    assert.equal(game.status, 'ready');
    assert.equal(game.session.manifest.sequence, 3);
    await game.session.close();
  `);
  await run(process.execPath, ['verify.mjs']);
  console.log(pkg.name, pkg.version, Object.keys(pkg.exports).length, 'exports, guide CLI,',
    config.targets.length, 'targets, two mirrors, rollback 3 and installed VM OK');
} finally {
  await rm(root, { recursive: true, force: true });
}

import assert from 'node:assert/strict';
import { exec } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';

test('单独复制 packaging 后可离线打包，制品包含公开入口和接入指南', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'lghotfix-packaging-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const standalone = join(scratch, 'plugin');
  await cp(new URL('../packaging/', import.meta.url), standalone, {
    recursive: true,
    filter: path => basename(path) !== 'node_modules' && !path.endsWith('.tgz'),
  });

  const { stdout } = await promisify(exec)('npm pack --offline --json', {
    cwd: standalone,
    env: { ...process.env, npm_config_cache: join(scratch, 'npm-cache') },
  });
  const [archive] = JSON.parse(stdout);
  assert.equal(archive.name, '@lumiogames/update-kit');
  assert.equal((await stat(join(standalone, archive.filename))).size, archive.size);
  const files = new Set(archive.files.map(file => file.path));
  const pkg = JSON.parse(await readFile(join(standalone, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'Apache-2.0');
  assert.deepEqual(
    await readFile(join(standalone, 'LICENSE')),
    await readFile(new URL('../LICENSE', import.meta.url)),
  );

  const allowedTopLevel = new Set([
    'package.json', 'LICENSE', 'README.md', 'INSTALL.md', 'AGENTS.md', 'docs', 'bin', 'engine',
    'src', 'types', 'types.d.ts', 'tsconfig.hotfix.json',
  ]);
  for (const file of files) {
    assert.ok(allowedTopLevel.has(file.split('/')[0]), '制品包含额外文件 ' + file);
  }
  for (const file of ['LICENSE', 'README.md', 'INSTALL.md', 'AGENTS.md', 'docs/web.md',
    'docs/whole-release.md', 'docs/deployment.md', 'docs/business.md', 'docs/laoba-migration.md', 'engine/hotfix/client.ts', 'tsconfig.hotfix.json']) {
    assert.ok(files.has(file), '制品缺少 ' + file);
  }
  for (const name of ['.', './assets', './browser', './mini', './program', './protocol',
    './portable-crypto', './hotfix', './hotfix/browser', './hotfix/protocol', './hotfix/business', './hotfix/vm',
    './hotfix/desktop', './hotfix/wechat', './hotfix/capacitor']) {
    const entry = pkg.exports[name];
    assert.ok(entry, '缺少公开导入路径 ' + name);
    assert.ok(files.has(entry.default.slice(2)), '制品缺少运行时入口 ' + name);
    assert.ok(files.has(entry.types.slice(2)), '制品缺少类型声明 ' + name);
  }
  assert.ok(files.has(pkg.bin['game-update'].slice(2)), '制品缺少 game-update 命令');
});

// 使用真实 CLI、Vite 动态入口、HTTP、IndexedDB 和两个浏览器页面验证启动契约。
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { build } from 'vite';

const exec = promisify(execFile);
const plugin = fileURLToPath(new URL('../../packaging/', import.meta.url));
const cli = join(plugin, 'bin', 'game-update.js');
const example = fileURLToPath(new URL('../../examples/web/', import.meta.url));
const scratch = await mkdtemp(join(await realpath(tmpdir()), 'lghotfix-v2-web-'));
const cdn = join(scratch, 'origin');
const game = join(scratch, 'game');
const publicKey = join(scratch, 'public.json');
const privateKey = join(scratch, 'signing.pem');
const site = new Map();
const requests = new Map();
let activeProgram = 'A';
const catalogA = '/program/A/client-bundle/bundled-catalog.json';
let catalogReads = 0;
let failObject;
let corruptObject;
let browser;
let server;

async function command(...args) {
  return exec(process.execPath, [cli, ...args], {
    env: { ...process.env, UPDATE_KIT_SIGNING_KEY_FILE: privateKey },
  });
}

function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function pack(label, abi, sequence, programVersion) {
  const source = join(scratch, 'source-' + label);
  await mkdir(source);
  const files = [
    ['shell/title', 'shell', '加载游戏'],
    ['config', 'boot', 'config-' + label],
    ['first/city', 'first', 'city-' + label],
    ['chapter/map', 'chapter', 'map-' + label],
    ['voice/jp', 'voice', 'voice-' + label],
  ];
  const assets = [];
  for (const [id, group, value] of files) {
    const file = id.replaceAll('/', '-') + '.txt';
    await writeFile(join(source, file), value);
    assets.push({ id, group, file, type: 'text/plain', ext: 'txt', kind: 'data',
      deps: id === 'chapter/map' ? ['config'] : [] });
  }
  const config = { format: 2, app: 'browser-game', target: 'web', channel: 'test', abi, sequence,
    release: label, minProgramVersion: programVersion, keyId: 'browser-test', assets,
    groups: {
      shell: { policy: 'required', bundled: true },
      boot: { policy: 'required' }, first: { policy: 'required' },
      chapter: { policy: 'preload', order: 1 }, voice: { policy: 'on-demand' },
    } };
  const output = join(scratch, 'release-' + label);
  await writeFile(join(source, 'release.json'), JSON.stringify(config));
  await command('pack', '--config', join(source, 'release.json'), '--out', output);
  return output;
}

async function publish(output) {
  await command('publish', '--from', join(output, 'cdn-release'), '--keys', publicKey, '--mirror', cdn);
}

async function program(id, abi, version, release, keys) {
  const output = join(scratch, 'site-' + id);
  const rootUrl = '/program/' + id + '/';
  await build({ configFile: false, root: game, base: rootUrl, logLevel: 'silent',
    define: { __PROGRAM__: JSON.stringify({ build: id, abi, version, keys }) },
    build: { outDir: output, emptyOutDir: true } });
  await cp(join(release, 'client-bundle'), join(output, 'client-bundle'), { recursive: true });
  async function collect(relative) {
    for (const entry of await readdir(join(output, relative), { withFileTypes: true })) {
      const path = (relative ? relative + '/' : '') + entry.name;
      if (entry.isDirectory()) await collect(path);
      else site.set(rootUrl + path, await readFile(join(output, path)));
    }
  }
  await collect('');
  const chunks = [...site.keys()].filter(path => path.startsWith(rootUrl) && path.endsWith('.js'));
  assert.ok(chunks.length >= 2, '网页构建应生成独立的业务分块');
}

function serve(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname;
  function send(code, type, bytes) {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(bytes);
  }
  if (path === '/') return send(200, 'text/html; charset=utf-8', site.get('/program/' + activeProgram + '/index.html'));
  if (path === catalogA && ++catalogReads === 1) {
    const torn = Buffer.from(site.get(path));
    torn[0] ^= 1;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400, immutable' });
    return res.end(torn);
  }
  if (site.has(path)) {
    const mime = { '.js': 'text/javascript', '.json': 'application/json', '.html': 'text/html' };
    return send(200, mime[extname(path)] ?? 'application/octet-stream', site.get(path));
  }
  const route = /^\/cdn\/(channels\/browser-game\/web\/test\/\d+\/version\.json|objects\/[a-f0-9]{64}|manifests\/[a-f0-9]{64}\.json)$/.exec(path);
  if (!route) return send(404, 'text/plain', 'missing');
  const key = route[1];
  requests.set(key, (requests.get(key) ?? 0) + 1);
  if (key === failObject) {
    failObject = undefined;
    return send(503, 'text/plain', '暂时无法下载');
  }
  if (key === corruptObject) {
    corruptObject = undefined;
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400, immutable' });
    return res.end('config-XX');
  }
  return readFile(join(cdn, key)).then(bytes => send(200, key.endsWith('.json') ? 'application/json' : 'application/octet-stream', bytes),
    () => send(404, 'text/plain', 'missing'));
}

async function waitText(page, selector, value) {
  await page.waitForFunction(([selector, value]) => document.querySelector(selector)?.textContent === value,
    [selector, value], { timeout: 10000 });
}

try {
  await cp(example, game, { recursive: true });
  const packages = join(game, 'node_modules', '@lumiogames');
  await mkdir(packages, { recursive: true });
  await symlink(plugin, join(packages, 'update-kit'),
    process.platform === 'win32' ? 'junction' : 'dir');
  await command('keygen', '--private', privateKey, '--public', publicKey, '--key-id', 'browser-test');
  const keys = JSON.parse(await readFile(publicKey, 'utf8'));
  const baseA = await pack('A1', 1, 1, '1.0.0');
  const patchA = await pack('A2', 1, 2, '1.0.0');
  const baseB = await pack('B1', 2, 1, '2.0.0');
  await program('A', 1, '1.0.0', baseA, keys);
  await program('B', 2, '2.0.0', baseB, keys);
  await publish(patchA);

  failObject = 'objects/' + sha('config-A2');
  corruptObject = failObject;
  server = createServer(serve);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true,
    ...(process.env.UPDATE_KIT_CHROME ? { executablePath: process.env.UPDATE_KIT_CHROME } : {}) });
  const context = await browser.newContext();
  const a = await context.newPage();
  const errors = [];
  context.on('weberror', error => errors.push(error.error().message));
  await a.goto(origin);
  await a.locator('#retry').waitFor({ state: 'visible', timeout: 10000 });
  assert.match(await a.locator('#status').textContent(), /Manifest SHA-256/);
  assert.equal(catalogReads, 1);
  assert.equal(requests.size, 0);
  await a.locator('#retry').click();
  await a.locator('#retry').waitFor({ state: 'visible', timeout: 10000 });
  assert.equal(await a.locator('#chapter').isDisabled(), true);
  assert.equal(catalogReads, 2, '点击重试应重新取得损坏的首包清单');
  assert.match(await a.locator('#status').textContent(), /503/);
  assert.equal(requests.get('objects/' + sha('config-A2')), 1);
  await a.locator('#retry').click();
  await a.waitForFunction(() => document.querySelector('#status')?.textContent.includes('SHA-256'));
  assert.equal(await a.locator('#chapter').isDisabled(), true);
  await a.locator('#retry').click();
  await waitText(a, '#status', 'A/config-A2/2');
  assert.equal(await a.locator('#progress').getAttribute('data-seen'), 'true');
  await a.locator('#chapter').click();
  await waitText(a, '#asset', 'map-A2');
  assert.equal(requests.get('objects/' + sha('map-A2')), 1);
  assert.equal(requests.has('objects/' + sha('voice-A2')), false);
  assert.equal(requests.has('objects/' + sha('加载游戏')), false);
  assert.equal(requests.get('objects/' + sha('config-A2')), 3);
  assert.ok(requests.has('objects/' + sha('city-A2')), '第二个 required 分组必须就绪');

  const countManifests = () => [...requests].reduce((n, [key, count]) => n + (key.startsWith('manifests/') ? count : 0), 0);
  const firstCount = countManifests();
  const same = await context.newPage();
  await same.goto(origin);
  await waitText(same, '#status', 'A/config-A2/2');
  assert.equal(countManifests(), firstCount);
  await same.close();

  await publish(baseB);
  activeProgram = 'B';
  const b = await context.newPage();
  await b.goto(origin);
  await waitText(b, '#status', 'B/config-B1/1');
  await a.locator('#voice').click();
  await waitText(a, '#asset', 'voice-A2');
  await b.locator('#voice').click();
  await waitText(b, '#asset', 'voice-B1');
  assert.equal(await a.locator('#status').textContent(), 'A/config-A2/2');
  assert.deepEqual(errors, []);
  console.log('hotfix Web OK: Vite 分块、点击重试、全部启动分组、缓存探针、双页面锁版及延迟资源');
} finally {
  await browser?.close();
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await rm(scratch, { recursive: true, force: true });
}

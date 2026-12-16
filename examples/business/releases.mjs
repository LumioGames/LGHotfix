// 一套本地发行用于 Web、桌面、Capacitor 和微信。临时签名密钥不会发送给客户端。
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { fixtureRelease } from '../fixtures.mjs';

export const targets = ['web', 'lumio', 'ios-app-store', 'google-play', 'pc-direct', 'wechat'];
export const scope = target => ({ app: 'market', target, channel: 'test', abi: 2 });
export const defaults = { 'config/tuning': { shop: { price: 1, currency: 'coin' }, tabs: [1] } };
const cli = fileURLToPath(new URL('../../packaging/bin/game-update.js', import.meta.url));
const invoke = promisify(execFile);
const json = file => readFile(file, 'utf8').then(JSON.parse);
const asset = (id, file, type, ext) => ({ id, file, type, ext, group: 'boot', deps: [] });

export async function businessEdition(root, sequence) {
  const dir = join(root, 'input-' + sequence);
  await mkdir(dir);
  const changed = sequence >= 3;
  const fixture = await fixtureRelease(dir, scope('web'), changed ? 2 : 1);
  const source = await json(fixture.config);
  // 复用现有示例的真实 PNG、WAV、字模与文案。共享 palette 不随升级变化。
  const assets = source.assets.map(({ id, file, type }) => asset(id, file, type, file.split('.').at(-1)));
  const sourceDir = join(dir, 'source-' + (changed ? 2 : 1));
  let program = await readFile(new URL('./frame.ts', import.meta.url), 'utf8');
  if (sequence === 1) program = program.replace('coins + 2', 'coins + 0');
  if (sequence === 3) program = program.replace('coins + 2', 'coins + 4');
  if (sequence === 4) program = program.replace('coins + 2', 'coins / (orders - 3)');
  await writeFile(join(sourceDir, 'frame.ts'), program);
  const price = changed ? 5 : 4;
  await writeFile(join(sourceDir, 'tuning.json'), JSON.stringify({ shop: { price }, tabs: [1, 3], event: { enabled: true } }));
  await writeFile(join(sourceDir, 'custom.mapdata'), Uint8Array.of(0, 255, changed ? 9 : 7));
  assets.push(asset('config/tuning', 'tuning.json', 'application/json', 'json'));
  assets.push(asset('level/custom', 'custom.mapdata', 'application/octet-stream', 'bin'));
  assets.push({ ...asset('logic/frame', 'frame.ts', 'application/vnd.lumio.lgbc', 'lgbc'),
    kind: 'bytecode', deps: ['config/tuning', 'image/customer'] });
  await writeFile(fixture.config, JSON.stringify({
    format: 2, app: 'market', channel: 'test', abi: 2, targets, keyId: 'qa', sequence,
    release: 'business-' + sequence, minProgramVersion: '1.0.0', allowBytecode: true,
    groups: { boot: { policy: 'required', bundled: true } }, assets,
  }, null, 2));
  return fixture.config;
}

export async function withBusinessReleases(run) {
  return withLocalReleases('market', async ({ root, pack, command, output }) => {
    for (const n of [1, 2, 3, 4]) await pack(n, await businessEdition(root, n));
    await command('rollback', '--from', output(1), '--sequence', '5', '--out', output(5));
  }, run);
}

export async function withLocalReleases(app, prepare, run) {
  if (!/^[a-z][a-z0-9-]*$/.test(app)) throw new Error('Invalid fixture application');
  const root = await mkdtemp(join(tmpdir(), 'lg-business-'));
  const key = join(root, 'qa.pem');
  const keys = join(root, 'public.json');
  const command = (...args) => invoke(process.execPath, [cli, ...args], {
    cwd: root, env: { PATH: process.env.PATH, TMPDIR: tmpdir(), UPDATE_KIT_SIGNING_KEY_FILE: key },
  });
  const output = sequence => join(root, 'release-' + sequence);
  const pack = (sequence, config) => command('pack', '--config', config, '--out', output(sequence));
  const bundle = (target, sequence = 1) => join(output(sequence), target, 'client-bundle');
  const manifest = (target, sequence) => json(join(bundle(target, sequence), 'bundled-catalog.json'));
  const mirrors = ['cn', 'global'].map(region => join(root, region, app));
  const requests = [];
  // 严格限定四类公开 URL，测试签名材料、私有镜像锁和配置均不可访问。
  const routes = new RegExp('^/(cn|global)/' + app + '/(objects/[0-9a-f]{64}|manifests/[0-9a-f]{64}[.]json|' +
    '(?:channels|releases)/' + app + '/[a-z-]+/test/2/(?:version|[0-9]+)[.]json)$');
  const server = createServer(async (req, res) => {
    if (app === 'market') res.setHeader('Access-Control-Allow-Origin', '*');
    else if (req.headers.origin || req.headers['sec-fetch-site']) return res.writeHead(403).end();
    res.setHeader('Cache-Control', 'no-store');
    const match = routes.exec(req.url);
    if (req.method !== 'GET' || !match) return res.writeHead(404).end();
    requests.push({ region: match[1], path: match[2] });
    try {
      const bytes = await readFile(join(root, match[1], app, match[2]));
      res.writeHead(200, { 'Content-Type': match[2].endsWith('.json') ? 'application/json' : 'application/octet-stream' });
      res.end(bytes);
    } catch (error) {
      res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
    }
  });
  try {
    await command('keygen', '--private', key, '--public', keys, '--key-id', 'qa');
    await prepare({ root, pack, command, output });
    const publish = sequence => command('publish', '--from', output(sequence), '--keys', keys,
      ...mirrors.flatMap(mirror => ['--mirror', mirror]));
    await publish(1);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = region => 'http://127.0.0.1:' + server.address().port + '/' + region + '/' + app + '/';
    const downloads = () => requests.filter(r => r.path.startsWith('objects/')).map(r => r.path.slice(8));
    const installed = async target => {
      const files = {};
      const dir = bundle(target);
      for (const file of await readdir(dir, { recursive: true, withFileTypes: true })) {
        if (!file.isFile()) continue;
        const path = join(file.parentPath, file.name);
        files['client-bundle/' + path.slice(dir.length + 1).replaceAll('\\', '/')] = new Uint8Array(await readFile(path));
      }
      return files;
    };
    await run({ root, keys: await json(keys), publish, base, mirrors, requests, downloads, bundle, manifest, installed });
  } finally {
    if (server.listening) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await rm(root, { recursive: true, force: true });
  }
}

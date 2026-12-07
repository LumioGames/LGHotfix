// 制作临时签名制品和网页构建，退出时统一回收。
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'vite';

const exec = promisify(execFile);
const plugin = fileURLToPath(new URL('../', import.meta.resolve('@lumiogames/update-kit')));
const example = new URL('./web/', import.meta.url);

export async function withWebExample(run) {
  const scratch = await mkdtemp(join(await realpath(tmpdir()), 'lghotfix-v2-web-'));
  const cdn = join(scratch, 'origin');
  const game = join(scratch, 'game');
  const publicKey = join(scratch, 'public.json');
  const privateKey = join(scratch, 'signing.pem');
  const site = new Map();

  function command(...args) {
    return exec(process.execPath, [join(plugin, 'bin', 'game-update.js'), ...args], {
      env: { ...process.env, UPDATE_KIT_SIGNING_KEY_FILE: privateKey },
    });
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

  async function buildProgram(id, abi, version, release) {
    const keys = JSON.parse(await readFile(publicKey, 'utf8'));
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
  }

  // 网页构建按文件表提供，CDN 只接受公开的资源路径。
  async function serve(path, res, program) {
    if (path === '/') path = '/program/' + program + '/index.html';
    let bytes = site.get(path);
    if (bytes === undefined) {
      const remote = /^\/cdn\/(channels\/browser-game\/web\/test\/\d+\/version\.json|objects\/[a-f0-9]{64}|manifests\/[a-f0-9]{64}\.json)$/.exec(path);
      if (!remote) { res.writeHead(404).end(); return; }
      try { bytes = await readFile(join(cdn, remote[1])); }
      catch (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 500).end(); return; }
    }
    const mime = { '.js': 'text/javascript', '.json': 'application/json', '.html': 'text/html; charset=utf-8' };
    res.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(bytes);
  }

  try {
    await cp(example, game, { recursive: true });
    const packages = join(game, 'node_modules', '@lumiogames');
    await mkdir(packages, { recursive: true });
    await symlink(plugin, join(packages, 'update-kit'), process.platform === 'win32' ? 'junction' : 'dir');
    await command('keygen', '--private', privateKey, '--public', publicKey, '--key-id', 'browser-test');
    await run({ pack, publish, buildProgram, site, serve });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

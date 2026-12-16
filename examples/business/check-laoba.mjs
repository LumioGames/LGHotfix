// 可选的本地兼容性检查。只读白名单中的数据，不导入游戏代码或使用游戏签名材料。
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
import { createDesktopHotfixHost, readDesktopBundle } from '@lumiogames/update-kit/hotfix/desktop';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import { readAsset } from './inspect.mjs';
import { targets, withLocalReleases } from './releases.mjs';

if (!process.argv[2]) throw new Error('请提供 LaobaJianbing 工程目录');
const game = await realpath(process.argv[2]);
const source = 'Client/app/src/';
const app = 'laoba-jianbing';
const defaults = {};
async function checked(path) {
  const file = join(game, path);
  if (file !== await realpath(file)) throw new Error('不读取链接文件 ' + path);
  return file;
}
async function read(path) { return readFile(await checked(path)); }

async function prepare({ root, pack }) {
  const input = join(root, 'input');
  const assets = [];
  async function add(id, bytes, group = 'boot', deps = [], audio = false) {
    const ext = audio ? 'mp3' : 'json';
    const type = audio ? 'audio/mpeg' : 'application/json';
    const file = id + '.' + ext;
    assets.push({ id, group, deps, type, ext, file });
    await mkdir(dirname(join(input, file)), { recursive: true });
    await writeFile(join(input, file), bytes);
  }
  for (const table of ['tuning', 'economy', 'customers', 'orders', 'community', 'text-zh-CN', 'text-en']) {
    const id = 'config/' + table;
    const bytes = await read('Config/' + table + '.json');
    defaults[id] = JSON.parse(bytes);
    const deps = table === 'orders' ? ['config/customers'] : table.startsWith('text-') ? ['font/pixel-font-data'] : [];
    await add(id, bytes, 'boot', deps);
  }
  for (const [name, symbol, id, group] of [['pixel-font-data', 'PIXEL_FONT', 'font/pixel-font-data', 'boot'],
    ['voice-clips', 'VOICE_CLIPS', 'audio/voice-clips', 'audio-core']]) {
    const text = (await read(source + 'generated/' + name + '.ts')).toString();
    const declaration = text.indexOf('export const ' + symbol);
    assert.ok(declaration >= 0);
    // 只接受可解析的 JSON 字面量，生成格式改变时直接报告。
    const start = text.indexOf('{', text.indexOf('=', declaration));
    const value = JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));
    await add(id, JSON.stringify(value), group);
  }
  await add('audio/kb', await read(source + 'assets/kb-orig.mp3'), 'audio-core', [], true);
  for (const [name, group] of [['sfx', 'audio-core'], ['vo', 'audio-drama'], ['vo-new', 'audio-voices-new']]) {
    const dir = source + 'assets/' + name;
    for (const file of (await readdir(await checked(dir))).sort()) {
      if (!file.endsWith('.mp3')) continue;
      assert.match(file, /^[a-z0-9_.-]+\.mp3$/i);
      await add('audio/' + name + '/' + file.slice(0, -4), await read(dir + '/' + file), group, [], true);
    }
  }
  assets.push({ id: 'logic/frame', file: 'frame.ts', group: 'boot', deps: ['config/tuning'],
    type: 'application/vnd.lumio.lgbc', ext: 'lgbc', kind: 'bytecode' });
  const config = join(input, 'release.json');
  for (const sequence of [1, 2]) {
    await writeFile(join(input, 'frame.ts'), 'export function frame(): number { return config("config/tuning", "customersPerDay") + ' +
      (sequence - 1) + '; }');
    if (sequence === 2) await writeFile(join(input, 'config/tuning.json'), '{"event":{"bonus":1}}');
    await writeFile(config, JSON.stringify({
      format: 2, app, channel: 'test', abi: 2, sequence, targets, release: 'check-' + sequence,
      keyId: 'qa', allowBytecode: true, minProgramVersion: '1.0.0', assets,
      groups: { boot: { policy: 'required', bundled: true }, 'audio-core': { policy: 'preload' },
        'audio-drama': { policy: 'on-demand' }, 'audio-voices-new': { policy: 'on-demand' } },
    }));
    await pack(sequence, config);
  }
}

await withLocalReleases(app, prepare, async demo => {
  const target = 'pc-direct';
  const scope = { app, target, channel: 'test', abi: 2 };
  const crypto = createWebCrypto(demo.keys);
  const bundled = await readDesktopBundle(demo.bundle(target));
  const host = createDesktopHotfixHost({ root: join(demo.root, 'device'), baseUrl: demo.base('global'), crypto });
  for (const sequence of [1, 2]) {
    if (sequence > 1) await demo.publish(sequence);
    demo.requests.length = 0;
    let customers;
    const game = await startBusiness({
      scope, crypto, host, bundled, programVersion: '1.0.0', defaults, approvedAssets: true, allowBytecode: true,
      boot({ configs, vm }) {
        const tuning = configs['config/tuning'];
        assert.equal(tuning.cloudSaveMaxBytes, defaults['config/tuning'].cloudSaveMaxBytes);
        if (sequence === 2) assert.equal(tuning.event.bonus, 1);
        customers = vm.frame({}).result;
      },
    });
    assert.equal(game.status, 'ready');
    try {
      const { session } = game;
      const { assets } = session.manifest;
      assert.equal(session.manifest.sequence, sequence);
      assert.equal(customers, defaults['config/tuning'].customersPerDay + sequence - 1);
      for (const group of ['audio-core', 'audio-drama', 'audio-voices-new']) await session.ensureGroup(group);
      for (const asset of assets) assert.equal(await crypto.digest(await readAsset(session, asset.id)), asset.sha256);
      if (sequence === 2) assert.equal(demo.downloads().length, 2);
      console.log({ sequence, targets: targets.length, assets: assets.length,
        mp3: assets.filter(a => a.ext === 'mp3').length, bytes: assets.reduce((n, a) => n + a.size, 0),
        objectsDownloaded: demo.downloads().length, customers });
    } finally { await game.session.close(); }
  }
});

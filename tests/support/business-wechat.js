import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { build } from 'esbuild';
import { miniFiles } from './mini-files.js';
import { defaults, scope } from '../../examples/business/releases.mjs';

// 与微信一致，只有随包静态入口由宿主装载。模拟针对 API 与字符串代码生成限制，
// node:vm 本身不充当恶意 JS 的安全隔离边界。任何下载字节都不会传给 node:vm。
export async function wechatDevice(t, demo) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { createPortableCrypto } from '@lumiogames/update-kit/portable-crypto';
        import { createWeChatHotfixHost, readWeChatBundle } from '@lumiogames/update-kit/hotfix/wechat';
        import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
        import { firstFrame } from './examples/business/inspect.mjs';
        import { drawBatch } from './examples/business/render.mjs';
        const system = wx.getFileSystemManager();
        const readFile = system.readFile;
        // 模拟原生网桥将回调中的字节复制到当前 JS 运行时。
        system.readFile = o => readFile({ ...o, success: r => o.success({ data: Uint8Array.from(r.data).buffer }) });
        const request = wx.request;
        wx.request = o => request({ ...o, success: r => o.success({ ...r, data: Uint8Array.from(r.data).buffer }) });
        export async function enter(source) {
          const options = JSON.parse(source);
          const crypto = createPortableCrypto(options.keys);
          const host = createWeChatHotfixHost({ api: wx, baseUrl: options.baseUrl, crypto });
          const bundled = await readWeChatBundle(wx);
          const attempts = [];
          let frame;
          const game = await startBusiness({
            host, scope: options.scope, crypto, bundled, programVersion: '1.0.0',
            defaults: options.defaults, approvedAssets: true, allowBytecode: options.allowed, offline: options.offline,
            async boot(context) {
              attempts.push(context.session.manifest.sequence);
              const label = {};
              let drawn = 0;
              frame = await firstFrame(context, crypto, (commands, picture) => {
                drawBatch(commands, {
                  drawImage(data) { if (data === picture && data.byteLength) drawn++; }
                }, picture, label);
              });
              if (drawn !== 1 || label.textContent !== String(frame.result)) throw new Error('WeChat render failed');
            },
          });
          if (game.status !== 'ready') throw new Error(game.status);
          await game.session.close();
          return JSON.stringify({ frame, attempts, recovery: game.recovery });
        }
      `,
    },
    platform: 'browser', format: 'iife', target: 'es2020', bundle: true,
    globalName: 'installed', write: false, logLevel: 'silent',
  });
  const bootstrap = outputFiles[0].text;
  const { api, system, storage, writes } = await miniFiles(t, { replace: false });
  const bundled = await demo.installed('wechat');
  let denied = 0;
  async function start({ allowed = true, offline = false } = {}) {
    const baseUrl = demo.base('cn');
    const wx = {
      ...api,
      request(o) {
        assert.equal(o.responseType, 'arraybuffer');
        assert.ok(o.url.startsWith(baseUrl));
        const controller = new AbortController();
        fetch(o.url, { signal: controller.signal, redirect: 'error' }).then(async response => {
          o.success({ statusCode: response.status, url: response.url, header: Object.fromEntries(response.headers),
            data: new Uint8Array(await response.arrayBuffer()) });
        }).catch(o.fail);
        return { abort: () => controller.abort() };
      },
    };
    const fs = {
      ...system,
      readFile(o) {
        if (Object.hasOwn(bundled, o.filePath)) return o.success({ data: bundled[o.filePath] });
        assert.ok(o.filePath.startsWith(api.env.USER_DATA_PATH + '/'));
        return system.readFile(o);
      },
    };
    wx.getFileSystemManager = () => fs;
    function forbidden() { denied++; throw new Error('Forbidden dynamic code'); }
    const box = createContext({ wx, setTimeout, clearTimeout, eval: forbidden, Function: forbidden,
      require: forbidden, WebAssembly: undefined }, { codeGeneration: { strings: false, wasm: false } });
    for (const attempt of ['eval("1")', 'new Function("return 0")', 'require(wx.env.USER_DATA_PATH + "/x.js")']) {
      assert.throws(() => runInContext(attempt, box), /Forbidden dynamic code/);
    }
    assert.throws(() => runInContext('(() => {}).constructor("return 0")()', box), /Code generation/);
    assert.equal(runInContext('[typeof process, typeof Buffer, typeof fetch, typeof crypto, typeof TextDecoder, typeof TextEncoder, typeof AbortController].every(x => x === "undefined")', box), true);
    const before = denied;
    runInContext(bootstrap, box, { filename: 'installed-game.js' });
    try {
      return JSON.parse(await box.installed.enter(JSON.stringify({
        baseUrl, keys: demo.keys, defaults, scope: scope('wechat'), allowed, offline,
      })));
    } finally { assert.equal(denied, before, 'the installed client tried a forbidden API'); }
  }
  return { start, storage, writes };
}

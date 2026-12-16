import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright-core';
import { exerciseRecovery, withRecoveryCases } from './business-recovery.mjs';
import { withBusinessReleases, defaults, scope } from '../../examples/business/releases.mjs';
import { device } from '../support/business-device.js';

const app = Buffer.from('<!doctype html><meta charset="utf-8"><canvas width="1" height="1"></canvas><output></output><script src="./shell.js"></script>');
const js = (await build({ entryPoints: ['tests/browser/business-entry.mjs'], platform: 'browser',
  format: 'iife', bundle: true, write: false, minify: true })).outputFiles[0].contents;

const useWebKit = process.argv.includes('--webkit');
const engine = useWebKit ? webkit : chromium;
const name = useWebKit ? 'WebKit' : 'Chrome';
await withBusinessReleases(demo => verify(demo, false));
await withRecoveryCases(demo => verify(demo, true));

async function verify(demo, recoveryOnly) {
  const cleanup = [];
  const clients = new Map();
  const errors = [];
  const server = createServer(async (req, res) => {
    const [, target, ...pieces] = req.url.split('/');
    const client = clients.get(target);
    const name = pieces.join('/') || 'index.html';
    const html = name.endsWith('.html');
    const content = name.endsWith('.js') ? 'text/javascript' : html ? 'text/html' : 'application/octet-stream';
    res.setHeader('Content-Type', content);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self' " + new URL(demo.base('global')).origin);
    if (!client || !Object.hasOwn(client.shell, name)) return res.writeHead(404).end();
    const { phone } = client;
    if (!phone || phone.state.loaded === phone.installed) return res.end(client.shell[name]);
    try {
      const body = await readFile(join(phone.state.loaded, name));
      if (html) client.localPageReads++;
      res.end(body);
    } catch (error) {
      errors.push(String(error));
      res.writeHead(500).end();
    }
  });
  // The embedded game keeps its own origin. Neither the portal nor the CDN serves the shell.
  const portal = createServer((req, res) => {
    if (req.url !== '/') return res.writeHead(404).end();
    const game = 'http://127.0.0.1:' + server.address().port;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-src " + game);
    res.end('<!doctype html><iframe src="' + game + '/lumio/" sandbox="allow-scripts allow-same-origin"></iframe>');
  });
  let browser;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    portal.listen(0, '127.0.0.1');
    await once(portal, 'listening');
    browser = await engine.launch({ headless: true,
      ...(!useWebKit && process.env.UPDATE_KIT_CHROME ? { executablePath: process.env.UPDATE_KIT_CHROME } : {}) });
    const context = await browser.newContext();
    context.on('weberror', error => errors.push(String(error.error())));
    for (const [target, platform] of [['web'], ['lumio'], ['ios-app-store', 'ios'], ['google-play', 'android']]) {
      const phone = platform ? await device({ after: fn => cleanup.push(fn) }, platform) : null;
      const shell = { 'index.html': app, 'shell.js': js, ...await demo.installed(target) };
      const options = { keys: demo.keys, scope: scope(target), defaults, files: Object.keys(shell),
        baseUrl: demo.base(target === 'lumio' ? 'cn' : 'global'), platform, databaseName: 'business-chrome' };
      clients.set(target, { phone, shell, options, localPageReads: 0 });
    }

    async function open(target) {
      const page = await context.newPage();
      const { phone } = clients.get(target);
      if (phone) {
        phone.state.loaded = phone.installed;
        await page.exposeFunction('nativeCall', (name, options) => {
          const methods = { ...phone.options.filesystem, ...phone.options.webView };
          if (!Object.hasOwn(methods, name)) throw new Error('Unknown method');
          return methods[name](options);
        });
      }
      await page.goto(target === 'lumio' ? 'http://127.0.0.1:' + portal.address().port : origin + '/' + target + '/');
      const frame = target === 'lumio' ? page.frames().find(f => f.url() === origin + '/lumio/') : page.mainFrame();
      assert.ok(frame);
      if (target === 'lumio') assert.notEqual(new URL(page.url()).origin, new URL(frame.url()).origin);
      return { page, frame };
    }

    if (recoveryOnly) {
      await exerciseRecovery({ demo, clients, open, cleanup });
      assert.deepEqual(errors, []);
      console.log('recovery ' + name + ' ' + browser.version() + ' OK · 未缓存可选文件、候选清单丢失、健康目录损坏');
      return;
    }

    let original;
    for (const [candidate, selected, result] of [[1, 1, 12], [2, 2, 14], [3, 3, 19], [4, 3, 19], [5, 5, 12]]) {
      if (candidate > 1) await demo.publish(candidate);
      for (const [target, client] of clients) {
        const { page, frame } = await open(target);
        const { phone, options } = client;
        const attempts = [];
        let recovery;
        let game;
        demo.requests.length = 0;
        for (let hops = 0; hops < 4; hops++) {
          game = await frame.evaluate(options => window.enter(options), options);
          attempts.push(...game.attempts);
          recovery ??= game.recovery;
          if (game.status !== 'reloading') break;
          phone.state.loaded = phone.state.requests.at(-1);
          await page.reload();
        }
        assert.equal(game.status, 'ready');
        assert.equal(game.frame.sequence, selected);
        assert.equal(game.frame.result, result);
        assert.equal(await frame.locator('output').textContent(), String(result));
        assert.equal(game.frame.samples, 640);
        assert.deepEqual(game.frame.color, selected === 3 ? [76, 148, 70, 255] : [48, 78, 122, 255]);
        assert.deepEqual(game.frame.file, [0, 255, selected === 3 ? 9 : 7]);
        assert.deepEqual(attempts, candidate === 4 ? [4, 3] : [selected]);
        if (candidate === 4) assert.ok(recovery);
        if (candidate === 2) assert.equal(demo.downloads().length, 1);
        if (candidate === 5) assert.equal(demo.downloads().length, 0);
        if (candidate === 1 && target === 'web') original = page;
        else {
          await frame.evaluate(() => window.closeSession());
          await page.close();
        }
      }
      if (candidate === 3) {
        assert.equal(await original.evaluate(() => window.nextFrame()), 24, 'old tab must still run the original VM');
        await original.close();
      }
      if (candidate === 2) {
        // An in-progress tab owns the boot lock. Closing it before the ready
        // acknowledgement must recover the bundled release without the CDN.
        const first = await open('web');
        const second = await open('web');
        const args = { ...clients.get('web').options, databaseName: 'interrupted' };
        const trial = first.page.evaluate(options => window.enter(options), { ...args, pause: true })
          .then(() => 'unexpected completion', error => error.message);
        await first.page.waitForFunction(() => document.documentElement.dataset.pending === '2');
        await assert.rejects(second.page.evaluate(options => window.enter(options), args), /busy/i);
        await first.page.close();
        assert.match(await trial, /closed|destroyed/i);
        demo.requests.length = 0;
        const restored = await second.page.evaluate(options => window.enter(options), { ...args, offline: true });
        assert.equal(restored.frame.sequence, 1);
        assert.ok(restored.recovery);
        assert.equal(demo.requests.length, 0);
        await second.page.close();
      }
    }
    for (const client of clients.values()) {
      if (client.phone) assert.ok(client.localPageReads >= 5, 'switched directories must serve real navigations');
    }
    assert.deepEqual(errors, []);
    console.log('business ' + name + ' ' + browser.version() + ' OK · Web、Lumio iframe、iOS/Android 文件桥重新导航、Canvas、音频、首帧故障回退及签名回滚');
  } finally {
    await browser?.close();
    for (const listener of [portal, server]) {
      if (listener.listening) await new Promise(resolve => { listener.close(resolve); listener.closeAllConnections(); });
    }
    for (const remove of cleanup) await remove();
  }
}

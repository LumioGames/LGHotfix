// 使用真实 CLI、Vite 动态入口、HTTP、IndexedDB 和两个浏览器页面验证启动契约。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { withWebExample } from '../../examples/build-web.mjs';

const requests = new Map();
let activeProgram = 'A';
const catalogA = '/program/A/client-bundle/bundled-catalog.json';
let catalogReads = 0;
let failObject;
let corruptObject;
let browser;
let server;

function sha(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function serve(example, req, res) {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === catalogA && ++catalogReads === 1) {
    const torn = Buffer.from(example.site.get(path));
    torn[0] ^= 1;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400, immutable' });
    return res.end(torn);
  }
  if (path.startsWith('/cdn/')) {
    const key = path.slice('/cdn/'.length);
    requests.set(key, (requests.get(key) ?? 0) + 1);
    if (key === failObject) {
      failObject = undefined;
      res.writeHead(503, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      return res.end('暂时无法下载');
    }
    if (key === corruptObject) {
      corruptObject = undefined;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400, immutable' });
      return res.end('config-XX');
    }
  }
  return example.serve(path, res, activeProgram);
}

async function waitText(page, selector, value) {
  await page.waitForFunction(([selector, value]) => document.querySelector(selector)?.textContent === value,
    [selector, value], { timeout: 10000 });
}

await withWebExample(async example => {
  const { pack, buildProgram, publish } = example;
  try {
    const baseA = await pack('A1', 1, 1, '1.0.0');
    const patchA = await pack('A2', 1, 2, '1.0.0');
    const baseB = await pack('B1', 2, 1, '2.0.0');
    await buildProgram('A', 1, '1.0.0', baseA);
    await buildProgram('B', 2, '2.0.0', baseB);
    for (const id of ['A', 'B']) {
      const rootUrl = '/program/' + id + '/';
      const chunks = [...example.site.keys()].filter(path => path.startsWith(rootUrl) && path.endsWith('.js'));
      assert.ok(chunks.length >= 2, '网页构建应生成独立的业务分块');
    }
    await publish(patchA);

    failObject = 'objects/' + sha('config-A2');
    corruptObject = failObject;
    server = createServer((req, res) => serve(example, req, res));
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
  }
});

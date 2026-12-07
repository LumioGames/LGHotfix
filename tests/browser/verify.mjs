// 真浏览器验收：同一个安装目录跨浏览器进程读取已验证的资源；程序就绪后由游戏决定何时导航。
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { currentPath, objectPath } from '@lumiogames/update-kit/protocol';

const sdkEntry = import.meta.resolve('@lumiogames/update-kit');
const scope = { app: 'browser-example', target: 'web', channel: 'test', abi: 1 };
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keys = { test: Buffer.from(publicKey.export({format: 'jwk'}).x, 'base64url').toString('hex') };
const original = '开摊';
const updated = '新招牌';
function catalog(text, sequence) {
  const bytes = Buffer.from(text);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { format: 1, ...scope, sequence, release: String(sequence),
    assets: [{ id: 'title', type: 'text/plain', size: bytes.length, sha256 }] };
}
const bundled = catalog(original, 1);
const next = catalog(updated, 2);
const payload = JSON.stringify(next);
const envelope = JSON.stringify({ keyId: 'test', payload, signature: sign(null, Buffer.from(payload), privateKey).toString('hex') });

let build = 'program-a';
let online = true;
let objectRequests = 0;
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  function send(status, mime, bytes) {
    response.writeHead(status, { 'content-type': mime, 'cache-control': 'no-store' });
    response.end(bytes);
  }
  try {
    if (url.pathname === '/') return send(200, 'text/html; charset=utf-8', '<!doctype html><html lang="zh" data-build="' + build + '"><title>更新插件验收</title></html>');
    if (url.pathname === '/update-build.json') return send(200, 'application/json', JSON.stringify({ build }));
    if (/^\/sdk\/[a-z-]+\.js$/.test(url.pathname)) {
      const module = new URL(url.pathname.slice('/sdk/'.length), sdkEntry);
      return send(200, 'text/javascript', await readFile(module));
    }
    if (!online) return send(503, 'text/plain', 'offline');
    if (url.pathname === '/' + currentPath(scope)) return send(200, 'application/json', envelope);
    if (url.pathname === '/' + objectPath(next.assets[0].sha256)) {
      objectRequests++;
      return send(200, 'application/octet-stream', Buffer.from(updated));
    }
    send(404, 'text/plain', 'missing');
  } catch (error) { send(500, 'text/plain', error.message); }
});

async function attach(page) {
  return page.evaluate(async ({ scope, keys, bundled, original }) => {
    const { createAssets, createWebCrypto, createProgramUpdates, createWebBuildReader, scopePath } = await import('/sdk/index.js');
    const { createBrowserStore, createHttpTransport } = await import('/sdk/browser.js');
    const store = createBrowserStore('update-kit-browser-acceptance');
    const crypto = createWebCrypto(keys);
    const assets = createAssets({ scope, bundled, readBundled: () => new TextEncoder().encode(original),
      crypto, store, transport: createHttpTransport(location.origin) });
    const session = await assets.open();
    const readTitle = async () => new TextDecoder().decode(await session.read('title'));
    const program = createProgramUpdates({ target: 'web', currentBuild: document.documentElement.dataset.build,
      readWebBuild: createWebBuildReader('./update-build.json'), reload: () => location.reload() });
    window.acceptance = { assets, readTitle, program, session, store, crypto, scopeKey: scopePath(scope) };
    return { source: session.source, title: await readTitle(), build: document.documentElement.dataset.build };
  }, { scope, bundled, keys, original });
}

const profile = await mkdtemp(join(tmpdir(), 'game-update-chromium-'));
const launch = () => chromium.launchPersistentContext(profile, {
  headless: true, ...(process.env.UPDATE_KIT_CHROME && { executablePath: process.env.UPDATE_KIT_CHROME }),
});
let context;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const site = 'http://127.0.0.1:' + server.address().port;
  context = await launch();
  let page = await context.newPage();
  await page.goto(site);
  assert.deepEqual(await attach(page), { source: 'bundled', title: original, build: 'program-a' });
  const staged = await page.evaluate(() => window.acceptance.assets.stage());
  assert.equal(staged.downloadedFiles, 1);
  assert.equal(await page.evaluate(() => window.acceptance.readTitle()), original);
  assert.equal(objectRequests, 1);
  await page.evaluate(() => localStorage.setItem('game-save', 'day-7'));

  const secondPage = await context.newPage();
  await secondPage.goto(site);
  assert.equal((await attach(secondPage)).title, updated);
  const busy = await secondPage.evaluate(async () => {
    const { assets, session, store, crypto, scopeKey } = window.acceptance;
    await session.close();
    const orphan = new Uint8Array([1, 2, 3]);
    await store.writeBlob(scopeKey, await crypto.digest(orphan), orphan);
    return assets.compact();
  });
  assert.equal(busy.status, 'busy');
  await page.evaluate(() => window.acceptance.session.close());
  const cleaned = await secondPage.evaluate(() => window.acceptance.assets.compact());
  assert.deepEqual(cleaned, { status: 'compacted', deletedFiles: 1, deletedBytes: 3 });
  await secondPage.close();

  build = 'program-b';
  assert.equal(await page.evaluate(async () => (await window.acceptance.program.check()).status), 'ready');
  assert.equal(await page.locator('html').getAttribute('data-build'), 'program-a');
  await Promise.all([page.waitForNavigation(), page.evaluate(() => window.acceptance.program.activate())]);
  assert.deepEqual(await attach(page), { source: 'cache', title: updated, build: 'program-b' });
  assert.equal(await page.evaluate(() => localStorage.getItem('game-save')), 'day-7');
  await context.close();
  context = undefined;

  online = false;
  context = await launch();
  page = await context.newPage();
  await page.goto(site);
  assert.deepEqual(await attach(page), { source: 'cache', title: updated, build: 'program-b' });
  await assert.rejects(() => page.evaluate(() => window.acceptance.assets.stage()), /503/);
  assert.equal(await page.evaluate(() => window.acceptance.readTitle()), updated);
  assert.equal(objectRequests, 1);

  await page.evaluate(async () => {
    await window.acceptance.session.close();
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('update-kit-browser-acceptance');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const tx = db.transaction('heads', 'readwrite');
        const cursor = tx.objectStore('heads').openCursor();
        cursor.onsuccess = () => {
          if (!cursor.result) { tx.abort(); return; }
          cursor.result.update({ damaged: true });
        };
        tx.onabort = () => { db.close(); reject(tx.error ?? new Error('没有找到已安装的版本入口')); };
        tx.oncomplete = () => { db.close(); resolve(); };
      };
    });
  });
  const damaged = await page.evaluate(async () => {
    const fallback = await window.acceptance.assets.open();
    try { return { source: fallback.source, warning: fallback.warning }; }
    finally { await fallback.close(); }
  });
  assert.equal(damaged.source, 'bundled');
  assert.ok(damaged.warning);
  await assert.rejects(() => page.evaluate(() => window.acceptance.assets.compact()));
  online = true;
  const recovered = await page.evaluate(() => Promise.race([
    window.acceptance.assets.stage(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('损坏的版本入口未能恢复')), 5000)),
  ]));
  assert.equal(recovered.status, 'ready');
  assert.equal(recovered.downloadedFiles, 0);
  assert.deepEqual(await attach(page), { source: 'cache', title: updated, build: 'program-b' });
  assert.equal(await page.evaluate(() => localStorage.getItem('game-save')), 'day-7');
  console.log('Chromium OK：IndexedDB 跨进程保留新版，多标签页使用期间禁止清理，显式换版后存档保留，源站离线仍可读；写坏版本入口后可从签名清单恢复。');
} finally {
  try { await context?.close(); }
  finally {
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(profile, { recursive: true, force: true });
  }
}

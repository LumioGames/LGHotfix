import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import 'fake-indexeddb/auto';
import * as web from '@lumiogames/update-kit/hotfix/browser';
import { platformPolicy } from '@lumiogames/update-kit/program';
import { ObjectScheduler, SharedOperation } from '../packaging/src/hotfix/scheduler.js';

const scope = 'market/web/test/2';

function replace(t, key, value) {
  const prior = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  t.after(() => prior ? Object.defineProperty(globalThis, key, prior) : delete globalThis[key]);
}

test('web business journals never collide with format 2 heads, even under the same database name', async t => {
  replace(t, 'navigator', {});
  const options = { baseUrl: 'https://example.org/market', databaseName: randomUUID(), singleRuntime: true };
  const a = web.createWebBusinessHost(options);
  const b = web.createWebBusinessHost(options);
  const legacy = web.createWebHotfixHost(options);
  assert.equal(await a.swapHead(scope, null, 'business'), true);
  assert.equal(await legacy.readHead(scope), null);
  assert.equal(await b.readHead(scope), 'business');
  const leave = await a.acquireBoot(scope);
  await assert.rejects(b.acquireBoot(scope), /busy/i);
  await (await b.acquireBoot(scope + 'other'))();
  await leave();
  await (await b.acquireBoot(scope))();
  await assert.rejects(web.createWebBusinessHost({ ...options, singleRuntime: false }).acquireBoot(scope), /locks/i);
});

test('web bundle reads exact hashed files under the same local shell and rejects partial or cross-origin data', async t => {
  replace(t, 'location', { href: 'https://game.invalid/levels/index.html' });
  const seen = [];
  const bundled = await web.readWebBundle('./demo', async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.cache, 'no-store');
    seen.push(String(url));
    return new Response(String(url).endsWith('version.json') ? 'signed' : Uint8Array.of(8));
  });
  assert.equal(bundled.envelope, 'signed');
  assert.deepEqual(bundled.manifestBytes, Uint8Array.of(8));
  const sha256 = 'a'.repeat(64);
  assert.deepEqual(await bundled.read({ sha256, size: 1, kind: 'data', type: 'image/png', ext: 'png' }), Uint8Array.of(8));
  assert.ok(seen.includes('https://game.invalid/levels/demo/objects/aa/' + sha256 + '.png'));
  await assert.rejects(web.readWebBundle('https://evil.invalid/', () => assert.fail('untrusted source')), /origin/);
  await assert.rejects(web.readWebBundle('./bundle', async () => new Response('x', { status: 206 })), /206/);
  await assert.rejects(web.readWebBundle('./bundle', async () => new Response(new Uint8Array(65537))), /limit/);
});

test('a mini-game scheduler operates without browser cancellation globals and does not mutate the host', async t => {
  replace(t, 'AbortController', undefined);
  replace(t, 'AbortSignal', undefined);
  replace(t, 'queueMicrotask', undefined);
  const flight = new SharedOperation();
  const reason = new Error('abort');
  let aborted = 0;
  const controller = flight.controller;
  const pending = flight.subscribe({ signal: controller.signal });
  controller.signal.addEventListener('abort', () => { aborted++; }, { once: true });
  controller.abort(reason);
  controller.abort();
  await assert.rejects(pending, error => error === reason);
  assert.equal(aborted, 1);
  assert.throws(() => controller.signal.throwIfAborted(), error => error === reason);
  const ready = [];
  const scheduler = new ObjectScheduler(async (asset, { signal }) => {
    signal.throwIfAborted();
    ready.push(asset.id);
  });
  await scheduler.prepare([0, 1, 2].map(id => ({ id, size: 1, sha256: String(id) })), true, {});
  assert.deepEqual(ready, [0, 1, 2]);
  assert.equal(globalThis.AbortController, undefined);
  assert.equal(globalThis.queueMicrotask, undefined);
});

test('desktop opt-in is visible to the game without changing Steam policy', () => {
  assert.deepEqual(platformPolicy('pc-direct'), { assets: 'opt-in', program: 'platform' });
  assert.deepEqual(platformPolicy('steam'), { assets: 'platform', program: 'platform' });
});

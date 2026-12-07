import assert from 'node:assert/strict';
import test from 'node:test';
import { createProgramUpdates, createWebBuildReader, platformPolicy } from '@lumiogames/update-kit/program';

function nativeManager() {
  const callbacks = {};
  const manager = {
    restarts: 0,
    onCheckForUpdate(cb) { callbacks.check = cb; },
    onUpdateReady(cb) { callbacks.ready = cb; },
    onUpdateFailed(cb) { callbacks.fail = cb; },
    applyUpdate() { this.restarts++; },
  };
  return { manager, callbacks };
}

test('发行目标同时约束资源和代码更新通道', () => {
  assert.deepEqual(platformPolicy('web'), { assets: 'cdn', program: 'web' });
  for (const id of ['wechat', 'wechat-miniprogram', 'douyin', 'bili-mini', 'taptap']) {
    assert.deepEqual(platformPolicy(id), { assets: 'opt-in', program: 'manager' });
  }
  for (const id of ['bili-toy', 'lumio', 'heybox', 'crazygames', 'newgrounds', 'itch', 'itchio', 'itch-io']) {
    assert.deepEqual(platformPolicy(id), { assets: 'opt-in', program: 'platform' });
  }
  for (const id of ['steam', 'roblox']) {
    assert.deepEqual(platformPolicy(id), { assets: 'platform', program: 'platform' });
  }
  assert.deepEqual(platformPolicy('a-future-platform'), { assets: 'platform', program: 'unknown' });
});

test('宿主发现后可在游戏的安全时机显式切换，新版就绪前和重复调用均不重启', async () => {
  const { manager, callbacks } = nativeManager();
  const program = createProgramUpdates({ target: 'wechat', manager });
  assert.equal((await program.check()).status, 'idle');
  callbacks.check({ hasUpdate: false });
  assert.equal(program.state().status, 'current');
  callbacks.check({ hasUpdate: true });
  assert.equal((await program.activate()).status, 'available');
  assert.equal(manager.restarts, 0);
  callbacks.ready();
  callbacks.check({ hasUpdate: true });
  assert.equal(program.state().status, 'ready');
  const second = createProgramUpdates({ target: 'wechat', manager });
  assert.equal(second.state().status, 'ready');
  await Promise.all([program.activate(), second.activate()]);
  assert.equal(manager.restarts, 1);
  assert.equal(program.state().status, 'idle');
});

test('宿主能力欠缺和下载错误给出不同原因，并可以收到后续成功事件', async () => {
  for (const target of ['wechat-miniprogram', 'douyin', 'bili-mini', 'taptap']) {
    const missing = createProgramUpdates({ target, manager: {} });
    assert.equal(missing.state().status, 'unsupported');
    assert.ok(missing.state().reason);
    const { manager, callbacks } = nativeManager();
    const program = createProgramUpdates({ target, manager });
    callbacks.fail({ errMsg: 'download failed to load v2' });
    const state = await program.check();
    assert.equal(state.status, 'failed');
    assert.match(state.reason, /v2/);
    callbacks.ready();
    manager.applyUpdate = () => { throw Error('restart unavailable'); };
    assert.match((await program.activate()).reason, /restart unavailable/);
  }
});

test('平台管理的程序和未知目标不触发 CDN 或下载/重启回调', async () => {
  const unexpected = () => { throw Error('不得访问'); };
  for (const target of ['steam', 'roblox', 'lumio', 'itch', 'unknown']) {
    const p = createProgramUpdates({ target, readWebBuild: unexpected, reload: unexpected });
    const state = target === 'unknown' ? 'unsupported' : 'managed';
    assert.equal((await p.check()).status, state);
    assert.equal((await p.activate()).status, state);
  }
});

test('独立 App Store 和 Google Play 包由商店更新程序，资源按发行许可接入', async () => {
  for (const target of ['ios-app-store', 'google-play']) {
    let calls = 0;
    const unexpected = () => { calls++; throw Error('商店包不调用网页或小游戏更新能力'); };
    const manager = {
      onCheckForUpdate: unexpected, onUpdateReady: unexpected, onUpdateFailed: unexpected, applyUpdate: unexpected,
    };
    assert.deepEqual(platformPolicy(target), { assets: 'opt-in', program: 'platform' });
    const program = createProgramUpdates({ target, manager, readWebBuild: unexpected, reload: unexpected });
    assert.equal(program.state().status, 'managed');
    assert.equal((await program.check()).status, 'managed');
    assert.equal((await program.activate()).status, 'managed');
    assert.equal(calls, 0);
  }
});

test('网页比较包内构建号，只在游戏显式确认时刷新当前入口', async () => {
  let build = 'v1';
  let reloads = 0;
  let requests = 0;
  const p = createProgramUpdates({
    target: 'web', currentBuild: 'v1',
    readWebBuild: async () => { requests++; return build; },
    reload: () => { reloads++; },
  });
  assert.equal((await p.check()).status, 'current');
  build = 'v2';
  await Promise.all([p.check(), p.check()]);
  assert.equal(requests, 2);
  assert.equal(p.state().status, 'ready');
  assert.equal(reloads, 0);
  await Promise.all([p.activate(), p.activate()]);
  assert.equal(reloads, 1);
});

test('网页检查失败带原因，再次检查可以成功', async () => {
  let attempts = 0;
  const p = createProgramUpdates({
    target: 'web', currentBuild: 'from-package',
    readWebBuild() { if (attempts++ === 0) throw Error('network offline'); return 'changed'; },
    reload() {},
  });
  assert.match((await p.check()).reason, /offline/);
  assert.equal((await p.check()).status, 'ready');
  assert.equal((await createProgramUpdates({ target: 'web' }).check()).status, 'unsupported');
});

test('网页版本入口与页面同源，逐次重新验证且不跟随重定向', async (t) => {
  const href = 'https://games.example.test/play/index.html';
  const before = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { href } });
  t.after(() => { if (before) Object.defineProperty(globalThis, 'location', before); else delete globalThis.location; });
  const calls = [];
  const reader = createWebBuildReader(undefined, async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ build: 'e045' }) };
  });
  assert.equal(await reader(), 'e045');
  assert.equal(calls[0].url, 'https://games.example.test/play/update-build.json');
  assert.equal(calls[0].options.redirect, 'error');
  assert.ok(['no-store', 'no-cache'].includes(calls[0].options.cache));
  for (const url of ['https://external.test/build.json', 'javascript:alert(1)', 'blob:https://games.example.test/generated', 'https://u:p@games.example.test/build']) {
    assert.throws(() => createWebBuildReader(url, async () => assert.fail('已更改目标')));
  }
  for (const response of [{ ok: false, status: 404 }, { ok: true, json: async () => ({ build: '' }) }]) {
    await assert.rejects(createWebBuildReader('./update-build.json', async () => response)());
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createGameUpdates } from '@lumiogames/update-kit';

function assetUpdates(name) {
  return {
    async open() { return name; },
    async stage() { throw new Error('不能自行启动下载'); },
  };
}

function customProgram() {
  const state = () => ({ status: 'current' });
  return { state, async check() { return state(); }, async activate() { return state(); } };
}

function rejectAssets() {
  assert.fail('当前渠道不应创建资源通道');
}

test('两个游戏从同一接口获取各自的资源会话；游戏决定何时检查程序', async () => {
  let checks = 0;
  const program = {
    currentBuild: 'old', readWebBuild: () => { checks++; return 'new'; }, reload() {},
  };
  const one = createGameUpdates({ target: 'web', program, assets: () => assetUpdates('first') });
  const two = createGameUpdates({ target: 'web', program, assets: () => assetUpdates('second') });
  assert.equal(checks, 0);
  assert.equal(one.assets.status, 'enabled');
  assert.equal(await one.assets.updates.open(), 'first');
  assert.equal(await two.assets.updates.open(), 'second');
  assert.equal((await one.program.check()).status, 'ready');
  assert.equal(checks, 1);
});

test('Steam 与 Roblox 保留平台更新权，传入自定义适配器也不能打开资源下载', async () => {
  for (const target of ['steam', 'roblox']) {
    const channels = createGameUpdates({
      target, approvedAssets: true, assets: rejectAssets,
      program: { target: 'web' },
      adapter: { assetDelivery: 'cdn', createProgram() { assert.fail('受管渠道不可替换程序适配器'); } },
    });
    assert.equal(channels.assets.status, 'managed');
    assert.ok(channels.assets.reason);
    assert.equal((await channels.program.check()).status, 'managed');
  }
});

test('经过本地批准的小游戏才能创建 CDN 通道；缺宿主更新接口只影响程序更新', async () => {
  let created = 0;
  const factory = () => { created++; return assetUpdates('mini'); };
  for (const approvedAssets of [false, undefined, 'true']) {
    const denied = createGameUpdates({ target: 'wechat', approvedAssets, assets: factory });
    assert.equal(denied.assets.status, 'approval-required');
    assert.ok(denied.assets.reason);
  }
  assert.equal(created, 0);
  const unconfigured = createGameUpdates({ target: 'wechat', approvedAssets: true });
  assert.equal(unconfigured.assets.status, 'unconfigured');
  const enabled = createGameUpdates({ target: 'wechat', approvedAssets: true, assets: factory });
  assert.equal(enabled.assets.status, 'enabled');
  assert.equal(created, 1);
  assert.equal((await enabled.program.check()).status, 'unsupported');
});

test('未知渠道无法触发下载，显式安装的新宿主适配器可使用相同 API', async () => {
  const unknown = createGameUpdates({ target: 'my-console', approvedAssets: true, assets: rejectAssets });
  assert.equal(unknown.assets.status, 'unsupported');
  assert.ok(unknown.assets.reason);
  assert.equal((await unknown.program.check()).status, 'unsupported');

  const custom = createGameUpdates({
    target: 'my-console', adapter: { assetDelivery: 'opt-in', createProgram: customProgram }, assets: rejectAssets,
  });
  assert.equal(custom.assets.status, 'approval-required');
  assert.equal((await custom.program.check()).status, 'current');
  const ready = createGameUpdates({
    target: 'my-console', adapter: { assetDelivery: 'cdn', createProgram: customProgram },
    assets: () => assetUpdates('console'),
  });
  assert.equal(await ready.assets.updates.open(), 'console');
});

test('配置的资源工厂失败能报告具体原因，程序检查仍可单独工作', async () => {
  const game = createGameUpdates({
    target: 'web',
    program: { currentBuild: 'latest', readWebBuild: () => 'latest', reload() {} },
    assets() { throw new Error('IndexedDB unavailable'); },
  });
  assert.equal(game.assets.status, 'unconfigured');
  assert.match(game.assets.reason, /IndexedDB unavailable/);
  assert.equal((await game.program.check()).status, 'current');
});

test('自有网页缺少资源工厂时给出明确状态', () => {
  const game = createGameUpdates({ target: 'web' });
  assert.equal(game.assets.status, 'unconfigured');
  assert.ok(game.assets.reason);
});

test('新宿主程序接口启动失败会报告原因，已经配置的资源通道可继续用', async () => {
  const game = createGameUpdates({
    target: 'local-player', assets: () => assetUpdates('local'),
    adapter: {
      assetDelivery: 'cdn',
      createProgram() { throw new Error('native version service missing'); },
    },
  });
  assert.equal(game.program.state().status, 'failed');
  assert.match((await game.program.check()).reason, /native version service missing/);
  assert.equal(await game.assets.updates.open(), 'local');
});

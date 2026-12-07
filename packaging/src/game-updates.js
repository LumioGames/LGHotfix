import { createProgramUpdates, platformPolicy } from './program.js';

function message(error) {
  return error instanceof Error ? error.message : String(error);
}

function openAssets(delivery, approved, factory) {
  if (delivery === 'platform') return { status: 'managed', reason: '资源由发行平台随版本分发' };
  if (delivery === 'opt-in' && approved !== true) {
    return { status: 'approval-required', reason: '接入方须先确认此渠道的资源权限及域名，再在安装包中启用' };
  }
  if (delivery !== 'cdn' && delivery !== 'opt-in') {
    return { status: 'unsupported', reason: '此宿主没有已声明的资源分发方式' };
  }
  if (typeof factory !== 'function') return { status: 'unconfigured', reason: '接入方尚未配置资源通道' };
  try {
    const updates = factory();
    if (typeof updates?.open !== 'function' || typeof updates.stage !== 'function') {
      throw new TypeError('资源工厂需要返回包含 open 和 stage 的对象');
    }
    if (typeof updates.compact === 'function') return { status: 'enabled', updates };
    return {
      status: 'enabled',
      updates: {
        open: () => updates.open(),
        stage: () => updates.stage(),
        async compact() { return { status: 'unsupported', deletedFiles: 0, deletedBytes: 0 }; },
      },
    };
  } catch (error) {
    return { status: 'unconfigured', reason: '资源通道无法启动。' + message(error) };
  }
}

function openProgram(target, options, custom) {
  try {
    const channel = custom ? custom.createProgram() : createProgramUpdates({ ...options, target });
    if (typeof channel?.state !== 'function' || typeof channel.check !== 'function' ||
        typeof channel.activate !== 'function') throw new TypeError('程序通道需要提供 state、check 和 activate');
    return channel;
  } catch (error) {
    const failed = Object.freeze({ status: 'failed', reason: '程序更新通道无法启动。' + message(error) });
    return { state: () => failed, async check() { return failed; }, async activate() { return failed; } };
  }
}

/** 渠道和自定义适配器由随游戏交付的代码选定。资源工厂只在允许的宿主上实例化。 */
export function createGameUpdates({ target, program, assets, approvedAssets, adapter }) {
  const policy = platformPolicy(target);
  const known = policy.program !== 'unknown';
  const custom = known ? undefined : adapter;
  return {
    program: openProgram(target, program, custom),
    assets: openAssets(known ? policy.assets : custom?.assetDelivery, approvedAssets, assets),
  };
}

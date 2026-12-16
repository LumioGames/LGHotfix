const managerTargets = new Set(['wechat', 'wechat-miniprogram', 'douyin', 'bili-mini', 'taptap']);
const managedTargetsWithOptionalAssets = new Set([
  'lumio', 'bili-toy', 'heybox', 'crazygames', 'newgrounds', 'itch', 'itch-io', 'itchio',
  'ios-app-store', 'google-play', 'pc-direct',
]);
const nativeControllers = new WeakMap();

export function platformPolicy(target) {
  if (target === 'web') return { assets: 'cdn', program: 'web' };
  if (managerTargets.has(target)) return { assets: 'opt-in', program: 'manager' };
  if (managedTargetsWithOptionalAssets.has(target)) return { assets: 'opt-in', program: 'platform' };
  if (target === 'steam' || target === 'roblox') return { assets: 'platform', program: 'platform' };
  return { assets: 'platform', program: 'unknown' };
}

function buildId(value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('需要非空的程序构建号');
  return value;
}

export function createWebBuildReader(url = './update-build.json', fetchImpl = globalThis.fetch) {
  const page = new URL(globalThis.location?.href);
  const marker = new URL(url, page);
  if (!['http:', 'https:'].includes(page.protocol) || marker.protocol !== page.protocol || marker.origin !== page.origin ||
      marker.username || marker.password) throw new Error('程序版本入口须与游戏页面同源');
  if (typeof fetchImpl !== 'function') throw new Error('网页宿主缺少 fetch');
  return async () => {
    const response = await fetchImpl(marker.href, { cache: 'no-store', redirect: 'error', credentials: 'same-origin' });
    if (!response.ok) throw new Error('读取程序构建号失败，HTTP ' + response.status);
    if (response.url && new URL(response.url).origin !== page.origin) throw new Error('程序版本响应跨域');
    return buildId((await response.json())?.build);
  };
}

function reason(error, fallback) {
  return error?.errMsg || error?.message || (typeof error === 'string' && error) || fallback;
}

export function createProgramUpdates(options) {
  const { target, manager, currentBuild } = options;
  const owner = platformPolicy(target).program;
  if (owner === 'manager' && nativeControllers.has(manager)) return nativeControllers.get(manager);

  let snapshot = Object.freeze({ status: 'idle' });
  let readBuild;
  let apply;
  let checking;
  let switching = false;
  function set(status, message) {
    snapshot = Object.freeze(message ? { status, reason: message } : { status });
    return snapshot;
  }

  async function checkWeb() {
    try {
      const remote = buildId(await readBuild());
      return switching ? snapshot : set(remote === currentBuild ? 'current' : 'ready');
    } catch (error) {
      return switching ? snapshot : set('failed', reason(error, '程序版本检查失败'));
    }
  }

  const api = {
    state: () => snapshot,
    async check() {
      // 小游戏由宿主在冷启动时发起检查。这里只读取已经登记的回调结果。
      if (!readBuild || switching) return snapshot;
      if (!checking) checking = Promise.resolve().then(checkWeb).finally(() => { checking = undefined; });
      return checking;
    },
    async activate() {
      if (snapshot.status !== 'ready' || switching) return snapshot;
      switching = true;
      set('idle');
      try {
        await apply();
      } catch (error) {
        switching = false;
        return set('failed', reason(error, '宿主切换程序失败'));
      }
      return snapshot;
    },
  };

  if (owner === 'platform') {
    set('managed');
  } else if (owner === 'unknown') {
    set('unsupported', '该目标的程序更新方式尚未验证');
  } else if (owner === 'web') {
    try {
      buildId(currentBuild);
      const reader = options.readWebBuild ?? createWebBuildReader();
      apply = options.reload ?? globalThis.location?.reload?.bind(globalThis.location);
      if (typeof reader !== 'function' || typeof apply !== 'function') throw new Error('网页宿主缺少构建号读取器或刷新能力');
      readBuild = reader;
    } catch (error) {
      set('unsupported', reason(error, '无法检查网页构建号'));
    }
  } else {
    const methods = ['onCheckForUpdate', 'onUpdateReady', 'onUpdateFailed', 'applyUpdate'];
    if (!manager || methods.some((name) => typeof manager[name] !== 'function')) {
      set('unsupported', '当前宿主没有完整的 UpdateManager');
      return api;
    }
    apply = () => manager.applyUpdate();
    let registered = true;
    try {
      manager.onCheckForUpdate((event) => {
        if (switching || !registered || snapshot.status === 'ready') return;
        if (typeof event?.hasUpdate !== 'boolean') { set('failed', '宿主版本检查结果缺少 hasUpdate'); return; }
        set(event.hasUpdate ? 'available' : 'current');
      });
      manager.onUpdateReady(() => { if (registered && !switching) set('ready'); });
      manager.onUpdateFailed((error) => {
        if (registered && !switching) set('failed', reason(error, '宿主下载新程序失败'));
      });
      nativeControllers.set(manager, api);
    } catch (error) {
      registered = false;
      set('failed', reason(error, '登记宿主版本回调失败'));
    }
  }
  return api;
}

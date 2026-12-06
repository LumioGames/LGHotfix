/** 结构化存储每次读取可能克隆对象。坏入口用固定的无效信封表示，供 CAS 识别。 */
export function storedHead(value) {
  return typeof value === 'string' ? value : '损坏的缓存版本入口';
}

// 浏览器把锁交给宿主，小游戏在已声明的单个 JS 主运行时内协调。
export function acquireWebLock(locks, key, mode) {
  return new Promise((resolve, reject) => {
    let leave;
    const held = new Promise(done => { leave = done; });
    const request = locks.request(key, { mode, ifAvailable: mode === 'exclusive' }, async lock => {
      if (!lock) { resolve(null); return; }
      resolve(async () => { leave(); await request; });
      await held;
    });
    request.catch(reject);
  });
}

export async function acquireRuntimeLock(key, mode) {
  // 同一宿主有时把库打进两个分包。共享命名符号让两份包也能看到同一把锁。
  const symbol = Symbol.for('@lumiogames/update-kit/cache-locks/v1');
  const slots = globalThis[symbol] ?? (globalThis[symbol] = new Map());
  let slot = slots.get(key);
  if (mode === 'exclusive' && slot) return null;
  while (slot?.exclusive) {
    await slot.finished;
    slot = slots.get(key);
  }
  if (!slot) {
    let finish;
    const finished = new Promise(done => { finish = done; });
    slot = { exclusive: mode === 'exclusive', holders: 0, finished, finish };
    slots.set(key, slot);
  }
  slot.holders++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--slot.holders === 0) {
      slots.delete(key);
      slot.finish();
    }
  };
}

export function resourceSession(snapshot, read, release) {
  const outstanding = new Set();
  let closing;
  return Object.freeze({
    ...snapshot,
    read(id) {
      if (closing) return Promise.reject(new Error('资源会话已经关闭'));
      const operation = Promise.resolve().then(() => read(id));
      outstanding.add(operation);
      const finished = () => outstanding.delete(operation);
      operation.then(finished, finished);
      return operation;
    },
    close() {
      if (!closing) closing = Promise.allSettled([...outstanding]).then(() => release?.());
      return closing;
    },
  });
}

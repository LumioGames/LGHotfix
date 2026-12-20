import { assetBaseUrl } from './asset-base.js';
import { acquireRuntimeLock, storedHead } from './cache-lifecycle.js';
import { safeName } from './format.js';
import { currentPath, objectPath, scopePath } from './protocol.js';

let temporaryFile = 0;

export function errorText(value) {
  return value?.errMsg || value?.message || String(value);
}

/** 仅把未收到 HTTP 响应的宿主传输/离线拦截标为可离线回退，不吞掉用户取消。 */
export function transportFailure(prefix, rawError) {
  const detail = errorText(rawError);
  const error = new Error(prefix + detail);
  if (rawError?.name !== 'AbortError' && !/\babort(?:ed)?\b/i.test(detail)) {
    error.hotfixTransport = true;
    error.code = /(?:can'?t|cannot)\s+use\s+in\s+offline\s+mode|\boffline\b|断网|无网络/i.test(detail)
      ? 'hotfix.offline'
      : 'hotfix.transport';
  }
  return error;
}

function invoke(host, method, options) {
  return new Promise((resolve, reject) => {
    host[method]({ ...options, success: resolve, fail: reject });
  });
}

export function asBytes(value) {
  if (Object.prototype.toString.call(value) === '[object ArrayBuffer]') return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new Error('宿主未返回二进制字节');
}

export async function readMiniFile(fs, filePath) {
  return asBytes((await invoke(fs, 'readFile', { filePath })).data);
}

export function createMiniTransport(api, baseUrl) {
  const base = assetBaseUrl(baseUrl);
  if (typeof api?.request !== 'function') throw new Error('小游戏缺少原生 request 接口');
  async function get(path, responseType) {
    let response;
    try {
      response = await invoke(api, 'request', { url: base + path, method: 'GET', dataType: 'text', responseType });
    } catch (error) {
      throw transportFailure('小游戏资源请求失败 ', error);
    }
    if (!Number.isInteger(response?.statusCode) || response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error('小游戏资源请求失败，HTTP ' + String(response?.statusCode));
    }
    return response.data;
  }
  return {
    async readCurrent(scope) {
      const data = await get(currentPath(scope), 'text');
      if (typeof data === 'string') return data;
      // 个别宿主强制解析外层 JSON；payload 字符串仍包含发行时签名的原始清单文本。
      if (data && typeof data.payload === 'string' && typeof data.signature === 'string' && typeof data.keyId === 'string') {
        return JSON.stringify({ keyId: data.keyId, payload: data.payload, signature: data.signature });
      }
      throw new Error('小游戏返回了无法读取的签名信封');
    },
    async readObject(_scope, hash) {
      return asBytes(await get(objectPath(hash), 'arraybuffer'));
    },
  };
}

export function checkedScopeKey(key) {
  if (typeof key !== 'string') throw new TypeError('发行范围必须是字符串');
  const [app, target, channel, abi] = key.split('/');
  if (scopePath({ app, target, channel, abi: Number(abi) }) !== key) throw new Error('本地缓存范围不合法');
  return key;
}

function isMissing(error) {
  if (error?.code === 'ENOENT' || error?.errno === 1300002 || error?.errCode === 1300002) return true;
  const message = errorText(error);
  return !/permission|denied|quota|授权|权限/i.test(message) &&
    /\b(?:ENOENT|no such file or directory|file (?:not exist(?:s)?|does not exist|not found))\b|文件不存在/i.test(message);
}

function exists(error) {
  return error?.code === 'EEXIST' || error?.errno === 1301005 || error?.errCode === 1301005 || /\b(?:EEXIST|file (?:already )?exists)\b/i.test(errorText(error));
}

function sameBytes(left, right) {
  return left.length === right.length && left.every((byte, index) => right[index] === byte);
}

export function createMiniStore(api, { singleRuntime = false } = {}) {
  return fileStore(api, singleRuntime, false);
}

export function createMiniBusinessStore(api) {
  return fileStore(api, false, true);
}

function fileStore(api, singleRuntime, business) {
  const root = api?.env?.USER_DATA_PATH;
  const fs = api?.getFileSystemManager?.();
  const required = ['readFile', 'writeFile', 'mkdir', 'rename', 'unlink'];
  if (typeof root !== 'string' || !root || !fs || required.some((name) => typeof fs[name] !== 'function') ||
      typeof api.getStorageSync !== 'function' || typeof api.setStorageSync !== 'function') {
    throw new Error('小游戏缺少持久化文件系统或同步存储');
  }
  const canMaintain = singleRuntime === true && typeof fs.readdir === 'function' &&
    typeof fs.stat === 'function' && typeof api.removeStorageSync === 'function';
  // 独占维护的命名空间不能与旧版插件或没有锁的宿主共享文件。
  const namespace = business ? 'update-kit/business-v2' : canMaintain ? 'update-kit/managed-v1' : 'update-kit/v1';
  const directory = root.replace(/\/+$/, '') + '/' + namespace;
  const headKey = (scope) => namespace + '/' + checkedScopeKey(scope) + '/head';
  const absent = Symbol('missing storage key');
  function storedValue(key) {
    const value = api.getStorageSync(key);
    if (value === '') return absent;
    if (value != null) return value;
    // 部分宿主以 null 或 undefined 表示缺键；能查询键列表时还可区分已经存入的空值。
    const present = typeof api.getStorageInfoSync === 'function' && api.getStorageInfoSync().keys.includes(key);
    return present ? value : absent;
  }
  function revisionPath(base, revision) {
    if (!business) return base + '.' + revision + '.blob';
    // 微信原生音频等解码器用实际文件后缀判断格式，修复副本仍保留规范后缀。
    const dot = base.lastIndexOf('.');
    return base.slice(0, dot) + '.' + revision + base.slice(dot);
  }
  function blobLocation(scope, hash) {
    // 业务文件由 format 2 协议给出规范相对路径，旧版仍只接收摘要。
    const path = business ? hash : objectPath(hash);
    if (business && !path.split('/').every(safeName)) throw new Error('小游戏缓存路径不合法');
    const relative = checkedScopeKey(scope) + '/' + path;
    const base = directory + '/' + relative;
    const key = namespace + '/' + relative;
    const revision = storedValue(key);
    if (revision === absent) return { base, key, filePath: base };
    if (typeof revision !== 'string' || !/^[a-z0-9]+-[a-z0-9]+-[a-z0-9]+$/.test(revision)) {
      return { base, key, filePath: null };
    }
    return { base, key, filePath: revisionPath(base, revision) };
  }
  function readHead(key) {
    const value = storedValue(key);
    return value === absent ? null : storedHead(value);
  }
  async function readBlob(filePath) {
    try {
      return await readMiniFile(fs, filePath);
    } catch (error) {
      if (isMissing(error)) return null;
      throw new Error('读取小游戏缓存失败 ' + errorText(error));
    }
  }
  async function discard(filePath) {
    try {
      await invoke(fs, 'unlink', { filePath });
    } catch (error) {
      if (!isMissing(error)) throw new Error('清理小游戏临时文件失败 ' + errorText(error));
    }
  }
  async function unlinkObject(filePath) {
    try {
      const { stats } = await invoke(fs, 'stat', { path: filePath });
      if (typeof stats?.isFile === 'function' && !stats.isFile()) return;
      if (!Number.isSafeInteger(stats?.size) || stats.size < 0) throw new Error('文件大小无效');
      await invoke(fs, 'unlink', { filePath });
      return stats.size;
    } catch (error) {
      if (!isMissing(error)) throw new Error('清理小游戏缓存失败 ' + errorText(error));
    }
  }
  async function sweep(scope, retained) {
    const relativeDir = checkedScopeKey(scope) + '/objects';
    const dirPath = directory + '/' + relativeDir;
    const counts = { deletedFiles: 0, deletedBytes: 0 };
    let files;
    try {
      ({ files } = await invoke(fs, 'readdir', { dirPath }));
    } catch (error) {
      if (isMissing(error)) return counts;
      throw new Error('列出小游戏缓存失败 ' + errorText(error));
    }
    const groups = new Map();
    for (const name of files) {
      const match = /^([a-f0-9]{64})(?:\.[a-z0-9]+-[a-z0-9]+-[a-z0-9]+\.(?:tmp|blob))?$/.exec(name);
      if (!match) continue;
      const hash = match[1];
      if (!groups.has(hash)) groups.set(hash, []);
      groups.get(hash).push(name);
    }
    for (const [hash, siblings] of groups) {
      let kept;
      if (retained.has(hash)) {
        const { filePath } = blobLocation(scope, hash);
        // 活动摘要的指针损坏或副本缺失时，保留它的所有残存文件，交给后续修复。
        if (filePath === null) continue;
        kept = filePath.slice(dirPath.length + 1);
        if (!siblings.includes(kept)) continue;
      } else {
        const key = namespace + '/' + relativeDir + '/' + hash;
        if (storedValue(key) !== absent) api.removeStorageSync(key);
      }
      for (const name of siblings) {
        if (name === kept) continue;
        const size = await unlinkObject(dirPath + '/' + name);
        if (size === undefined) continue;
        counts.deletedFiles++;
        counts.deletedBytes += size;
      }
    }
    return counts;
  }
  return {
    ...(business ? {
      async acquireBoot(scope) {
        const release = await acquireRuntimeLock(directory + '/' + checkedScopeKey(scope), 'exclusive');
        if (!release) throw new Error('Hotfix boot busy');
        return release;
      },
      blobPath(scope, path) { return blobLocation(scope, path).filePath; },
      async deleteBlob(scope, path) {
        const { filePath } = blobLocation(scope, path);
        if (filePath !== null) await discard(filePath);
      },
    } : {}),
    maintenance: canMaintain ? {
      acquire: (scope, mode) => acquireRuntimeLock(directory + '/' + checkedScopeKey(scope), mode),
      sweep,
    } : undefined,
    async readHead(scope) { return readHead(headKey(scope)); },
    async swapHead(scope, expected, next) {
      const key = headKey(scope);
      // 宿主同一个 JS 实例内，同步读写之间没有可交错的 await。
      if (readHead(key) !== expected) return false;
      api.setStorageSync(key, next);
      return true;
    },
    async readBlob(scope, hash) {
      const { filePath } = blobLocation(scope, hash);
      return filePath === null ? null : readBlob(filePath);
    },
    async writeBlob(scope, hash, bytes) {
      const { base, key, filePath } = blobLocation(scope, hash);
      const dirPath = base.slice(0, base.lastIndexOf('/'));
      try {
        await invoke(fs, 'mkdir', { dirPath, recursive: true });
      } catch (error) {
        if (!exists(error)) throw new Error('创建小游戏缓存目录失败 ' + errorText(error));
      }
      const revision = [Date.now(), ++temporaryFile, Math.floor(Math.random() * 0x100000000)]
        .map((part) => part.toString(36)).join('-');
      const temp = base + '.' + revision + '.tmp';
      // 原生 API 接受整个 ArrayBuffer；调用方传入子视图时只落盘其覆盖的区间。
      const data = Uint8Array.from(bytes).buffer;
      try {
        await invoke(fs, 'writeFile', { filePath: temp, data });
        if (business) {
          const staged = await readBlob(temp);
          if (!staged || !sameBytes(staged, bytes)) throw new Error('小游戏暂存文件与已校验内容不一致');
        }
        if (filePath !== null) {
          try {
            await invoke(fs, 'rename', { oldPath: temp, newPath: filePath });
            return;
          } catch (conflict) {
            if (!exists(conflict)) throw conflict;
          }
          const current = await readBlob(filePath);
          if (current && sameBytes(current, new Uint8Array(data))) {
            await discard(temp);
            return;
          }
        }
        // 指针损坏或宿主拒绝覆盖旧对象。落完整副本后再原子发布新指针。
        const repaired = revisionPath(base, revision);
        await invoke(fs, 'rename', { oldPath: temp, newPath: repaired });
        try {
          api.setStorageSync(key, revision);
        } catch (error) {
          await discard(repaired);
          throw error;
        }
      } catch (error) {
        try {
          await discard(temp);
        } catch (cleanup) {
          throw new Error(errorText(error) + '。' + errorText(cleanup));
        }
        throw new Error('写入小游戏缓存失败 ' + errorText(error));
      }
    },
  };
}

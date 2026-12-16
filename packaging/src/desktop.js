import { mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { checkResponse, createBusinessFileHost, readFileBundle } from './business-files.js';
import { storedHead } from './cache-lifecycle.js';
import { checkedScopeKey } from './mini.js';
import { decodeUtf8 } from './hotfix/utf8.js';
import { fileStatus, makeMirrorDirectory, replaceHead } from './publish/files.js';

async function requestBytes(fetch, url, options) {
  const { cache, limit, signal } = options;
  const response = await fetch(url, { method: 'GET', redirect: 'error', credentials: 'omit', cache, signal });
  const reader = response.body?.getReader();
  const cancel = () => reader?.cancel().catch(() => {});
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    if (response.redirected) throw new Error('Hotfix redirect rejected');
    const length = checkResponse(response.status, name => response.headers.get(name), options);
    const parts = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error('Hotfix size limit exceeded');
      parts.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { bytes.set(part, offset); offset += part.length; }
    return { bytes, length };
  } catch (error) {
    await cancel();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader?.releaseLock();
  }
}

function absolute(root) {
  if (typeof root !== 'string' || !root) throw new TypeError('Expected a private desktop directory');
  return resolve(root);
}

async function directory(path) {
  const info = await fileStatus(path);
  if (info && !info.isDirectory()) throw new Error('Expected real directory ' + path);
  return !!info;
}

// 相对路径只来自协议。读写都要逐段检查，禁止借已有软链穿出私有目录或首包。
async function locate(root, relative, create = false) {
  const parts = relative.split('/');
  const name = parts.pop();
  let parent = root;
  if (create) parent = await makeMirrorDirectory(root, parts);
  else for (const part of parts) {
    parent = join(parent, part);
    if (!await directory(parent)) return null;
  }
  const path = join(parent, name);
  const info = await fileStatus(path);
  if (info && !info.isFile()) throw new Error('Expected regular file ' + path);
  return !create && !info ? null : { path, info };
}

async function readBytes(root, relative, limit) {
  const entry = await locate(root, relative);
  if (!entry || entry.info.size > limit) return null;
  return new Uint8Array(await readFile(entry.path));
}

function desktopStore(directoryPath) {
  const root = absolute(directoryPath);
  const privateRoot = join(root, '.update-kit-business-v2');
  async function cache(scope) {
    const key = checkedScopeKey(scope);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await directory(root);
    await mkdir(privateRoot, { recursive: true, mode: 0o700 });
    await directory(privateRoot);
    return makeMirrorDirectory(privateRoot, key.split('/'));
  }

  // 操作系统随进程退出释放 SQLite 文件锁，不用 PID、心跳或删除过期锁文件。
  async function lock(dir, name, wait) {
    const { path } = await locate(dir, name, true);
    const db = new DatabaseSync(path);
    for (;;) {
      try { db.exec('BEGIN EXCLUSIVE'); break; }
      catch (error) {
        // CAS 必须比较实际入口。让出事件循环，允许同进程的持锁者完成异步改名。
        if (wait && error.errcode === 5) { await delay(1); continue; } // SQLITE_BUSY
        db.close();
        if (error.errcode === 5) throw new Error('Hotfix boot busy');
        throw error;
      }
    }
    let held = true;
    return () => {
      if (held) db.close();
      held = false;
    };
  }
  async function head(dir) {
    const entry = await locate(dir, 'head');
    if (!entry) return null;
    const bytes = await readFile(entry.path);
    try { return decodeUtf8(bytes); }
    catch { return storedHead(null); }
  }
  return {
    async acquireBoot(scope) {
      return lock(await cache(scope), 'boot.sqlite', false);
    },
    async readHead(scope) { return head(await cache(scope)); },
    async swapHead(scope, expected, next) {
      const dir = await cache(scope);
      // 启动锁覆盖完整确认流程，独立的短事务还保护直接并发调用的 CAS。
      const release = await lock(dir, 'cas.sqlite', true);
      try {
        if (await head(dir) !== expected) return false;
        await replaceHead(join(dir, 'head'), next);
        return true;
      } finally { release(); }
    },
    async readBlob(scope, path, limit) { return readBytes(await cache(scope), path, limit); },
    async writeBlob(scope, path, bytes) {
      const file = await locate(await cache(scope), path, true);
      await replaceHead(file.path, bytes);
    },
    async deleteBlob(scope, path) {
      const entry = await locate(await cache(scope), path);
      if (entry) await rm(entry.path, { force: true });
    },
  };
}

export function createDesktopHotfixHost({ root, baseUrl, crypto, fetch = globalThis.fetch }) {
  if (typeof fetch !== 'function') throw new Error('Desktop hotfix requires fetch');
  return createBusinessFileHost({
    baseUrl, crypto, store: desktopStore(root),
    request: (url, options) => requestBytes(fetch, url, options),
  });
}

export async function readDesktopBundle(directoryPath) {
  const root = absolute(directoryPath);
  if (!await directory(root)) throw new Error('Missing desktop bundle ' + root);
  return readFileBundle((path, limit) => readBytes(root, path, limit));
}

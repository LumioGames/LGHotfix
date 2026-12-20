import { assetBaseUrl } from './asset-base.js';
import { checkedScopeKey } from './mini.js';
import { objectPath } from './protocol.js';
import { CLIENT_VERIFY_TOKEN } from './hotfix/internal.js';
import { bundledObjectPath, manifestPath, MAX_MANIFEST_BYTES, MAX_PROBE_BYTES, versionPath } from './hotfix/protocol.js';
import { decodeUtf8 } from './hotfix/utf8.js';

export function checkResponse(status, header, { limit, object }) {
  if (status !== 200 || header('content-range') != null) throw new Error('Hotfix HTTP ' + status);
  if (header('location') != null) throw new Error('Hotfix redirect rejected');
  const encoding = header('content-encoding');
  if (encoding && encoding.toLowerCase() !== 'identity') {
    if (object) throw new Error('Expected identity object encoding');
    // 压缩的清单和探针以解压后的字节计量，不能和传输长度比较。
    return;
  }
  const length = header('content-length');
  if (length == null) return;
  if (!/^\d+$/.test(length) || Number(length) > limit) throw new Error('Invalid hotfix Content-Length');
  return Number(length);
}

function file(scope, asset) {
  const key = checkedScopeKey(scope);
  const { sha256, size } = asset;
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid object size');
  return { key, path: bundledObjectPath(asset), sha256, size };
}

function manifestSize(size) {
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_MANIFEST_BYTES) throw new Error('Invalid manifest size');
}

export async function readFileBundle(read) {
  async function load(path, limit) {
    const bytes = await read(path, limit);
    if (!bytes || bytes.length > limit) throw new Error('Missing bundle file or size limit exceeded ' + path);
    return bytes;
  }
  const envelope = decodeUtf8(await load('version.json', MAX_PROBE_BYTES));
  const manifestBytes = await load('bundled-catalog.json', MAX_MANIFEST_BYTES);
  manifestSize(manifestBytes.length);
  return {
    envelope, manifestBytes,
    async read(asset) {
      const bytes = await load(bundledObjectPath(asset), asset.size);
      if (bytes.length !== asset.size) throw new Error('Bundled object size mismatch');
      return bytes;
    },
  };
}

export function createBusinessFileHost({ baseUrl, crypto, request, store }) {
  const base = assetBaseUrl(baseUrl);
  if (typeof crypto?.digest !== 'function') throw new Error('Missing hotfix digest');
  async function download(path, limit, hash, signal, object = false) {
    signal?.throwIfAborted();
    const cache = hash ? 'no-store' : 'no-cache';
    const { bytes, length } = await request(base + path, { signal, cache, limit, object });
    signal?.throwIfAborted();
    if (bytes.length > limit || (length != null && bytes.length !== length) || (hash && bytes.length !== limit)) {
      throw new Error('Hotfix size mismatch');
    }
    if (hash && await crypto.digest(bytes) !== hash) throw new Error('Hotfix SHA-256 mismatch');
    signal?.throwIfAborted();
    return bytes;
  }

  // 不把权限、磁盘和宿主错误降级成缓存未命中。
  async function verified({ key, path, sha256, size }) {
    const bytes = await store.readBlob(key, path, size ?? MAX_MANIFEST_BYTES);
    if (!bytes || (size === undefined ? !bytes.length || bytes.length > MAX_MANIFEST_BYTES : bytes.length !== size)) return null;
    return await crypto.digest(bytes) === sha256 ? bytes : null;
  }
  async function hasObject(scope, asset) {
    return await verified(file(scope, asset)) !== null;
  }
  return {
    acquireBoot: store.acquireBoot,
    readHead: store.readHead,
    async swapHead(scope, expected, next) {
      if (typeof next !== 'string' || !next) throw new Error('Invalid business head');
      return store.swapHead(scope, expected, next);
    },
    async readVersion(scope, signal) {
      return decodeUtf8(await download(versionPath(scope), MAX_PROBE_BYTES, null, signal));
    },
    async readManifest(hash, size, signal) {
      manifestSize(size);
      return download(manifestPath(hash), size, hash, signal);
    },
    async readCachedManifest(scope, hash) {
      return verified({ key: checkedScopeKey(scope), path: manifestPath(hash), sha256: hash });
    },
    async writeCachedManifest(scope, hash, raw) {
      const key = checkedScopeKey(scope);
      const path = manifestPath(hash);
      manifestSize(raw.byteLength);
      const bytes = new Uint8Array(raw);
      if (await crypto.digest(bytes) !== hash) throw new Error('Manifest SHA-256 mismatch');
      await store.writeBlob(key, path, bytes);
    },
    hasObject,
    verifyObject: hasObject,
    async obtainObject(scope, asset, { signal, onProgress } = {}) {
      signal?.throwIfAborted();
      const spec = file(scope, asset);
      if (!await verified(spec)) {
        const bytes = await download(objectPath(spec.sha256), spec.size, spec.sha256, signal, true);
        signal?.throwIfAborted();
        await store.writeBlob(spec.key, spec.path, bytes);
      }
      signal?.throwIfAborted();
      onProgress?.(spec.size);
    },
    async readObject(scope, asset, token) {
      const spec = file(scope, asset);
      if (token === CLIENT_VERIFY_TOKEN) {
        const bytes = await store.readBlob(spec.key, spec.path, spec.size);
        if (!bytes || bytes.length !== spec.size) throw new Error('Verified object unavailable ' + asset.sha256);
        return bytes;
      }
      const bytes = await verified(spec);
      if (!bytes) throw new Error('Verified object unavailable ' + asset.sha256);
      return bytes;
    },
    async invalidateObject(scope, asset) {
      const { key, path } = file(scope, asset);
      await store.deleteBlob(key, path);
    },
  };
}

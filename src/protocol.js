import { asHex, bindVerifier, isHex, safeName, utf8Bytes } from './crypto-utils.js';

const assetTypes = new Set([
  'application/json', 'application/octet-stream', 'text/plain', 'text/csv', 'text/vtt',
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp', 'image/ktx', 'image/ktx2',
  'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/flac', 'audio/ogg', 'audio/opus', 'audio/wav', 'audio/x-wav', 'audio/webm',
  'video/mp4', 'video/ogg', 'video/webm', 'font/otf', 'font/ttf', 'font/woff', 'font/woff2',
  'model/gltf+json', 'model/gltf-binary',
]);
const programFile = /\.(?:js|mjs|cjs|jsx|ts|tsx|wasm|lua|luau|html?|xhtml|svgz?|css|swf|apk|ipa|jar|class|dex|so|dll|dylib|exe)$/i;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkScope(scope) {
  if (!isRecord(scope)) throw new TypeError('缺少发行范围');
  for (const key of ['app', 'target', 'channel']) {
    if (!safeName(scope[key])) throw new Error('发行范围包含不安全的路径段 ' + key);
  }
  if (!Number.isSafeInteger(scope.abi) || scope.abi < 1) throw new Error('abi 必须是正整数');
}

export function scopePath(scope) {
  checkScope(scope);
  return [scope.app, scope.target, scope.channel, scope.abi].join('/');
}

export function currentPath(scope) {
  return 'channels/' + scopePath(scope) + '/current.json';
}

export function objectPath(hash) {
  if (!isHex(hash, 64)) throw new Error('SHA-256 必须是 64 位小写十六进制');
  return 'objects/' + hash;
}

/** 逻辑 ID 永远不拼入下载地址。与路径同形的标识仍采用可移植的段名，便于离线打包。 */
function checkId(id) {
  if (typeof id !== 'string' || !id.split('/').every(safeName) || programFile.test(id)) {
    throw new Error('不安全的资源 ID 或可执行文件后缀 ' + String(id));
  }
}

export function validateManifest(value, expectedScope) {
  checkScope(value);
  if (expectedScope !== undefined && scopePath(value) !== scopePath(expectedScope)) {
    throw new Error('清单的应用、平台、渠道或 ABI 不匹配');
  }
  if (value.format !== 1) throw new Error('不支持的更新协议版本');
  if (!Number.isSafeInteger(value.sequence) || value.sequence < 0) throw new Error('sequence 必须是非负安全整数');
  if (typeof value.release !== 'string' || !value.release.trim()) throw new Error('缺少 release 版本标签');
  if (!Array.isArray(value.assets)) throw new Error('assets 必须是资源列表');
  const ids = new Set();
  const sizes = new Map();
  const assets = [];
  for (const entry of value.assets) {
    if (!isRecord(entry)) throw new Error('资源条目必须是对象');
    const { id, type, size, sha256 } = entry;
    checkId(id);
    if (!assetTypes.has(type)) throw new Error('未支持的资源 MIME ' + String(type));
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('资源大小不合法 ' + id);
    if (!isHex(sha256, 64)) throw new Error('资源 SHA-256 不合法 ' + id);
    if (ids.has(id)) throw new Error('重复的资源 ID ' + id);
    if (sizes.has(sha256) && sizes.get(sha256) !== size) throw new Error('同一摘要声明了不同长度 ' + id);
    ids.add(id);
    sizes.set(sha256, size);
    assets.push(Object.freeze({ id, type, size, sha256 }));
  }
  const { format, app, target, channel, abi, sequence, release } = value;
  return Object.freeze({ format, app, target, channel, abi, sequence, release, assets: Object.freeze(assets) });
}

export async function verifyEnvelope(text, scope, crypto) {
  checkScope(scope);
  if (typeof text !== 'string') throw new TypeError('签名信封必须是 JSON 文本');
  const envelope = JSON.parse(text);
  if (!isRecord(envelope) || !safeName(envelope.keyId) || typeof envelope.payload !== 'string' || !isHex(envelope.signature, 128)) {
    throw new Error('签名信封格式无效');
  }
  const { keyId, payload, signature } = envelope;
  if ((await crypto.verify(keyId, utf8Bytes(payload), signature)) !== true) {
    throw new Error('清单签名无效或缺少受信的公钥 ' + keyId);
  }
  return validateManifest(JSON.parse(payload), scope);
}

export function createWebCrypto(keys, subtle = globalThis.crypto?.subtle) {
  if (!subtle || typeof subtle.digest !== 'function' || typeof subtle.importKey !== 'function' || typeof subtle.verify !== 'function') {
    throw new Error('当前宿主缺少 WebCrypto SubtleCrypto');
  }
  const imported = new WeakMap();
  return {
    async digest(bytes) {
      return asHex(new Uint8Array(await subtle.digest('SHA-256', bytes)));
    },
    verify: bindVerifier(keys, async (key, bytes, signature) => {
      if (!imported.has(key)) imported.set(key, subtle.importKey('raw', key, 'Ed25519', false, ['verify']));
      return subtle.verify('Ed25519', await imported.get(key), signature, bytes);
    }),
  };
}

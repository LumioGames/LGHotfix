import { hashes, verify } from '@noble/ed25519';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { asHex, bindVerifier } from './crypto-utils.js';

// noble 的同步 Ed25519 入口由调用方提供 SHA-512，以便没有 WebCrypto 的宿主按相同语义验签。
hashes.sha512 = sha512;

// 超过 512KB 的大资源在无 JIT 小游戏宿主（如 iOS 微信 JSC）上按 32KB 切片计算并让出事件循环，
// 将单次阻塞控制在 ~15ms 以内，避免主线程卡死；启动必需的清单/配表/字模（≤512KB）仍同步完成，零额外定时器开销。
const CHUNK_THRESHOLD = 524288;
const CHUNK_BYTES = 32768;

async function digestChunked(bytes) {
  const snapshot = new Uint8Array(bytes);
  const hash = sha256.create();
  for (let offset = 0; offset < snapshot.length; offset += CHUNK_BYTES) {
    hash.update(snapshot.subarray(offset, Math.min(offset + CHUNK_BYTES, snapshot.length)));
    if (offset + CHUNK_BYTES < snapshot.length) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return asHex(hash.digest());
}

export function createPortableCrypto(keys) {
  return {
    digest: (bytes) => (bytes.byteLength > CHUNK_THRESHOLD && typeof setTimeout === 'function'
      ? digestChunked(bytes)
      : asHex(sha256(bytes))),
    verify: bindVerifier(keys, (key, bytes, signature) => verify(signature, bytes, key, { zip215: false })),
  };
}

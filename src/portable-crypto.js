import { hashes, verify } from '@noble/ed25519';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { asHex, bindVerifier } from './crypto-utils.js';

// noble 的同步 Ed25519 入口由调用方提供 SHA-512，以便没有 WebCrypto 的宿主按相同语义验签。
hashes.sha512 = sha512;

export function createPortableCrypto(keys) {
  return {
    digest: (bytes) => asHex(sha256(bytes)),
    verify: bindVerifier(keys, (key, bytes, signature) => verify(signature, bytes, key, { zip215: false })),
  };
}

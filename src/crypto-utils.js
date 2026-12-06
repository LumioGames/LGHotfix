export function asHex(bytes) {
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

function hexBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function isHex(value, chars) {
  return typeof value === 'string' && value.length === chars && !/[^0-9a-f]/.test(value);
}

export function safeName(value) {
  return typeof value === 'string' && /^[a-z0-9]/i.test(value) && !/[^a-z0-9._-]/i.test(value) &&
    !value.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value);
}

/** 每个适配器只绑定首包给出的公钥。信封里的 keyId 只能用来从这份表取值。 */
export function bindVerifier(keys, verifyBytes) {
  if (keys === null || typeof keys !== 'object' || Array.isArray(keys)) {
    throw new TypeError('需要预置的 Ed25519 公钥表');
  }
  const trusted = new Map();
  for (const [id, key] of Object.entries(keys)) {
    if (!safeName(id) || !isHex(key, 64)) throw new Error('Ed25519 公钥 ID 或长度不合法');
    trusted.set(id, hexBytes(key));
  }
  return (keyId, bytes, signatureHex) => {
    const key = trusted.get(keyId);
    if (!key || !isHex(signatureHex, 128)) return false;
    return verifyBytes(key, bytes, hexBytes(signatureHex));
  };
}

/** 部分小游戏宿主只有 Uint8Array。for…of 按 Unicode 码点迭代，与 TextEncoder 的替换行为一致。 */
export function utf8Bytes(text) {
  if (typeof TextEncoder === 'function') return new TextEncoder().encode(text);
  const bytes = [];
  for (const char of text) {
    let code = char.codePointAt(0);
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code <= 0x7f) bytes.push(code);
    else if (code <= 0x7ff) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    else if (code <= 0xffff) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
  }
  return Uint8Array.from(bytes);
}

import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { createWebCrypto, currentPath, objectPath, scopePath, validateManifest, verifyEnvelope } from '@lumiogames/update-kit/protocol';
import { createPortableCrypto } from '@lumiogames/update-kit/portable-crypto';

const scope = { app: 'test-game', target: 'web', channel: 'stable', abi: 1 };
const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const item = { id: 'characters/ma/voice.mp3', type: 'audio/mpeg', size: 3, sha256: hash };
const manifest = { format: 1, ...scope, sequence: 7, release: '招呼语 🥞', assets: [item] };
const pair = generateKeyPairSync('ed25519');
const rawKey = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex');
const keys = { production: rawKey };
const payload = JSON.stringify(manifest, null, 2);
const signature = sign(null, Buffer.from(payload, 'utf8'), pair.privateKey).toString('hex');
const envelope = { keyId: 'production', payload, signature };
const serialized = JSON.stringify(envelope);

test('静态路径隔离应用、平台、渠道和资源 ABI', () => {
  assert.equal(scopePath(scope), 'test-game/web/stable/1');
  assert.equal(currentPath(scope), 'channels/test-game/web/stable/1/current.json');
  assert.equal(objectPath(hash), 'objects/' + hash);
  for (const segment of ['', '.', '..', 'a/b', 'a\\b', 'a%2fb', 'a?b', 'bad\n', 'https:']) {
    assert.throws(() => scopePath({ ...scope, app: segment }));
  }
  for (const abi of [-1, 0, 1.5, '1', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => scopePath({ ...scope, abi }));
  }
  for (const invalidHash of ['00', hash.toUpperCase(), hash + '/', hash + '\n']) {
    assert.throws(() => objectPath(invalidHash));
  }
});

test('清单保留稳定的逻辑 ID，返回独立、不可修改的会话目录', () => {
  const manifestCopy = structuredClone(manifest);
  const checked = validateManifest(manifestCopy, scope);
  assert.deepEqual(checked, manifest);
  manifestCopy.assets[0].id = 'changed';
  assert.deepEqual(checked, manifest);
  assert.throws(() => { checked.assets[0].size = 0; });
  assert.deepEqual(validateManifest({ ...manifest, sequence: 0, assets: [] }).assets, []);
});

test('发行范围拒绝大小写别名，标签、资源 ID 和签名 keyId 保留大小写', async () => {
  for (const key of ['app', 'target', 'channel']) {
    const other = { ...scope, [key]: scope[key].toUpperCase() };
    assert.throws(() => scopePath(other), /小写/);
    assert.throws(() => currentPath(other), /小写/);
    assert.throws(() => validateManifest({ ...manifest, ...other }), /小写/);
    assert.throws(() => validateManifest(manifest, other), /小写/);
  }
  const mixed = { ...manifest, release: 'Release-A', assets: [{ ...item, id: 'Locales/zh-CN.json', type: 'application/json' }] };
  const bytes = JSON.stringify(mixed);
  const keyId = 'ProductionKey';
  const signed = JSON.stringify({ keyId, payload: bytes, signature: sign(null, Buffer.from(bytes), pair.privateKey).toString('hex') });
  assert.deepEqual(await verifyEnvelope(signed, scope, createWebCrypto({ [keyId]: rawKey })), mixed);
});

test('校验资源 ID、类型、长度和重复引用', () => {
  const values = [
    { id: '' }, { id: '/absolute' }, { id: 'a//b' }, { id: 'a/../b' },
    { id: 'folder\\file' }, { id: 'folder/%2Fcode' }, { id: './a' }, { id: 'u?x=y' },
    { type: 'text/javascript' }, { type: 'text/html' }, { type: 'application/wasm' },
    { type: 'image/svg+xml' }, { id: 'code.JS', type: 'application/octet-stream' },
    { id: 'runtime.wasm', type: 'application/octet-stream' },
    { size: -1 }, { size: 0.5 }, { size: '3' }, { size: Number.MAX_SAFE_INTEGER + 1 }, { sha256: 'f' },
  ];
  for (const override of values) {
    assert.throws(() => validateManifest({ ...manifest, assets: [{ ...item, ...override }] }), JSON.stringify(override));
  }
  assert.throws(() => validateManifest({ ...manifest, assets: [item, item] }));
  const sameBytes = { ...item, id: 'characters/other' };
  assert.equal(validateManifest({ ...manifest, assets: [item, sameBytes] }).assets.length, 2);
  assert.throws(() => validateManifest({ ...manifest, assets: [item, { ...sameBytes, size: 5 }] }));
});

test('不接受协议版本、序列及签发范围错配', () => {
  for (const change of [{ format: 2 }, { sequence: -1 }, { sequence: '1' }, { sequence: NaN }, { release: '' }]) {
    assert.throws(() => validateManifest({ ...manifest, ...change }));
  }
  for (const change of [{ app: 'other' }, { target: 'steam' }, { channel: 'test' }, { abi: 2 }]) {
    assert.throws(() => validateManifest(manifest, { ...scope, ...change }));
  }
});

for (const [name, create] of [['WebCrypto', createWebCrypto], ['portable', createPortableCrypto]]) {
  test(name + ' 用包内公钥验证 Node 签名和非 ASCII 原文，按字节计算 SHA-256', async () => {
    const crypto = create(keys);
    assert.equal(await crypto.digest(Uint8Array.of(97, 98, 99)), hash);
    assert.deepEqual(await verifyEnvelope(serialized, scope, crypto), manifest);
    const altered = { ...envelope, payload: JSON.stringify(manifest) };
    await assert.rejects(verifyEnvelope(JSON.stringify(altered), scope, crypto));
    const other = { ...envelope, payload: payload.replace('招呼语', '换词') };
    await assert.rejects(verifyEnvelope(JSON.stringify(other), scope, crypto));
  });

  test(name + ' 校验签名编码和内置公钥，拒绝错误范围和未知 keyId', async () => {
    const crypto = create(keys);
    for (const changed of [
      { signature: 'gg' }, { signature: signature.toUpperCase() },
      { signature: '00'.repeat(64) }, { keyId: 'toString' }, { keyId: 'missing' },
    ]) {
      await assert.rejects(verifyEnvelope(JSON.stringify({ ...envelope, ...changed }), scope, crypto));
    }
    await assert.rejects(verifyEnvelope(serialized, { ...scope, target: 'wechat' }, crypto));
    assert.throws(() => create({ ...keys, invalid: 'a' }));
    const inherited = Object.create({ oldKey: rawKey });
    const untrusted = create(inherited);
    assert.equal(await untrusted.verify('oldKey', Buffer.from(payload), signature), false);
  });
}

test('小游戏缺少 TextEncoder、WebCrypto 时便携入口仍能验证中文和四字节字形', () => {
  const portable = import.meta.resolve('@lumiogames/update-kit/portable-crypto');
  const protocol = import.meta.resolve('@lumiogames/update-kit/protocol');
  const script = [
    'delete globalThis.TextEncoder; delete globalThis.crypto;',
    'const { createPortableCrypto } = await import(process.argv[1]);',
    'const { verifyEnvelope } = await import(process.argv[2]);',
    'const [serialized, scope, keys] = JSON.parse(process.argv[3]);',
    'const result = await verifyEnvelope(serialized, scope, createPortableCrypto(keys));',
    'process.stdout.write(result.release);',
  ].join('\n');
  const release = execFileSync(process.execPath, [
    '--input-type=module', '-e', script, portable, protocol, JSON.stringify([serialized, scope, keys]),
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(release, manifest.release);
});

test('信封需对应唯一的 UTF-8 字节串，不能将已签名的替换字符换成孤立代理项', async () => {
  const text = JSON.stringify({ ...manifest, release: '\ufffd' });
  const signature = sign(null, Buffer.from(text), pair.privateKey).toString('hex');
  const changed = JSON.stringify({ keyId: 'production', payload: text.replace('\ufffd', '\ud800'), signature });
  await assert.rejects(verifyEnvelope(changed, scope, createWebCrypto(keys)));
});

test('portable crypto 对超过 512KB 的大资源分片计算 SHA-256、期间让出事件循环且不受原缓冲区修改影响', async () => {
  const crypto = createPortableCrypto(keys);
  const big = new Uint8Array(600 * 1024);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 0xff;
  const expected = createHash('sha256').update(big).digest('hex');
  let timerFired = false;
  setTimeout(() => { timerFired = true; }, 0);
  const pending = crypto.digest(big);
  // 发起后立即篡改原缓冲区，分片校验必须使用发起时的原子快照
  big.fill(0);
  const actual = await pending;
  assert.equal(actual, expected);
  assert.equal(timerFired, true, '分片计算期间必须让出事件循环');
});

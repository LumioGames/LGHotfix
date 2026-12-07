import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../packaging/bin/game-update.js', import.meta.url))
const scope = { app: 'kitchen', target: 'web', channel: 'stable', abi: 1 }
const head = 'channels/kitchen/web/stable/1/current.json'
const hash = data => createHash('sha256').update(data).digest('hex')
const jsonAt = async path => JSON.parse(await readFile(path, 'utf8'))

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'update-publisher-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const key = join(root, 'signing.pem')
  const keys = join(root, 'public.json')
  const us = join(root, 'us')
  const cn = join(root, 'cn')
  const run = (...args) => exec(process.execPath, [cli, ...args], {
    cwd: root, env: { ...process.env, UPDATE_KIT_SIGNING_KEY_FILE: key },
  })
  const keygen = (...destinations) => run('keygen', '--private', destinations[0] ?? key,
    '--public', destinations[1] ?? keys, '--key-id', 'release')
  await keygen()
  const pack = async (sequence, text, name = String(sequence)) => {
    const source = join(root, 'source-' + name)
    const out = join(root, 'package-' + name)
    await mkdir(source)
    await writeFile(join(source, 'image.png'), Buffer.from([137, 80, 78, 71]))
    await writeFile(join(source, 'note.json'), JSON.stringify({ text }))
    await writeFile(join(source, 'release.json'), JSON.stringify({
      ...scope, sequence, release: '切版-' + name, keyId: 'release',
      assets: [
        { id: 'characters/a', type: 'image/png', file: 'image.png' },
        { id: 'notes', type: 'application/json', file: 'note.json' },
        { id: 'characters/b', type: 'image/png', file: 'image.png' },
      ],
    }))
    await run('pack', '--config', join(source, 'release.json'), '--out', out)
    return out
  }
  const publish = (dir, ...mirrors) => run('publish', '--keys', keys, '--from', dir,
    ...mirrors.flatMap(path => ['--mirror', path]))
  const rollback = (from, sequence, out) => run('rollback', '--from', from, '--sequence', String(sequence), '--out', out)
  return { root, key, keys, us, cn, run, keygen, pack, publish, rollback }
}

test('密钥用独占私密文件创建，已有的私钥和公钥都不会被替换', async t => {
  const f = await fixture(t)
  const original = await readFile(f.key)
  const publicBytes = await readFile(f.keys)
  if (process.platform !== 'win32') assert.equal((await stat(f.key)).mode & 0o077, 0)
  await assert.rejects(f.keygen())
  const newPrivate = join(f.root, 'newPrivate.pem')
  await assert.rejects(f.keygen(newPrivate, f.keys))
  await assert.rejects(stat(newPrivate), { code: 'ENOENT' })
  assert.deepEqual(await readFile(f.key), original)
  assert.deepEqual(await readFile(f.keys), publicBytes)
})

test('构建用 Ed25519 签精确 UTF-8 清单，中文、哈希和独立读取的 catalog 一致，重复内容只放一份', async t => {
  const f = await fixture(t)
  const pkg = await f.pack(7, '开摊')
  const envelope = await jsonAt(join(pkg, 'manifest.json'))
  const catalog = await jsonAt(join(pkg, 'catalog.json'))
  const rawKey = (await jsonAt(f.keys)).release
  const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(rawKey, 'hex').toString('base64url') }, format: 'jwk' })
  assert.ok(verify(null, Buffer.from(envelope.payload), publicKey, Buffer.from(envelope.signature, 'hex')))
  assert.equal(envelope.keyId, 'release')
  assert.deepEqual(JSON.parse(envelope.payload), catalog)
  assert.equal(catalog.assets.length, 3)
  assert.equal(catalog.release, '切版-7')
  assert.equal((await readdir(join(pkg, 'objects'))).length, 2)
  for (const asset of catalog.assets) {
    const data = await readFile(join(pkg, 'objects', asset.sha256))
    assert.equal(data.byteLength, asset.size)
    assert.equal(hash(data), asset.sha256)
  }
  assert.deepEqual((await readdir(pkg)).sort(), ['catalog.json', 'manifest.json', 'objects'])
})

test('双源同时备齐不可变对象，幂等发布且可以补齐上次只切了一边的入口', async t => {
  const f = await fixture(t)
  const first = await f.pack(1, '第一版')
  const second = await f.pack(2, '第二版')
  await f.publish(first, f.us, f.cn)
  const before = await readFile(join(f.cn, head))
  await f.publish(second, f.us)
  assert.deepEqual(await readFile(join(f.cn, head)), before)
  await f.publish(second, f.us, f.cn)
  await f.publish(second, f.cn, f.us)
  const expected = await readFile(join(second, 'manifest.json'))
  for (const mirror of [f.cn, f.us]) {
    assert.deepEqual(await readFile(join(mirror, head)), expected)
    assert.deepEqual(await readFile(join(mirror, 'releases/kitchen/web/stable/1/2.json')), expected)
    assert.deepEqual(await readFile(join(mirror, 'releases/kitchen/web/stable/1/1.json')), before)
    assert.equal((await readdir(join(mirror, 'objects'))).length, 3)
  }
})

test('任何镜像有错误的不可变内容时两边都保持旧入口，错误排除后可继续', async t => {
  const f = await fixture(t)
  const old = await f.pack(1, 'old')
  const next = await f.pack(2, 'new')
  await f.publish(old, f.cn, f.us)
  const nextEntry = (await jsonAt(join(next, 'catalog.json'))).assets.find(a => a.id === 'notes')
  const damaged = join(f.us, 'objects', nextEntry.sha256)
  await writeFile(damaged, Buffer.alloc(nextEntry.size, 33))
  await assert.rejects(f.publish(next, f.cn, f.us))
  for (const mirror of [f.cn, f.us]) assert.deepEqual(await readFile(join(mirror, head)), await readFile(join(old, 'manifest.json')))
  await rm(damaged)
  await f.publish(next, f.cn, f.us)
  assert.deepEqual(await readFile(join(f.us, head)), await readFile(join(next, 'manifest.json')))
})

test('发布拒绝签名被改、其他公钥和源目录中内容损坏的版本', async t => {
  const f = await fixture(t)
  const pkg = await f.pack(1, '原文')
  const original = await readFile(join(pkg, 'manifest.json'), 'utf8')
  const envelope = JSON.parse(original)
  envelope.payload = envelope.payload.replace('切版', '修订')
  await writeFile(join(pkg, 'manifest.json'), JSON.stringify(envelope))
  await assert.rejects(f.publish(pkg, f.cn, f.us))
  await writeFile(join(pkg, 'manifest.json'), original)
  const wrongKeys = join(f.root, 'other.json')
  await f.keygen(join(f.root, 'other.pem'), wrongKeys)
  await assert.rejects(f.run('publish', '--keys', wrongKeys, '--from', pkg, '--mirror', f.us))
  const asset = (await jsonAt(join(pkg, 'catalog.json'))).assets[0]
  await writeFile(join(pkg, 'objects', asset.sha256), Buffer.alloc(asset.size))
  await assert.rejects(f.publish(pkg, f.cn, f.us))
  await assert.rejects(stat(join(f.us, head)), { code: 'ENOENT' })
})

test('重复序号同内容幂等、异内容失败，较早版本不能晚到覆盖', async t => {
  const f = await fixture(t)
  const newer = await f.pack(2, 'new')
  const older = await f.pack(1, 'old')
  const conflict = await f.pack(2, 'bad', 'other')
  await f.publish(newer, f.us, f.cn)
  await assert.rejects(f.publish(older, f.us, f.cn))
  await assert.rejects(f.publish(conflict, f.us, f.cn))
  for (const mirror of [f.us, f.cn]) assert.deepEqual(await readFile(join(mirror, head)), await readFile(join(newer, 'manifest.json')))
})

test('两个独立进程以相反镜像顺序并发发布，最终两个入口都指向高序号', async t => {
  const f = await fixture(t)
  const [second, third] = await Promise.all([f.pack(2, '2'), f.pack(3, '3')])
  const outcomes = await Promise.allSettled([f.publish(second, f.cn, f.us), f.publish(third, f.us, f.cn)])
  assert.equal(outcomes[1].status, 'fulfilled', String(outcomes[1].reason))
  for (const mirror of [f.us, f.cn]) assert.deepEqual(await readFile(join(mirror, head)), await readFile(join(third, 'manifest.json')))
})

test('回滚验证原有签名和素材，用新序号重新签发旧资源', async t => {
  const f = await fixture(t)
  const one = await f.pack(1, '旧')
  const two = await f.pack(2, '新')
  await f.publish(two, f.cn, f.us)
  const out = join(f.root, 'rollback')
  await assert.rejects(f.rollback(one, 1, out))
  await f.rollback(one, 3, out)
  await f.publish(out, f.cn, f.us)
  const previous = await jsonAt(join(one, 'catalog.json'))
  assert.deepEqual(await jsonAt(join(out, 'catalog.json')), { ...previous, sequence: 3 })
  const sigPath = join(one, 'manifest.json')
  const envelope = await jsonAt(sigPath)
  envelope.payload = envelope.payload.replace('切版', '伪造')
  await writeFile(sigPath, JSON.stringify(envelope))
  await assert.rejects(f.rollback(one, 4, join(f.root, 'fake')))
  await assert.rejects(stat(join(f.root, 'fake')), { code: 'ENOENT' })
})

test('无效清单和误选签名私钥的构建均不产生新发布包，不覆盖已存在文件', async t => {
  const f = await fixture(t)
  const config = join(f.root, 'config.json')
  const out = join(f.root, 'invalid')
  const base = { ...scope, sequence: 1, release: 'bad', keyId: 'release' }
  for (const asset of [
    { id: 'identity', type: 'application/octet-stream', file: 'signing.pem' },
    { id: '../unsafe', type: 'image/png', file: 'public.json' },
    { id: 'program', type: 'application/javascript', file: 'public.json' },
  ]) {
    await writeFile(config, JSON.stringify({ ...base, assets: [asset] }))
    await assert.rejects(f.run('pack', '--config', config, '--out', out))
    await assert.rejects(stat(out), { code: 'ENOENT' })
  }
  await mkdir(out)
  await writeFile(join(out, 'keep'), 'user')
  await writeFile(config, JSON.stringify({ ...base, assets: [] }))
  await assert.rejects(f.run('pack', '--config', config, '--out', out))
  assert.equal(await readFile(join(out, 'keep'), 'utf8'), 'user')
})

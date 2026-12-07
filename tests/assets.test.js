import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createAssets } from '@lumiogames/update-kit/assets'

const scope = { app: 'demo', target: 'web', channel: 'stable', abi: 1 }
const text = new TextEncoder()
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const crypto = {
  digest,
  verify: (keyId, bytes, signature) =>
    keyId === 'production' && verify(null, bytes, publicKey, Buffer.from(signature, 'hex')),
}

function envelope(manifest) {
  const payload = JSON.stringify(manifest)
  const signature = sign(null, text.encode(payload), privateKey).toString('hex')
  return JSON.stringify({ keyId: 'production', payload, signature })
}

function release(sequence, files, options = {}) {
  const objects = new Map()
  const assets = Object.entries(files).map(([id, contents]) => {
    const bytes = text.encode(contents)
    const sha256 = digest(bytes)
    objects.set(sha256, bytes)
    return { id, type: 'application/json', size: bytes.length, sha256 }
  })
  const manifest = { format: 1, ...scope, sequence, release: 'v' + sequence, assets, ...options }
  return { manifest, signed: envelope(manifest), objects }
}

function memoryStore() {
  const heads = new Map()
  const blobs = new Map()
  return {
    heads, blobs,
    async readHead(key) { return heads.get(key) ?? null },
    async swapHead(key, expected, next) {
      if ((heads.get(key) ?? null) !== expected) return false
      heads.set(key, next)
      return true
    },
    async readBlob(key, hash) { return blobs.get(key + '/' + hash) ?? null },
    async writeBlob(key, hash, bytes) { blobs.set(key + '/' + hash, new Uint8Array(bytes)) },
  }
}

function fixture(bundled = release(0, { 'voices/hello': 'hi', price: '1' }), store = memoryStore()) {
  const scope = { app: bundled.manifest.app, target: bundled.manifest.target, channel: bundled.manifest.channel, abi: bundled.manifest.abi }
  const remote = {
    value: bundled,
    downloads: [],
    async readCurrent() { return remote.value.signed },
    async readObject(scope, hash) {
      remote.downloads.push(hash)
      if (!remote.value.objects.has(hash)) throw new Error('404')
      return remote.value.objects.get(hash)
    },
  }
  const options = {
    scope, bundled: bundled.manifest, store, crypto, transport: remote,
    async readBundled(id) {
      const asset = bundled.manifest.assets.find((entry) => entry.id === id)
      return bundled.objects.get(asset.sha256)
    },
  }
  return { bundled, store, remote, options, create: () => createAssets(options) }
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function readText(session, id) {
  return new TextDecoder().decode(await session.read(id))
}

test('首包离线可读，未知资源有说明，读取方不能改写随后看到的基础字节', async () => {
  const f = fixture()
  f.remote.readCurrent = () => { throw new Error('离线') }
  const session = await f.create().open()
  assert.equal(session.source, 'bundled')
  assert.equal(session.warning, undefined)
  const bytes = await session.read('price')
  bytes[0] = 9
  assert.equal(await readText(session, 'price'), '1')
  await assert.rejects(session.read('missing'), /missing/)
})

test('更新只取变化的摘要，复用改名的首包素材；每局的清单固定', async () => {
  const f = fixture()
  const updates = f.create()
  const old = await updates.open()
  f.remote.value = release(1, { renamed: 'hi', price: '22', duplicate: '22' })
  const result = await updates.stage()
  assert.deepEqual(result, { status: 'ready', sequence: 1, downloadedBytes: 2, downloadedFiles: 1 })
  const changed = await updates.open()
  assert.equal(changed.source, 'cache')
  assert.equal(await readText(changed, 'duplicate'), '22')
  assert.equal(await readText(changed, 'renamed'), 'hi')
  await assert.rejects(changed.read('voices/hello'), /voices\/hello/)
  assert.equal(await readText(old, 'price'), '1')
  assert.deepEqual(await updates.stage(), { status: 'current', sequence: 1, downloadedBytes: 0, downloadedFiles: 0 })
  f.remote.value = release(2, { price: '3' })
  await updates.stage()
  assert.equal(await readText(changed, 'price'), '22')
  assert.equal(await readText(await updates.open(), 'price'), '3')
})

test('篡改、跨渠道清单均不能下载文件或替换当前版本', async () => {
  const f = fixture()
  const updates = f.create()
  f.remote.value = release(1, { price: '2' })
  await updates.stage()
  const bad = release(2, { price: '3' })
  const signed = JSON.parse(bad.signed)
  signed.payload = signed.payload.replace('"v2"', '"v3"')
  for (const invalid of [
    { ...bad, signed: JSON.stringify(signed) },
    release(2, { price: '3' }, { target: 'different' }),
    release(2, { price: '3' }, { channel: 'test' }),
    release(2, { price: '3' }, { abi: 2 }),
  ]) {
    f.remote.value = invalid
    await assert.rejects(updates.stage())
    assert.equal(f.remote.downloads.length, 1)
    assert.equal((await updates.open()).manifest.sequence, 1)
  }
})

test('拒绝同序冲突，发现更低序号照常使用已安装版本', async () => {
  const f = fixture()
  const updates = f.create()
  f.remote.value = release(3, { price: '3' })
  await updates.stage()
  f.remote.value = release(3, { price: '4' })
  await assert.rejects(updates.stage())
  f.remote.value = release(2, { price: '2' })
  assert.equal((await updates.stage()).status, 'superseded')
  assert.equal(await readText(await updates.open(), 'price'), '3')
  assert.equal(f.remote.downloads.length, 1)
})

test('商店包升级后，旧缓存不能取代新首包或降级版本下限', async () => {
  const store = memoryStore()
  const old = fixture(undefined, store)
  old.remote.value = release(2, { price: '2' })
  await old.create().stage()
  const fresh = fixture(release(4, { price: '4' }), store)
  const updates = fresh.create()
  assert.equal(await readText(await updates.open(), 'price'), '4')
  fresh.remote.value = release(3, { price: '3' })
  assert.equal((await updates.stage()).status, 'superseded')
  fresh.remote.value = release(4, { price: 'bad' })
  await assert.rejects(updates.stage())
  fresh.remote.value = release(5, { price: '5' })
  await updates.stage()
  assert.equal(await readText(await updates.open(), 'price'), '5')
})

test('取资源失败、摘要或长度错误、写盘配额不足都保留上个完整版本', async () => {
  for (const failure of ['network', 'digest', 'size', 'quota']) {
    const f = fixture()
    const updates = f.create()
    f.remote.value = release(1, { price: '11' })
    await updates.stage()
    f.remote.value = release(2, { price: '22' })
    const { sha256 } = f.remote.value.manifest.assets[0]
    if (failure === 'network') f.remote.value.objects.clear()
    if (failure === 'digest') f.remote.value.objects.set(sha256, text.encode('xx'))
    if (failure === 'size') f.remote.value.objects.set(sha256, text.encode('x'))
    if (failure === 'quota') f.store.writeBlob = async () => { throw new Error('quota') }
    await assert.rejects(updates.stage())
    assert.equal(await readText(await updates.open(), 'price'), '11')
  }
})

test('验证接入方对每个资源的业务约束，复用相同摘要也分别校验各 ID', async () => {
  const f = fixture()
  const updates = createAssets({ ...f.options, validateAsset(asset, bytes) {
    if (asset.id === 'invalid') throw new Error('bad schema')
    bytes.fill(0)
  } })
  for (const files of [{ renamed: 'hi', invalid: 'hi' }, { first: 'new', invalid: 'new' }]) {
    f.remote.value = release(1, files)
    await assert.rejects(updates.stage(), /bad schema/)
    assert.equal(await readText(await updates.open(), 'price'), '1')
  }
  f.remote.value = release(2, { first: 'new' })
  await updates.stage()
  assert.equal(await readText(await updates.open(), 'first'), 'new')
})

test('重新打开时识别已提交但有字节损坏或被清理的缓存，同一签名版本可修复', async () => {
  for (const evicted of [false, true]) {
    const f = fixture()
    const updates = f.create()
    f.remote.value = release(1, { price: '22', unchanged: 'hi' })
    await updates.stage()
    const key = [...f.store.blobs.keys()].find(k => k.endsWith(digest(text.encode('22'))))
    if (evicted) f.store.blobs.delete(key)
    else f.store.blobs.set(key, text.encode('xx'))
    const playable = await updates.open()
    assert.equal(playable.source, 'bundled')
    assert.ok(playable.warning)
    assert.equal(await readText(playable, 'price'), '1')
    const repaired = await updates.stage()
    assert.equal(repaired.downloadedFiles, 1)
    assert.equal(repaired.downloadedBytes, 2)
    const repairedSession = await updates.open()
    assert.equal(repairedSession.source, 'cache')
    assert.equal(await readText(repairedSession, 'price'), '22')
  }
})

test('无效的缓存清单与无法读取数据库都能给出原因并打开首包', async () => {
  const f = fixture()
  const updates = f.create()
  f.remote.value = release(1, { price: '22' })
  await updates.stage()
  const [key] = f.store.heads.keys()
  f.store.heads.set(key, '{')
  assert.ok((await updates.open()).warning)
  await updates.stage()
  assert.equal(await readText(await updates.open(), 'price'), '22')
  f.store.readHead = async () => { throw new Error('database unavailable') }
  const offline = await updates.open()
  assert.match(offline.warning, /database unavailable/)
  assert.equal(await readText(offline, 'price'), '1')
})

test('两个窗口交错下载时，迟到的低序版本不能覆盖已提交的新发行', async () => {
  const store = memoryStore()
  const slow = fixture(undefined, store)
  const fast = fixture(undefined, store)
  slow.remote.value = release(1, { price: 'slow' })
  fast.remote.value = release(2, { price: 'fast' })
  const entered = deferred()
  const resume = deferred()
  const original = slow.remote.readObject
  slow.remote.readObject = async (...args) => {
    entered.resolve()
    await resume.promise
    return original(...args)
  }
  const slowStage = slow.create().stage()
  await entered.promise
  await fast.create().stage()
  resume.resolve()
  assert.equal((await slowStage).status, 'superseded')
  assert.equal(await readText(await slow.create().open(), 'price'), 'fast')
})

test('同一实例的并发 stage 共享一次下载', async () => {
  const f = fixture()
  f.remote.value = release(1, { price: '22' })
  const updates = f.create()
  await Promise.all([updates.stage(), updates.stage()])
  assert.equal(f.remote.downloads.length, 1)
})

test('分批下载时断线，已校验对象供下一次继续使用', async () => {
  const f = fixture()
  const updates = f.create()
  const release1 = release(1, { first: 'one', second: 'two' })
  f.remote.value = release1
  const second = release1.manifest.assets[1].sha256
  release1.objects.delete(second)
  await assert.rejects(updates.stage())
  assert.equal((await updates.open()).source, 'bundled')
  release1.objects.set(second, text.encode('two'))
  const repaired = await updates.stage()
  assert.equal(repaired.downloadedFiles, 1)
  assert.equal(repaired.downloadedBytes, 3)
})

test('检查已是当前版时另一个窗口完成更新，报告真正的已安装序号', async () => {
  const store = memoryStore()
  const slow = fixture(undefined, store)
  const fast = fixture(undefined, store)
  slow.remote.value = release(1, { price: 'one' })
  fast.remote.value = release(2, { price: 'two' })
  await slow.create().stage()
  const entered = deferred()
  const resume = deferred()
  const checking = createAssets({ ...slow.options, async validateAsset() {
    entered.resolve()
    await resume.promise
  } }).stage()
  await entered.promise
  await fast.create().stage()
  resume.resolve()
  const result = await checking
  assert.equal(result.status, 'superseded')
  assert.equal(result.sequence, 2)
})

test('宿主可从另一个执行上下文提供字节，内容依然按摘要校验', async () => {
  const f = fixture()
  f.remote.value = release(1, { price: '22' })
  f.remote.readObject = async () => runInNewContext('new Uint8Array([50, 50])')
  await f.create().stage()
  assert.equal(await readText(await f.create().open(), 'price'), '22')
})

test('安装包某素材无法读取时，可用同摘要的已验证下载件修复', async () => {
  const f = fixture()
  const readBundled = f.options.readBundled
  f.options.readBundled = id => {
    if (id === 'voices/hello') throw new Error('missing built-in clip')
    return readBundled(id)
  }
  f.remote.value = release(1, { renamed: 'hi', price: '22' })
  const updates = f.create()
  const staged = await updates.stage()
  assert.equal(staged.downloadedFiles, 2)
  assert.equal(await readText(await updates.open(), 'renamed'), 'hi')
})

test('两个窗口并发到相同序号不同清单时，冲突的一方报错', async () => {
  const store = memoryStore()
  const left = fixture(undefined, store)
  const right = fixture(undefined, store)
  left.remote.value = release(1, { price: 'left' })
  right.remote.value = release(1, { price: 'right' })
  const results = await Promise.allSettled([left.create().stage(), right.create().stage()])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  const success = results[0].status === 'fulfilled' ? 'left' : 'right'
  assert.equal(await readText(await left.create().open(), 'price'), success)
})

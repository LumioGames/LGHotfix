import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { inflateSync } from 'node:zlib'
import { createAssets } from '@lumiogames/update-kit/assets'
import { createHttpTransport } from '@lumiogames/update-kit/browser'
import { createWebCrypto, currentPath, objectPath, verifyEnvelope } from '@lumiogames/update-kit/protocol'
import { fixtureRelease } from './fixtures.mjs'
import { deviceStore, localOrigin } from './local-host.mjs'

const execute = promisify(execFile)
const cli = fileURLToPath(new URL('../bin/game-update.js', import.meta.resolve('@lumiogames/update-kit')))
const scope = { app: 'example', target: 'web', channel: 'stable', abi: 1 }
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))

async function sameMirrors(origins, crypto, sequence) {
  const transports = origins.map(origin => createHttpTransport(origin.url))
  const [cn, us] = await Promise.all(transports.map(t => t.readCurrent(scope)))
  assert.equal(cn, us)
  const manifest = await verifyEnvelope(cn, scope, crypto)
  assert.equal(manifest.sequence, sequence)
  for (const asset of manifest.assets) {
    const [a, b] = await Promise.all(transports.map(t => t.readObject(scope, asset.sha256)))
    assert.deepEqual(a, b)
    assert.equal(a.byteLength, asset.size)
    assert.equal(await crypto.digest(a), asset.sha256)
  }
  return manifest
}

async function checkContent(session, fixture) {
  for (const [id, bytes] of fixture.bytes) assert.deepEqual(Buffer.from(await session.read(id)), bytes, id)
  const image = Buffer.from(await session.read('image/customer'))
  const scanline = inflateSync(image.subarray(41, 41 + image.readUInt32BE(33)))
  assert.equal(scanline.length, 4)
  const audio = Buffer.from(await session.read('audio/greeting'))
  assert.equal(audio.toString('ascii', 8, 12), 'WAVE')
  assert.equal(audio.readUInt32LE(40), audio.length - 44)
  const json = async id => JSON.parse(new TextDecoder().decode(await session.read(id)))
  const { caption } = await json('text/dialogue')
  const glyphs = await json('font/glyphs')
  for (const char of caption) assert.ok(glyphs[char], '字幕缺字 ' + char)
}

async function checkPrograms(origin, mirrorPath) {
  const { createProgramUpdates, platformPolicy } = await import('@lumiogames/update-kit/program')
  const path = join(mirrorPath, 'build.json')
  await writeFile(path, JSON.stringify({ build: 'client-A' }))
  let activations = 0
  // Node 没有页面导航，宿主把它绑定为可观测的回调。实际网页接 location.reload。
  const web = createProgramUpdates({
    target: 'web', currentBuild: 'client-A',
    readWebBuild: async () => {
      const response = await fetch(new URL('build.json', origin.url), { cache: 'no-cache', redirect: 'error' })
      if (!response.ok) throw new Error('构建入口请求失败 ' + response.status)
      return (await response.json()).build
    },
    reload() { activations++ },
  })
  const before = (await web.check()).status
  await writeFile(path, JSON.stringify({ build: 'client-B' }))
  const after = (await web.check()).status
  assert.deepEqual([before, after], ['current', 'ready'])
  assert.equal(activations, 0)
  await web.activate()
  assert.equal(activations, 1)
  const wechat = platformPolicy('wechat').program
  const steam = (await createProgramUpdates({ target: 'steam' }).check()).status
  assert.equal(wechat, 'manager')
  assert.equal(steam, 'managed')
  return { web: [before, after], activations, wechat, steam }
}

/** 两个静态根与两个设备缓存都在临时目录。样例可以在解包后的独立 npm 包里运行。 */
export async function verifyUpdateKit(report = () => {}) {
  const root = await mkdtemp(join(tmpdir(), 'game-update-acceptance-'))
  const mirrors = ['cn', 'us'].map(name => join(root, name))
  const origins = []
  let store
  let damagedStore
  try {
    const key = join(root, 'key.pem')
    const keys = join(root, 'public.json')
    const run = (...args) => execute(process.execPath, [cli, ...args], {
      cwd: root, env: { ...process.env, UPDATE_KIT_SIGNING_KEY_FILE: key },
    })
    const publish = dir => run('publish', '--from', dir, '--keys', keys, '--mirror', mirrors[0], '--mirror', mirrors[1])
    await run('keygen', '--private', key, '--public', keys, '--key-id', 'qa')
    const crypto = createWebCrypto(await readJson(keys))
    const [a, b] = await Promise.all([fixtureRelease(root, scope, 1), fixtureRelease(root, scope, 2)])
    const first = join(root, 'pack-a')
    const second = join(root, 'pack-b')
    await run('pack', '--config', a.config, '--out', first)
    await run('pack', '--config', b.config, '--out', second)
    await publish(first)
    for (const path of mirrors) origins.push(await localOrigin(path, currentPath(scope)))
    const [cn, us] = origins
    const bundled = await readJson(join(first, 'catalog.json'))
    await sameMirrors(origins, crypto, 1)

    function install(cache, origin) {
      return createAssets({
        scope, bundled, crypto, store: cache, transport: createHttpTransport(origin.url),
        readBundled(id) {
          const bytes = a.bytes.get(id)
          if (!bytes) throw new Error('安装包没有资源 ' + id)
          return bytes
        },
      })
    }
    const database = join(root, 'device.sqlite')
    store = deviceStore(database)
    let updates = install(store, us)
    const original = await updates.open()
    assert.equal(original.source, 'bundled')
    await checkContent(original, a)
    await publish(second)
    const desired = await sameMirrors(origins, crypto, 2)
    report('两个本地 HTTP 源均通过签名、文件字节与摘要核验。')

    const oldHashes = new Set(bundled.assets.map(asset => asset.sha256))
    const changes = desired.assets.filter(asset => !oldHashes.has(asset.sha256))
    const initialRequests = us.state.requests.length
    const upgraded = await updates.stage()
    assert.equal(upgraded.status, 'ready')
    assert.equal(upgraded.downloadedFiles, changes.length)
    assert.equal(upgraded.downloadedBytes, changes.reduce((sum, asset) => sum + asset.size, 0))
    const requests = us.state.requests.slice(initialRequests).filter(path => path.startsWith('objects/'))
    assert.deepEqual(requests.sort(), changes.map(asset => objectPath(asset.sha256)).sort())
    await checkContent(original, a)
    await checkContent(await updates.open(), b)
    report('设备下载了 ' + changes.length + ' 个变动对象，共 ' + upgraded.downloadedBytes + ' 字节。原会话仍显示旧图和旧字幕。')

    damagedStore = deviceStore(join(root, 'other-device.sqlite'))
    const damagedDevice = install(damagedStore, cn)
    cn.state.damaged = objectPath(desired.assets.find(asset => asset.id === 'image/customer').sha256)
    await assert.rejects(damagedDevice.stage(), /校验|SHA|摘要/i)
    const afterRejection = await damagedDevice.open()
    assert.equal(afterRejection.manifest.sequence, 1)
    await checkContent(afterRejection, a)
    cn.state.damaged = null
    assert.equal((await damagedDevice.stage()).status, 'ready')
    await checkContent(await damagedDevice.open(), b)
    us.state.offline = true
    await assert.rejects(updates.stage(), /503/)
    store.close()
    store = undefined
    store = deviceStore(database)
    updates = install(store, us)
    const offlineRequests = us.state.requests.length
    const offline = await updates.open()
    assert.equal(offline.source, 'cache')
    assert.equal(offline.manifest.sequence, 2)
    await checkContent(offline, b)
    assert.equal(us.state.requests.length, offlineRequests)
    us.state.offline = false
    report('断网重开磁盘缓存可使用新版。另一台设备拒绝损坏图片，在文件恢复后重新检查成功。')

    const rollback = join(root, 'pack-rollback')
    await run('rollback', '--from', first, '--sequence', '3', '--out', rollback)
    await publish(rollback)
    await sameMirrors(origins, crypto, 3)
    const restored = await updates.stage()
    assert.equal(restored.downloadedFiles, 0)
    assert.equal(restored.downloadedBytes, 0)
    const final = await updates.open()
    assert.equal(final.manifest.sequence, 3)
    await checkContent(final, a)
    await checkContent(offline, b)
    report('回滚清单序号为 3，设备复用已有素材，新增下载 0 字节。')

    const program = await checkPrograms(us, mirrors[1])
    report('网页识别程序构建变化并在显式激活后调用导航。微信与 Steam 的宿主策略已核对。')
    return {
      regions: ['cn', 'us'], downloadedIds: changes.map(asset => asset.id).sort(), downloadedBytes: upgraded.downloadedBytes,
      sequences: { initial: bundled.sequence, oldSession: original.manifest.sequence, offline: offline.manifest.sequence,
        afterRejection: afterRejection.manifest.sequence, rollback: final.manifest.sequence },
      rollbackDownloads: restored.downloadedFiles, program,
    }
  } finally {
    store?.close()
    damagedStore?.close()
    await Promise.all(origins.map(origin => origin.close()))
    await rm(root, { recursive: true, force: true })
  }
}

const entryPath = process.argv[1] && await realpath(process.argv[1]).catch(() => null)
if (entryPath && entryPath === await realpath(fileURLToPath(import.meta.url))) {
  await verifyUpdateKit(line => console.log(line))
  console.log('verify OK')
}

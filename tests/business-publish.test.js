import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, sign, webcrypto } from 'node:crypto'
import fs, { copyFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createWebCrypto, objectPath, verifySignedPayload } from '../packaging/src/protocol.js'
import { bundledObjectPath, manifestPath, verifyManifest, verifyProbe, versionPath } from '../packaging/src/hotfix/protocol.js'
import { createBusinessVM } from '../packaging/src/hotfix/vm.js'
import { publishRelease } from '../packaging/src/publish/mirrors.js'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../packaging/bin/game-update.js', import.meta.url))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const targets = ['web', 'lumio', 'ios-app-store', 'google-play', 'pc-direct', 'wechat']
const scope = { app: 'business', channel: 'test', abi: 2 }
const logic = { id: 'game/frame', kind: 'bytecode', file: 'frame.ts', type: 'application/vnd.lumio.lgbc',
  ext: 'lgbc', group: 'boot', deps: ['map/one'] }
const map = { id: 'map/one', file: 'one.map', type: 'application/octet-stream', ext: 'bin', group: 'boot', deps: [] }
const label = { id: 'text/label', file: 'menu.txt', fileByTarget: { wechat: 'zh.txt' },
  type: 'text/plain', ext: 'txt', group: 'boot', deps: [] }
const program = 'export function frame() { return input("orders") + 5 }'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'business-publish-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const key = join(root, 'qa.pem')
  const keys = join(root, 'keys.json')
  const source = join(root, 'source')
  await mkdir(source)
  const run = (...args) => exec(process.execPath, [cli, ...args], {
    cwd: root, env: { PATH: process.env.PATH, TMPDIR: tmpdir(), UPDATE_KIT_SIGNING_KEY_FILE: key },
  })
  await run('keygen', '--private', key, '--public', keys, '--key-id', 'qa')
  const crypto = createWebCrypto(JSON.parse(await readFile(keys, 'utf8')), webcrypto.subtle)
  async function signed(value) {
    const payload = JSON.stringify(value)
    const signature = sign(null, Buffer.from(payload), await readFile(key)).toString('hex')
    return JSON.stringify({ keyId: 'qa', payload, signature }) + '\n'
  }
  await writeFile(join(source, logic.file), program)
  await writeFile(join(source, map.file), Uint8Array.of(0, 255, 17))
  await writeFile(join(source, label.file), 'Order')
  await writeFile(join(source, 'zh.txt'), '点单')
  const config = { format: 2, ...scope, sequence: 1, release: 'breakfast', minProgramVersion: '1.2.3',
    targets, keyId: 'qa', allowBytecode: true, groups: { boot: { policy: 'required', bundled: true } },
    assets: [logic, map, label] }
  const mirrors = ['cn', 'global'].map(name => join(root, name))
  async function pack(changes = {}, name = 'out') {
    const file = join(source, 'config.json')
    await writeFile(file, JSON.stringify({ ...config, ...changes }))
    const output = join(root, name)
    await run('pack', '--config', file, '--out', output)
    return output
  }
  const publish = from => run('publish', '--keys', keys, '--from', from, ...mirrors.flatMap(dir => ['--mirror', dir]))
  const rollback = (from, n) => run('rollback', '--from', from, '--sequence', String(n), '--out', join(root, 'back'))
  async function opened(dir, target) {
    const cdn = join(dir, 'cdn-release')
    const text = await readFile(join(cdn, 'version.json'), 'utf8')
    const probe = await verifyProbe(text, { ...scope, target }, crypto)
    const bytes = await readFile(join(cdn, manifestPath(probe.manifestSha256)))
    const manifest = await verifyManifest(bytes, probe, crypto, false, true)
    return { cdn, text, probe, manifest, bytes }
  }
  async function checkHeads(dir, selected = targets) {
    for (const target of selected) {
      const expected = await readFile(join(dir, target, 'cdn-release/version.json'))
      for (const mirror of mirrors) assert.deepEqual(await readFile(join(mirror, versionPath({ ...scope, target }))), expected)
    }
  }
  return { root, source, key, keys, crypto, signed, pack, publish, rollback, opened, mirrors, checkHeads }
}

test('one CLI pack signs six probes and an exact target list, shares objects and projects passive data only', async t => {
  const f = await fixture(t)
  const out = await f.pack()
  const index = await verifySignedPayload(await readFile(join(out, 'targets.json'), 'utf8'), f.crypto)
  assert.deepEqual(index.targets.map(entry => entry.target), targets)
  const probes = new Set()
  const programs = new Set()
  const objects = new Set()
  for (const { target, probeSha256 } of index.targets) {
    const dir = join(out, target)
    const { cdn, text, manifest, bytes } = await f.opened(dir, target)
    const bundle = join(dir, 'client-bundle')
    assert.equal(digest(text), probeSha256)
    probes.add(JSON.parse(text).signature)
    assert.deepEqual(await readFile(join(bundle, 'bundled-catalog.json')), bytes)
    assert.equal(await readFile(join(bundle, 'version.json'), 'utf8'), text)
    assert.equal((await readdir(join(cdn, 'objects'))).length, 3)
    for (const asset of manifest.assets) {
      const path = join(cdn, objectPath(asset.sha256))
      const content = await readFile(path)
      assert.equal(digest(content), asset.sha256)
      assert.deepEqual(await readFile(join(bundle, bundledObjectPath(asset))), content)
      objects.add(asset.sha256)
      if (asset.id === logic.id) {
        programs.add(asset.sha256)
        assert.equal(createBusinessVM(content).frame({ orders: 3 }).result, 8)
        assert.ok((await stat(path)).nlink >= targets.length)
      } else if (asset.id === map.id) assert.deepEqual([...content], [0, 255, 17])
      else {
        assert.equal(asset.id, label.id)
        assert.equal(asset.type, label.type)
        assert.equal(content.toString(), target === 'wechat' ? '点单' : 'Order')
      }
    }
  }
  assert.equal(probes.size, 6)
  assert.equal(programs.size, 1)
  assert.equal(objects.size, 4)
  await f.publish(out)
  await f.checkHeads(out)
  for (const mirror of f.mirrors) {
    assert.deepEqual(new Set(await readdir(join(mirror, 'objects'))), objects)
    assert.equal((await readdir(join(mirror, 'manifests'))).length, 6)
  }
})

test('all targets and mirrors finish staging before promotion, then retry, reject conflicts and sign a higher rollback', async t => {
  const f = await fixture(t)
  const one = await f.pack()
  await f.publish(one)
  await writeFile(join(f.source, logic.file), program.replace('+ 5', '+ 9'))
  const two = await f.pack({ sequence: 2 }, 'two')
  const last = await f.opened(join(two, targets.at(-1)), targets.at(-1))
  const broken = join(f.mirrors[1], manifestPath(last.probe.manifestSha256))
  await writeFile(broken, Buffer.alloc(last.bytes.length))
  await assert.rejects(f.publish(two), /SHA-256/)
  await f.checkHeads(one)
  for (const mirror of f.mirrors) assert.equal((await readdir(join(mirror, 'objects'))).length, 5)
  await rm(broken)
  const late = await fs.realpath(dirname(join(f.mirrors[1], versionPath({ ...scope, target: targets.at(-1) }))))
  const open = fs.open
  const fault = t.mock.method(fs, 'open', async (path, flags, mode) => {
    if (flags === 'wx' && dirname(path) === late) throw new Error('last head not writable')
    return open(path, flags, mode)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(publishRelease(two, f.keys, f.mirrors), /last head not writable/)
  } finally {
    fault.mock.restore()
    syncBuiltinESMExports()
  }
  await f.checkHeads(one)
  for (const mirror of f.mirrors) {
    for (const target of targets) {
      assert.deepEqual(await readdir(dirname(join(mirror, versionPath({ ...scope, target })))), ['version.json'])
    }
  }
  await f.publish(two)
  await f.publish(two)
  await f.checkHeads(two)
  const conflict = await f.pack({ sequence: 2, minProgramVersion: '2.0.0' }, 'conflict')
  await assert.rejects(f.publish(conflict), /冲突/)
  await assert.rejects(f.publish(one), /序号/)
  await assert.rejects(f.rollback(one, 1), /序号/)
  await f.checkHeads(two)
  await f.rollback(one, 3)
  const back = join(f.root, 'back')
  for (const target of targets) {
    const old = await f.opened(join(one, target), target)
    const now = await f.opened(join(back, target), target)
    assert.deepEqual(now.manifest, { ...old.manifest, sequence: 3 })
    assert.equal(now.probe.minProgramVersion, old.probe.minProgramVersion)
    assert.notEqual(now.text, old.text)
  }
  await f.publish(back)
  await f.checkHeads(back)
  for (const mirror of f.mirrors) assert.equal((await readdir(join(mirror, 'objects'))).length, 5)
  const path = objectPath(digest(Uint8Array.of(0, 255, 17)))
  const original = join(one, 'web/cdn-release', path)
  const independent = join(back, 'web/cdn-release', path)
  const expected = await readFile(original)
  await writeFile(original, 'damaged source')
  assert.deepEqual(await readFile(independent), expected)
  for (const mirror of f.mirrors) assert.deepEqual(await readFile(join(mirror, path)), expected)
  await writeFile(join(f.mirrors[0], path), 'damaged mirror')
  assert.deepEqual(await readFile(join(f.mirrors[1], path)), expected)
  assert.deepEqual(await readFile(independent), expected)
})

test('publish and rollback fail closed on missing, altered, substituted or linked target releases and damaged bundles', async t => {
  const f = await fixture(t)
  const selected = ['web', 'wechat']
  const one = await f.pack({ targets: selected })
  await writeFile(join(f.source, 'zh.txt'), '下单')
  const other = await f.pack({ targets: selected }, 'other')
  async function reject() {
    await assert.rejects(f.publish(one))
    await assert.rejects(f.rollback(one, 2))
    await assert.rejects(stat(join(f.root, 'back')), { code: 'ENOENT' })
    for (const mirror of f.mirrors) await assert.rejects(stat(mirror), { code: 'ENOENT' })
  }
  const index = join(one, 'targets.json')
  const original = await readFile(index)
  const envelope = JSON.parse(original)
  const payload = JSON.parse(envelope.payload)
  payload.targets.pop()
  await writeFile(index, JSON.stringify({ ...envelope, payload: JSON.stringify(payload) }))
  await reject()
  await rm(index)
  await reject()
  await cp(join(one, 'web/cdn-release'), one, { recursive: true })
  await reject()
  for (const name of ['version.json', 'objects', 'manifests']) await rm(join(one, name), { recursive: true })
  await writeFile(index, original)
  const wechat = join(one, 'wechat')
  const saved = join(f.root, 'saved')
  await rename(wechat, saved)
  await reject()
  await symlink(saved, wechat, 'junction')
  await reject()
  await rm(wechat)
  await rename(join(other, 'wechat'), wechat)
  await reject()
  await rename(wechat, join(other, 'wechat'))
  await rename(saved, wechat)
  const { cdn, text } = await f.opened(wechat, 'wechat')
  await writeFile(join(cdn, 'version.json'), text + ' ')
  await reject()
  await writeFile(join(cdn, 'version.json'), text)
  await writeFile(join(wechat, 'client-bundle/bundled-catalog.json'), '{}')
  await reject()
})

test('even valid signatures cannot mix different programs or bless malformed bytecode for rollback', async t => {
  const f = await fixture(t)
  const targets = ['web', 'wechat']
  const one = await f.pack({ targets })
  await writeFile(join(f.source, logic.file), program.replace('+ 5', '+ 9'))
  const other = await f.pack({ targets }, 'another')
  const readIndex = async dir => verifySignedPayload(await readFile(join(dir, 'targets.json'), 'utf8'), f.crypto)
  const mixed = await readIndex(one)
  mixed.targets[1] = (await readIndex(other)).targets[1]
  await rename(join(one, 'wechat'), join(f.root, 'saved'))
  await rename(join(other, 'wechat'), join(one, 'wechat'))
  await writeFile(join(one, 'targets.json'), await f.signed(mixed))
  await assert.rejects(f.publish(one), /代码/)
  await assert.rejects(f.rollback(one, 2), /代码/)
  // 模拟另一制作端签发了摘要正确、指令无效的二进制。不能继续用它回滚或发布。
  const { cdn, manifest, probe } = await f.opened(join(one, 'web'), 'web')
  const code = manifest.assets.find(asset => asset.kind === 'bytecode')
  const bad = Buffer.alloc(code.size)
  const sha256 = digest(bad)
  await writeFile(join(cdn, objectPath(sha256)), bad)
  const bytes = Buffer.from(JSON.stringify(manifest).replace(code.sha256, sha256) + '\n')
  const manifestSha256 = digest(bytes)
  await writeFile(join(cdn, manifestPath(manifestSha256)), bytes)
  await writeFile(join(cdn, 'version.json'), await f.signed({ ...probe, manifestSha256 }))
  await assert.rejects(f.publish(cdn), /bytecode/i)
  await assert.rejects(f.rollback(cdn, 2), /bytecode/i)
})

test('source validation rejects invalid targets, paths, projections, ambiguous files and unauthorized or malformed code', async t => {
  const f = await fixture(t)
  await writeFile(join(f.source, 'invalid.lgbc'), 'not bytecode')
  await writeFile(join(f.source, 'hack.ts'), 'export function frame() { return globalThis.answer }')
  await writeFile(join(f.root, 'outside.txt'), 'outside')
  await symlink(join(f.root, 'outside.txt'), join(f.source, 'escape.txt'))
  await copyFile(f.key, join(f.source, 'secret.lgbc'))
  const data = changes => ({ assets: [{ ...label, ...changes }] })
  const code = changes => ({ assets: [{ ...logic, ...changes }, map] })
  for (const [changes, expected] of [
    [{ target: 'web' }, /target/], [{ targets: [] }, /target/], [{ targets: ['web', 'web'] }, /target/],
    [{ targets: ['../web'] }, /target/], [{ targets: ['unity-windows'] }, /target/],
    [{ format: 1, target: 'web', assets: [map] }, /target/],
    [{ format: 1, targets: undefined, target: 'web', assets: [label] }, /fileByTarget/],
    [{ allowBytecode: 'true' }, /allowBytecode|Bytecode/], [{ allowBytecode: false, allowScripts: true }, /allowBytecode|Bytecode/],
    [code({ file: 'invalid.lgbc' }), /bytecode/i], [code({ file: 'hack.ts' }), /frame.ts/],
    [code({ file: 'secret.lgbc' }), /私钥/], [code({ file: 'one.map' }), /lgbc/],
    [code({ fileByTarget: { wechat: 'hack.ts' } }), /fileByTarget/],
    [data({ fileByTarget: { steam: 'zh.txt' } }), /fileByTarget/],
    [data({ fileByTarget: { wechat: { file: 'zh.txt' } } }), /file/],
    [data({ fileByTarget: { wechat: '../outside.txt' } }), /路径|目录/],
    [data({ file: 'escape.txt' }), /目录/], [data({ fileByTarget: { wechat: 'frame.ts' } }), /frame\.ts/],
    [{ assets: [label], rules: [{ match: 'zh.txt', group: 'boot', type: 'text/plain', ext: 'txt' }] }, /重复/],
    [{ targets: undefined, target: 'web', assets: [label] }, /fileByTarget/],
  ]) {
    await assert.rejects(f.pack(changes), expected)
    await assert.rejects(stat(join(f.root, 'out')), { code: 'ENOENT' })
  }
})

test('a one-target data batch and a legacy single-target directory keep distinct layouts and scope rules', async t => {
  const f = await fixture(t)
  const data = { assets: [map, label], allowBytecode: false }
  const batch = await f.pack({ ...data, targets: ['wechat'] })
  assert.deepEqual((await readdir(batch)).sort(), ['targets.json', 'wechat'])
  await f.publish(batch)
  await f.checkHeads(batch, ['wechat'])
  await writeFile(join(f.root, 'legacy.txt'), 'legacy')
  const oldLabel = { ...label, fileByTarget: undefined, file: '../legacy.txt' }
  const legacy = await f.pack({ ...data, targets: undefined, target: 'web', assets: [oldLabel] }, 'legacy')
  const { manifest, cdn } = await f.opened(legacy, 'web')
  assert.equal(manifest.assets[0].sha256, digest('legacy'))
  await f.publish(cdn)
})

test('single-target bytecode accepts verified .lgbc, keeps the original layout and rejects program files as data', async t => {
  const f = await fixture(t)
  const single = { targets: undefined, target: 'web', assets: [logic, map] }
  const out = await f.pack(single)
  assert.deepEqual((await readdir(out)).sort(), ['cdn-release', 'client-bundle'])
  const { manifest, cdn } = await f.opened(out, 'web')
  const bytecode = manifest.assets.find(asset => asset.kind === 'bytecode')
  await copyFile(join(cdn, objectPath(bytecode.sha256)), join(f.source, 'precompiled.lgbc'))
  const precompiled = { ...single, assets: [{ ...logic, file: 'precompiled.lgbc' }, map] }
  const second = await f.pack(precompiled, 'binary')
  assert.deepEqual((await f.opened(second, 'web')).manifest, manifest)
  await f.publish(join(second, 'cdn-release'))
  await f.rollback(cdn, 2)
  await f.publish(join(f.root, 'back/cdn-release'))
  await assert.rejects(f.pack({ ...single, assets: [{ ...map, file: 'frame.ts' }] }, 'invalid'), /frame\.ts/)
  await assert.rejects(f.pack({ ...precompiled, allowBytecode: false }, 'invalid'), /Bytecode|allowBytecode/)
})

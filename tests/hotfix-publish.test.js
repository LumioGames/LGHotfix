import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, webcrypto } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createWebCrypto } from '@lumiogames/update-kit/protocol'
import { bundledObjectPath, manifestPath, verifyManifest, verifyProbe, versionPath } from '@lumiogames/update-kit/hotfix/protocol'

const exec = promisify(execFile)
const cli = fileURLToPath(new URL('../packaging/bin/game-update.js', import.meta.url))
const scope = { app: 'demo', target: 'web', abi: 1, channel: 'live' }
const keyId = 'test-key'
const head = versionPath(scope)
const saved = seq => 'releases/demo/web/live/1/' + seq + '.json'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'hotfix-publish-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const privateKey = join(root, 'signing.key')
  const keys = join(root, 'keys.json')
  const env = { ...process.env, UPDATE_KIT_SIGNING_KEY_FILE: privateKey,
    AWS_ACCESS_KEY_ID: 'local-only', AWS_SECRET_ACCESS_KEY: 'local-only', AWS_EC2_METADATA_DISABLED: 'true' }
  delete env.AWS_PROFILE
  delete env.AWS_SESSION_TOKEN
  const run = (...args) => exec(process.execPath, [cli, ...args], { env, cwd: root })
  await run('keygen', '--key-id', keyId, '--private', privateKey, '--public', keys)
  const crypto = createWebCrypto(JSON.parse(await readFile(keys, 'utf8')), webcrypto.subtle)
  const config = { ...scope, keyId, format: 2, sequence: 1, release: '开场', minProgramVersion: '1.10.0',
    groups: { boot: { policy: 'required', bundled: true }, extras: { policy: 'on-demand' } },
    assets: [
      { file: 'first.txt', id: 'level', type: 'text/plain', ext: 'txt', group: 'boot', deps: ['copy', 'media/shared/atlas.txt'] },
      { file: 'atlas.txt', id: 'copy', type: 'text/plain', ext: 'txt', group: 'extras', deps: [] },
      { file: 'later.txt', id: 'late', type: 'text/plain', ext: 'txt', group: 'extras', deps: [] },
    ],
    rules: [{ match: 'shared/**/*.txt', group: 'extras', idPrefix: 'media', type: 'text/plain', ext: 'txt' }],
  }
  await mkdir(join(root, 'shared'))
  for (const [path, bytes] of Object.entries({ 'atlas.txt': 'atlas', 'shared/atlas.txt': 'atlas',
    'first.txt': 'first', 'later.txt': 'later' })) await writeFile(join(root, path), bytes)
  async function pack(changes = {}, destination = 'out') {
    const path = join(root, 'config.json')
    await writeFile(path, JSON.stringify({ ...config, ...changes }))
    const out = join(root, destination)
    await run('pack', '--config', path, '--out', out)
    return join(out, 'cdn-release')
  }
  const mirrors = [join(root, 'cn'), join(root, 'us')]
  const publish = (from, ...more) => run('publish', '--keys', keys, '--from', from,
    ...mirrors.flatMap(mirror => ['--mirror', mirror]), ...more)
  const rollback = (from, seq) => run('rollback', '--from', from, '--sequence', String(seq), '--out', join(root, 'revert'))
  async function open(dir, artifactScope = scope, allowScripts = false) {
    const text = await readFile(join(dir, 'version.json'), 'utf8')
    const probe = await verifyProbe(text, artifactScope, crypto)
    const bytes = await readFile(join(dir, manifestPath(probe.manifestSha256)))
    const manifest = await verifyManifest(bytes, probe, crypto, allowScripts)
    return { text, probe, bytes, manifest }
  }
  return { root, config, pack, publish, rollback, open, mirrors, privateKey }
}

test('format 2 packs signed exact catalog bytes, bundled closure and deduplicated CDN objects', async t => {
  const f = await fixture(t)
  const dir = await f.pack()
  const { manifest, probe, text, bytes } = await f.open(dir)
  assert.deepEqual((await readdir(join(f.root, 'out'))).sort(), ['cdn-release', 'client-bundle'])
  const bundle = join(f.root, 'out/client-bundle')
  assert.equal(await readFile(join(bundle, 'version.json'), 'utf8'), text)
  assert.deepEqual(await readFile(join(bundle, 'bundled-catalog.json')), bytes)
  assert.equal(probe.minProgramVersion, '1.10.0')
  assert.equal(manifest.assets.length, 4)
  assert.deepEqual(manifest.groups.boot, { policy: 'required', order: 0, bundled: true, evictable: false })
  assert.equal((await readdir(join(dir, 'objects'))).length, 3)
  for (const asset of manifest.assets) {
    const file = join(bundle, bundledObjectPath(asset))
    if (asset.id === 'late') await assert.rejects(stat(file), { code: 'ENOENT' })
    else assert.equal(digest(await readFile(file)), asset.sha256)
  }
})

test('ambiguous rules, invalid graphs, wrong versions, executable input and private key copies fail atomically', async t => {
  const f = await fixture(t)
  const { assets, rules } = f.config
  await copyFile(f.privateKey, join(f.root, 'copy.bin'))
  await writeFile(join(f.root, 'code.mjs'), 'export default 1')
  const changes = [
    [{ rules: [{ ...rules[0], deps: ['copy'] }] }, /deps/],
    [{ rules: [...rules, rules[0]] }, /shared\/atlas\.txt/],
    [{ assets: [...assets, { ...assets[1], file: 'shared/atlas.txt', id: 'other' }] }, /shared\/atlas\.txt/],
    [{ assets: [{ ...assets[1], id: 'media/shared/atlas.txt' }] }, /media\/shared\/atlas\.txt/],
    [{ assets: [{ ...assets[0], deps: ['missing'] }] }, /missing/],
    [{ assets: [{ ...assets[0], deps: ['level'] }] }, /level/],
    [{ minProgramVersion: '1.0' }, /version/i],
    [{ assets: [{ ...assets[1], file: 'code.mjs' }] }, /code\.mjs/],
    [{ assets: [{ ...assets[1], file: 'copy.bin' }] }, /私钥/],
    [{ format: 9 }, /format|协议/],
  ]
  for (const [change, expected] of changes) {
    await assert.rejects(f.pack(change), expected)
    await assert.rejects(stat(join(f.root, 'out')), { code: 'ENOENT' })
  }
})

test('script packaging requires publisher opt-in, authorized target and required boot group', async t => {
  const f = await fixture(t)
  const script = { file: 'entry.mjs', id: 'entry.mjs', type: 'text/javascript', kind: 'script', ext: 'mjs', group: 'boot', deps: [] }
  await writeFile(join(f.root, script.file), 'export default 1')
  const input = { assets: [script], rules: [], target: 'unity-windows' }
  for (const changes of [input, { ...input, target: 'web', allowScripts: true },
    { ...input, assets: [{ ...script, group: 'extras' }], allowScripts: true }]) await assert.rejects(f.pack(changes))
  const dir = await f.pack({ ...input, allowScripts: true })
  const { manifest } = await f.open(dir, { ...scope, target: input.target }, true)
  assert.deepEqual(manifest.assets.map(asset => asset.kind), ['script'])
  await f.publish(dir)
})

test('two directories stage and validate all files before advancing, reject same-sequence changes and republish a signed rollback', async t => {
  const f = await fixture(t)
  const one = await f.pack()
  const old = await f.open(one)
  await f.publish(one)
  const two = await f.pack({ sequence: 2 }, 'two')
  const next = await f.open(two)
  const damaged = join(f.mirrors[1], manifestPath(next.probe.manifestSha256))
  await writeFile(damaged, Buffer.alloc(next.bytes.length, 0x78))
  await assert.rejects(f.publish(two), /SHA-256/)
  for (const mirror of f.mirrors) assert.equal(await readFile(join(mirror, head), 'utf8'), old.text)
  await rm(damaged)
  await f.publish(two)
  await f.publish(two)
  const conflict = await f.pack({ sequence: 2, minProgramVersion: '2.0.0' }, 'conflict')
  await assert.rejects(f.publish(conflict), /冲突/)
  await assert.rejects(f.publish(one), /序号/)
  await assert.rejects(f.rollback(one, 1), /序号/)
  await f.rollback(one, 3)
  const revert = await f.open(join(f.root, 'revert/cdn-release'))
  assert.deepEqual(revert.manifest, { ...old.manifest, sequence: 3 })
  assert.equal(revert.probe.minProgramVersion, old.probe.minProgramVersion)
  assert.notEqual(revert.probe.manifestSha256, old.probe.manifestSha256)
  assert.deepEqual(await readFile(join(f.root, 'revert/client-bundle/bundled-catalog.json')), revert.bytes)
  await f.publish(join(f.root, 'revert/cdn-release'))
  for (const mirror of f.mirrors) {
    assert.equal(await readFile(join(mirror, head), 'utf8'), revert.text)
    assert.equal(await readFile(join(mirror, saved(1)), 'utf8'), old.text)
    assert.equal(await readFile(join(mirror, saved(3)), 'utf8'), revert.text)
    assert.deepEqual(await readFile(join(mirror, manifestPath(next.probe.manifestSha256))), next.bytes)
  }
})

test('a damaged local catalog, signature or object rejects publish and rollback', async t => {
  const f = await fixture(t)
  const dir = await f.pack()
  const { probe, manifest } = await f.open(dir)
  for (const name of ['version.json', manifestPath(probe.manifestSha256), 'objects/' + manifest.assets[0].sha256]) {
    const path = join(dir, name)
    const prior = await readFile(path)
    if (name === 'version.json') {
      const envelope = JSON.parse(prior)
      envelope.signature = '0'.repeat(128)
      await writeFile(path, JSON.stringify(envelope))
    } else {
      const bad = Buffer.from(prior)
      bad[0] ^= 1
      await writeFile(path, bad)
    }
    await assert.rejects(f.publish(dir))
    await assert.rejects(f.rollback(dir, 9))
    await assert.rejects(stat(join(f.root, 'revert')), { code: 'ENOENT' })
    for (const mirror of f.mirrors) await assert.rejects(stat(join(mirror, head)), { code: 'ENOENT' })
    await writeFile(path, prior)
  }
})

test('S3 reads back manifest and object digests, sets cache controls and promotes the signed probe', async t => {
  const f = await fixture(t)
  const records = new Map()
  let revision = 0
  let contend = false
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname.slice('/test-bucket/'.length)
    const record = records.get(path)
    if (contend && req.method === 'PUT' && path === head) {
      contend = false
      res.writeHead(409, { 'Content-Type': 'application/xml' }).end('<Error><Code>ConditionalRequestConflict</Code></Error>')
      return
    }
    if (req.method === 'GET' && record) {
      res.writeHead(200, { ETag: record.etag, 'Content-Length': record.bytes.length }).end(record.bytes)
    } else if (req.method === 'PUT' && !(req.headers['if-none-match'] && record) &&
        (!req.headers['if-match'] || req.headers['if-match'] === record?.etag)) {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const etag = '"test-' + ++revision + '"'
      records.set(path, { bytes: Buffer.concat(chunks), headers: req.headers, etag })
      res.writeHead(200, { ETag: etag }).end()
    } else {
      const get = req.method === 'GET'
      res.writeHead(get ? 404 : 412, { 'Content-Type': 'application/xml' })
        .end('<Error><Code>' + (get ? 'NoSuchKey' : 'PreconditionFailed') + '</Code></Error>')
    }
  })
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok) })
  t.after(() => new Promise(ok => { server.close(ok); server.closeAllConnections() }))
  const origins = join(f.root, 'origins.json')
  await writeFile(origins, JSON.stringify([{ type: 's3', bucket: 'test-bucket', region: 'us-east-1',
    endpoint: 'http://127.0.0.1:' + server.address().port }]))
  const dir = await f.pack()
  const { text, manifest, probe, bytes } = await f.open(dir)
  const publish = () => f.publish(dir, '--origins', origins)
  await publish()
  assert.equal(records.get(head).bytes.toString(), text)
  assert.match(records.get(head).headers['cache-control'], /no-cache/)
  assert.equal(records.get(saved(1)).bytes.toString(), text)
  const catalog = records.get(manifestPath(probe.manifestSha256))
  assert.deepEqual(catalog.bytes, bytes)
  assert.equal(catalog.headers['content-type'], 'application/json')
  assert.match(catalog.headers['cache-control'], /immutable/)
  const object = records.get('objects/' + manifest.assets[0].sha256)
  assert.match(object.headers['cache-control'], /no-transform/)
  for (const entry of [catalog, object]) {
    entry.bytes[0] ^= 1
    await assert.rejects(publish(), /SHA-256/)
    entry.bytes[0] ^= 1
  }
  const two = await f.pack({ sequence: 2 }, 'two')
  contend = true
  await assert.rejects(f.publish(two, '--origins', origins), /竞争/)
  assert.equal(records.get(head).bytes.toString(), text)
  for (const mirror of f.mirrors) assert.equal(await readFile(join(mirror, head), 'utf8'), text)
  await f.publish(two, '--origins', origins)
  assert.equal(records.get(head).bytes.toString(), (await f.open(two)).text)
})

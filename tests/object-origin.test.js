import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const cli = fileURLToPath(new URL('../packaging/bin/game-update.js', import.meta.url))
const scope = { app: 'game', target: 'web', channel: 'stable', abi: 1 }
const current = 'channels/game/web/stable/1/current.json'
const key = path => '/test-bucket/play/' + path

function s3Error(res, status, code) {
  res.writeHead(status, { 'Content-Type': 'application/xml' })
  res.end('<Error><Code>' + code + '</Code><Message>' + code + '</Message></Error>')
}

async function s3Endpoint(t) {
  const objects = new Map()
  const puts = []
  const settings = { ignore: false, reject: null, contend: null }
  let revision = 0
  function assign(path, body, headers) {
    // ETag 故意与内容哈希无关，匹配条件只比较存储端的版本标识。
    const etag = '"opaque-' + (++revision) + '"'
    objects.set(path, { body: Buffer.from(body), etag, headers })
    return etag
  }
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname
    const signed = req.headers.authorization?.startsWith('AWS4-HMAC-SHA256')
    if (!signed) return s3Error(res, 403, 'AccessDenied')
    if (req.method === 'GET') {
      const entry = objects.get(path)
      if (!entry) return s3Error(res, 404, 'NoSuchKey')
      res.writeHead(200, { ETag: entry.etag, 'Content-Length': entry.body.length, 'Content-Type': entry.headers['content-type'] })
      res.end(entry.body)
      return
    }
    if (req.method !== 'PUT') return s3Error(res, 405, 'MethodNotAllowed')
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    const none = req.headers['if-none-match']
    const match = req.headers['if-match']
    puts.push({ path, none, match })
    if (settings.reject === path) return s3Error(res, 403, 'AccessDenied')
    if (settings.contend && path === key(current)) {
      const winner = settings.contend
      settings.contend = null
      assign(path, winner, { 'content-type': 'application/json' })
    }
    const old = objects.get(path)
    if (!settings.ignore && ((none === '*' && old) || (match !== undefined && old?.etag !== match))) {
      return s3Error(res, 412, 'PreconditionFailed')
    }
    const etag = assign(path, body, req.headers)
    res.writeHead(200, { ETag: etag }).end()
  })
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok) })
  t.after(async () => {
    await new Promise(ok => { server.close(ok); server.closeAllConnections() })
  })
  return { settings, objects, puts, endpoint: 'http://127.0.0.1:' + server.address().port }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'update-object-origin-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const backend = await s3Endpoint(t)
  const config = join(root, 'origins.json')
  const mirror = join(root, 'local')
  const privateKey = join(root, 'private.pem')
  const keys = join(root, 'keys.json')
  const env = { ...process.env, UPDATE_KIT_SIGNING_KEY_FILE: privateKey, AWS_ACCESS_KEY_ID: 'local-test-only',
    AWS_SECRET_ACCESS_KEY: 'local-test-only', AWS_EC2_METADATA_DISABLED: 'true' }
  delete env.AWS_SESSION_TOKEN
  delete env.AWS_PROFILE
  const run = (...args) => execute(process.execPath, [cli, ...args], { cwd: root, env })
  await run('keygen', '--private', privateKey, '--public', keys, '--key-id', 'publisher')
  const s3 = { type: 's3', bucket: 'test-bucket', prefix: 'play', region: 'us-east-1', endpoint: backend.endpoint }
  async function configure(list) { await writeFile(config, JSON.stringify(list)) }
  await configure([{ type: 'directory', path: 'local' }, s3])
  async function pack(sequence, label = 'v' + sequence) {
    const path = join(root, label + '.json')
    const out = join(root, 'out-' + label)
    await writeFile(join(root, label + '.txt'), label)
    await writeFile(path, JSON.stringify({ ...scope, sequence, release: label, keyId: 'publisher',
      assets: [{ id: 'content', type: 'text/plain', file: label + '.txt' }] }))
    await run('pack', '--config', path, '--out', out)
    return { dir: out, signed: await readFile(join(out, 'manifest.json')), hash: JSON.parse(await readFile(join(out, 'catalog.json'))).assets[0].sha256 }
  }
  const publish = pkg => run('publish', '--from', pkg.dir, '--keys', keys, '--origins', config)
  return { ...backend, root, mirror, s3, configure, pack, publish }
}

test('真实 SDK 把同一签名包同步到目录和 S3，写条件、缓存头、MIME 和已发布内容均可核对', async t => {
  const f = await fixture(t)
  const one = await f.pack(1)
  const two = await f.pack(2)
  await f.publish(one)
  const oldTag = f.objects.get(key(current)).etag
  assert.deepEqual(f.objects.get(key(current)).body, await readFile(join(f.mirror, current)))
  await f.publish(two)
  await f.publish(two)
  assert.deepEqual(f.objects.get(key(current)).body, two.signed)
  assert.deepEqual(await readFile(join(f.mirror, current)), two.signed)
  const object = f.objects.get(key('objects/' + two.hash))
  assert.equal(object.body.toString(), 'v2')
  assert.equal(object.headers['content-type'], 'text/plain')
  assert.match(object.headers['cache-control'], /immutable/)
  const archive = f.objects.get(key('releases/game/web/stable/1/2.json'))
  assert.deepEqual(archive.body, two.signed)
  assert.match(archive.headers['cache-control'], /immutable/)
  assert.match(f.objects.get(key(current)).headers['cache-control'], /no-cache|no-store/)
  assert.deepEqual(f.puts.filter(p => p.path === key(current)).map(p => [p.none, p.match]), [['*', undefined], [undefined, oldTag]])
})

test('已有云对象字节损坏、历史归档冲突时两个源的当前入口都保持原版', async t => {
  const f = await fixture(t)
  const old = await f.pack(1)
  const next = await f.pack(2)
  await f.publish(old)
  const bad = key('objects/' + next.hash)
  f.objects.set(bad, { etag: '"fake"', body: Buffer.from('XX'), headers: { 'content-type': 'text/plain' } })
  await assert.rejects(f.publish(next), /摘要|SHA-256|长度/)
  assert.deepEqual(await readFile(join(f.mirror, current)), old.signed)
  assert.deepEqual(f.objects.get(key(current)).body, old.signed)
  f.objects.delete(bad)
  const conflict = await f.pack(2, 'other')
  f.objects.set(key('releases/game/web/stable/1/2.json'), { etag: '"wrong"', body: conflict.signed,
    headers: { 'content-type': 'application/json' } })
  await assert.rejects(f.publish(next), /冲突/)
  assert.deepEqual(await readFile(join(f.mirror, current)), old.signed)
  assert.deepEqual(f.objects.get(key(current)).body, old.signed)
})

test('条件竞争后重新验赢家清单，更高版本不会被覆盖且再次发布最新版本可对齐两源', async t => {
  const f = await fixture(t)
  const first = await f.pack(1)
  const late = await f.pack(2)
  const winner = await f.pack(3)
  await f.publish(first)
  // 竞争者先准备了 V3 的对象和归档。它在 V2 写 current 前赢一次 CAS。
  await f.configure([f.s3])
  await f.publish(winner)
  f.objects.get(key(current)).body = first.signed
  f.settings.contend = winner.signed
  await f.configure([{ type: 'directory', path: 'local' }, f.s3])
  await assert.rejects(f.publish(late), /回退|较新|序号/)
  assert.deepEqual(f.objects.get(key(current)).body, winner.signed)
  await f.publish(winner)
  assert.deepEqual(await readFile(join(f.mirror, current)), winner.signed)
})

test('拒绝条件写或默默忽略条件头的端点绝不降级成普通 PUT，失败重跑可恢复', async t => {
  const f = await fixture(t)
  const one = await f.pack(1)
  const two = await f.pack(2)
  f.settings.ignore = true
  await assert.rejects(f.publish(one), /条件|If-/i)
  assert.equal(f.objects.has(key(current)), false)
  await assert.rejects(stat(join(f.mirror, current)), { code: 'ENOENT' })
  f.settings.ignore = false
  await f.publish(one)
  f.settings.reject = key(current)
  await assert.rejects(f.publish(two), /AccessDenied|403|拒绝/)
  assert.deepEqual(f.objects.get(key(current)).body, one.signed)
  f.settings.reject = null
  await f.publish(two)
  assert.deepEqual(await readFile(join(f.mirror, current)), two.signed)
  assert.ok(f.puts.filter(p => p.path === key(current)).every(p => p.match || p.none))
})

test('拒绝非回环明文、目录越界前缀及带密钥的源站配置', async t => {
  const f = await fixture(t)
  const one = await f.pack(1)
  for (const change of [{ endpoint: 'http://cdn.example.test' }, { prefix: '../another' }, { secretAccessKey: 'dummy' }]) {
    await f.configure([{ ...f.s3, ...change }])
    await assert.rejects(f.publish(one))
  }
  assert.equal(f.puts.length, 0)
})

test('两个独立桶全都备齐后切入口，第二个桶中途失败时重新发布同一版即可恢复', async t => {
  const f = await fixture(t)
  const overseas = await s3Endpoint(t)
  await f.configure([f.s3, { ...f.s3, endpoint: overseas.endpoint }])
  const a = await f.pack(1)
  const b = await f.pack(2)
  await f.publish(a)
  overseas.settings.reject = key(current)
  await assert.rejects(f.publish(b), /AccessDenied|403|拒绝/)
  assert.deepEqual(f.objects.get(key(current)).body, b.signed)
  assert.deepEqual(overseas.objects.get(key(current)).body, a.signed)
  assert.deepEqual(overseas.objects.get(key('releases/game/web/stable/1/2.json')).body, b.signed)
  overseas.settings.reject = null
  await f.publish(b)
  assert.deepEqual(overseas.objects.get(key(current)).body, b.signed)
  assert.deepEqual(f.objects.get(key(current)).body, b.signed)
})

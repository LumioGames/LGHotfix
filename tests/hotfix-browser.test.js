import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { createWebHotfixHost } from '@lumiogames/update-kit/hotfix/browser'

const scope = { app: 'demo', target: 'web', channel: 'stable', abi: 1 }
const key = 'demo/web/stable/1'
const data = Uint8Array.of(1, 2, 3, 4, 5)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const asset = { id: 'image', size: data.length, sha256: digest(data), kind: 'data', type: 'image/png', ext: 'png', deps: [], group: 'art' }
const tag = '"image-A"'
const ok = (bytes = data, headers = { etag: tag }) => new Response(bytes, { headers })
const partial = (headers = {}, body = data.slice(2)) => new Response(body, {
  status: 206, headers: { 'content-range': 'bytes 2-4/5', etag: tag, ...headers },
})
function host(fetch, databaseName = randomUUID()) {
  return createWebHotfixHost({ baseUrl: 'https://cdn.test/assets', databaseName, fetch })
}
function locks(t, value) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: value } })
  t.after(() => descriptor ? Object.defineProperty(globalThis, 'navigator', descriptor) : delete globalThis.navigator)
}
async function interrupt(writer, stopAt = 2) {
  const controller = new AbortController()
  await assert.rejects(writer.obtainObject(key, asset, {
    signal: controller.signal, onProgress(n) { if (n === stopAt) controller.abort() },
  }), { name: 'AbortError' })
  assert.equal(await writer.hasObject(key, asset), false)
  await assert.rejects(writer.readObject(key, asset))
}

test('metadata uses fixed paths, bounds decoded streams, and rejects partial or short responses', async () => {
  const calls = []
  const replies = [ok('probe'), ok(data), ok(data.slice(1)), partial(), ok(new Uint8Array(65537))]
  const h = host(async (url, options) => { calls.push([url, options]); return replies.shift() })
  assert.equal(await h.readVersion(scope), 'probe')
  assert.deepEqual(await h.readManifest(asset.sha256, data.length), data)
  await assert.rejects(h.readManifest(asset.sha256, data.length))
  await assert.rejects(h.readManifest(asset.sha256, data.length))
  await assert.rejects(h.readVersion(scope))
  assert.equal(calls[0][0], 'https://cdn.test/assets/channels/demo/web/stable/1/version.json')
  assert.equal(calls[1][0], 'https://cdn.test/assets/manifests/' + asset.sha256 + '.json')
  assert.ok(calls.every(([, options]) => options.redirect === 'error' && options.credentials === 'omit'))
  assert.ok(['no-cache', 'no-store'].includes(calls[0][1].cache))
})

test('manifest snapshots and CAS survive reopening and stay within scope', async () => {
  const name = randomUUID()
  const a = host(undefined, name), b = host(undefined, name)
  const exchanges = await Promise.all([a.swapHead(key, null, 'a'), b.swapHead(key, null, 'b')])
  assert.equal(exchanges.filter(Boolean).length, 1)
  assert.equal(await a.readHead(key), exchanges[0] ? 'a' : 'b')
  await a.writeCachedManifest(key, asset.sha256, data)
  assert.deepEqual(await b.readCachedManifest(key, asset.sha256), data)
  assert.equal(await b.readCachedManifest('other', asset.sha256), null)
})

test('only committed bytes are visible; reopening resumes with If-Range and cumulative progress', async () => {
  const name = randomUUID(), requests = []
  await interrupt(host(async () => ok(data.slice(0, 2)), name))
  const h = host(async (url, options) => { requests.push([url, new Headers(options.headers)]); return partial() }, name)
  const progress = []
  await h.obtainObject(key, asset, { onProgress: n => progress.push(n) })
  assert.deepEqual(await h.readObject(key, asset), data)
  assert.deepEqual([...new Set(progress)].filter(n => n > 0), [2, 5])
  assert.equal(requests[0][0], 'https://cdn.test/assets/objects/' + asset.sha256)
  assert.equal(requests[0][1].get('range'), 'bytes=2-')
  assert.equal(requests[0][1].get('if-range'), tag)
  await h.obtainObject(key, { ...asset, id: 'alias' }, {})
  assert.equal(requests.length, 1)
  assert.equal(await h.hasObject('other', asset), false)
})

test('200 replaces a validated prefix; 416 may publish a complete verified prefix', async () => {
  for (const full of [false, true]) {
    const name = randomUUID()
    const first = full ? data : Uint8Array.of(7, 8)
    await interrupt(host(async () => ok(first), name), first.length)
    const h = host(async () => full
      ? new Response(null, { status: 416, headers: { 'content-range': 'bytes */5', etag: tag } })
      : ok(), name)
    await h.obtainObject(key, asset, {})
    assert.deepEqual(await h.readObject(key, asset), data)
  }
})

test('bad resume metadata and damaged representations discard the prefix for a manual retry', async () => {
  for (const response of [
    partial({ 'content-range': 'bytes 1-3/5' }), partial({ 'content-range': 'bytes 2-4/6' }),
    partial({ etag: 'W/' + tag }), partial({ etag: '"other"' }), partial({ 'content-encoding': 'gzip' }),
    partial({ 'content-type': 'multipart/byteranges; boundary=m' }), partial({}, Uint8Array.of(0, 0, 0)),
    partial({ 'content-range': 'bytes 2-3/5' }), new Response(null, { status: 416, headers: { 'content-range': 'bytes */5' } }),
  ]) {
    const name = randomUUID()
    await interrupt(host(async () => ok(data.slice(0, 2)), name))
    const replies = [response, ok()]
    const requests = []
    const h = host(async (_, options) => { requests.push(new Headers(options.headers)); return replies.shift() }, name)
    await assert.rejects(h.obtainObject(key, asset, {}))
    assert.equal(await h.hasObject(key, asset), false)
    assert.equal(requests.length, 1)
    await h.obtainObject(key, asset, {})
    assert.equal(requests[1].get('range'), null)
    assert.deepEqual(await h.readObject(key, asset), data)
  }
})

test('short data without a strong validator restarts from zero; unsolicited partial and excess bytes cannot publish', async () => {
  const replies = [ok(data.slice(0, 2), { etag: 'W/' + tag }), partial(), ok(new Uint8Array(8)), ok()]
  const requests = []
  const h = host(async (_, options) => { requests.push(new Headers(options.headers)); return replies.shift() })
  for (let i = 0; i < 3; ++i) {
    await assert.rejects(h.obtainObject(key, asset, {}))
    assert.equal(await h.hasObject(key, asset), false)
  }
  await h.obtainObject(key, asset, {})
  assert.ok(requests.every(headers => !headers.has('range')))
})

test('chunk transaction failure never publishes an object and a manual retry succeeds', async t => {
  const h = host(async () => ok())
  const put = IDBObjectStore.prototype.put
  let abort = true
  t.mock.method(IDBObjectStore.prototype, 'put', function (value, ...args) {
    const result = put.call(this, value, ...args)
    if (abort && value instanceof Uint8Array) { abort = false; this.transaction.abort() }
    return result
  })
  await assert.rejects(h.obtainObject(key, asset, {}))
  assert.equal(await h.hasObject(key, asset), false)
  await h.obtainObject(key, asset, {})
  assert.deepEqual(await h.readObject(key, asset), data)
})

test('without Web Locks overlapping writers publish only immutable verified generations', async t => {
  locks(t, undefined)
  const name = randomUUID(), started = Promise.withResolvers(), finish = Promise.withResolvers()
  const first = host(async () => { started.resolve(); await finish.promise; return ok(new Uint8Array(5)) }, name)
  const other = host(async () => ok(), name)
  assert.equal(first.maintenance, undefined)
  const failing = assert.rejects(first.obtainObject(key, asset, {}))
  await started.promise
  const good = other.obtainObject(key, asset, {})
  finish.resolve()
  await Promise.all([failing, good])
  assert.deepEqual(await first.readObject(key, asset), data)
})

test('coordinated safe-point sweep preserves retained bytes, clears other objects and resumable debris', async t => {
  const held = new Map()
  locks(t, { async request(name, { mode, ifAvailable }, fn) {
    if (held.has(name) && (mode === 'exclusive' || held.get(name) === 'exclusive')) {
      assert.ok(ifAvailable)
      return fn(null)
    }
    held.set(name, mode)
    try { return await fn({ name, mode }) } finally { held.delete(name) }
  } })
  const name = randomUUID(), h = host(async () => ok(), name)
  await h.obtainObject(key, asset, {})
  const temporary = { ...asset, sha256: digest(Uint8Array.of(1, 2, 3)) , size: 3 }
  const short = host(async () => ok(Uint8Array.of(1, 2)), name)
  await assert.rejects(short.obtainObject(key, temporary, {}))
  const release = await h.maintenance.acquire(key, 'shared')
  assert.equal(await h.maintenance.acquire(key, 'exclusive'), null)
  await release()
  const end = await h.maintenance.acquire(key, 'exclusive')
  assert.deepEqual(await h.maintenance.sweep(key, new Set([asset.sha256])), { deletedFiles: 1, deletedBytes: 2 })
  assert.deepEqual(await h.readObject(key, asset), data)
  assert.deepEqual(await h.maintenance.sweep(key, new Set()), { deletedFiles: 1, deletedBytes: 5 })
  await end()
  assert.equal(await h.hasObject(key, asset), false)
})

test('actual cached chunks are reverified after media corruption; invalid prefixes allow a clean retry', async t => {
  locks(t, undefined)
  const name = randomUUID(), requestHeaders = []
  const h = host(async (_, options) => { requestHeaders.push(new Headers(options.headers)); return ok() }, name)
  await interrupt(host(async () => ok(data.slice(0, 2)), name))
  const database = (await indexedDB.databases()).find(db => db.name.includes(name))
  const connection = await new Promise((resolve, reject) => {
    const req = indexedDB.open(database.name)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  t.after(() => connection.close())
  async function damage() {
    await new Promise((resolve, reject) => {
      const tx = connection.transaction('chunks', 'readwrite')
      const cursor = tx.objectStore('chunks').openCursor()
      cursor.onsuccess = () => { const c = cursor.result; c.update(new Uint8Array(c.value.length)) }
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error)
    })
  }
  await damage()
  await assert.rejects(h.obtainObject(key, asset, {}), /prefix SHA-256/i)
  assert.equal(requestHeaders.length, 0)
  await h.obtainObject(key, asset, {})
  assert.equal(requestHeaders[0].get('range'), null)
  await damage()
  await assert.rejects(h.readObject(key, asset))
  assert.equal(await h.hasObject(key, asset), false)
  await h.obtainObject(key, asset, {})
  assert.deepEqual(await h.readObject(key, asset), data)
})

test('zero-byte objects require a verified empty representation and remain readable', async () => {
  const empty = { ...asset, size: 0, sha256: digest(new Uint8Array()) }
  const replies = [ok(data), new Response(null)]
  const h = host(async () => replies.shift())
  await assert.rejects(h.obtainObject(key, empty, {}))
  assert.equal(await h.hasObject(key, empty), false)
  await h.obtainObject(key, empty, {})
  assert.deepEqual(await h.readObject(key, empty), new Uint8Array())
  await h.invalidateObject(key, empty)
  assert.equal(await h.hasObject(key, empty), false)
})

test('multiple hosts serialize transfers of the same scoped hash through Web Locks', async t => {
  const pending = new Map()
  locks(t, { async request(name, { mode }, fn) {
    assert.equal(mode, 'exclusive')
    const prior = pending.get(name)
    const current = Promise.withResolvers()
    pending.set(name, current.promise)
    if (prior) await prior
    try { return await fn({ name, mode }) } finally { current.resolve() }
  } })
  const name = randomUUID(), calls = []
  const fetch = async url => { calls.push(url); return ok() }
  const hosts = [host(fetch, name), host(fetch, name)]
  await Promise.all(hosts.map(h => h.obtainObject(key, asset, {})))
  assert.equal(calls.length, 1)
  assert.deepEqual(await hosts[1].readObject(key, asset), data)
})

test('a malformed cached marker falls back to a fresh verified download', async t => {
  locks(t, undefined)
  const name = randomUUID()
  const h = host(async () => ok(), name)
  await h.obtainObject(key, asset, {})
  const entry = (await indexedDB.databases()).find(db => db.name.includes(name))
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(entry.name)
    req.onerror = () => reject(req.error)
    req.onsuccess = () => {
      const db = req.result, tx = db.transaction('ready', 'readwrite')
      tx.objectStore('ready').put({ length: asset.size }, [key, asset.sha256])
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => { db.close(); reject(tx.error) }
    }
  })
  assert.equal(await h.hasObject(key, asset), false)
  await h.obtainObject(key, asset, {})
  assert.deepEqual(await h.readObject(key, asset), data)
})

test('cancelled transfer closes its response stream before releasing the writer', async () => {
  const closing = Promise.withResolvers(), closed = Promise.withResolvers()
  const controller = new AbortController()
  const response = new Response(new ReadableStream({
    start(stream) { stream.enqueue(data.slice(0, 2)) },
    cancel() { closing.resolve(); return closed.promise },
  }), { headers: { etag: tag } })
  const h = host(async () => response)
  let settled = false
  const operation = assert.rejects(h.obtainObject(key, asset, {
    signal: controller.signal, onProgress() { controller.abort() },
  }), { name: 'AbortError' }).then(() => { settled = true })
  await closing.promise
  // Flush IndexedDB cleanup through its own normal entry point.
  await h.swapHead(key, null, 'head')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  closed.resolve()
  await operation
})

test('valid short 206 can checkpoint its exact extent for another manual request', async () => {
  const name = randomUUID()
  await interrupt(host(async () => ok(data.slice(0, 2)), name))
  const calls = [], replies = [
    partial({ 'content-range': 'bytes 2-3/5' }, data.slice(2, 4)),
    partial({ 'content-range': 'bytes 4-4/5' }, data.slice(4)),
  ]
  const h = host(async (_, options) => { calls.push(new Headers(options.headers).get('range')); return replies.shift() }, name)
  await assert.rejects(h.obtainObject(key, asset, {}))
  assert.equal(await h.hasObject(key, asset), false)
  await h.obtainObject(key, asset, {})
  assert.deepEqual(calls, ['bytes=2-', 'bytes=4-'])
  assert.deepEqual(await h.readObject(key, asset), data)
})

test('manual retry bypasses a cacheable corrupt 200 and obtains the corrected immutable representation', async () => {
  const seen = []
  let corrected = false
  const h = host(async (url, { cache }) => {
    seen.push([url, cache])
    // A stale HTTP cache keeps serving the first immutable response while origin now has valid bytes.
    return ok(corrected && cache === 'no-store' ? data : new Uint8Array(data.length),
      { 'cache-control': 'public, max-age=31536000, immutable' })
  })
  await assert.rejects(h.obtainObject(key, asset, {}), /SHA-256/)
  corrected = true
  await h.obtainObject(key, asset, {})
  assert.equal(await h.verifyObject(key, asset), true)
  assert.equal(await h.verifyObject('other', asset), false)
  assert.deepEqual(await h.readManifest(asset.sha256, data.length), data)
  assert.deepEqual(seen.map(([, cache]) => cache), ['no-store', 'no-store', 'no-store'])
})

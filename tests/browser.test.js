import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { createBrowserStore, createHttpTransport } from '@lumiogames/update-kit/browser'

const scope = { app: 'demo', target: 'web', channel: 'stable', abi: 1 }
const hash = 'a'.repeat(64)

test('静态根路径带不带末尾斜线均保持子目录，清单重新验证且禁止重定向', async () => {
  for (const base of ['https://cdn.example.test/base/', 'https://cdn.example.test/base']) {
    const requests = []
    const transport = createHttpTransport(base, async (url, options) => {
      requests.push({ url: String(url), options })
      return new Response(new Uint8Array([77]))
    })
    assert.equal(await transport.readCurrent(scope), 'M')
    assert.deepEqual([...await transport.readObject(scope, hash)], [77])
    assert.deepEqual(requests.map(req => req.url), [
      'https://cdn.example.test/base/channels/demo/web/stable/1/current.json',
      'https://cdn.example.test/base/objects/' + hash,
    ])
    assert.ok(['no-cache', 'no-store'].includes(requests[0].options.cache))
    assert.ok(requests.every(req => req.options.redirect === 'error' && req.options.credentials === 'omit'))
  }
})

test('仅允许 HTTPS 与本地回环 HTTP，不把凭据、查询或片段带到资源节点', () => {
  for (const url of ['http://localhost:1234/', 'http://127.0.0.1:9876/', 'http://[::1]:80/', 'https://cdn.test/']) {
    assert.equal(typeof createHttpTransport(url).readCurrent, 'function')
  }
  for (const url of ['file:///a', 'http://public.test', 'http://127.example.org', 'http://localhost.example.test', 'https://me:pass@cdn.test', 'https://cdn.test/path?t=1', 'https://cdn.test/path#fragment']) {
    assert.throws(() => createHttpTransport(url))
  }
})

test('HTTP 错误传给调用者，不把错误页作为素材', async () => {
  const http = createHttpTransport('https://cdn.test', async () => new Response('error', { status: 404 }))
  await assert.rejects(http.readObject(scope, hash), /404/)
  await assert.rejects(http.readCurrent(scope), /404/)
})

test('不同存储实例重新打开同一数据库，字节快照与 scope 互相隔离', async () => {
  const a = createBrowserStore('cache-persist')
  const b = createBrowserStore('cache-persist')
  const input = new Uint8Array([1, 2])
  await a.writeBlob('app/web/cn/1', hash, input)
  input.fill(0)
  const data = await b.readBlob('app/web/cn/1', hash)
  assert.deepEqual([...data], [1, 2])
  data[0] = 0
  assert.equal((await a.readBlob('app/web/cn/1', hash))[0], 1)
  assert.equal(await b.readBlob('app/web/global/1', hash), null)
  const first = await a.swapHead('app/web/cn/1', null, 'v1')
  assert.equal(first, true)
  assert.equal(await b.readHead('app/web/cn/1'), 'v1')
  assert.equal(await b.readHead('app/web/global/1'), null)
})

test('多窗口比较交换处于同一 IndexedDB 读写事务，两个写入只有一个成功', async () => {
  const a = createBrowserStore('cache-cas')
  const b = createBrowserStore('cache-cas')
  const writes = await Promise.all([a.swapHead('scope', null, 'a'), b.swapHead('scope', null, 'b')])
  assert.equal(writes.filter(Boolean).length, 1)
  const winner = writes[0] ? 'a' : 'b'
  assert.equal(await a.readHead('scope'), winner)
  assert.equal(await b.swapHead('scope', 'absent', 'wrong'), false)
  assert.equal(await b.swapHead('scope', winner, 'next'), true)
})

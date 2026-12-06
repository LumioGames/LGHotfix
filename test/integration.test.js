import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyUpdateKit } from '../examples/verify.mjs'

test('同一安装经两个 HTTP 源升级，已打开的一局锁版，离线可读，坏资源拒绝，新序号可回滚', async () => {
  const result = await verifyUpdateKit()
  assert.deepEqual(result.regions, ['cn', 'us'])
  assert.deepEqual(result.downloadedIds, ['audio/greeting', 'font/glyphs', 'image/customer', 'text/dialogue'])
  assert.ok(result.downloadedBytes > 0)
  assert.deepEqual(result.sequences, { initial: 1, oldSession: 1, offline: 2, afterRejection: 1, rollback: 3 })
  assert.equal(result.rollbackDownloads, 0)
  assert.deepEqual(result.program, { web: ['current', 'ready'], activations: 1, wechat: 'manager', steam: 'managed' })
})

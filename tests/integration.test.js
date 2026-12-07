import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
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

test('从符号链接目录直接启动验收样例时执行完整流程并输出 verify OK', async t => {
  const root = await mkdtemp(join(tmpdir(), 'update-example-link-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const linkedRepository = join(root, 'linked-repo')
  await symlink(fileURLToPath(new URL('../', import.meta.url)), linkedRepository, process.platform === 'win32' ? 'junction' : 'dir')
  const { stdout } = await promisify(execFile)(process.execPath, [join(linkedRepository, 'examples', 'verify.mjs')])
  assert.match(stdout.trimEnd(), /(?:^|\n)verify OK$/)
})

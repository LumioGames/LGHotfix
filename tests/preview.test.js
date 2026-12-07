import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('Web 预览收到前台和 npm 转发的两次中断后仍能清理制品', async t => {
  const scratch = await mkdtemp(join(tmpdir(), 'hotfix-preview-exit-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const entry = new URL('../examples/preview-web.mjs', import.meta.url).href;
  // 在各操作系统上重放同一对信号。没有处理器的 SIGINT 对应立即退出。
  const driver = `
    process.stdin.once('data', () => {
      for (let i = 0; i < 2; i++) {
        if (!process.emit('SIGINT', 'SIGINT')) process.exit(130);
      }
    });
    await import(process.argv[1]);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', driver, entry], {
    env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
    stdio: ['pipe', 'pipe', 'inherit'], timeout: 30000, killSignal: 'SIGKILL',
  });
  let ready = false;
  createInterface({ input: child.stdout }).on('line', line => {
    if (line.startsWith('Web 示例地址 http://127.0.0.1:')) {
      ready = true;
      child.stdin.end('\n');
    }
  });
  const [code, signal] = await once(child, 'close');
  assert.ok(ready, '示例应先开始监听');
  assert.deepEqual([code, signal], [0, null]);
  assert.deepEqual((await readdir(scratch)).filter(name => name.startsWith('lghotfix-v2-web-')), []);
});

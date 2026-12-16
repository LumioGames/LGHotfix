// 只计一次 frame 的解释和批缓冲复制，排除宿主绘制、I/O 与 GPU。无设备无关的延迟断言。
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createBusinessVM } from '@lumiogames/update-kit/hotfix/vm';
import { compileBusiness } from '../../packaging/src/publish/compile.js';

const bytes = compileBusiness(`export function frame() {
  const count = input('count');
  for (let i = 0; i < count; ++i) emit(1, i, i * 2, i % 16, 1);
  return count;
}`);
const vm = createBusinessVM(bytes);
for (const count of [16, 128, 512, 1024]) {
  const event = Object.freeze({ count });
  for (let i = 0; i < 250; i++) vm.frame(event);
  const samples = [];
  for (let i = 0; i < 1500; i++) {
    const start = performance.now();
    const frame = vm.frame(event);
    samples.push(performance.now() - start);
    assert.equal(frame.result, count);
    assert.equal(frame.commands.length, count * 5);
    assert.equal(frame.commands.at(-4), count - 1);
  }
  samples.sort((a, b) => a - b);
  const percentile = q => samples[Math.ceil(q * samples.length) - 1].toFixed(4);
  console.log(JSON.stringify({
    node: process.version, codeBytes: bytes.byteLength, warmup: 250, frames: samples.length,
    commands: count, bytes: count * 5 * 8, p50ms: percentile(0.5), p95ms: percentile(0.95), p99ms: percentile(0.99),
  }));
}

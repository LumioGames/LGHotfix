// 指令集归游戏母包。先验证整批，再在壳内绘制，循环内不切片、不回调 VM。
function coordinate(x) { return Number.isFinite(x) && Math.abs(x) <= 16_384; }

export function drawBatch(batch, canvas, customer, amount) {
  if (!(batch instanceof Float64Array) || batch.length % 5 !== 0) throw new Error('Invalid frame batch');
  for (let i = 0; i < batch.length; i += 5) {
    const op = batch[i], slot = batch[i + 1], a = batch[i + 2], b = batch[i + 3], c = batch[i + 4];
    if (op === 1 && slot === 1 && coordinate(a) && coordinate(b) && c > 0 && c <= 4096) continue;
    if (op === 2 && slot === 2 && Number.isSafeInteger(a) && coordinate(b) && coordinate(c)) continue;
    throw new Error('Invalid render command at index ' + i / 5);
  }
  for (let i = 0; i < batch.length; i += 5) {
    if (batch[i] === 1) canvas.drawImage(customer, batch[i + 2], batch[i + 3], batch[i + 4], batch[i + 4]);
    else amount.textContent = String(batch[i + 2]);
  }
}

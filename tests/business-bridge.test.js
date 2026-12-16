import assert from 'node:assert/strict';
import test from 'node:test';
import { drawBatch } from '../examples/business/render.mjs';

const valid = [1, 1, 3, 4, 2, 2, 2, 19, 4, 8];

test('the installed game consumes a numeric command batch and maps resource slots locally', () => {
  const bitmap = {};
  const calls = [];
  const canvas = { drawImage: (...args) => calls.push(args) };
  const amount = {};
  drawBatch(new Float64Array(valid), canvas, bitmap, amount);
  assert.deepEqual(calls, [[bitmap, 3, 4, 2, 2]]);
  assert.equal(amount.textContent, '19');
});

test('bad commands at the end reject the entire frame before touching the installed canvas or label', () => {
  for (const extra of [[0], [7, 2, 3, 4, 5], [1, 2, 0, 1, 1], [1, 1, 0, 1, -2],
    [1, 1, Number.NaN, 0, 1], [1, 1, 0, 0, 1e10], [2, 2, 0.5, 0, 1],
    [2, 2, 4, 1e20, 1], [2, 1, 4, 1, 1], [2, 2, 4, 0, Infinity]]) {
    let touched = false;
    const canvas = { drawImage() { touched = true; } };
    const amount = { textContent: 'previous' };
    assert.throws(() => drawBatch(new Float64Array([...valid, ...extra]), canvas, {}, amount), /batch|command/i);
    assert.equal(touched, false);
    assert.equal(amount.textContent, 'previous');
  }
});

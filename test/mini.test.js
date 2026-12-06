import assert from 'node:assert/strict';
import test from 'node:test';
import { assetBaseUrl } from '../src/asset-base.js';

test('资源使用固定 HTTPS 基址，允许回环 HTTP，兼容没有 URL 全局的小游戏', () => {
  const saved = globalThis.URL;
  try {
    delete globalThis.URL;
    assert.equal(assetBaseUrl('https://cdn.example.test/release'), 'https://cdn.example.test/release/');
    assert.equal(assetBaseUrl('https://cdn.example.test/'), 'https://cdn.example.test/');
    for (const host of ['localhost:1234', '127.0.0.1:9876', '[::1]:80']) {
      assert.equal(assetBaseUrl('http://' + host + '/'), 'http://' + host + '/');
    }
    for (const base of ['file:///a', '//example.test', 'https://abc@cdn.example.test', 'https://cdn.example.test\\x',
      'https://cdn.example.test/x?y=1', 'https://cdn.example.test/#a', 'https://cdn.example.test/a/../b',
      'https://cdn.example.test/%2e%2e', 'https://cdn.example.test/a%2Fb', 'https://cdn.example.test/%252F',
      'http://127.example.org', 'http://localhost.example.test', 'http://[::2]', 'https://cdn.example.test:99999/']) {
      assert.throws(() => assetBaseUrl(base), base);
    }
  } finally {
    globalThis.URL = saved;
  }
});

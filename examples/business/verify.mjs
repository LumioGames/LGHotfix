import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
import { createDesktopHotfixHost, readDesktopBundle } from '@lumiogames/update-kit/hotfix/desktop';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import { defaults, scope, withBusinessReleases } from './releases.mjs';
import { firstFrame } from './inspect.mjs';

await withBusinessReleases(async demo => {
  const target = 'pc-direct';
  const crypto = createWebCrypto(demo.keys);
  const bundled = await readDesktopBundle(demo.bundle(target));
  const root = join(demo.root, 'device');
  for (const [candidate, sequence, amount] of [[1, 1, 12], [2, 2, 14], [3, 3, 19], [4, 3, 19], [5, 5, 12]]) {
    if (candidate !== 1) await demo.publish(candidate);
    const host = createDesktopHotfixHost({ root, baseUrl: demo.base('global'), crypto });
    demo.requests.length = 0;
    let frame;
    const game = await startBusiness({
      host, scope: scope(target), crypto, bundled, programVersion: '1.0.0',
      allowBytecode: true, approvedAssets: true, defaults,
      async boot(context) { frame = await firstFrame(context, crypto); },
    });
    assert.equal(game.status, 'ready');
    try {
      assert.equal(frame.sequence, sequence);
      assert.equal(frame.result, amount);
      if (candidate === 4) assert.ok(game.recovery);
      console.log('候选 %d → 已运行 %d，首帧 %d，下载 %d 个对象%s', candidate, frame.sequence, frame.result,
        demo.downloads().length, game.recovery ? '，已自动回滚' : '');
    } finally { await game.session.close(); }
  }
});

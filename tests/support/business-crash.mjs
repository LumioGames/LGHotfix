// 在真实 PC 进程中执行候选首帧，故意在调用方确认前退出。父进程核对退出码与磁盘恢复。
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
import { createDesktopHotfixHost, readDesktopBundle } from '@lumiogames/update-kit/hotfix/desktop';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import { defaults, scope } from '../../examples/business/releases.mjs';

const [root, directory, baseUrl] = process.argv.slice(2);
const crypto = createWebCrypto(JSON.parse(await readFile(join(root, 'public.json'), 'utf8')));
await startBusiness({
  crypto, bundled: await readDesktopBundle(directory), defaults, programVersion: '1.0.0',
  scope: scope('pc-direct'), allowBytecode: true, approvedAssets: true,
  host: createDesktopHotfixHost({ root: join(root, 'pc'), baseUrl, crypto }),
  boot({ session, vm }) {
    if (session.manifest.sequence === 4 && vm.frame({ orders: 1 }).result === 5) process.exit(71);
    throw new Error('The crash test did not enter the intended version');
  },
});
throw new Error('The candidate was not run');

import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
import { createWebBusinessHost, readWebBundle } from '@lumiogames/update-kit/hotfix/browser';
import { createCapacitorMount } from '@lumiogames/update-kit/hotfix/capacitor';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import { firstFrame, readAsset } from '../../examples/business/inspect.mjs';
import { drawBatch } from '../../examples/business/render.mjs';

function bridge(methods) {
  return Object.fromEntries(methods.map(name => [name, options => window.nativeCall(name, options)]));
}

async function mobile(platform, files) {
  const shell = {};
  for (const path of files) {
    const response = await fetch('./' + path, { cache: 'no-store', redirect: 'error' });
    if (!response.ok) throw new Error('Missing installed file ' + path);
    shell[path] = new Uint8Array(await response.arrayBuffer());
  }
  return createCapacitorMount({
    platform, directory: 'DATA', shell,
    filesystem: bridge(['readFile', 'writeFile', 'readdir', 'mkdir', 'rename', 'getUri']),
    webView: bridge(['setServerBasePath', 'getServerBasePath']),
  });
}

window.enter = async ({ keys, scope, baseUrl, files, defaults, platform, databaseName, pause, offline, dropCatalog }) => {
  const crypto = createWebCrypto(keys);
  const host = createWebBusinessHost({ baseUrl, databaseName });
  if (dropCatalog) host.readCachedManifest = async () => null;
  const mount = platform ? await mobile(platform, files) : undefined;
  const bundled = mount?.bundled ?? await readWebBundle();
  const attempts = [];
  let frame;
  const game = await startBusiness({
    scope, host, crypto, bundled, mount, offline, programVersion: '1.0.0',
    defaults, approvedAssets: true, allowBytecode: true,
    async boot(context, signal) {
      attempts.push(context.session.manifest.sequence);
      const ctx = document.querySelector('canvas').getContext('2d');
      frame = await firstFrame(context, crypto, async (commands, picture) => {
        const bitmap = await createImageBitmap(new Blob([picture], { type: 'image/png' }));
        try {
          signal.throwIfAborted();
          drawBatch(commands, ctx, bitmap, document.querySelector('output'));
        } finally { bitmap.close(); }
      });
      if (pause) {
        document.documentElement.dataset.pending = String(frame.sequence);
        await new Promise(() => {});
      }
      frame.color = Array.from(ctx.getImageData(0, 0, 1, 1).data);
      const sound = await readAsset(context.session, 'audio/greeting');
      const audio = new OfflineAudioContext(1, 640, 8000);
      frame.samples = (await audio.decodeAudioData(sound.buffer)).length;
    },
  });
  if (game.status === 'ready') {
    window.nextFrame = () => game.vm.frame({ orders: 3 }).result;
    window.closeSession = () => game.session.close();
  }
  return { status: game.status, recovery: game.recovery, attempts, frame };
};

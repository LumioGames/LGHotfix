import { createHotfixClient } from '@lumiogames/update-kit/hotfix';
import { createWebHotfixHost } from '@lumiogames/update-kit/hotfix/browser';
import { bundledObjectPath } from '@lumiogames/update-kit/hotfix/protocol';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import type { HotfixSession } from '@lumiogames/update-kit/hotfix';

declare const __PROGRAM__: {
  build: string;
  abi: number;
  version: string;
  keys: Record<string, string>;
};

const status = document.querySelector<HTMLElement>('#status')!;
const progress = document.querySelector<HTMLProgressElement>('#progress')!;
const retry = document.querySelector<HTMLButtonElement>('#retry')!;
const chapter = document.querySelector<HTMLButtonElement>('#chapter')!;
const voice = document.querySelector<HTMLButtonElement>('#voice')!;
const output = document.querySelector<HTMLOutputElement>('#asset')!;
const root = new URL('/program/' + __PROGRAM__.build + '/client-bundle/', location.href);

async function packaged(path: string) {
  const response = await fetch(new URL(path, root), { cache: 'no-store', redirect: 'error' });
  if (!response.ok) throw Error('首包读取失败 ' + response.status);
  return response;
}

async function createClient() {
  return createHotfixClient({
    scope: { app: 'browser-game', target: 'web', channel: 'test', abi: __PROGRAM__.abi },
    programVersion: __PROGRAM__.version,
    crypto: createWebCrypto(__PROGRAM__.keys),
    host: createWebHotfixHost({ baseUrl: location.origin + '/cdn/', databaseName: 'browser-hotfix' }),
    bundled: {
      envelope: await (await packaged('version.json')).text(),
      manifestBytes: new Uint8Array(await (await packaged('bundled-catalog.json')).arrayBuffer()),
      async read(asset) {
        return new Uint8Array(await (await packaged(bundledObjectPath(asset))).arrayBuffer());
      },
    },
  });
}

let activeSession: HotfixSession | undefined;
async function enter() {
  retry.hidden = true;
  status.textContent = '准备资源';
  try {
    if (!activeSession) {
      const client = await createClient();
      const result = await client.start({ onProgress: ({ loadedBytes, totalBytes }) => {
        progress.max = totalBytes || 1;
        progress.value = loadedBytes;
        if (totalBytes > 0) progress.dataset.seen = 'true';
      } });
      if (result.status === 'force-program-update') {
        status.textContent = '程序版本不足 ' + result.minProgramVersion;
        return;
      }
      activeSession = result.session;
    }
    const { readText } = await import('./scene');
    const session = activeSession;
    const config = await readText(session, 'config');
    status.textContent = [__PROGRAM__.build, config, session.manifest.sequence].join('/');
    progress.value = progress.max;
    chapter.disabled = false;
    voice.disabled = false;
    chapter.onclick = async () => {
      await session.ensureGroup('chapter');
      output.value = await readText(session, 'chapter/map');
    };
    voice.onclick = async () => { output.value = await readText(session, 'voice/jp'); };
    void session.prefetch().catch(error => { output.value = String(error); });
  } catch (error) {
    status.textContent = String(error);
    retry.hidden = false;
  }
}

retry.onclick = () => void enter();
void enter();

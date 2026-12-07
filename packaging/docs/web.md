# 自研 Web 游戏接入分包热更

网页和动态导入的代码随同源构建发行，正常打开或刷新时生效。启动壳先用随程序交付的公钥校验版本和清单，准备全部必需组及依赖，之后把固定版本的会话交给游戏。兼容的美术或配表更新可以单独发布。

## 接到现有启动入口

先按[制品指南](deployment.md)生成 `client-bundle/` 和受信公钥表。下例对应其中的 `market / web / live / 1` 发行范围，适用于使用 Vite 的游戏。将示例作为游戏根目录的 `hotfix-entry.js` 引入，`ui` 和 `engine` 分别接已有加载界面和引擎启动函数。`packageRoot` 属于当前网页构建。`assetOrigin` 在本地指向复制好的源站，正式构建预置发行方配置的 HTTPS 资源域名。

```js
import { createHotfixClient } from '@lumiogames/update-kit/hotfix';
import { createWebHotfixHost } from '@lumiogames/update-kit/hotfix/browser';
import { bundledObjectPath } from '@lumiogames/update-kit/hotfix/protocol';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';
import trustedPublicKeys from './hotfix-demo/keys/trusted.json';

const packageRoot = new URL('/game/builds/web-105/client-bundle/', location.origin);
const assetOrigin = new URL('/hotfix-cdn/', location.origin).href;

async function packaged(path) {
  const response = await fetch(new URL(path, packageRoot), { cache: 'no-store', redirect: 'error' });
  if (!response.ok) throw new Error('首包读取失败 ' + response.status);
  return response;
}

async function createClient() {
  return createHotfixClient({
    scope: { app: 'market', target: 'web', channel: 'live', abi: 1 },
    programVersion: '1.0.0',
    crypto: createWebCrypto(trustedPublicKeys),
    host: createWebHotfixHost({ baseUrl: assetOrigin, databaseName: 'market-hotfix' }),
    bundled: {
      envelope: await (await packaged('version.json')).text(),
      manifestBytes: new Uint8Array(await (await packaged('bundled-catalog.json')).arrayBuffer()),
      async read(asset) {
        return new Uint8Array(await (await packaged(bundledObjectPath(asset))).arrayBuffer());
      },
    },
  });
}

export function startGame(ui, engine) {
  let session;
  async function enter() {
    try {
      if (!session) {
        const client = await createClient();
        const result = await client.start({
          onProgress: ({ loadedBytes, totalBytes }) => ui.progress(loadedBytes, totalBytes),
        });
        if (result.status === 'force-program-update') {
          ui.programUpdateRequired(result.minProgramVersion);
          return;
        }
        session = result.session;
      }
      await engine.enter(session);
      void session.prefetch().catch(error => engine.report(error));
    } catch (error) {
      ui.showRetry(error, enter);
    }
  }
  return enter();
}
```

在游戏启动时调用一次 `startGame(ui, engine)`。加载页把 `ui.showRetry(error, enter)` 的第二个参数接到重试按钮，单次尝试期间禁用按钮。这样，即使第一次失败发生在首包读取阶段，点击后也能重新读取同一网页构建的首包。正式游戏在 `engine.enter(session)` 中启动，后台预取使用同一会话。

## 局内按需读取

场景保存启动时取得的 `session`。例如读取第二章文字时，`resolve` 会一起准备该资产的直接和间接依赖。UI 退出时可通过本次等待的 `AbortSignal` 撤销请求，其他使用者仍可等待同一份下载。

```js
async function readChapterText(session, signal) {
  const handle = await session.resolve('chapter-2/text', { signal });
  try {
    return new TextDecoder().decode(await handle.readBytes());
  } finally {
    await handle.release();
  }
}
```

- 进入需整组就绪的关卡时，调用 `await session.ensureGroup('chapter-2', { signal })`。按组或 ID 指定后台预取可用 `session.prefetch({ groups: ['chapter-2'] })`。
- `await session.getGroupStatus('chapter-2')` 返回 `ready`、`loadedBytes` 和 `totalBytes`。进度按物理对象去重。仅提供 `bundled.read` 的首包资源在首次准备并校验后计入就绪字节，查状态本身不会触发下载。
- 图片和音频可在消费期间持有 `handle.toBlobUrl()` 返回的 URL。播放器或渲染器使用结束后调用 `await handle.release()`。全部句柄交回后再 `await session.close()`。[会话与句柄类型](../src/hotfix/contract.d.ts)

断网试玩由游戏自行选配，试玩用的脚本、入口和资源闭包需预先可用。局内切换场景继续使用既有会话，下次启动再确定程序与资源版本。

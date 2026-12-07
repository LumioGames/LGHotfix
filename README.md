# LGHotfix · 跨平台游戏更新插件

`@lumiogames/update-kit` 为游戏引擎提供资源读取和程序换版两个接口。资源会话按稳定 ID 读取已校验的字节。程序换版交给浏览器导航、小游戏的 UpdateManager，或 Steam 等发行平台。渲染引擎、平台 SDK、游戏存档和云厂商都可由使用方选择。

项目资料见[知识导航](.spec/knowledge/README.md)。首次正式发行使用[启动定版与分包热更架构](.spec/knowledge/features/rhi-vfs-hotfix.md)。其他资料包括[整版资源模块](.spec/knowledge/features/architecture.md)、[渠道调研](.spec/knowledge/features/platforms.md)、[双区部署](.spec/knowledge/standards/deployment.md)和[完整实施方案](.spec/plans/2026-12-06-update-kit.md)。命令行为 `game-update`。

## 自研 Web 的启动和局内分包

首次发行的制作配置和命令见[发布指南](.spec/knowledge/standards/deployment.md)。将 `client-bundle/` 放在当前网页构建的只读目录；公钥、程序兼容版本、资源基址与 ABI 随启动壳发布。示例的 `ui` 和 `engine` 代表接入游戏的加载界面与引擎。

```js
import { createHotfixClient } from '@lumiogames/update-kit/hotfix';
import { createWebHotfixHost } from '@lumiogames/update-kit/hotfix/browser';
import { bundledObjectPath } from '@lumiogames/update-kit/hotfix/protocol';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';

const packageRoot = new URL('/game/builds/web-105/client-bundle/', location.origin);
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

let session;
async function enter() {
  try {
    if (!session) {
      const client = await createClient();
      const result = await client.start({ onProgress: p => ui.progress(p.loadedBytes, p.totalBytes) });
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
await enter();
```

`session.getGroupStatus(group)` 返回已确认就绪的字节和在途下载的累计进度。仅提供 `bundled.read` 的首包资源，在首次准备并校验后计入就绪字节。状态查询只检查本地数据，下载由启动、预取或显式资源请求触发。

游戏可以在切场时等待 `session.ensureGroup('chapter-2', options)`，也可以用 `session.resolve('chapter-2/boss', options)` 准备依赖并获取该资源的句柄。传入本界面的 AbortSignal 可撤销这次等待。先释放游戏持有的资源句柄，再 `await session.close()`。Web 的业务模块及动态导入随 Vite 同源构建发行，正常打开或刷新网页后加载新代码。[可运行的网页接入示例](test-browser/fixtures/hotfix/bootstrap.ts) · [小游戏和 Unity 宿主设计](.spec/knowledge/features/rhi-vfs-hotfix.md)

## 本地验收

从本目录运行。发布工具使用 Node 22.13 及以上。新的 TS 热更内核用 `npm run build` 生成浏览器可加载的 ESM 与类型声明。源码包包含依赖锁。安装包可直接通过 `npm install ./lumiogames-update-kit-0.1.0.tgz` 加入另一项目。

```sh
npm ci
npm run build
npm test
node examples/verify.mjs
```

最后一条命令会在临时目录生成密钥、制作两个版本并启动两个回环 HTTP 源。它检查 PNG、WAV、字幕、字模的增量下载，演示断网、损坏文件、恢复和签名回滚，结束时清理示例数据。真实浏览器验收另用 `npm run test:browser`，可将 `UPDATE_KIT_CHROME` 指向已安装的 Chrome 可执行文件，或使用 Playwright 对应的 Chromium。

## 整版资源模块的既有接入示例

首发程序附带一份 `catalog.json`、它对应的基础资源、允许的下载地址和可信公钥。以下示例中的 `buildId`、`assetOrigin`、`keys`、`bundled` 以及基础资源读取函数均由所在游戏提供。构建号可以直接用生成该构建时的版本标识。

```js
import { createGameUpdates, createAssets, createWebCrypto } from '@lumiogames/update-kit';
import { createBrowserStore, createHttpTransport } from '@lumiogames/update-kit/browser';

const updates = createGameUpdates({
  target: 'web',
  program: { currentBuild: buildId },
  assets: () => createAssets({
    scope: { app: 'market', target: 'web', channel: 'live', abi: 1 },
    bundled,
    readBundled: id => engine.assets.readInstalledBytes(id),
    crypto: createWebCrypto(keys),
    store: createBrowserStore('market-updates'),
    transport: createHttpTransport(assetOrigin),
    validateAsset: (entry, bytes) => engine.assets.validate(entry, bytes),
  }),
});

if (updates.assets.status === 'enabled') {
  const resources = updates.assets.updates;
  const session = await resources.open();
  if (session.warning) engine.report(session.warning);
  engine.assets.setByteReader(id => session.read(id));
  void resources.stage().catch(error => engine.report(error.message));
  // 在游戏结束本局、所有消费者交回读取器时调用 await session.close()。
}
```

- `open()` 可以在资源源站不可用时使用。它选择已安装的基础资源或完整的缓存版本。`session.read(id)` 返回 Uint8Array。图像可转成 Blob 并解码，音频可送入宿主解码器，JSON、图集和字模使用游戏自带的解析器。解析器应从同一会话解析资源引用。游戏的素材校验可以同时检查字幕所需字形是否齐全。
- `stage()` 验签并准备下一会话。返回 `ready`、`current` 或 `superseded`，附带序号和实际下载成功的对象数、字节数。网络错误、未知公钥、空间不足、资源损坏会抛出带原因的错误。本局可继续使用原会话。回到安全点再 `open()`。同一字节内容即使换了资源 ID 也可以复用。
- 自有网页另提供同源 `./update-build.json`，例如 `{"build":"web-104"}`。安装的网页编译进同一构建号。上传完整新网页及其引用的文件后切换入口和构建号。游戏用 `await updates.program.check()` 发现变化，收到 `ready` 且存档成功后再 `await updates.program.activate()`。页面通过自己的地址重新导航，已运行的 JS 堆与进行中的操作不在原地替换。

## 小游戏和平台代管的程序

在小游戏主入口尽早取得宿主管理器。例如微信传 `manager: wx.getUpdateManager?.()`，抖音、TapTap、B 站小游戏传各自的管理器。程序的检查结果由宿主回调推进，游戏读取 `updates.program.state()` 即可。发现新包时可能是 `available`，只有 `ready` 才可应用。宿主读取失败或缺少接口会给出原因。小游戏中数据 CDN 的授权是独立条件。

```js
import { createGameUpdates, createAssets } from '@lumiogames/update-kit';
import { createMiniStore, createMiniTransport } from '@lumiogames/update-kit/mini';
import { createPortableCrypto } from '@lumiogames/update-kit/portable-crypto';

const updates = createGameUpdates({
  target: 'wechat',
  approvedAssets: reviewedBuild.assetDomainApproved,
  program: { manager: wx.getUpdateManager?.() },
  assets: () => createAssets({
    scope: reviewedBuild.scope, bundled, readBundled,
    crypto: createPortableCrypto(keys),
    store: createMiniStore(wx, { singleRuntime: true }),
    transport: createMiniTransport(wx, reviewedBuild.assetOrigin),
  }),
});
```

小游戏适配器通过宿主的 `request` 读取清单和二进制，使用用户文件目录和单独的同步缓存键。需要登记实际调用的 request 域名。示例的 `singleRuntime: true` 表示只有小游戏主 JS 运行时会写这份缓存；存在其他写入者时应使用默认配置或提供具备跨上下文锁的 Store。发行清单须能装入宿主允许的单项存储容量，按生产体积在真机验收。可携带的签名后端使用 BigInt 和固定版本的 noble 库，可由应用的打包器随首包编译；缺少相应能力的宿主可以注入等价的密码服务或使用原生分发。

引擎若通过地址播放音频或显示图片，可将 `await session.read(id)` 的已校验字节写入引擎自己的用户文件目录，按内容摘要和格式后缀命名，例如 `<sha256>.mp3`。再将目标宿主支持的本地地址交给播放器或图像对象。这样新旧两局能同时播放各自的配音。播放或绘制完毕再释放文件引用，并在真机上验证实际格式和路径。[微信音频对象](https://developers.weixin.qq.com/minigame/dev/api/media/audio/InnerAudioContext.html) · [微信图像对象](https://developers.weixin.qq.com/minigame/dev/api/render/image/Image.html) · [用户文件目录](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/file-system.html)

Steam 和 Roblox 的默认资产通道返回 `managed`，因此不会创建传入的下载器。Steam 使用 SteamPipe，Roblox 使用体验版本和平台资产。网页门户和小游戏在明确启用资源通道前返回 `approval-required`。没有已知适配的目标返回 `unsupported`。各渠道的发现、应用时机和资料见[平台调研](.spec/knowledge/features/platforms.md)。

独立上架的 iOS 和 Google Play 客户端分别选 `ios-app-store` 和 `google-play`。两者的程序状态均为 `managed`。在商店允许所交付的数据内容，且游戏已配置持久化与网络适配时，可用 `approvedAssets: true` 启用资源热更。

## 新游戏或新宿主

以稳定的项目 ID、发行目标、渠道、资源格式版本标识一条发行线。同一平台上不同游戏的清单与缓存彼此隔离。新引擎通常只需实现“从首包按 ID 取字节”和“解析这些字节”。独有的文件系统、传输或验签服务可实现 Store、Transport、Crypto 的公开接口。[类型声明](types.d.ts)

也可接入引擎自己的资源更新器，向工厂提供 `open` 和 `stage`。若该更新器有自己的安全缓存清理能力，再提供 `compact`。对只提供前两项的更新器，`await updates.compact()` 返回的状态为 `unsupported`。

新增宿主时，在安装包内给新目标传入 `adapter: { assetDelivery, createProgram }`。例如一台由设备商更新程序的展台，可让其 `createProgram()` 返回提供 `state/check/activate` 的原生桥接对象，再通过 `assetDelivery: 'cdn'` 使用展台本地缓存。已登记的发行渠道采用内置策略。WebView 是否由自己托管、外部域是否获准等由可信构建配置表达。没有 API 的渠道也应把状态交给上层，供游戏决定如何向玩家呈现。

## 发布与部署

制作发布包、双地区同步、回滚、密钥轮换及 Nginx/S3 放置方式见[发布与部署](.spec/knowledge/standards/deployment.md)。协议、并发和缓存生命周期见[架构说明](.spec/knowledge/features/architecture.md)。整个目录可迁入引擎仓库，入口不引用任何游戏工程文件。

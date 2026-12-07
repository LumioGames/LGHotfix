# 整版资源与宿主程序接口

已有项目通过 `createGameUpdates` 组合整版资源更新器和宿主程序更新器。新 Web 游戏做启动必需分包和局内预取时，请使用[分包热更接入](web.md)。

## 自有网页的整版资源

整版模式使用 format 1。程序随包附带一份 `catalog.json`、它对应的基础资源、允许的下载地址和可信公钥。以下示例中的 `buildId`、`assetOrigin`、`keys`、`bundled` 以及基础资源读取函数均由所在游戏提供。构建号可以直接用生成该构建时的版本标识。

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

- `open()` 可以在资源源站不可用时使用。它选择已安装的基础资源或完整的缓存版本。`await session.read(id)` 返回 Uint8Array。图像可转成 Blob 并解码，音频可送入宿主解码器，JSON、图集和字模使用游戏自带的解析器。解析器应从同一会话解析资源引用。游戏的素材校验可以同时检查字幕所需字形是否齐全。
- `stage()` 验签并准备下一会话。返回 `ready`、`current` 或 `superseded`，附带序号和实际下载成功的对象数、字节数。网络错误、未知公钥、空间不足、资源损坏会抛出带原因的错误。本局可继续使用原会话。下一次启动再 `open()`。同一字节内容即使换了资源 ID 也可以复用。
- 自有网页另提供同源 `./update-build.json`，例如 `{"build":"web-104"}`。安装的网页编译进同一构建号。上传完整新网页及其引用的文件后切换入口和构建号。游戏用 `await updates.program.check()` 发现变化，正常打开或刷新时，浏览器按新入口加载程序。若游戏提供显式重启按钮，可在状态为 `ready` 并保存进度后调用 `await updates.program.activate()`，通过同源导航启动新程序。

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

小游戏适配器通过宿主的 `request` 读取清单和二进制，使用用户文件目录和单独的同步缓存键。需要登记实际调用的 request 域名。示例的 `singleRuntime: true` 表示只有小游戏主 JS 运行时会写这份缓存。存在其他写入者时应使用默认配置或提供具备跨上下文锁的 Store。发行清单须能装入宿主允许的单项存储容量，按生产体积在真机验收。可携带的签名后端使用 BigInt 和固定版本的 noble 库，可由应用的打包器随首包编译。缺少相应能力的宿主可以注入等价的密码服务或使用原生分发。

引擎若通过地址播放音频或显示图片，可将 `await session.read(id)` 的已校验字节写入引擎自己的用户文件目录，按内容摘要和格式后缀命名，例如 `<sha256>.mp3`。再将目标宿主支持的本地地址交给播放器或图像对象。这样新旧两局能同时播放各自的配音。播放或绘制完毕再释放文件引用，并在真机上验证实际格式和路径。[微信音频对象](https://developers.weixin.qq.com/minigame/dev/api/media/audio/InnerAudioContext.html) · [微信图像对象](https://developers.weixin.qq.com/minigame/dev/api/render/image/Image.html) · [用户文件目录](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/file-system.html)

Steam 和 Roblox 的默认资产通道返回 `managed`，因此不会创建传入的下载器。Steam 使用 SteamPipe，Roblox 使用体验版本和平台资产。网页门户和小游戏在明确启用资源通道前返回 `approval-required`。没有已知适配的目标返回 `unsupported`。

独立上架的 iOS 和 Google Play 客户端分别选 `ios-app-store` 和 `google-play`。两者的程序状态均为 `managed`。在商店允许所交付的数据内容，且游戏已配置持久化与网络适配时，可用 `approvedAssets: true` 启用资源热更。

## 新游戏或新宿主

以稳定的项目 ID、发行目标、渠道、资源格式版本标识一条发行线。同一平台上不同游戏的清单与缓存彼此隔离。新引擎通常只需实现“从首包按 ID 取字节”和“解析这些字节”。独有的文件系统、传输或验签服务可实现 Store、Transport、Crypto 的公开接口。[类型声明](../types.d.ts)

也可接入引擎自己的资源更新器，向工厂提供 `open` 和 `stage`。若该更新器有自己的安全缓存清理能力，再提供 `compact`。对只提供前两项的更新器，`await updates.compact()` 返回的状态为 `unsupported`。

新增宿主时，在安装包内给新目标传入 `adapter: { assetDelivery, createProgram }`。例如一台由设备商更新程序的展台，可让其 `createProgram()` 返回提供 `state/check/activate` 的原生桥接对象，再通过 `assetDelivery: 'cdn'` 使用展台本地缓存。已登记的发行渠道采用内置策略。WebView 是否由自己托管、外部域是否获准等由可信构建配置表达。没有 API 的渠道也应把状态交给上层，供游戏决定如何向玩家呈现。

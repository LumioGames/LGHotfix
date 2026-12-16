# 五端业务包接入

一次编译业务函数，一次签发各端的资源清单，一次将同一批内容发布至两地。游戏在启动时选定版本，进行中的对局不换代码或素材。最低要求为发布机和桌面主进程使用 Node.js 22.13+，前端在构建时静态打包所选平台入口。

```text
受限 TS ──发布机编译── LGBC ──┐
PNG / 音频 / 字模 / 配表 / 文件 ─┴─ SHA-256 对象库
                                      │
                 每目标清单 ← 摘要与大小 ← Ed25519 签名探针
                                      │
                  两区先备齐内容，逐一更新 channels 入口
                                      ↓
           母包公钥 + 固定来源 + app / target / channel / abi
                                      ↓
        独占启动 → 验证 → 准备候选 → 写入待确认 → 首帧 → 健康版
                                    │            │
                                移动端换根     异常或中断
                                    │            ↓
                               重载续接一次   隔离失败版 → 上次健康版 / 首包
```

## 选定权限

母包固定平台、来源、公钥、协议、解释器、命令表、输入、渲染、音频、登录、支付、存档和权限校验。发布包承载受限逻辑、活动与 UI 状态转换、数值、文案和被动文件。自有后端仍须独立校验结算。VM 没有网络、文件、模块、宿主函数和支付权限。

`approvedAssets` 授予数据权限，`allowBytecode` 单独授权受限代码。下例只用于本地验收或已明确获准的目标。没有代码权限时继续用[分包资源接口](web.md)和母包内的游戏逻辑，构建时排除代码条目。不能让清单、查询参数或远程开关自行授权。原有 Unity 自发行脚本权限 `allowScripts` 互不通用。

[Apple 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements)限制下载改变功能的代码，[微信小游戏运营规范](https://developers.weixin.qq.com/minigame/product/)要求审核与实际运营一致，[Google Play](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en)对外部代码另有约束。沿用已审核功能的资源修正、文案与数值调整仍须核对地区和内容要求。玩法、UI、活动或修复涉及代码或功能变化时逐项确认渠道许可，必要时随渠道包重新审核。禁用 JIT 不保证免审。禁止换皮换游戏、隐藏功能、绕过 IAP、加载原生代码或扩大 SDK 权限。

## 制作与发布

先按[签名和发布](deployment.md#签名和发布)准备独立测试签名环境和 `hotfix-demo/keys/trusted.json`。在 `hotfix-demo/` 下准备 `tuning.json`（`{"shop":{"price":4}}`）、一张 `customer.png`、一个自定义二进制文件 `level.mapdata` 和 `frame.ts`。

```ts
export function frame(): number {
  const orders = input('orders');
  const price = config('config/tuning', 'shop.price');
  const total = state('bank') + orders * price + (orders >= 3 ? 2 : 0);
  setState('bank', total);
  emit(1, 1, 0, 0, 1);
  emit(2, 2, total, 4, 8);
  return total;
}
```

将以下内容保存为 `hotfix-demo/business.json`。`targets` 替代单一 `target`，可选其子集。同一批的 app、渠道、ABI、序号、发行名、最低母包版本与代码相同。每端验证自己的签名和清单，不能跨端重放。文件路径相对于配置目录，使用其内部的常规文件。

```json
{
  "format": 2, "app": "market", "channel": "test", "abi": 2,
  "targets": ["web", "lumio", "ios-app-store", "google-play", "pc-direct", "wechat"],
  "sequence": 1, "release": "day1", "minProgramVersion": "1.0.0",
  "keyId": "local-demo", "allowBytecode": true,
  "groups": { "boot": { "policy": "required", "bundled": true } },
  "assets": [
    { "id": "config/tuning", "file": "tuning.json", "group": "boot", "deps": [], "type": "application/json", "ext": "json" },
    { "id": "image/customer", "file": "customer.png", "group": "boot", "deps": [], "type": "image/png", "ext": "png" },
    { "id": "level/custom", "file": "level.mapdata", "group": "boot", "deps": [], "type": "application/octet-stream", "ext": "bin" },
    { "id": "logic/frame", "file": "frame.ts", "group": "boot", "deps": ["config/tuning","image/customer"], "kind": "bytecode", "type": "application/vnd.lumio.lgbc", "ext": "lgbc" }
  ]
}
```

```sh
npx --no-install game-update pack --config hotfix-demo/business.json --out hotfix-demo/day1
npx --no-install game-update publish --from hotfix-demo/day1 --keys hotfix-demo/keys/trusted.json --mirror hotfix-demo/cn/market --mirror hotfix-demo/global/market
```

- 每个 `<target>/client-bundle/` 随对应母包安装。保留整个 `<target>/cdn-release/` 与根目录签名 `targets.json` 做发布和回滚校验。批内同内容可能共用硬链接，制品只读，勿原地编辑。私钥和发布凭据不得进入静态目录、客户端或交付包。
- 代码只有一个 `boot` 组必需入口，可传 `.ts` 或已编译 `.lgbc`。通用文件以稳定 ID 和 `application/octet-stream`、`bin` 保存，游戏通过句柄读取字节。图片、音频、字模、动效等按既有格式登记。原始通用文件名不成为执行路径，不得伪装脚本、网页或原生程序。相同哈希须有相同物理属性。
- 可对数据条目添加 `"fileByTarget":{"wechat":"cn/zh.json","lumio":"cn/zh.json"}`，其余目标使用 `file`。签发前先完成地区文案投影和业务校验。代码不能按目标替换。
- 各源站仅对外提供 `objects/`、`manifests/`、`releases/`、`channels/`。对象按 SHA-256 去重，探针签名绑定清单摘要和大小，清单绑定每项摘要、大小、类型、依赖和组。首包、缓存和网络对象均须校验。保留历史不可变文件。HTTP 缓存、跨域与断点要求见[部署手册](deployment.md)。
- 整批校验和不可变内容准备通过后才推进各入口。一次发布不等于跨地区、跨目标的分布式事务。入口更新中断时保留原始制品，检查已推进的目标，再用同批重试。禁止降低已见序号或用同序号覆盖不同内容。

下一版修改代码并增加 `sequence`、`release`，输出到新目录，再执行一次 `publish`。若第 2 版有误，整批重签第 1 版为第 3 版。设备只下载本地缺少或损坏的对象。

```sh
npx --no-install game-update rollback --from hotfix-demo/day1 --sequence 3 --out hotfix-demo/revert3
npx --no-install game-update publish --from hotfix-demo/revert3 --keys hotfix-demo/keys/trusted.json --mirror hotfix-demo/cn/market --mirror hotfix-demo/global/market
```

## 业务函数与桥接

发布机用 TypeScript 解析器将源码编成 LGBC v1。母包只需静态解释器。不能直接下发既有任意 JS/TS 模块。逐步把计分、流程判断、活动派发和界面状态逻辑移到入口及同文件辅助函数，资源、触点、计时与本地化文本以壳定义的数值槽关联。

| 接口 | 语义与边界 |
| --- | --- |
| `export function frame(): number` | 无参数，有限数值计算。支持数字局部变量、赋值、条件、三元、循环、break、continue、算术、严格比较、逻辑、有限 Math 运算及非递归静态辅助函数。布尔值为 0 或 1。无动态属性、导入、闭包、异步、字符串求值 |
| `input('orders')` | 每帧一次输入快照。编译到表内的所有键都须提供自身有限数值字段，包括未走到的分支 |
| `config('config/tuning','shop.price')` | 创建 VM 时按自有数据属性路径绑定数值，可用十进制下标。文本、音频和图片由壳按本次会话解析 |
| `state('bank')`、`setState('bank', n)` | VM 实例内数值槽，初始为零。帧成功返回后提交。异常丢弃本帧状态和命令，长期存档由壳另行管理 |
| `emit(op, slot, a, b, c)` | 追加到连续 `Float64Array`。每帧只调用一次 `vm.frame(inputs)`，取回 `result` 和 `commands`。无逐精灵跨界回调 |

壳先验证整批长度为 5 的倍数、命令白名单、整数资源槽与坐标、尺寸等业务范围，再在本地按步长 5 绘制。示例中 `1,1,x,y,size` 绘制顾客，`2,2,amount,x,y` 显示金额。音频事件也使用固定编号。所有资源句柄限本局，严禁将命令解释成函数名、系统路径或任意平台 API。壳可先将整批绘制到离屏画布，确认后再展示。实际帧耗时须用目标设备测量。

解释器拒绝非法头、控制流、栈与操作数。代码最多 1 MiB，栈深 256，每帧默认 100,000 步和 4,096 条命令，上限分别为 1,000,000 和 16,384。超限、除零产生非有限值、非法输入立即失败。`/hotfix/vm` 的 `createBusinessVM(bytes, configs, limits)` 是底层解释入口，本身不做签名信任决策，线上使用下面的启动流程。

## 统一启动

以下为网页壳接线示例。`trustedKeys`、`baseUrl` 由安装版提供，`drawBatch` 由游戏实现并遵守上面的指令约束。`session.resolve(id)` 的句柄在最后一次使用后释放，长期保存的资源句柄在退出前释放。游戏退出时调用 `game.session.close()`。

```ts
import { startBusiness } from '@lumiogames/update-kit/hotfix/business';
import { createWebBusinessHost, readWebBundle } from '@lumiogames/update-kit/hotfix/browser';
import { createWebCrypto } from '@lumiogames/update-kit/protocol';

const crypto = createWebCrypto(trustedKeys);
const host = createWebBusinessHost({ baseUrl });
const game = await startBusiness({
  scope: { app: 'market', target: 'web', channel: 'test', abi: 2 },
  host, crypto, bundled: await readWebBundle(), programVersion: '1.0.0',
  approvedAssets: true, allowBytecode: true, timeoutMs: 15_000,
  defaults: { 'config/tuning': { shop: { price: 1, currency: 'coin' } } },
  validateConfig(configs) {
    const tuning = configs['config/tuning'] as { shop: { price: number } };
    if (!Number.isSafeInteger(tuning.shop.price) || tuning.shop.price <= 0) {
      throw new Error('Invalid shop price');
    }
  },
  async boot({ vm, session }, signal) {
    const handle = await session.resolve('image/customer', { signal });
    try {
      const image = await handle.readBytes();
      signal.throwIfAborted();
      const { commands } = vm.frame({ orders: 3 });
      await drawBatch(commands, image, signal);
    } finally {
      await handle.release();
    }
  },
});
```

- `ready` 才开始正常循环。示例第一次订单为 3 时得到 14。`recovery` 记录回退原因，界面和遥测应保留原始问题。
- `reloading` 时让 WebView 导航，旧上下文停止进入游戏。新入口用同一母包配置重新调用 `startBusiness`。`force-program-update` 则引导更新至 `minProgramVersion` 或更高的官方母包。
- `boot` 必须真正执行成功一帧、完成最小可玩路径后才返回。首次未确认退出会在下一次启动发现，抛错或超时触发恢复。默认 15 秒从配置语义校验开始，覆盖 VM 创建和首帧，准备下载与前置读取单独计时。异步操作必须遵守 `signal`，退出时撤销订阅和局部副作用。超时无法抢占任意同步壳逻辑。确认之后的游戏异常由游戏处理，启动熔断不替代运行期监控。
- 明确的离线模式传 `offline: true`，仍需可读的安装版与本地数据。不要把签名错误、同序冲突、用户取消或要求升级程序统一当作断网。保留失败原因，提供手动重试。启动期间同一作用域只允许一个所有者，其他窗口须等待或重试。

## 配表演进

`defaults` 以必需 JSON 资源 ID 建立母包基线。每次使用该基线和已验证版本的补丁调用 `mergeConfig`，不继承上次热更的临时键。普通对象递归补齐，允许增键，同路径类型不兼容或出现危险原型键时失败。数组整表替换，元素结构、引用和唯一性由`validateConfig` 校验。所有检查成功再安装到游戏，勿在验证中写全局状态。

例如母包 `{"shop":{"price":1,"currency":"coin"},"tabs":[1]}` 接收 `{"shop":{"price":5},"tabs":[1,3],"event":{"enabled":true}}` 后，仍有 `currency:"coin"`，价为 5，标签为 `[1,3]`，新增 event 可用。新增可选字段和同语义数值调整沿用 ABI。删除或更名必需字段、改变单位、类型、存档解释、资源槽、指令或解释器格式要发新母包并提升 ABI。`minProgramVersion` 仅作同一 ABI 内的最低程序门槛。

## 五端宿主

所有入口都以 `@lumiogames/update-kit` 为前缀。不同端只替换启动参数，运行的 LGBC 完全相同。

### 官网和 Lumio 创作中心

`web` 与 `lumio` 分别构建受信启动壳。同源、不可变的 `client-bundle/` 归属于自己的壳版本。`createWebBusinessHost` 以 IndexedDB 保存隔离记录和对象，用 Web Locks 互斥。生产使用 HTTPS，CSP 只放行固定资源域，嵌入页要有可用的源、持久存储和锁。跨域 CDN 设置见[部署手册](deployment.md)。离线网页还需宿主预缓存安装壳。需要更换壳本身时走原同源导航。

### iOS 和 Android

```ts
import { WebView } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { createCapacitorMount } from '@lumiogames/update-kit/hotfix/capacitor';

const mount = createCapacitorMount({
  platform, filesystem: Filesystem, webView: WebView,
  directory: platform === 'ios' ? Directory.LibraryNoCloud : Directory.Data,
  shell,
});
const nativeOptions = {
  host: createWebBusinessHost({ baseUrl, singleRuntime: true }),
  mount, bundled: mount.bundled,
};
```

使用 `ios-app-store` 或 `google-play`。`shell` 是从安装构建文件清单取得的 `Record<string, Uint8Array>`，包括 `index.html`、原 JS/CSS、所有入口依赖和原 `client-bundle/`，文件名用安全相对路径。`hotfix/` 留给插件。壳文件不可来自远端，重载后仍须传入相同的安装文件。`singleRuntime` 只用于确知单一 WebView 的场合。若系统 WebCrypto 不支持 Ed25519，显式装配 `createPortableCrypto`。确保应用私有根目录存在、可写，二进制 I/O 不设文本编码。

插件按作用域、壳指纹和清单摘要隔离目录。将内置壳与本次 `hotfix/` 的签名探针、清单、全部内容对象展开到同卷暂存目录，重新列目录并逐个读回校验，原子 rename 后再调用 `WebView.setServerBasePath`。原生端加载固定 `index.html`，通过 `getServerBasePath` 识别重载。禁配 `server.url`，不调用 `persistServerBasePath`，冷启动从可信安装入口重验。为缓存、完整新目录和上一好版预留空间，按需资源在物化正常候选根时也会下载。磁盘回收须避开当前、待启动和恢复目录。

如果首次试运行失败，旧安装版里尚未下载的按需资源不能阻塞回退。恢复安装版时使用独立的 `installed/<清单摘要>` 目录，信封和清单必须逐字节匹配受信安装包。只物化安装壳、签名元数据、内置与启动必需组的完整依赖闭包。未随包的可选文件仍由资源会话按需验证和读取。候选重载时本地清单或必需对象消失，会隔离该序号并恢复旧版。若已确认根在下一次切入之前校验失败，保留其签名序号并从安装版启动，提示 `recovery`，等待更高序号修复。恢复导航也被打断时，从可信安装入口冷启动，避免重复换根。`startBusiness` 的 `signal` 还会传入镜像物化流程，在目录改名与请求导航前检查。已经提交但尚未导航的完整目录可在下次启动重新验证。

### PC 自发行壳

```ts
import { createDesktopHotfixHost, readDesktopBundle } from '@lumiogames/update-kit/hotfix/desktop';
const desktopOptions = {
  host: createDesktopHotfixHost({ root: privateCacheDirectory, baseUrl, crypto }),
  bundled: await readDesktopBundle(installedBundleDirectory),
};
```

`pc-direct` 在 Node 主进程或自研可信壳的 Node 辅助进程内使用私有可写目录和 SQLite 进程锁。Electron 禁用页面 Node 集成，启用上下文隔离与 sandbox，经固定 IPC 传递输入和批命令。Steam 的平台程序仍按 SteamPipe 交付，不能套用自发行授权。

### 微信小游戏

```ts
import { createPortableCrypto } from '@lumiogames/update-kit/portable-crypto';
import { createWeChatHotfixHost, readWeChatBundle } from '@lumiogames/update-kit/hotfix/wechat';

const wxCrypto = createPortableCrypto(trustedKeys);
const miniOptions = {
  crypto: wxCrypto,
  host: createWeChatHotfixHost({ api: wx, baseUrl, crypto: wxCrypto }),
  bundled: await readWeChatBundle(wx, 'client-bundle'),
};
```

在主 JS 环境静态打包解释器、密码库与宿主，首包带入 `client-bundle/`。选择支持 BigInt、TypedArray 和所需文件接口的基础库，配置 HTTPS 合法域名及存储预算。`wx.request` 取得二进制，`FileSystemManager` 只存数据，签名校验和字节码解释在本地执行。不用 `eval`、`new Function`、本地动态 `require` 或远端 WASM。用同一主上下文维护启动锁。Canvas、输入与音频留在壳，声音文件使用保留后缀的已校验句柄并持有到播放结束。解释器升级与平台 API 新增走小游戏正式发版。

[业务类型](../src/hotfix/business-contract.d.ts) · [资源会话](../src/hotfix/contract.d.ts) · [老八煎饼摊迁移](laoba-migration.md)

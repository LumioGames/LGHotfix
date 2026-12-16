# 《老八煎饼摊》从 ABI 1 迁移到业务包

此清单以现有 `laoba-jianbing` 工程与双区脚本为对照。游戏和运维工程仍维持现状。先在本地 `test` 渠道完成接入，保留 `live/1` 服务旧母包。示例选用新 ABI 2，正式值由游戏发行记录确定。[五端接口与命令](business.md)

## 1. 明确母包与权限

升级 `Client/app` 中的 `@lumiogames/update-kit`，按[安装说明](../INSTALL.md)验证 CLI。将公钥、源、渠道、程序版本和 `allowBytecode` 固定到受信构建，保留 `Config/hotfix.json` 中 `approvedAssets`、`offlineFallback` 的独立含义。现有配置没有授权下载业务代码。不要将 `dev` 或未获准的其他站点批量开启。

| 当前入口 | 迁移动作 |
| --- | --- |
| `web`、`lumio` 的 `web-v2` | 在 `Client/app/src/host/web-hotfix.ts` 复用原加载画面和重试入口。接入 `createWebBusinessHost`、`readWebBundle` 与 `startBusiness`，保留同源母包导航。分别验证官网和创作中心嵌入来源的 CSP、CORS、Web Locks 与存储 |
| `wechat` 的 `minigame-v2` | 在 `Client/app/src/host/minigame-entry.ts` 的启动路径使用 `createWeChatHotfixHost`、`readWeChatBundle`、`createPortableCrypto`。解释器静态进包，复用 Canvas、音频、触点和更新管理器。核对白名单、包体、空间及发行审批 |
| `mobile` 由平台管理 | `Client/app/src/platform/hotfix/hotfix-config.ts` 的硬限制与 `Shells/capacitor-mobile` 的 `stage:web` 剥离是现有保护。先获准、建立独立母包构建，明确映射到 `ios-app-store` 与 `google-play`。加入 Filesystem 和 WebView 桥，随安装包生成可信文件列表。保持 `server.url` 禁用，原商店构建继续保留其检查 |
| `steam` 由平台管理 | Steam 继续走 SteamPipe。自发行 PC 壳新增 `pc-direct`，使用应用私有目录、`readDesktopBundle` 与 `createDesktopHotfixHost`。不要将 Steam 目标直接重命名成自发行 |

## 2. 固定配表语义后再放宽字段

1. 从安装版取得独立的七份默认表。由 `Client/app/src/platform/hotfix/hotfix-contract.ts` 的逻辑 ID 建立 `defaults`，覆盖 `config/tuning`、`config/economy`、`config/customers`、`config/orders`、`config/community`、`config/text-zh-CN`、`config/text-en`。不要从上一热更的可变全局对象生成基线。
2. 在 `hotfix-apply.ts` 以 `mergeConfig` 和同步 `validateConfig` 替代 `shapeDiff` 全键相等。`startBusiness` 已代为合并，接入方只消费 `configs`。缺省字段继承安装版，新增键保留，数组整表替换。整份必需表缺失、同路径类型改变、危险原型字段或引用断裂应失败。旧文案如需 `upgradeV1Text`，先在旧 ABI 兼容层或出包前完成。
3. `Tools/pack-hotfix.mjs` 按 `Config/platforms/<target>.json` 的 `cnFictionalize` 和 `Config/cn-fictionalize.json` 调用现有 `textForTarget`，先做地区覆写再做目标覆写。保留 R-10 禁词检查。用同一投影生成安装版默认值和下载版，检查合并后的实际显示文本，防止默认值补回不应显示的内容。双语键、占位符和引用应覆盖当前功能，点阵字号 10 和 12、问号回退及 `findMissingGlyphs` 检查继续保留。
4. 保留 `cloudSaveMaxBytes` 与安装值一致、`dailyHistoryLimit` 为正且不超过安装上限、`customersPerDay` 正值、`boardTabs` 元素为有效字符串等检查。验证顾客 ID、订单、经济表、社区、音频索引和存档引用。先构建候选快照并验证字模与本局资源，最后一次应用。失败释放临时句柄，清除订阅，避免把半套数据写回旧会话。
5. 新增可选活动字段、调价、修正文案沿用 ABI。删除必需语义、换单位、重释存档、修改渲染槽或新增 SDK 能力要提升 ABI 并发母包。同 ABI 内需要更新的解释器小版本用 `minProgramVersion` 拦截。存档的兼容与备份单独验收。

## 3. 改造制作端和业务入口

让现有 `Tools/pack-hotfix.mjs` 一次准备一个输入目录。复用 `full` 和 `lite` 选材，正式版使用完整素材。把单一 `target` 换成已经准入的 `targets`，按[业务包配置](business.md#制作与发布)增加单个 `logic/frame`，以 `fileByTarget` 为双语表指定各地区投影。不要对同一份代码做平台分支编译。示例的 `customersPerDay` 用 `config('config/tuning', 'customersPerDay')` 读取。

| 分组 | 现有资源和建议 |
| --- | --- |
| `shell` | `shell/loading` 保持 required 且随包，最低限度加载与失败提示由母包独立提供 |
| `boot` | `font/pixel-font-data`、七份表和 LGBC 入口设为 required。原来 `bundled: false`，新母包改为 `true`，保证冷启动可执行完整基础版。保留 orders → customers、文案 → 字模等依赖 |
| `audio-core` | `audio/kb`、`audio/voice-clips`、`audio/sfx/...` 预取。必须离线播放的内容纳入内置闭包 |
| `audio-drama`、`audio-voices-new` | `audio/vo/...`、`audio/vo-new/...` 按需。移动端物化整根会读全量对象，须另测峰值磁盘、内存和首启耗时 |

优先迁移订单计价、活动奖励和 UI 状态判断，按相同输入对照旧逻辑。壳将触点、订单、时间等转成数值输入，VM 批量输出图像槽、文本槽和音效事件。逻辑 ID 在当前会话解析，计时、随机源、支付和存档留在受信端。`boot` 里真实执行 VM 和最小首帧，完成后确认。`reloading` 应结束旧页启动，`force-program-update` 走渠道升级。断网按明确离线策略重开，签名、冲突和 ABI 错误单独展示。退出关闭会话。

## 4. 接入双区发行

```text
https://hotfix.lumio.games/laoba-jianbing/channels/laoba-jianbing/web/live/2/version.json
https://hotfix.lumiogames.cn/laoba-jianbing/channels/laoba-jianbing/lumio/live/2/version.json
https://hotfix.lumiogames.cn/laoba-jianbing/channels/laoba-jianbing/wechat/live/2/version.json
```

游戏名第一次是站点目录，第二次属于签名作用域，不能去重。沿用 `web` 的海外源和 `lumio`、`wechat` 的国内源。新壳按地区在构建时选择现有源。保留单目标兼容输出 `<out>/<target>/cdn-release` 和 `client-bundle`。

现有 `OpsDeploy/scripts/sync-hotfix-cdn.sh` 逐目标制作与发布。要一次签发，把制作端改为一次 `pack` 并用整批根目录作 `publish --from`，两个 `--mirror` 分别指向当地暂存的 `<app>/` 根。复用原脚本的四个前缀同步阶段，先把 `objects`、`manifests` 和 `releases` 不删除地传到两区并验证，再更新 `channels`。不要把 `targets.json`、签名材料或锁文件同步到外网。旧脚本不会自动识别新的制作流程。若暂留逐目标发布，须明确它不具备整批发布前校验与准备保证。

## 5. 首发和撤回演练

- 本地生成测试密钥，用两个本地源完成测试渠道的发布。相同输入对照安装版、仅逻辑变更版、配表与音频变更版。检查二进制对象增量和跨渠道拒绝，确认局中不换版。
- 破坏签名、字模、必需表、原生暂存目录和一帧运算。首次升级前不访问语音按需组，验证首帧故障时只靠安装版必需闭包即可恢复。再模拟换根后候选清单缺失，以及好版根被改写。模拟无网、磁盘不足、换根中断、首帧超时和强杀。重开须能识别故障，隔离坏序号并恢复健康版，存档不受影响。使用更高序号重签旧内容，确认两地入口一致。
- 先跑开发者工具和测试轨道，再测 iOS、Android 与微信真机。核对全量素材磁盘、包体、播放、低端机帧耗时、前后台切换、登录和支付。保留送审版本及变更说明。无代码许可的渠道维持母包逻辑与允许的数据更新。

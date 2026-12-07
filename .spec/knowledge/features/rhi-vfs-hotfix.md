---
name: rhi-vfs-hotfix
description: 跨引擎 RHI 虚拟文件系统、两段式分包边玩边下与全球单域名双源热更设计，规划与对接多端引擎时查
metadata:
  type: doc
  status: 设计中
---

# 跨引擎 RHI 热更新与虚拟文件系统（VFS）设计概要

本设计在现有签名双源底座（[框架架构](architecture.md)）之上，将 LGHotfix 升级为面向**全栈 TypeScript 自研引擎、小游戏与 Unity（PuerTS）**的通用工业级热更新系统，完整覆盖**全球单域名双区 CDN 部署、两段式版本校验、分包与依赖图、并发流式“边玩边下”、沙盒物理目录与本地校验账本、以及 RHI 跨宿主无缝集成**。

## 背景 / 目标

- **全栈 TS 与跨引擎复用**：业务与自研引擎全部采用 TypeScript；优先支撑自研 Web 游戏直接热更代码与资源，并支持将同一套 TS 代码仓库直接导入 Unity（通过 PuerTS 运行 TS 核心，调用极薄 C# 底层桥接）一键打包发布。
- **极简全球网络入口**：对外只暴露**全球唯一一个 HTTPS 资源域名**，由权威 DNS 按地域智能解析至国内已备案 CDN 与海外全球 CDN，客户端零多域名切源复杂度。
- **中大型游戏资源调度能力**：解决现有整版镜像模型下的五大工程瓶颈——每次检查拉全量清单流量大、冷启动全盘重算哈希卡顿、无后缀裸字节无法供引擎直接挂载路径、单线程无进度条/无断点续传、以及不支持分包“边玩边下”与沙盒容量 LRU 淘汰。

---

## 设计

### 一、服务端与全球单域名双区 CDN 部署架构

#### 1. 网络拓扑（单域名 + GeoDNS 智能分流）

客户端安装包与配置中仅填写唯一固定基址（如 `https://assets.example.com`），不维护多域名竞速状态机。区域加速与回源完全在网络基础设施层闭合：

```mermaid
flowchart LR
    Pack["构建与签名机 (game-update)"] -->|"条件写同步"| OriginCN["国内对象存储 (COS / OSS / S3 CN)"]
    Pack -->|"条件写同步"| OriginGL["海外对象存储或源站 (S3 US / 静态源)"]
    OriginCN --> CDNCN["国内 CDN (已完成 ICP 备案)"]
    OriginGL --> CDNGL["海外全球 CDN (CloudFront / Cloudflare)"]
    DNS["单一域名 assets.example.com (GeoDNS 智能解析)"] -->|"中国内地访客"| CDNCN
    DNS -->|"海外访客"| CDNGL
```

- **跨网漂移零风险**：国内与海外两个源站存放**逐字节一致的签名文件、清单哈希与对象路径**。即便玩家中途切换网络代理在国内外 CDN 之间漂移，拉取到的 `objects/` 和 `manifests/` 哈希与签名完全通用，断点续传也能直接衔接。

#### 2. 源站目录规范与 CDN 缓存头 / 响应头要求

| 公开路径 | 内容性质 | CDN 缓存策略与必选 HTTP 头 |
| --- | --- | --- |
| `channels/<app>/<target>/<channel>/<abi>/version.json` | 百字节级签名版本探针（唯一可变入口） | `Cache-Control: no-cache, must-revalidate`；保留 `ETag`；严禁缓存 4xx/5xx |
| `manifests/<manifestSha256>.json` | 完整分包清单（内容寻址，永久不可变） | `Cache-Control: public, max-age=31536000, immutable`；开启 Gzip / Brotli 压缩 |
| `objects/<sha256前2位>/<64位sha256>.<ext>` | 真实资源或受控脚本分包（永久不可变） | `Cache-Control: public, max-age=31536000, immutable`；**必须开启 `Accept-Ranges: bytes`**（供大文件断点续传） |
| `releases/<app>/<target>/<channel>/<abi>/<sequence>.json` | 按序号归档的历史版本探针快照 | `Cache-Control: public, max-age=31536000, immutable` |
| `update-build.json`（仅自有 Web 程序站同源部署） | 当前网页入口构建号（如 `{"build":"web-105"}`） | 与 `index.html` 一并 `Cache-Control: no-cache, must-revalidate` |

- **跨域（CORS）配置**：Web 游戏访问资源域名时，国内与海外 CDN 统一返回 `Access-Control-Allow-Origin`、`Access-Control-Allow-Methods: GET, HEAD, OPTIONS`、`Access-Control-Allow-Headers: Range, If-None-Match`，并显式暴露 `Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, ETag`，确保浏览器 `fetch` 流式读取进度与 `Range` 续传正常工作。
- **双源四步无撕裂发布流程（`game-update publish`）**：
  1. **上传不可变对象**：向国内、海外双源并发写入本次新增的 `objects/<2位>/<sha256>.<ext>`（使用 `If-None-Match: "*"` 防覆盖既有内容）。
  2. **上传不可变清单与归档**：向双源写入 `manifests/<manifestSha256>.json` 与 `releases/.../<sequence>.json`。
  3. **双源完整性复核**：分别校验国内、海外源站的新增对象与清单均已可读且字节数一致。
  4. **原子切换版本探针**：最后通过 ETag 比较交换（`If-Match`）或原子重命名切换两地的 `version.json`。任意一端中断可直接重跑命令幂等恢复；旧对象与旧清单按保留周期留存，保证正在游玩的旧会话不发生 404。

---

### 二、两段式协议与分包依赖清单

#### 1. 第一段：轻量签名版本探针（`version.json`）

外层继续采用现有 Ed25519 签名信封 `{ keyId, payload, signature }`，客户端内置公钥表验签。`payload` 结构控制在 300 字节以内：

```json
{
  "format": 2,
  "app": "market",
  "target": "web",
  "channel": "live",
  "abi": 1,
  "sequence": 12,
  "release": "1.2.0-p3",
  "minProgramVersion": "1.2.0",
  "manifestSha256": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "manifestSize": 48210,
  "bootBytes": 2450120
}
```

**客户端三步版本判决逻辑**：
1. **验签与作用域核对**：Ed25519 验签失败或 `app/target/channel/abi` 不一致，立即拒绝并上报具体错误。
2. **母包程序兼容判决（强更整包拦截）**：若客户端自身程序版本 `< minProgramVersion`，直接返回 `force-program-update`（网页端触发页面重载换新入口，小游戏触发宿主重启，App Store / Google Play 弹窗引导前往商店更新安装包），**不下载资源清单**。
3. **热更幂等与防降级判决**：
   - 若玩家刚从商店升级了更高版本的母包（`母包内置 sequence > 本地沙盒 sequence`），自动废止旧沙盒指针，以新母包为基线；
   - 若 `远端 sequence < 当前基线 sequence`（个别 CDN 边缘节点尚未刷新），返回 `superseded`，严禁降级；
   - 若 `远端 manifestSha256 === 当前生效 manifestSha256`，**0 额外流量直接判定为最新（`current`）进入游戏**；
   - 若 `远端 sequence > 当前基线 sequence` 且摘要变化，按 `manifests/<manifestSha256>.json` 拉取完整清单并计算增量。

#### 2. 第二段：不可变分包与依赖清单（`manifests/<manifestSha256>.json`）

通过客户端对整份清单字节计算 SHA-256 与已验签 `version.json` 中的 `manifestSha256` 比对完成信任链传递：

```json
{
  "format": 2,
  "app": "market", "target": "web", "channel": "live", "abi": 1,
  "sequence": 12, "release": "1.2.0-p3",
  "groups": {
    "boot":      { "policy": "required",  "evictable": false, "order": 0 },
    "common-fx": { "policy": "on-demand", "evictable": false },
    "chapter-1": { "policy": "required",  "evictable": false, "order": 10 },
    "chapter-2": { "policy": "preload",   "evictable": true,  "order": 20 },
    "voice-jp":  { "policy": "on-demand", "evictable": true }
  },
  "assets": [
    {
      "id": "scripts/game-main",
      "ext": "mjs",
      "kind": "script",
      "type": "application/javascript",
      "group": "boot",
      "size": 184320,
      "sha256": "a3f901...",
      "deps": []
    },
    {
      "id": "heroes/knight/prefab",
      "ext": "bundle",
      "kind": "data",
      "type": "application/octet-stream",
      "group": "chapter-1",
      "size": 1048576,
      "sha256": "b7c28e...",
      "deps": ["common/shaders", "heroes/knight/tex"]
    }
  ]
}
```

- **三种分包策略（`policy`）**：
  - `required`（如 `boot`）：启动 Loading 页必须 100% 校验落盘后，该版本才可切换为生效 `head`。用于核心配置、首屏资源及允许脚本热更渠道的主业务脚本包。
  - `preload`（如关卡章节）：进入游戏后由下载调度器按 `order` 权重从小到大，在后台以低优先级自动静默预下载。
  - `on-demand`（如多语种配音、活动 DLC 及跨章节公共依赖组）：默认不主动预下，业务代码调用 `ensureGroup` 或 `resolve`（或被其他分组通过 `deps` 引用）时按需拉取。
- **依赖图（`deps`）**：构建期 `game-update pack` 校验无环（DAG）。无论是自研引擎的“图集配置 -> 贴图”、骨骼动画的“`.skel` -> `.atlas` -> `.png`”，还是 Unity 导入的 `AssetBundle` 依赖链，请求主资源 ID 时内核自动递归展开所有依赖并一并确保落盘就绪。
- **脚本与数据分级管控（`kind`）**：
  - `kind: "data"` 在所有启用资源通道的目标可用；
  - `kind: "script"` 按 `target` 合规表严格门控：在 `wechat / douyin / bili-mini / taptap / ios-app-store（默认严格策略）` 下，打包期与运行期均直接拒绝 `kind: "script"`，代码一律走平台程序通道；在自有 `web` 或显式开启脚本热更的 `unity-puerts` 目标（如 PC、安卓自发包或合规修复包）下放行，并强制归入 `boot` 组与新配表原子同步生效。

---

### 三、四级内容分层、打包管线与分 Group 规则

#### 1. 游戏全资产四级分层（首包 vs 启动必下 vs 边玩边下 vs 可选 DLC）

将“首包内置（物理打进安装包）”与“运行期拉取策略”正交解耦，游戏全部文件严格归入四层：

| 层级 | 分组配置特征 | 出厂物理位置 | 放什么内容（严格判据） | 客户端运行行为 |
| --- | --- | --- | --- | --- |
| **L0：母包基线层（首包内置）** | `bundled: true` + `policy: "required"` | 随安装包 / 小游戏主包 / 首屏包下发，同时同步至双 CDN | **断网也能跑起热更界面、最好能直接玩完新手前 3 分钟的最小闭环**：<br>1. 宿主壳、热更引导层 `bootstrap`、信任公钥集、`bundled-catalog.json`<br>2. 闪屏 Logo、热更 Loading 进度条 UI、基础字体子集、错误提示文案<br>3. 包体允许时纳入主城骨架或新手第 1 关 | 首开 **0 网络等待**直接运行；后续热更时，L0 中未改动的资产通过 `sha256` 直接原地复用，不重复下载、不往沙盒二次拷贝。 |
| **L1：启动强制必下层（`boot`）** | `policy: "required"`（相对 L0 的变更及未进首包的必下项） | 远端双 CDN → 下载至沙盒常驻区（`evictable: false`） | **新旧不一致就会算错、崩盘或协议失配的全局核心资产**：<br>1. 主业务脚本包（允许脚本热更的目标，如 `game-main.mjs`）<br>2. 全局数值配表与协议定义（道具表、技能表、商城表，严禁旧表进新服）<br>3. 全局公共 Shader、核心通用 UI 图集、主字体<br>4. 若首包极度瘦身未带新手关，则将新手第 1 关放入 L1 | 启动 `probe()` 发现新版后，卡在热更 Loading 进度条执行 `syncBoot()`；**仅下载 L1 与本地的差集**，100% 校验落盘后才原子切换 `head.json` 放行进入游戏。 |
| **L2：边玩边下巡航层（主线章节）** | `bundled: false` + `policy: "preload"` + `order: 10..N` | 仅在远端双 CDN → 后台静默下载至沙盒动态区（旧章节 `evictable: true`） | **玩家按进度先后解锁体验的内容**：<br>1. 按章节/关卡切分的地图、怪物模型、关卡音效与 BGM（`chapter-2`、`chapter-3`…）<br>2. 中后期解锁的系统界面、活动副本、过场动画 | 进游戏后后台低并发限流静默按 `order` 顺序预下载；玩家提前点入未下完章节时瞬间提权插队；空间不足时已通关旧章节可按 LRU 自动淘汰。 |
| **L3：按需可选层（DLC / 扩展包）** | `bundled: false` + `policy: "on-demand"` + `evictable: true` | 仅在远端双 CDN | **部分玩家才会消费的大体积非主线资产**：<br>1. 非当前系统语种的全量配音包（`voice-en`、`voice-jp` 等）<br>2. 独立子玩法、高清图鉴立绘包、往期剧情回放 | 后台 `prefetch` **永不自动下载**；仅当玩家切换语音或点击对应子玩法入口时显式触发下载。 |

#### 2. 声明式打包配置与双产物输出（`game-update pack`）

禁止手工维护数千条单文件 JSON。构建侧采用**目录匹配规则 + 自动依赖提取**，一次 `pack` 同时产出**客户端首包内置目录**与**CDN 全量发布目录**：

```json
{
  "app": "market", "target": "web", "channel": "live", "abi": 1,
  "sequence": 12, "release": "1.2.0", "minProgramVersion": "1.2.0",
  "keyId": "release-a",
  "groups": {
    "boot":      { "policy": "required",  "bundled": true,  "evictable": false, "order": 0 },
    "chapter-1": { "policy": "required",  "bundled": true,  "evictable": false, "order": 10 },
    "chapter-2": { "policy": "preload",   "bundled": false, "evictable": true,  "order": 20 },
    "chapter-3": { "policy": "preload",   "bundled": false, "evictable": true,  "order": 30 },
    "voice-zh":  { "policy": "preload",   "bundled": false, "evictable": true,  "order": 15 },
    "voice-jp":  { "policy": "on-demand", "bundled": false, "evictable": true }
  },
  "rules": [
    { "match": "dist/scripts/**/*.mjs",    "group": "boot",      "kind": "script", "idPrefix": "scripts" },
    { "match": "assets/configs/**/*.bin",  "group": "boot",      "idPrefix": "configs" },
    { "match": "assets/ui-core/**/*",      "group": "boot",      "idPrefix": "ui-core" },
    { "match": "assets/chapters/ch1/**/*", "group": "chapter-1", "idPrefix": "ch1" },
    { "match": "assets/chapters/ch2/**/*", "group": "chapter-2", "idPrefix": "ch2" },
    { "match": "assets/chapters/ch3/**/*", "group": "chapter-3", "idPrefix": "ch3" },
    { "match": "assets/voices/zh/**/*",    "group": "voice-zh",  "idPrefix": "voices/zh" },
    { "match": "assets/voices/jp/**/*",    "group": "voice-jp",  "idPrefix": "voices/jp" }
  ]
}
```

- **双产物输出结构**：
  1. `out/client-bundle/`（随客户端首包内置，如打入 `StreamingAssets` 或小游戏主包）：仅包含 `bundled: true` 分组的对象及 `bundled-catalog.json`，确保首包体积最小化。
  2. `out/cdn-release/`（交由 `game-update publish` 同步至国内/海外双源站）：包含 L0～L3 **全量** `objects/`、`manifests/<manifestSha256>.json` 与已签名 `version.json`（保留 L0 远端副本，确保首包文件后续可单独热更替换及损坏自愈）。

#### 3. 分 Group 的四条构建铁律（打包期静态校验）

1. **单对象粒度平衡（64KB ～ 8MB 黄金区间）**：
   避免上千个 1KB 零散碎文件引发移动端文件 IO 与建连风暴（小碎图在美术导出期合成为图集 Atlas，零散配表合并为模块级紧凑包）；同时禁止将多章节打成上百 MB 单一巨包（否则改 1 张图需重下整包），超长视频在构建期切片。
2. **跨 Group 公共依赖自动提升（防冗余打包）**：
   打包器解析资源引用关系（如 `.atlas -> .png`、`.gltf -> 贴图/.bin`、Unity 导出的 `AssetBundleManifest` 依赖链）。凡是被 **≥2 个不同业务 Group 共同引用**的底层资产（如公共特效贴图、共享材质 Bundle），若未显式归入 `boot`，打包器自动将其提升至共享依赖组（如 `common-shared`，`policy: "on-demand"`），并在引用方的 `deps` 中建立指向，杜绝同一份贴图在多个章节包里重复打包。构建期强制校验 `deps` 有向无环（DAG）且无悬空引用。
3. **首包依赖闭合强制校验**：
   凡标记为 `bundled: true` 的首包资源，其递归 `deps` 链上的所有依赖项必须同样处于 `bundled: true` 分组内；若首包资源依赖了远端非首包资源，`game-update pack` 直接报错阻断构建，确保首包在完全断网状态下 100% 自洽可运行。
4. **脚本与核心配表原子同组**：
   所有 `kind: "script"` 条目与全局核心配表强制同属 `boot`（`required`）组，在 `syncBoot()` 中一并校验落盘后通过单次 `swapHead` 原子生效，从根源杜绝“新代码读旧表”或“旧代码读新表”。

---

### 四、沙盒目录布局、本地校验账本与 LRU 容量淘汰

#### 1. 标准物理沙盒目录（适用于小游戏、Unity 原生沙盒与桌面端）

彻底废弃“无后缀裸哈希文件 + 二次拷贝到用户目录”的做法，采用**两级哈希分桶目录 + 受控安全扩展名**：

```text
<SandboxRoot>/lghotfix/v2/<app>/<target>/<channel>/<abi>/
├── head.json                         # 当前已生效版本的签名探针与清单摘要指针（原子替换）
├── index.json                        # 本地已校验对象账本（免冷启动全盘重算 SHA-256）
├── manifests/
│   └── <manifestSha256>.json         # 已缓存的不可变分包清单
├── objects/
│   ├── a3/
│   │   └── a3f901...9d.mjs           # 二级分桶只读正式文件（避免单目录上万文件拖慢 IO）
│   └── b7/
│       └── b7c28e...4f.bundle        # Unity AssetBundle / 音频 .mp3 / 贴图 .ktx2 直接原路径挂载
└── staging/
    └── b7c28e...4f.bundle.part       # 下载中的分块临时文件（支持 HTTP Range 断点续传）
```

**各平台 `<SandboxRoot>` 规范落点**：
- **纯 Web 浏览器**：优先使用 **OPFS（Origin Private File System）** 按上述目录树流式落盘大文件（不占 JS 堆内存）；不支持 OPFS 的浏览器回退至 **IndexedDB**（`heads`、`manifests`、`index`、`blobs/parts` 表），通过同源 Web Locks 协调多标签页。
- **微信 / 抖音等小游戏**：`<api.env.USER_DATA_PATH>/lghotfix/v2/...`，落盘后直接得到 `wxfile://usr/.../objects/a3/a3f9...mp3` 供宿主音视频与图像接口直读，零双倍占用。
- **Unity（iOS / Android / PC）**：
  - 母包只读基线：`Application.streamingAssetsPath/lghotfix/...`；
  - 热更可写沙盒：iOS 使用 `Library/Application Support/lghotfix/...` 并在创建目录时强制标记 `Device.SetNoBackupFlag`（禁止同步至 iCloud，符合 App Store 审核规范），Android 使用内部私有目录 `Application.persistentDataPath/lghotfix/...`。

#### 2. 本地校验账本（Verified Index）与单文件自愈

- **冷启动秒开（免全盘读文件算哈希）**：
  对象从 `staging/<hash>.<ext>.part` 下载完成时，已完成全量流式 SHA-256 校验，原子 `rename` 进入 `objects/` 后在 `index.json` 登记 `{ sha256, ext, size, verifiedAt, lastUsedAt }`。下次冷启动 `open()` 时，仅对 `boot` 组文件执行元数据 `stat`（核对文件存在且 `size` 一致，毫秒级完成，不读文件字节）。
- **单文件自愈（坏一个修一个，不废整版）**：
  游戏运行中若某个沙盒文件因系统清理或磁盘异常导致打开失败 / 读取长度不符，从 `index.json` 移除该条记录，并按当前会话锁定的 `sha256` 自动重拉这 1 个文件原地修复，不再因缺单个文件将整版回退回母包 v1。

#### 3. 沙盒配额与 LRU 自动淘汰

针对小游戏 200MB 沙盒硬上限及移动设备空间不足场景：
- 支持配置 `maxSandboxBytes`（如小游戏设为 150MB 留出存档余量）。
- 写入前预判 `当前账本总字节 + 待写文件字节 > maxSandboxBytes`，或捕获底层写入 `quota exceeded` 错误时，自动触发 LRU 回收：
  1. **保护集合（绝不删除）**：当前已打开会话正在使用的对象、当前生效清单中 `evictable: false` 分组（如 `boot`）的对象；
  2. **淘汰顺序**：其余对象（历史旧版本废弃对象优先，其次是已通关旧章节或非当前语种等 `evictable: true` 对象）按 `lastUsedAt` 从早到晚依次删除物理文件与账本记录，直到腾出足够空间后继续写入。

---

### 五、RHI 三层架构与“边玩边下”运行态协同

#### 1. 跨引擎 RHI 分层模型

全部核心调度代码以 TypeScript 实现，Web、小游戏、Unity（PuerTS）共用同一个 TS 内核包，仅替换最底层的 4 个宿主 HAL 接口：

```mermaid
flowchart TD
    subgraph Engine["上层游戏与引擎接入层 (100% TypeScript 共用)"]
        WebGame["自研 Web 游戏加载器"]
        MiniGame["小游戏业务层"]
        UnityTS["Unity PuerTS 业务与资源管理层"]
    end

    subgraph Core["TS 热更与 VFS 核心调度层 (@lumiogames/update-kit)"]
        Probe["两段式版本对比 (probe / syncBoot)"]
        Session["会话快照隔离与依赖图解析 (resolve / ensureGroup)"]
        Scheduler["三级优先级并发下载器 (Urgent > High > Low + Singleflight)"]
        Ledger["沙盒账本与 LRU 容量管理器"]
    end

    subgraph HAL["底层宿主抽象层 (Host RHI · 4 个最小原语)"]
        T["HostTransport (文本拉取 + 流式 Range 续传下载)"]
        FS["HostSandboxFS (原子指针 + 分桶文件读写 + 物理路径映射)"]
        C["HostCrypto (Ed25519 验签 + 流式增量 SHA-256)"]
        P["HostProgram (网页重载 / UpdateManager / PuerTS VM 重启)"]
    end

    Engine --> Core
    Core --> HAL
    HAL --> ImplWeb["Web 实现 (fetch Stream + OPFS/IDB + WebCrypto)"]
    HAL --> ImplMini["小游戏实现 (downloadFile + USER_DATA_PATH + PortableCrypto)"]
    HAL --> ImplUnity["Unity C# 桥接实现 (UnityWebRequest + PersistentDataPath + PuerTS Loader)"]
```

#### 2. RHI 核心接口契约（TypeScript 签名概要）

```ts
// ── 1. 向上暴露给引擎与业务的统一 VFS 接口 ─────────────────────────────
export interface HotfixClient {
  /** 第一段：拉取百字节 version.json，判定最新、可热更或需整包强更 */
  probe(options?: { signal?: AbortSignal }): Promise<ProbeResult>;

  /** 启动阶段：同步下载新版本的 required(boot) 分组，全部校验落盘后原子切换 head */
  syncBoot(options?: DownloadOptions): Promise<SyncResult>;

  /** 打开锁定单一清单版本的资源会话（毫秒级核对账本，不阻塞联网） */
  open(): Promise<VfsSession>;

  /** 空闲时显式触发缓存压缩与过期对象回收 */
  compact(options?: { targetBytes?: number }): Promise<CompactResult>;

  /** 宿主程序更新控制器 */
  readonly program: ProgramUpdates;
}

export interface VfsSession {
  readonly manifest: ManifestV2;
  readonly source: 'bundled' | 'sandbox';

  /** 关卡/界面门禁秒判：查询某个分组（含递归 deps）是否已全部就绪及剩余待下字节数 */
  getGroupStatus(group: string): Promise<{ ready: boolean; remainingBytes: number; totalBytes: number }>;

  /** 后台边玩边下巡航：按 preload 顺序或指定分组静默预下载（默认低并发限流 priority = 'low'） */
  prefetch(targets?: { groups?: string[]; ids?: string[] }, options?: DownloadOptions): Promise<void>;

  /** 关卡切场阻塞等待：若分组未下完则瞬间提权至 priority = 'urgent' 满并发抢占下载并回传实时进度 */
  ensureGroup(group: string, options?: DownloadOptions): Promise<void>;

  /** 单资源阻塞获取：自动递归拉齐 deps 依赖链；若尚未落盘则自动以 priority = 'urgent' 插队抢占下载 */
  resolve(id: string, options?: DownloadOptions): Promise<ResolvedAsset>;

  /** 单文件损坏时按当前会话锁定的 sha256 原地重拉修复 */
  repair(id: string, options?: DownloadOptions): Promise<ResolvedAsset>;

  /** 本局结束、释放会话锁，允许下一局切换新版或执行淘汰 */
  close(): Promise<void>;
}

export interface ResolvedAsset {
  readonly id: string;
  readonly sha256: string;
  readonly type: string;
  /** 文件系统宿主（Unity / 小游戏 / 原生）直接返回带扩展名的本地只读物理路径或协议 URI */
  readonly uri?: string;
  /** 纯浏览器宿主生成可交给 Image/Audio/Worker 的 Blob URL（随会话或显式释放） */
  toBlobUrl?(): Promise<string>;
  /** 按需读取原始二进制字节（JSON 配表、自定义二进制解析用） */
  readBytes(): Promise<Uint8Array>;
}

// ── 2. 向下对接各平台的最小 RHI 宿主接口 (Host HAL) ─────────────────────
export interface HostTransport {
  fetchText(relativePath: string, options?: { noCache?: boolean; signal?: AbortSignal }): Promise<string>;
  downloadToSink(
    relativePath: string,
    sink: PartSink,
    options: { resumeOffset: number; expectedSize: number; onProgress?: (loaded: number) => void; signal?: AbortSignal }
  ): Promise<void>;
}

export interface HostSandboxFS {
  readHead(scopeKey: string): Promise<string | null>;
  swapHead(scopeKey: string, expected: string | null, next: string): Promise<boolean>;
  readManifest(scopeKey: string, manifestSha256: string): Promise<string | null>;
  writeManifest(scopeKey: string, manifestSha256: string, text: string): Promise<void>;
  readIndex(scopeKey: string): Promise<SandboxIndex>;
  writeIndex(scopeKey: string, index: SandboxIndex): Promise<void>;
  statObject(scopeKey: string, sha256: string, ext: string): Promise<{ size: number; uri?: string } | null>;
  openPart(scopeKey: string, sha256: string, ext: string): Promise<PartSink>;
  readObjectBytes(scopeKey: string, sha256: string, ext: string): Promise<Uint8Array | null>;
  deleteObject(scopeKey: string, sha256: string, ext: string): Promise<number>;
}
```

#### 3. “边玩边下”的四个运行态协同机制

1. **启动门禁只拦 `L1 (required)`，绝不拦 `L2 / L3`**：
   即便某次大版本在远端新增了 300MB 的后续章节与多国配音，只要 `boot` 组的核心脚本与全局配表仅变更了 1.5MB，玩家在启动 Loading 页执行 `syncBoot()` 只需下载 1.5MB 即可秒进主城。
2. **后台巡航带宽与帧率礼让**：
   进入游戏后调用 `session.prefetch()`，调度器按分组 `order` 排入 `low` 队列，默认限制为**低并发（如 2 并发）**，为实时联机战斗请求与即时 UI 加载保留带宽；账本写入合并批处理，避免高频磁盘同步卡主线程帧率。
3. **玩家跑得比下载快时的“门禁查询 + 瞬间抢占接管”**：
   玩家点击“进入第 2 关”时，业务层先调 `session.getGroupStatus("chapter-2")`：
   - 若 `ready: true`（后台巡航已提前下完）：**0 等待直接切入关卡**；
   - 若 `ready: false`（例如后台才下到 45%）：弹出关卡过场进度条并调用 `session.ensureGroup("chapter-2", { priority: "urgent", onProgress })`。调度器**不断开已在下载中的 45% 连接**（Singleflight 无缝接管其实时进度），同时将该分组剩余文件及公共 `deps` 提权至队列最前端，拉满高并发（如 6 并发）暂停后续 `chapter-3` 派发，下完立即放行。
4. **边玩边下中途运维发新版的防串版保护**：
   玩家正在游玩 v12 时，若服务端上线了 v13，当前 `session` 内部持有的是 v12 的不可变 `ManifestV2` 快照，后续 `prefetch` 与 `ensureGroup` 仍严格按 v12 清单记录的 `sha256` 拉取配套资源，绝不出现“v12 内存代码读到 v13 新章节资源”的串版崩溃；直到玩家退回安全点重新 `syncBoot() + open()` 才平滑切入 v13（已落盘的相同哈希文件直接复用）。

#### 4. 客户端完整运行生命周期时序

```mermaid
sequenceDiagram
    participant Game as 游戏业务 / 引擎 (TS)
    participant VFS as 热更核心 (HotfixClient)
    participant CDN as 全球单域名双区 CDN
    participant FS as 本地沙盒与账本 (SandboxFS)

    Note over Game,FS: 阶段 1：启动检查与首屏强更 (仅拦 L1 boot 组)
    Game->>VFS: probe()
    VFS->>CDN: GET channels/.../version.json (约 250B, no-cache)
    CDN-->>VFS: 签名探针 (sequence=12, manifestSha256)
    alt 母包版本 < minProgramVersion
        VFS-->>Game: force-program-update (引导换整包或刷新网页)
    else manifestSha256 与本地一致
        VFS-->>Game: current (0 流量直接进游戏)
    else 发现新热更版本
        Game->>VFS: syncBoot({ onProgress })
        VFS->>CDN: GET manifests/<manifestSha256>.json (immutable)
        VFS->>FS: 比对母包清单与本地 index.json，仅筛出缺失的 boot 组对象
        VFS->>CDN: 高并发流式下载缺失 boot 对象 (支持 Range 续传 + 流式 SHA-256)
        VFS->>FS: .part 原子转正 -> 更新 index.json -> CAS 切换 head.json
        VFS-->>Game: ready (进度 100%)
    end

    Note over Game,FS: 阶段 2：进入游戏与后台限流巡航 (L2 preload 组)
    Game->>VFS: session = open() (锁定 sequence=12，毫秒级 stat 校验)
    Game->>VFS: session.prefetch() (按 order 顺序 2 并发低优静默下载 chapter-2, 3...)

    Note over Game,FS: 阶段 3：玩家提前点入未下完关卡（门禁查询 + 抢占接管）
    Game->>VFS: getGroupStatus("chapter-2") -> { ready: false, remainingBytes: 6.4MB }
    Game->>VFS: ensureGroup("chapter-2", { priority: "urgent", onProgress })
    VFS->>VFS: 接管进行中连接 + 展开公共 deps 提权至 Urgent 满并发抢占
    VFS-->>Game: chapter-2 就绪，切入场景
    Game->>VFS: handle = session.resolve("ch2/boss/prefab")
    VFS-->>Game: 毫秒级返回 handle.uri (沙盒物理路径) 或 readBytes()
```

---

### 六、自研 Web 引擎与 Unity（PuerTS）双端无缝衔接方案

#### 1. 自研 Web 游戏怎样直接热更（代码 + 资源）
- **资源侧**：打包阶段运行 `game-update pack` 生成 `version.json`、分包 `manifest` 与 `objects/`，运行 `game-update publish` 同步到国内和海外两个源站。Web 客户端使用内置 `BrowserTransport`（`fetch` 流 + `Range`）与 `BrowserSandboxFS`（OPFS / IndexedDB + 本地账本）实现启动进度条与局内边玩边下。
- **代码侧**：构建工具（如 Vite）产出带内容哈希的 ESM 代码分块与同源 `update-build.json`。发布时**先保留旧哈希 JS 分块、再切换 `index.html` 与 `update-build.json`**。运行中的旧页面通过 `updates.program.check()` 检测到新构建号后，不打断玩家当局操作，待本局结束并确认存档落盘后调用 `updates.program.activate()` 重载入口进入新代码。若某次代码升级修改了配表二进制格式（ABI 升级），新代码内置 `abi: 2`，自动去拉 `abi=2` 的资源通道，而尚未刷新的旧页面仍在 `abi=1` 通道安全运行。

#### 2. 同一套 TS 仓库怎样无缝导进 Unity（PuerTS）打包发布
- **代码零分叉**：TS 仓库（含业务代码与 `@lumiogames/update-kit` 核心）原样放入 Unity 工程由 PuerTS 执行，热更协议、版本对比、依赖解析、优先级队列和账本淘汰逻辑 **100% 共用同一份 TS 代码**。
- **Unity 侧仅需提供 3 个极薄的 C# 宿主桥接类（总计约 300 行 C#）**，在启动 `JsEnv` 时注入给 TS 核心：
  1. **`UnityHttpTransport`（C#）**：底层使用 `UnityWebRequest` + 文件流 `DownloadHandler`，下载数据时在 C# 侧直接追加写入沙盒 `.part` 文件并同步喂给 `.NET IncrementalHash(SHA256)`，仅把已下载字节数回调给 PuerTS 更新 UI 进度条——**百兆 AssetBundle 全程不跨 C#/JS 边界拷贝内存，零 GC 峰值**。
  2. **`UnitySandboxFS`（C#）**：封装 `Application.persistentDataPath` 与 `Application.streamingAssetsPath` 的原子文件重命名、目录扫描与 iOS 防 iCloud 备份标记。TS 侧调用 `await session.resolve("heroes/knight/prefab")` 自动确保依赖 Bundle 就绪后，拿到 `handle.uri`（即沙盒或 `StreamingAssets` 物理路径），直接传给 C# `AssetBundle.LoadFromFileAsync(handle.uri)`。
  3. **`UnityPuertsLoader`（C# `ILoader`）**：母包内置一份极小的引导脚本 `bootstrap.mjs`（仅启动热更 `syncBoot`）；`syncBoot` 完成后，`ILoader` 优先从沙盒 `boot` 组已验签落盘的路径加载主业务 `game-main.mjs`。在允许脚本热更的目标平台（PC、安卓自发包等），局内检测到新版本并在后台下完新脚本 + 新 Bundle 后，在回登录页/大厅安全点销毁并重建 `JsEnv` 虚拟机，即可免重启 App 完成 **TS 代码 + Unity AssetBundle 原子同步热更**；在禁止动态脚本的商店目标（如 iOS 严格模式），打包配置将 `target` 设为 `ios-app-store`，构建器自动禁止脚本打入热更包，只热更合规 AssetBundle 与配表，代码更新走 App Store 换包并由 `minProgramVersion` 协同拦截。
- **Unity 构建导出对接发布端**：在 Unity Editor 构建脚本中，将打出的 AssetBundle 清单（含 `AssetBundleManifest.GetAllDependencies` 依赖数组）与编译好的 TS 产物自动生成一份 `release.json`，直接调用现成的 `npx game-update pack` 与 `npx game-update publish` 即可推向同一对国内/海外源站。

---

## 待验证项

- **浏览器 OPFS 与 IndexedDB 回退边界**：在桌面 Chrome / Safari / Firefox 及移动端 iOS Safari / Android WebView 内置浏览器中实测 OPFS 流式随机追加写入（`FileSystemSyncAccessHandle` / `FileSystemWritableFileStream`）的兼容性，确立无 OPFS 环境自动回退 IndexedDB 分块存储的阈值。
- **双区 CDN Range 续传与 CORS 头一致性**：在国内 CDN（回源国内对象存储）与海外 CDN（回源美区源站）真实域名下，验证大文件（≥50MB）中途断网后携带 `Range: bytes=<offset>-` 返回 `206 Partial Content` 且跨域头不丢失。
- **小游戏 200MB 沙盒配额压测**：在微信与抖音小游戏真机上模拟写入接近沙盒上限的资源包，验证 `LRU` 自动淘汰旧 `evictable` 分包后新关卡仍能无缝落盘并由原生音频/图像组件按路径加载。
- **Unity PuerTS 流式下载零拷贝验证**：在 Unity IL2CPP 真机包中验证 C# `DownloadHandler` 流式落盘 + `AssetBundle.LoadFromFileAsync` 峰值托管内存占用与 `JsEnv` 热重启后的句柄释放。

## 验收

- **两段式版本对比**：无更新时仅请求一次 `version.json`（<1KB），不请求 `manifests/`；客户端版本低于 `minProgramVersion` 时准确拦截并返回 `force-program-update`；旧母包覆盖升级为高序号新母包后自动以新母包为基线。
- **分包与“边玩边下”抢占**：`syncBoot` 仅下载 `required` 分包即可打开会话并实时输出字节级进度；后台 `prefetch` 低优下载期间调用 `resolve` 请求未完成资源（含多层 `deps` 依赖），能在不重复下载同一哈希对象的前提下优先完成目标及其全部依赖。
- **冷启动账本与单文件自愈**：拥有 1,000+ 已缓存对象的沙盒冷启动 `open()` 不读取对象内容字节重算哈希；人为删除或改坏沙盒中某一个非活跃文件不会导致整版回退回母包，调用 `repair` 可按原锁定哈希单独修复。
- **LRU 空间回收安全**：回收过程绝不删除当前打开会话持有的资源及 `evictable: false` 的常驻分组，回收后当前局与下一局均能正常读取。
- **双源发布原子性**：国内与海外双源均先完成 `objects/` 与 `manifests/<hash>.json` 写入核验，最后才切换 `version.json`；任一源中途失败重跑可恢复，不产生 404 半成品入口。

## 待解决

- 确定 `manifests/<manifestSha256>.json` 在资源条目达到数万级时是否仅靠 HTTP Gzip/Brotli 压缩即可，还是需要提供紧凑二进制/数组列式 JSON 编码以进一步压缩内存解析开销。
- 确定 Unity Editor 侧导出 `release.json` 的辅助脚本是放在本仓库作为独立导出模板，还是放在未来的 Unity 宿主工程模板中维护。

## 相关

- 现有首版协议与架构：[框架架构](architecture.md)
- 各渠道更新机制与合规边界：[平台调研](platforms.md)
- 双源站与对象存储发布流程：[双区发布与回滚](../standards/deployment.md)
- 现有核心代码位置：[工程结构](../standards/project-structure.md)

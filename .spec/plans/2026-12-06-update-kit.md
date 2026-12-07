---
status: completed
---

# 跨引擎资源与程序更新插件

**模式** TDD。断电、并发、缓存损坏和两地发布都可能给玩家留下不完整的版本。

**目标** 交付可独立安装的 ESM 插件、可复核的平台调研、签名双源静态发布工具和从旧安装收到新内容的演示。游戏留作接入方，插件可整目录迁出。

**约束** 资源以惰性字节交给游戏；程序更新由自有网页导航或宿主管理。平台能力由首包指定，运行时缺能力要给原因。首版资源可离线打开，游戏的存档、平台鉴权和业务代码由接入方拥有。正式域名和真实商店发布不属于本地验收。所有产物写入临时目录或 Builds。

## 文件和接口

独立 npm 包在 `Client/update-kit/`。入口按 `protocol`、`assets`、`browser`、`mini`、`program`、`portable-crypto` 和 CLI 分开，浏览器入口不能引入 Node、宿主 SDK 或签名私钥。协议和公共类型在包内。包外仅增加工程决策、导航和本游戏接入说明。

### Task 1（wave 0）协议、公钥校验及包入口契约

- Files：包的 `package.json`、`package-lock.json`、`types.d.ts`、`src/protocol.js`、`src/portable-crypto.js`、`test/protocol.test.js`。无共享写入物。
- Interfaces：`Scope={app,target,channel,abi}`（前三项使用小写 ASCII 路径标识，abi 正整数）。`Manifest={format:1,...Scope,sequence,release,assets:[{id,type,size,sha256}]}`。sequence 为非负安全整数；release 是可读版本标签。id 是稳定的相对分段 ID，type 是被允许的惰性数据 MIME，hash 为 64 位小写十六进制。签名信封 `{keyId,payload,signature}`，payload 是 manifest 精确 UTF-8 JSON 字符串，signature 是 Ed25519 的小写十六进制。防止重复 ID、路径越界和可执行资源类型。内建公钥为 `Record<keyId,32字节公钥hex>`。
- 接口固定：`scopePath(scope)` 返回 `app/target/channel/abi`，`currentPath(scope)` 为 `channels/<scopePath>/current.json`，`objectPath(hash)` 为 `objects/<hash>`。`validateManifest(value,expectedScope?)` 返回经校验的 manifest；`verifyEnvelope(text,scope,crypto)` 返回 Promise<Manifest>。`createWebCrypto(keys,subtle?)` 和 `createPortableCrypto(keys)` 提供 `digest(bytes)`、`verify(keyId,bytes,signatureHex)`，均可 await。WebCrypto 子路径使用浏览器内置算法；可选的 portable 子入口使用固定版本 @noble/ed25519 和 @noble/hashes，适合具备 BigInt 的小游戏。不手写密码算法。
- 同时定义后续公共类型。Store 的异步方法 `readHead(scopeKey):string|null`、`swapHead(scopeKey,expected:string|null,next:string):boolean`、`readBlob(scopeKey,hash):Uint8Array|null`、`writeBlob(scopeKey,hash,bytes):void`。Transport 提供异步 `readCurrent(scope):string`、`readObject(scope,hash):Uint8Array`；`Crypto` 为上段两个方法。`createAssets({scope,bundled,readBundled,store,transport,crypto,validateAsset?})`，readBundled(id) 返回异步字节，validateAsset(entry,bytes) 可拒绝内容格式。open() 返回含 manifest、source（bundled/cache）、可选 warning 和 read(id) 的会话。stage() 成功返回 {status:ready/current/superseded,sequence,downloadedBytes,downloadedFiles}，失败抛出原因。
- npm 导出根及子路径（根导出 protocol、assets、program，根文件由 Task 1 写）；子路径 program/browser/mini/assets/portable-crypto 指定相应文件。类型可通过子路径随包使用。CLI bin 为 `game-update`，指向 `bin/game-update.js`。无第三方生产服务依赖。
- 验收：合法签名在原生和 portable 后端互验，中文 UTF-8 正确；测试篡改签名/未知公钥、跨游戏或渠道、重复 ID、不安全路径/程序类型、无效序号和损坏的 hash。Node 检查锁与版本固定。

### Task 2（wave 1）资源会话、增量下载和浏览器持久化

- Files：包内 `src/assets.js`、`src/browser.js`、`test/assets.test.js`、`test/browser.test.js`。无共享写入物。
- Interfaces：实现 Task 1 约定的 createAssets。browser 导出 `createHttpTransport(baseUrl,fetchImpl?)`、`createBrowserStore(databaseName?)`（直接返回 Store）。传输只访问给定 HTTPS 资源基址，回环 HTTP 供本地验收。浏览器存储用 IndexedDB 事务做 head 比较交换，缓存隔离游戏/渠道。复用 WebCrypto 与协议函数。
- 固定会话版本，已验证的 bundled 字节与缓存可按 hash 复用，按 hash 去重。只在全部通过长度、摘要及接入方校验后提交 head。旧会话继续使用原快照。重入和多实例冲突不倒退；同序号不同内容报错。缓存丢失/损坏、head 无效时 open 给出明确 warning 并打开完整基础版本，下一次 stage 可修复同一发行。异常不能清掉旧可玩版本。输入数据类型、JSON 业务校验由接入方提供。
- 验收：首装、无变化、仅一项变化、重复 hash、未知 ID、串线、降序/同序冲突、断网/配额失败、并发、签名不通过、缓存缺失再修复、中途读旧会话可用。新增测试先红后绿。

### Task 3（wave 1）签名构建、双源发布与回滚

- Files：包内 `bin/game-update.js`、`src/publish/*.js`、`test/publish.test.js`。无共享写入物。
- Interfaces：CLI 提供 `keygen --private FILE --public FILE --key-id ID`，公钥输出供运行时与发布校验的 JSON keyring；`pack --config FILE --out DIR`，配置为 Scope、sequence、release、keyId、assets[{id,type,file}]，相对配置文件读取素材，私钥从 `UPDATE_KIT_SIGNING_KEY_FILE` 指定的文件读；`publish --from DIR --keys FILE --mirror DIR [--mirror DIR ...]`；`rollback --from DIR --sequence N --out DIR`，用相同 keyId 的签名私钥重新签发旧资源、更高序号，输出再走 publish。pack/rollback 产物含 manifest.json（信封）、catalog.json（可内置的明文清单）、objects/。输入清单调用协议校验。归档清单放 `releases/<scopePath>/<sequence>.json`。
- 发布复用 Node 密码学与文件系统。给每个目标验签、查序号和冲突，先写全两份不可变对象并用摘要核验，后按目标原子替换 current.json。并发发布不能用旧序号覆盖新版本；重复发布能完成未完成的镜像。对分开存储的两份入口承认瞬间差异，失败必须报告，重跑可恢复。不覆盖用户已有私钥或破坏无关文件。公共读路径与持有私钥的发布机独立。
- 验收：双源读出的清单和对象一致；篡改、半成品、错误公钥、序号倒退和同序冲突失败；可重试；回滚有新序号、旧内容；私钥不会进入输出。新增测试先红后绿。

### Task 4（wave 1）平台发现、切换和小游戏数据通道

- Files：包内 `src/program.js`、`src/mini.js`、`test/program.test.js`、`test/mini.test.js`。无共享写入物。
- Interfaces：program 导出 `platformPolicy(target)`（{assets:'cdn'|'opt-in'|'platform',program:'web'|'manager'|'platform'|'unknown'}）、`createProgramUpdates({target,manager?,currentBuild?,readWebBuild?,reload?})`。后者提供 `state()` 和异步 `check()/activate()`，返回含 status 的快照，状态 idle、available、ready、current、managed、unsupported、failed，失败/不可用带 reason。对微信小游戏/微信小程序/抖音及有一手文档的宿主在创建时监听 onCheckForUpdate/onUpdateReady/onUpdateFailed；check 不能冒称强制宿主联网，只有 ready 后显式 activate 才调 applyUpdate。网页比较同源发布的构建号，ready 后同源刷新。其它平台显式委托或未验证，Steam/Roblox 不访问资源 CDN。导出 `createWebBuildReader(url?,fetchImpl?)` 读取同源 {build:string}，可用 `globalThis.location`。小游戏入口 `createMiniTransport(api,baseUrl)` 和 `createMiniStore(api)`，复用协议路径，原生 request/文件系统读写字节、每个 scope 的 head 使用同步宿主存储做比较交换，缓存和玩家存档分开。
- 验收：事件时序（同一次检查、ready、失败、未确认不重启）、能力缺失、Steam/Roblox 委托、未知目标，网页同/异版本，小游戏字节持久化、错误与同进程 CAS。真机能力按证据单列，不以模拟替代。
- 独立上架 iOS App Store、Google Play 时使用专门的发行目标，程序由商店分发，已核准的数据 CDN 可单独启用。移动操作系统上的小游戏继续使用所属宿主目标。

### Task 5（wave 2）跨模块验收与可迁移文档

- Files：包内 `examples/` 可重复的双区验收示例、`test/integration.test.js`，包内 README 与平台调研。项目知识导航、功能说明和决策由主 Agent 维护。无需更改游戏入口。
- Interfaces：用公开入口与 CLI，从基础版发布两个版本，以两份源站验证更换图、声音、含新字的文本数据；旧会话保持，重开使用新版；破损拒绝、回滚、按 hash 核算仅下载已改字节。示例仅用临时本地文件和回环端口。给出游戏侧接入方式、未知渠道真机检查表、角色对应权限与生产 CDN 缓存配置。
- 复用：Vite 已有资源哈希、小游戏分包和各官方发行工具。核对微信小程序/小游戏、抖音、TapTap、B 站两个形态、小黑盒、Lumio、海外网页、Steam、Roblox 的更新发现与生效边界。
- 验收：安装/解包后的 npm 包可独立使用；真实浏览器持久化一次重新打开；本地双源签名发布、故障、回滚端到端测试；项目收口命令及一次完整审查。没有后台或真机证据的能力在报告中注明。

### Task 6（wave 2）游戏统一入口与新引擎扩展

- Files：包内 `src/game-updates.js`、`test/game-updates.test.js`，并在相应前置卡已合入后更新包根 `src/index.js` 和 `types.d.ts`。
- Interfaces：`createGameUpdates({target,program?,assets?,approvedAssets?,adapter?})`，program 为除 target 以外的 ProgramOptions，assets 是延迟创建 AssetUpdates 的工厂。返回 `{program,assets}`。assets 为显式联合，`{status:'enabled',updates}` 或 `{status:'managed'|'approval-required'|'unconfigured'|'unsupported',reason}`。未批准、未知、商店管理的资源不创建工厂、不发网络请求。自定义新 target 可注入编译时 adapter `{assetDelivery:'cdn'|'opt-in'|'platform',createProgram:() => ProgramUpdates}`，已有平台的固定策略不可被该选项覆盖。
- 验收：两个不同游戏使用同一接口；新宿主无需修改包内代码；Steam/Roblox 即使传资源工厂也不实例化；未知目标有明确状态；仅批准且配置好的小游戏启用资源通道。程序状态与资源不可用可以各自独立返回。开发者声明随包安装，不能由远端清单开启新能力。

### Task 7（wave 2）文件源站与对象存储的混合发布

- Files：包内发布器和 CLI，新增 `src/publish/s3.js`、`test/object-origin.test.js`；包清单与锁由主 Agent 写。
- Interfaces：保留 `publish --mirror`；增加 `publish --from DIR --keys FILE --origins FILE`。origins 文件为数组，支持 `{type:"directory",path:"..."}`（相对配置文件）及 `{type:"s3",bucket:"...",prefix:"...",region:"...",endpoint?:"..."}`。S3 用动态导入的可选官方 `@aws-sdk/client-s3`，密钥由 SDK 在发布环境获取。一个流程可用一份目录与一份桶，或两个目录、两个桶。两地均准备并复核完对象与历史清单后，再逐一切换当前清单。S3 不使用文件锁，创建不可变文件使用 If-None-Match，更新已有入口使用其原 ETag 的 If-Match；收到竞争错误后重读，不能覆盖较新序号。资源摘要用实际字节 SHA-256 校验，ETag 只用来做比较交换。对象写入按用途指定 MIME 和 Cache-Control；非 HTTPS 自定义端点只允许本机回环。S3 依赖只由发布端加载。
- 验收：用独立临时本地 S3 兼容测试端点或真实 SDK 的内存命令传输测试条件语义。从相同签名的制品发布到目录和桶，错误对象时都不前进，两版本竞争和中断重跑不倒退，条件写遭拒不能退到无条件覆盖。实际云厂商凭据和域名属上线实测。

### Task 8（wave 2）安全回收长期更新产生的缓存

- Files：资源运行时、内置 browser/mini Store 与公共声明；可提取 `src/cache-*.js`、独立添加 `test/maintenance.test.js`。与宿主卡交接后才改 mini.js。
- Interfaces：内置资源会话提供 `close()`，`createAssets(...).compact()` 返回含 status（compacted/busy/unsupported）、deletedFiles、deletedBytes 的结果。仅在能够取得同一 scope 的独占维护机会时回收。open 到 close、以及进行中的 stage 持有共享使用权，避免晚读被删除；释放时完成已开始的读取，关闭后的新读取报明原因。没有可靠锁和回收能力的自定义 Store 可继续使用原四个方法。浏览器用同源 Web Locks 协调多个标签页；小游戏用同一主运行时共享的保护并探测文件接口，缓存命名空间只由该主运行时写。清理保留已签名生效清单和基础清单引用的摘要，损坏 head 拒绝清理。不得扫描或删除游戏存档空间。每个存储后端的锁和删除可选，API 能明确返回不支持。
- 验收：旧会话仍开和下载期间 compact 返回 busy，全部结束后只清理不可达内容，重复回收幂等，损坏清单或缺失同步机制时不删，两个实例竞争仍可读。给出真实浏览器多页锁验收。使用包外存储或有多个原生写入上下文时，由宿主提供具备相同语义的适配。

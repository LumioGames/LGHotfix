---
status: in_progress
---

# 五端签名业务包与启动恢复

**模式** 选 TDD。验签、沙盒执行、跨重启状态和磁盘提交都有容易遗漏的边界。先写反例和行为用例再实现，收口统一跑全套。

**目标** 在 format 2 上一次编译、一次制作、一次发布多个隔离目标的业务字节码、资源、配置与任意被动文件。五端共用解释器和失败恢复策略。

**约束** 只写 LGHotfix 内。禁止外发、访问生产、读取已有私钥或凭据。自动化只用临时测试密钥和本地源。保留旧协议与权限，远程字节码须制作和母包双授权，禁止 eval、Function、动态本地 require、JIT、远程原生程序。标明模拟与实机差别。主工作区统一构建生成物、导出、依赖、端口与全量验收。开发只测新增用例，不能删除、跳过或弱化已有测试。

## 文件和边界

TypeScript 内核在 packaging/engine/hotfix/，同名 js 与 d.ts 由 tsc 生成。发布端及 Node 宿主在 packaging/src/，独立类型在 packaging/types/。各卡只写所列文件，构建时可在自己的隔离目录生成编译结果用于测试，生成物只由主工作区归档。仓库文档、npm 入口、锁文件、示例与跨平台集成测试为主工作区共享写入物。设计见[五端签名业务包](../knowledge/features/unified-business.md)。

### Task 1（wave 0，契约与协议）

**Files** 修改 packaging/engine/hotfix/{contract,protocol,client,session}.ts，新增同目录 business-contract.ts、utf8.ts 和 tests/business-protocol.test.js。

**共享写入物** 无。主工作区统一编译。工作目录外读取不得涉及凭据。

**Interfaces** 保留原来所有参数。AssetV2.kind 增加 bytecode，类型 application/vnd.lumio.lgbc，后缀 lgbc，ID 沿用安全规则。validateManifestV2(value,scope?,allowScripts=false,allowBytecode=false) 和 verifyManifest(bytes,probe,crypto,allowScripts=false,allowBytecode=false)。HotfixOptions.allowBytecode?:boolean。只在显式 true、目标 web/lumio/ios-app-store/google-play/pc-direct/wechat、boot required 下可有一个 bytecode，拒绝同包脚本和多入口、空或超 1 MiB 代码。旧无代码清单继续有效。pc-direct 资源走同 Unity 自发行的 approvedAssets opt-in，其他权限不变。resolve 不为代码提供 uri 或 blob。utf8.ts 导出 decodeUtf8(bytes:Uint8Array):string，缺少 TextDecoder 时严格解码，拒绝无效编码，verifyManifest 调用。business-contract.ts 的类型签名以设计文档「公共契约」为准。宿主类型放各卡实现文件，业务类型集中在此。

**复用** 现有 format 2 校验器、资源会话、签名与标识规则。

**验收** 覆盖有效入口、禁用授权、非许可平台、非法物理属性和大小、重复入口、禁止脚本、错误分组、无 TextDecoder 的合法与非法 UTF-8。按公共契约构建无新类型错误。

### Task 2（wave 1，业务编译器与 VM）

**Files** 新增 packaging/engine/hotfix/vm.ts、packaging/src/publish/compile.js、tests/business-vm.test.js。必要时按职责拆到同目录 vm-*.ts。

**共享写入物** 只用现有 typescript 5.9.3，依赖登记由主工作区处理。无其他共享写入物。

**Interfaces** 使用 business-contract.ts；compile.js 导出 compileBusiness(source:string):Uint8Array，vm.ts 导出 createBusinessVM(bytes:Uint8Array,configs?:ConfigMap,limits?:VMLimits):BusinessVM。输入为受限 TypeScript 的 export function frame() { ... }。支持局部变量、赋值、条件、循环、算术比较、return、input("x")、config("config/tuning","price")、state("score")、setState("score", value)、emit(op,a,b,c,d)。state 未设置为 0。路径只读自有字段，可支持嵌套路径。数字栈、有限值与步数、槽位、指令和批命令上限。frame 返回 result 与一帧连续 Float64Array commands，每条 5 个数。严格校验二进制、跳转、操作数边界，零宿主对象访问。支持逻辑表达式、循环和帧间状态以编写实际游戏逻辑，列明精确语义和限制。包内仅包含解释器，TS 编译器只在发布端导入。

**复用** TypeScript AST 解析、utf8.ts、项目 utf8Bytes。禁用动态代码求值。

**验收** 编译并运行独立的两个不同逻辑，同输入异输出，分支、循环、状态、嵌套配置与批绘制，多帧。拒绝全局访问、坏字节码、失控循环、超额命令、非有限运算、类型错配，帧失败无半提交。测试包含无 TextDecoder/TextEncoder。

### Task 3（wave 1，微信与桌面文件宿主）

**Files** 新增 packaging/src/{business-files,wechat,desktop}.js、packaging/types/{wechat,desktop}.d.ts、tests/business-hosts.test.js，可小改 packaging/src/mini.js 提取共享的已验证底层文件接口。

**共享写入物** 不开端口，用注入的 request/fetch。npm 导出由主工作区登记。

**Interfaces** createWeChatHotfixHost({api,baseUrl,crypto}) 和 createDesktopHotfixHost({root,baseUrl,crypto,fetch?}) 返回 BusinessHost。用设计中的 acquireBoot 针对 scope 互斥。微信复用 createMiniStore 与 wx.request 加文件系统，不引入浏览器或 Node 依赖，单主运行时。桌面以 Node 22 主进程私有目录提交，写临时文件后原子 rename、进程锁与 CAS、隔离作用域。共享网络长度、摘要及本地对象逻辑，限制路径和重定向。暴露 readDesktopBundle(directory) 异步返回 HotfixOptions['bundled'] 供桌面读 client-bundle。缓存必须隔离于 format 1，适用于无 TextDecoder 的微信。业务日志通过 readHead/swapHead 存在独立命名空间，scopeKey 为正常 scopePath。

**复用** mini.js、asset-base.js、protocol、cache-lifecycle、现有发布文件工具和签名接口。

**验收** 两端读探针/清单/对象、按摘要跨版复用、错误长度和摘要、损坏缓存、作用域隔离、互斥及出错释放锁、CAS、重开目录。仅测试新增文件，CLI 与真实 HTTP 在集成时验证。

### Task 4（wave 1，Capacitor 本地根）

**Files** 新增 packaging/engine/hotfix/capacitor.ts 和 tests/business-capacitor.test.js。

**共享写入物** 无。隔离目录构建供测试。

**Interfaces** 使用 business-contract.ts 的 BusinessMount，导出 createCapacitorMount({platform:'ios'|'android', filesystem, webView, directory, shell})。filesystem 使用 Capacitor Filesystem 的 readFile/writeFile/mkdir/rename/getUri 等实有方法，directory 为应用私有目录枚举值，webView 具有 getServerBasePath()、setServerBasePath({path})。shell 为只由母包提供的 Readonly<Record<string,Uint8Array>>，必须包含 index.html。每次 start 前 current(scope) 按已加载路径识别本地摘要或返回 null。activate(image) 按 scope 和 manifestSha256 独立暂存受信壳与签名版本文件和所有内容寻址对象，逐个校验写后字节并原子 rename，最后才请求 WebView 切换，禁止 server.url 或持久化试运行路径。重复已有目录需校验，防目录逃逸、错目标、断电、混版和旧母包引导。用母包内容指纹隔离 shell 升级。说明如何在重载后从已经验签的镜像读取原始安装版，和主工作区约定 API。

**复用** HotfixSession.resolve/readBytes/release、bundledObjectPath、scopePath、crypto、原生文件和 WebView 能力。只保留本地壳可执行文件，业务对象不成为原生入口。

**验收** iOS 和 Android 分开测，映射真实临时目录验证完整镜像、原子改名和路径、读回校验、写失败或篡改不切换、重复切换、不可越权、二次冷启动可回旧根。

### Task 5（wave 2，多目标签发与 CLI）

**Files** 修改 packaging/bin/game-update.js 和 packaging/src/publish/{archive,hotfix,mirrors}.js，按需新增 packaging/src/publish/matrix.js 和 tests/business-publish.test.js。

**共享写入物** 无。不操作真实 CDN 或凭据。只用临时签名数据。

**Interfaces** 由原 game-update pack --config FILE --out DIR、publish --from DIR --keys FILE --mirror DIR、rollback --from DIR --sequence N --out DIR 自动识别批量模式。format 2 配置新增 targets 数组替代 target，最多上述六个明确目标，统一 assets。显式 allowBytecode:true 才接受 kind:'bytecode' 单独 .ts 或 .lgbc，调用 compileBusiness、createBusinessVM 产出或验证真正二进制。数据走原 data，任意文件可用 application/octet-stream + bin 并保留逻辑 ID。一次源快照、一次编译，按目标重签，输出 <out>/<target>/{cdn-release,client-bundle} 和可验证目标清单，兼容单目标。publish/rollback 可直接传 <out> 做全目标操作。所有目标全量校验并准备两地不可变对象后才推进任何入口，拒绝缺项、目录穿越、异源/冲突和损坏。单目标输入输出与旧程序文件限制不变。回滚只提升序号，安全复用已签名内容。有必要可在契约允许下为各目标提供数据文件的显式投影，保证版本内同源代码。

**复用** Task 1 验证器与 Task 2 编译器、文件发布器、签名及已有私钥防误收。

**验收** 一条 pack 发六种目标，同代码与内容哈希、分目标签名、两地目录一致、发布故障所有入口保留、批量高序号回滚、拒绝坏代码与越权、保持单目标兼容。

### Task 6（wave 2，业务会话与启动健康）

**Files** 新增 packaging/engine/hotfix/{business,config}.ts、tests/business-runtime.test.js，按需增加同目录 business-*.ts，不能修改公共契约。

**共享写入物** 无。工作目录内生成测试构建。

**Interfaces** 导出 startBusiness(options:BusinessOptions):Promise<BusinessResult> 和 mergeConfig(base:unknown,patch:unknown):unknown，重新导出 business-contract 类型。按设计文档「启动状态机」用 createHotfixClient 固定候选，维持持久化启动记录，支持受信预置默认值的递归补齐、增键、数组替换，过滤危险键与类型错配并校验配置。在启动健康回调真正运行 VM，失败、超时或未确认冷启动自动回退上一次好版并熔断，同序冲突与不满足程序版本不得降级。原生根切换采用两次进入，重载和崩溃区分；兼容 Web 热更宿主与 Task 3 的 acquireBoot。回滚不依赖网络，只能用本机已验证的旧版或首包；健康回调超时用 AbortSignal 防迟到。锁和会话正确释放。

**复用** Task 1、2 契约，format 2 client 作为准备器，head 在候选准备时隔离，复用缓存、session 和验签；不可另造下载或签名协议。

**验收** 断网、坏签名、签名同序冲突、程序版本、未授权、冷崩恢复、抛错、超时和并发、失败版熔断、更高修复版、回滚旧内容、配置更名边界、拒绝原型污染、健康回调及 mount 重入。开发期只测新增用例。

### Task 7（wave 3，集成与验证）

**Files** 主工作区管理 package*.json、packaging/package.json、packaging/src/hotfix/ 构建结果、tests/business-{e2e,bridge}.test.js、tests/support/business*.{js,mjs}、tests/browser/business*.mjs、tests/installed-business.mjs、tests/packaging.test.js、examples/business/、tests/business-web.test.js、packaging/engine/hotfix/{browser,cancellation,scheduler,client,business-contract}.ts、packaging/src/{program.js,cache-lifecycle.d.ts} 等共享宿主适配，公开入口、版本与声明。

**共享写入物** 主工作区独占。全量构建、生成、浏览器端口与验收日志使用仓库内目录。

**Interfaces** 公开 /hotfix/business、/hotfix/vm、/hotfix/wechat、/hotfix/desktop、/hotfix/capacitor 及既有 /hotfix/browser。共用一套 fixtures、签名制品、两地目录与故障矩阵，附带真实可运行的 TS 业务示例。

**复用** 已有 Vite/Playwright、临时签发与本地 HTTP，严格微信运行时不提供动态代码或 Node 权限，实际执行整个客户端。主工作区整合各卡，不削弱原有校验。

**验收** 真实 Chrome Web 和 Lumio 来源模拟、PC 私有磁盘、两种 Capacitor 桥接契约、微信隔离环境都走相同签发到执行、配置/资产/通用文件、崩溃回滚与增量。运行全部门槛并在空目录安装打包产物。额外从随包文档执行一次发布、回滚及安装版首帧，用只读数据白名单验证真实游戏素材。一次独立反例审查，修复问题后重验。

### Task 8（wave 3，文档与证据）

**Files** 主工作区维护 .spec/knowledge/、.spec/decisions/、.spec/archive/evidence/、本计划、README.md、README.en.md、packaging/{README,INSTALL,AGENTS}.md、packaging/docs/ 与 examples/README.md。

**共享写入物** 主工作区独占。不得写入外部游戏或运维仓库。

**Interfaces** ADR、行业选型、五端接入、合规、签发与回滚、老八煎饼摊迁移和证据文档引用实际公开入口，说明与现有 CDN 的对接方式。

**复用** 知识导航、测试规范、部署契约、官方文档与只读实地核对。结论分开标识可实测、需授权和需要设备的部分。

**验收** 文档链接可达、发布与恢复示例可复跑，结构校验，记录完整命令及结果、实机和渠道限制。

---
status: in_progress
---

# 首次发行的两段式热更与 Web 首个可运行纵向切片

**模式** TDD。签名身份、依赖闭包、断点提交和取消的错误会直接影响玩家能否启动。
**目标** 用真实发布制品把 Web 的启动定版、分包进度、手动重试和局内按需加载串通。
**约束** 首发使用 format 2，只在启动选定版本；Web 代码用同源导航；试玩由游戏选配；无自动业务重试；保留既有用例和工具的原调用方式，不建设历史迁移或双发流程。

## 文件结构和公共写入

`engine/hotfix/*.ts` 为 TS 源，编译到随包交付的 `src/hotfix/*.js` 和声明。主工作区负责 package.json、锁文件、编译配置、包导出、知识文档和整体集成验收。每张实现卡只提交自己源文件产生的 JS 和声明。Node 发布器继续使用现有 ESM。小游戏原生文件后端、OPFS 与 Unity C# 桥属于此切片之后的宿主阶段，接口与验收条件见架构文档。

### Task 1（wave 0）共用协议与宿主契约

**Files** `engine/hotfix/contract.ts`、`engine/hotfix/protocol.ts`、相应 `src/hotfix/` 编译件，`src/protocol.js` 及所需的既有 JS 模块声明、`test/hotfix-protocol.test.js`。共享写入物由主工作区负责。
**接口** 导出 `ProbeV2, ManifestV2, GroupV2, AssetV2, HotfixHost, HotfixOptions, DownloadOptions, HotfixSession, ResolvedAsset, StartResult`。协议模块导出 `versionPath(scope), manifestPath(hash), bundledObjectPath(asset), verifyProbe(text, scope, crypto), verifyManifest(bytes, probe, crypto, allowScripts?), validateManifestV2(value, scope?, allowScripts?), compareProgramVersions(a,b), assetClosure(manifest, ids), requiredAssets(manifest), bundledAssets(manifest)`。闭包保留每个逻辑 ID，物理去重由调用方完成。复用 SHA 路径、作用域、签名原文验证、已有的被动 MIME 集合。
**制品** 线格式以架构文档为准，规范 JSON 由 pack 输出，客户端直接验证原始字节；分组缺省 order=0、bundled=false、evictable 取决于 policy。签名清单使用完整归一化字段。固定许可的脚本目标为 `unity-windows` 和 `unity-android-direct`，还需本地 allowScripts=true、boot 必需组、规范 mjs MIME/后缀；Web 模块由程序站分发。
**公共调用** `createHotfixClient({scope, programVersion, bundled:{envelope, manifestBytes, read(asset)}, host, crypto, approvedAssets?, allowScripts?})`；`start({signal?,onProgress?})` 返回 `{status:'ready',session}` 或 `{status:'force-program-update',minProgramVersion}`。每个会话有 manifest、prefetch(targets?,options?)、ensureGroup(group,options?)、resolve(id,options?)、getGroupStatus(group)、close()。targets 支持 groups/ids。resolve 返回支持 readBytes() 的句柄，Web 可 toBlobUrl()。进度字段 loadedBytes、totalBytes。程序版本使用规范 x.y.z 整数三元组。
**宿主** HotfixHost 含 readVersion(scope,signal?)、readManifest(hash,size,signal?)、readHead(scopeKey)、swapHead(scopeKey,expected,next)、readCachedManifest(scopeKey,hash)、writeCachedManifest(scopeKey,hash,bytes)、hasObject(scopeKey,asset)、obtainObject(scopeKey,asset,{signal,onProgress})、readObject(scopeKey,asset)、invalidateObject(scopeKey,asset)，可选 objectUri 和 maintenance。obtainObject 的 onProgress 是当前对象累计字节数；完成代表验证及持久化。maintenance 复用原 CacheMaintenance 的共享使用、独占回收协议。真实契约文件给出完整类型。
**验收** 错签、同序探针/清单身份错配、坏 UTF-8 或哈希、越界大小、错后缀和渠道脚本均拒绝。两个 required 组、共享依赖与离线闭包可复核。循环和悬空引用失败。新测试由源代码编译的 JS 驱动。

### Task 2（wave 1）制作、双源发布与回滚

**Files** `src/publish/`、`bin/game-update.js`、`test/hotfix-publish.test.js`。共享写入物无。
**接口** 复用契约卡的路径、清单验证与闭包。pack 配置含 format:2、minProgramVersion、groups、带 file/id/type/ext/group/deps 的 assets，支持引擎导出的显式条目。提供目录规则入口（match、group、idPrefix、type/ext 或明确的扩展名映射），显式文件和规则冲突应可诊断。逻辑依赖由导出器明确提供。生成 client-bundle/version.json、bundled-catalog.json 与具名首包对象，以及 cdn-release/version.json、manifests/<hash>.json、objects/<hash>。发布、回滚接受 cdn-release。历史开发制品继续由现有测试覆盖。
**复用** 现有私钥权限检查、制品暂存目录、对象导入、目录与 S3 条件写、同序冲突及先 stage 后 promote。对 v2 的源站不可变清单与对象验证真实摘要。回滚更新清单内序号、清单摘要及探针签名。
**验收** 使用真实 CLI 的双产物、首包共享依赖、两镜像更新、坏制品拒绝、同序幂等和高序号回滚；目录与 S3 均处理新路径。只用本机临时夹具。

### Task 3（wave 1）启动会话和下载调度

**Files** `engine/hotfix/client.ts`、`engine/hotfix/scheduler.ts`、相应 `src/hotfix/` 编译件、`test/hotfix-client.test.js`。共享写入物无。
**接口** 实现契约卡的 createHotfixClient、start、会话及 compact。读取包内/本地有效探针，比较序号后检查程序兼容；同序比对摘要和生效约束；校验后读取一个不可变候选；启动准备全部 required 闭包并 CAS；CAS 失败重新读和准备赢家。成功的客户端固定到一次启动。包内按哈希复用，消费时校验字节，损坏的缓存允许玩家重试；程序入口实现渠道许可门控。兼容资源发布不需换程序。
**复用** 既有 scopePath、签名原语、program 策略、使用锁与会话关闭等待；同一个客户端中每对象在异步检查之前占位。队列支持低并发预取、紧急优先、独立等待者取消、进度快照与失败释放。没有使用权的宿主不主动回收。
**验收** 本地较新时忽略旧强更，自有网页脚本拒绝，程序不足不拉清单；本地同摘要免拉清单但仍确保必需资源；两组/共享依赖、旧会话读取、下载失败重试、并发冲突、共用一个下载与前台取消、会话关闭释放；getGroupStatus 按唯一对象和依赖计算。验收使用内存宿主，运行新测试。

### Task 4（wave 1）Web 传输与分块存储

**Files** `engine/hotfix/browser.ts` 与按职责分出的同目录 Web 文件、相应 `src/hotfix/` 编译件、`test/hotfix-browser.test.js`。共享写入物无。
**接口** 导出 `createWebHotfixHost({baseUrl,databaseName?,fetch?})`，实现 HotfixHost。使用浏览器原生 fetch、IndexedDB 的分块与事务、Web Locks（可用时）。元数据限长收取，二进制按块流式 SHA-256，校验后将只读完成标记和分块索引一起发布；清单与 head 使用持久化 CAS。下载中断保留可用残片，单写者、取消、崩溃后的前缀检查和失败重试都要收好文件。无跨标签锁时可采用尝试隔离的暂存代次，回收返回 unsupported。
**复用** assetBaseUrl、objectPath、已有 noble 增量 SHA-256、Web Locks 协议。校验 identity 表示的单段 206、Content-Range、强 ETag、200 全量覆盖与 416，通过 SHA 确认完整文件；部分响应不作为完整对象对外可见。手动重试可复用合法前缀，错误表示或偏移须能重新从零开始。
**验收** 使用可控 fetch 和 fake-indexeddb 的对象完整性、配额或事务失败、进度、取消续传、200/206/416、错偏移或错误字节、元数据 CAS 和持久读取。真实网页验收由整体集成完成。

### Task 5（wave 2）真实网页与公开接入

**Files** `test-browser/hotfix.mjs`、`README.md`、`.spec/knowledge/standards/{deployment,testing,project-structure}.md`、包公开导出与 npm 脚本（由主工作区登记）。共享写入物为发布命令、包入口及锁文件。
**接口** 从公开 hotfix 与 hotfix/browser 入口使用上述三张实现卡。使用已登记的 Vite 开发依赖构建真实网页入口及动态分块，启动壳加载一份配套程序，正常导航后切到下一份程序。示例接入与发布配置同实际包导出、CLI 和双产物一致。
**验收** 制作临时签名包并发布到本地源，用真实 Chrome 验证首次启动进度、预取/按需、失败后点重试、旧标签/新导航分别使用配套内容。跑全量回归、现有双源示例、浏览器验收、构建与文档检查，记录实际可用环境；设备或生产能力单独标注。

### Task 6（wave 3）大对象的启动校验与浏览器重试

**Files** `engine/hotfix/{contract,client,browser}.ts`、对应编译件、`test/hotfix-client.test.js`、`test/hotfix-browser.test.js`。整体网页用例由主工作区负责。
**接口** 在存储桥上提供可选的 `verifyObject(scopeKey, asset)` 和首包 `verify(asset)`。宿主以长度和 SHA-256 复核真实字节，内核可直接准备当前对象。仅有按字节读取能力的宿主沿用内核校验。脚本执行始终校验实际返回的字节。Web 使用已实现的 IndexedDB 分块校验，清单和对象绕开浏览器自己的 HTTP 缓存。
**验收** 已缓存的大对象及首包对象在具备分块校验的宿主内通过启动，首次消费前的整对象字节读取次数为零。损坏数据无法就绪。一次可被浏览器缓存的错误对象响应后，点击重试能重新触达源站并启动。

---
name: unified-business
description: 五端签名业务包的编译、受限解释器、配置合并与启动恢复，设计或接入业务更新时查
metadata:
  type: doc
  status: 已交付
---

# 五端签名业务包

## 背景与目标

format 2 的启动准备可以校验文件，但文件齐备仍可能在执行首帧时崩溃。业务模式在相同签名链上增加一个显式入口和启动确认。一次源快照生成多个目标发行。引导、可信公钥、授权、平台 SDK、输入和最终渲染、支付及存档由母包持有。

## 设计

```mermaid
flowchart LR
  Src["TS 子集 + 配表 + 资源 + 文件"] --> CLI["game-update pack"]
  CLI --> O["共享 SHA-256 对象"]
  CLI --> M["每目标清单与 Ed25519 探针"]
  O --> P["两地先备齐再切指针"]
  M --> P
  P --> S["内置壳验证并锁定会话"]
  S --> B["持久化待确认版本"]
  B --> V["受限 VM 与批绘制"]
  V -->|首帧健康| G["记录好版"]
  B -->|未确认或异常| R["阻止故障序号，重开好版"]
  G -.上次已确认版本.-> R
```

### 公共契约

[业务类型](../../../packaging/engine/hotfix/business-contract.ts)继承[资源与会话契约](../../../packaging/engine/hotfix/contract.ts)。无 DOM 的小游戏用 `HotfixSignal` 的最小取消接口，已有原生 AbortSignal 的宿主保留原生类型。`startBusiness` 返回 `ready`、`reloading` 或 `force-program-update`。可运行调用见[接入手册](../../../packaging/docs/business.md)。

| 层次 | 实现和约束 |
| --- | --- |
| 发布 | [源快照](../../../packaging/src/publish/hotfix.js)只在发布机延迟导入 TypeScript。[批次索引](../../../packaging/src/publish/matrix.js)用 Ed25519 绑定共同身份和各目标签名探针的原始字节摘要。`fileByTarget` 只改数据内容，代码和资源定义一致 |
| 传输 | [双区发布](../../../packaging/src/publish/mirrors.js)先验整批、按目录和桶准备不可变内容，目录入口也先写临时副本，再逐一推进。途中断电重发同一批。签名信任链为探针 → 清单大小和摘要 → 逻辑 ID 对应对象的大小和摘要 |
| 宿主 | [浏览器](../../../packaging/engine/hotfix/browser.ts)给官网、创作中心及原生 WebView 提供传输与 IndexedDB。[微信](../../../packaging/src/wechat.js)和[桌面](../../../packaging/src/desktop.js)共用[文件验证](../../../packaging/src/business-files.js)。[移动根](../../../packaging/engine/hotfix/capacitor.ts)只复制安装版入口，完整物化签名数据，不持久化试运行路径 |
| 会话 | [业务启动](../../../packaging/engine/hotfix/business.ts)复用资源准备器。业务入口为 required 的 boot 组内唯一的 bytecode，不暴露 URI。母包与发布端显式授权，目标白名单和数据权限分别检查 |
| 执行 | [编译器](../../../packaging/src/publish/compile.js)生成[二进制格式](../../../packaging/engine/hotfix/vm-format.ts)，[解释器](../../../packaging/engine/hotfix/vm.ts)在本地数值栈运行。[渲染示例](../../../examples/business/render.mjs)先验证整批命令再调用本地画布 |

### LGBC v1 与配置

文件按小端编码。`LGBC` 四字节后有七个 u16，依次为版本、局部变量数、常量数、输入数、状态数、配置绑定数、指令数。后接 f64 常量，带 u16 字节长度的 UTF-8 输入名、状态名和配置 ID 与路径对，最后是每条 u8 操作码和 u16 参数。跳转按指令下标定位。装载检查指令可达性、各边栈深一致、操作数索引、跳转与尾部。最大文件 1 MiB、栈深 256、每种槽 1,024、每名字 512 字节、指令 65,535。默认每帧限 100,000 步和 4,096 条命令。默认值可在既定上限内由壳收紧或调整，不能由下载内容自行设置。

`mergeConfig(base,patch)` 以安装版默认值为基线，递归合并普通对象、保留旧键并接受新增字段，数组整体替换。相同路径的类型变化、非 JSON 数值、危险原型字段须拒绝。母包以配置 ID 登记 defaults，配置组是 required，遗漏整份必需配置要报错。validateConfig 负责余额、上限、引用和字形等语义。变更含义、删除必需项、改变存档、指令或宿主能力时走新 ABI 与母包。配置读取按 ID 和字段路径，VM 不持有宿主引用。

`compileBusiness` 接受受限的 TS 业务函数，`createBusinessVM` 解释真实二进制。每帧传递输入数值快照，按 [命令, 参数一, 参数二, 参数三, 参数四] 打包入连续 Float64Array。命令由壳根据固定表验证参数、解析本会话资源句柄再批量消费，不允许脚本直连 Canvas、网络、文件或 SDK。局内不换 VM 和清单。显式 allowBytecode 只授权受限指令，既有 allowScripts 和数据型文件不具此权限。

### 启动状态机

1. 业务宿主使用独立的存储空间，与原 format 2 head 不混用。读取前获取独占启动锁。Web 的 createWebBusinessHost 用 Web Locks 及 IndexedDB CAS（仅单一运行时的原生壳可显式使用 singleRuntime），微信用主 JS 上下文锁，桌面用进程锁。CAS 更新单份启动记录，保存上一次健康签名信封、候选及其阶段、熔断序号对应的已验签信封。所有信封在使用时重验，锁只覆盖准备和启动确认。
2. 验证母包和兼容性。候选准备复用 createHotfixClient 的启动闭包、缓存与会话。仅向准备器暴露选定的已签名头，在内存捕获候选交换，禁止在确认前推进好版。签名无效、同序冲突等输入错误必须可见。显式 offline 或恢复时不向远端询问版本。最低母包版本不满足交回 force-program-update。
3. 先持久化待确认记录，再运行有副作用的根切换或游戏启动。移动端未处于目标根时记录换根中，activate 物化签名镜像并用 setServerBasePath 触发导航，返回 reloading。新页面 current 返回目标摘要时只续接一次，写入运行中再执行。冷启动总从安装入口进入，不持久化待确认路径。若上次仍在运行中，或换根未进入目标，视为中断。避免每次启动都挂起同一已知好版或回滚根。
4. 从会话读取并复核入口字节、配置和业务约束，调用 boot。默认 15 秒计时覆盖语义验证、VM 创建和首帧，前置 I/O 由宿主管理。壳在实际运行 VM、完成最小首帧后才履约。通过后以 CAS 确认好版。异常、超时或未确认退出隔离失败版，重新验证并启动旧好版（首个候选使用已内置基础版），保留错误来源。仅高序号新版可越过熔断，远端回滚也必须重新签发。相同序号的签名内容冲突不能被熔断掩盖。出现新的安装版时以有效母包下限为准，不以损坏的记录建立信任。
5. 重载时发现候选清单或启动对象丢失，隔离该序号并退回好版。好版在本地恢复时缺失、原生目录损坏或恢复导航中断，可用安装版救援。移动端只对与受信安装包探针、清单完全一致的恢复镜像使用独立的 `installed/<hash>`，写入安装版与必需依赖并集，避免未下载的按需文件阻塞救援。完整候选仍须物化全部对象。保留高序签名信封与故障记录，后续拥有完整缓存时仍以好版为准。重载后的实际根不符合预期时，中止重复换根并显式报告。
6. 业务壳将下载或验签失败、主动取消、熔断恢复、要求换程序分别处理。确认后继续持有会话，退出时 close，资源句柄用完立即 release。日志不存玩家存档。母包从安全位置提供可信基础包，须能完整离线打开必需闭包。协议与原始网页壳保持兼容。

## 验收

签发多个目标，切换到新逻辑、配置和文件，复核增量、冷启动未确认、错误版本隔离、旧版可用和高序号恢复。微信关闭字符串代码生成和本地模块加载。移动端实际桥接的重载语义和商店准入另列设备记录。

[自动化证据](../../archive/evidence/2026-12-16-unified-business.md) · [平台调研](business-research.md) · [迁移清单](../../../packaging/docs/laoba-migration.md)

## 相关

[分包架构](rhi-vfs-hotfix.md) · [平台调查](platforms.md) · [验收计划](../../plans/2026-12-16-unified-business.md)

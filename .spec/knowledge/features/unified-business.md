---
name: unified-business
description: 五端签名业务包的编译、受限解释器、配置合并与启动恢复，设计或接入业务更新时查
metadata:
  type: doc
  status: 实施中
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
  G --> R
```

### 公共契约

不带 DOM 的小游戏通过 HotfixSignal 使用精简的取消接口，有原生 AbortSignal 时保留原生类型。类型位于 `packaging/engine/hotfix/business-contract.ts`。复用已有 `HotfixOptions`、`HotfixHost`、`HotfixSession`、`Scope`、`Crypto`、`Awaitable`、`DownloadOptions`。运行时方法由对应模块导出。

```ts
export type ConfigMap = Readonly<Record<string, unknown>>
export interface VMLimits { readonly maxSteps?: number; readonly maxCommands?: number }
export interface BusinessFrame { readonly result: number; readonly commands: Float64Array }
export interface BusinessVM { frame(input: Readonly<Record<string, number>>): BusinessFrame }
export interface BusinessHost extends HotfixHost {
  acquireBoot(scopeKey: string): Promise<() => Awaitable<void>>
}
export interface BusinessImage {
  readonly session: HotfixSession
  readonly envelope: string
  readonly manifestBytes: Uint8Array
  readonly manifestSha256: string
  readonly crypto: Crypto
}
export interface BusinessMount {
  current(scope: Scope): Promise<string | null>
  activate(image: BusinessImage): Promise<void>
}
export interface BusinessContext {
  readonly session: HotfixSession
  readonly configs: ConfigMap
  readonly vm: BusinessVM
}
export interface BusinessOptions extends HotfixOptions, DownloadOptions {
  readonly host: BusinessHost
  readonly defaults: ConfigMap
  readonly validateConfig?: (configs: ConfigMap) => void
  readonly limits?: VMLimits
  readonly mount?: BusinessMount
  readonly timeoutMs?: number
  readonly offline?: boolean
  readonly boot: (context: BusinessContext, signal: HotfixSignal) => Awaitable<void>
}
export type BusinessResult =
 | ({ readonly status: 'ready'; readonly recovery?: string } & BusinessContext)
 | { readonly status: 'reloading'; readonly manifestSha256: string; readonly recovery?: string }
 | { readonly status: 'force-program-update'; readonly minProgramVersion: string }
```

`mergeConfig(base,patch)` 以安装版默认值为基线，递归合并普通对象、保留旧键并接受新增字段，数组整体替换。相同路径的类型变化、非 JSON 数值、危险原型字段须拒绝。母包以配置 ID 登记 defaults，配置组是 required，遗漏整份必需配置要报错。validateConfig 负责余额、上限、引用和字形等语义。变更含义、删除必需项、改变存档、指令或宿主能力时走新 ABI 与母包。配置读取按 ID 和字段路径，VM 不持有宿主引用。

`compileBusiness` 接受受限的 TS 业务函数，`createBusinessVM` 解释真实二进制。每帧传递输入数值快照，按 [命令, 参数一, 参数二, 参数三, 参数四] 打包入连续 Float64Array。命令由壳根据固定表验证参数、解析本会话资源句柄再批量消费，不允许脚本直连 Canvas、网络、文件或 SDK。局内不换 VM 和清单。显式 allowBytecode 只授权受限指令，既有 allowScripts 和数据型文件不具此权限。

### 启动状态机

1. 业务宿主使用独立的存储空间，与原 format 2 head 不混用。读取前获取独占启动锁。Web 的 createWebBusinessHost 用 Web Locks 及 IndexedDB CAS（仅单一运行时的原生壳可显式使用 singleRuntime），微信用主 JS 上下文锁，桌面用进程锁。CAS 更新单份启动记录，保存上一次健康签名信封、候选及其阶段、熔断序号对应的已验签信封。所有信封在使用时重验，锁只覆盖准备和启动确认。
2. 验证母包和兼容性。候选准备复用 createHotfixClient 的启动闭包、缓存与会话。仅向准备器暴露选定的已签名头，在内存捕获候选交换，禁止在确认前推进好版。签名无效、同序冲突等输入错误必须可见。显式 offline 或恢复时不向远端询问版本。最低母包版本不满足交回 force-program-update。
3. 先持久化待确认记录，再运行有副作用的根切换或游戏启动。移动端未处于目标根时记录换根中，activate 物化签名镜像并用 setServerBasePath 触发导航，返回 reloading。新页面 current 返回目标摘要时只续接一次，写入运行中再执行。冷启动总从安装入口进入，不持久化待确认路径。若上次仍在运行中，或换根未进入目标，视为中断。避免每次启动都挂起同一已知好版或回滚根。
4. 从会话读取并复核入口字节、配置和业务约束，调用 boot。壳在实际运行 VM、完成最小首帧后才履约。通过后以 CAS 确认好版。异常、超时或未确认退出隔离失败版，重新验证并启动旧好版（首个候选使用已内置基础版），保留错误来源。仅高序号新版可越过熔断，远端回滚也必须重新签发。相同序号的签名内容冲突不能被熔断掩盖。出现新的安装版时以有效母包下限为准，不以损坏的记录建立信任。
5. 业务壳将下载或验签失败、主动取消、熔断恢复、要求换程序分别处理。确认后继续持有会话，退出时 close，资源句柄用完立即 release。日志不存玩家存档。母包从安全位置提供可信基础包，须能完整离线打开必需闭包。协议与原始网页壳保持兼容。

## 验收

签发多个目标，切换到新逻辑、配置和文件，复核增量、冷启动未确认、错误版本隔离、旧版可用和高序号恢复。微信关闭字符串代码生成和本地模块加载。移动端实际桥接的重载语义和商店准入另列设备记录。

## 相关

[分包架构](rhi-vfs-hotfix.md) · [平台调查](platforms.md) · [验收计划](../../plans/2026-12-16-unified-business.md)

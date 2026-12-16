---
name: project-structure
description: 包入口、平台适配器、发布工具与文档的目录对应关系，定位实现时查
metadata:
  type: doc
  status: 已交付
---

# 工程结构

[五端业务包](../features/unified-business.md)复用 format 2。`packaging/engine/hotfix/` 包含业务启动、配表、VM 与 Capacitor 根切换。`packaging/src/publish/` 只在发布机编译和签发。微信、桌面入口位于 `packaging/src/`，同一套示例与隔离宿主放在 `examples/business/` 和 `tests/support/`。

安装游戏插件只需 `packaging/`。目录内的包清单声明公开导入、命令行和随包文件，编译好的 ESM、类型声明和游戏接入文档可以直接制作为 npm 包。[包清单](../../../packaging/package.json) · [安装说明](../../../packaging/INSTALL.md)

## 插件内的模块

| 模块 | 位置 |
| --- | --- |
| 分包热更内核 | [TypeScript 源码](../../../packaging/engine/hotfix/) → [ESM 和声明](../../../packaging/src/hotfix/) |
| 整版资源及宿主接口 | [统一入口](../../../packaging/src/index.js) · [协议](../../../packaging/src/protocol.js) · [资源会话](../../../packaging/src/assets.js) · [缓存生命周期](../../../packaging/src/cache-lifecycle.js) · [类型声明](../../../packaging/types.d.ts) |
| 平台能力 | [程序更新](../../../packaging/src/program.js) · [网页](../../../packaging/src/browser.js) · [小游戏](../../../packaging/src/mini.js) |
| 签名、发布与回滚 | [game-update](../../../packaging/bin/game-update.js) · [发布模块](../../../packaging/src/publish/) |
| 游戏项目接入 | [Web 分包](../../../packaging/docs/web.md) · [整版接口](../../../packaging/docs/whole-release.md) · [发布操作](../../../packaging/docs/deployment.md) · [Agent 提示](../../../packaging/AGENTS.md) |

## 仓库根目录

| 位置 | 用途 |
| --- | --- |
| [package.json](../../../package.json) 和 [package-lock.json](../../../package-lock.json) | 私有 npm 工作区的开发依赖、锁文件、编译和验收命令 |
| [examples/](../../../examples/README.md) | `npm run example:web` 启动可操作的本地 Web 游戏，`npm run example` 运行整版双源演示 |
| [tests/](../../../tests/) | Node 回归用例、辅助宿主和浏览器验收驱动 |
| [.spec/](../../AGENTS.md) | 维护规则、架构、决策、开发计划及验收记录 |

根目录的 `npm run packaging` 生成插件 tgz。独立复制 `packaging/` 后，也可在其中执行 `npm pack`。历史交付制品位于本机 `Builds/`。

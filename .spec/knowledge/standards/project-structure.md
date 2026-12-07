---
name: project-structure
description: 包入口、平台适配器、发布工具与文档的目录对应关系，定位实现时查
metadata:
  type: doc
  status: 已交付
---

# 工程结构

| 要找的内容 | 工程内的位置 |
| --- | --- |
| npm 包入口与公共类型 | [包定义](../../../package.json)、[统一入口](../../../src/index.js)、[公共类型](../../../types.d.ts) |
| 首发分包热更 | TS 源目录 `engine/hotfix/`，随包 ESM 和声明 `src/hotfix/`，构建配置 `tsconfig.hotfix.json` |
| 整版资源清单、会话、下载与缓存生命周期 | [协议](../../../src/protocol.js)、[资源运行时](../../../src/assets.js)、[缓存生命周期](../../../src/cache-lifecycle.js) |
| 平台能力和宿主实现 | [程序更新](../../../src/program.js)、[网页](../../../src/browser.js)、[小游戏](../../../src/mini.js) |
| 发布端签名、双区发布及回滚 | [命令行入口](../../../bin/game-update.js)、[发布模块](../../../src/publish/) |
| 验证 | [自动测试](../../../test/)、[分包网页验收](../../../test-browser/hotfix.mjs)、[整版网页验收](../../../test-browser/verify.mjs)、[双源发布演示](../../../examples/verify.mjs) |
| 文档 | [接入指南](../../../README.md)、[技术知识](../README.md)、[决策](../../decisions/README.md)、[原始实施方案](../../plans/2026-12-06-update-kit.md) |

`src/` 和 `types/` 是游戏接入的代码与声明。发布器的 Node 和云存储依赖由命令行加载。技术资料按 `.spec/` 导航维护，安装包内使用同一份指南。可再生成的本地交付物保存在 `Builds/`。

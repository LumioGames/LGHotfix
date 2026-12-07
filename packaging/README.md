# LGHotfix 游戏插件

`@lumiogames/update-kit` 包含跨引擎的 TypeScript 热更内核、Web 存储适配器和 `game-update` 发布命令。游戏通过稳定的资源 ID 读取本次启动选定的版本。UI、资源解码和游戏存档由接入方管理。

1. 在游戏工程安装插件，确认能导入公开模块、运行 CLI。[安装指南](INSTALL.md)
2. 用游戏数据制作签名首包和 CDN 制品。两个地区复用同一份制品。[制作、发布和回滚](docs/deployment.md)
3. 在网页启动入口准备必需分包，接入进度、重试、预取和按需读取。[Web 接入](docs/web.md)

交给游戏项目的编码 Agent 时，可直接使用[接入提示词](AGENTS.md)。

## 按现有项目选择接口

| 游戏场景 | 公开入口 |
| --- | --- |
| 自研 Web 分包热更（format 2） | `/hotfix` 提供启动与资源会话，`/hotfix/browser` 提供 IndexedDB 宿主，`/hotfix/protocol` 提供制品路径 |
| 已使用整版资源（format 1）的项目 | 包根入口、`/assets`、`/browser`、`/mini`、`/program`。小游戏程序更新交给宿主管理器。[整版资源与宿主接口](docs/whole-release.md) |
| 需要实现宿主桥接 | 以随包的 [HotfixHost 契约](src/hotfix/contract.d.ts) 对接存储、传输和资源读取 |

表中 `/` 开头的入口均以 `@lumiogames/update-kit` 为前缀。分包版当前交付 Web IndexedDB，小游戏新版沙盒、Web OPFS 和 Unity/PuerTS 原生桥处于后续实现阶段。

## 许可证

版权所有 © 2026 LumioGames。插件采用 Apache-2.0。[许可证全文](LICENSE)

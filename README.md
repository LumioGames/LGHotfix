**简体中文** | [English](README.en.md)

# LGHotfix · 跨平台游戏热更新插件

`@lumiogames/update-kit` 为游戏提供签名资源更新和发布工具。自研 Web 游戏可以在启动时准备必需分包，在局内预取章节或按需获取资源。本次运行的代码与资源版本在启动时确定。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 把插件装进游戏 | [安装指南](packaging/INSTALL.md) |
| 查看公开接口和接入步骤 | [插件手册](packaging/README.md) |
| 让 Agent 在游戏工程里接入 | [可以直接复制的提示词](packaging/AGENTS.md) |
| 运行双区发布和 Web 游戏示例 | [示例](examples/README.md) |
| 开发或验证插件 | [维护入口](.spec/AGENTS.md) |

`packaging/` 是完整的插件目录。单独复制它，在目录内运行 `npm pack` 即可生成安装包。在整个仓库的根目录也可以运行 `npm run packaging`。

在完整仓库运行 `npm ci` 后，`npm run example:web` 启动可操作的本地网页，`npm run example` 运行整版资源的双源演示。测试位于 `tests/`，开发规则、设计与验收记录位于 `.spec/`。

## 许可证

LGHotfix 自有代码和文档采用 Apache-2.0。随仓库分发的模板和第三方工具按各自的许可声明使用。[项目许可证](LICENSE) · [模板与第三方许可](.spec/LICENSE)

## Lumio Games 生态

LGHotfix 是 [Lumio Games（lumiogames.cn）](https://lumiogames.cn/) 面向高质量、商业级 AI 游戏研发的公开工具链之一（海外镜像：[lumio.games](https://lumio.games/)）：

- **[Lumio Games 官网](https://lumiogames.cn/)** — 跨平台浏览器即点即玩的 AI Native 游戏平台（海外：[lumio.games](https://lumio.games/)）
- **[创作中心（Studio）](https://lumiogames.cn/studio/)** — 免费免服务器游戏托管、版本发布、SDK 文档与作者 API 密钥
- **[技术博客](https://blog.lumiogames.cn/)** — 游戏系统、AI 工作流与工程实践笔记（海外：[blog.lumio.games](https://blog.lumio.games/)）
- **[LGUI](https://github.com/LumioGames/LGUI)** — 面向 AI Agent 的跨引擎游戏 UI 框架，不依赖引擎、支持浏览器预览并导出至 Unity（源码公开）
- **[Bowerbird](https://github.com/LumioGames/Bowerbird)** — 本地优先的游戏美术资产管理器与 16 工具 MCP Server（源码公开 / 插件 SDK MIT）
- **[LumioTemplate](https://github.com/LumioGames/LumioTemplate)** — 面向 AI 编程的跨平台游戏开发脚手架（源码公开）
- **[LumioSDK](https://github.com/LumioGames/LumioSDK)** — `@lumiogames/sdk`，提供登录、云存档、排行榜、成就与聊天能力（源码公开）
- **[LumioAgentSpec](https://github.com/LumioGames/LumioAgentSpec)** — 面向多 Agent 规范驱动开发与对抗审查的框架插件（MIT）

**简体中文** | [English](README.en.md)

# LGHotfix · 跨平台游戏热更新插件

`@lumiogames/update-kit` 将受限 TypeScript 业务函数、资源、配置和通用文件一次签发到多个目标。Web、iOS、Android、自发行 PC 和微信小游戏共用解释器，在启动时定版，首帧失败可回到已验证版本。渠道代码权限须单独确认。

| 我想做什么 | 从这里开始 |
| --- | --- |
| 了解五端架构、选型与渠道限制 | [技术调研](.spec/knowledge/features/business-research.md) · [架构决策](.spec/decisions/0016-signed-business.md) · [接入手册](packaging/docs/business.md) |
| 迁移已有配表和发行流程 | [《老八煎饼摊》迁移清单](packaging/docs/laoba-migration.md) |
| 把插件装进游戏 | [安装指南](packaging/INSTALL.md) |
| 查看公开接口和接入步骤 | [插件手册](packaging/README.md) |
| 让 Agent 在游戏工程里接入 | [可以直接复制的提示词](packaging/AGENTS.md) |
| 运行双区发布和 Web 游戏示例 | [示例](examples/README.md) |
| 开发或验证插件 | [维护入口](.spec/AGENTS.md) |

`packaging/` 是完整的插件目录。单独复制它，在目录内运行 `npm pack` 即可生成安装包。在整个仓库的根目录也可以运行 `npm run packaging`。

在完整仓库运行 `npm ci` 后，`npm run example:business` 演示逻辑和素材切换、故障熔断与签名回滚，`npm run example:web` 启动可操作的本地网页，`npm run example` 运行整版资源的双源演示。打包后用 `npm run test:package` 在空项目验收安装包。测试位于 `tests/`，开发规则、设计与验收记录位于 `.spec/`。

## 许可证

LGHotfix 自有代码和文档采用 Apache-2.0。随仓库分发的模板和第三方工具按各自的许可声明使用。[项目许可证](LICENSE) · [模板与第三方许可](.spec/LICENSE)

## Lumio Games 生态

LGHotfix 是 [Lumio Games（lumiogames.cn）](https://lumiogames.cn/) 面向高质量、商业级 AI 游戏研发的公开工具链之一（海外镜像：[lumio.games](https://lumio.games/)）：

- **[Lumio Games 官网](https://lumiogames.cn/)** — 跨平台浏览器即点即玩的 AI Native 游戏平台（海外：[lumio.games](https://lumio.games/)）
- **[创作中心（Studio）](https://lumiogames.cn/studio/)** — 免费免服务器游戏托管、版本发布、SDK 文档与作者 API 密钥
- **[技术博客](https://blog.lumiogames.cn/)** — 游戏系统、AI 工作流与工程实践笔记（海外：[blog.lumio.games](https://blog.lumio.games/)）
- **[开发者知识库（Wiki）](https://wiki.lumiogames.cn/docs/index.html)** — 《Vibe Games: All You Need》AI 游戏研发与全球 20 平台合规上架指南（海外 4 语：[wiki.lumio.games](https://wiki.lumio.games/docs/index.html)）
- **延伸指南与免费工具**：[签名热更新与双源 CDN 发布指南](https://wiki.lumiogames.cn/docs/hotfix-dual-cdn.html) · [Lumio 工具链全景](https://wiki.lumiogames.cn/docs/lumio-toolchain-overview.html) · [H5 / WebGPU 包体体检器](https://lumiogames.cn/tools/h5-bundle-check.html)
- **[LGUI](https://github.com/LumioGames/LGUI)** — 面向 AI Agent 的跨引擎游戏 UI 框架，不依赖引擎、支持浏览器预览并导出至 Unity（源码公开）
- **[Bowerbird](https://github.com/LumioGames/Bowerbird)** — 本地优先的游戏美术资产管理器与 16 工具 MCP Server（源码公开 / 插件 SDK MIT）
- **[LumioTemplate](https://github.com/LumioGames/LumioTemplate)** — 面向 AI 编程的跨平台游戏开发脚手架（源码公开）
- **[LumioSDK](https://github.com/LumioGames/LumioSDK)** — `@lumiogames/sdk`，提供登录、云存档、排行榜、成就与聊天能力（源码公开）
- **[LumioAgentSpec](https://github.com/LumioGames/LumioAgentSpec)** — 面向多 Agent 规范驱动开发与对抗审查的框架插件（MIT）

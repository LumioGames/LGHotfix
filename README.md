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

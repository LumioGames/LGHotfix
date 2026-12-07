# LGHotfix 维护手册

LGHotfix 提供 `@lumiogames/update-kit` 和发行命令 `game-update`。游戏接入所需的代码和说明都在 `packaging/`。[插件入口](../packaging/README.md) · [安装说明](../packaging/INSTALL.md) · [游戏接入 Agent 提示](../packaging/AGENTS.md)

仓库根目录是私有 npm 工作区。示例在 `examples/`，回归用例在 `tests/`，设计与开发记录在 `.spec/`。[工程结构](knowledge/standards/project-structure.md) · [热更架构](knowledge/features/rhi-vfs-hotfix.md) · [工程技能](skills/guide.md)

## 在仓库根目录验收

```sh
npm ci
npm run build
npm test
npm run example
npm run test:browser
npm run packaging
node .spec/tools/spec-lint.mjs
```

要手动操作本地 Web 示例，在根目录运行 `npm run example:web`。浏览器选择、安装包验证与原始验收结果见[测试与验收](knowledge/standards/testing.md)。

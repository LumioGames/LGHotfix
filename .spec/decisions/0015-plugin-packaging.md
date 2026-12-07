# 0015 · 用 packaging 目录交付插件

- 日期：2026-12-06
- 状态：生效

## 背景

游戏项目需要独立取得插件、安装说明和 Agent 接入提示。LumioAgentSpec 将可安装的插件、测试和仓库维护资料放在不同目录，LumioTemplate 的维护 Agent 从仓库入口读取项目知识与规则。[LumioAgentSpec 的目录设计](https://github.com/LumioGames/LumioAgentSpec#repository-layout) · [LumioTemplate 的维护入口](https://github.com/LumioGames/LumioTemplate/blob/main/AGENTS.md)

## 决策

用 `packaging/` 作为 `@lumiogames/update-kit` 的独立包根目录，保留公开导入与 `game-update` 命令。安装、游戏接入及面向接入 Agent 的说明随包交付。示例、测试和开发资料分别放在仓库的 `examples/`、`tests/` 和 `.spec/`。

## 后果

游戏可直接从 `packaging/` 制作 tgz。插件维护者在仓库根目录构建并运行与该包配套的示例和回归用例。[工程结构](../knowledge/standards/project-structure.md)

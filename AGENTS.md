# LGHotfix 仓库维护入口

维护插件源码、测试或文档时，按顺序阅读以下四份文档。

1. [项目中心](.spec/AGENTS.md)
2. [知识导航](.spec/knowledge/README.md)
3. [通用规则](.spec/rules/system.md)
4. [项目规则](.spec/rules/project.md)

项目技能保存在 `.spec/skills/`，审查角色保存在 `.spec/agents/`。新检出目录由维护者运行 `node .spec/tools/link-skills.mjs` 建立本机入口。

在游戏工程中安装和接入插件时，使用随包交付的[安装说明](packaging/INSTALL.md)和[游戏接入 Agent 提示](packaging/AGENTS.md)。

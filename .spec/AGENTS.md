# LGHotfix 项目中心

LGHotfix 是 LumioGames 的跨平台游戏更新插件。游戏接入 `@lumiogames/update-kit`，发行端使用 `game-update`。本目录是独立工程根目录，安装、测试和打包都从这里执行。[接入示例](../README.md)

当前跨引擎热更的[设计契约](knowledge/features/rhi-vfs-hotfix.md)和[Web 开发计划](plans/2026-12-06-hotfix-web.md)覆盖首次正式发行。

公共入口、平台适配器、发布工具和测试的位置见[工程结构](knowledge/standards/project-structure.md)。协议与渠道资料见[知识导航](knowledge/README.md)。首次实现和后续维护所在目录的变化分别记录在[原始方案](plans/2026-12-06-update-kit.md)和[独立维护决策](decisions/0013-lghotfix-project.md)。

## 收口命令

```sh
npm ci
npm run build
node .spec/tools/spec-lint.mjs
npm test
node examples/verify.mjs
npm run test:browser
```

真实浏览器所需的可执行文件及正式渠道的验证条件见[测试与验收](knowledge/standards/testing.md)。

工程采用的技能见[工程技能索引](skills/guide.md)。原工程的任务卡、执行记录和验收命令汇在[首次实现工作底稿](archive/implementation/2026-12-06/README.md)。

---
name: knowledge
description: LGHotfix 架构、平台调研、双区部署、接入案例和工程规范导航
metadata:
  type: index
---

# LGHotfix 知识导航

游戏项目的接入材料随插件交付。[插件入口](../../packaging/README.md) · [安装说明](../../packaging/INSTALL.md) · [游戏接入 Agent 提示](../../packaging/AGENTS.md)

## 架构与发行

| 资料 | 内容 |
| --- | --- |
| [五端签名业务包](features/unified-business.md) | 五端签名业务包的编译、受限解释器、配置合并与启动恢复，设计或接入业务更新时查 |
| [启动与分包热更](features/rhi-vfs-hotfix.md) | 启动定版、签名分包、局内下载及 Web、小游戏和 Unity 的宿主边界，设计或接入热更时查 |
| [整版资源模块](features/architecture.md) | 协议、资源会话和缓存生命周期，设计更新流程或接入新引擎时查 |
| [解释器与发行边界](features/business-research.md) | 游戏热更解释器、Capacitor 根切换与渠道规则对照，选择执行方案或准备送审时查 |
| [平台调研](features/platforms.md) | 各发行渠道的更新发现、生效时机、官方资料与真机验收条件，接入宿主时查 |
| [双区部署](standards/deployment.md) | 双区源站、CDN 和网页入口的部署约束，发布或恢复服务时查 |
| [游戏接入案例](features/update-kit.md) | 老八煎饼摊的资源清点、实测数据与接入方案，给游戏对接插件时查 |

## 开发与验收

| 资料 | 内容 |
| --- | --- |
| [项目结构](standards/project-structure.md) | 包入口、平台适配器、发布工具与文档的目录对应关系，定位实现时查 |
| [测试与验收](standards/testing.md) | 独立工程的测试、浏览器验收和打包命令，交付插件或核对结果时查 |
| [代码与文档](standards/code-style.md) | 公共标识、类型和文档的维护约定，修改插件或安装说明时查 |
| [工作流](standards/workflow.md) | 开发工作流——分支/提交/合并·PR 与知识同步义务;动手改代码、开 PR 前查 |
| [故障记录](bug-wall.md) | 缓存和宿主适配的已知故障，排查或补充回归时查 |
| [功能文档模板](features/_TEMPLATE.md) | 新增功能设计文档时查 |

## 决策与历史记录

架构与交付方式的取舍见[决策索引](../decisions/README.md)。首次实现、独立仓库迁移及 Web 分包的原始数据按当时的工程环境留档。[首次实施方案](../plans/2026-12-06-update-kit.md) · [首次验收](../archive/evidence/2026-12-06-update-kit.md) · [迁移验收](../archive/evidence/2026-12-06-migration.md) · [Web 分包验收](../archive/evidence/2026-12-06-hotfix-web.md)

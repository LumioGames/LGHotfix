---
name: knowledge
description: LGHotfix 架构、平台调研、双区部署、接入案例和工程规范导航
metadata:
  type: index
---

# LGHotfix 知识导航

初次接入可以从[游戏引擎集成示例](../../README.md)开始。要了解当初如何拆分和实现，直接看[八项任务的完整实施方案](../plans/2026-12-06-update-kit.md)。该方案中的历史路径 `Client/update-kit/` 对应现在的项目根目录。

| 资料 | 内容 |
| --- | --- |
| [框架架构](features/architecture.md) | 协议、资源会话和缓存生命周期，设计更新流程或接入新引擎时查 |
| [跨引擎 RHI 热更架构](features/rhi-vfs-hotfix.md) | 启动定版、签名分包、局内下载及 Web、小游戏和 Unity 的宿主边界，设计或接入热更时查 |
| [平台调研](features/platforms.md) | 各发行渠道的更新发现、生效时机、官方资料与真机验收条件，接入宿主时查 |
| [双区发布与回滚](standards/deployment.md) | 制作签名版本并向国内和海外两个源站发布，部署、处理故障或回滚时查 |
| [游戏接入案例](features/update-kit.md) | 老八煎饼摊的资源清点、实测数据与接入方案，给游戏对接插件时查 |
| [项目结构](standards/project-structure.md) | 包入口、平台适配器、发布工具与文档的目录对应关系，定位实现时查 |
| [测试与验收](standards/testing.md) | 独立工程的测试、浏览器验收和打包命令，交付插件或核对结果时查 |
| [代码与文档](standards/code-style.md) | 公共标识、类型和文档的维护约定，修改插件或安装说明时查 |
| [工作流](standards/workflow.md) | 开发工作流——分支/提交/合并·PR 与知识同步义务;动手改代码、开 PR 前查 |
| [故障记录](bug-wall.md) | 缓存和宿主适配的已知故障，排查或补充回归时查 |
| [功能文档模板](features/_TEMPLATE.md) | 新增功能设计文档时查 |

架构选择保存在[决策索引](../decisions/README.md)。实测环境、样例数据和原始制品校验值见[首次验收记录](../archive/evidence/2026-12-06-update-kit.md)。

分包热更的制作、安装、双标签换版和重试结果见[首发 Web 验收](../archive/evidence/2026-12-06-hotfix-web.md)。新目录内的原始安装、打包及浏览器复核见[迁移验收](../archive/evidence/2026-12-06-migration.md)。

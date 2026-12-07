---
name: code-style
description: 公共标识、类型和文档的维护约定，修改插件或安装说明时查
metadata:
  type: doc
  status: 已交付
---

# 代码与文档

实现采用 ESM，安装方从 `packaging/package.json` 声明的公开路径导入。修改一个公开方法时，一并对照 `packaging/types.d.ts` 和 `packaging/types/` 的对应声明，并通过公开入口验证调用方式。

分包热更内核以 TypeScript 为源。修改 `packaging/engine/hotfix/` 后在仓库根目录运行 `npm run build`，更新 `packaging/src/hotfix/` 的 ESM 和声明，将生成物随源码存档。发布工具与已有宿主沿用 ESM。

项目说明使用简体中文。协议字段、命令和宿主 API 沿用其原名。游戏接入、安装和公开 API 用法写入包内文档，其中的本地链接应指向随包文件。架构、开发规范和验证记录保留在仓库的知识库中。[插件说明](../../../packaging/README.md) · [知识导航](../README.md)

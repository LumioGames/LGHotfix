---
name: code-style
description: 公共标识、类型和文档的维护约定，修改插件或安装说明时查
metadata:
  type: doc
  status: 已交付
---

# 代码与文档

实现采用 ESM，安装方从 `package.json` 的公开路径导入。修改一个公开方法时，一并对照根目录的 `types.d.ts` 和 `types/` 的对应声明，并通过公开入口验证调用方式。

分包热更内核以 TypeScript 为源。修改 `engine/hotfix/` 后用 `npm run build` 更新 `src/hotfix/` 的 ESM 和声明，将生成物随源提交。发布工具与已有宿主仍沿用 ESM。

项目说明使用简体中文。协议字段、命令和宿主 API 沿用其原名。更新规范或平台行为时修改知识库正文，保留资料出处与验证环境。[知识导航](../README.md)

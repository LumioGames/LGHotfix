---
name: testing
description: 独立工程的测试、浏览器验收和打包命令，交付插件或核对结果时查
metadata:
  type: doc
  status: 已交付
---

# 测试与验收

在项目根目录使用 Node 22.13 或以上运行。项目开发环境的主要版本记录在仓库根目录的 `.node-version`。

```sh
npm ci
npm run build
npm test
node examples/verify.mjs
```

示例在临时目录生成测试密钥并建立两个本地 HTTP 源，验证内容增量、旧会话、断网读取、损坏恢复和签名回滚。测试密钥随临时目录清理。

`npm run test:browser` 通过 Playwright 启动真实 Chrome 或 Chromium。已有 Chrome 时把 `UPDATE_KIT_CHROME` 设为它的可执行文件，未设置时使用 Playwright 对应的 Chromium。整版资源用例覆盖双页资源使用、离线启动、程序更新、存档保留和缓存修复。首发分包用例用 CLI 签发制品、构建两份 Vite 网页，验证启动进度、点击重试、后台与前台共用下载，以及新旧页面分别读取自己的延迟资源。[整版用例](../../../test-browser/verify.mjs) · [首发分包用例](../../../test-browser/hotfix.mjs)

工程资料可用 `node .spec/tools/spec-lint.mjs` 检查。查看 npm 将交给接入方的文件用 `npm pack --dry-run`，生成安装包可在创建 `Builds/` 后运行 `npm pack --pack-destination Builds`。在独立的空项目安装所得 tgz，可以验证包入口和命令行。

首次验收的测量值来自真实游戏素材、本机双源及桌面 Chrome。商店测试轨道、宿主真机和公网 CDN 需要对应发行环境。[首次验收结果](../../archive/evidence/2026-12-06-update-kit.md) · [各渠道真机步骤](../features/platforms.md)

分包热更的测试环境和用户可见结果见[首发 Web 验收](../../archive/evidence/2026-12-06-hotfix-web.md)。

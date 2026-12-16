---
name: testing
description: 独立工程的测试、浏览器验收和打包命令，交付插件或核对结果时查
metadata:
  type: doc
  status: 已交付
---

# 测试与验收

在仓库根目录使用 Node 22.13 或以上运行。开发环境的 Node 版本见[环境配置](../../../.node-version)。

```sh
npm ci
npm run build
npm test
npm run example
npm run example:business
npm run test:browser
npm run packaging
npm run test:package
node .spec/tools/spec-lint.mjs
```

`npm test` 运行 `tests/*.test.js`。`npm run example` 在临时目录生成测试密钥并建立两个本地 HTTP 源，验证内容增量、旧会话、断网读取、损坏恢复和签名回滚。要手动查看启动及分包加载，在根目录运行 `npm run example:web`，打开终端显示的本地地址。[示例入口](../../../examples/README.md)

`npm run test:browser` 通过 Playwright 启动真实 Chrome 或 Chromium。已有 Chrome 时把 `UPDATE_KIT_CHROME` 设为它的可执行文件，未设置时使用 Playwright 对应的 Chromium。整版用例验证跨页使用资源、离线启动、存档和缓存修复。分包用例用 CLI 签发制品并从同一 Web 样例构建两个版本，验证重试、共享下载和跨页锁版。[整版用例](../../../tests/browser/verify.mjs) · [分包用例](../../../tests/browser/hotfix.mjs) · [Web 样例](../../../examples/web/)

在已安装 Playwright WebKit 的开发机，`node tests/browser/business.mjs --webkit` 会额外用 WebKit 运行同一套五个发行版本和[移动恢复反例](../../../tests/browser/business-recovery.mjs)。常规 `npm run test:browser` 继续使用 Chrome 或 Chromium。WebKit 结果不能代替设备和原生插件验收。

`npm run example:business` 按 12 → 14 → 19 → 19 → 12 检查整批签发、热更逻辑、配置与文件、首帧回退和高序号回滚。[跨端回归](../../../tests/business-e2e.test.js)与[浏览器验收](../../../tests/browser/business.mjs)分别验证微信严格模拟、桌面独立进程、移动文件桥、官网与跨来源门户。`npm run test:package` 在临时空项目安装刚生成的 tgz，从随包文档读取示例并执行 CLI 和安装版 VM，npm 需要可用的依赖缓存或公共源。[五端证据](../../archive/evidence/2026-12-16-unified-business.md)

`npm pack ./packaging --dry-run` 可预览随包文件。`npm test` 会从独立复制的插件目录打包，核对公开入口、类型、CLI 和接入文档。`npm run packaging` 在仓库根目录生成 tgz。验收时在空项目安装所得文件，再按安装说明检查包入口与 `game-update`。[制品测试](../../../tests/packaging.test.js) · [安装说明](../../../packaging/INSTALL.md)

首次验收的测量值来自真实游戏素材、本机双源及桌面 Chrome。商店测试轨道、宿主真机和公网 CDN 需要对应发行环境。[首次验收结果](../../archive/evidence/2026-12-06-update-kit.md) · [各渠道真机步骤](../features/platforms.md)

分包热更的测试环境和用户可见结果见[首发 Web 验收](../../archive/evidence/2026-12-06-hotfix-web.md)。

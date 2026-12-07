# 游戏接入示例

在仓库根目录运行 `npm ci` 安装示例和测试工具。要把插件装到自己的游戏工程，见[安装指南](../packaging/INSTALL.md)。

## Web 分包热更

游戏启动时加载必需资源并显示进度。进入游戏后可以预取下一章，点击「加载配音」才会读取对应的语音资源。示例从公共 npm 入口导入热更 API。[启动代码](web/bootstrap.ts) · [局内资源读取](web/scene.ts)

```sh
npm run example:web
```

在浏览器打开终端打印的本地地址。示例携带 A1 首包，启动时读取已签名的 A2 资源。点击「进入下一章」和「加载配音」，页面会分别显示示例资源中的版本标识 `map-A2` 和 `voice-A2`。按 Ctrl+C 关闭服务并清理临时制品。[示例启动脚本](preview-web.mjs)

维护者可运行 `npm run test:browser`，用真实 Chrome 检查点击重试、分包加载和两个页面分别使用各自的资源版本。可将 `UPDATE_KIT_CHROME` 设为已安装的 Chrome 可执行文件路径，默认使用 Playwright 对应的 Chromium。[分包验收](../tests/browser/hotfix.mjs)

## 整版资源与双源发布

```sh
npm run example
```

示例通过 `game-update` 制作和发布整版资源，在本机两个源站演示增量下载、已打开的会话继续使用原资源、断网读取、损坏后恢复和回滚。最后输出 `verify OK` 并清理临时文件。[运行脚本](verify.mjs)

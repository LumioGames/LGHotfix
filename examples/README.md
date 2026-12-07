# 游戏接入示例

在仓库根目录运行 `npm ci` 安装示例和测试工具。要把插件装到自己的游戏工程，见[安装指南](../packaging/INSTALL.md)。

## Web 分包热更

游戏启动时加载必需资源并显示进度。进入游戏后可以预取下一章，点击「加载配音」才会读取对应的语音资源。示例从公共 npm 入口导入热更 API。[启动代码](web/bootstrap.ts) · [局内资源读取](web/scene.ts)

```sh
npm run test:browser
```

这个命令运行两组浏览器用例。分包用例生成临时签名资源，把构建号、ABI、程序版本和公钥注入 Vite，构建两版游戏并在本地启动 HTTP 服务。Chrome 会实际点击重试、进入章节，并验证新旧页面分别使用各自的资源版本。可将 `UPDATE_KIT_CHROME` 设为已安装的 Chrome 可执行文件路径，默认使用 Playwright 对应的 Chromium。[分包用例驱动](../tests/browser/hotfix.mjs)

## 整版资源与双源发布

```sh
npm run example
```

示例通过 `game-update` 制作和发布整版资源，在本机两个源站演示增量下载、已打开的会话继续使用原资源、断网读取、损坏后恢复和回滚。最后输出 `verify OK` 并清理临时文件。[运行脚本](verify.mjs)

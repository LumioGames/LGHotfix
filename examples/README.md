# 游戏接入示例

在仓库根目录运行 `npm ci` 安装示例和测试工具。要把插件装到自己的游戏工程，见[安装指南](../packaging/INSTALL.md)。

## 五端业务包

```sh
npm run example:business
node examples/business/benchmark.mjs
```

[制作与本地双区发行](business/releases.mjs)一次编译[业务函数](business/frame.ts)并签发六个目标。[桌面演示](business/verify.mjs)对相同输入运行五轮，预期结果依次为 12、14、19、19、12。第 2 轮只变更代码，第 3 轮更换配置、画面、声音与文件，第 4 轮首帧失败自动恢复，第 5 轮是高序号签名回滚。[微基准](business/benchmark.mjs)单独测量 VM 执行与批命令复制，不含 I/O 与绘制。

`npm test` 的[跨端验收](../tests/business-e2e.test.js)复用同一套签名发行。`npm run test:browser` 的[浏览器验收](../tests/browser/business.mjs)另测两个网页入口与重载。移动端使用桥接契约，微信使用禁止动态求值的隔离运行时。在已配置 Playwright WebKit 的机器上，`node tests/browser/business.mjs --webkit` 可用该引擎复跑同一业务和异常恢复用例。真机与正式渠道需独立验收。

有《老八煎饼摊》本地工程时，还可运行 `node examples/business/check-laoba.mjs /path/to/LaobaJianbing`。它只读七份指定表、字模与配音的 JSON 字面量和 MP3，在临时目录签发两个测试版，验证六目标制品、双区目录及 PC 宿主逐项读取。不会执行游戏代码或使用游戏签名材料。测试使用未做地区投影的原始表，不能用于实际发行。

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

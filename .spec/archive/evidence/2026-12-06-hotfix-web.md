# 首发分包热更的 Web 验收

2026-12-06 在 macOS 26.5.2 上使用 Node 26.14.0、TypeScript 5.9.3、Vite 7.3.7 和桌面 Chrome 158.0.8127.108。源站、签名密钥、S3 测试端点和游戏页面均为本机临时环境。

| 验证入口 | 结果 |
| --- | --- |
| `npm ci`、`npm run build`、`node .spec/tools/spec-lint.mjs` | 安装、编译和文档检查通过。重新编译的 ESM 和声明与随包文件一致 |
| `npm test` | 136 项通过，0 失败、0 跳过。覆盖两段式签名、双源发布及高序回滚、必需依赖、分组状态、共享下载与取消、配额写入失败、分块续传、缓存损坏和入口竞争 |
| `node examples/verify.mjs` | 既有双源示例通过。两个本地 HTTP 源通过签名及内容检查，回滚复用已有素材 |
| `npm run test:browser` | 两组真实 Chrome 用例通过。首发用例从已签制品构建两个 Vite 游戏，真实使用 IndexedDB、Web Locks 和动态导入 |
| 从 npm 安装包接入 | 独立空项目离线安装本地 tgz。三个热更 ESM 入口、TypeScript 严格类型检查和 `game-update --help` 通过 |

首发网页先遇到可被 HTTP 缓存的损坏首包清单。界面停在重试按钮，尚未向 CDN 请求资源。点击后，网页重新取得正确的首包清单。随后同一必需资源依次返回 HTTP 503、可缓存且长度正确的错误字节，以及正确内容。三次网络请求分别由启动尝试触发，第三次校验通过后进入游戏。

首包标题复用包内字节，启动等待两个远端必需组，章节预取和前台读取只请求一次。相同 ABI 的第二个页面复用已验证的清单。新程序打开后，旧页首次请求配音仍取得旧内容，新页取得新内容。[真实网页验收](../../../tests/browser/hotfix.mjs)

本次验收的 Web 存储后端为 IndexedDB。移动 Safari、小游戏 200 MB 沙盒、Unity/PuerTS 的 IL2CPP 运行和公网 GeoDNS/CDN 各自需要对应环境。[宿主验收范围](../../knowledge/features/rhi-vfs-hotfix.md)

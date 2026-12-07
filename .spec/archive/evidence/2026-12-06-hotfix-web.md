# 首发分包热更的 Web 验收

2026-12-06 在 macOS 26.5.2 上使用 Node 26.14.0、TypeScript 5.9.3、Vite 7.3.7 和桌面 Chrome 158.0.8127.108。源站、签名密钥、S3 测试端点和游戏页面均为本机临时环境。

| 验证入口 | 结果 |
| --- | --- |
| `npm ci`、`npm run build`、`node .spec/tools/spec-lint.mjs` | 安装、编译和文档检查通过。重新编译的 ESM 和声明与随包文件一致 |
| `npm test` | 133 项通过，0 失败、0 跳过。覆盖两段式签名、双源发布及高序回滚、必需依赖、共享下载与取消、配额写入失败、分块续传、缓存损坏和入口竞争 |
| `node examples/verify.mjs` | 既有双源示例通过。两个本地 HTTP 源通过签名及内容检查，回滚复用已有素材 |
| `npm run test:browser` | 两组真实 Chrome 用例通过。首发用例从已签制品构建两个 Vite 游戏，真实使用 IndexedDB、Web Locks 和动态导入 |
| 从 npm 安装包接入 | 独立空项目离线安装本地 tgz。三个热更 ESM 入口、TypeScript 严格类型检查和 `game-update --help` 通过 |

首发网页先收到一次 HTTP 503，再收到可被 HTTP 缓存、长度正确但内容错误的 200。两次均停在加载界面，玩家点击重试后第三次请求从源站取得正确数据。首包标题复用本地字节，启动等待两个远端必需组，章节预取和前台读取只请求一次。相同 ABI 的第二个页面复用已验证的清单。新程序打开后，旧页首次请求配音仍取得旧内容，新页取得新内容。[真实网页验收](../../../test-browser/hotfix.mjs)

本次验收的 Web 存储后端为 IndexedDB。移动 Safari、小游戏 200 MB 沙盒、Unity/PuerTS 的 IL2CPP 运行和公网 GeoDNS/CDN 各自需要对应环境。[宿主验收范围](../../knowledge/features/rhi-vfs-hotfix.md)

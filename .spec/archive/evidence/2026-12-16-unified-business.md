# 五端业务包验收记录

2026-12-16 UTC，macOS arm64。主环境 Node 26.14.0、npm 11.21.3、TypeScript 5.9.3、Chrome 159.0.8154.59。另用 Node 22.13.0 跑全量 Node 用例。测试签名使用当次创建并清理的本地测试材料。HTTP 仅监听回环地址，两个镜像均在临时目录。未使用正式密钥、账号、源站、商店或外部部署。

## 命令与结果

| 命令 | 可复核结果 |
| --- | --- |
| `npm ci`、`npm run build` | 安装 46 个包。npm 提示 esbuild 和 fsevents 的安装脚本未列入 allowScripts，实际构建和浏览器打包成功。重新生成的 ESM 和声明与存档一致 |
| `npm test` | Node 26.14.0 共 265 项通过，失败、取消、跳过、待办各 0 |
| `node --test tests/*.test.js` | Node 22.13.0 同一套 265 项通过，失败、取消、跳过、待办各 0 |
| `npm run example` | 输出 `verify OK`。整版双源、离线、损坏后恢复及重签旧内容通过 |
| `npm run example:business` | 选定序号 1、2、3、3、5。首帧结果 12、14、19、19、12。对象下载数 0、1、7、1、0 |
| `npm run test:browser` | 真实 Chrome 依次输出 `Chromium OK`、`hotfix Web OK` 和 `business Chrome 159.0.8154.59 OK`。旧版整版、分包和新业务流程均通过 |
| `npm run packaging` | `lumiogames-update-kit-0.2.0.tgz`，101 个文件、127327 字节，SHA-256 为 `b775a1e27726f0a819fef5243f8a1d1b09bb354c526a68473c5caeee943367fd` |
| `npm run test:package` | 在空项目安装上述压缩包。15 个公开入口均从安装包导入，按随包手册的 TS 和 JSON 运行六目标签发、双镜像发布、回滚序号 3 及断网首帧 14 |
| `tsc --noEmit --strict --target es2022 --module nodenext` | 从 tgz 安装后以 `es2022,dom,dom.iterable` 检查 Web、PC 和 Capacitor 入口，`@capacitor/core` 8.6.3、`@capacitor/filesystem` 8.1.6。再以 `es2022` 和 `minigame-api-typings` 3.8.24 检查微信，均退出 0 |
| `node .spec/tools/spec-lint.mjs`、`git diff --check` | 输出 `spec-lint: OK`。本次 22 份 Markdown 的 189 个本地链接均可达，未发现随包链接越界，基线至交付点空白检查退出 0 |

## 同批次的五端路径

[用例](../../../tests/business-e2e.test.js)与[浏览器](../../../tests/browser/business.mjs)分别使用[同一套发行生成器](../../../examples/business/releases.mjs)。每批六个目标的入口字节摘要一致。前五批 LGBC 的 SHA-256 前十位依次为 `87fe8af4db`、`dbd6c5e97b`、`8326cec850`、`e59c3bba78`、`87fe8af4db`。目标作用域和签名保持隔离。序号 2 仅变更代码。序号 3 增加配置、图像、音频、字模、文案和自定义二进制变化。序号 4 触发首帧故障，恢复 3 并隔离 4。序号 5 以新序号重签 1 的内容。

| 平台 | 实际执行的验证 |
| --- | --- |
| Web 官网与 Lumio 创作中心 | 桌面 Chrome 访问本地页面和独立来源的门户 iframe。使用真实 IndexedDB、Web Locks、CSP、跨来源下载、Canvas 像素与 640 样本 WAV 解码。旧页仍运行原 VM，强制关闭未确认标签后另一页离线恢复 |
| iOS | [私有目录桥](../../../tests/support/business-device.js)模拟 Filesystem 的原生 base64、iOS 安装路径和 WebView。真实磁盘读回、同卷 rename、页面重新导航和故障恢复。已对照 Capacitor 8.6.3 的 Swift 源码 |
| Android | 单独使用 Android 基础路径、URI 与目标。相同磁盘流程和实际浏览器重载，检查写入失败、篡改、错误版本与换根恢复。已对照 Capacitor 8.6.3 的 Android 源码 |
| PC 自发行 | Node 主进程真实文件、SQLite 锁、独立子进程在健康确认前退出。重开不依赖 CDN 并恢复好版。另测进程被终止后释放锁 |
| 微信小游戏 | [严格隔离环境](../../../tests/support/business-wechat.js)静态打包完整客户端。禁用字符串代码生成、eval、Function、动态 require 和 WASM，不提供 Node、WebCrypto、fetch、文本编解码器或 AbortController。wx 接口映射本机 HTTP 与真实文件，执行便携 Ed25519、LGBC、配置与批指令。篡改探针、清单或代码均在执行前失败 |

[发布用例](../../../tests/business-publish.test.js)还验证末镜像末目标拒写时所有 12 个入口保留旧版，缺项、异源代码、伪造批次或坏字节码拒绝发布。跨源推进中断仍需重发同一不可变制品，不能承诺两地瞬时一致。[运行时用例](../../../tests/business-runtime.test.js)覆盖启动超时、迟到回调、取消、重载中断、上次好版缓存损坏时恢复安装版及同序冲突。

## 实际游戏数据与性能

运行 `node examples/business/check-laoba.mjs /path/to/LaobaJianbing`。脚本只读游戏的七份原始表、两个生成文件中的 JSON 字面量和 745 个 MP3。使用测试渠道、ABI 2 和演示函数签发两批，每批六个目标。PC 主进程逐条读回校验。第一批 755 个条目共 7694624 字节，内置必需资源之外下载 745 个去重对象。第二批 755 个条目共 7682385 字节，仅下发代码和一份增字段补丁，首帧由 5 变为 6，安装版存档容量约束保留。此项没有执行外部工程代码、地区文案投影或正式构建。

`node examples/business/benchmark.mjs` 对每档预热 250 帧、采样 1500 帧。单独测量时每帧 1024 条命令的 40960 字节输出，解释与复制耗时 p50、p95、p99 分别为 0.0665、0.1011、0.1227 毫秒。与回归任务并行时该档 p95 为 0.3039 毫秒。未包含渲染、音频、跨进程调用、磁盘与网络。该数值仅描述本机，不给出真机帧率保证。

## 仍需发行环境验收

移动桥使用模拟 API 和本地文件，微信为严格模拟，创作中心为本地跨来源嵌入。未执行 iOS、Android 或微信真机测试，未登录创作中心，未跑 Steam、实际 Electron 分发包和公网双区。没有变更游戏或运维工程。真实设备需验证冷启动和强杀、容量、WebView 持久性、低端设备内存、前后台和音频路径。审核与代码更新许可由具体渠道确定。[接入清单](../../../packaging/docs/laoba-migration.md) · [调研与合规](../../knowledge/features/business-research.md)

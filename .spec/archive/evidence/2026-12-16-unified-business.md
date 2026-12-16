# 五端业务包验收记录

2026-12-16 UTC，macOS arm64。主环境 Node 26.14.0、npm 11.21.3、TypeScript 5.9.3、Chrome 159.0.8154.59、Playwright WebKit 26.0。另用 Node 22.13.0 跑全量 Node 用例。测试签名使用当次创建并清理的本地测试材料。HTTP 仅监听回环地址，两个镜像均在临时目录。未使用正式密钥、账号、源站、商店或外部部署。

## 命令与结果

| 命令 | 可复核结果 |
| --- | --- |
| `npm ci`、`npm run build` | 安装 46 个包。npm 提示 esbuild 和 fsevents 的安装脚本未列入 allowScripts，实际构建和浏览器打包成功。重新生成的 ESM 和声明与存档一致 |
| `npm test` | Node 26.14.0 共 289 项通过，失败、取消、跳过、待办各 0 |
| `node --test tests/*.test.js` | Node 22.13.0 同一套 289 项通过，失败、取消、跳过、待办各 0 |
| `npm run example` | 输出 `verify OK`。整版双源、离线、损坏后恢复及重签旧内容通过 |
| `npm run example:business` | 选定序号 1、2、3、3、5。首帧结果 12、14、19、19、12。对象下载数 0、1、7、1、0 |
| `npm run test:browser` | 真实 Chrome 依次输出 `Chromium OK`、`hotfix Web OK`、`business Chrome 159.0.8154.59 OK` 和 `recovery Chrome 159.0.8154.59 OK`。旧版整版、分包、新业务与移动恢复均通过 |
| `node tests/browser/business.mjs --webkit` | 输出 `business WebKit 26.0 OK` 和 `recovery WebKit 26.0 OK`，两个网页目标及移动端换根、异常恢复在第二种浏览器引擎运行成功 |
| `npm run packaging` | `lumiogames-update-kit-0.2.0.tgz`，逐个核对 101 个文件均与仓内一致。129008 字节，SHA-256 为 `2a8c8ffb950c0218eedce93ee218abd85e59cf4b17954b108f5b5043af686d02` |
| `npm run test:package` | 在空项目安装上述压缩包，Node 26 和 22 均通过。15 个公开入口均从安装包导入，按随包手册的 TS 和 JSON 运行六目标签发、双镜像发布、回滚序号 3 及断网首帧 14 |
| `tsc --noEmit --strict --target es2022 --module nodenext` | 从 tgz 安装后以 `es2022,dom,dom.iterable` 检查 Web、PC 和 Capacitor 入口，`@capacitor/core` 8.6.3、`@capacitor/filesystem` 8.1.6。再以 `es2022` 和 `minigame-api-typings` 3.8.24 检查微信，均退出 0 |
| `node .spec/tools/spec-lint.mjs`、`git diff --check` | 输出 `spec-lint: OK`。本次 23 份 Markdown 的 199 个本地链接均可达，未发现随包链接越界，基线至交付点空白检查退出 0 |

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

## 移动端故障复验

独立检查定位了首次坏更新时依赖未缓存按需文件、换根后丢失候选清单、正常冷启动拒绝损坏好版根却没有恢复三项。补测另发现物化中取消仍可能触发导航。新增 24 项回归覆盖签名恢复镜像、丢失与损坏、重载、序号和主动取消，均已通过。

修复前，`node tests/browser/business.mjs` 在 iOS 和 Android 桥上各报告三项失败，分别为 `Business object unavailable offline: extra`、`Verified business manifest unavailable offline` 和 `Capacitor image integrity mismatch index.html`。修复后，原安装版的内置与必需闭包足以救援，不再索取未下载的可选文件。重载资料遗失可恢复，篡改的健康根不会被加载，已见序号保留。相同六个反例在 Chrome 与 WebKit 均通过。

## 实际游戏数据与性能

运行 `node examples/business/check-laoba.mjs /path/to/LaobaJianbing`。脚本只读游戏的七份原始表、两个生成文件中的 JSON 字面量和 745 个 MP3。使用测试渠道、ABI 2 和演示函数签发两批，每批六个目标。PC 主进程逐条读回校验。第一批 755 个条目共 7694624 字节，内置必需资源之外下载 745 个去重对象。第二批 755 个条目共 7682385 字节，仅下发代码和一份增字段补丁，首帧由 5 变为 6，安装版存档容量约束保留。此项没有执行外部工程代码、地区文案投影或正式构建。

补充验证复用该脚本的同一套只读素材，并在本次工作目录的临时驱动中连接微信严格模拟和两种移动文件桥。三端第一轮均读取 755 个条目，第二轮只下载 2 个对象，离线重开均为 0。微信检查 745 个 MP3 的带后缀路径并逐项验证摘要。两种移动端各写入 768 个文件、完成一次目录改名，离线重开复用已有镜像。该扩展测量未接入正式首包，也没有测量设备容量上限。

用 esbuild 0.28.2 对 `/hotfix/business`、`/hotfix/wechat` 和 `/portable-crypto` 的公开导出做 ES2020、IIFE、minify 构建，输出 67879 字节，gzip 25868 字节。模块图未包含发布端或 TypeScript 编译器。该体积不含游戏、安装数据和美术资源。

`node examples/business/benchmark.mjs` 对每档预热 250 帧、采样 1500 帧。单独测量时每帧 1024 条命令的 40960 字节输出，解释与复制耗时 p50、p95、p99 分别为 0.0665、0.1011、0.1227 毫秒。与回归任务并行时该档 p95 为 0.3039 毫秒。未包含渲染、音频、跨进程调用、磁盘与网络。该数值仅描述本机，不给出真机帧率保证。

## 仍需发行环境验收

移动桥使用模拟 API 和本地文件，微信为严格模拟，创作中心为本地跨来源嵌入。未执行 iOS、Android 或微信真机测试，未登录创作中心，未跑 Steam、实际 Electron 分发包和公网双区。没有变更游戏或运维工程。真实设备需验证冷启动和强杀、容量、WebView 持久性、低端设备内存、前后台和音频路径。审核与代码更新许可由具体渠道确定。[接入清单](../../../packaging/docs/laoba-migration.md) · [调研与合规](../../knowledge/features/business-research.md)

## 文件清单

相对本轮起点共新增 68 个、修改 41 个文件，其中 28 个为 TypeScript 构建的 ESM 或声明。安装压缩包按仓库惯例单独产出。表内 A 为新增，M 为修改。

<details>
<summary>展开 109 个文件的完整路径</summary>

```text
A  .spec/archive/evidence/2026-12-16-unified-business.md
A  .spec/decisions/0016-signed-business.md
M  .spec/decisions/README.md
M  .spec/knowledge/README.md
M  .spec/knowledge/bug-wall.md
A  .spec/knowledge/features/business-research.md
M  .spec/knowledge/features/platforms.md
M  .spec/knowledge/features/rhi-vfs-hotfix.md
A  .spec/knowledge/features/unified-business.md
M  .spec/knowledge/features/update-kit.md
M  .spec/knowledge/standards/deployment.md
M  .spec/knowledge/standards/project-structure.md
M  .spec/knowledge/standards/testing.md
A  .spec/plans/2026-12-16-unified-business.md
M  README.en.md
M  README.md
M  examples/README.md
A  examples/business/benchmark.mjs
A  examples/business/check-laoba.mjs
A  examples/business/frame.ts
A  examples/business/inputs.d.ts
A  examples/business/inspect.mjs
A  examples/business/releases.mjs
A  examples/business/render.mjs
A  examples/business/verify.mjs
M  package-lock.json
M  package.json
M  packaging/AGENTS.md
M  packaging/INSTALL.md
M  packaging/README.md
M  packaging/bin/game-update.js
A  packaging/docs/business.md
M  packaging/docs/deployment.md
A  packaging/docs/laoba-migration.md
M  packaging/engine/hotfix/browser.ts
A  packaging/engine/hotfix/business-boot.ts
A  packaging/engine/hotfix/business-contract.ts
A  packaging/engine/hotfix/business-journal.ts
A  packaging/engine/hotfix/business.ts
A  packaging/engine/hotfix/cancellation.ts
A  packaging/engine/hotfix/capacitor.ts
M  packaging/engine/hotfix/client.ts
A  packaging/engine/hotfix/config.ts
M  packaging/engine/hotfix/contract.ts
M  packaging/engine/hotfix/protocol.ts
M  packaging/engine/hotfix/scheduler.ts
M  packaging/engine/hotfix/session.ts
A  packaging/engine/hotfix/utf8.ts
A  packaging/engine/hotfix/vm-format.ts
A  packaging/engine/hotfix/vm.ts
M  packaging/package.json
A  packaging/src/business-files.js
M  packaging/src/cache-lifecycle.d.ts
A  packaging/src/desktop.js
M  packaging/src/hotfix/browser.d.ts
M  packaging/src/hotfix/browser.js
A  packaging/src/hotfix/business-boot.d.ts
A  packaging/src/hotfix/business-boot.js
A  packaging/src/hotfix/business-contract.d.ts
A  packaging/src/hotfix/business-contract.js
A  packaging/src/hotfix/business-journal.d.ts
A  packaging/src/hotfix/business-journal.js
A  packaging/src/hotfix/business.d.ts
A  packaging/src/hotfix/business.js
A  packaging/src/hotfix/cancellation.d.ts
A  packaging/src/hotfix/cancellation.js
A  packaging/src/hotfix/capacitor.d.ts
A  packaging/src/hotfix/capacitor.js
M  packaging/src/hotfix/client.js
A  packaging/src/hotfix/config.d.ts
A  packaging/src/hotfix/config.js
M  packaging/src/hotfix/contract.d.ts
M  packaging/src/hotfix/protocol.d.ts
M  packaging/src/hotfix/protocol.js
M  packaging/src/hotfix/scheduler.js
M  packaging/src/hotfix/session.js
A  packaging/src/hotfix/utf8.d.ts
A  packaging/src/hotfix/utf8.js
A  packaging/src/hotfix/vm-format.d.ts
A  packaging/src/hotfix/vm-format.js
A  packaging/src/hotfix/vm.d.ts
A  packaging/src/hotfix/vm.js
M  packaging/src/mini.js
M  packaging/src/program.js
M  packaging/src/publish/archive.js
A  packaging/src/publish/compile.js
M  packaging/src/publish/hotfix.js
A  packaging/src/publish/matrix.js
M  packaging/src/publish/mirrors.js
A  packaging/src/wechat.js
A  packaging/types/desktop.d.ts
A  packaging/types/wechat.d.ts
A  tests/browser/business-entry.mjs
A  tests/browser/business-recovery.mjs
A  tests/browser/business.mjs
A  tests/business-bridge.test.js
A  tests/business-capacitor.test.js
A  tests/business-e2e.test.js
A  tests/business-hosts.test.js
A  tests/business-protocol.test.js
A  tests/business-publish.test.js
A  tests/business-runtime.test.js
A  tests/business-vm.test.js
A  tests/business-web.test.js
A  tests/installed-business.mjs
M  tests/packaging.test.js
A  tests/support/business-crash.mjs
A  tests/support/business-device.js
A  tests/support/business-wechat.js
```

</details>

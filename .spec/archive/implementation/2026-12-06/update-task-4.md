### Task 4（wave 1）平台发现、切换和小游戏数据通道

- Files：包内 `src/program.js`、`src/mini.js`、`test/program.test.js`、`test/mini.test.js`。无共享写入物。
- Interfaces：program 导出 `platformPolicy(target)`（{assets:'cdn'|'opt-in'|'platform',program:'web'|'manager'|'platform'|'unknown'}）、`createProgramUpdates({target,manager?,currentBuild?,readWebBuild?,reload?})`。后者提供 `state()` 和异步 `check()/activate()`，返回含 status 的快照，状态 idle、available、ready、current、managed、unsupported、failed，失败/不可用带 reason。对微信小游戏/微信小程序/抖音及有一手文档的宿主在创建时监听 onCheckForUpdate/onUpdateReady/onUpdateFailed；check 不能冒称强制宿主联网，只有 ready 后显式 activate 才调 applyUpdate。网页比较同源发布的构建号，ready 后同源刷新。其它平台显式委托或未验证，Steam/Roblox 不访问资源 CDN。导出 `createWebBuildReader(url?,fetchImpl?)` 读取同源 {build:string}，可用 `globalThis.location`。小游戏入口 `createMiniTransport(api,baseUrl)` 和 `createMiniStore(api)`，复用协议路径，原生 request/文件系统读写字节、每个 scope 的 head 使用同步宿主存储做比较交换，缓存和玩家存档分开。
- 验收：事件时序（同一次检查、ready、失败、未确认不重启）、能力缺失、Steam/Roblox 委托、未知目标，网页同/异版本，小游戏字节持久化、错误与同进程 CAS。真机能力按证据单列，不以模拟替代。

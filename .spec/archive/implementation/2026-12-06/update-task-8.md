### Task 8（wave 2）安全回收长期更新产生的缓存

- Files：资源运行时、内置 browser/mini Store 与公共声明；可提取 `src/cache-*.js`、独立添加 `test/maintenance.test.js`。与宿主卡交接后才改 mini.js。
- Interfaces：内置资源会话提供 `close()`，`createAssets(...).compact()` 返回含 status（compacted/busy/unsupported）、deletedFiles、deletedBytes 的结果。仅在能够取得同一 scope 的独占维护机会时回收。open 到 close、以及进行中的 stage 持有共享使用权，避免晚读被删除；释放时完成已开始的读取，关闭后的新读取报明原因。没有可靠锁和回收能力的自定义 Store 可继续使用原四个方法。浏览器用同源 Web Locks 协调多个标签页；小游戏用同一主运行时共享的保护并探测文件接口，缓存命名空间只由该主运行时写。清理保留已签名生效清单和基础清单引用的摘要，损坏 head 拒绝清理。不得扫描或删除游戏存档空间。每个存储后端的锁和删除可选，API 能明确返回不支持。
- 验收：旧会话仍开和下载期间 compact 返回 busy，全部结束后只清理不可达内容，重复回收幂等，损坏清单或缺失同步机制时不删，两个实例竞争仍可读。给出真实浏览器多页锁验收。使用包外存储或有多个原生写入上下文时，由宿主提供具备相同语义的适配。

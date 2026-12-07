### Task 2（wave 1）资源会话、增量下载和浏览器持久化

- Files：包内 `src/assets.js`、`src/browser.js`、`test/assets.test.js`、`test/browser.test.js`。无共享写入物。
- Interfaces：实现 Task 1 约定的 createAssets。browser 导出 `createHttpTransport(baseUrl,fetchImpl?)`、`createBrowserStore(databaseName?)`（直接返回 Store）。传输只访问给定 HTTPS 资源基址，回环 HTTP 供本地验收。浏览器存储用 IndexedDB 事务做 head 比较交换，缓存隔离游戏/渠道。复用 WebCrypto 与协议函数。
- 固定会话版本，已验证的 bundled 字节与缓存可按 hash 复用，按 hash 去重。只在全部通过长度、摘要及接入方校验后提交 head。旧会话继续使用原快照。重入和多实例冲突不倒退；同序号不同内容报错。缓存丢失/损坏、head 无效时 open 给出明确 warning 并打开完整基础版本，下一次 stage 可修复同一发行。异常不能清掉旧可玩版本。输入数据类型、JSON 业务校验由接入方提供。
- 验收：首装、无变化、仅一项变化、重复 hash、未知 ID、串线、降序/同序冲突、断网/配额失败、并发、签名不通过、缓存缺失再修复、中途读旧会话可用。新增测试先红后绿。

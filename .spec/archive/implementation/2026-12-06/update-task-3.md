### Task 3（wave 1）签名构建、双源发布与回滚

- Files：包内 `bin/game-update.js`、`src/publish/*.js`、`test/publish.test.js`。无共享写入物。
- Interfaces：CLI 提供 `keygen --private FILE --public FILE --key-id ID`，公钥输出供运行时与发布校验的 JSON keyring；`pack --config FILE --out DIR`，配置为 Scope、sequence、release、keyId、assets[{id,type,file}]，相对配置文件读取素材，私钥从 `UPDATE_KIT_SIGNING_KEY_FILE` 指定的文件读；`publish --from DIR --keys FILE --mirror DIR [--mirror DIR ...]`；`rollback --from DIR --sequence N --out DIR`，用相同 keyId 的签名私钥重新签发旧资源、更高序号，输出再走 publish。pack/rollback 产物含 manifest.json（信封）、catalog.json（可内置的明文清单）、objects/。输入清单调用协议校验。归档清单放 `releases/<scopePath>/<sequence>.json`。
- 发布复用 Node 密码学与文件系统。给每个目标验签、查序号和冲突，先写全两份不可变对象并用摘要核验，后按目标原子替换 current.json。并发发布不能用旧序号覆盖新版本；重复发布能完成未完成的镜像。对分开存储的两份入口承认瞬间差异，失败必须报告，重跑可恢复。不覆盖用户已有私钥或破坏无关文件。公共读路径与持有私钥的发布机独立。
- 验收：双源读出的清单和对象一致；篡改、半成品、错误公钥、序号倒退和同序冲突失败；可重试；回滚有新序号、旧内容；私钥不会进入输出。新增测试先红后绿。

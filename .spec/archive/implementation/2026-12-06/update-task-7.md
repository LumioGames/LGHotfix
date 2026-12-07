### Task 7（wave 2）文件源站与对象存储的混合发布

- Files：包内发布器和 CLI，新增 `src/publish/s3.js`、`test/object-origin.test.js`；包清单与锁由主 Agent 写。
- Interfaces：保留 `publish --mirror`；增加 `publish --from DIR --keys FILE --origins FILE`。origins 文件为数组，支持 `{type:"directory",path:"..."}`（相对配置文件）及 `{type:"s3",bucket:"...",prefix:"...",region:"...",endpoint?:"..."}`。S3 用动态导入的可选官方 `@aws-sdk/client-s3`，密钥由 SDK 在发布环境获取。一个流程可用一份目录与一份桶，或两个目录、两个桶。两地均准备并复核完对象与历史清单后，再逐一切换当前清单。S3 不使用文件锁，创建不可变文件使用 If-None-Match，更新已有入口使用其原 ETag 的 If-Match；收到竞争错误后重读，不能覆盖较新序号。资源摘要用实际字节 SHA-256 校验，ETag 只用来做比较交换。对象写入按用途指定 MIME 和 Cache-Control；非 HTTPS 自定义端点只允许本机回环。S3 依赖只由发布端加载。
- 验收：用独立临时本地 S3 兼容测试端点或真实 SDK 的内存命令传输测试条件语义。从相同签名的制品发布到目录和桶，错误对象时都不前进，两版本竞争和中断重跑不倒退，条件写遭拒不能退到无条件覆盖。实际云厂商凭据和域名属上线实测。

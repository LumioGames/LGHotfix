---
name: deployment
description: 制作签名版本并向国内和海外两个源站发布，部署、处理故障或回滚时查
metadata:
  type: doc
  status: 已交付
---

# 制作一个版本并发到两个地区

国内、海外共用一份签名制品。推荐海外 CDN 回源美区服务器，国内 CDN 回源国内对象存储。源站使用相同的对象路径，让国内缓存未命中时也能就近取文件。下载入口可用一个自有 HTTPS 域名按网络区域分流，也可在经审核的目标中分别内置两个域名。两地的发布序号与签名内容一致，玩家切换语言不会触发换版。中国内地加速域名应完成备案，小游戏还须登记实际使用的网络接口域名。[CDN 区域与源站](https://cloud.tencent.com/document/product/228/3149) · [加速域名备案](https://help.aliyun.com/zh/icp-filing/basic-icp-service/product-overview/use-alibaba-cloud-cdn)

## 首次正式发行的 format 2 布局

`game-update pack` 在发布配置中读取 `format: 2`、分组和资源依赖。将输出的 `client-bundle/` 随程序交付，`game-update publish --from <输出目录>/cdn-release` 使用同一签名制品准备各源站。回滚从归档的 CDN 制品重新签发更高序号。

| 公开路径 | 站点配置 |
| --- | --- |
| `channels/<scope>/version.json` | 每次重新验证，禁负缓存 |
| `manifests/<sha256>.json` | 不可变，可压缩。校验解码后的原始清单字节 |
| `objects/<sha256>` | 不可变，禁负缓存和内容转换，支持稳定强 ETag、单段 Range、206 和 Content-Range |
| `releases/<scope>/<seq>.json` | 不可变的签名探针快照 |

站点同时开放上述四个前缀。跨域 Web 下载需允许 GET、HEAD、OPTIONS 和 Range、If-Range 请求头，向游戏来源暴露 ETag、Content-Range、Content-Length、Content-Encoding。可续传对象在源站和 CDN 禁用动态压缩并配置 `no-transform`。两源先校验完整内容，再分别推进探针。保留正在使用的不可变资源由部署方安排。启动壳只向包内允许的 HTTPS 基址读取。[协议与启动时序](../features/rhi-vfs-hotfix.md) · [HTTP 字节范围](https://www.rfc-editor.org/rfc/rfc9110.html#section-14.1.2)

## 整版基线的制品与验收示例

把真实素材路径放进制作端配置。例如在 `release.json` 中登记头像、声音和文案。文件路径相对于这份配置，发布后玩家只看到稳定 ID 和内容摘要。

```json
{
  "app": "market", "target": "web", "channel": "live", "abi": 1,
  "sequence": 1, "release": "launch", "keyId": "release-a",
  "assets": [
    {"id": "customers/ma/idle", "type": "image/png", "file": "assets/ma.png"},
    {"id": "voices/ma/hello", "type": "audio/mpeg", "file": "assets/ma-hello.mp3"},
    {"id": "text/zh", "type": "application/json", "file": "assets/zh.json"}
  ]
}
```

以下命令在已安装插件的工程运行。先生成一次密钥，将公钥集随基础程序内置。私钥放发布机的受限目录，签名时通过环境变量给出文件路径。示例中的 `artifacts`、`keys` 为调用方自己的目录，`pack` 和 `rollback` 都写入新的输出目录。

```sh
npx --no-install game-update keygen --key-id release-a --private ../signing/release-a.pem --public keys/trusted.json
export UPDATE_KIT_SIGNING_KEY_FILE=../signing/release-a.pem
npx --no-install game-update pack --config release.json --out artifacts/v1
npx --no-install game-update publish --from artifacts/v1 --keys keys/trusted.json --mirror /srv/game-assets/us --mirror /srv/game-assets/cn
```

`catalog.json` 可随首包内置，游戏提供 `readBundled(id)` 读取对应文件。归档完整的 `artifacts/v1`，供重发或回滚。每次上线时使用更高的 sequence。保留旧包和不可变对象，让尚在运行的旧程序可以完成当前会话。

## 自有网页的程序更新

资源序号与网页程序构建号独立。网页构建时，用同一个值生成 JS 中的当前构建号和静态的 `update-build.json`。例如可以把下面两项加入现有 Vite 配置，其他打包器只需输出同样的 JSON。

```js
const build = process.env.GAME_BUILD_ID;
if (!build) throw new Error('生产构建需要 GAME_BUILD_ID');

const programVersion = {
  define: { __GAME_BUILD__: JSON.stringify(build) },
  plugins: [{
    name: 'game-program-version',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'update-build.json', source: JSON.stringify({ build }) });
    },
  }],
};
```

将 `__GAME_BUILD__` 作为 `currentBuild` 传给网页适配器。先上传并保留 Vite 的哈希分块，再将这一版的 HTML 与构建号一起作为新入口生效。入口和构建号每次重新验证，正在运行的旧网页仍能访问原来的分块。若站点已有 Service Worker，游戏要协调其等待版本与导航时机，并确认构建号的请求可以取得最新值。托管网站或小游戏包则走各自的版本发布入口。[Vite 构建清单](https://vite.dev/guide/backend-integration.html) · [Service Worker 生命周期](https://developer.chrome.com/docs/workbox/service-worker-lifecycle/)

## 目录源站与桶混合使用

`--mirror` 用于发布端可访问的目录。文件系统要支持发布者之间共享文件锁、硬链接与同目录原子重命名。美区服务器可以直接在本机使用该目录。普通对象存储通过 S3 条件写适配，使用 `--origins` 指定源站列表。企业 COS、OSS 及其他兼容端点需用实际桶验证条件写语义与凭据机制。

```json
[
  {"type": "directory", "path": "/srv/game-assets/us"},
  {"type": "s3", "bucket": "example-game-assets-cn", "prefix": "market",
   "region": "cn-north-1", "endpoint": "https://s3.cn-north-1.amazonaws.com.cn"}
]
```

```sh
npm install --save-dev @aws-sdk/client-s3@3.1185.0
npx --no-install game-update publish --from artifacts/v1 --keys keys/trusted.json --origins origins.json
```

配置中的桶、区域、端点和目录都是示例。S3 凭据通过 AWS SDK 的标准凭据链取得，分区和区域必须与实际桶相符。发布身份需要相应前缀的 GetObject 与 PutObject，以及区分对象不存在（404）所需的权限；私有 S3 桶通常需要限定前缀的 ListBucket。发布器在 `.update-kit-publish/conditions-v1` 验证服务端确实执行条件写，这个控制对象只对发布身份开放。客户端只取得公开下载地址与验签公钥。条件创建与按 ETag 比较交换用于协调发布者，内容完整性由签名清单中的 SHA-256 验证。[S3 条件写](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)

| 公开路径 | 作用 | CDN 缓存 |
| --- | --- | --- |
| `channels/<app>/<target>/<channel>/<abi>/current.json` | 当前已签名信封；客户端每次检查重新验证 | `Cache-Control: no-cache, must-revalidate`，保留 ETag，避免缓存错误响应 |
| `objects/<sha256>` | 一份不可变的原始字节。MIME 在已签名清单中 | `Cache-Control: public, max-age=31536000, immutable` |
| `releases/<app>/<target>/<channel>/<abi>/<sequence>.json` | 按序号归档的不可变签名版本 | 同不可变对象 |

在美区服务器的静态站仅映射这三个前缀，公开面只提供下载；签名私钥、云凭据、构建配置和 `.update-kit-publish/` 放在发布侧。网页跨域读资源时，在两地配置一致的 CORS 响应。一个现有 HTTPS Nginx 虚拟主机内的配置示意如下；将来源改为实际网页来源。多个获准网页来源可在代理层按允许列表选出相应 Origin 并设置 `Vary: Origin`。

```nginx
root /srv/game-assets/us;
location ^~ /channels/ {
    limit_except GET { deny all; }
    default_type application/json;
    add_header Cache-Control "no-cache, must-revalidate";
    add_header Access-Control-Allow-Origin "https://game.example";
    try_files $uri =404;
}
location ~ ^/(objects|releases)/ {
    limit_except GET { deny all; }
    add_header Cache-Control "public, max-age=31536000, immutable";
    add_header Access-Control-Allow-Origin "https://game.example";
    try_files $uri =404;
}
location / { return 404; }
```

## 切换、故障与回滚

- 发布器验证离线制品，再准备所有目标上的对象与历史清单。两地文件都准备好才开始切当前入口。两个独立源不共享一笔事务，入口可能短暂相差一版，但每个入口都指向完整文件。断电或某个目标切换失败，应先读错误，再用同一签名制品重跑；同序冲突会报错，较低序号不能覆盖较高序号。
- 两区各从对外域名取一次 `current.json`，验证签名、序号、下载样本的长度与摘要，再从真实渠道包验证。不同 CDN 节点看到新入口的时刻取决于缓存配置。目录或桶写入成功，并不能代替公网访问及手机端验收。
- 要恢复 v1 内容，同时防止旧镜像把客户端降级，就给 v1 签一个高于目前线上序号的新号。例如线上是 2，执行下面两条命令。旧文件已缓存的设备可以零新增下载恢复 v1，程序和存档仍由对应发行渠道管理。

```sh
npx --no-install game-update rollback --from artifacts/v1 --sequence 3 --out artifacts/revert-3
npx --no-install game-update publish --from artifacts/revert-3 --keys keys/trusted.json --origins origins.json
```

回滚命令用原 keyId 对应的私钥验证原始制品并重新签名。轮换密钥时，先在程序包内预置信任新旧公钥的 keyring，再切签名钥。需要撤销信任时经正式程序更新移除旧钥。对需要阈值签名、离线根轮换或元数据过期防冻结的发行系统，可在发行侧采用现有的 TUF 体系；本协议提供的是预置信任、按作用域单调递增的单签名发行。[The Update Framework](https://theupdateframework.io/docs/overview/)

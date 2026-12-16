# 制作首包、发布与回滚

一次制作多个目标、签发业务字节码或使用目标文案投影时，见[五端业务包](business.md)。批量发布传入含 `targets.json` 的制品根，以下单目标命令仍按原目录执行。

`npm pack` 制作的是插件安装包。安装到游戏工程后，用 `game-update pack` 把游戏的配表、图像、音视频等资源制成签名发行。以下命令从游戏根目录执行，使用独立测试密钥和两个本地目录，一台开发机即可走通。

## 准备一个游戏发行

在游戏工程中新建 `hotfix-demo/`。下面的例子准备一份随包文字、一张启动必需配表和一个局内加载的章节。

```sh
mkdir -p hotfix-demo/assets
printf '正在加载\n' > hotfix-demo/assets/title.txt
printf '{"coins":10}\n' > hotfix-demo/assets/items.json
printf '第二章已就绪\n' > hotfix-demo/assets/chapter.txt
```

将下列配置保存为 `hotfix-demo/release.json`。`file` 相对于配置文件，`deps` 使用逻辑资源 ID。`app`、`target`、`channel` 和 `abi` 一起标识发行范围，必须与程序内置的值相同。程序和资源发生不兼容变化时使用新的 ABI。

```json
{
  "format": 2,
  "app": "market", "target": "web", "channel": "live", "abi": 1,
  "sequence": 1, "release": "opening", "keyId": "local-demo",
  "minProgramVersion": "1.0.0",
  "groups": {
    "shell": { "policy": "required", "bundled": true },
    "boot": { "policy": "required" },
    "chapter-2": { "policy": "preload", "order": 20 }
  },
  "assets": [
    { "id": "loading/title", "group": "shell", "type": "text/plain", "ext": "txt", "deps": [], "file": "assets/title.txt" },
    { "id": "config/items", "group": "boot", "type": "application/json", "ext": "json", "deps": [], "file": "assets/items.json" },
    { "id": "chapter-2/text", "group": "chapter-2", "type": "text/plain", "ext": "txt", "deps": ["config/items"], "file": "assets/chapter.txt" }
  ]
}
```

默认条目为数据。`bundled: true` 将该组及其依赖写入首包。`required` 的所有组及依赖就绪后才能进入正式游戏。`preload` 组在游戏调用 `session.prefetch()` 后开始预取，`on-demand` 组可在玩家需要时获取。批量无依赖数据还可使用 `rules`，例如 `{"match":"voices/**/*.ogg","group":"chapter-2","idPrefix":"audio","type":"audio/ogg","ext":"ogg"}`。匹配 `voices/jp/intro.ogg` 得到 ID `audio/voices/jp/intro.ogg`。有直接依赖的资源使用显式条目。

## 签名和发布

首次运行时生成本地测试签名钥和受信公钥表。正式发行使用发布方管理的专用私钥，公钥表随游戏程序构建。将测试签名目录也放在网页静态目录及游戏版本管理之外。

```sh
npx --no-install game-update keygen --key-id local-demo --private ../hotfix-demo-signing/local-demo.pem --public hotfix-demo/keys/trusted.json
export UPDATE_KIT_SIGNING_KEY_FILE=../hotfix-demo-signing/local-demo.pem
npx --no-install game-update pack --config hotfix-demo/release.json --out hotfix-demo/artifacts/opening
npx --no-install game-update publish --from hotfix-demo/artifacts/opening/cdn-release --keys hotfix-demo/keys/trusted.json --mirror hotfix-demo/origins/cn --mirror hotfix-demo/origins/global
```

`artifacts/opening/client-bundle/` 包含首包探针、清单和内置对象。把它放进当前网页构建自己的静态目录，后续不同网页构建各用独立路径。`artifacts/opening/cdn-release/` 是两个地区共用的完整制品。发布器先在指定源上备齐不可变内容，再依次更新各源入口。

例如，使用 Vite 默认的 `public/` 时，可将这次首包和其中一个本地源的公开内容复制到以下位置，供[Web 接入示例](web.md)读取。

```sh
mkdir -p public/game/builds/web-105 public/hotfix-cdn
cp -R hotfix-demo/artifacts/opening/client-bundle public/game/builds/web-105/
cp -R hotfix-demo/origins/cn/channels hotfix-demo/origins/cn/manifests hotfix-demo/origins/cn/objects hotfix-demo/origins/cn/releases public/hotfix-cdn/
```

正式部署让客户端携带一个 HTTPS 资源基址，国内和海外源站提供相同的公开路径，分区解析由部署方配置。

| 路径 | CDN 行为 |
| --- | --- |
| `channels/<app>/<target>/<channel>/<abi>/version.json` | 每次启动重新验证，禁负缓存 |
| `manifests/<sha256>.json` | 不可变，校验解码后的清单原始字节 |
| `objects/<sha256>` | 不可变，禁转换与动态压缩，支持强 ETag、单段 Range 和 Content-Range |
| `releases/<app>/<target>/<channel>/<abi>/<sequence>.json` | 不可变的签名入口归档 |

跨域读取时，对游戏来源允许 GET、HEAD、OPTIONS 与 Range、If-Range 请求头，暴露 ETag、Content-Range、Content-Length、Content-Encoding 响应头。旧网页需要的不可变 JS 分块、首包和 CDN 对象继续保留。采用 S3 兼容存储的发布机可安装 `npm install --save-dev @aws-sdk/client-s3@3.1185.0`，以 `--origins origins.json` 指定源站列表。凭据由发布环境的 AWS SDK 提供。

```json
[
  { "type": "directory", "path": "./hotfix-demo/origins/global" },
  { "type": "s3", "bucket": "example-game-assets", "prefix": "market", "region": "ap-southeast-1" }
]
```

将示例桶和区域替换为自己的配置。目录条目的路径相对于 `origins.json`。

```sh
npx --no-install game-update publish --from hotfix-demo/artifacts/opening/cdn-release --keys hotfix-demo/keys/trusted.json --origins origins.json
```

## 发布新内容或回滚

兼容的内容更新沿用作用域，增加 `sequence` 并写入新的制品目录。玩家在下次启动时检查，可复用已校验的对象。两地入口短暂不同时，仍按当前探针锁定的摘要获取清单和对象。

要恢复 `opening` 的内容，用原签名钥给这份归档签发高于当前线上版本的新序号，再发布两个源。假设线上序号为 2，回滚使用 3。

```sh
npx --no-install game-update rollback --from hotfix-demo/artifacts/opening/cdn-release --sequence 3 --out hotfix-demo/artifacts/revert-3
npx --no-install game-update publish --from hotfix-demo/artifacts/revert-3/cdn-release --keys hotfix-demo/keys/trusted.json --mirror hotfix-demo/origins/cn --mirror hotfix-demo/origins/global
```

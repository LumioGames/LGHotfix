# 将 LGHotfix 安装到游戏项目

接入代码、资源、配置和通用文件时，安装后按[五端业务包](docs/business.md)准备母包与测试制品。TypeScript 编译器用于发布机，客户端打包器只应静态引入所选宿主及运行时。Capacitor 项目由游戏安装版本匹配的 `@capacitor/core` 和 `@capacitor/filesystem`。

安装和运行发布命令使用 Node.js 22.13 或更高版本，以及随 Node 提供的 npm。目录内已包含可直接导入的 ESM 和 TypeScript 声明。

## 从插件目录制作安装包

在自己的开发机上仅需一份 `packaging/`。从它的上一级目录运行以下命令。

```sh
cd packaging
npm pack
```

npm 会在当前目录生成 `lumiogames-update-kit-0.2.0.tgz`，实际文件名以命令输出为准。将 tgz 放到游戏工程的 `vendor/` 目录，在有 `package.json` 的游戏根目录执行安装。

```sh
npm install ./vendor/lumiogames-update-kit-0.2.0.tgz
```

手头已有完整的 `packaging/` 时，也可以在游戏根目录直接从磁盘安装。将下面的路径换成该目录的实际绝对路径。`--install-links` 会把这个本地目录打包并安装到游戏的依赖中。

```sh
npm install --install-links /absolute/path/to/packaging
```

## 验证游戏工程

仍在游戏根目录执行。第一条命令应列出 `keygen`、`pack`、`publish` 和 `rollback`。第二条应输出 `function function`。

```sh
npx --no-install game-update --help
node --input-type=module -e "import { createHotfixClient } from '@lumiogames/update-kit/hotfix'; import { createWebHotfixHost } from '@lumiogames/update-kit/hotfix/browser'; console.log(typeof createHotfixClient, typeof createWebHotfixHost)"
```

安装后的说明位于 `node_modules/@lumiogames/update-kit/`。从一份游戏资源开始可以照着[制作首包](docs/deployment.md)和[接入网页](docs/web.md)操作。让 Agent 代为接入时，把[接入提示词](AGENTS.md)交给它。

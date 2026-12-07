# 更新插件交付验收

交付范围是独立 npm 插件、源码、平台依据和双地区部署方式。本游戏的生产入口、真实平台账号、国内外公网 CDN 和生产服务器不在本次验证环境。

基线 f07a1c388fd20e22a668199fa4842cf4b1be10f0，受审点 2b1fa22c38f271d3047fa62619211abb34f61ebb。使用 Node 26.14.0，命令都从此集成工作树执行。

本游戏素材的定量验收记录见 .spec/knowledge/features/update-kit.md。游戏 750 个 ID 去重为 749 个对象，两个本地源收到同一签名清单。小游戏程序回调用测试宿主，S3 验证使用官方 SDK 与本机 HTTP 条件写端点。

## npm --prefix Client/update-kit test

退出码 0。

~~~text
ℹ tests 80
ℹ suites 0
ℹ pass 80
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 6290.730292
~~~

## UPDATE_KIT_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' npm --prefix Client/update-kit run test:browser

退出码 0。

~~~text

Chromium OK：IndexedDB 跨进程保留新版，多标签页使用期间禁止清理，显式程序换版后存档保留，资源源站离线时仍可读。
~~~

## python3 .sdd/update-consumer.py

退出码 0。

~~~text
lumiogames-update-kit-0.1.0.tgz packaged, 44 entries
两个本地 HTTP 源均通过签名、文件字节与摘要核验。
设备下载了 4 个变动对象，共 1510 字节。原会话仍显示旧图和旧字幕。
断网重开磁盘缓存可使用新版。另一台设备拒绝损坏图片，在文件恢复后重新检查成功。
回滚清单序号为 3，设备复用已有素材，新增下载 0 字节。
网页识别程序构建变化并在显式激活后调用导航。微信与 Steam 的宿主策略已核对。
verify OK
Cold consumer OK: seven JS entry points, strict TypeScript declarations, CLI and end-to-end demo. Optional S3 SDK absent in the game.
~~~

## python3 .sdd/update-source.py

退出码 0。

~~~text
added 30 packages in 1s
Standalone source ZIP OK, lockfile, source, tests, platform research, clean npm ci and verify OK.
~~~

## node Client/update-kit/examples/verify.mjs

退出码 0。

~~~text
两个本地 HTTP 源均通过签名、文件字节与摘要核验。
设备下载了 4 个变动对象，共 1510 字节。原会话仍显示旧图和旧字幕。
断网重开磁盘缓存可使用新版。另一台设备拒绝损坏图片，在文件恢复后重新检查成功。
回滚清单序号为 3，设备复用已有素材，新增下载 0 字节。
网页识别程序构建变化并在显式激活后调用导航。微信与 Steam 的宿主策略已核对。
verify OK
~~~

## node .spec/tools/spec-lint.mjs

退出码 0。

~~~text
spec-lint: OK
~~~

## npm --prefix Client/app run check

退出码 0。

~~~text
> laoba-jianbing@1.0.0 check
> tsc --noEmit
~~~

## npm --prefix Client/app test

退出码 0。

~~~text
ℹ tests 783
ℹ suites 0
ℹ pass 783
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 28853.217333
~~~

## npm --prefix Client/desktop test

退出码 0。

~~~text
ℹ tests 65
ℹ suites 0
ℹ pass 65
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 276.914792
~~~

## node Tools/export-luau.mjs --check

退出码 0。

~~~text
export-config: OK → Client/app/src/config/config.ts、.spec/knowledge/features/platform-matrix.md 总表（22 成就，19 顾客，12 个打包目标，语言 zh-CN、en）
export-luau --check：OK（22 个文件一致）
~~~

## node Tools/make-roblox-fixtures.mjs --check

退出码 0。

~~~text
make-roblox-fixtures --check：text-ink OK（1 个文件，0.1 秒）
make-roblox-fixtures --check：OK（11 个种类、25 个文件一致，共 2.3 秒）
~~~

## node Tools/roblox-test.mjs --strict

退出码 0。

~~~text
ok 642 - voice-playback > 验收直达参数：只认 ?drama=brawl|chase|street|dog，默认（无参数）不变
# pass 642 fail 0 pending 0
~~~

## 最低版本与实际素材复核

Node 22.13.0 执行相同插件用例，80/80。

{"gameMp3":745,"legacyVoiceEntries":300,"logicalIds":750,"distinctObjects":749,"sourceBytes":7848318,"identicalSignedManifest":true,"verifiedObjectsOnBothOrigins":749}

## 完成修复后的复核

代码修复 433cd94，完整交回 c5d26b7。上述项目门槛全部复跑，网页 783/783，桌面 65/65，Roblox 642/642。两个 Node 版本均为 87/87。真实 Chrome 中的坏入口复现测试由失败转为成功。两份分发制品在干净目录验收，再逐文件核对与受测源码一致。最终源文件与安装包、易读文档及验收记录放在主游戏 Builds/update-kit/，功能保存在独立工作树。

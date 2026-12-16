---
name: platforms
description: 各发行渠道的更新发现、生效时机、官方资料与真机验收条件，接入宿主时查
metadata:
  type: doc
  status: 已交付
---

# 网页游戏在各渠道怎样发现并应用更新

授权后的运行时业务更新见[五端签名业务包](unified-business.md)与[行业及渠道依据](business-research.md)。母包发行路径、整版资源与已有分包接口保持兼容。

调研日期为 2026-12-06。下面把平台文档写明的能力、插件采用的默认方式和需要实际发行账号验证的条件分别列出。文档能证明接口的语义，只有在两个真实版本之间完成一次升级，才能证明某个渠道、账号和宿主版本的组合可用。

本项目的首发接入统一在启动时校验并选定资源，局内始终使用本次会话。Web 正常打开或刷新会创建新会话，小游戏以宿主实际启动的新程序包为准。[首发启动契约](rhi-vfs-hotfix.md)

## 先辨认正在运行的程序

相同的网页源码可以成为三种不同的交付物。自有网站的入口由浏览器导航取得。微信小游戏把源码编译成宿主执行的 `game.js`，小程序另有自己的应用代码包。Steam 桌面壳中的 HTML 和 JS 则是 Steam 安装文件的一部分。更新权限跟着交付物走。图片、声音、字模、视频和配表可以作为数据由已安装程序读取，新增的解释器、脚本、原生模块和 SDK 跟随程序的发行路径。

| 渠道 | 谁发现和取得新程序 | 何时生效 | 数据资源与接入条件 |
| --- | --- | --- | --- |
| 自有 HTTPS 网站 | 发布完整网页构建及小型构建号文件。页面可重新验证构建号，浏览器通过导航获取新入口及其引用的版本化文件 | 游戏保存成功并允许刷新时，或下次打开。旧标签页仍需能获取它引用的旧文件 | 自有双 CDN 可用。跨域读取需配置 CORS。使用 Service Worker 的站点还需处理等待激活和多标签页，首次接入可直接走 HTTP 缓存与 IndexedDB。[HTTP 缓存](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching) · [Service Worker 生命周期](https://developer.chrome.com/docs/workbox/service-worker-lifecycle/) |
| 微信小游戏 | 开发者上传、审核并发布版本。微信在冷启动检查，可能先开本地版本并异步下载。尽早取得 `wx.getUpdateManager()`，区分检查结果、包已就绪和失败 | 通常在后续冷启动进入新包。就绪后可在安全时机调用 `applyUpdate()` 重启 | 申请实际使用的 request 或 downloadFile 域名；按授权接口将字节写入用户文件目录。随包分包属于对应的代码包版本。[小游戏更新机制](https://developers.weixin.qq.com/minigame/dev/guide/runtime/update-mechanism.html) · [网络](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/network.html) · [文件系统](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/file-system.html) |
| 微信小程序及其 web-view | 小程序外壳使用小程序的 `wx.getUpdateManager()`。经业务域名配置的 H5 页面还有自己的导航和缓存，两个构建号分别归属外壳和页面 | 外壳在平台包就绪后重启；H5 只在页面被重新加载后进入其新构建 | 业务域名和原生网络接口域名分别配置。若实际产品是游戏，应核实小游戏类目及交付形态。网页嵌入能力本身不能证明渠道同意在线换游戏代码。[小程序更新机制](https://developers.weixin.qq.com/miniprogram/dev/framework/runtime/update-mechanism.html) · [web-view](https://developers.weixin.qq.com/miniprogram/dev/component/web-view.html) |
| 抖音小游戏 | 版本提审、发布后由宿主冷启动检查；`tt.getUpdateManager()` 通知有新版、已就绪或下载失败 | 下次冷启动，或就绪后显式 `applyUpdate()` | 正式环境校验证书和服务器域名白名单。开发工具的模拟更新可验界面流程，体验版到正式版的时序须在真机验证。[更新机制](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/framework/runtime/update-mechanism) · [网络要求](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/guide/basic-function/network) · [版本提审](https://developer.open-douyin.com/docs/resource/zh-CN/mini-game/guide/minigame/examineguide) |
| B 站小游戏 | B 站基础库列有业务包更新管理器 `bl.getUpdateManager`。用宿主实际提供的事件和方法检测能力 | 已就绪的包可以 `applyUpdate()`。基础库缺少必要接口时向游戏返回原因 | HTTPS 访问和文件下载受通讯域名约束。发布前在 Android、iOS 与目标基础库验证。[基础库记录](https://miniapp.bilibili.com/small-game-doc/open/sdk-update/) · [应用更新](https://miniapp.bilibili.com/small-game-doc/api/base/UpdateManager.applyUpdate) · [服务端域名](https://miniapp.bilibili.com/small-game-doc/guide/urlwhitelist/) |
| B 站 Toy | 创作者通过发布记录更新已上传的网页。Toy 与 B 站小游戏是两个容器 | 由 Toy 提供发布后的页面。旧会话何时换版、是否提供客户端换版事件待实测 | Toy 开发者 FAQ 明确可以引用外部资源，并给出视频经 CDN 加载的例子。跨域字节读取、缓存及作品可见范围仍需在真实容器验证。[Toy 开发者 FAQ](https://www.bilibili.com/opus/1241171666570051585) |
| TapTap 小游戏 | 平台接受指定格式的 ZIP，支持开发版本自测、提审与发布。`tap.getUpdateManager()` 有检查结果、就绪和失败回调 | 包已就绪后可显式调用 `applyUpdate()` 重启，当前包版本与可下载版本是两项不同的信息 | 官方 CDN 目前仅支持部分合作游戏，资格取决于账号。自建域名另核准，未取得资格时按包体交付。[版本提审](https://developer.taptap.cn/minigameapidoc/quick-start/guide/game-publish/version/) · [更新管理器](https://developer.taptap.cn/minigameapidoc/dev/api/base/update/UpdateManager/) · [CDN 部署](https://developer.taptap.cn/minigameapidoc/dev/dev-support/CDN/) |
| 小黑盒工坊 | 使用工坊发布及版本审核流程。规则允许依规接入远程脚本、动态配置和外部网络资源，动态内容同样接受审核约束 | 默认使用工坊发行的程序，客户端换版事件待实测 | 资源请求要匹配已获准的网络权限与域名。本插件不把通用资源读取器用来执行远程脚本。[上架规则](https://docs.xiaoheihe.cn/hb_sdk/guide/mini-program-publishing-rules) · [权限](https://docs.xiaoheihe.cn/hb_sdk/guide/permissions) |
| Lumio | 创作中心或作者接口上传新的网页 ZIP，按平台版本流程发布；入口与平台注入的启动脚本一起加载 | 使用平台给出的游戏启动入口。运行中的游戏能否获知新包尚待宿主验证 | 外部连接在 `lumio.json` 预先声明精确来源，资源类型、跨域读和运行时缓存应实际验证。[Lumio SDK](https://github.com/LumioGames/LumioSDK) · [创作中心](https://lumiogames.cn/studio) |
| CrazyGames | 托管版从开发者后台提交游戏更新。平台说明上线后还需等缓存刷新；外部 iframe 另依具体发行约定 | 托管页的新导航随平台缓存刷新。获准自托管的入口可在其许可范围内按网页方式发版 | 外部存储与 SDK 条件按已签的托管方式验收。用游戏名识别渠道不足以判断托管方式。[发行 FAQ](https://docs.crazygames.com/faq/) · [技术要求](https://docs.crazygames.com/requirements/technical/) |
| itch.io | HTML5 版在作品页的 iframe 加载上传的网页。作者也可用 butler 向固定渠道推新构建 | 玩家重新载入平台入口后取得相应构建。butler 的差量上传属于发布端 | 平台托管的 `index.html` 与相对文件随包交付；可访问的外部资源依实际 HTTPS、浏览器和 iframe 环境验证。[HTML5 指南](https://itch.io/docs/creators/html5) · [butler 发布](https://itch.io/docs/butler/pushing.html) |
| Newgrounds | 项目上传根目录含 index.html 的 HTML5 ZIP，预览后发布，由平台 iframe 打开 | 平台托管包重新加载。现有材料没有证明游戏内有原生版本通知 | 建议随包交付，额外 CDN 需验证外域、缓存和嵌入限制。[项目上传说明](https://www.newgrounds.com/wiki/help-information/content-submission/games-and-movies) |
| Steam | 发布者用 SteamPipe 上传 depot，先设到测试分支，验收后设为目标分支的生效构建。Steam 客户端调度分块增量下载 | 玩家在 Steam 替换安装文件后启动新程序。Steam 建议由客户端同时管理游戏及后续内容下载 | 程序、图片和声音一起进 depot。Electron 加载安装目录中的文件；无需在运行时给自有 CDN 或第二套桌面更新器开放权限。[更新最佳实践](https://partner.steamgames.com/doc/store/updates) · [SteamPipe 上传与分块](https://partner.steamgames.com/doc/sdk/uploading) |
| Roblox | 体验发布新的 place 版本；需上传的图片、音频使用 Roblox 资产编号并经过审核。Luau 工程可以消费同一发布流程导出的数据 | 已运行的服务器可能继续旧版，玩家随旧服自然结束或受控重启进入新版服务器 | JS 插件留在制作与构建侧。客户端素材走 Roblox 托管；独立的 Luau 运行时绑定应使用平台能力。[更新体验](https://create.roblox.com/docs/projects/update-experiences) · [资产与审核](https://create.roblox.com/docs/projects/assets) |
| 独立 iOS App Store 应用（`ios-app-store`） | 在原应用记录下创建更高版本，上传构建并提交 App Review。App Store 向用户提供已发布的更新 | 用户或系统安装后，下一次启动运行已安装的构建 | 插件将程序更新交给商店。图片、音频等内容经发行方确认符合审核条件后可启用资源通道。改变功能的可执行代码受 2.5.2 等条款限制。[App Store Connect 更新版本](https://developer.apple.com/help/app-store-connect/update-your-app/create-a-new-version/) · [App Review 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements) |
| 独立 Google Play 应用（`google-play`） | Play 向设备分发已发布的构建。原生壳可另接 Play Core 提供的应用内更新 | 由 Play 安装更新。原生壳选择灵活更新时可在游戏运行中下载，立即更新流程则由 Play 引导安装和重启 | 纹理、声音等可随 Play Asset Delivery 安装、稍后或按需下载。独立 CDN 的内容由发行方核准；此插件默认沿用宿主的安装流程。[应用内更新](https://developer.android.com/guide/playcore/in-app-updates) · [Play Asset Delivery](https://developer.android.com/guide/playcore/asset-delivery) · [Play 设备和网络政策](https://support.google.com/googleplay/android-developer/answer/16559646) |

目标按实际发行渠道选择。同一台 iPhone 上的微信小游戏使用 `wechat`，另行上架的独立应用使用 `ios-app-store`。Android 其他应用商店须按对应商店规则添加宿主适配。

## 有后台或设备时怎样验收

| 环境 | 实验 | 记录 |
| --- | --- | --- |
| 微信、抖音、TapTap 及 B 站小游戏 | 同一个测试账号安装 A，在相应测试通道发布 B。重开应用让宿主检查，看到就绪后才保存并重启。另用弱网让包下载失败。 | 宿主与基础库版本、三种回调实际顺序、重启前后构建号、存档是否可读，已有分包是否和新代码配套。 |
| 微信小程序的 web-view、网页门户 | 同时记录外壳与 H5 的构建号。替换一套资源，测新开、旧标签、宿主返回前台、第三方存储禁用。 | 域名授权、CORS、缓存头、实际 iframe 的持久化权限，是否支持安全重载。 |
| Steam、Roblox | Steam 用测试分支安装 A 再发布 B，在客户端确认下载与重启。Roblox 在测试体验同时观察保留的旧服和新加入者。 | Steam 构建号/下载量，或 Roblox place 版本/资产权限/旧服迁移；运行中存档是否完整。 |
| 独立 iOS、Google Play | 通过 TestFlight 或 Play 内部测试轨道安装前后两版。进入新构建后打开旧存档，并读取一次已缓存的旧资源。 | 程序构建号、安装来源、资源 ABI、存档结果，正式审核和分发另做记录。 |
| 双地区资源通道 | 在同一个已安装版本上换一张图、一段声音、字幕与字模。分别在两地读到同一签名版本；中途断网，再恢复、改坏文件、回滚。 | 每次实际下载的摘要/字节、旧会话的版本、新会话的版本和错误原因。 |

真机记录采用“渠道、账号权限、日期、设备、基础库、起止版本、资源/程序分别结果”的格式。没有账号、没有文档或接口缺失时，游戏仍可读取安装包中的基础内容，并向集成方返回具体状态。

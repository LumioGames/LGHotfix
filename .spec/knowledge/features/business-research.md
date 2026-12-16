---
name: business-research
description: 游戏热更解释器、Capacitor 根切换与渠道规则对照，选择执行方案或准备送审时查
metadata:
  type: doc
  status: 已交付
---

# 业务热更的执行机制与发行边界

资料核对日为 2026-12-16。结论覆盖本插件的受限业务包。没有将任何厂商的性能宣传转写成自己的实测值。规范会更新，审核看实际发行内容、账号和地区。

## 【解构与检索】

[现有内核](rhi-vfs-hotfix.md)已用 Ed25519 签名探针绑定一个不可变清单，清单再按长度与 SHA-256 绑定每份对象。已有下载去重、必需闭包、延迟分组、作用域 CAS 和启动会话。它缺少微信可用的受限指令执行入口、跨重启首帧确认、批量签发和原生根目录适配。[整版架构](architecture.md)里的小游戏存储和便携密码接口仍可复用。

[游戏接入案例](update-kit.md)已有分组、双语投影、点阵缺字检查及音频加载器。严格全键相等将新增文案和数组长度变化误判为不兼容。对接关键是拆开结构演进、业务不变量、授权和存档迁移。文件能下载、解释器能运行、审核允许上线需要分别举证。

## 【资产复用评估】

| 路径 | 业务代码怎样运行 | 能复用的设计与实际代价 |
| --- | --- | --- |
| [PuerTS](https://github.com/Tencent/puerts) | 将 Unity/C# 或 UE/C++ 的对象、函数和委托桥接给脚本。V8、QuickJS、Node.js、WebGL 等后端的能力和性能不同 | 适合已有引擎宿主。可借鉴类型化边界与减少跨界访问。WebGL 后端仍依赖宿主 JS 环境，不能由此推出可在微信加载任意远端 JS |
| [HybridCLR](https://www.hybridclr.cn/en/docs/intro) | 扩展 IL2CPP 为 AOT 与解释执行混合运行时，动态载入托管程序集。部分泛型需要[补充 AOT 元数据](https://www.hybridclr.cn/docs/basic/aotgeneric)或预实例化 | 可借鉴随包固化解释器、仅变业务和明确 ABI。不能把它简化成“WASM 天生能执行 DLL”。现有 TS 游戏缺少 Unity、IL2CPP、托管元数据和托管桥 |
| [xLua Hotfix](https://github.com/Tencent/xLua/blob/master/Assets/XLua/Doc/Hotfix_EN.md) | 构建期为候选 C# 方法注入转发点，LuaEnv 加载脚本并注册替换函数 | 可借鉴少量稳定入口与生命周期。要引入 Lua、生成绑定并在可注入位置付出成本，无法直接覆写打包后的 TS 模块 |
| [QuickJS](https://bellard.org/quickjs/quickjs.html) + [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten) | 把 JS 引擎编译进随包 WASM，设置内存、栈和中断限制，跨堆复制值、释放句柄 | 语言覆盖更广。官方指出字节码依赖具体引擎版本，执行前不做安全校验。需锁定编译器和 VM 构建、改造加载胶水、测试宿主能力、控制内存并拒绝未经信任输入。不能将正文改名为二进制后交给宿主求值 |
| [Wasmoon](https://github.com/ceifa/wasmoon) / Lua-WASM | WASM 内运行 Lua 5.4，由绑定向 JS 暴露受控值 | 需要 Lua 工具链、独立堆、库裁剪和桥接预算。[Lua 手册](https://www.lua.org/manual/5.4/manual.html#pdf-load)说明二进制块内部指令一致性并不自动受检，签名也不能替代运行时隔离 |
| [纯 JS AST 解释器](https://github.com/NeilFraser/JS-Interpreter) | 在 JS 中逐步解释受控 ECMAScript AST，可明确导入宿主 API | 支持更宽语言范围，但语法树、通用对象语义与单步调度增加帧成本。针对既有游戏核，采用[TypeScript 编译器 API](https://github.com/microsoft/TypeScript/wiki/Using-the-Compiler-API)在制作端解析，客户端仅处理有界指令和数值快照 |
| Capacitor 本地根 | [iOS 8.6.3](https://github.com/ionic-team/capacitor/blob/8.6.3/ios/Capacitor/Capacitor/CAPBridgeViewController.swift) 和 [Android 8.6.3](https://github.com/ionic-team/capacitor/blob/8.6.3/android/capacitor/src/main/java/com/getcapacitor/Bridge.java) 都可切本地路径并触发导航 | 路径切换本身没有验签和健康保证。iOS 恢复持久路径时会拼接特定目录。保留首包装载点，先验内容，再对不可变目录换根，用单独日志确认重载结果，避免持久化坏路径 |

### 微信技术事实

[微信小游戏 WASM 指南](https://developers.weixin.qq.com/minigame/dev/guide/performance/perf-webassembly.html)规定 WXWebAssembly.instantiate 的首参使用代码包内的路径。若采用 QuickJS-WASM，需把解释器本体与兼容 glue 随审核包发布，适配异步实例化、内存与导入，并验证不同基础库、Worker 和压缩格式。不能套用浏览器下载远程 WASM 后直接 instantiate 的假设。插件采用母包中的纯 JS 指令分派，连 WXWebAssembly 也无需提供。

[网络](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/network.html)和[文件系统](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/file-system.html)提供获取字节、保存在用户目录的能力。[官方接口声明](https://github.com/wechat-miniprogram/minigame-api-typings/blob/master/types/wx/lib.wx.api.d.ts)列有 request、文件操作和更新管理器。受限 VM 的指令流从已验签会话加载，不会改写代码包或按本地路径解析模块。脚本求值和本地模块加载在本项目的微信测试中均禁止。正式基础库差异以真机为准。[代码包更新机制](https://developers.weixin.qq.com/minigame/dev/guide/runtime/update-mechanism.html)仍负责母包。

## 【最终最优解】

按[决策 0016](../../decisions/0016-signed-business.md)共享一次源快照，分平台签名，并在[同一启动状态机](unified-business.md)中运行受限业务函数。验证时要在同一输入、同一配置下分别执行两份不同代码，再单独改变资源和配置。只改参数并观察数值变化不能证明发生代码更新。

性能边界设在帧级。壳预先把输入、计时和稳定资源句柄收集为数值，VM 执行一次 frame 并返回连续指令流。壳在本地展开绘制与音频命令，帧内无逐对象平台调用穿过 VM。禁止把网络、SDK、任意函数或路径映射进指令集。对高负载渲染应在真机采集帧耗时分位数、长帧、峰值内存和跨界次数。批量返回只能减少边界调用，不能保证设备永不掉帧。

## 发行判定

| 场景 | 处理 |
| --- | --- |
| 已审核功能内的图片、声音、字形、文案校正、已有活动时间、数值微调 | 在内容权利、域名、地区政策、隐私与年龄分级均满足的前提下可优先走数据通道。数据解释后如果实际开启了隐藏功能，同样需要按功能变化审查 |
| 游戏内缺陷修复、玩法、UI、活动的代码变化 | 自有 Web、获准自发行桌面可按权限启用。商店和小游戏须按实际变化评估并取得渠道授权，不能因属于同一游戏、没有 JIT 或使用解释器就认定免审。无许可时保留母包实现并走提审路径 |
| 更换游戏、隐藏审核后解锁、给审核与用户展示不同功能、绕过平台支付、下载原生二进制或扩大宿主权限 | 禁止使用本方案。平台支付由固定 SDK 处理，不提供通用网络桥、动态 SDK 调用或支付重定向命令 |

- **Apple** 的[开发者协议](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/)给解释型代码设置用途、安全和应用商店等约束。[审核指南 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements)另有限制，下载、安装或执行改变功能的代码存在明确风险。还应核对 2.3.1、[3.1.1](https://developer.apple.com/app-store/review/guidelines/#in-app-purchase)、4.3 与 4.7。4.7 有独立条件，不能直接用来豁免独立游戏。不得用马甲包或变相绕过 IAP。将代码修复视作需核准的代码变更。
- **微信** 的[小游戏运营规范入口](https://developers.weixin.qq.com/minigame/product/)中，2.5.19 要求送审版本与实际运营版本保持一致，禁止技术性规避审核。规范也约束安全、第三方平台协议和小游戏运营。没有从接口文档获得任意远端逻辑的发行许可。留存业务源、签名前后摘要、变更说明和回滚记录，按要求提供审核体验。没有明确许可时关闭远程字节码并随正式包发布变更。
- **Android** 的 [Google Play 设备与网络政策](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en)限制自行更新及外部 dex、JAR、so 等。仅有间接 Android API 访问的解释执行情形有条件适用，解释内容仍须符合全部政策。其他商店单独核准。
- **PC 与网页** 遵循 [Electron 安全清单](https://www.electronjs.org/docs/latest/tutorial/security)，主进程保管文件并隔离 renderer，禁用 Node 集成。自发行入口独立于 [Steam 更新机制](https://partner.steamgames.com/doc/store/updates)。Lumio 创作中心仍需核查托管来源白名单、CSP、SDK 和实际发行权限，见 [Lumio SDK](https://github.com/LumioGames/LumioSDK)。

本表给出工程发布条件。涉及具体商品、地区支付例外或特殊发行资质的结论，需要以实际生效条款与渠道回复确认。

### Task 6（wave 2）游戏统一入口与新引擎扩展

- Files：包内 `src/game-updates.js`、`test/game-updates.test.js`，并在相应前置卡已合入后更新包根 `src/index.js` 和 `types.d.ts`。
- Interfaces：`createGameUpdates({target,program?,assets?,approvedAssets?,adapter?})`，program 为除 target 以外的 ProgramOptions，assets 是延迟创建 AssetUpdates 的工厂。返回 `{program,assets}`。assets 为显式联合，`{status:'enabled',updates}` 或 `{status:'managed'|'approval-required'|'unconfigured'|'unsupported',reason}`。未批准、未知、商店管理的资源不创建工厂、不发网络请求。自定义新 target 可注入编译时 adapter `{assetDelivery:'cdn'|'opt-in'|'platform',createProgram:() => ProgramUpdates}`，已有平台的固定策略不可被该选项覆盖。
- 验收：两个不同游戏使用同一接口；新宿主无需修改包内代码；Steam/Roblox 即使传资源工厂也不实例化；未知目标有明确状态；仅批准且配置好的小游戏启用资源通道。程序状态与资源不可用可以各自独立返回。开发者声明随包安装，不能由远端清单开启新能力。

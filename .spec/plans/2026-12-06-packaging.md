---
status: in_progress
---

# 独立可安装的游戏插件目录

**模式** SDD。移动交付文件并梳理面向接入方的资料，运行时行为由现有回归覆盖。

**目标** 只取 `packaging/` 便能制作并安装 npm 插件。游戏开发者可以找到安装指南，Agent 可以取得接入提示，维护者在仓库外层运行示例和测试。

**约束** 保留包名 `@lumiogames/update-kit`、全部已有导入路径、`game-update` 命令和运行时行为。安装包能离开仓库独立使用。根目录为私有 npm workspace，维护过程、测试和示例留在外层。

### Task 1（wave 0）插件和维护工程的文件边界

**Files** 根目录 `package.json`、`package-lock.json`、`packaging/package.json`。将现有 `bin/`、`engine/`、`src/`、`types/`、`types.d.ts` 和 `tsconfig.hotfix.json` 整体搬入 `packaging/`。
**共享写入物** 两个包清单、根锁文件和工作区命令由主工作区负责。
**Interfaces** 根命令为 `npm run build`、`npm test`、`npm run test:browser`、`npm run example` 和 `npm run packaging`。独立目录能直接 `npm pack`。安装包带 README、INSTALL、AGENTS 三份入口和 `docs/`。
**复用与验收** 复用原来的模块、编译命令、类型和 CLI，npm 原生 workspace 提供本地包解析。确认运行时无文件内容变化，能以原公开名称导入。

### Task 2（wave 1）接入文档与 Agent 提示

**Files** 根 README、原 `docs/` 三个导航页、`packaging/{README,INSTALL,AGENTS}.md` 和 `packaging/docs/{web,whole-release,deployment}.md`。
**共享写入物** 无。
**Interfaces** 根 README 作为仓库导航。包内 README 供游戏开发者选入口。INSTALL 用复制的目录制作 tgz 再安装，并给出 CLI 和运行时导入检查。AGENTS 提供可复制给游戏项目 Agent 的中文接入任务。包内三份指南分别讲 Web format 2 热更、既有整版与宿主 API、发布及回滚。包内 Markdown 的本地链接只指向安装包中的文件。
**复用与验收** 搬迁原 README 的有效接入代码，保留格式与渠道边界。示例和维护指南在仓库外层。安装者只读安装包即可配置数据、安装 CLI、跟随最小 Web 接入路径。

### Task 3（wave 1）示例和测试迁到包外

**Files** 原 `test/` 与 `test-browser/`、新 `tests/`、`examples/`。公共脚本由 Task 1 负责。
**共享写入物** 无；整体浏览器与安装包验收由主工作区运行。
**Interfaces** Node 用例放 `tests/*.test.js`，浏览器驱动放 `tests/browser/`，实际 Vite 游戏样例放 `examples/web/`。保留 `examples/verify.mjs` 的直接运行和可导入调用。添加 `examples/README.md` 指明样例及运行方式。
**复用与验收** 复用现有断言，只更新路径及模块解析。新增独立制品的回归检查，校验分发白名单、公开入口、文档和包外开发文件隔离。三类验收均以真实插件和已有工具运行。

### Task 4（wave 1）维护导航与目录决定

**Files** 根 `AGENTS.md`、`CLAUDE.md`、`.spec/AGENTS.md`、`.spec/knowledge/`、`.spec/decisions/` 和既有证据中的链接。
**共享写入物** 无。当前计划的状态由主工作区负责。
**Interfaces** 区分仓库维护 Agent 和游戏接入 Agent。更新当前知识文档的旧目录、打包命令、导航顺序与示例链接。已完成计划与历史验收数据按原始环境保留。
**复用与验收** 沿用项目知识和决策约定，记录 LumioAgentSpec 的安装边界与本项目目录的对应关系。维护文档能找到当前包、示例、测试、构建和打包步骤，检查本地 Markdown 链接。

### Task 5（wave 2）独立运行 Web 接入示例

**Files** `examples/` 和 `tests/browser/hotfix.mjs`。根 `package.json` 中的 `example:web` 命令由主工作区负责。
**Interfaces** `npm run example:web` 使用本地临时签名制品打开可实际操作的示例站点。示例可单独启动。浏览器用例复用同一游戏源码与制作步骤，在测试侧注入错误和断言。
**复用与验收** 从原用例提取共用的制品制作与 Vite 构建，复用公开 CLI 和现有依赖。用浏览器访问回环站点，进入章节并加载配音；退出后释放临时服务。示例和测试文件全部位于插件交付目录之外。

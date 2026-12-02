# OpenCode Command Code Go Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Codex Cloud 实现可安装的 OpenCode v2 插件，使自己的 Command Code Go 登录可通过现有代理调用，并在终端侧栏查看额度和会话缓存。

**Architecture:** server 插件复用当前 `proxy.mjs` 的 Responses 转译，统一管理凭据、受管理的 loopback 代理、额度和登录 RPC；TUI 仅消费不含凭据的显示数据，并统计主机已加载的消息。核心转译器保持兼容。

**Tech Stack:** Node.js ESM、`node:test`、OpenCode v2.4.1、Bun、Solid/OpenTUI。

**Spec:** `docs/superpowers/specs/2026-12-02-opencode-commandcode-go-design.md`。该设计已获用户确认，用户要求方案写完后在云端实现。继续执行无需再次询问整体方案。

---

## 云端起点与约束

- 仓库：`https://github.com/beck917/commandcode-proxy.git`；设计分支：`codex/opencode-commandcode-go`。
- 从该分支继续，不在 `master` 实现；读取最新 `AGENTS.md`，保留任何已有改动。
- 本地调研基线 `972828a`，`npm test` 在允许 loopback 的环境下 146/146 通过。
- 本地尚未修改功能代码。不要假设设计中列出的文件已存在。
- 使用 Cloud Environment runtime 技能检查当前环境、仓库、网络和可用工具；真实 Key 不从本地复制到云端。
- 云端安装 Node.js 与 Bun，OpenCode 必须固定到 v2.4.1 进行兼容验证。先通过该版本的插件 API 或源码验证 native Responses 包、integration、session hooks、RPC 与 TUI 入口。无法验证的 API 不得靠推测实现。
- 测试只使用模拟 Key、模拟上游和临时 XDG 目录。不修改全局 OpenCode 配置，不消耗真实套餐。
- 禁止实现额度绕过、账号轮换或 Key 日志。Go 路由仍由上游正常鉴权和计费。

## Task 1: 统一凭据和安全浏览器登录

**Files:** 创建 `opencode/credentials.mjs`、`opencode/login.mjs`、`test/opencode-auth.test.mjs`。

**Interfaces:** `resolveCredential({ hostCredential, env, homeDir, readFile })` 返回 `{ key, source }` 或 `undefined`；`startBrowserLogin({ connectKey, timeoutMs, port })` 返回 `{ url, status, cancel }`。`status` 只返回 pending/success/failed/cancelled 和安全的消息。

- [ ] 首先编写凭据优先级测试并执行，观察功能不存在造成的失败。例如：

```js
test('host connection wins over both environment variables', async () => {
  const result = await resolveCredential({
    hostCredential: async () => ({ key: 'user_host_fixture', source: 'OpenCode' }),
    env: { COMMANDCODE_API_KEY: 'user_env_fixture', COMMAND_CODE_API_KEY: 'user_cli_fixture' },
    homeDir: '/nonexistent',
  });
  assert.equal(result.key, 'user_host_fixture');
});
```

- [ ] 覆盖两种环境变量冲突、官方 CLI 记录形状、损坏 JSON、未连接、空白 Key 和切换连接。
- [ ] 实现统一解析器。CLI 导入只在没有活动 OpenCode 连接时进行，导入后的来源明确记录，不写 Key 到显示数据。
- [ ] 用真正的 loopback HTTP callback 测试有效 state、错误 state、超大请求、重复回调、超时和取消；断言状态结果中没有 Key。
- [ ] 实现登录 callback，连接保存使用注入的 `connectKey`；所有结束路径清理 server 和 timer。
- [ ] 执行 `node --test test/opencode-auth.test.mjs`，预期全部通过且进程自行退出；提交 `feat(opencode): add shared credentials and browser login`。

## Task 2: 受管理代理进程与 Go 请求路径

**Files:** 修改 `proxy.mjs` 的配置加载、监听回调和受管理清理；创建 `opencode/proxy-process.mjs`、`test/opencode-proxy.test.mjs`。

**Interfaces:** `createProxyManager(options)` 提供 `ensureStarted()`、`close()`；前者返回实际 `baseURL`。子进程 IPC readiness 只包含消息类型与端口。

- [ ] 使用 `test/helpers.mjs` 的模拟上游编写失败测试：受管理进程监听 loopback 随机端口，请求 `/v1/responses` 后模拟上游只收到 `/alpha/generate`。
- [ ] 补充测试：仓库配置中的 Key/host/logFile 不流入插件管理模式；同一 manager 并发启动只产生一个子进程；启动失败、父进程断开和 close 均释放子进程；外部代理不被终止。
- [ ] 代理中仅添加 `CC_MANAGED_PLUGIN=1` 管理模式、IPC readiness 和 IPC disconnect 清理，保持单文件部署及普通 `npm start` 行为。
- [ ] 实现管理器：调用可配置 Node 可执行文件、指定监听地址和随机端口、验证 readiness、健康检查，设置启动超时与退出清理。
- [ ] 使用真实 Responses 流 fixture 断言工具调用、usage、`cached_tokens`、`cache_write_tokens`，并验证请求携带稳定 `x-session-id`。
- [ ] 执行 `node --test test/opencode-proxy.test.mjs` 以及 `npm test`，预期新测试和原有测试全部通过；提交 `feat(opencode): manage loopback proxy for Go requests`。

## Task 3: 真实额度、账号隔离和缓存显示

**Files:** 创建 `opencode/usage.mjs`、`opencode/presentation.mjs`、`test/opencode-usage.test.mjs`。

**Interfaces:** `createUsageService({ getCredential, baseURL, fetch, now })` 提供 `load({ force, signal })`；返回安全显示快照、逐项更新时间和错误状态。`sessionCache(messages, providerID)` 返回 `{ input, output, reasoning, read, write, hitRate, count }`。

- [ ] 先写模拟 billing 服务测试并执行：whoami 指定 org 后所有 billing 请求带同一 org；summary 使用订阅起始日期。
- [ ] 使用明确 fixture：有效 Go 订阅、5h `used=1/cap=3`、week `used=4/cap=6`、monthly remaining=8/spent=12。断言月度总额为 20，不能使用静态 Go 上限。
- [ ] 覆盖取消订阅、缺字段、非数值、401、部分超时、切换账号、组织改变、周期跨越、并发刷新合并。最后成功值只能在同账号、同组织、同周期保留，并显示过期。
- [ ] 实现 billing 解析与服务，绑定 Task 1 的统一凭据解析器。限时请求、取消和失败退避都必须有界。
- [ ] 编写并运行缓存口径测试，再实现统计。核心样例：

```js
const messages = [{
  id: 'fixture-message', type: 'assistant',
  model: { providerID: 'commandcode-proxy', id: 'fixture-model' },
  tokens: { input: 100, output: 20, reasoning: 5, cache: { read: 800, write: 100 } },
}];
assert.equal(sessionCache(messages, 'commandcode-proxy').hitRate, 0.8);
```

- [ ] 补充同 ID 更新、混合 provider、compaction、无输入、负数/NaN 测试；实现不可用显示、进度条、钱数和倒计时。
- [ ] 执行 `node --test test/opencode-usage.test.mjs`，预期全部通过；提交 `feat(opencode): add scoped quota and cache usage`。

## Task 4: OpenCode v2 server 插件与无凭据 RPC

**Files:** 创建 `server.mjs`、`opencode/plugin.mjs`、`opencode/models.mjs`、`opencode/protocol.mjs`、`test/opencode-plugin.test.mjs`；修改根 `package.json`。

**Interfaces:** 根 server 入口导出 `{ id: 'commandcode.proxy', setup(ctx) }`；provider ID `commandcode-proxy`，integration ID `commandcode`。RPC 方法包括额度读取、浏览器登录开始/状态/取消，输出均无凭据。

- [ ] 使用可记录注册和执行的主机契约 fixture 编写失败测试：注册 provider、models、integration、RPC 与 cleanup，导入 server 不启动监听。
- [ ] 实现 provider 注册，使用 Task 2 的实际地址及已验证的原生 Responses 包；不覆盖其他 Command Code provider 和用户默认模型。
- [ ] 注册 API Key/env 登录；没有主机连接时导入 CLI Key，之后以主机当前连接为准。模型请求与 Task 3 的额度查询使用相同解析器。
- [ ] 注册 session request hook，把 Task 1 解析的 Key 放入真正发出的 Authorization，并传稳定 session ID；辅助请求使用用途后缀。不能把 Key 放入 provider 可见配置或 RPC。
- [ ] 模型数据优先取当前主机 Command Code 目录和动态 `/v1/models`；网络失败保留可用模型。价格、缓存价格和限制缺失时不要制造静态事实。
- [ ] RPC 只暴露显示快照和登录状态，拒绝未知参数；Key 切换使旧快照失效。cleanup 取消未完成登录并关闭自己启动的代理。
- [ ] 执行 `node --test test/opencode-plugin.test.mjs`，断言所有显示数据、日志与 RPC 均不含 fixture Key；提交 `feat(opencode): register v2 provider and usage RPC`。

## Task 5: 响应式终端侧栏和命令

**Files:** 创建 `opencode/tui.tsx`、`scripts/build-opencode-tui.ts`、`test/opencode-panel.test.mjs`；修改 `package.json` 的构建及开发依赖。

**Interfaces:** TUI `setup(context)` 注册 `sidebar.content` 和 `app` slot；使用同一 Task 4 RPC 定义。命令为 `/commandcode-login` 与 `/commandcode-usage`。

- [ ] 先测试显示行：真实套餐、3 类额度、重置时间、旧数据提示、会话缓存标签，以及未连接/不可用分支。
- [ ] 实现 TUI 侧栏，仅为 `commandcode-proxy` 当前会话展示。统计输入取真实 v2 消息结构，并明确标记“已加载消息”。
- [ ] 在 `app` slot 内注册全局命令层，避免缺失 Keymap Provider。首次挂载、完成一轮、手动命令和限频定时器触发刷新；卸载清理订阅和计时器，取消请求。
- [ ] 登录命令展示或打开 server 返回的 URL，轮询安全状态；失败给出 `/connect` API Key 备用方法。远程 callback 不可达时不声称能自动完成。
- [ ] 用 `@opentui/solid/bun-plugin` 构建，保留 `solid-js` 和 `@opentui/*` external；根包导出 `./tui`。
- [ ] 执行 `node --test test/opencode-panel.test.mjs`、`npm run build:opencode`，预期显示测试通过、bundle 成功生成；提交 `feat(opencode): show quota and cache in sidebar`。

## Task 6: 云端真实主机验证、交付文档和审查

**Files:** 创建 `scripts/test-opencode-host.mjs`、`examples/opencode.json`；更新 `README.md`、`README_zh.md` 和 `.github/workflows/test.yml`，为新脚本设置显式的测试命令。

- [ ] 创建临时目录，配置独立的 XDG data/state/cache/config；启动 OpenCode v2.4.1，以本地插件目录、模拟 Key 和模拟上游运行。
- [ ] 等待插件 activation 完成，再通过主机 API 检查 provider、integration、模型与 RPC。保留完整测试日志，但移除模拟 Key 以外任何偶然敏感数据。
- [ ] 运行一轮完整流式模型调用并确认命中模拟 `/alpha/generate`，包括工具消息和缓存 usage 进入主机 token 统计；设置有界超时，失败时定位具体阶段。
- [ ] 使用终端/桌面能力或主机 TUI 测试验证 bundle 加载、刷新和卸载。若当前 Cloud 无可用桌面工具，执行可重复的主机/渲染检查并明确说明未目视验证；不能把静态字符串测试当作 TUI 实测。
- [ ] 配置样例使用 v2 `plugins` 数组和目录路径，不含真实 Key。文档包含 Node/Bun 前提、构建、本地安装、`/connect`、`/commandcode-login`、模型选择、侧栏、缓存口径、远程回调及卸载。
- [ ] 执行 `npm test`、`npm run build:opencode`、真实主机验证脚本、`npm pack --dry-run` 和 `git diff --check`；逐一检查输出。打包清单必须包含 server、TUI bundle、代理与所有必要模块。
- [ ] 使用 requesting-code-review 技能进行一次独立的整分支代码审查；对重要发现先添加复现测试再修复，重新执行受影响测试和全套回归。
- [ ] 提交实现和测试，交付开发分支、安装命令、验证结果和已知限制。未经真实 Go 账号验证，不声称已经在真实账号上成功登录或调用；不替用户购买套餐或发布 npm 包。

## Review Focus

逐项检查：主机凭据与额度账号一致；组织和周期缓存隔离；刷新并发、取消与卸载；Node 子进程在 Bun/OpenCode 宿主中的启动；子进程提前退出与 IPC 断开；callback state 与一次性消费；Key 是否泄露到 RPC、日志或配置；OpenCode v2.4.1 实际 API；缓存读写口径；旧数据是否被误标为实时；打包后的路径和运行时依赖；多窗口与多个插件实例的生命周期。

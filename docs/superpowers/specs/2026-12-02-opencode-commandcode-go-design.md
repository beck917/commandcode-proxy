# OpenCode Command Code Go 插件设计

日期：2026-12-02（Asia/Shanghai）

## 目标与已确认范围

用户已确认：以当前本机 OpenCode v2.4.1 为目标，复用本仓库的代理，在 OpenCode 中使用自己的 Command Code Go 账号，并展示实际套餐额度和会话缓存使用情况。实现与后续验证按用户要求在 Codex Cloud 继续；本地本轮只完成调研、设计和实现计划。

第一版交付：

- 一个可通过本地目录加载、可打包的 OpenCode v2 插件，含 server 和 TUI 两个入口。
- 复用已有 OpenCode Command Code 凭据、Command Code CLI 登录、环境变量；提供 API Key 和浏览器登录入口。
- 模型请求走本仓库代理的 `/v1/responses`，由代理转译至 `/alpha/generate`。
- 侧栏显示账号凭据来源、真实套餐、5 小时/周/月额度、重置时间、额外余额、账号调用汇总，以及会话缓存读取、写入和命中率。
- 安装、连接、排错和云端测试说明，以及不使用真实账号的自动化测试。

不包含 OpenCode v1 兼容、OpenCode Desktop 的独立 GUI 标签页、套餐购买、额度修改、多账号轮换和 npm 发布。终端侧栏样式参考用户提供的截图。

## 已验证的项目事实

- 源仓库：`git@github.com:beck917/commandcode-proxy.git`。
- 调研基线提交：`972828a`，远端默认分支为 `master`。
- 本机已安装 OpenCode v2.4.1。
- 仓库以 Node.js ESM 实现，当前没有外部运行时依赖。
- `proxy.mjs` 已实现 Chat Completions、Anthropic Messages 和 Responses 三类接口、流式响应、工具调用和缓存用量字段。
- 代理只接收每次请求携带的账号 Key，不需要把 Key 写进配置文件。
- 本地基础测试在允许 loopback 监听的环境下执行：`npm test`，146 通过、0 失败。受限沙箱中的 `listen EPERM` 是执行环境限制。
- 参考插件为 `rashidrazak/opencode-cmd-provider`，调研版本为 2.4.2。其代码说明 Go 账号需要 legacy `/alpha/generate` 通道；这需要云端用模拟上游验证路由，并最终由真实 Go 账号验证服务端接受情况。

## 方案选择

选用“新增插件，复用现有代理”。这能保留仓库已有的协议适配和回归测试，并把登录及界面逻辑隔离出来。

另两个选择：直接安装参考插件可以少写代码，但没有集成用户指定的代理；重写 provider 转译则会重复现有的工具、图片、流式和缓存处理。本方案不复制整套参考插件。

## 组件与边界

| 文件或目录 | 职责 |
| --- | --- |
| `server.mjs` | OpenCode server 插件入口，导出 `{ id, setup }` |
| `opencode/plugin.mjs` | 注册 provider、integration、会话请求钩子和显示数据 RPC |
| `opencode/credentials.mjs` | 统一解析主机连接、环境变量和 CLI 文件凭据 |
| `opencode/login.mjs` | 浏览器登录的 loopback callback、state 校验、超时与清理 |
| `opencode/proxy-process.mjs` | 启动、复用、健康检查和停止插件拥有的代理进程 |
| `opencode/usage.mjs` | 按账号/组织查询和解析 billing/usage，管理最后成功数据 |
| `opencode/models.mjs` | 模型元信息和 provider 配置的转换 |
| `opencode/protocol.mjs` | server/TUI 共用的无凭据 RPC 定义 |
| `opencode/presentation.mjs` | 缓存统计及显示行、进度条、数字和时间格式 |
| `opencode/tui.tsx` | Solid/OpenTUI 侧栏、刷新和登录命令 |
| `scripts/build-opencode-tui.ts` | 使用 Solid transform 构建可加载的 TUI bundle |
| `test/opencode-*.test.mjs` | 凭据、登录、额度、缓存、代理生命周期和插件契约验证 |
| `scripts/test-opencode-host.mjs` | 临时项目中的真实 OpenCode v2 加载验证 |

优先使用 OpenCode 原生兼容协议包 `@opencode/ai/providers/openai-compatible/responses`，不再实现一套语言模型 SDK。实施前须在云端固定的 2.4.1 主机上确认该包与钩子契约；若不满足，记录具体证据并采用同版本提供的兼容协议包，保留相同的代理路由和验收要求。

插件 provider ID 使用 `commandcode-proxy`，显示名 `Command Code (Go Proxy)`；integration ID 复用 `commandcode`，与已有 Command Code 登录保持一致，并避免覆盖参考插件拥有的 provider。

## 请求与代理生命周期

默认由 server 插件启动一个私有的代理子进程，监听 `127.0.0.1` 和内核分配的端口。不在启动参数、日志或 readiness 消息中传 Key。Node 可执行文件允许通过插件选项显式指定。

代理在插件管理模式下不读取仓库 `config.json` 中的 Key、监听地址和日志文件；独立 `npm start` 的行为保持兼容。只增加必要的管理模式、IPC readiness 和父进程断开清理能力，不重构原有转译器。

子进程 readiness 通过 IPC 返回实际端口，启动超时、提前退出和启动失败必须释放进程。卸载插件关闭它拥有的代理；显式配置的外部代理不由插件停止。进程意外退出后，下一次使用应重新启动并重新解析 provider，或者返回明确的重载提示，不能继续无声地访问失效端口。

模型请求的 `x-session-id` 使用真实 OpenCode session ID；标题生成等辅助请求另加用途后缀，避免破坏主对话的缓存身份。API Key 由统一凭据解析器按请求提供。

外部代理地址是显式高级选项：默认仅允许 loopback HTTP 或 HTTPS，拒绝带用户名/密码的 URL。远程 HTTPS 地址由用户自行配置，文档说明模型请求和账号 Key 将发到该地址。额度读取默认仍使用 Command Code 官方 API，测试通过依赖注入替换地址。

## 登录与凭据一致性

所有模型请求和额度查询调用同一个解析器，优先级为：

1. OpenCode `integration.connection.active("commandcode")` 当前连接与解析后的 Key。
2. `COMMANDCODE_API_KEY`，随后为官方 CLI 的 `COMMAND_CODE_API_KEY`。
3. `~/.commandcode/auth.json` 中的 Command Code 记录。

支持 CLI 文件常见形状：`apiKey`、`commandcode` 字符串、`commandcode` 或 `command-code` 对象中的 `key`/`access`。不扫描其他产品的凭据文件。文件损坏时显示未连接提示，不记录原始内容。

第一版通过 `/connect` 提供 API Key 方法和环境变量方法。已有 CLI 登录在插件激活时可导入 OpenCode 主机连接；界面必须标明导入来源。导入后是 OpenCode 保存的独立连接，CLI 退出登录不会自动删除 OpenCode 凭据；后续切换以 OpenCode 当前连接为准。

浏览器入口为 `/commandcode-login`：server 创建 callback 和随机 state，返回登录 URL；用户在浏览器完成官方登录后，server 校验 state，调用 `integration.connect.key` 保存 Key。它是 API Key 交接，不注册成需要 refresh token 的 OAuth 方法。TUI 只获得 URL、进度和成功/失败信息，永不获得 Key。

callback 仅监听 loopback，限制请求体大小、方法和来源；state 不匹配、重复 callback、请求超时与取消都关闭监听。有效流程最长五分钟，插件卸载时取消所有未完成登录。远程 OpenCode 的浏览器 callback 需要端口转发，无法转发时使用 `/connect` 手工 Key；不得声称云主机的 localhost 可直接从用户浏览器访问。

## 真实额度与失败处理

接口依据参考插件和 CLI 协议：

- `/alpha/whoami?limits=1`：确认组织。
- `/alpha/billing/subscriptions?orgId=...`：有效套餐和周期起止。
- `/alpha/billing/credits?orgId=...`：滚动额度、余额与额外余额。
- `/alpha/usage/summary?orgId=...&since=...`：当前周期的请求、token、费用和 monthly 已用额。

先确认组织再查询 scoped billing；不能在组织确认失败时把个人额度当作团队额度。有效订阅状态参照上游的实际状态字段，取消或到期不能继续显示旧套餐为有效。

5 小时和周额度优先使用实时 `used/cap/resetAt`。月度总额只在数据可推导时显示：`remaining monthlyCredits + spent totalMonthlyCredits`，并显示与 summary 一致的周期。缺失字段显示不可用，不硬编码 Go 的价格、赠送额度或模型权限，也不把缺失数值展示成 0。

账号切换清空上一账号缓存，组织改变也清空旧组织数据。缓存内部身份由不可逆摘要区分，RPC 不返回摘要或 Key。每个数据项保留成功刷新时间；失败时只保留同账号、同组织、同周期的旧值并明确标为过期。周期滚动后不得混合旧 summary 与新 credits 推算月度上限。

刷新发生在侧栏首次显示、当前会话完成一轮、手动 `/commandcode-usage` 和限频的定时刷新；合并并发刷新，不为每个 token 发起 billing 查询。请求超时有界，卸载或侧栏关闭可取消；失败退避，不影响模型回复。

## 侧栏与缓存口径

以用户截图的布局为参考：Command Code 标题、连接来源、套餐、额度进度条、周期汇总、Cache 段和更新时间。允许使用 OpenCode 当前主题的正常/警告/错误颜色。

缓存来自 OpenCode 已持久化的 assistant/compaction 消息 `tokens`：`input` 是非缓存输入，`cache.read` 与 `cache.write` 为独立部分。

`缓存命中率 = cache.read / (input + cache.read + cache.write)`。

只统计 `commandcode-proxy` 的消息，按消息 ID 去重，忽略非数值与负数，分母为 0 时显示不可用。输入、输出和 reasoning 分开显示，写入不算命中。第一版明确标注“会话缓存（已加载消息）”，不能把当前 TUI 缓存中的消息当作账号全历史；消息更新应替换统计而不是重复累加。

在 Responses usage 路径验证 `cached_tokens` 和 `cache_write_tokens` 正确进入 OpenCode 统计，防止重复计算输入。额度是账号级、缓存是会话级，两者分别标注。

## 打包与安装

保留根包名和 `npm start`，增加 OpenCode `./server` 与 `./tui` 入口，根插件入口指向 server；不让 OpenCode 导入模块时直接运行独立代理。

server 代码保持 Node 内置模块运行时依赖。TUI 开发依赖单独声明，构建时使用 `@opentui/solid/bun-plugin` 保留响应式，Solid 与 OpenTUI 标记 external 以复用主机实例。

本地目录安装示例使用 OpenCode v2 的 `plugins` 字段和目录路径；不能使用 v1 的 `plugin` 字段或单文件配置。附带安装配置样例，但测试和开发不修改用户全局 OpenCode 配置、不读取真实 Key。

## 验收

1. 原有 146 项代理测试保持通过。
2. 使用模拟上游，从插件请求到 `/alpha/generate` 的完整流式路径成功，含工具调用、稳定 session ID 和取消。
3. 统一凭据优先级、Key 切换、无凭据、损坏 CLI 文件均有覆盖；Key 不出现在 RPC、日志和仓库。
4. 浏览器登录覆盖有效 state、错误 state、超时、重复回调、取消和监听清理。
5. 额度覆盖组织、有效/取消订阅、实时 Go 额度、部分失败、账户切换和周期切换。
6. 缓存统计覆盖读写分离、0 输入、重复消息、消息更新、混合 provider 和真实 v2 消息形状。
7. 用隔离配置目录运行实际 OpenCode v2.4.1，等待插件激活后检查 provider、模型、integration、RPC 和 TUI 加载；保存命令和输出摘要。运行完整对话测试有界超时，不能因参考仓库有跳过而直接跳过本项目。
8. 构建可打包产物，核对打包清单、中文安装文档和最小配置。
9. 云端不使用用户真实 Go Key。最终说明自动化测试的覆盖范围；真实登录/余额和 Go 服务端接受情况需要用户在本机安装后验证，未经验证不宣称已经实测。

## 资料

- [参考插件](https://github.com/rashidrazak/opencode-cmd-provider)，仅参考已核对的接口和契约；若复用代码，保留 MIT 归属。
- [OpenCode v2 插件配置](https://opencode.ai/docs/plugins/)。
- [OpenCode server 插件](https://opencode.ai/docs/build/plugins/server/)。
- [OpenCode TUI 插件](https://opencode.ai/docs/build/plugins/cli/)。

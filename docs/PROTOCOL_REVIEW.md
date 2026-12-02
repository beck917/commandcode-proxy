# Issues #21 和 #63 协议核对

## #21 字段

issue #21 由 xelr233 按 `command-code@1.53.0` 核对。本轮静态检查 npm 上的 `command-code@1.53.1`，入口为包内 `dist/cli.mjs` 第 2 行（打包单行，以下函数名可直接搜索）。线格式由本地 mock 上游核验。

| 字段 | CLI 源码 | 代理行为 |
| --- | --- | --- |
| User-Agent 与 x-co-flag | `buildCommandAuthHeaders` 使用常量 `wy = "cli"`，其请求头表 `Sy` 无 `x-co-flag`。`recordCliFingerprint` 也默认使用该 UA。 | 基线已将生成及初始化请求的 UA 设为 `cli`，生成不发 `x-co-flag`。 |
| x-session-id / threadId | `createModelClient` / `buildCommandAuthHeaders` 与 `toWireThreadId`。后者用 `Se.uuid().safeParse` 过滤 thread ID。 | 基线已使 UUID 会话的两处值相同，本轮使 UUID 校验与 CLI 的 Zod UUID 规则一致，其他会话键只出现在头中。本轮补齐转换路径的缓存键。 |
| memory / taste / skills | `createModelClient` 构造三项字面 `null`。 | 基线三项均为 `null`。 |
| mode / promptCache | `createModelClient` 从调用参数读取两项。未赋值的字段在 JSON 序列化时省略。 | 基线使用可配置的 mode，默认 agent。没有已验证的通用 promptCache 值，继续省略。 |
| environment / structure | `buildServerConfig` 用平台词。`readStructure` 读取工作目录的一层，过滤隐藏项和已知目录、排序，并追加作用域标签。 | 基线使用平台词。`structure: []` 是代理的隐私选择，避免上传部署项目的目录和 Git 信息。 |
| x-taste-learning | `buildCommandAuthHeaders` 序列化 `tasteLearningEnabled`。`isTasteLearningEnabled` 读取有效用户/项目设置。 | 基线默认关闭。代理没有读取本机 CLI 设置。 |
| telemetry | `isTelemetryEnabled` 检查 `DO_NOT_TRACK=1/true` 和 `telemetry: false`。`recordCliFingerprint` 与 `trackLifecycleEvent` 都检查它。 | 本轮支持这两个 opt-out，停止两类上报并继续处理生成。默认初始化节奏沿用代理配置。 |
| cache_control | `toWireSystem` 在有缓存标记的 system section 写入 `cache_control: {type:"ephemeral"}`。 | 保留各入口已有的文本断点，并补齐 Responses 文本块转换。客户端提供缓存键且真实 system 非空、没有显式断点时，沿用 Chat 的 system 尾块默认断点。 |

## #63 缓存身份与用量

三个入口共用会话优先级 `x-session-id`、`x-claude-code-session-id`、`session_id`、`prompt_cache_key`，最后按账号、模型、system 和初始连续用户文本派生。会话提示保留至少 8 字符的既有规则。body 缓存键含非法请求头字符或超过 1024 字符时走原有兜底。相同前缀无法区分两次独立开启的对话时，调用方可传不同的显式会话 ID。显式值原样传递，仍使用各请求的账号鉴权。

本轮修复 Responses 和 Messages 转换丢失 `prompt_cache_key` 的问题，保留 Responses 文本块上的 `cache_control`，并保留 Messages 中带断点的空文本 system 块。Mock 验证同一会话多轮稳定、派生会话之间的隔离，以及流式与非流式的上游缓存统计。Chat 返回缓存读取计数，Responses 和 Messages 分别按各自格式返回读写计数。测试固定上游仅在 `inputTokenDetails.cacheReadTokens` 返回 113，并验证下游仍收到 113。读取值优先采用 CLI 使用的嵌套字段，兼容旧的 `cachedInputTokens` 别名。

#63 最后一条评论报告某些模型反复只命中 113 token，实际服务端缓存决策仍待真实环境验证。报告中的节点与分片解释是推测。这里的测试使用模拟上游验证代理线格式与用量映射，无法度量 Go 账号或模型的真实命中率。

- [Issue #21](https://github.com/MAXeaglet/commandcode-proxy/issues/21)
- [Issue #63](https://github.com/MAXeaglet/commandcode-proxy/issues/63)
- [Command Code CLI 1.53.1](https://www.npmjs.com/package/command-code/v/1.53.1)

既有派生格式仍用于前缀哈希以保留已生成的身份。不同结构若串行化为同一段 NUL 分隔文本会共享兜底值，建议此类请求传明确会话 ID。现有 Messages 在上游响应头到达之前取消请求的行为也仍有局限。

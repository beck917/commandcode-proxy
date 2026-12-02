# Issues 21 / 63 修复与 fork 审查

用户要求在新分支修复两个 issue，筛选 xelr233 的有价值修改，在云端实现，并在完成后提交代码。

目标仓库：https://github.com/beck917/commandcode-proxy

目标分支：`codex/proxy-issues-21-63`，从 `origin/master` 创建。

## 已确认事实

- 基线提交为 `972828aff37f07c9cb12959bc6a1f4d44aaa005a`。
- 2026-12-02 拉取的 `xelr233/master` 与目标仓库 `origin/master` 完全相同；cherry-pick 比较和三点 diff 都为空。不得把已有修改再次移植，或声称移植了不存在的差异。实施时重新检查最新分支。
- 原有代理测试在允许 loopback 监听的环境中为 146/146 通过。
- #63 已关闭，但最后评论称升级后部分模型仍存在只命中 113 token 的情况。评论者对上游节点的解释只是推测，不能作为本项目已验证的结论。
- #63 同时指出 Responses 的 prompt_cache_key 可能在转换时丢失。须检查源代码并用测试验证，不能直接把评论当作已证明的根因。
- #21 是协议字段、来源和置信度的核对报告，部分修正已经进入当前基线。应逐项列出已有修正和剩余问题。

## 必须实现和验证的行为

1. 逐层检查三个入口（Chat Completions、Responses、Anthropic Messages）的显式 session header、prompt_cache_key、UUID threadId 和 cache_control 传播。
2. 同一会话多轮保持稳定身份，不同账号和不同会话正确隔离；显式调用方身份与派生兜底的优先级清晰。
3. 修复可复现的字段丢失或协议不一致，真实缓存 usage 原样传达，不能伪造命中数或通过隐式重试提高命中率。
4. 核对 #21 所列 UA、x-co-flag、UUID threadId、memory/taste/skills、mode/promptCache、environment、structure、taste-learning 和 telemetry opt-out。只修复有证据且尚未解决的差异，避免无关重构或新增设备身份伪造。
5. 引用官方 CLI 时记录确切 npm 包版本、函数和字段出处；区分源码事实、mock 测试和真实服务端未知行为，不只更新版本号。
6. 保留单文件代理、零额外运行时依赖、Node 18+ 和原有接口兼容性。

## 完成条件

- 每个新修复先有可失败的回归测试，再实现修复，最后运行完整 `npm test`。
- 通过模拟上游检查三个入口的请求线格式及缓存统计；不用真实账号或套餐。
- 记录 fork 检查清单、移植来源、已有修正和不采纳原因，保留作者归属。
- 文档说明代理修复能保证什么，以及上游缓存率仍需真实环境验证的部分。
- 完成代码审查，commit 并 push 到 `codex/proxy-issues-21-63`，不合并默认分支或发布版本。
- 推送失败时保存完整 patch（包含新增文件），报告实际错误和产物位置。

## 来源

- https://github.com/MAXeaglet/commandcode-proxy/issues/63 （含全部评论）
- https://github.com/MAXeaglet/commandcode-proxy/issues/21
- https://github.com/xelr233/commandcode-proxy

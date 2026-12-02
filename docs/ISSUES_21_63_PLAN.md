# Issues 21 / 63 云端实施计划

**Spec:** `docs/ISSUES_21_63_SPEC.md`

## 1. 检查环境和基线

- [ ] 读取当前 checkout 的 AGENTS.md，保留已有工作。
- [ ] 拉取目标仓库并使用 `codex/proxy-issues-21-63` 分支；不要修改承载环境中的其他项目。
- [ ] 记录 HEAD；重新 fetch xelr233 的公开分支，比较共同祖先、独有提交和文件差异。
- [ ] 完整读取两个 issue 及评论，运行 `npm test` 记录基线。

## 2. 复现缓存身份传播

- [ ] 阅读 `proxy.mjs` 中 session 推导、各协议转换和上游请求组装；参考 `test/helpers.mjs`。
- [ ] 在 `test/cache-session-propagation.test.mjs` 添加三个入口的 mock 端到端测试。覆盖显式 session header、UUID/非 UUID prompt_cache_key、无标识兜底、多轮、账号隔离及 cache_control。
- [ ] 先运行新测试，记录真正失败的场景；对已通过项保留证据，不制造修改。
- [ ] 对证实的遗漏做最小修复，再运行该文件测试，检查实际发往 `/alpha/generate` 的请求。
- [ ] 验证流式/非流式 usage 的 cached tokens 与上游完全一致，不因路由修复而改写缓存计数。

## 3. 核对协议字段

- [ ] 按 spec 的 #21 字段列表逐项审查现有代码与测试。
- [ ] 必要时下载官方 npm 包做本地静态核对，记录精确版本、函数及片段位置。
- [ ] 在 `test/protocol-alignment.test.mjs` 给尚存差异添加失败测试，再实施修复；兼容既有配置和默认行为。
- [ ] 在 `docs/PROTOCOL_REVIEW.md` 记录“已符合/本轮修复/尚无服务端证据”的字段表。

## 4. 筛选 fork 修改

- [ ] 在 `docs/FORK_REVIEW.md` 记录本地已确认的相同 HEAD，并列出云端重新检查的结果。
- [ ] 若出现未包含的提交，逐项说明价值、依赖和风险，优先保留原作者的提交归属。
- [ ] 只采纳与本次修复相关且测试通过的修改；没有有效差异时如实记录“不需要额外移植”。

## 5. 验证和提交

- [ ] 执行两个新增测试文件、完整 `npm test` 和 `git diff --check`，记录实际计数。
- [ ] 审查 session 优先级、跨协议一致性、身份隔离、超时和取消、缓存读写口径、配置兼容及密钥日志。
- [ ] 如有重要审查发现，先写复现测试，再修复并重跑全套。
- [ ] commit 并 push 到目标分支。交付 SHA、改动/移植清单、测试证据和仍需真实上游验证的限制。

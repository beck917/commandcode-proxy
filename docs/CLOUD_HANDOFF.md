# 云端接续说明

本地已经完成仓库拉取、OpenCode 版本核对、参考插件调研、获用户确认的设计及实现计划。尚未开始功能实现。

仓库：`https://github.com/beck917/commandcode-proxy.git`

开发分支：`codex/opencode-commandcode-go`

请在 Codex Cloud 的可运行环境中使用以下提示词继续：

```text
请在云端实现 Command Code Go 的 OpenCode v2 插件。

拉取 https://github.com/beck917/commandcode-proxy.git 的
codex/opencode-commandcode-go 分支，先检查已有文件和 AGENTS.md，保留已有改动。

用户已经确认设计，请完整读取并按以下文件继续，不要重新开始需求确认：
docs/superpowers/specs/2026-12-02-opencode-commandcode-go-design.md
docs/superpowers/plans/2026-12-02-opencode-commandcode-go.md

实现目标：复用现有 proxy.mjs 的 /alpha/generate 路由；在 OpenCode v2.4.1
里复用 Command Code CLI/主机登录、支持 API Key 与浏览器登录；终端侧栏显示
实际 Go 套餐、5 小时/周/月额度、重置时间以及会话缓存读写和命中率。

在云端编码、构建和测试，使用模拟账号与模拟上游，不读取或要求用户提供真实
Key。不要修改全局 OpenCode 配置。原仓库基线 npm test 为 146/146 通过。
完成测试驱动实现、实际 OpenCode v2 主机加载验证和一次代码审查。交付代码、
安装步骤、验证证据与尚需真实账号验证的范围。不发布 npm、不合并 master。
```

请以 Cloud 提交后实际返回的任务 ID 和状态确认任务已经启动。这份说明本身只是接续材料。云端任务开始后应自行核对执行环境、目标仓库和开发分支；若借用绑定其他项目的环境，应另行克隆本仓库，不在其他项目中实现。

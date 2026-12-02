# 在新的 commandcode-proxy 云环境接续

用户已确认云端实现并要求完成后提交代码。两个任务使用独立开发分支。

## OpenCode 插件

切换到 `codex/opencode-commandcode-go`，完整读取：

- `docs/superpowers/specs/2026-12-02-opencode-commandcode-go-design.md`
- `docs/superpowers/plans/2026-12-02-opencode-commandcode-go.md`

该分支的设计文档提交为 `9d160bb`。按计划完成 OpenCode v2.4.1 的 Command Code Go 登录、代理路由、额度和缓存侧栏。

## Issues 21 / 63 与 fork 审查

切换到 `codex/proxy-issues-21-63`，完整读取：

- `docs/ISSUES_21_63_SPEC.md`
- `docs/ISSUES_21_63_PLAN.md`

复现并修复目标仓库尚存的问题；xelr233/master 在调研时与基线相同，需要重新核对，不能虚构未移植修改。#63 的服务端缓存限制与代理可修复问题必须区分。

## 提交和防止重复执行

实施前 fetch 两条开发分支并检查是否已有别的执行者提交了代码。保留已有实现，避免覆盖或重复开发。

每项任务完成后运行相应测试和代码审查，分别 commit 并 push 到各自分支，最终给出提交 SHA、测试结果和限制。不合并 master、不发布 npm、不操作真实账号套餐。

本说明不证明任务已在此云环境启动；以该聊天实际的工具输出、Git 提交和测试结果为准。

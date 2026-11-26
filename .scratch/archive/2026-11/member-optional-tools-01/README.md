# member-optional-tools — 成员工具自助分配（已落地，归档）

**归档原因：能力已交付并在 master 上，本目录只作历史。**

卡 01 的 What to build 与 `CHANGELOG.md`（`2b18d24d` 的 `[Unreleased]` 第 17 行）已发布的那条逐项对应：

> The existing Edit Agent dialog can assign currently running global tools to one Member without changing other
> Members or ordinary Sessions. It separates saved choices from current effects, labels unknown origin and
> unverified status, and supports explicit re-confirmation after a Host restart without changing the checked names.
> The original Save button submits the choice; clearing the optional selection restores tool defaults.

我核过的落地证据（2026-11-26 16:52）：

```
packages/agent-team/src/member-optional-tools.ts   candidateRef／savedGrantRef 17 处命中
packages/client-agent-team/tests                    5 个 spec 覆盖 saved-grant 回读与候选身份
#70（同名不同定义各自成行、勾哪行落哪行）           17f3e094 已合流，是这一面的后续收口
```

**本卡不再派工。** 卡 02（`02-tool-sources.md`）是第二批「通用新来源合同」，不在本次归档判定内——它仍留在 active，未动。

原卡面内容原样保留、不改写。

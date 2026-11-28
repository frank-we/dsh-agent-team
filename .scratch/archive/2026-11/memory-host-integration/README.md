# 记忆子插件 · Host 接入（已收口）

**状态**：**已收口（2026-11-28 04:55）**。第二片 M1–M14 全部接受并落地（读数头 `6f0f0533`，归档提交 `204468f9`）。
**最近检查**：2026-11-28 04:55
**完成条件**：真实 Member 在隔离安装对象上走通「普通写被拒 → `team_memory` 读真实版本 → 条件 commit／副本 publish → 冲突重读 → 撤权后拒新步骤」，且 ordinary Session 无回归 —— **已达成**（M8 在同一 build 产物上六格全过）。
**正式文档出口**：`docs/` 五对双语已由 M9／M10／M12 改到与实现一致；本目录归档，正文留在 [c4.md](<c4.md>)。

**本目录只作历史与交接输入，不作实现依据、不进卡面、不再派工。** 正文原样保留，不改写。

## 四条工具链（最终读数，头 `6f0f0533`）

```
① npm test          258 files｜**2857 passed / 3 skipped / 0 failed**｜七门 rc=0
② artifact／public-baseline  rc=0
③ test:browser      1 failed | 23 passed (24)｜**M8 场景 ✓ 3268ms**
                    唯一红 = team-installed-b35.e2e.ts:890（**既有红**，不是本片；
                    re2 在无 M8 文件的候选上复现同红；成因未核，方向已纠正）
④ typecheck         绿（四个 tsconfig）
```

## 这一片交了什么

```
M1  资格读口            memory-host/qualification.ts
M2  委托与生命周期       memory-host/delegation.ts ＋ index.ts 接线
M3  插件自排空（S12）    memory/plugin/runtime.ts
M4  team_memory 工具     tool-agent-team/src/memory.ts
M5  固定工具清单         member-runtime.ts 常量 → 九项
M6  guidance 与 skill    cordis.patch.yml persona ＋ shipped member-memory-manager
M7  子插件装配（路线 7）  src/index.ts 构造期挂载；测试世界直接构造 runtime
M8  安装态旅程           scripts/e2e/team-private-memory-commit.e2e.ts（339 行，六格）
M9  文档契约             docs/ 五对双语
M10 文档格               tests/docs-contract.spec.ts
M11 独立质量轴（⑤）      46 格 ＝ 43 可红 ＋ 3 豁免；43 ＝ 24 专属 ＋ 19 只可红
M12 文档补漏             四份 package README ＋ CHANGELOG ＋ 七份 docs 索引 ＋ 双语对齐
M13 渲染修复             memoryResultView(result, requestedPath?)
M14 世界两根信号         tests/helpers/memory-plugin-world.ts ＋ 一格
```

## 读这份目录的顺序

```
1  c4.md「微任务拆解」的表        看 M0–M14 各在哪一步、各自交付了什么
2  c4.md「已知限定」             看每个绿覆盖到哪为止 —— 不读那一节会把绿读成「验过了」
3  c4.md「判据与纪律」           看这一片踩过的坑，按主题分节、带跳转表
4  testing-guide.md              要跑测试时看
```

**第 2 步不要跳。** 这一片有 3 格「无专属刀／未打」、4 格「只可红不专属」、2 处「生产入口不可达而测试入口可达」、1 条「已接受但曾不在树上」——**它们都是真绿，但绿的含义各不相同**。

## 移交时欠的两件（不是缺陷，是分工的剩余）

1. **I1–I6 的最终独立验证归主团队**。M8 是本片在同一 build 产物上的**自证**，不是主团队的安装态验收。**「M8 绿」的正确读法是「记忆团队的接线在同一产物上通了」，不是「39 完成」。**
2. **`scripts` 注释预算仍零余量**（4276/4276）。这一片的 e2e 场景把墙往前推了一格；真正的余量该从 `scripts/e2e/team-journey.e2e.ts` 那 589 行里腾，不是每来一张新卡抬一次额。

## 依据

- 产品保证：Issue 39 §2／§5／§6（`D02 完整接入`）。**该 issue 在 `.scratch/active/` 下，不进版本库**，故不在此处链接——远程读者请以本目录正文与 `docs/` 为准。
- 第一片（插件本体）已收口：[memory-subplugin](../memory-subplugin/README.md) ＋ [interface@v1.1](../memory-subplugin/interface-v1.md)

## 本目录

- [c4.md](<c4.md>) — L1–L4、M0–M14 与状态、卡号对照、与主团队的边界、判据与纪律（带跳转表）、已知限定
- [testing-guide.md](<testing-guide.md>) — 测试四层梯度、七条效率规矩、四个坑

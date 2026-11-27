# 记忆子插件 — 冻结 Interface 与窄 SPEC

**版本：`memory-subplugin/interface@v1.1`，2026-11-27 18:21（v1.0 冻结于 18:10）。**

变更规则：本文件是双向 Interface 的唯一正文。任何字段、语义、判据的改动，先在 Thread 给出「受影响输入＋反例」，由契约 owner 定一次、版本号升位，再两边同步；卡面只许引已冻结的版本号，引不到就写成准备卡。

**v1.1 修订来源**：[39 §跨团队 Interface](<../agent-architecture-decision/issues/39-private-memory-tool-and-activation.md>)（@ar 2026-11-27 18:19 消费者侧核查）。改了三处缺口，其余签名与已核成果不变；不重开 45 机制，不新增状态 authority。

| 变更 | 内容 |
| --- | --- |
| 新增字段 | `TeamMemoryTarget.currentDirectory`／`shellHome`／`submissionTool`；`TeamMemoryInstallation.cancelled` |
| 语义修订 | S1（execute 须有有效安装、qualify 只复核不重授）、S4（重复 install 只在捕获仍有效时返回原件）、S5（release 不提前卸保护）、S7（撤销保证不变，删去实现形状规定） |
| 新增语义 | S10 保护资源归属、S11 安装级撤销信号 |
| 新增判据 | P10 release 不得提前卸保护 |
| 18:59 追加 | P8b（缺 fs 须在 `install` 就显式失败）——由 S3「fs 用时解析」直接推出；此前 `mountFs:false` 这条路径没有格在用，re2 修世界缺陷时补上，@ar2 收入正文 |
| 勘误 | §4.1 坐标：`fs/src/index.ts:260`、`fsio.ts` 的 `rename` 在 `:646`／`:649`（v1.0 曾写 `:266`／`:645`） |

## 0 依据与归属

- 依据正文：[39 §2 双向 Interface 段与 2026-11-27 两个开发团队的范围与交接](<../agent-architecture-decision/issues/39-private-memory-tool-and-activation.md>)。@ar 冻结的是**责任划分**（谁拥有什么），本文件把该划分落成**具体 TypeScript 面与判据**。
- 本片＝39 的「记忆团队」那一栏：**只交记忆子插件本身**，通过插件自己的 Interface 完成受控 read／commit／checkout／publish、调用取消、exact 副本释放与插件排空，交独立验证过的固定候选。
- 本片**不交**：Host 资格 Adapter（读取 store／ledger 的那一侧）、`memoryForAgent` 薄委托、`team_memory` 工具与 preset 注册、Remote／Client、共享工程文件（root manifest／lock／export／Cordis patch／生成器／构建脚本／检查预算）、文档与安装态旅程 I1–I6。这些是 39 的「主团队」那一栏，本片绿也不代其完成。
- 因此本片的验收闸是**插件级 SPEC＋test-owned 资格 port**，不是 39 §6 的安装态 I1–I6。

## 1 写域与不拥有

```
写域（新增）
  packages/agent-team/src/memory/plugin/**            插件入口、运行实例、operation-local 许可与清理
  packages/agent-team/tests/memory-plugin*.spec.ts    插件自己的测试
  packages/agent-team/tests/helpers/memory-plugin-world.ts   测试自有世界与资格 port 桩

冻结只读（不改、不搬、不重写；有缺陷先给反例）
  packages/agent-team/src/memory/member-memory-files.ts
  packages/agent-team/src/private-memory-write-protection.ts
  及其原测试

不拥有（越界即停手报，不自行扩缩）
  packages/agent-team/src/index.ts、member-runtime.ts、member-context.ts
  packages/agent-team/src/types/memory.ts
  packages/tool-agent-team/**、packages/client-agent-team/**
  全部共享工程文件：root manifest／lockfile／exports／cordis.patch.yml／生成器／构建脚本／检查预算
```

`src/memory/` 直属层只留已冻结的 `member-memory-files.ts`；本片新增文件全部落 `src/memory/plugin/`（目录分层由 @mi 划）。

## 2 双向 Interface（冻结 v1.1）

```ts
// packages/agent-team/src/memory/plugin/interface.ts
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { AgentTeamWorkspaceExecutionBinding } from '../../types.ts'
import type { AgentTeamMemberId } from '../../types/entities.ts'
import type {
  AgentTeamMemoryCommitResult as MemoryFileOutcome,
  AgentTeamMemoryFileRevision as MemoryFileRevision,
} from '../../types/memory.ts'

/** Host→插件：窄资格读口。同步、无缓存、不是第二权威。 */
export interface TeamMemoryTarget {
  readonly memberId: AgentTeamMemberId
  /** 捕获时的完整 Binding；本操作全程只认它，不重新选后继。 */
  readonly binding: AgentTeamWorkspaceExecutionBinding
  /** Host 派生的 canonical 根（memberMemoryDirectoryPath）。 */
  readonly canonicalRoot: string
  /** 该 Member 独立 staging 命名空间，必须在 canonical 之外。 */
  readonly copiesRoot: string
  /** Host 提供的当前目录，供冻结保护 Module 识别目标；**不是身份来源**。 */
  readonly currentDirectory: () => string
  /** Host 提供的 shell home，同上。 */
  readonly shellHome: string
  /** Host 实际注册的提交工具名，用于拒绝文案；插件不硬编码。 */
  readonly submissionTool: string
  /** 同步复核同一个 exact Agent ＋ 同一个完整 Binding；不合格即抛。 */
  assertCurrent(): void
  /** Host 资格变化或 exact scope 寿命结束时 abort。插件只消费，不订阅 ledger。 */
  readonly revoked: AbortSignal
}

export interface TeamMemoryQualificationPort {
  /** 不合格返回 undefined（不抛）。 */
  qualify(agent: Agent): TeamMemoryTarget | undefined
}

/** 插件→Host：安装返回的寿命／能力，由 Host 原 activation 资源持有；旧资源不可用于后继。 */
export interface TeamMemoryInstallation {
  readonly memberId: AgentTeamMemberId
  /** 本安装的撤销信号；release／close 同步 abort，Host 据此阻止受影响 Agent 的新输入／新效果。 */
  readonly cancelled: AbortSignal
  /** 幂等；首次 await 前同步拒新步骤并撤销未 publication 调用。 */
  release(): Promise<void>
}

export interface TeamMemoryCaller {
  readonly agent: Agent
  readonly signal: AbortSignal
}

export type TeamMemoryRequest =
  | { readonly action: 'read'; readonly filePath: string }
  | { readonly action: 'commit'; readonly filePath: string; readonly baseRevision: MemoryFileRevision; readonly content: string }
  | { readonly action: 'checkout'; readonly filePath: string }
  | { readonly action: 'publish'; readonly copyRef: string }

export type TeamMemoryResult =
  | { readonly kind: 'read'; readonly filePath: string; readonly revision: MemoryFileRevision; readonly content?: string }
  | { readonly kind: 'checked-out'; readonly filePath: string; readonly copyRef: string; readonly copyPath: string; readonly baseRevision: MemoryFileRevision }
  | MemoryFileOutcome

export interface TeamMemoryRuntime {
  install(agent: Agent): Promise<TeamMemoryInstallation>
  execute(caller: TeamMemoryCaller, request: TeamMemoryRequest): Promise<TeamMemoryResult>
  release(agent: Agent): Promise<void>
  close(): Promise<void>
}

/** Cordis 子插件：config.port 由装配方（Host 行或测试世界）给出；缺 port 时一切操作 rejected。 */
export interface TeamMemoryPluginConfig {
  readonly port?: TeamMemoryQualificationPort
}
```

装配形状：`export default { name: 'agent-team-memory', apply(ctx, config) }`，`apply` 结束后经 `ctx.provide('agentTeamMemory', runtime)` 暴露 `TeamMemoryRuntime`；FileSystem 取 `ctx.get('fs')`。插件不 inject `agentTeam`，不读 ledger。

## 3 冻结语义

| 编号 | 语义 |
| --- | --- |
| S1 | `execute` **必须存在本插件的有效安装**（该 exact Agent）。`qualify` 只用于**复核捕获是否仍是同一个**：memberId 与 Binding 的标识字段不一致（含同 Session 已升 generation）→ `rejected`，**不得把新 target 重新授给旧安装**。无安装、已 released 安装、generation 已升 → 一律拒新步骤。捕获合法时必须可读可写。每次 await 之后的 `assertCurrent()` 复核同一个 captured expected；**不要求 Binding 对象引用相等**。 |
| S2 | 四动作一对一映射到 `MemberMemoryFiles`；结果归一为 `TeamMemoryResult`。不新增版本号、不复制副本真源、不改 CAS。 |
| S3 | 每 Member 一个 `MemberMemoryFiles` 实例；`canonicalRoot`／`copiesRoot` 只来自 target。`ctx.get('fs')` 缺失或 `processPathFromHostPath` 映射不到 → `rejected` 并说明；不得改用 `node:fs` 直写。**FileSystem 必须在使用时解析，不得在 `apply` 时捕获一次**：本仓已确立「服务在 step 时解析、不用 plugin inject」的形状（`member-context.ts:66–70` 的注释给了原因——行先挂载、服务后激活），apply 时捕获会让插件在装配顺序不利时永久无 fs。 |
| S4 | `install(agent)`：qualify 失败 → 拒绝；同 exact Agent 已有活动安装时，**只有该次捕获仍有效**才返回原 installation，捕获已失效则拒绝（不得静默重捕获）；无活动安装则新建并捕获 exact Agent＋完整 Binding＋roots＋保护输入。同 Member 另一 Agent 共享文件实例但各有自己的 operation 与副本。 |
| S5 | `release(agent)`：**首次 await 前同步** abort 本安装 `cancelled`、标记该 Agent 已释放（新步骤 rejected）并撤销未 publication 调用；随后 await 已开始操作收尾、只删本 Agent 的副本目录；canonical 不动，同 Member 另一 Agent 的副本仍可用。**release 不得移除仍 live Agent 的 canonical 拒绝**（见 S10）。 |
| S6 | `close()`：对全部 Agent 施加 S5，之后一切操作 rejected，幂等。 |
| S7 | 撤销（`revoked` abort、`cancelled` abort 或 `assertCurrent()` 抛）→ 在途未发布操作以 `rejected` 结束；**已合法 published 的 writer 仍返回 `committed`**，不谎报 zero effect。本条文只约束结果语义，**不规定实现形状**：不新增 `published` 字段、状态 authority 或第二版本库来表达这条保证。 |
| S8 | 不跨代：已 release 的 installation 不得用于后继。**可达形状只有两种**（2026-11-27 re2 读数订正）：同 Member 的**另一 Agent**，或同 Session 已升 generation 后的**新 Agent**；两者都必须重新 `install` 得到新捕获。**同一 Agent 在 release 后重新 install 不可达**——冻结件 `MemberMemoryFiles` 的 `#released` 是 `WeakSet`（`:86`／`:184`），`#fence`（`:209`）此后永久拒该 Agent，而插件按 memberId 复用同一文件实例。判据不得要求这条不可达路径。 |
| S9 | 只清自己的资源：release／close 只删本插件为该 Agent 创建的副本目录，不删 canonical、不删他 Agent 副本、不 dispose 其他 Agent、不改 Member 状态。 |
| S10 | **保护资源归属**：生产 final activation 的安装**时刻**归 Host；37 双 hook 的资源**安装与寿命**归本插件——插件在 `install(agent)` 内调用 `installPrivateMemoryWriteProtection(agent, rules)`（`rules` 取自 target 的 `canonicalRoot`／`currentDirectory`／`shellHome`／`submissionTool`），持有其返回的 disposer，随 exact scope 退出而清。release／close 不得先移除仍 live Agent 的 canonical 拒绝。插件直接复用 37，**不修改 parser**。普通项目工具与未安装的 ordinary Agent 保持原样。 |
| S11 | **安装级撤销信号**：`installation.cancelled` 在 release／close 首次 await 前同步 abort，并 drain 本安装的文件操作；Host 据此阻止受影响 Agent 的新输入／新效果。插件不主动改 Member 状态、不 dispose 其他 Agent。**实际停止输入由主团队集成测试证明，signal 本身不代该结果。** |

## 4 判据表（每条四格，缺一格不算判据）

| 判据 | 输入来源 | 反例（必须红） | 取不到时 |
| --- | --- | --- | --- |
| P1 四动作正向：read 得 revision＋content；commit 得 committed；checkout 得 copyRef／copyPath／baseRevision；publish 后 canonical bytes＝副本内容 | 真实 `FsLocal` 世界＋test port；canonical 用 `fs.stat`／`fs.readText` 读 | 任一动作只到内存态、canonical bytes 未变；或 `copyPath` 落在 canonical 内 | 红（未完成） |
| P2 冲突不覆盖：stale baseRevision → `conflict`，canonical bytes 与 version 均不变 | 先 read 拿 revision → 提交一次 → 用旧 revision 再提交 | 旧 revision 覆盖成功；或报 committed 但 bytes 未变 | 红 |
| P3 资格：不合格 Agent → `rejected` 且零文件写；另一 Agent 的 copyRef → `rejected` | `qualify` 返回 undefined／另一 target | 只核身份不核 Binding；cwd 或模型参数授予身份 | 红 |
| P4 在途撤销：abort 落在 publication 检查点**之前** → `rejected`，canonical version 与 bytes 均不变 | 真实 `FsLocal`＋`internals.inspectTemp` 钩子（`fsio.ts:596/600/632`；`:632` 在 `linkFile:635` 与 `rename:646／649` 之前） | 失活后仍发布；或 cancel 后 writer 未排空；或把「方法曾被调用」当零字节证据 | 未核（holder 须先构造出来） |
| P5 已发布后撤销：writer 已提交、随后 abort → 仍 `committed` | 同 P4 的正控侧 | 实际有 bytes 却返回 rejected／zero effect | 红 |
| P6 release 排空：release 后新 `execute` rejected；在途操作收尾；本 Agent 副本目录被删；同 Member 另一 Agent 副本仍在 | 真实目录 `readdir` 与 canonical bytes | 漏清／多清／删到 canonical | 红 |
| P7 close：全体 rejected、幂等、canonical 不动 | 连调两次 close 后 execute | 第二次 close 抛错；或 close 后仍写成 | 红 |
| P8 缺 fs：`rejected` 并说明原因 | `mountFs:false` 的世界；失败点在 `install`（与 P8b 同一路径） | 改走 `node:fs` 直写；或静默成功 | 红 |
| P8b 缺 fs 时**在 `install` 就显式失败**，其后任何操作不得进行 | `mountFs:false` 的世界（fs 行未上） | install 成功但后续操作才失败；或 install 失败后仍能读到内容 | 红 |
| P9 不跨代：**release 之后该 Agent 不得借已释放的安装执行**（`TeamMemoryInstallation` 只有 `memberId`／`cancelled`／`release()`，**无执行能力**，「把 installation 给后继用」在本接口上不可表达）；无安装的 `execute` → rejected；同 Session generation 已升而未重装 → rejected | 无安装、bump generation 后不重装直接 execute | 旧资源仍可执行；或重新 qualify 后借旧安装执行 | 红 |
| P10 release 不得提前卸保护：release 后、exact scope 仍 live 时，对 canonical 的普通直写仍被 37 拒绝；scope 退出后 hook 消失、直写恢复 | 真实 Agent scope ＋ `installPrivateMemoryWriteProtection` 的 disposer 行为 | release 一返回直写就能改 canonical；或 scope 未退出 hook 已消失 | 红 |

### 4.0 不可达判据与半格（记「测不到／未核」，不计入通过数）

| 条目 | 现状 | 归属 |
| --- | --- | --- |
| 原 P8 的「不可映射 root」半边 | **在真实 `FsLocal` 下不可达**：`processPathFromHostPath` 对绝对宿主路径是恒等映射，把 canonical 指到 provider 根之外、那里放真文件，`execute` 仍返回 `kind:'read'`（qa2 2026-11-27 读数）。要真验需 sandbox provider。 | 主团队（换 provider 才有 seam），本片不判 |
| P10 的后半「scope 退出后 hook 消失」 | 已有**桩 ctx 的 scope 形状**读数（`effect` 捕获 disposer、`exitScope()` 执行它；K6 下退出后仍 `1/1` ⇒ 红），**真 fiber dispose 仍「未核」**（qa2 2026-11-27）。 | 真 fiber 半边归主团队集成 |

两者都不得写成「已覆盖」，也不得计进通过数。

### 4.1 取消窗口的边界（worker 2026-11-27 读数，写进判据）

`FileSystem.writeText` 合同原文（`packages/fs/fs/src/index.ts:260`）：「signal - aborts before atomic publication takes effect.」`writeFileAtomic` 的取消只在 publication 检查点（`fsio.ts:632`／`lib/index.js:549`）**之前**生效；`linkFile` 在 `:635`，两个 `rename` 在 `:646`／`:649`。取消若落在该检查之后、`rename` 之内，**不可捕获，写仍会发布**。

因此 P4 的正确表述是「取消落在 publication 检查点之前 ⇒ `FS_ABORTED` 且零字节发布」，**不是**「失权后零字节」。判据文件由测试岗落笔；开发岗只负责让该窗口**可被判**（提供 held 钩子），不写判据、不改测试岗的 spec。

### 4.2 判据的判别力（不规定实现形状）

红测**按实际结果判**：一条判据红不红，看它断言的副作用有没有发生，不看「一把刀是否只红一格」。P4 与 P5 分列，是因为它们断言两种不同的实际结果（零字节 vs 已提交），不是因为它们必须落在两个不同的实现分支上。若实现让两者塌成同一结果，报告里如实写「P4／P5 不可分辨」，不据此倒推实现形状。

### 4.3 判据的原子句（分母映射与「没格」判定用）

一张格可以覆盖一句原子句，也可以覆盖多句；但**每一句都必须能被点名落到某一格上，或明确标「未覆盖」**。这是 12↔14 对账的唯一依据，防止一句 §4 的话在分母里悄悄消失。

| 原子句 | 断言的实际结果 | 已知覆盖（qa2 12 格 / re2 14 格） |
| --- | --- | --- |
| P6-1 | `release(A)` 之后 A 的新 `execute` 被拒 | qa2 P9 successor ①④（K13）｜re2 P9 第一、四句 |
| P6-2a | release resolve 之前 drain 已走完 | 已被 re2 的 P6 压住（刀＝`#stopAgent` 不 await，红在「副本已不在」那半）；qa2 P6-2（K15）writer 侧 |
| P6-2b | 在途 writer 自身的结局（rejected／committed） | 由 P4／P5 覆盖（K4／K5） |
| P6-2c | release **进行中**（首个 await 之后）新步骤被拒 | **探针验过一次（worker 19:55），格未建——不得写成「行为已绿」。** 承重守卫是 `#installations.delete`（`runtime.ts:187`，首个 await 之前同步执行），不是 `:114` 的 `cancelled.aborted`；`:114` 不可达（`cancel()` 只有 `:60`／`:178` 两处，均被同一同步回合的 `delete`／`clear` 紧随，无 await 隔开）⇒ 防御性冗余，不得当承重守卫。**单刀存在，落点是「断言 reason」而不是「删守卫」**：把 `:187` 的 `delete` 挪到 `:189` 之后，窗口内新步骤改撞 `:114`，`reason` 从「no active memory installation」变为「installation was released」⇒ 断言 `reason`（`types/memory.ts` 公开字段）的格单刀就红。代价＝文案耦合；反控＝只删 `:114` 必须**保持绿**。**不得把「先删 `:114`」当唯一路径——那会让被测对象先变形。** |
| P6-3 | A 的副本目录被删（不漏清） | qa2 P6a（K8） |
| P6-4 | 同 Member 另一 Agent B 的副本仍在（不多清） | qa2 P6b（K9）＋ P9 successor ②③ |
| P9-1 | **不可表达**：`TeamMemoryInstallation` 只有 `memberId`／`cancelled`／`release()`，**无执行能力**，「把 installation 给后继用」在本接口上不存在。该保证实际由 **P9-2**（无安装即拒）与 **P6-1**（release 后新 execute 拒）承担 | 无格（不可表达）——2026-11-27 qa2 订正、@ar2 采纳 |
| P9-2 | 无安装的 `execute` → `rejected` | qa2 P9a（K11） |
| P9-3 | 同 Session generation 已升而未重装 → `rejected` | qa2 P9b（K12） |
| P10-1 | release 后 scope 仍 live 时，canonical 直写仍被 37 拒 | qa2 P10 前半（K14）｜re2 P10 |
| P10-2 | scope 退出后 hook 消失、直写恢复 | 桩 ctx 有读数（K6）；真 fiber 见 §4.0「未核」 |

其余判据（P1／P2／P3／P4／P5／P7／P8／P8b）各自已是原子句，不再拆。

## 5 SPEC 骨架（可直接落进仓库）

```ts
// packages/agent-team/tests/memory-plugin.spec.ts
const world = await memoryPluginWorld()          // test-owned：真实 FsLocal ＋ 真实 addMember ＋ 资格 port 桩
try {
  const plugin = await world.plugin()            // apply 子插件，port 由测试给
  const install = await plugin.install(world.agentA)

  const read = await plugin.execute({ agent: world.agentA, signal: world.signalA },
    { action: 'read', filePath: 'memory.md' })
  expect(read.kind).toBe('read')
  const revision = read.kind === 'read' ? read.revision : undefined
  expect(revision?.kind).toBe('present')

  const saved = await plugin.execute({ agent: world.agentA, signal: world.signalA },
    { action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'via plugin' })
  expect(saved.kind).toBe('committed')
  expect(await world.canonicalBytes('memory.md')).toBe('via plugin')

  const stale = await plugin.execute({ agent: world.agentA, signal: world.signalA },
    { action: 'commit', filePath: 'memory.md', baseRevision: revision!, content: 'stale' })
  expect(stale.kind).toBe('conflict')
  expect(await world.canonicalBytes('memory.md')).toBe('via plugin')

  const copy = await plugin.execute({ agent: world.agentA, signal: world.signalA },
    { action: 'checkout', filePath: 'memory.md' })
  expect(copy.kind).toBe('checked-out')
  if (copy.kind === 'checked-out') {
    expect(world.isInsideCanonical(copy.copyPath)).toBe(false)
    await writeFile(copy.copyPath, 'via copy')
    const published = await plugin.execute({ agent: world.agentA, signal: world.signalA },
      { action: 'publish', copyRef: copy.copyRef })
    expect(published.kind).toBe('committed')
    expect(await world.canonicalBytes('memory.md')).toBe('via copy')
  }
  await install.release()
} finally { await world.dispose() }
```

```ts
// packages/agent-team/tests/memory-plugin-lifecycle.spec.ts —— P4–P10
const refused = await plugin.execute({ agent: world.agentB, signal: world.signalB },
  { action: 'read', filePath: 'memory.md' })          // B 不在 port 里
expect(refused.kind).toBe('rejected')
expect(await world.canonicalBytes('memory.md')).toBe('before')

const uninstalled = await plugin.execute({ agent: world.agentC, signal: world.signalC },
  { action: 'read', filePath: 'memory.md' })          // 有资格但没有安装
expect(uninstalled.kind).toBe('rejected')

await world.releaseA()                                 // 触发 cancelled + release
expect(await world.copiesOf(world.agentA)).toEqual([]) // 本 Agent 副本已清
expect(await world.copiesOf(world.agentB)).not.toEqual([]) // 他 Agent 副本仍在
expect((await plugin.execute({ agent: world.agentA, signal: world.signalA },
  { action: 'read', filePath: 'memory.md' })).kind).toBe('rejected')
```

## 6 停报条件

- 缺真实 FileSystem 或 `processPathFromHostPath` 不可用（S3 无法成立）。
- 需要改 37／38 合同或 `MemberMemoryFiles` 原件（冻结只读）。
- 需要写 `src/index.ts`／tool 包／preset／共享工程文件才能让本片通过（越界）。
- 在途撤销无法用 45 已交 holder 形状构造，需要新机制。
- 结果只能靠谎报 zero effect 取得绿。

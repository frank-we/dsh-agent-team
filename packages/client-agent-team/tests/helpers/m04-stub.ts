/**
 * M04 typed Remote contract v1.0 frozen types (2026-11-05).
 * 契约唯一权威在 backend 树 `packages/agent-team` 的 typed Remote 声明；此处为 ft 替身开发专用副本。
 * Frozen version: `.scratch/active/member-model-unification/m04-contract-draft.md`
 *
 * 作废断言追踪（v0.1 → v1.0）按各裁决表执行；本文件不含 v0.1 形状。
 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { AgentTeamModelSelection } from '@contexera/dsh-agent-team/types'

// — 1. 新 branded 类型（沿既有 Branded 模式） —
export type AgentTeamTargetVersion = Branded<'AgentTeamTargetVersion'>
export type AgentTeamReceiptRef = Branded<'AgentTeamReceiptRef'>

// — 2. 复用既有类型（裁决 2） —
export type AgentTeamMemberModelIntent = AgentTeamModelSelection | null
export type AgentTeamMemberModelRoute = AgentTeamModelSelection

// — 3. 封闭枚举（裁决 5；echo.failed + application.paused 共用 code+detail 结构） —
export type AgentTeamMemberModelEchoFailure =
  | 'ledger-write-failed'   // ledger 写失败
  | 'session-echo-failed'   // Session 回显失败
  | 'unknown'               // 未知窗口

export type AgentTeamMemberModelApplicationPause =
  | 'admission-refused'     // 准入拒绝
  | 'runtime-error'         // 运行时错误
  | 'unknown'               // 未知窗口

// — 4. 封闭拒绝枚举（§2.4，裁决 4③） —
export type AgentTeamMemberModelSubmitRejection =
  | 'unauthorized'           // 无权限
  | 'binding-unresolved'     // 绑定未解析
  | 'host-not-ready'         // Host 未就绪
  | 'member-not-enabled'     // Member 未启用
  | 'invalid-request'        // 请求格式无效

// — 5. Echo 状态（§2.2；裁决 4①/5） —
export type AgentTeamMemberModelEchoState =
  | { readonly kind: 'confirmed' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed'; readonly code: AgentTeamMemberModelEchoFailure; readonly detail?: string }

// — 6. Application 状态（§2.3；裁决 5） —
export type AgentTeamMemberModelApplicationState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'preparing' }   // M04 阶段恒不可达；防御性 default 渲染
  | { readonly kind: 'applied' }
  | { readonly kind: 'paused'; readonly code: AgentTeamMemberModelApplicationPause; readonly detail?: string } // M04 阶段恒不可达

// — 7. Remote 请求/结果（命名对齐 AgentTeamXxxRequest/Result） —
export interface AgentTeamMemberModelTargetRequest {
  readonly memberId: string
  readonly workspaceId: string
}

export interface AgentTeamMemberModelTargetResult {
  readonly target: AgentTeamMemberModelIntent
  readonly targetVersion: AgentTeamTargetVersion
  readonly echo: AgentTeamMemberModelEchoState
  readonly application: AgentTeamMemberModelApplicationState
  readonly lastActual: AgentTeamMemberModelRoute | null
}

export interface AgentTeamSubmitMemberModelTargetRequest {
  readonly requestId: string
  readonly memberId: string
  readonly model: AgentTeamMemberModelIntent
  readonly expectedTargetVersion: AgentTeamTargetVersion
}

export type AgentTeamSubmitMemberModelTargetResult =
  | { readonly kind: 'accepted'; readonly target: AgentTeamMemberModelIntent; readonly targetVersion: AgentTeamTargetVersion; readonly receipt: AgentTeamReceiptRef }
  | { readonly kind: 'unchanged'; readonly target: AgentTeamMemberModelIntent; readonly targetVersion: AgentTeamTargetVersion }
  | { readonly kind: 'conflict'; readonly currentTarget: AgentTeamMemberModelIntent; readonly currentTargetVersion: AgentTeamTargetVersion }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberModelSubmitRejection }

/**
 * M04 model target state expression — ft stub helper (v1.0 frozen).
 *
 * 位置说明：本模块是替身开发件，只被 ft 自己的测试消费，**不在生产路径**（无生产模块 import 它）。
 * 汇合（be2 真集成）时，同一状态表达搬进 `src/client`，类型改用 `@contexera/dsh-agent-team/types`
 * 的冻结声明，文案键落进 `src/client/locales.ts`；本文件随之删除。
 *
 * 设计：模块只做**状态 → 生产文案键**的选择，不落具体文案——文案归 locale 系，测试因此断言
 * 「选中了哪个键」（契约级事实），而不是断言测试自己写的字符串（避免同义反复断言）。
 *
 * Frozen version: `.scratch/active/member-model-unification/m04-contract-draft.md`
 */
import type {
  AgentTeamMemberModelApplicationState,
  AgentTeamMemberModelEchoState,
  AgentTeamMemberModelSubmitRejection,
  AgentTeamSubmitMemberModelTargetResult,
} from './m04-stub.ts'

/**
 * M04 需要的生产 locale 键（集成时加入 locales.ts 的 zh/en 两份）。
 * echo：confirmed／pending／failed；application：idle／pending／applied／preparing／paused；
 * 提交反馈：saved／unchanged／conflict；结构化拒绝：五个封闭枚举值。
 */
export const M04_LOCALE_KEYS = {
  echoConfirmed: 'targetEchoConfirmed',
  echoPending: 'targetEchoPending',
  echoFailed: 'targetEchoFailed',
  appIdle: 'targetAppIdle',
  appPending: 'targetAppPending',
  appApplied: 'targetAppApplied',
  appPreparing: 'targetAppPreparing',
  appPaused: 'targetAppPaused',
  saved: 'targetSaved',
  unchanged: 'targetUnchanged',
  conflict: 'targetConflict',
  rejectionUnauthorized: 'rejectionUnauthorized',
  rejectionBindingUnresolved: 'rejectionBindingUnresolved',
  rejectionHostNotReady: 'rejectionHostNotReady',
  rejectionMemberNotEnabled: 'rejectionMemberNotEnabled',
  rejectionInvalidRequest: 'rejectionInvalidRequest',
} as const

export type M04LocaleKey = keyof typeof M04_LOCALE_KEYS

/** 回显失败/暂停的封闭 code 各自的文案键；未知 code 落通用键，不落自由文本。 */
export const ECHO_FAILURE_KEYS: Record<string, M04LocaleKey> = {
  'ledger-write-failed': 'echoFailed',
  'session-echo-failed': 'echoFailed',
  unknown: 'echoFailed',
}
export const APPLICATION_PAUSE_KEYS: Record<string, M04LocaleKey> = {
  'admission-refused': 'appPaused',
  'runtime-error': 'appPaused',
  unknown: 'appPaused',
}

/**
 * echo → 文案键。`detail` 永不作展示源（只供排障），未知判别值落通用「回显失败」键。
 */
export function echoLocaleKey(echo: AgentTeamMemberModelEchoState): M04LocaleKey {
  switch (echo.kind) {
    case 'confirmed': return 'echoConfirmed'
    case 'pending': return 'echoPending'
    case 'failed': return ECHO_FAILURE_KEYS[echo.code] ?? 'echoFailed'
    default: return 'echoFailed'
  }
}

/**
 * application → 文案键。M04 阶段 preparing／paused 恒不可达，但词表自始完整：
 * 这里给它们真实键（不是断言「不可能」），验收在 M05／M06 补。
 */
export function applicationLocaleKey(app: AgentTeamMemberModelApplicationState): M04LocaleKey {
  switch (app.kind) {
    case 'idle': return 'appIdle'
    case 'pending': return 'appPending'
    case 'applied': return 'appApplied'
    case 'preparing': return 'appPreparing'
    case 'paused': return APPLICATION_PAUSE_KEYS[app.code] ?? 'appPaused'
    default: return 'appIdle'
  }
}

/** 封闭拒绝枚举 → 文案键；未知拒绝不落宽泛 fallback 之外的自造词。 */
export const REJECTION_KEYS: Record<AgentTeamMemberModelSubmitRejection, M04LocaleKey> = {
  unauthorized: 'rejectionUnauthorized',
  'binding-unresolved': 'rejectionBindingUnresolved',
  'host-not-ready': 'rejectionHostNotReady',
  'member-not-enabled': 'rejectionMemberNotEnabled',
  'invalid-request': 'rejectionInvalidRequest',
}
export function rejectionLocaleKey(reason: AgentTeamMemberModelSubmitRejection): M04LocaleKey {
  return REJECTION_KEYS[reason] ?? 'rejectionInvalidRequest'
}

/**
 * 提交结果 → 非 optimistic 反馈。`unchanged` 是**成功结局**（可关对话框、显示 saved），
 * `conflict` 携带当前已接受 target＋version（裁决 3），`rejected` 走结构化拒绝键。
 */
export interface SubmitFeedback {
  readonly key: M04LocaleKey
  readonly severity: 'success' | 'conflict' | 'rejection'
  /** conflict 时携带的当前已接受目标；其余分支为 undefined。 */
  readonly currentTarget?: unknown
  readonly currentTargetVersion?: string
}
export function submitFeedback(result: AgentTeamSubmitMemberModelTargetResult): SubmitFeedback {
  switch (result.kind) {
    case 'accepted': return { key: 'saved', severity: 'success' }
    case 'unchanged': return { key: 'unchanged', severity: 'success' }
    case 'conflict': return { key: 'conflict', severity: 'conflict', currentTarget: result.currentTarget, currentTargetVersion: String(result.currentTargetVersion) }
    case 'rejected': return { key: rejectionLocaleKey(result.reason), severity: 'rejection' }
  }
}

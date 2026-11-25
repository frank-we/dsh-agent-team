/**
 * M04 model target state expression: the one place that turns a Host projection
 * state into the production copy key the Client renders.
 *
 * Two rules this module exists to keep:
 *
 * - It selects **keys**, never copy. The sentences live in `locales.ts`, so a
 *   state and its wording cannot drift into two authorities, and a test asserting
 *   the selection is not asserting a string it wrote itself.
 * - It reads the frozen Remote declaration; it declares no shape of its own. The
 *   closure enums (`echo.failed.code`, `application.paused.code`, the submit
 *   rejection vocabulary) are consumed as the Host defines them, so a widened
 *   vocabulary fails the build here instead of silently rendering a fallback.
 *
 * `detail` is diagnostics only. It is never the display source: every closed
 * code has its own key, and an unknown code lands on that family's generic key.
 */
import type {
  AgentTeamMemberModelApplicationPause,
  AgentTeamMemberModelApplicationState,
  AgentTeamMemberModelEchoFailure,
  AgentTeamMemberModelEchoState,
  AgentTeamMemberModelIntent,
  AgentTeamMemberModelSubmitRejection,
  AgentTeamSubmitMemberModelTargetResult,
  AgentTeamTargetVersion,
} from '@contexera/dsh-agent-team/types'

/** The copy keys this module can select; all of them are landed in both locales. */
export type MemberModelTargetKey =
  | 'targetSaved'
  | 'targetUnchanged'
  | 'targetConflict'
  | 'targetEchoConfirmed'
  | 'targetEchoPending'
  | 'targetEchoFailed'
  | 'targetAppIdle'
  | 'targetAppPending'
  | 'targetAppApplied'
  | 'targetAppPreparing'
  | 'targetAppPausedUndetermined'
  | 'targetAppPausedUnapplied'
  | 'targetAppPausedUncertain'
  | 'targetAppPausedReason'
  | 'targetAppPausedRouteUsableModel'
  | 'targetAppPausedRouteVerify'
  | 'rejectionUnauthorized'
  | 'rejectionBindingUnresolved'
  | 'rejectionHostNotReady'
  | 'rejectionMemberNotEnabled'
  | 'rejectionInvalidRequest'

/**
 * Every closure code's key. Keyed by the Host's own enums, so adding a member
 * there is a compile error here rather than an unreviewed fallback at runtime.
 */
const ECHO_FAILURE_KEYS: Record<AgentTeamMemberModelEchoFailure, MemberModelTargetKey> = {
  'selection-echo-refused': 'targetEchoFailed',
}

/**
 * How a pause relates to unfinished external effects. Frozen by the Host contract:
 * `unverified` means this read had no live proof (it does not mean nothing ever
 * happened), `none` means the proof ran and found no unfinished effect, and
 * `unknown` is every other case — including a pause code this build does not know.
 */
export type MemberModelPauseEffectState = 'unverified' | 'none' | 'unknown'

const PAUSED_STATUS_KEYS: Record<MemberModelPauseEffectState, MemberModelTargetKey> = {
  unverified: 'targetAppPausedUndetermined',
  none: 'targetAppPausedUnapplied',
  unknown: 'targetAppPausedUncertain',
}

/**
 * The Host declares this field on the paused variant; reading it here keeps the
 * selection total while the declaration catches up. An older Host simply answers
 * `unknown`, which is the conservative cell rather than a guessed one.
 */
type PausedWithEffectState = Extract<AgentTeamMemberModelApplicationState, { kind: 'paused' }>
  & { readonly effectState?: MemberModelPauseEffectState }

/** Every closure code still counts, so a widened vocabulary stays a visible gap instead of a silent cell. */
const KNOWN_PAUSE_CODES: Record<AgentTeamMemberModelApplicationPause, true> = {
  'preparation-failed': true,
  'commit-uncertain': true,
}

function pauseEffectState(application: PausedWithEffectState): MemberModelPauseEffectState {
  if (!Object.prototype.hasOwnProperty.call(KNOWN_PAUSE_CODES, application.code)) return 'unknown'
  return application.effectState ?? 'unknown'
}

/** The recovery line a pause earns; the unverified cell earns none — it has no verdict yet. */
export function pausedRouteKey(application: AgentTeamMemberModelApplicationState): MemberModelTargetKey | undefined {
  if (application.kind !== 'paused') return undefined
  switch (pauseEffectState(application)) {
    case 'unverified': return undefined
    case 'none': return 'targetAppPausedRouteUsableModel'
    case 'unknown': return 'targetAppPausedRouteVerify'
    default: return undefined
  }
}

const REJECTION_KEYS: Record<AgentTeamMemberModelSubmitRejection, MemberModelTargetKey> = {
  unauthorized: 'rejectionUnauthorized',
  'binding-unresolved': 'rejectionBindingUnresolved',
  'host-not-ready': 'rejectionHostNotReady',
  'member-not-enabled': 'rejectionMemberNotEnabled',
  'invalid-request': 'rejectionInvalidRequest',
}

/** Echo → key. A refusal of the Session echo is its own state, not a failed save. */
export function echoLocaleKey(echo: AgentTeamMemberModelEchoState): MemberModelTargetKey {
  switch (echo.kind) {
    case 'confirmed': return 'targetEchoConfirmed'
    case 'pending': return 'targetEchoPending'
    case 'failed': return ECHO_FAILURE_KEYS[echo.code] ?? 'targetEchoFailed'
    default: return 'targetEchoFailed'
  }
}

/**
 * Application → key. `preparing` and `paused` exist from the start but stay
 * unreachable in M04; they render their real keys rather than being asserted
 * impossible, so M05/M06 fill reachability without respelling the vocabulary.
 */
export function applicationLocaleKey(application: AgentTeamMemberModelApplicationState): MemberModelTargetKey {
  switch (application.kind) {
    case 'idle': return 'targetAppIdle'
    case 'pending': return 'targetAppPending'
    case 'applied': return 'targetAppApplied'
    case 'preparing': return 'targetAppPreparing'
    case 'paused': return PAUSED_STATUS_KEYS[pauseEffectState(application)]
    default: return 'targetAppIdle'
  }
}

/** Closed business rejection → key; no wider fallback word is invented for an unknown one. */
export function rejectionLocaleKey(reason: AgentTeamMemberModelSubmitRejection): MemberModelTargetKey {
  return REJECTION_KEYS[reason] ?? 'rejectionInvalidRequest'
}

/**
 * One submission's non-optimistic feedback. `unchanged` is a success outcome (the
 * intent already holds), `conflict` carries the currently accepted target and its
 * version so the Client can say what the target actually is now without a second
 * read, and `rejected` is a structured business refusal — never a thrown error,
 * which the dialog surfaces through its own transport-error path.
 */
export interface SubmitFeedback {
  readonly key: MemberModelTargetKey
  readonly severity: 'success' | 'conflict' | 'rejection'
  /** The currently accepted target on `conflict`; undefined on every other branch. */
  readonly currentTarget?: AgentTeamMemberModelIntent
  readonly currentTargetVersion?: AgentTeamTargetVersion
}

export function submitFeedback(result: AgentTeamSubmitMemberModelTargetResult): SubmitFeedback {
  switch (result.kind) {
    case 'accepted': return { key: 'targetSaved', severity: 'success' }
    case 'unchanged': return { key: 'targetUnchanged', severity: 'success' }
    case 'conflict': return {
      key: 'targetConflict',
      severity: 'conflict',
      currentTarget: result.currentTarget,
      currentTargetVersion: result.currentTargetVersion,
    }
    case 'rejected': return { key: rejectionLocaleKey(result.reason), severity: 'rejection' }
  }
}

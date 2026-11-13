/**
 * Member optional-tool selection state expression: the one place that turns a
 * Host tool-selection projection into the production copy key the Client renders.
 *
 * The same two rules as `member-model-target-state.ts` hold here:
 *
 * - It selects **keys**, never copy. The sentences live in `locales.ts`, so a
 *   state and its wording cannot drift into two authorities, and a test asserting
 *   the selection is not asserting a string it wrote itself.
 * - It reads the frozen Remote declaration; it declares no shape of its own. The
 *   `availability.reason`, `effective`, `application` and submit-rejection
 *   vocabularies are consumed as the Host defines them, so a widened vocabulary
 *   fails the build here instead of silently rendering a fallback.
 */
import type {
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamToolApplication,
  AgentTeamToolAvailability,
  AgentTeamToolEffective,
  AgentTeamToolSelectionRejection,
} from '@contexera/dsh-agent-team/types'

/** The copy keys this module can select; all of them are landed in both locales. */
export type MemberToolSelectionKey =
  | 'toolsSavedCount'
  | 'toolsSavedNone'
  | 'toolsEffectiveKnown'
  | 'toolsEffectiveUnknown'
  | 'toolsEffectiveNoSession'
  | 'toolsAppApplied'
  | 'toolsAppPending'
  | 'toolsAppConfirmationRequired'
  | 'toolsAppFailed'
  | 'toolSourceUnknown'
  | 'toolVerificationUnverified'
  | 'toolUnavailableMissing'
  | 'toolUnavailableChanged'
  | 'toolUnavailableConflict'
  | 'toolUnavailableConfirmation'
  | 'toolsSaved'
  | 'toolsUnchanged'
  | 'toolsConflict'
  | 'toolRejectionUnauthorized'
  | 'toolRejectionHostNotReady'
  | 'toolRejectionMemberUnavailable'
  | 'toolRejectionInvalidRequest'
  | 'toolRejectionSelectionExpired'
  | 'toolRejectionToolUnavailable'
  | 'toolRejectionToolConflict'

/** Every unavailable reason's key. Keyed by the Host's own enum, so adding a member there is a compile error here. */
const AVAILABILITY_KEYS: Record<Exclude<AgentTeamToolAvailability, { readonly kind: 'available' }>['reason'], MemberToolSelectionKey> = {
  'definition-missing': 'toolUnavailableMissing',
  'definition-changed': 'toolUnavailableChanged',
  conflict: 'toolUnavailableConflict',
  'confirmation-required': 'toolUnavailableConfirmation',
}

/** One option row's unavailable reason → key; an available option renders no reason. */
export function toolAvailabilityKey(availability: AgentTeamToolAvailability): MemberToolSelectionKey | undefined {
  return availability.kind === 'available' ? undefined : AVAILABILITY_KEYS[availability.reason]
}

/** Effective set → key with the grant count `known` carries; the other kinds never claim a count. */
export function effectiveLocale(effective: AgentTeamToolEffective): { readonly key: MemberToolSelectionKey; readonly count?: number } {
  switch (effective.kind) {
    case 'known': return { key: 'toolsEffectiveKnown', count: effective.grants.length }
    case 'unknown': return { key: 'toolsEffectiveUnknown' }
    case 'no-live-session': return { key: 'toolsEffectiveNoSession' }
    default: return { key: 'toolsEffectiveUnknown' }
  }
}

/** Application state → key. A failure's `detail` is diagnostics and is interpolated separately, never parsed. */
export function toolApplicationKey(application: AgentTeamToolApplication): { readonly key: MemberToolSelectionKey; readonly detail?: string } {
  switch (application.kind) {
    case 'applied': return { key: 'toolsAppApplied' }
    case 'pending': return { key: 'toolsAppPending' }
    case 'confirmation-required': return { key: 'toolsAppConfirmationRequired' }
    case 'failed': return { key: 'toolsAppFailed', detail: application.detail }
    default: return { key: 'toolsAppPending' }
  }
}

const REJECTION_KEYS: Record<AgentTeamToolSelectionRejection, MemberToolSelectionKey> = {
  unauthorized: 'toolRejectionUnauthorized',
  'host-not-ready': 'toolRejectionHostNotReady',
  'member-unavailable': 'toolRejectionMemberUnavailable',
  'invalid-request': 'toolRejectionInvalidRequest',
  'selection-expired': 'toolRejectionSelectionExpired',
  'tool-unavailable': 'toolRejectionToolUnavailable',
  'tool-conflict': 'toolRejectionToolConflict',
}

/** Closed business rejection → key; no wider fallback word is invented for an unknown one. */
export function toolRejectionKey(reason: AgentTeamToolSelectionRejection): MemberToolSelectionKey {
  return REJECTION_KEYS[reason] ?? 'toolRejectionInvalidRequest'
}

/**
 * One submission's non-optimistic feedback. `unchanged` is a success outcome (the intent already holds); `conflict`
 * carries the currently saved grants and their version so the Client can say what the selection actually is now; the
 * accepted answer is re-read for `saved`/`effective`/`application` before the dialog shows anything as applied.
 */
export interface ToolSubmitFeedback {
  readonly key: MemberToolSelectionKey
  readonly severity: 'success' | 'conflict' | 'rejection'
  /** The currently saved grant names and version on `conflict`; undefined on every other branch. */
  readonly currentNames?: readonly string[]
  readonly currentVersion?: number
}

export function toolSubmitFeedback(result: AgentTeamSubmitMemberToolSelectionResult): ToolSubmitFeedback {
  switch (result.kind) {
    case 'accepted': return { key: 'toolsSaved', severity: 'success' }
    case 'unchanged': return { key: 'toolsUnchanged', severity: 'success' }
    case 'conflict': return {
      key: 'toolsConflict',
      severity: 'conflict',
      currentNames: result.saved.map(grant => grant.name),
      currentVersion: result.selectionVersion,
    }
    case 'rejected': return { key: toolRejectionKey(result.reason), severity: 'rejection' }
  }
}

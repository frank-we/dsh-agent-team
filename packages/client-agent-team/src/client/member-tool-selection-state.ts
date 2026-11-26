/**
 * Member tool-catalog state expression: the one place that turns the C0
 * contract's tool-surface projection into the production copy keys the Client
 * renders (M4a).
 *
 * The same two rules as `member-model-target-state.ts` hold here:
 *
 * - It selects **keys**, never copy. The sentences live in `locales.ts`, so a
 *   state and its wording cannot drift into two authorities, and a test asserting
 *   the selection is not asserting a string it wrote itself.
 * - It reads the frozen next-contract declaration (`tool-catalog-contract.ts`);
 *   it declares no shape of its own. The option classes, the incompatibility
 *   codes, the saved-unavailable reasons, `effective`, `application` and the
 *   submit-rejection vocabularies are consumed as the Host defines them, so a
 *   widened vocabulary fails the build here instead of silently rendering a
 *   fallback.
 */
import type {
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamToolApplication,
  AgentTeamToolCatalogOption,
  AgentTeamToolEffective,
  AgentTeamToolIncompatibilityCode,
  AgentTeamSavedUnavailableReason,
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
  | 'toolRequiredRow'
  | 'toolSelectableRow'
  | 'toolLegacyRow'
  | 'toolSavedUnavailableMissing'
  | 'toolSavedUnavailableIncompatible'
  | 'toolSavedUnavailableConfirmation'
  | 'toolCorruptRow'
  | 'toolSourceUnknown'
  | 'toolVersionUnknown'
  | 'toolNoDescription'
  | 'toolIncompatibleNotToolOnly'
  | 'toolIncompatibleProviderConsumer'
  | 'toolIncompatibleDuplicateName'
  | 'toolIncompatibleDefinitionConflict'
  | 'toolIncompatibleServiceMissing'
  | 'toolIncompatibleCoexistence'
  | 'toolsCheckedMissing'
  | 'toolsSelectedTags'
  | 'toolsTagRemove'
  | 'toolSearchPlaceholder'
  | 'toolsNoMatch'
  | 'toolTagGlobal'
  | 'toolsEmptyClears'
  | 'toolsRestore'
  | 'toolsRestoreSaved'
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

/** Every incompatibility code's key. Keyed by the Host's own enum, so adding a member there is a compile error here. */
const INCOMPATIBILITY_KEYS: Record<AgentTeamToolIncompatibilityCode, MemberToolSelectionKey> = {
  'not-tool-only': 'toolIncompatibleNotToolOnly',
  'provider-consumer-required': 'toolIncompatibleProviderConsumer',
  'duplicate-name': 'toolIncompatibleDuplicateName',
  // Two codes, two questions. `duplicate-name` means this name is one the Member already carries, so its sentence
  // may say the name is taken. `definition-conflict` means the directory holds more than one candidate under this
  // name and nothing the user can see tells them apart — that sentence must never read as a taken name, or the user
  // would go looking for the other tool supposedly holding it.
  'definition-conflict': 'toolIncompatibleDefinitionConflict',
  'required-service-missing': 'toolIncompatibleServiceMissing',
  'generation-coexistence-unsafe': 'toolIncompatibleCoexistence',
}

/** Every saved-unavailable reason's key; the saved grant keeps its row instead of vanishing. */
const SAVED_UNAVAILABLE_KEYS: Record<AgentTeamSavedUnavailableReason, MemberToolSelectionKey> = {
  'source-missing': 'toolSavedUnavailableMissing',
  'source-incompatible': 'toolSavedUnavailableIncompatible',
  'confirmation-required': 'toolSavedUnavailableConfirmation',
}

/** One catalog row's class sentence: required rows state the no-revoke fact, token-less rows state keep-or-remove only. */
export function toolRowKey(option: AgentTeamToolCatalogOption): MemberToolSelectionKey {
  switch (option.kind) {
    case 'required': return 'toolRequiredRow'
    case 'selectable': return 'toolSelectableRow'
    case 'legacy': return 'toolLegacyRow'
    case 'saved-unavailable': return SAVED_UNAVAILABLE_KEYS[option.reason]
    case 'corrupt-unavailable': return 'toolCorruptRow'
    case 'incompatible': return INCOMPATIBILITY_KEYS[option.reason.code]
  }
}

/** Evidence facts a row renders when the Host proved them; anything absent renders as its own unknown sentence.
 * `incompatible` rows carry the Host's observed-source verdict, not display evidence, so they render none here. */
export function toolRowEvidence(option: AgentTeamToolCatalogOption): { readonly pluginName?: string; readonly pluginVersion?: string } {
  if (option.kind === 'required' || option.kind === 'selectable' || option.kind === 'legacy' || option.kind === 'saved-unavailable') {
    return option.sourceEvidence ?? {}
  }
  return {}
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

/**
 * Next-contract Member tool catalog shapes frozen by the C0 contract-only card
 * (architecture §8.2): durable identity, the discriminated option union, the
 * restore-default intent and the change-notification contract. Additive only —
 * the shipped `tool-selection` aliases keep their shapes until each lane
 * (M3a/M3b/M4a) switches its owner, so nothing here is wired to runtime.
 *
 * @module @contexera/dsh-agent-team/tool-catalog-contract
 */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type {
  AgentTeamMemberId,
  AgentTeamRequestId,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
} from './entities.ts'
import type { AgentTeamToolApplication, AgentTeamToolChoice, AgentTeamToolEffective } from './tool-selection.ts'

/** Process-local reference to one exact current pool candidate; never durable. */
export type AgentTeamToolCandidateRef = Branded<'AgentTeamToolCandidateRef'>

/** Opaque process-local revision of one complete options read; only restore-default sends it back. */
export type AgentTeamToolCatalogRevision = Branded<'AgentTeamToolCatalogRevision'>

/** Stable technical identity of a tool source, re-bindable across restarts; evidence is separate below. */
export type AgentTeamToolSourceIdentity =
  | { readonly kind: 'baseline'; readonly presetId: string; readonly pluginEntryId: string }
  | { readonly kind: 'global'; readonly pluginEntryId: string }
  | { readonly kind: 'pool'; readonly rowId: string }
// Only a registration observer may mint the `global` entry id: observer absent, this
// registration unobserved, or entry id missing are unverifiable → legacy, never a guess.

/** Display facts a running source proves: at least one present, or the field is omitted (renders unknown, never `"unknown"`, never identity). */
export type AgentTeamToolSourceEvidence =
  | { readonly pluginName: string; readonly pluginVersion?: string }
  | { readonly pluginName?: string; readonly pluginVersion: string }

/** A grant decoded from a pre-unified ledger, or adopted intent whose source could not be proven. */
export interface AgentTeamLegacyToolGrant {
  readonly grantRef: AgentTeamToolGrantRef
  readonly name: string
  readonly declarationDigest: string
  /** Decoded from the old ledger when it recorded one; never minted after adoption. */
  readonly sourceIdentity?: AgentTeamToolSourceIdentity
  readonly sourceEvidence?: AgentTeamToolSourceEvidence
}

/** A grant minted or adopted into the unified authority: stable identity is mandatory. */
export interface AgentTeamUnifiedToolGrant {
  readonly grantRef: AgentTeamToolGrantRef
  readonly name: string
  readonly declarationDigest: string
  readonly sourceIdentity: AgentTeamToolSourceIdentity
  /** Historical display evidence, never identity or a sufficient recovery proof. */
  readonly sourceEvidence?: AgentTeamToolSourceEvidence
}

/** A saved selection predating the unified authority; it keeps decoding and retains, but mints nothing. */
export interface AgentTeamLegacyToolSelection {
  readonly authority?: undefined
  readonly version: AgentTeamToolSelectionVersion
  readonly grants: readonly AgentTeamLegacyToolGrant[]
}

/** Unified saved selection: identity-proven grants plus adopted legacy intent that stays removable but never callable; both share one authority and version, written atomically. */
export interface AgentTeamUnifiedToolSelection {
  readonly authority: 'unified'
  readonly version: AgentTeamToolSelectionVersion
  readonly grants: readonly AgentTeamUnifiedToolGrant[]
  readonly legacyGrants: readonly AgentTeamLegacyToolGrant[]
}

/** The durable saved selection of one Member, legacy or unified. */
export type AgentTeamSavedToolSelection = AgentTeamLegacyToolSelection | AgentTeamUnifiedToolSelection

/** What a Member assembler may bind: current unified grants only — adopted legacy intent never reaches it. */
export interface AgentTeamToolBindingInput {
  readonly grants: readonly AgentTeamUnifiedToolGrant[]
}

/** The current, proven identity the Host observed for an `incompatible` row; no current observation means no `incompatible` row and never a fabricated plan item. */
export type AgentTeamToolOptionSource = AgentTeamToolSourceIdentity

/**
 * Why the observed source fails compatibility: a closed code vocabulary, with a
 * non-empty `detail` (runtime `.min(1)`); saved-grant states never appear here.
 * `duplicate-name` = a name this Member already carries; `definition-conflict` =
 * two candidates under this name the user cannot tell apart. Different sentences.
 */
export type AgentTeamToolIncompatibilityCode =
  | 'not-tool-only'
  | 'provider-consumer-required'
  | 'duplicate-name'
  | 'definition-conflict'
  | 'required-service-missing'
  | 'generation-coexistence-unsafe'

export interface AgentTeamToolIncompatibilityReason {
  readonly code: AgentTeamToolIncompatibilityCode
  readonly detail: string
}

/** Why a valid unified saved grant no longer projects a live object. */
export type AgentTeamSavedUnavailableReason = 'source-missing' | 'source-incompatible' | 'confirmation-required'

interface AgentTeamToolOptionBase {
  readonly name: string
  readonly description: string
}

/** A baseline tool this Member must always carry; it has no revocable choice. */
export interface AgentTeamRequiredToolOption extends AgentTeamToolOptionBase {
  readonly kind: 'required'
  readonly sourceIdentity?: AgentTeamToolSourceIdentity
  readonly sourceEvidence?: AgentTeamToolSourceEvidence
}

/** A current candidate the Member may newly authorize: stable identity, current candidate and token are mandatory; unknown evidence does not block it. */
export interface AgentTeamSelectableToolOption extends AgentTeamToolOptionBase {
  readonly kind: 'selectable'
  readonly sourceIdentity: AgentTeamToolSourceIdentity
  readonly sourceEvidence?: AgentTeamToolSourceEvidence
  readonly candidateRef: AgentTeamToolCandidateRef
  readonly token: AgentTeamToolSelectionToken
  readonly baselineDefault: boolean
  readonly savedGrantRef?: AgentTeamToolGrantRef
}

/** A row the Host currently observes but cannot serve; never a token carrier. */
export interface AgentTeamIncompatibleToolOption extends AgentTeamToolOptionBase {
  readonly kind: 'incompatible'
  readonly observedSource: AgentTeamToolOptionSource
  readonly reason: AgentTeamToolIncompatibilityReason
}

/** A decoded old-ledger grant row: retain or remove only, no candidate, no token. */
export interface AgentTeamLegacyToolOption extends AgentTeamToolOptionBase {
  readonly kind: 'legacy'
  readonly grantRef: AgentTeamToolGrantRef
  readonly sourceIdentity?: AgentTeamToolSourceIdentity
  readonly sourceEvidence?: AgentTeamToolSourceEvidence
}

/** A valid unified saved grant whose source went missing, incompatible or needs confirmation. */
export interface AgentTeamSavedUnavailableToolOption extends AgentTeamToolOptionBase {
  readonly kind: 'saved-unavailable'
  readonly grantRef: AgentTeamToolGrantRef
  /** Mandatory: only a valid unified grant can project this row. */
  readonly sourceIdentity: AgentTeamToolSourceIdentity
  readonly sourceEvidence?: AgentTeamToolSourceEvidence
  readonly reason: AgentTeamSavedUnavailableReason
}

/** An honest projection of a damaged unified history record; removable, never retainable. */
export interface AgentTeamCorruptUnavailableToolOption extends AgentTeamToolOptionBase {
  readonly kind: 'corrupt-unavailable'
  readonly grantRef: AgentTeamToolGrantRef
  readonly reason: 'unified-source-identity-missing'
}

/** One directory row: only `selectable` carries a token; `required` has no revocable choice and the other four can never mint one. */
export type AgentTeamToolCatalogOption =
  | AgentTeamRequiredToolOption
  | AgentTeamSelectableToolOption
  | AgentTeamIncompatibleToolOption
  | AgentTeamLegacyToolOption
  | AgentTeamSavedUnavailableToolOption
  | AgentTeamCorruptUnavailableToolOption

/** One complete options read. Availability answers "can this be newly granted", never "is it still effective". */
export interface AgentTeamMemberToolOptionsContract {
  readonly catalogRevision: AgentTeamToolCatalogRevision
  readonly saved: AgentTeamSavedToolSelection
  readonly effective: AgentTeamToolEffective
  readonly application: AgentTeamToolApplication
  readonly options: readonly AgentTeamToolCatalogOption[]
}

/** What a Human submission asks for: `replace` defends with `expectedSelectionVersion` plus per-token currentness (no revision, zero writes if any token expired); only restore-default returns the revision and the same read's complete baseline token set. */
export type AgentTeamToolSelectionIntent =
  | { readonly kind: 'replace'; readonly selected: readonly AgentTeamToolChoice[] }
  | {
      readonly kind: 'restore-baseline-defaults'
      readonly catalogRevision: AgentTeamToolCatalogRevision
      readonly baselineTokens: readonly AgentTeamToolSelectionToken[]
    }

/** A Human-only Member tool submission under the next contract; it never changes baseline capabilities. */
export interface AgentTeamMemberToolSelectionSubmission {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly expectedSelectionVersion: AgentTeamToolSelectionVersion
  readonly intent: AgentTeamToolSelectionIntent
}

/** The refusal every entry point still writing tools through Member capabilities must answer with after adoption; `skills-only` and non-tool fields keep their narrow path. */
export type AgentTeamToolCapabilityWriteRefusal = 'tool-selection-required'

/** The tool-catalog change scope as the Client subscribes: a pure kind, no caller-supplied version (the epoch is Host-owned and only a lane wires this branch into `AgentTeamChangeScope`). */
export type AgentTeamToolCatalogChangeScope = { readonly kind: 'tool-catalog' }

/** What a pool publish/remove/invalidation delivers: the Host-owned epoch version handed to the Client to re-read options and drop stale responses; no catalog payload, nothing mergeable as authority. */
export interface AgentTeamToolCatalogChangeResult {
  readonly kind: 'tool-catalog'
  readonly toolCatalogEpoch: number
}

/** How adoption resolved one old `global` identity: `proven` needs an available observer, an observed registration, a present entry id and the exact current object; every other outcome yields a `legacyGrants` entry. */
export type AgentTeamGlobalToolIdentityResolution =
  | { readonly outcome: 'proven'; readonly identity: Extract<AgentTeamToolSourceIdentity, { kind: 'global' }> }
  | { readonly outcome: 'observer-unavailable' }
  | { readonly outcome: 'registration-unobserved' }
  | { readonly outcome: 'entry-id-missing' }

/** A baseline grant adoption carried over whole: the identity is forced to the baseline branch, so pool or global rows can never ride an adoption in. */
export type AgentTeamBaselineToolGrant = Omit<AgentTeamUnifiedToolGrant, 'sourceIdentity'> & {
  readonly sourceIdentity: Extract<AgentTeamToolSourceIdentity, { kind: 'baseline' }>
}

/** How adoption resolved the full old baseline: `complete` carries every baseline grant it parsed (an empty set is a complete "no manageable baseline", not a failure); `refused` adopts nothing and the old allow＋optional paths keep serving. */
export type AgentTeamBaselineResolution =
  | { readonly outcome: 'complete'; readonly grants: readonly AgentTeamBaselineToolGrant[] }
  | { readonly outcome: 'refused'; readonly reason: 'baseline-unresolved' }

/**
 * Next-contract shapes for the Member tool catalog, frozen by the C0
 * contract-only card (architecture §8.2): durable identity, the discriminated
 * option union, the restore-default intent, and the change-notification
 * contract. These types are additive — the shipped `tool-selection` aliases
 * keep their shapes until each implementation lane (M3a/M3b/M4a) switches its
 * owner — so nothing here may be wired to runtime behavior in this card.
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

/**
 * Stable technical identity of a tool source: what a grant can be re-bound to
 * across restarts. Display evidence is a separate optional structure below, so
 * an unknown package name never degrades identity.
 */
export type AgentTeamToolSourceIdentity =
  | { readonly kind: 'baseline'; readonly presetId: string; readonly pluginEntryId: string }
  | { readonly kind: 'global'; readonly pluginEntryId: string }
  | { readonly kind: 'pool'; readonly rowId: string }
// The `global` entry id may only be minted by a registration observer; observer
// absent, this registration unobserved, or the recorded entry id missing are all
// unverifiable, so such grants stay legacy (adopted into `legacyGrants`) instead
// of guessing a `global` identity.

/**
 * Display facts a running source may prove. Absence renders unknown; the
 * string `"unknown"` is not an evidence value, and evidence is never identity
 * or a sufficient recovery proof.
 */
export interface AgentTeamToolSourceEvidence {
  readonly pluginName?: string
  readonly pluginVersion?: string
}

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

/**
 * The unified saved selection: current grants with proven identity, plus
 * adopted legacy intent that stays removable but never callable. Both
 * collections share one authority and one selection version and are written
 * atomically by one adoption operation.
 */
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

/**
 * Where an `incompatible` row's source was last observed by the Host. A
 * current observation only: an item never appears here from a future plan.
 */
export type AgentTeamToolOptionSource = AgentTeamToolSourceIdentity | { readonly kind: 'unknown' }

/** Why a currently observed source cannot serve this Member. */
export type AgentTeamToolIncompatibilityReason = 'source-missing' | 'source-incompatible' | 'confirmation-required'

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

/**
 * A current candidate the Member may newly authorize. It always has a stable
 * identity, a current candidate and an opaque token; display evidence may be
 * unknown without making it unselectable.
 */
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

/**
 * One directory row. The discriminated kind guarantees: only `selectable`
 * carries a grant token; `required` has no revocable choice; `incompatible`,
 * `legacy`, `saved-unavailable` and `corrupt-unavailable` can never mint one.
 */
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

/**
 * What a Human submission asks for. A plain `replace` carries no
 * `catalogRevision`: it defends against concurrent selection overwrite with
 * `expectedSelectionVersion` plus per-token currentness, and any expired token
 * rejects the whole submission with zero writes. Only
 * `restore-baseline-defaults` returns the revision and the complete baseline
 * token set of the same read, because it must prove the full current defaults.
 */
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

/**
 * The refusal every entry point that still writes tools through Member
 * capabilities must answer with once the unified authority has adopted a
 * Member: the old field no longer takes effect, and `skills-only` and
 * non-tool fields keep their narrow path.
 */
export type AgentTeamToolCapabilityWriteRefusal = 'tool-selection-required'

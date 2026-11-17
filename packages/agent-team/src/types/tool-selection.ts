import type {
  AgentTeamMemberId,
  AgentTeamToolSelection,
  AgentTeamOperationReceipt,
  AgentTeamRequestId,
  AgentTeamToolGrant,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
} from '../types.ts'

/** One explicit choice: preserve a saved grant, or authorize the current directory object. */
export type AgentTeamToolChoice =
  | { readonly kind: 'retain'; readonly grantRef: AgentTeamToolGrantRef }
  | { readonly kind: 'grant'; readonly token: AgentTeamToolSelectionToken }

/** Human-only narrow update of optional tools; it never changes baseline capabilities. */
export interface AgentTeamSubmitMemberToolSelectionRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly expectedSelectionVersion: AgentTeamToolSelectionVersion
  readonly selected: readonly AgentTeamToolChoice[]
}

/** Why a tool selection could not be accepted. */
export type AgentTeamToolSelectionRejection =
  | 'unauthorized'
  | 'host-not-ready'
  | 'member-unavailable'
  | 'invalid-request'
  | 'selection-expired'
  | 'tool-unavailable'
  | 'tool-conflict'

/** Current availability of an optional-tool object. */
export type AgentTeamToolAvailability =
  | { readonly kind: 'available'; readonly token: AgentTeamToolSelectionToken }
  | { readonly kind: 'unavailable'; readonly reason: 'definition-missing' | 'definition-changed' | 'conflict' | 'confirmation-required' }

/** Read-only directory metadata; unknown origin is not a compatibility verdict. */
export interface AgentTeamToolOption {
  readonly name: string
  readonly description: string
  readonly source: 'unknown'
  readonly verification: 'unverified'
  readonly availability: AgentTeamToolAvailability
}

/** Whether the current Agent is known to carry a particular optional-tool set. */
export type AgentTeamToolEffective =
  | { readonly kind: 'known'; readonly grants: readonly AgentTeamToolGrant[] }
  | { readonly kind: 'unknown' }
  | { readonly kind: 'no-live-session' }

/** How the saved tool selection relates to the current runtime effects. */
export type AgentTeamToolApplication =
  | { readonly kind: 'applied' }
  | { readonly kind: 'pending' }
  | { readonly kind: 'confirmation-required' }
  | { readonly kind: 'failed'; readonly detail: string }

/** Current tools of one Member, with saved intent separated from effective effects. */
export interface AgentTeamMemberToolOptionsRequest {
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamMemberToolOptionsResult {
  readonly saved: AgentTeamToolSelection
  readonly options: readonly AgentTeamToolOption[]
  readonly effective: AgentTeamToolEffective
  readonly application: AgentTeamToolApplication
}

/** Durable outcome independent of whether the live Agent has applied the saved grants. */
export type AgentTeamSubmitMemberToolSelectionResult =
  | { readonly kind: 'accepted'; readonly saved: readonly AgentTeamToolGrant[]; readonly selectionVersion: AgentTeamToolSelectionVersion; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly saved: readonly AgentTeamToolGrant[]; readonly selectionVersion: AgentTeamToolSelectionVersion }
  | { readonly kind: 'conflict'; readonly saved: readonly AgentTeamToolGrant[]; readonly selectionVersion: AgentTeamToolSelectionVersion }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamToolSelectionRejection }

/** One Host adoption of a Member's pre-unified tool facts: the Host resolves both halves from live sources; the ledger owns atomicity, the version fence and replay. */
export interface AgentTeamMemberToolAdoption {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly expectedSelectionVersion: AgentTeamToolSelectionVersion
  /** The exact old tools allow-list the Host resolved; any later writer conflicts. */
  readonly allowSnapshot: readonly string[]
  /** The Host's full resolution of the old effective baseline; `refused` adopts nothing. */
  readonly baseline: import('./tool-catalog-contract.ts').AgentTeamBaselineResolution
  /** Newly unified grants: every one carries a proven source identity. */
  readonly grants: readonly import('./tool-catalog-contract.ts').AgentTeamUnifiedToolGrant[]
  /** Adopted pre-unified intent whose source could not be proven: removable, never callable. */
  readonly legacyGrants: readonly import('./tool-catalog-contract.ts').AgentTeamLegacyToolGrant[]
}

/** What one adoption produced, for the caller's projection and invalidation. */
export type AgentTeamMemberToolAdoptionResult =
  | { readonly kind: 'adopted'; readonly saved: import('./tool-catalog-contract.ts').AgentTeamUnifiedToolSelection; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly saved: import('./tool-catalog-contract.ts').AgentTeamUnifiedToolSelection }
  | { readonly kind: 'refused'; readonly refusal: 'baseline-unresolved' | 'member-unavailable' | 'host-not-ready' }
  | { readonly kind: 'conflict'; readonly saved: import('./tool-catalog-contract.ts').AgentTeamSavedToolSelection; readonly selectionVersion: AgentTeamToolSelectionVersion }

/**
 * One Host resolution of a unified submission: both collections the submission
 * produced, decided by the Host from fresh sources inside the ledger queue.
 */
export type AgentTeamUnifiedToolSelectionResolution =
  | {
      readonly kind: 'resolved'
      /** Newly minted and retained grants; every one carries a proven source identity. */
      readonly grants: readonly import('./tool-catalog-contract.ts').AgentTeamUnifiedToolGrant[]
      /** Adopted intent the submission explicitly keeps; empty means the submission removed all of it. */
      readonly legacyGrants: readonly import('./tool-catalog-contract.ts').AgentTeamLegacyToolGrant[]
    }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamToolSelectionRejection }

/** Fresh outcomes of one unified submission; a replay answers its original acceptance. */
export type AgentTeamUnifiedToolSelectionOutcome =
  | { readonly kind: 'accepted'; readonly saved: import('./tool-catalog-contract.ts').AgentTeamUnifiedToolSelection; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly saved: import('./tool-catalog-contract.ts').AgentTeamUnifiedToolSelection }
  /** A request id reused with a different payload: the durable identity answers conflict, never a fresh commit. */
  | { readonly kind: 'conflict'; readonly saved: import('./tool-catalog-contract.ts').AgentTeamSavedToolSelection; readonly selectionVersion: AgentTeamToolSelectionVersion }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamToolSelectionRejection }

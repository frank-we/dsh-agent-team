/**
 * Profile authoring as the Client performs it: a request is built from the Host's own frozen revision plus the
 * fields the Human edited, and an outcome is read from the Host's answer.
 *
 * Three rules this module keeps, all of them about where a value comes from rather than about its shape:
 *
 * - Every fence (`expectedVersion`, `expectedDesiredVersion`) is a number the Host reported. A local counter would
 *   make a retry overwrite a revision the Human never saw.
 * - An edit carries the untouched fields forward **from the revision**, so saving one field cannot silently widen a
 *   tool list or drop a permission it did not mention. A new profile states its lists explicitly, because the Host
 *   reads an omitted allow-list as `unrestricted`.
 * - A refusal is a closed vocabulary, and each member of it names a next action. Copy is never parsed to guess why.
 */
import type {
  AgentTeamAgentProfile,
  AgentTeamAgentProfileConfigInput,
  AgentTeamAgentProfileModel,
  AgentTeamAgentProfileRejection,
  AgentTeamProfileRevision,
  AgentTeamMemberDesiredProfile,
  AgentTeamMemberDesiredProfileRejection,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamSetMemberDesiredProfileWireResult,
  AgentTeamMemberId,
  AgentTeamMemberProfileRejection,
  AgentTeamMemberProfileSubmission,
  AgentTeamProfileAllowList,
  AgentTeamProfileActual,
  AgentTeamProfileRevisionId,
  AgentTeamRequestId,
  AgentTeamSetMemberDesiredProfileRequest,
  AgentTeamSubmitAgentProfileRequest,
  AgentTeamSubmitAgentProfileResult,
  AgentTeamSubmitMemberProfileWireResult,
} from '@contexera/dsh-agent-team/types'

/** The fields this surface edits. Every other config field rides from the Host revision unchanged. */
export interface ProfileDraft {
  readonly name: string
  readonly persona: string
  readonly preset: string
  readonly model: AgentTeamAgentProfileModel
}

/** What an edit is anchored on: a Host profile head plus the revision its draft was derived from. */
export type ProfileDraftBase =
  | { readonly kind: 'new' }
  | {
    readonly kind: 'revision'
    readonly profile: AgentTeamAgentProfile
    readonly revision: AgentTeamProfileRevision
  }

export function isSharedProfile(profileId: string): boolean {
  return !profileId.startsWith('profile:member:')
}

const INHERIT: AgentTeamAgentProfileModel = { kind: 'inherit-host-default' }
const UNSET = { kind: 'unset' } as const

/** The same-name rule the Host enforces: trimmed and lower-cased, full/half-width kept apart, shared Profiles only. */
const profileNameKey = (name: string): string => name.trim().toLowerCase()

export function nameConflictOf(base: ProfileDraftBase, draft: ProfileDraft, profiles: readonly AgentTeamAgentProfile[]): AgentTeamAgentProfile | undefined {
  const key = profileNameKey(draft.name)
  if (base.kind === 'revision' && profileNameKey(base.revision.name) === key) return undefined
  return profiles.find(profile => profile.profileId !== (base.kind === 'revision' ? base.profile.profileId : undefined)
    && isSharedProfile(profile.profileId) && profileNameKey(profile.name) === key)
}

/** The draft an edit starts from. It reads the revision the Host froze; a new profile starts on stated defaults. */
export function draftOf(base: ProfileDraftBase): ProfileDraft {
  if (base.kind === 'new') return { name: '', persona: '', preset: '', model: INHERIT }
  return {
    name: base.revision.name,
    persona: base.revision.config.persona,
    preset: base.revision.config.preset,
    model: base.revision.config.model,
  }
}

const modelInput = (model: AgentTeamAgentProfileModel): { readonly provider: string; readonly model: string; readonly reasoningEffort?: string } | undefined =>
  model.kind === 'inherit-host-default'
    ? undefined
    : { provider: model.provider, model: model.model, ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }) }

const allowInput = (list: AgentTeamProfileAllowList): readonly string[] | undefined =>
  list.kind === 'unrestricted' ? undefined : list.allow

/**
 * The submission config for one draft. `base` decides where the unedited fields come from: a revision for an edit,
 * explicit neutral values for a new profile. An `unrestricted` list is sent as an omitted field, which is exactly
 * how the Host reads it back — round-tripping it through `[]` would narrow it into "nothing allowed".
 */
export function configInputFor(base: ProfileDraftBase, draft: ProfileDraft): AgentTeamAgentProfileConfigInput {
  const model = modelInput(draft.model)
  const source = base.kind === 'new' ? undefined : base.revision.config
  const skills = source === undefined ? [] : allowInput(source.skills)
  const tools = source === undefined ? [] : allowInput(source.tools)
  return {
    persona: draft.persona,
    preset: draft.preset,
    ...(model === undefined ? {} : { model }),
    ...(skills === undefined ? {} : { skills }),
    ...(tools === undefined ? {} : { tools }),
    permissions: source?.permissions ?? { shell: UNSET, fileWrite: UNSET, network: UNSET },
    delegation: source?.delegation ?? UNSET,
    concurrency: source?.concurrency ?? { maxParallelAttempts: UNSET },
    budget: source?.budget ?? { maxTokensPerAttempt: UNSET, maxAttemptsPerTask: UNSET },
    memoryPolicy: source?.memoryPolicy ?? { autoPublish: UNSET, requireConfirmation: UNSET },
  }
}

/**
 * A create fences on `0` because the Host compares `expectedVersion` against the head of a profile that does not
 * exist yet (`prior?.headVersion ?? 0`); an edit fences on the head version the read reported.
 */
export function agentProfileRequest(
  base: ProfileDraftBase,
  draft: ProfileDraft,
  requestId: AgentTeamRequestId,
): AgentTeamSubmitAgentProfileRequest {
  const config = configInputFor(base, draft)
  return base.kind === 'new'
    ? { requestId, expectedVersion: 0, name: draft.name, config }
    : { requestId, profileId: base.profile.profileId, expectedVersion: base.profile.headVersion, name: draft.name, config }
}

/** A Member-personal revision: the Host turns `persona` into the diff, so only the difference is submitted. */
export function memberProfileRequest(input: {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly expectedVersion: number
  readonly sourceRevisionId: AgentTeamProfileRevisionId
  readonly draft: ProfileDraft
}): AgentTeamMemberProfileSubmission {
  return {
    requestId: input.requestId,
    memberId: input.memberId,
    expectedVersion: input.expectedVersion,
    sourceRevisionId: input.sourceRevisionId,
    name: input.draft.name,
    persona: input.draft.persona,
  }
}

export function desiredProfileRequest(input: {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly revisionId: AgentTeamProfileRevisionId
  readonly expectedDesiredVersion: number
}): AgentTeamSetMemberDesiredProfileRequest {
  return {
    requestId: input.requestId,
    memberId: input.memberId,
    revisionId: input.revisionId,
    expectedDesiredVersion: input.expectedDesiredVersion,
  }
}

/**
 * A submission's outcome. `failed` is the carrier's own failure (no answer at all), which is a different fact from
 * a Host refusal and must never render as one; `conflict` carries the head the Host reported, not a local guess.
 */
export type ProfileOutcome =
  | { readonly kind: 'accepted'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
  | { readonly kind: 'unchanged'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
  | { readonly kind: 'conflict'; readonly headVersion: number }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamAgentProfileRejection | AgentTeamMemberProfileRejection }
  | { readonly kind: 'failed'; readonly detail: string }

export function outcomeOf(result: AgentTeamSubmitAgentProfileResult | AgentTeamSubmitMemberProfileWireResult): ProfileOutcome {
  switch (result.kind) {
    case 'accepted':
    case 'unchanged':
      return { kind: result.kind, profile: result.profile, revision: result.revision }
    case 'conflict':
      return { kind: 'conflict', headVersion: result.headVersion }
    case 'rejected':
      return { kind: 'rejected', reason: result.reason }
    default:
      return { kind: 'failed', detail: 'unrecognized submission answer' }
  }
}

/** The desired selection's outcome: the desired row is the Host's, never the one the Client asked for. */
export type DesiredOutcome =
  | { readonly kind: 'accepted'; readonly desired: AgentTeamMemberDesiredProfile }
  | { readonly kind: 'unchanged'; readonly desired: AgentTeamMemberDesiredProfile }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberDesiredProfileRejection }
  | { readonly kind: 'failed'; readonly detail: string }

export function desiredOutcomeOf(result: AgentTeamSetMemberDesiredProfileWireResult): DesiredOutcome {
  switch (result.kind) {
    case 'accepted':
    case 'unchanged':
      return { kind: result.kind, desired: result.desired }
    case 'conflict':
      return { kind: 'conflict' }
    case 'rejected':
      return { kind: 'rejected', reason: result.reason }
    default:
      return { kind: 'failed', detail: 'unrecognized desired answer' }
  }
}

/** Copy keys this surface selects; every one of them is landed in both locales. */
export type ProfileAuthoringKey =
  | 'profileAuthoringTitle'
  | 'profileAuthoringNew'
  | 'profileAuthoringProfiles'
  | 'profileAuthoringEmptyProfiles'
  | 'profileAuthoringRevisions'
  | 'profileAuthoringEmptyRevisions'
  | 'profileAuthoringEdit'
  | 'profileAuthoringSave'
  | 'profileAuthoringSaving'
  | 'profileAuthoringCancel'
  | 'profileAuthoringName'
  | 'profileAuthoringNameTaken'
  | 'profileAuthoringSaveBlockedByTakenName'
  | 'profileAuthoringPersona'
  | 'profileAuthoringPreset'
  | 'profileAuthoringModelInherit'
  | 'profileAuthoringModelProvider'
  | 'profileAuthoringModelName'
  | 'profileAuthoringSelectMember'
  | 'profileAuthoringMembers'
  | 'profileAuthoringEmptyMembers'
  | 'profileAuthoringDesired'
  | 'profileAuthoringDesiredUnknown'
  | 'profileAuthoringActual'
  | 'profileAuthoringNoVersion'
  | 'profileAuthoringSelect'
  | 'profileAuthoringSelected'
  | 'profileAuthoringLoading'
  | 'profileAuthoringReadFailed'
  | 'profileRecoveryConflict'
  | 'profileRecoveryUnauthorized'
  | 'profileRecoveryHostNotReady'
  | 'profileRecoveryInvalidRequest'
  | 'profileRecoveryProfileUnavailable'
  | 'profileRecoveryPresetUnavailable'
  | 'profileRecoveryReserved'
  | 'profileRecoveryMemberUnavailable'
  | 'profileRecoveryRevisionUnavailable'
  | 'profileRecoveryFailed'

const REJECTION_KEYS: Record<AgentTeamAgentProfileRejection | AgentTeamMemberProfileRejection, ProfileAuthoringKey> = {
  unauthorized: 'profileRecoveryUnauthorized',
  'host-not-ready': 'profileRecoveryHostNotReady',
  'invalid-request': 'profileRecoveryInvalidRequest',
  'profile-unavailable': 'profileRecoveryProfileUnavailable',
  'preset-unavailable': 'profileRecoveryPresetUnavailable',
  'reserved-profile': 'profileRecoveryReserved',
  'name-conflict': 'profileAuthoringSaveBlockedByTakenName',
  'member-unavailable': 'profileRecoveryMemberUnavailable',
  'revision-unavailable': 'profileRecoveryRevisionUnavailable',
}

const DESIRED_REJECTION_KEYS: Record<AgentTeamMemberDesiredProfileRejection, ProfileAuthoringKey> = {
  unauthorized: 'profileRecoveryUnauthorized',
  'host-not-ready': 'profileRecoveryHostNotReady',
  'invalid-request': 'profileRecoveryInvalidRequest',
  'member-unavailable': 'profileRecoveryMemberUnavailable',
  'revision-unavailable': 'profileRecoveryRevisionUnavailable',
}

/**
 * The next action one outcome owes the Human; `undefined` means the outcome needs none (it was accepted, or it was
 * the Host saying nothing changed). A conflict asks for a re-read, a carrier failure for a retry by the same request.
 */
export function recoveryOf(outcome: ProfileOutcome): ProfileAuthoringKey | undefined {
  switch (outcome.kind) {
    case 'accepted':
    case 'unchanged': return undefined
    case 'conflict': return 'profileRecoveryConflict'
    case 'rejected': return REJECTION_KEYS[outcome.reason]
    case 'failed': return 'profileRecoveryFailed'
  }
}

/** The desired-selection refusals are their own closed set, so they map through their own table. */
export function desiredRecoveryOf(outcome: DesiredOutcome): ProfileAuthoringKey | undefined {
  switch (outcome.kind) {
    case 'accepted':
    case 'unchanged': return undefined
    case 'conflict': return 'profileRecoveryConflict'
    case 'rejected': return DESIRED_REJECTION_KEYS[outcome.reason]
    case 'failed': return 'profileRecoveryFailed'
  }
}

/**
 * The version an edit or a selection must fence on. `undefined` means the Host reported a desired profile with no
 * version (`legacy-synthesis`), and the surface then offers a re-read instead of submitting a fence it invented.
 */
export function fenceOf(desired: AgentTeamMemberDesiredProfileResult): number | undefined {
  return desired.version
}


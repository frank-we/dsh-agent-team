/**
 * The Profile authoring service: the one place the Client holds Profile read facts and submission outcomes.
 *
 * The invariant this class exists for is non-optimism. A displayed desired profile only ever comes from a Host
 * answer, so a refused, conflicting or dropped submission leaves the last read standing rather than the value the
 * Human was hoping for. Two consequences are structural rather than stylistic:
 *
 * - Every Member read is keyed by the address it was asked for and an answer whose key is no longer the selected
 *   one is dropped, which is what keeps one Workspace's applied state from appearing under another after a switch.
 * - A submission records its outcome and nothing else; only an accepted or unchanged answer installs Host rows.
 */
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {
  AgentTeamAgentProfile,
  AgentTeamProfileRevision,
  AgentTeamAgentProfileRevisionsRequest,
  AgentTeamAgentProfileRevisionsResult,
  AgentTeamAgentProfilesResult,
  AgentTeamClientMemberStatus,
  AgentTeamMemberDesiredProfileRequest,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamMemberId,
  AgentTeamMemberProfileActualRequest,
  AgentTeamMembersRequest,
  AgentTeamMemberProfileSubmission,
  AgentTeamProfileActual,
  AgentTeamProfileId,
  AgentTeamProfileRevisionId,
  AgentTeamRequestId,
  AgentTeamSetMemberDesiredProfileRequest,
  AgentTeamSetMemberDesiredProfileWireResult,
  AgentTeamSubmitAgentProfileRequest,
  AgentTeamSubmitAgentProfileResult,
  AgentTeamSubmitMemberProfileWireResult,
} from '@contexera/dsh-agent-team/types'
import {
  agentProfileRequest,
  desiredOutcomeOf,
  memberProfileRequest,
  outcomeOf,
  type DesiredOutcome,
  type ProfileDraft,
  type ProfileDraftBase,
  type ProfileOutcome,
} from './profile-authoring.ts'

/** The address a Member read answers for. A Member's desired row is Team-wide; its applied state is per Workspace. */
export interface MemberAddress {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

export type ProfilesRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly profiles: readonly AgentTeamAgentProfile[] }
  | { readonly kind: 'failed'; readonly detail: string }

export type RevisionsRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | {
    readonly kind: 'ready'
    readonly profile: AgentTeamAgentProfile
    readonly revisions: readonly AgentTeamProfileRevision[]
  }
  | { readonly kind: 'failed'; readonly detail: string }

export type MembersRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly members: readonly AgentTeamClientMemberStatus[] }
  | { readonly kind: 'failed'; readonly detail: string }

export type MemberRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly address: MemberAddress }
  | {
    readonly kind: 'ready'
    readonly address: MemberAddress
    readonly desired: AgentTeamMemberDesiredProfileResult
    readonly actual: AgentTeamProfileActual
  }
  | { readonly kind: 'failed'; readonly address: MemberAddress; readonly detail: string }

export type SubmissionRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'submitting' }
  | { readonly kind: 'settled'; readonly outcome: ProfileOutcome }
  | { readonly kind: 'selected'; readonly outcome: DesiredOutcome }

export interface ProfileAuthoringSnapshot {
  readonly profiles: ProfilesRead
  readonly revisions: RevisionsRead
  readonly members: MembersRead
  readonly member: MemberRead
  readonly submission: SubmissionRead
}

/** The Remote calls this surface consumes, stated as functions so a test can drive the state machine alone. */
export interface ProfileAuthoringRemote {
  readonly agentProfiles: () => Promise<RemoteResult<AgentTeamAgentProfilesResult>>
  readonly agentProfileRevisions: (request: AgentTeamAgentProfileRevisionsRequest) => Promise<RemoteResult<AgentTeamAgentProfileRevisionsResult>>
  readonly memberDesiredProfile: (request: AgentTeamMemberDesiredProfileRequest) => Promise<RemoteResult<AgentTeamMemberDesiredProfileResult>>
  readonly memberProfileActual: (request: AgentTeamMemberProfileActualRequest) => Promise<RemoteResult<AgentTeamProfileActual>>
  readonly members: (request: AgentTeamMembersRequest) => Promise<RemoteResult<readonly AgentTeamClientMemberStatus[]>>
  readonly submitAgentProfile: (request: AgentTeamSubmitAgentProfileRequest) => Promise<RemoteResult<AgentTeamSubmitAgentProfileResult>>
  readonly submitMemberProfile: (request: AgentTeamMemberProfileSubmission) => Promise<RemoteResult<AgentTeamSubmitMemberProfileWireResult>>
  readonly setMemberDesiredProfile: (request: AgentTeamSetMemberDesiredProfileRequest) => Promise<RemoteResult<AgentTeamSetMemberDesiredProfileWireResult>>
}

const INITIAL: ProfileAuthoringSnapshot = {
  profiles: { kind: 'idle' },
  revisions: { kind: 'idle' },
  members: { kind: 'idle' },
  member: { kind: 'idle' },
  submission: { kind: 'idle' },
}

/** A selection attempt: either the surface had no Host version to fence on, or the Host answered. */
export type SelectionAttempt =
  | { readonly kind: 'no-fence' }
  | { readonly kind: 'settled'; readonly outcome: DesiredOutcome }

const sameAddress = (left: MemberAddress, right: MemberAddress): boolean =>
  left.memberId === right.memberId && left.workspaceId === right.workspaceId

const addressOf = (read: MemberRead): MemberAddress | undefined =>
  read.kind === 'idle' ? undefined : read.address

const detailOf = (failure: { readonly message: string }): string => failure.message

export class ProfileAuthoringService {
  private snapshot: ProfileAuthoringSnapshot = INITIAL
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly remote: ProfileAuthoringRemote,
    private readonly mintRequestId: () => AgentTeamRequestId,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): ProfileAuthoringSnapshot => this.snapshot

  dispose(): void {
    this.listeners.clear()
  }

  private update(patch: Partial<ProfileAuthoringSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  /** Whether a read's answer still addresses what the surface is showing; a superseded answer is dropped. */
  private current(address: MemberAddress): boolean {
    const read = addressOf(this.snapshot.member)
    return read !== undefined && sameAddress(read, address)
  }

  async loadProfiles(): Promise<void> {
    this.update({ profiles: { kind: 'loading' } })
    const result = await this.remote.agentProfiles()
    this.update({
      profiles: result.ok
        ? { kind: 'ready', profiles: result.value.profiles }
        : { kind: 'failed', detail: detailOf(result.error) },
    })
  }

  async loadRevisions(profileId: AgentTeamProfileId): Promise<void> {
    this.update({ revisions: { kind: 'loading' } })
    const result = await this.remote.agentProfileRevisions({ profileId })
    if (!result.ok) {
      this.update({ revisions: { kind: 'failed', detail: detailOf(result.error) } })
      return
    }
    const value = result.value
    this.update({
      revisions: value.kind === 'found'
        ? { kind: 'ready', profile: value.profile, revisions: value.revisions }
        : { kind: 'failed', detail: value.reason },
    })
  }

  async loadMembers(workspaceId: WorkspaceId): Promise<void> {
    this.update({ members: { kind: 'loading' } })
    const result = await this.remote.members({ workspaceId })
    this.update({
      members: result.ok
        ? { kind: 'ready', members: result.value }
        : { kind: 'failed', detail: detailOf(result.error) },
    })
  }

  /**
   * Read one Member's desired row and this Workspace's applied state together. They are two questions about one
   * address, so the surface shows them as one answer and a half-answer is not offered as a whole one.
   */
  async loadMember(address: MemberAddress): Promise<void> {
    this.update({ member: { kind: 'loading', address } })
    const [desired, actual] = await Promise.all([
      this.remote.memberDesiredProfile({ memberId: address.memberId }),
      this.remote.memberProfileActual({ memberId: address.memberId, workspaceId: address.workspaceId }),
    ])
    if (!this.current(address)) return
    if (!desired.ok) {
      this.update({ member: { kind: 'failed', address, detail: detailOf(desired.error) } })
      return
    }
    if (!actual.ok) {
      this.update({ member: { kind: 'failed', address, detail: detailOf(actual.error) } })
      return
    }
    this.update({ member: { kind: 'ready', address, desired: desired.value, actual: actual.value } })
  }

  /** Install the Host's own profile row: an accepted edit replaces the row it fenced on and nothing else. */
  private adoptProfile(profile: AgentTeamAgentProfile, revision: AgentTeamProfileRevision): void {
    const read = this.snapshot.profiles
    if (read.kind === 'ready') {
      const next = read.profiles.some(row => row.profileId === profile.profileId)
        ? read.profiles.map(row => row.profileId === profile.profileId ? profile : row)
        : [profile, ...read.profiles]
      this.update({ profiles: { kind: 'ready', profiles: next } })
    }
    const revisions = this.snapshot.revisions
    if (revisions.kind === 'ready' && revisions.profile.profileId === revision.profileId) {
      this.update({ revisions: { kind: 'ready', profile, revisions: [revision, ...revisions.revisions] } })
    }
  }

  private settleOutcome(outcome: ProfileOutcome): ProfileOutcome {
    if (outcome.kind === 'accepted' || outcome.kind === 'unchanged') this.adoptProfile(outcome.profile, outcome.revision)
    this.update({ submission: { kind: 'settled', outcome } })
    return outcome
  }

  /** Create or revise a Team profile. The request is minted here so the view never invents a request identity. */
  async save(base: ProfileDraftBase, draft: ProfileDraft): Promise<ProfileOutcome> {
    this.update({ submission: { kind: 'submitting' } })
    const result = await this.remote.submitAgentProfile(agentProfileRequest(base, draft, this.mintRequestId()))
    return this.settleOutcome(result.ok ? outcomeOf(result.value) : { kind: 'failed', detail: detailOf(result.error) })
  }

  /** Write the Member's personal difference on top of one Host revision; the Host owns the resulting revision. */
  async saveMemberPersonal(input: {
    readonly address: MemberAddress
    readonly sourceRevisionId: AgentTeamProfileRevisionId
    readonly expectedVersion: number
    readonly draft: ProfileDraft
  }): Promise<ProfileOutcome> {
    this.update({ submission: { kind: 'submitting' } })
    const result = await this.remote.submitMemberProfile(memberProfileRequest({
      requestId: this.mintRequestId(),
      memberId: input.address.memberId,
      expectedVersion: input.expectedVersion,
      sourceRevisionId: input.sourceRevisionId,
      draft: input.draft,
    }))
    return this.settleOutcome(result.ok ? outcomeOf(result.value) : { kind: 'failed', detail: detailOf(result.error) })
  }

  /**
   * Select a revision as the Member's desired profile. The fence is the version the read reported: with no version
   * the surface asks for a re-read instead of submitting a number it made up.
   */
  async selectDesired(address: MemberAddress, revisionId: AgentTeamProfileRevisionId): Promise<SelectionAttempt> {
    const read = this.snapshot.member
    if (read.kind !== 'ready' || !sameAddress(read.address, address)) return { kind: 'no-fence' }
    const fence = read.desired.version
    if (fence === undefined) return { kind: 'no-fence' }
    this.update({ submission: { kind: 'submitting' } })
    const result = await this.remote.setMemberDesiredProfile({
      requestId: this.mintRequestId(),
      memberId: address.memberId,
      revisionId,
      expectedDesiredVersion: fence,
    })
    const outcome: DesiredOutcome = result.ok ? desiredOutcomeOf(result.value) : { kind: 'failed', detail: detailOf(result.error) }
    if ((outcome.kind === 'accepted' || outcome.kind === 'unchanged') && this.current(address)) {
      const current = this.snapshot.member
      if (current.kind === 'ready') {
        this.update({
          member: { ...current, desired: { ...current.desired, revisionId: outcome.desired.revisionId, version: outcome.desired.version } },
        })
      }
    }
    this.update({ submission: { kind: 'selected', outcome } })
    return { kind: 'settled', outcome }
  }
}

/** The draft an edit is built from, kept beside the service so a caller never assembles a base by hand. */
export type { ProfileDraft, ProfileDraftBase }

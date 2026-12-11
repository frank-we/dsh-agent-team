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
  AgentTeamMemberResult,
  AgentTeamUpdateMemberRequest,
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
import type { ProfileOverviewAddress, ProfileOverviewRecord } from '../profile-surface.ts'
import { applicationOf, axesOf } from './profile-actual-view.ts'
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

/**
 * One Member's personal profile row: the Host's head and the complete revision it points at. It is a read of its
 * own rather than a reuse of `RevisionsRead` because expanding a shared profile's history must not overwrite what a
 * personal draft was captured from; an answer keyed to another Member is dropped like any other read.
 */
export type MemberPersonalRead =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly address: MemberAddress }
  | {
    readonly kind: 'ready'
    readonly address: MemberAddress
    readonly profile: AgentTeamAgentProfile
    readonly revision: AgentTeamProfileRevision
  }
  | { readonly kind: 'failed'; readonly address: MemberAddress; readonly detail: string }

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

/** The target a collection is judged against; unknown until this Member's own desired read answers. */
export interface OverviewTargetState {
  readonly targetRevisionId: AgentTeamProfileRevisionId
  readonly targetSource: 'durable' | 'legacy-synthesis'
}

/**
 * Every participating address of one Member, as one collection read them. The target travels with the collection
 * because it is what the rows are compared against, and a row that could not be read is stated as that: it never
 * becomes a pending or failed application the Host did not report.
 */
export type OverviewRead =
  | { readonly kind: 'idle' }
  | ({
    readonly kind: 'loading'
    readonly address: MemberAddress
  } & Partial<OverviewTargetState>)
  | ({
    readonly kind: 'ready'
    readonly address: MemberAddress
    readonly records: readonly ProfileOverviewRecord[]
  } & OverviewTargetState)
  | ({
    readonly kind: 'failed'
    readonly address: MemberAddress
    readonly detail?: string
  } & Partial<OverviewTargetState>)

export type PersonaSyncRead =
  | { readonly kind: 'idle' }
  | {
    readonly kind: 'conflict'
    readonly address: MemberAddress
    readonly handle: string
    readonly persona: string
    readonly revisionId: AgentTeamProfileRevisionId
  }
  | {
    readonly kind: 'stale'
    readonly address: MemberAddress
    readonly handle: string
    readonly persona: string
    readonly revisionId: AgentTeamProfileRevisionId
  }

export interface ProfileAuthoringSnapshot {
  readonly profiles: ProfilesRead
  readonly revisions: RevisionsRead
  readonly members: MembersRead
  readonly member: MemberRead
  readonly overview: OverviewRead
  readonly personal: MemberPersonalRead
  readonly submission: SubmissionRead
  readonly personaSync: PersonaSyncRead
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
  readonly updateMember: (request: AgentTeamUpdateMemberRequest) => Promise<RemoteResult<AgentTeamMemberResult>>
}

const INITIAL: ProfileAuthoringSnapshot = {
  profiles: { kind: 'idle' },
  revisions: { kind: 'idle' },
  members: { kind: 'idle' },
  member: { kind: 'idle' },
  overview: { kind: 'idle' },
  personal: { kind: 'idle' },
  submission: { kind: 'idle' },
  personaSync: { kind: 'idle' },
}

/** A selection attempt: either the surface had no Host version to fence on, or the Host answered. */
export type SelectionAttempt =
  | { readonly kind: 'no-fence' }
  | { readonly kind: 'conflict'; readonly persona: string; readonly revisionId: AgentTeamProfileRevisionId }
  | { readonly kind: 'settled'; readonly outcome: DesiredOutcome }

export interface MemberIdentity {
  readonly handle: string
  readonly description: string
}

const sameAddress = (left: MemberAddress, right: MemberAddress): boolean =>
  left.memberId === right.memberId && left.workspaceId === right.workspaceId

const addressOf = (read: MemberRead): MemberAddress | undefined =>
  read.kind === 'idle' ? undefined : read.address

const detailOf = (failure: { readonly message: string }): string => failure.message

/** The row identity the overview and its renderer address rows by: the Member and the Workspace itself. */
const overviewKeyOf = (address: MemberAddress, workspaceId: WorkspaceId): ProfileOverviewAddress => ({
  memberId: String(address.memberId),
  workspaceId: String(workspaceId),
})

/** One overview row from the answer the Host gave for that address; the row is the record, nothing is re-judged. */
const overviewRecordOf = (
  address: MemberAddress,
  actual: AgentTeamProfileActual,
  workspaceId: WorkspaceId = address.workspaceId,
): ProfileOverviewRecord => ({
  kind: 'record',
  key: overviewKeyOf(address, workspaceId),
  application: applicationOf(actual),
  axes: axesOf(actual),
})

export class ProfileAuthoringService {
  private snapshot: ProfileAuthoringSnapshot = INITIAL
  private readonly listeners = new Set<() => void>()
  /**
   * The collection the surface is waiting for. Every Member read and every Host-accepted selection opens a new one,
   * so an answer for a Member, an address or a target the surface already moved past is dropped instead of written.
   */
  private generation = 0
  /** The personal read's own generation: a shared history answer never supersedes it and vice versa. */
  private personalGeneration = 0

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
   * Read one Member's personal profile head and the revision it points at, keyed to the address it was asked for.
   * The personal row is short-lived and independent of the shared list: `profile:${memberId}` is the only profile
   * requested, an answer naming another profile or another Member is a failed read rather than someone else's row,
   * and a head whose revision is not in the answer is exactly that — not a revision this surface invents.
   */
  async loadMemberPersonal(address: MemberAddress): Promise<void> {
    const generation = ++this.personalGeneration
    this.update({ personal: { kind: 'loading', address } })
    const profileId = `profile:${String(address.memberId)}` as AgentTeamProfileId
    const result = await this.remote.agentProfileRevisions({ profileId })
    if (generation !== this.personalGeneration) return
    if (!result.ok) {
      this.update({ personal: { kind: 'failed', address, detail: detailOf(result.error) } })
      return
    }
    const value = result.value
    if (value.kind !== 'found') {
      this.update({ personal: { kind: 'failed', address, detail: value.reason } })
      return
    }
    if (value.profile.profileId !== profileId) {
      this.update({ personal: { kind: 'failed', address, detail: 'the answer names another profile' } })
      return
    }
    const revision = value.revisions.find(row => row.revisionId === value.profile.headRevisionId)
    if (revision === undefined) {
      this.update({ personal: { kind: 'failed', address, detail: 'the head revision is not in the answer' } })
      return
    }
    if (revision.origin.kind === 'member-local' && revision.origin.memberId !== address.memberId) {
      this.update({ personal: { kind: 'failed', address, detail: 'the revision names another member' } })
      return
    }
    this.update({ personal: { kind: 'ready', address, profile: value.profile, revision } })
  }

  /**
   * Read one Member's desired row and this Workspace's applied state together. They are two questions about one
   * address, so the surface shows them as one answer and a half-answer is not offered as a whole one. The
   * participating-address overview is collected from the same answer, so its rows are read for the same Member and
   * the same target the surface is showing.
   */
  async loadMember(address: MemberAddress): Promise<void> {
    const generation = ++this.generation
    // A submission outcome belongs to the address it was made at. Reading a different address starts a new
    // surface, so a stale "submitting" or a settled refusal from the previous one is not carried onto it.
    const previous = addressOf(this.snapshot.member)
    if (previous !== undefined && !sameAddress(previous, address)) this.update({ submission: { kind: 'idle' } })
    this.update({ member: { kind: 'loading', address }, overview: { kind: 'loading', address } })
    const [desired, actual] = await Promise.all([
      this.remote.memberDesiredProfile({ memberId: address.memberId }),
      this.remote.memberProfileActual({ memberId: address.memberId, workspaceId: address.workspaceId }),
    ])
    if (generation !== this.generation) return
    if (!desired.ok) {
      const detail = detailOf(desired.error)
      this.update({
        member: { kind: 'failed', address, detail },
        overview: { kind: 'failed', address, detail },
      })
      return
    }
    const target: OverviewTargetState = { targetRevisionId: desired.value.revisionId, targetSource: desired.value.source }
    if (!actual.ok) {
      const detail = detailOf(actual.error)
      this.update({ member: { kind: 'failed', address, detail } })
      // This address's own read failed, but the other participating addresses are still worth reading: the overview
      // states this row as its own read failure and collects the rest, rather than failing the whole set.
      await this.collectOverview(address, target, { kind: 'read-failure', key: overviewKeyOf(address, address.workspaceId), detail }, generation)
      return
    }
    this.update({ member: { kind: 'ready', address, desired: desired.value, actual: actual.value } })
    await this.collectOverview(address, target, overviewRecordOf(address, actual.value), generation)
  }

  /**
   * Collect every participating address of one Member. The participating set is the Host's own `members` answer for
   * this Workspace, found by this Member's id: a missing Member, an empty set or a set without the current address is
   * an overview that could not be read, never a defaulted single-address success. This address's own record is the
   * one the Member read already reported (or its read failure), so one collection cannot state two different things
   * about one address, and one address's failure never suppresses the rest.
   */
  private async collectOverview(
    address: MemberAddress,
    target: OverviewTargetState,
    currentRecord: ProfileOverviewRecord,
    generation: number,
  ): Promise<void> {
    this.update({ overview: { kind: 'loading', address, ...target } })
    const roster = await this.remote.members({ workspaceId: address.workspaceId })
    if (generation !== this.generation) return
    if (!roster.ok) {
      this.update({ overview: { kind: 'failed', address, ...target, detail: detailOf(roster.error) } })
      return
    }
    const member = roster.value.find(row => row.member.memberId === address.memberId)
    const participating = member?.workspaceIds ?? []
    if (member === undefined || !participating.some(id => id === address.workspaceId)) {
      this.update({ overview: { kind: 'failed', address, ...target } })
      return
    }
    const records = await Promise.all(participating.map(async workspaceId =>
      workspaceId === address.workspaceId
        ? currentRecord
        : await this.overviewRecordAt(address, workspaceId)))
    if (generation !== this.generation) return
    this.update({ overview: { kind: 'ready', address, ...target, records } })
  }

  /** One address's row. A read that failed, or an answer keyed to another address, is that row's own failure. */
  private async overviewRecordAt(address: MemberAddress, workspaceId: WorkspaceId): Promise<ProfileOverviewRecord> {
    const answer = await this.remote.memberProfileActual({ memberId: address.memberId, workspaceId })
    const key = overviewKeyOf(address, workspaceId)
    if (!answer.ok) return { kind: 'read-failure', key, detail: detailOf(answer.error) }
    const actual = answer.value
    if (actual.key.memberId !== address.memberId || actual.key.workspaceId !== workspaceId) {
      return { kind: 'read-failure', key, detail: '' }
    }
    return overviewRecordOf(address, actual, workspaceId)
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
    const generation = this.generation
    this.update({ submission: { kind: 'submitting' } })
    const result = await this.remote.submitMemberProfile(memberProfileRequest({
      requestId: this.mintRequestId(),
      memberId: input.address.memberId,
      expectedVersion: input.expectedVersion,
      sourceRevisionId: input.sourceRevisionId,
      draft: input.draft,
    }))
    const outcome = result.ok ? outcomeOf(result.value) : { kind: 'failed' as const, detail: detailOf(result.error) }
    // An answer for an address the surface already left is that address's fact: it installs nothing here and is
    // reported to the caller only.
    if (generation !== this.generation) return outcome
    this.settleOutcome(outcome)
    if (outcome.kind === 'accepted' || outcome.kind === 'unchanged') {
      // The Host's answer carries the Member's new personal head; adopt it, then re-read the desired row and this
      // address's applied state, because the accepted revision becomes the desired one and is not applied by that.
      const personal = this.snapshot.personal
      if (personal.kind === 'ready' && sameAddress(personal.address, input.address)) {
        this.update({ personal: { kind: 'ready', address: input.address, profile: outcome.profile, revision: outcome.revision } })
      }
      if (this.current(input.address)) await this.loadMember(input.address)
    }
    return outcome
  }

  private memberIdentity(address: MemberAddress): MemberIdentity | undefined {
    if (this.snapshot.members.kind !== 'ready') return undefined
    const row = this.snapshot.members.members.find(entry => entry.member.memberId === address.memberId)
    return row === undefined ? undefined : { handle: row.member.handle, description: row.member.description }
  }

  private async writePersona(input: {
    readonly address: MemberAddress
    readonly handle: string
    readonly persona: string
    readonly revisionId: AgentTeamProfileRevisionId
  }): Promise<void> {
    try {
      const result = await this.remote.updateMember({
        requestId: this.mintRequestId(),
        memberId: input.address.memberId,
        handle: input.handle,
        description: input.persona,
      })
      if (!result.ok) {
        if (this.current(input.address)) this.update({ personaSync: { kind: 'stale', ...input } })
        return
      }
      if (!this.current(input.address)) return
      this.update({ personaSync: { kind: 'idle' } })
      void this.loadMembers(input.address.workspaceId)
    } catch {
      if (this.current(input.address)) this.update({ personaSync: { kind: 'stale', ...input } })
    }
  }

  async retryPersonaSync(): Promise<void> {
    const sync = this.snapshot.personaSync
    if (sync.kind !== 'stale') return
    await this.writePersona(sync)
  }

  async overwritePersona(): Promise<void> {
    const sync = this.snapshot.personaSync
    if (sync.kind !== 'conflict') return
    await this.writePersona(sync)
  }

  keepPersona(): void {
    if (this.snapshot.personaSync.kind === 'conflict') this.update({ personaSync: { kind: 'idle' } })
  }

  private async syncPersona(address: MemberAddress, persona: string, revisionId: AgentTeamProfileRevisionId): Promise<void> {
    let identity = this.memberIdentity(address)
    if (identity === undefined) {
      await this.loadMembers(address.workspaceId)
      identity = this.memberIdentity(address)
    }
    if (identity === undefined || persona.trim() === '') return
    const operation = { address, handle: identity.handle, persona, revisionId }
    if (identity.description.trim() !== '' && identity.description.trim() !== persona.trim()) {
      this.update({ personaSync: { kind: 'conflict', ...operation } })
      return
    }
    await this.writePersona(operation)
  }

  /**
   * Select a revision as the Member's desired profile. The fence is the version the read reported: with no version
   * the surface asks for a re-read instead of submitting a number it made up. When a Profile persona is supplied,
   * the accepted selection is followed by the separate Member description write.
   */
  async selectDesired(address: MemberAddress, revisionId: AgentTeamProfileRevisionId, persona?: string): Promise<SelectionAttempt> {
    const read = this.snapshot.member
    if (read.kind !== 'ready' || !sameAddress(read.address, address)) return { kind: 'no-fence' }
    const fence = read.desired.version
    if (fence === undefined) return { kind: 'no-fence' }
    if (persona !== undefined && this.snapshot.members.kind !== 'ready') await this.loadMembers(address.workspaceId)
    const generation = this.generation
    this.update({ submission: { kind: 'submitting' }, personaSync: { kind: 'idle' } })
    const result = await this.remote.setMemberDesiredProfile({
      requestId: this.mintRequestId(),
      memberId: address.memberId,
      revisionId,
      expectedDesiredVersion: fence,
    })
    const outcome: DesiredOutcome = result.ok ? desiredOutcomeOf(result.value) : { kind: 'failed', detail: detailOf(result.error) }
    if (generation !== this.generation) return { kind: 'settled', outcome }
    if ((outcome.kind === 'accepted' || outcome.kind === 'unchanged') && this.current(address)) {
      const current = this.snapshot.member
      if (current.kind === 'ready') {
        this.update({
          member: { ...current, desired: { ...current.desired, revisionId: outcome.desired.revisionId, version: outcome.desired.version } },
        })
        // The accepted target moves the overview: what was collected for the previous target is no longer about it,
        // and a collection still in flight for it must not land under this one. A refused, conflicting or dropped
        // selection changes nothing here, so the last read still stands.
        const nextGeneration = ++this.generation
        await this.collectOverview(
          address,
          { targetRevisionId: outcome.desired.revisionId, targetSource: 'durable' },
          overviewRecordOf(address, current.actual),
          nextGeneration,
        )
      }
    }
    this.update({ submission: { kind: 'selected', outcome } })
    if ((outcome.kind === 'accepted' || outcome.kind === 'unchanged') && persona !== undefined && this.current(address)) {
      await this.syncPersona(address, persona, outcome.desired.revisionId)
    }
    return { kind: 'settled', outcome }
  }
}

/** The draft an edit is built from, kept beside the service so a caller never assembles a base by hand. */
export type { ProfileDraft, ProfileDraftBase }

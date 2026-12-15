import type { SessionId, SessionLogOffset, SessionSeq } from "@deepseek-ai/dsh-session"
import type { WorkspaceId } from "@deepseek-ai/dsh-workspace"
import type {
  AgentTeamActivityRef,
  AgentTeamOperationId,
  AgentTeamProject,
  AgentTeamProjectRef,
  AgentTeamContextCheckpointRef,
  AgentTeamHostActor,
  AgentTeamOperationBase,
  AgentTeamClaim,
  AgentTeamClaimActivity,
  AgentTeamClaimsReleasedActivity,
  AgentTeamInboxDelta,
  AgentTeamMainActivity,
  AgentTeamMainMessage,
  AgentTeamMemberId,
  AgentTeamMessage,
  AgentTeamStoredMessage,
  AgentTeamStoredThreadReadFact,
  AgentTeamTask,
  AgentTeamTaskActivity,
  AgentTeamTaskRef,
  AgentTeamTaskWhiteboard,
  AgentTeamWhiteboardActivity,
  AgentTeamWhiteboardWrite,
  AgentTeamThread,
  AgentTeamThreadAttention,
  AgentTeamThreadRef,
  AgentTeamModelSelection,
  AgentTeamReceiptRef,
  AgentTeamRequestId,
  AgentTeamManagementGrant,
  AgentTeamManagementGrantRef,
  AgentTeamManagedModelUpdateIntent,
  AgentTeamMemberCapabilities,
  AgentTeamMemberModelIntent,
  AgentTeamTargetVersion,
  StoredAgentTeamMember,
} from "./entities.ts"
import type { AgentTeamWorkspaceExecutionBinding } from "./binding.ts"
import type {
  AgentTeamAgentProfile,
  AgentTeamInitialProfile,
  AgentTeamMemberDesiredProfile,
  AgentTeamProfileRevision,
} from "./profile.ts"

export interface AgentTeamProfileCreatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/agent-profile-created'
  readonly data: { readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
}

export interface AgentTeamProfileRevisedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/agent-profile-revised'
  readonly data: { readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
}

export interface AgentTeamMemberDesiredProfileProjection {
  readonly model: AgentTeamMemberModelIntent
  readonly capabilities?: AgentTeamMemberCapabilities | undefined
  readonly targetVersion: AgentTeamTargetVersion
  readonly receipt?: AgentTeamReceiptRef | undefined
  readonly tools: 'unchanged' | 'held-by-tool-selection'
}

export interface AgentTeamMemberDesiredProfileSetOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-desired-profile-set'
  readonly data: {
    readonly desired: AgentTeamMemberDesiredProfile
    readonly adoption?: { readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
    readonly projection?: AgentTeamMemberDesiredProfileProjection
  }
}

export interface AgentTeamMemberProfileAdoptedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-profile-adopted'
  readonly data: {
    readonly profile: AgentTeamAgentProfile
    readonly revision: AgentTeamProfileRevision
    readonly desired: AgentTeamMemberDesiredProfile
    readonly adoption?: { readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
  }
}

/** The first durable operation in every Agent Team ledger. */
export interface AgentTeamInitializedOperation extends AgentTeamOperationBase {
  readonly previousOperationId: null
  readonly kind: 'team/initialized'
  readonly data: {
    readonly humanMemberId: AgentTeamMemberId
  }
}

/** Durable creation of one Project with its atomic initial memberships. */
export interface AgentTeamProjectCreatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-created'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly project: AgentTeamProject
    readonly memberIds: readonly AgentTeamMemberId[]
  }
}

/** Durable Agent Member creation with optional initial Project memberships. */
export interface AgentTeamMemberAddedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-added'
  readonly data: {
    readonly member: StoredAgentTeamMember
    readonly projectRefs: readonly AgentTeamProjectRef[]
    readonly fork?: { readonly sourceSessionId: SessionId; readonly throughSeq: number }
    readonly initialProfile?: AgentTeamInitialProfile
  }
}

export interface AgentTeamMemberBindingCreatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-binding-created'
  readonly data: { readonly binding: AgentTeamWorkspaceExecutionBinding }
}

export interface AgentTeamMemberBindingTransitionData {
  readonly binding: AgentTeamWorkspaceExecutionBinding
  readonly previousSessionId: SessionId
  readonly previousGeneration: number
}

export interface AgentTeamMemberBindingReplacedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-binding-replaced'
  readonly data: AgentTeamMemberBindingTransitionData
}

export interface AgentTeamMemberSessionResetIntentOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-reset-intent'
  readonly data: {
    readonly memberId: AgentTeamMemberId
    readonly workspaceId: WorkspaceId
    readonly previousSessionId: SessionId
    readonly previousGeneration: number
    readonly successorSessionId: SessionId
    readonly droppedInputIds: readonly string[]
    readonly liveBefore: boolean
    readonly dropped: boolean
  }
}

export interface AgentTeamMemberBindingRetiredOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-binding-retired'
  readonly data: AgentTeamMemberBindingTransitionData
}

/** Terminal end of the execution one address held: the address cannot activate from it again. */
export interface AgentTeamMemberExecutionDiscardedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-execution-discarded'
  readonly data: AgentTeamMemberBindingTransitionData
}

export interface AgentTeamMemberBindingSuspendedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-binding-suspended'
  readonly data: AgentTeamMemberBindingTransitionData
}

export interface AgentTeamMemberBindingResumedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-binding-resumed'
  readonly data: AgentTeamMemberBindingTransitionData
}

export interface AgentTeamMemberBindingRecycledOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-binding-recycled'
  readonly data: AgentTeamMemberBindingTransitionData & { readonly member: StoredAgentTeamMember; readonly inputFromSeq?: SessionLogOffset | undefined }
}

/** Durable suspension of one existing Agent Member. */
export interface AgentTeamMemberSuspendedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-suspended'
  readonly data: { readonly member: StoredAgentTeamMember }
}

/** Durable re-enablement of one suspended Agent Member. */
export interface AgentTeamMemberResumedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-resumed'
  readonly data: { readonly member: StoredAgentTeamMember }
}

/** Departure facts every releasing operation persists: released Claims, public release Activities, touched Tasks and Threads, and the consumed Inbox delta. Replay recomputes the projection from these alone. */
export interface AgentTeamReleaseSnapshot {
  /** Claims released by this operation. */
  readonly claims: readonly AgentTeamClaim[]
  /** Public release summaries for the affected Threads. */
  readonly activities: readonly AgentTeamClaimsReleasedActivity[]
  /** Open Tasks whose former accountable returned to the Human. */
  readonly transfers: readonly AgentTeamTaskActivity[]
  readonly tasks: readonly AgentTeamTask[]
  readonly threads: readonly AgentTeamThread[]
  readonly inbox: AgentTeamInboxDelta
}

/** Durable archival of one Agent Member: the Member leaves every surface while its Session log and private memory stay recoverable. */
export interface AgentTeamMemberArchivedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-archived'
  readonly data: { readonly member: StoredAgentTeamMember } & AgentTeamReleaseSnapshot
}

/** Audit record of one in-place Member session restart; no projection change (the Member keeps identity, transcript, and memory), so apply() treats it as a marker. */
export interface AgentTeamMemberSessionRestartedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-restarted'
  readonly data: { readonly member: StoredAgentTeamMember }
}

/** Legacy audit record of an in-place Member context clear (current flow: `team/member-session-renewed`). Never written; kept so existing ledgers replay. Projection state is unchanged, so apply() treats it as a marker. */
export interface AgentTeamMemberContextClearedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-context-cleared'
  readonly data: { readonly member: StoredAgentTeamMember }
}

/** Durable transition of one Member onto a fresh Session: identity, memory, and binding are kept while sessionId moves to a new Session starting from an empty context. The previous log stays on disk (archived from grouping surfaces) and the new header records it as fork lineage. */
export interface AgentTeamMemberSessionRenewedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-renewed'
  readonly data: {
    readonly member: StoredAgentTeamMember
    /** The Session the Member ran on before this renewal. */
    readonly previousSessionId: SessionId
  }
}

/** Durable model-initiated rollover of one Member onto its next context generation. The actor is the calling Member; the Host executes. The data records only the verifiable envelope (session anchors, handoff tool-result sequence, trigger); the handoff prose stays in the Member's Session log. */
export interface AgentTeamMemberSessionRolledOverOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-rolled-over'
  readonly data: {
    readonly member: StoredAgentTeamMember
    /** The Session the Member ran on before this rollover. */
    readonly previousSessionId: SessionId
    /** The fresh or seeded Session the Member transitions onto. */
    readonly newSessionId: SessionId
    /** The Session a checkpoint return was seeded from; absent on a fresh rollover, where the new Session inherits no prefix and its lineage parent is the previous active Session. */
    readonly sourceSessionId?: SessionId
    readonly sourceThroughSeq?: SessionLogOffset
    readonly handoffEventSeq: SessionSeq
    readonly checkpointRef?: AgentTeamContextCheckpointRef
    readonly trigger: 'model' | 'pressure'
  }
}

/** Legacy record of a Host-initiated recycling of one Member's Session, which kept the old log offset unanswered input replays from; no handoff prose or checkpoint lineage was copied. Never written; kept so existing ledgers replay. */
export interface AgentTeamMemberSessionRecycledOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-session-recycled'
  readonly actor: AgentTeamHostActor
  readonly data: {
    readonly member: StoredAgentTeamMember
    readonly previousSessionId: SessionId
    readonly newSessionId: SessionId
    readonly inputFromSeq?: SessionLogOffset
  }
}

/**
 * The ledger switches to a later set of validation rules from this record on. Records before it keep validating under the rules
 * they were written with; a ledger with no marker is rules version 1.
 */
export interface AgentTeamRulesVersionAdoptedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/rules-version-adopted'
  readonly actor: AgentTeamHostActor
  readonly data: { readonly version: number }
}

/** Durable Human grant of Project ownership to one Agent Member; the Human owns every Project and is never recorded. Rules version 2 and later only. The Main stream Activity tells the other owners and gives the new owner a Main stream marker. */
export interface AgentTeamProjectOwnerAddedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-owner-added'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly memberId: AgentTeamMemberId
    readonly activity: AgentTeamMainActivity
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable Human withdrawal of one Agent Member's Project ownership. Rules version 2 and later only. The removed Agent stays a Project member and gets a Main stream marker. */
export interface AgentTeamProjectOwnerRemovedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-owner-removed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly memberId: AgentTeamMemberId
    readonly activity: AgentTeamMainActivity
    readonly inbox: AgentTeamInboxDelta
    readonly transfers: readonly AgentTeamTaskActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
  }
}

/** Durable Human rename of one Project's display facts; identity refs never change. */
export interface AgentTeamProjectUpdatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-updated'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly project: AgentTeamProject
  }
}

/** Durable Human edit of one Member's mutable facts (handle, description, model). */
export interface AgentTeamMemberUpdatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-updated'
  readonly data: { readonly member: StoredAgentTeamMember }
}

/**
 * Stable identity of one route admission attempt. The attempt names the exact
 * Session/generation it prepares and the accepted target version it freezes,
 * so a cold replay claims its effects by identity, never by a bare version.
 */
export interface AgentTeamRouteAttempt {
  /** Opaque identity this attempt is known by across prepare, effect, and completion. */
  readonly attemptId: string
  readonly memberId: AgentTeamMemberId
  /** The exact live Session the attempt prepares; its log owns the effect facts. */
  readonly sessionId: SessionId
  /** The accepted target version frozen at admission; version 0 has no receipt. */
  readonly targetVersion: number
  /** Stable reference to the acceptance this attempt froze under; absent for version 0. */
  readonly receiptRef?: AgentTeamReceiptRef | undefined
  /** The intent frozen at admission — a selection, or `null` to inherit the Host default. */
  readonly intent: AgentTeamModelSelection | null
  /** The resolved route the admission froze, Host default already applied. */
  readonly route: AgentTeamModelSelection
  /** The durable actual route the attempt starts from, when one exists. */
  readonly fromRoute?: AgentTeamModelSelection | undefined
}

/** One prepared route admission attempt, durable before any external effect runs. */
export interface AgentTeamRouteAdmissionPreparedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-admission-prepared'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    readonly workspaceId: WorkspaceId
    /** Which admission branch this attempt is: only a route change migrates. */
    readonly phase: 'first' | 'same' | 'effort-only' | 'migration'
    /** Session log offset the attempt cut at; cold claims require effects after it. */
    readonly sessionCutoffSeq: number
    /** The logical admission's turn and step, so a cold claim matches the exact call. */
    readonly turn: number
    readonly step: number
    /** The safe range this attempt selected for its migration, when one did. */
    readonly range?: { readonly startSeq: number; readonly endSeq: number } | undefined
    /** Message identities of the pending input the attempt carries; never their bodies. */
    readonly pendingMessageIds: readonly string[]
  }
}

/** One attempt ended before any external effect ran (a fence stop the ledger records as stopped-before-effect). */
export interface AgentTeamRouteAdmissionStoppedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-admission-stopped'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    readonly detail: string
  }
}

/** One migration summary committed, associated by attempt identity and the real Session transaction. */
export interface AgentTeamRouteMigrationCommittedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-migration-committed'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    /** The exact compaction the parent engine committed; only it may be claimed. */
    readonly compactionId: string
    /** The Session sequences of the marker pair that proves the real transaction. */
    readonly startSeq: number
    readonly endSeq: number
    /** Whether a real persistence listener participated in the barrier that preceded this record. */
    readonly flushParticipated: boolean
  }
}

/** One real ordinary request associated with its admission attempt by durable evidence. */
export interface AgentTeamRouteRequestAssociatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-request-associated'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    /** The durable settlement that proves this call: its exact type and sequence. */
    readonly settlementType: 'assistant/message' | 'assistant/attempt'
    readonly settlementSeq: number
    /** The request header in force at settlement time: the route evidence a settlement cannot carry. */
    readonly headerSeq: number
    /** The logical admission's turn and step the settlement belongs to. */
    readonly turn: number
    readonly step: number
  }
}

export type AgentTeamRouteAdmissionPauseStage =
  | 'capacity-unknown'
  | 'summary-failed'
  | 'commit-unknown'
  | 'normal-capacity'
  | 'target-changed'
  | 'retired'

/** One admission failure paused the Member's new normal, with its structured diagnostic. */
export interface AgentTeamRouteAdmissionPausedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-admission-paused'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    /** Structured stage the failure landed in; never a raw error string alone. */
    readonly stage: AgentTeamRouteAdmissionPauseStage
    readonly detail: string
    /** Whether the paused attempt's request was dispatched; absent means unknown, which never releases. */
    readonly dispatched?: boolean
  }
}

export interface AgentTeamRouteAdmissionCancelledOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-admission-cancelled'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    readonly detail: string
  }
}

export interface AgentTeamRouteAdmissionRecoveredOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-admission-recovered'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    readonly pausedSequence: number
    readonly detail: string
  }
}

/** The user's explicit abandonment of one attempt whose effect can never be proven: a recovery, never a verdict; either an open `prepared` or `paused` attempt, never a known outcome. */
export interface AgentTeamRouteAdmissionAbandonedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/route-admission-abandoned'
  readonly data: {
    readonly attempt: AgentTeamRouteAttempt
    readonly detail: string
  }
}

export interface AgentTeamHostMemberSessionResetIntentRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHostActor
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly expectedSessionId: SessionId
  readonly expectedGeneration: number
  readonly successorSessionId: SessionId
  readonly droppedInputIds: readonly string[]
  readonly liveBefore: boolean
  readonly dropped: boolean
}

/** Host-authority write of one prepared route admission attempt. Not a Remote surface: the admission gate calls the ledger directly. */
export interface AgentTeamHostRouteAttemptRequest {
  readonly actor: AgentTeamHostActor
  readonly attempt: AgentTeamRouteAttempt
  readonly workspaceId: WorkspaceId
  readonly phase: 'first' | 'same' | 'effort-only' | 'migration'
  readonly sessionCutoffSeq: number
  readonly turn: number
  readonly step: number
  readonly range?: { readonly startSeq: number; readonly endSeq: number } | undefined
  readonly pendingMessageIds: readonly string[]
}

/**
 * Host-authority write of one attempt stopped before any external effect ran.
 * The attempt is named by identity only: the ledger stores the attempt its own
 * prepared record holds, so no later record can restate or rewrite it.
 */
export interface AgentTeamHostRouteStopRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly detail: string
}

/** Host-authority write of one migration summary's durable association with its attempt. */
export interface AgentTeamHostRouteCommitRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly compactionId: string
  readonly startSeq: number
  readonly endSeq: number
  readonly flushParticipated: boolean
}

/** Host-authority write of one real ordinary request's association with its attempt. */
export interface AgentTeamHostRouteAssociationRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly settlementType: 'assistant/message' | 'assistant/attempt'
  readonly settlementSeq: number
  /** The request header in force at settlement time: the route evidence a settlement cannot carry. */
  readonly headerSeq: number
  readonly turn: number
  readonly step: number
}

/** Host-authority write of one admission failure as a durable pause. */
export interface AgentTeamHostRouteCancelRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly detail: string
}

export interface AgentTeamHostRouteRecoveryRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly pausedSequence: number
  readonly detail: string
}

/** Host-authority write of one attempt's explicit abandonment; it names an open `prepared` or `paused` attempt, never a known outcome. */
export interface AgentTeamHostRouteAbandonRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly detail: string
}

export interface AgentTeamHostRoutePauseRequest {
  readonly actor: AgentTeamHostActor
  readonly attemptId: string
  readonly stage: 'capacity-unknown' | 'summary-failed' | 'commit-unknown' | 'normal-capacity' | 'target-changed' | 'retired'
  readonly detail: string
  /** The gate's own proof that nothing was sent; absent when it cannot prove it. */
  readonly dispatched?: boolean
}

/**
 * Durable acceptance of one Member's persistent model target through the narrow
 * Team interface (edit-Agent entry, or a legacy entry delegated by the Host).
 * The acceptance moves the Member's model fact, bumps the per-Member target
 * version, and names the receipt a retry replays; the echo onto the Member's
 * Session is derived, never stored here.
 */
export interface AgentTeamMemberModelTargetSubmittedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-model-target-submitted'
  readonly data: {
    readonly member: StoredAgentTeamMember
    /** The accepted intent: a selection, or `null` to clear the dedicated target and inherit the Host default. */
    readonly model: AgentTeamModelSelection | null
    readonly targetVersion: number
    readonly receipt: AgentTeamReceiptRef
  }
}

export interface AgentTeamMemberManagementGrantedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-management-granted'
  readonly data: {
    readonly grant: AgentTeamManagementGrant
  }
}

export interface AgentTeamMemberManagementRevokedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-management-revoked'
  readonly data: {
    readonly grantRef: AgentTeamManagementGrantRef
    readonly managerId: AgentTeamMemberId
    readonly updateTargets: readonly AgentTeamMemberId[]
  }
}

export interface AgentTeamMemberManagedModelUpdatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-managed-model-updated'
  readonly data: {
    readonly member: StoredAgentTeamMember
    readonly managerId: AgentTeamMemberId
    readonly grantRefs: readonly AgentTeamManagementGrantRef[]
    readonly intent: AgentTeamManagedModelUpdateIntent
    /** The version this acceptance created; the prior version plus one. */
    readonly targetVersion: number
    /** Stable durable reference to this acceptance; replay re-derives the same ref. */
    readonly receipt: AgentTeamReceiptRef
  }
}

/** Durable addition of one Agent Member to one Project. */
export interface AgentTeamProjectMemberAddedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-member-added'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly memberId: AgentTeamMemberId
  }
}

/** Durable removal of one Agent Member from one Project and Project-scoped cleanup. */
export interface AgentTeamProjectMemberRemovedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-member-removed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly memberId: AgentTeamMemberId
  } & AgentTeamReleaseSnapshot
}

/** Durable addition of one Workspace to a Member's participation set. Participation is a pure relation with no Session or execution semantics: the Member's Session stays rooted in its default Workspace (`member.workspaceId`, fixed at creation) and joined-Workspace collaboration is ledger work addressed by workspaceId. */
export interface AgentTeamMemberWorkspaceJoinedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-workspace-joined'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
  }
}

/** Durable withdrawal of one non-default Workspace participation. Identity, Session, and other participations survive. Active Claims on the Workspace's Threads release with public Activities and the Member's Attention and markers for them clear, so no Task stays stuck in progress and no phantom unread remains. */
export interface AgentTeamMemberWorkspaceLeftOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-workspace-left'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly memberId: AgentTeamMemberId
  } & AgentTeamReleaseSnapshot
}

/** Durable archival of one Project: it and its Threads leave every surface while facts stay recoverable. Every active Claim on its Threads releases (any owner) and affected Members' Attention and markers clear, so no Task stays stuck in progress and no phantom unread remains. */
export interface AgentTeamProjectArchivedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/project-archived'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly project: AgentTeamProject
  } & AgentTeamReleaseSnapshot
}

/** Durable top-level Message, Thread, optional Task, and initial inbox facts. */
export interface AgentTeamMessageSentOperation extends AgentTeamOperationBase {
  readonly kind: 'team/message-sent'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly mentions: readonly AgentTeamMemberId[]
    readonly message: AgentTeamMessage
    readonly task?: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable existing-Thread reply and any invitation/direct-mention facts. */
export interface AgentTeamThreadRepliedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-replied'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly mentions: readonly AgentTeamMemberId[]
    readonly message: AgentTeamMessage
    readonly task?: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable Human promotion of a taskless Thread into a real Task, announced by a structured Task activity. */
export interface AgentTeamThreadPromotedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-promoted'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly activity: AgentTeamTaskActivity
    readonly task: AgentTeamTask
    readonly whiteboard?: AgentTeamTaskWhiteboard
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable Main stream Message from a Project member and the Main stream markers it delivers. Rules version 2 and later only. */
export interface AgentTeamMainMessagePostedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/main-message-posted'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly mentions: readonly AgentTeamMemberId[]
    readonly message: AgentTeamMainMessage
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable Main stream read: the watermark an owner advances to and the markers consumed. Everything else is derived. Rules version 2 and later only. */
export interface AgentTeamMainStreamReadOperation extends AgentTeamOperationBase {
  readonly kind: 'team/main-stream-read'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly memberId: AgentTeamMemberId
    readonly readThroughSequence: number
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable Project-owner start of a discussion or Task: anchor Message, Thread, optional Task, and the creator's Attention. Replaces `team/message-sent` from rules version 2. */
export interface AgentTeamThreadStartedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-started'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly kind: 'discussion' | 'task'
    readonly mentions: readonly AgentTeamMemberId[]
    readonly anchor: AgentTeamMessage
    readonly task?: AgentTeamTask
    readonly activity?: AgentTeamTaskActivity
    /** The initial whiteboard an Agent owner carried with the Task; absent on Human starts and on every record written before it existed. */
    readonly whiteboard?: AgentTeamTaskWhiteboard
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

export interface AgentTeamClaimOperationData {
  readonly workspaceId: WorkspaceId
  readonly baseRevision: number
  readonly activity: AgentTeamClaimActivity
  readonly claim: AgentTeamClaim
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly inbox: AgentTeamInboxDelta
}

export interface AgentTeamClaimCreatedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/claim-created'
  readonly data: AgentTeamClaimOperationData
}

export interface AgentTeamClaimDoneOperation extends AgentTeamOperationBase {
  readonly kind: 'team/claim-done'
  readonly data: AgentTeamClaimOperationData
}

export interface AgentTeamClaimReleasedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/claim-released'
  readonly data: AgentTeamClaimOperationData
}

export type AgentTeamClaimChangedOperation =
  | AgentTeamClaimCreatedOperation
  | AgentTeamClaimDoneOperation
  | AgentTeamClaimReleasedOperation

/** Durable Human Task-resolution change. */
export interface AgentTeamTaskChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly activity: AgentTeamTaskActivity
    readonly task: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly claims: readonly AgentTeamClaim[]
    readonly inbox: AgentTeamInboxDelta
  }
}

export interface AgentTeamTaskWhiteboardChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-whiteboard-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly command: AgentTeamWhiteboardWrite
    readonly taskRef: AgentTeamTaskRef
    readonly thread: AgentTeamThread
    readonly whiteboard: AgentTeamTaskWhiteboard
    readonly activity?: AgentTeamWhiteboardActivity | undefined
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable transfer of Task responsibility; execution Claims are unchanged. */
export interface AgentTeamTaskAccountableChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-accountable-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly baseRevision: number
    readonly activity: AgentTeamTaskActivity
    readonly task: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

/** One private, durable Task reminder. The complete episode stays for replay and deduplication after its Inbox marker is read. */
export interface AgentTeamReminderRaisedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/reminder-raised'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly taskRef: AgentTeamTaskRef
    readonly kind: 'review-backlog' | 'stalled'
    readonly recipient: AgentTeamMemberId
    readonly baselineSequence: number
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable personal Attention follow or unfollow; it does not revise the Thread. */
export interface AgentTeamThreadAttentionChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-attention-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly action: 'follow' | 'unfollow'
    readonly memberId: AgentTeamMemberId
    readonly task?: AgentTeamTask
    readonly thread: AgentTeamThread
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable personal Attention follow or unfollow on one Project's Main stream; it revises nothing. */
export interface AgentTeamMainAttentionChangedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/main-attention-changed'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly action: 'follow' | 'unfollow'
    readonly memberId: AgentTeamMemberId
    readonly project: AgentTeamProject
    readonly inbox: AgentTeamInboxDelta
  }
}

/** Durable content of one Thread read: the watermark advanced to and the Inbox delta consumed. Everything else the read answered with is derived from the projection at read time and on replay. */
export interface AgentTeamThreadReadReceipt {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef | undefined
  readonly readThroughSequence: number
  /**
   * The Host-selected prefix bound this read acknowledged, when the caller
   * bounded one. It is not the watermark: replay re-derives the acknowledged
   * batch from the projection plus this bound. Absent means the default batch,
   * which also keeps every older receipt's meaning.
   */
  readonly selectedThroughSequence?: number | undefined
  readonly inbox: AgentTeamInboxDelta
}

export interface AgentTeamThreadReadSnapshot {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly task?: AgentTeamTask | undefined
  readonly thread: AgentTeamThread
  readonly claims: readonly AgentTeamClaim[]
  readonly anchor: AgentTeamStoredMessage
  /** Structured Member refs of the anchor Message, from its originating send operation. */
  readonly anchorMentions: readonly AgentTeamMemberId[]
  readonly facts: readonly AgentTeamStoredThreadReadFact[]
  readonly readThroughSequence: number
  readonly remainingUnreadCount: number
  readonly attention?: AgentTeamThreadAttention | undefined
  readonly inbox: AgentTeamInboxDelta
}

/** Both durable Thread-read forms: the receipt every new read writes, and the legacy snapshot. */
export type AgentTeamThreadReadData = AgentTeamThreadReadReceipt | AgentTeamThreadReadSnapshot

/** Durable one-batch read and direct-marker consumption. It does not revise the Thread. */
export interface AgentTeamThreadReadOperation extends AgentTeamOperationBase {
  readonly kind: 'team/thread-read'
  readonly data: AgentTeamThreadReadData
}

/**
 * Durable confirmation of one Member's own control receipts, addressed by the
 * original Activity or by the operation that committed them. The receipts it
 * consumed ride in the delta, so the answer is re-derivable and a retry of the
 * same request repeats it rather than consuming a second time.
 */
export interface AgentTeamControlReadReceipt {
  readonly memberId: AgentTeamMemberId
  /** The Activity this read addressed, when it named one. */
  readonly activityRef?: AgentTeamActivityRef | undefined
  /** The operation this read addressed, when it named one. */
  readonly operationId?: AgentTeamOperationId | undefined
  readonly inbox: AgentTeamInboxDelta
}

/** Durable recipient-private confirmation of control receipts. It revises no Thread, Task or Project. */
export interface AgentTeamControlReadOperation extends AgentTeamOperationBase {
  readonly kind: 'team/control-read'
  readonly data: AgentTeamControlReadReceipt
}

/** Durable irreversible Member removal and global inbox cleanup. */
export interface AgentTeamMemberRemovedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-removed'
  readonly data: { readonly member: StoredAgentTeamMember } & AgentTeamReleaseSnapshot
}

/** Durable audit record of one Member-to-Member direct message. A DM is pure delivery: no Project/Thread/revision, Inbox attention, or markers. The ledger keeps it for audit, idempotent retries, and post-compaction traceability; the wake is a transient runtime effect. */
export interface AgentTeamDmSentOperation extends AgentTeamOperationBase {
  readonly kind: 'team/dm-sent'
  readonly data: {
    readonly workspaceId: WorkspaceId
    readonly senderMemberId: AgentTeamMemberId
    readonly recipientMemberId: AgentTeamMemberId
    readonly body: string
  }
}

/** Explicit Human acceptance of one Member's optional-tool grants. */
export interface AgentTeamMemberToolSelectionSubmittedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-tool-selection-submitted'
  readonly data: {
    readonly member: StoredAgentTeamMember
    readonly submission: import('./tool-selection.ts').AgentTeamSubmitMemberToolSelectionRequest
  }
}

/** One Host adoption: the resolved baseline, the unified grants and the adopted legacy intent land in one operation under one selection version. */
export interface AgentTeamMemberToolAdoptedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-tool-adopted'
  readonly data: {
    readonly member: StoredAgentTeamMember
    /** The old allow-list the adoption resolved its baseline from; the fence a late old writer fails against. */
    readonly allowSnapshot: readonly string[]
    readonly adoption: import('./tool-selection.ts').AgentTeamMemberToolAdoption
  }
}

/**
 * One Human submission against a unified Member: the resulting selection (its
 * unified grants and the adopted legacy intent it keeps) plus the submission
 * that produced it, so a replay can compare payloads and re-derive nothing.
 */
export interface AgentTeamMemberToolSelectionReplacedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/member-tool-selection-replaced'
  readonly data: {
    readonly member: StoredAgentTeamMember
    readonly submission: import('./tool-catalog-contract.ts').AgentTeamMemberToolSelectionSubmission
  }
}

export interface AgentTeamTaskManifestRecordedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-manifest-recorded'
  readonly data: {
    readonly taskRef: AgentTeamTaskRef
    readonly manifest: import('./task-context.ts').AgentTeamInclusionManifest
  }
}

export interface AgentTeamTaskCheckpointRecordedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-checkpoint-recorded'
  readonly data: {
    readonly taskRef: AgentTeamTaskRef
    readonly checkpoint: import('./task-context.ts').AgentTeamResearchCheckpoint
  }
}

export interface AgentTeamTaskAttemptRecordedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-attempt-recorded'
  readonly data: {
    readonly taskRef: AgentTeamTaskRef
    readonly attempt: import('./task-context.ts').AgentTeamAttempt
  }
}

export interface AgentTeamTaskArtifactRecordedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-artifact-recorded'
  readonly data: {
    readonly taskRef: AgentTeamTaskRef
    readonly artifact: import('./task-context.ts').AgentTeamArtifact
  }
}

export interface AgentTeamTaskRejectionRecordedOperation extends AgentTeamOperationBase {
  readonly kind: 'team/task-rejection-recorded'
  readonly data: {
    readonly taskRef: AgentTeamTaskRef
    readonly rejection: import('./task-context.ts').AgentTeamRejection
  }
}

/** Closed union of durable Agent Team operations. */
export type AgentTeamOperation =
  | AgentTeamInitializedOperation
  | AgentTeamProjectCreatedOperation
  | AgentTeamMemberAddedOperation
  | AgentTeamMemberBindingCreatedOperation
  | AgentTeamMemberBindingReplacedOperation
  | AgentTeamMemberSessionResetIntentOperation
  | AgentTeamMemberBindingRetiredOperation
  | AgentTeamMemberExecutionDiscardedOperation
  | AgentTeamMemberBindingSuspendedOperation
  | AgentTeamMemberBindingResumedOperation
  | AgentTeamMemberBindingRecycledOperation
  | AgentTeamMemberSuspendedOperation
  | AgentTeamMemberResumedOperation
  | AgentTeamMemberArchivedOperation
  | AgentTeamMemberSessionRestartedOperation
  | AgentTeamMemberContextClearedOperation
  | AgentTeamMemberSessionRenewedOperation
  | AgentTeamMemberSessionRolledOverOperation
  | AgentTeamMemberSessionRecycledOperation
  | AgentTeamRulesVersionAdoptedOperation
  | AgentTeamProjectOwnerAddedOperation
  | AgentTeamProjectOwnerRemovedOperation
  | AgentTeamProjectUpdatedOperation
  | AgentTeamMemberUpdatedOperation
  | AgentTeamMemberModelTargetSubmittedOperation
  | AgentTeamMemberManagementGrantedOperation
  | AgentTeamMemberManagementRevokedOperation
  | AgentTeamMemberManagedModelUpdatedOperation
  | AgentTeamMemberToolSelectionSubmittedOperation
  | AgentTeamMemberToolSelectionReplacedOperation
  | AgentTeamTaskCheckpointRecordedOperation
  | AgentTeamTaskManifestRecordedOperation
  | AgentTeamTaskAttemptRecordedOperation
  | AgentTeamTaskArtifactRecordedOperation
  | AgentTeamTaskRejectionRecordedOperation
  | AgentTeamMemberToolAdoptedOperation
  | AgentTeamRouteAdmissionPreparedOperation
  | AgentTeamRouteAdmissionStoppedOperation
  | AgentTeamRouteMigrationCommittedOperation
  | AgentTeamRouteRequestAssociatedOperation
  | AgentTeamRouteAdmissionPausedOperation
  | AgentTeamRouteAdmissionCancelledOperation
  | AgentTeamRouteAdmissionRecoveredOperation
  | AgentTeamRouteAdmissionAbandonedOperation
  | AgentTeamProjectMemberAddedOperation
  | AgentTeamProjectMemberRemovedOperation
  | AgentTeamMemberWorkspaceJoinedOperation
  | AgentTeamMemberWorkspaceLeftOperation
  | AgentTeamProjectArchivedOperation
  | AgentTeamMessageSentOperation
  | AgentTeamThreadRepliedOperation
  | AgentTeamMainMessagePostedOperation
  | AgentTeamMainStreamReadOperation
  | AgentTeamThreadStartedOperation
  | AgentTeamThreadPromotedOperation
  | AgentTeamClaimCreatedOperation
  | AgentTeamClaimDoneOperation
  | AgentTeamClaimReleasedOperation
  | AgentTeamTaskChangedOperation
  | AgentTeamTaskWhiteboardChangedOperation
  | AgentTeamTaskAccountableChangedOperation
  | AgentTeamThreadAttentionChangedOperation
  | AgentTeamMainAttentionChangedOperation
  | AgentTeamThreadReadOperation
  | AgentTeamControlReadOperation
  | AgentTeamReminderRaisedOperation
  | AgentTeamMemberRemovedOperation
  | AgentTeamDmSentOperation
  | AgentTeamProfileCreatedOperation
  | AgentTeamProfileRevisedOperation
  | AgentTeamMemberDesiredProfileSetOperation
  | AgentTeamMemberProfileAdoptedOperation


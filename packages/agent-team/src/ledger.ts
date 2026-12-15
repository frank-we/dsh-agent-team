import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {
  AgentTeamActivity,
  AgentTeamActivityMarker,
  AgentTeamActivityRef,
  AgentTeamAddMemberRequest,
  AgentTeamMainActivity,
  AgentTeamMainMarker,
  AgentTeamMainMessage,
  AgentTeamMainMessagePostedOperation,
  AgentTeamMainMessageMarker,
  AgentTeamMainActivityMarker,
  AgentTeamMainStreamHistory,
  AgentTeamMainStreamHistoryRequest,
  AgentTeamMainStreamReadOperation,
  AgentTeamMainStreamReadRequest,
  AgentTeamMainStreamReadResult,
  AgentTeamMainStreamStanding,
  AgentTeamMainThreadCard,
  AgentTeamMainTimelineEntry,
  AgentTeamMainUnreadRequired,
  AgentTeamPostMainMessageCommittedResult,
  AgentTeamPostMainMessageRequest,
  AgentTeamPostMainMessageResult,
  AgentTeamStartThreadRequest,
  AgentTeamStartThreadResult,
  AgentTeamThreadStartedOperation,
  AgentTeamAttachmentId,
  AgentTeamAgentMember,
  AgentTeamActor,
  AgentTeamArchiveProjectRequest,
  AgentTeamArchiveProjectResult,
  AgentTeamArchiveMemberRequest,
  AgentTeamArchiveMemberResult,
  AgentTeamProject,
  AgentTeamChangeScope,
  AgentTeamProjectArchivedOperation,
  AgentTeamProjectCreatedOperation,
  AgentTeamProjectMemberAddedOperation,
  AgentTeamProjectMemberRemovedOperation,
  AgentTeamProjectRef,
  AgentTeamProjectUpdatedOperation,
  AgentTeamReleaseSnapshot,
  AgentTeamClaim,
  AgentTeamClaimActivity,
  AgentTeamClaimsReleasedActivity,
  AgentTeamClaimChangedOperation,
  AgentTeamClaimList,
  AgentTeamClaimRequest,
  AgentTeamClaimResult,
  AgentTeamClaimRef,
  AgentTeamCreateProjectRequest,
  AgentTeamCreateProjectResult,
  AgentTeamDirectMarker,
  AgentTeamDmRequest,
  AgentTeamDmResult,
  AgentTeamDmSentOperation,
  AgentTeamHostActor,
  AgentTeamHumanActor,
  AgentTeamInbox,
  AgentTeamInboxActor,
  AgentTeamInboxRequest,
  AgentTeamInboxDelta,
  AgentTeamInboxItem,
  AgentTeamControlFact,
  AgentTeamControlInbox,
  AgentTeamControlInboxRequest,
  AgentTeamControlItem,
  AgentTeamControlReadRequest,
  AgentTeamControlReadResult,
  AgentTeamMainInboxItem,
  AgentTeamTaskBoard,
  AgentTeamTaskBoardItem,
  AgentTeamTaskBoardRequest,
  AgentTeamInitializedOperation,
  AgentTeamJoinProjectRequest,
  AgentTeamJoinProjectResult,
  AgentTeamMemberActor,
  AgentTeamMemberAddedOperation,
  AgentTeamMemberArchivedOperation,
  AgentTeamMemberCapabilities,
  AgentTeamMemberId,
  AgentTeamMemberRemovedOperation,
  AgentTeamMemberResumedOperation,
  AgentTeamMemberSessionRecycledOperation,
  AgentTeamRulesVersionAdoptedOperation,
  AgentTeamProjectOwnerAddedOperation,
  AgentTeamProjectOwnerRemovedOperation,
  AgentTeamMemberSuspendedOperation,
  AgentTeamMemberUpdatedOperation,
  AgentTeamMemberWorkspaceJoinedOperation,
  AgentTeamMemberBindingCreatedOperation,
  AgentTeamMemberBindingReplacedOperation,
  AgentTeamMemberSessionResetIntentOperation,
  AgentTeamMemberBindingRetiredOperation,
  AgentTeamMemberExecutionDiscardedOperation,
  AgentTeamMemberBindingSuspendedOperation,
  AgentTeamMemberBindingResumedOperation,
  AgentTeamMemberBindingRecycledOperation,
  AgentTeamMemberWorkspaceLeftOperation,
  AgentTeamMessage,
  AgentTeamMessageRef,
  AgentTeamMessageSentOperation,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamOperationReceipt,
  AgentTeamRemoveProjectMemberRequest,
  AgentTeamRemoveProjectMemberResult,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamJoinWorkspaceResult,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamLeaveWorkspaceResult,
  AgentTeamRemoveMemberRequest,
  AgentTeamRemoveMemberResult,
  AgentTeamReplyRequest,
  AgentTeamReplyResult,
  AgentTeamRequestId,
  AgentTeamReminderMarker,
  AgentTeamReminderRaisedOperation,
  AgentTeamRouteAttempt,
  AgentTeamRouteAdmissionPreparedOperation,
  AgentTeamRouteAdmissionStoppedOperation,
  AgentTeamRouteMigrationCommittedOperation,
  AgentTeamRouteRequestAssociatedOperation,
  AgentTeamRouteAdmissionPausedOperation,
  AgentTeamRouteAdmissionCancelledOperation,
  AgentTeamRouteAdmissionRecoveredOperation,
  AgentTeamRouteAdmissionAbandonedOperation,
  AgentTeamHostMemberSessionResetIntentRequest,
  AgentTeamHostRouteAttemptRequest,
  AgentTeamHostRouteStopRequest,
  AgentTeamHostRouteCommitRequest,
  AgentTeamHostRouteAssociationRequest,
  AgentTeamHostRoutePauseRequest,
  AgentTeamHostRouteCancelRequest,
  AgentTeamHostRouteRecoveryRequest,
  AgentTeamHostRouteAbandonRequest,
  AgentTeamResolvedMessageRef,
  AgentTeamReadMessageRequest,
  AgentTeamReadMessageResult,
  AgentTeamResolvedTaskRef,
  AgentTeamResolvedThreadRef,
  AgentTeamMessageAttachment,
  AgentTeamSetMemberStateRequest,
  AgentTeamStaleRevision,
  AgentTeamStatus,
  AgentTeamStoredMessage,
  AgentTeamStoredThreadFact,
  AgentTeamTask,
  AgentTeamTaskActivity,
  AgentTeamTaskChangedOperation,
  AgentTeamTaskCheckpointRecordedOperation,
  AgentTeamTaskManifestRecordedOperation,
  AgentTeamTaskAttemptRecordedOperation,
  AgentTeamTaskArtifactRecordedOperation,
  AgentTeamTaskRejectionRecordedOperation,
  AgentTeamTaskRequest,
  AgentTeamTaskResult,
  AgentTeamTransferTaskRequest,
  AgentTeamTransferTaskResult,
  AgentTeamTaskRef,
  AgentTeamThread,
  AgentTeamMainAttention,
  AgentTeamMainAttentionChangedOperation,
  AgentTeamMainAttentionKey,
  AgentTeamThreadAttention,
  AgentTeamThreadAttentionChangedOperation,
  AgentTeamThreadAttentionKey,
  AgentTeamAttentionSource,
  AgentTeamThreadAttentionRequest,
  AgentTeamThreadAttentionResult,
  AgentTeamMainAttentionResult,
  AgentTeamMainAttentionStatus,
  AgentTeamThreadAttentionStatus,
  AgentTeamThreadFact,
  AgentTeamLatestThreadMaterial,
  AgentTeamThreadHistory,
  AgentTeamThreadTaskCard,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadReadFact,
  AgentTeamThreadReadData,
  AgentTeamThreadReadOperation,
  AgentTeamThreadReadReceipt,
  AgentTeamThreadReadRequest,
  AgentTeamThreadReadResult,
  AgentTeamThreadReadSnapshot,
  AgentTeamControlReadReceipt,
  AgentTeamControlReadOperation,
  AgentTeamThreadObservations,
  AgentTeamThreadObservationsRequest,
  AgentTeamThreadRef,
  AgentTeamThreadPromotedOperation,
  AgentTeamTaskAccountableChangedOperation,
  AgentTeamPromoteThreadRequest,
  AgentTeamPromoteThreadResult,
  AgentTeamThreadRepliedOperation,
  AgentTeamUnreadRequired,
  AgentTeamUpdateProjectRequest,
  AgentTeamProjectOwnerRequest,
  AgentTeamProjectOwnerResult,
  AgentTeamUpdateProjectResult,
  AgentTeamUpdateMemberRequest,
  AgentTeamMemberModelTargetSubmittedOperation,
  AgentTeamMemberDesiredProfileProjection,
  AgentTeamMemberManagementGrantedOperation,
  AgentTeamMemberManagementRevokedOperation,
  AgentTeamMemberManagedModelUpdatedOperation,
  AgentTeamMemberModelIntent,
  AgentTeamModelSelection,
  AgentTeamManagedModelPatch,
  AgentTeamManagedMemberUpdateRejection,
  AgentTeamManagedMemberUpdateRequest,
  AgentTeamManagedMemberUpdateResult,
  AgentTeamManagementField,
  AgentTeamManageInspectRequest,
  AgentTeamManageInspectResult,
  AgentTeamManageInspectTarget,
  AgentTeamManagementGrant,
  AgentTeamManagementGrantRef,
  AgentTeamManagementGrantsRequest,
  AgentTeamManagementGrantsResult,
  AgentTeamManagementRejection,
  AgentTeamGrantMemberManagementRequest,
  AgentTeamGrantMemberManagementResult,
  AgentTeamRevokeMemberManagementRequest,
  AgentTeamRevokeMemberManagementResult,
  AgentTeamReceiptRef,
  AgentTeamSubmitMemberModelTargetRequest,
  AgentTeamSubmitMemberModelTargetResult,
  AgentTeamTargetVersion,
  AgentTeamToolGrant,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionVersion,
  AgentTeamToolSelectionRejection,
  AgentTeamSubmitMemberToolSelectionRequest,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamMemberToolSelectionReplacedOperation,
  AgentTeamUnifiedToolSelection,
  AgentTeamUnifiedToolSelectionOutcome,
  AgentTeamUnifiedToolGrant,
  AgentTeamLegacyToolGrant,
  AgentTeamBaselineResolution,
  AgentTeamMemberToolAdoptedOperation,
  AgentTeamMemberToolAdoption,
  AgentTeamMemberToolAdoptionResult,
  AgentTeamMemberToolSelectionSubmittedOperation,
  AgentTeamView,
  AgentTeamViewRequest,
  AgentTeamWorkspaceExecutionBinding,
  AgentTeamAuthorizedCreateExecutionBindingRequest,
  AgentTeamCreateExecutionBindingResult,
  AgentTeamAuthorizedReplaceExecutionBindingRequest,
  AgentTeamAuthorizedRecycleExecutionBindingRequest,
  AgentTeamAuthorizedDiscardExecutionRequest,
  AgentTeamAuthorizedRetireExecutionBindingRequest,
  AgentTeamAuthorizedSetExecutionBindingStateRequest,
  AgentTeamBindingTransitionResult,
  AgentTeamExecutionTransition,
  AgentTeamOriginBootstrapIntent,
  AgentTeamTaskGate,
  AgentTeamTaskWhiteboard,
  AgentTeamWhiteboardActivity,
  AgentTeamTaskWhiteboardChangedOperation,
  AgentTeamWhiteboardWrite,
  AgentTeamWhiteboardRejection,
  AgentTeamWriteTaskWhiteboardRequest,
  AgentTeamWriteTaskWhiteboardResult,
} from './types.ts'
import { projectMember, storedMember, type StoredAgentTeamMember } from './types/entities.ts'
import type { ZodType } from 'zod'
import { INCLUSION_MANIFEST_MAX_CHARS, inclusionManifestSchema, taskArtifactSchema, taskAttemptSchema, taskCheckpointSchema, taskRejectionSchema } from './spec.ts'
import type {
  AgentTeamAuthorizedRecordTaskArtifactRequest, AgentTeamAuthorizedRecordTaskAttemptRequest, AgentTeamAuthorizedRecordTaskCheckpointRequest,
  AgentTeamAuthorizedRecordTaskRejectionRequest, AgentTeamAuthorizedRecordTaskManifestRequest,
  AgentTeamTaskContext, AgentTeamTaskContextResult,
  AgentTeamResearchCheckpoint, AgentTeamAttempt, AgentTeamArtifact, AgentTeamRejection,
  AgentTeamCheckpointSource, AgentTeamRejectionFinding, AgentTeamInclusionManifest, AgentTeamInclusionEntry,
} from './types/task-context.ts'
import type {
  AgentTeamAgentProfile,
  AgentTeamAgentProfileModel, AgentTeamAgentProfileConfig, AgentTeamInitialProfile, AgentTeamMemberDesiredProfile,
  AgentTeamProfileId, AgentTeamProfileOrigin, AgentTeamProfileRevision, AgentTeamProfileRevisionId,
  AgentTeamSetMemberDesiredProfileRequest, AgentTeamSetMemberDesiredProfileResult,
  AgentTeamSubmitAgentProfileRequest, AgentTeamSubmitAgentProfileResult,
  AgentTeamSubmitMemberProfileRequest, AgentTeamSubmitMemberProfileResult,
} from './types/profile.ts'
import { applyDiff, normalizeConfig } from './profile/agent-profile-config.ts'
import { synthesizeProfile } from './profile/profile-synthesis.ts'
import { freezeCopy } from './profile/effective-profile.ts'
import { executionTransitionFrom, originBootstrapIntentFrom } from './binding/execution-history-reads.ts'
import { formatTeamTimestamp } from './time-format.ts'
import { resolveBodyMentions } from './mentions.ts'
import { recoveryFor } from './recovery-hints.ts'
import { planTaskReminders, reviewReminderRecipient } from './task-reminders.ts'
import { affectedClaims, controlFactsFor, controlSourcesOf, ownerRecipients, taskFactRecipients, transferRecipients } from './control-receipts.ts'
import type { ControlFactSource, ControlSource } from './control-receipts.ts'
import type { AgentTeamBodyMentionCandidate } from './mentions.ts'

/** Stable Human Member identity shared by every replay of one dshHome Team. */
export const AGENT_TEAM_HUMAN_MEMBER_ID = 'member:human' as AgentTeamMemberId

/**
 * The handle the Human is addressed by in Message bodies. The body parser and
 * the Member directory both read this one constant, so a configurable display
 * name has a single place to land instead of a hard-coded literal per surface.
 */
export const AGENT_TEAM_HUMAN_HANDLE = 'human'

/** Idempotency identity of the one Host bootstrap operation. */
export const AGENT_TEAM_INITIALIZE_REQUEST_ID = 'agent-team:initialize:v1' as AgentTeamRequestId

const HUMAN_ACTOR: AgentTeamHumanActor = Object.freeze({
  kind: 'human',
  memberId: AGENT_TEAM_HUMAN_MEMBER_ID,
  handle: AGENT_TEAM_HUMAN_HANDLE,
})

/** Resolve the one Human authority owned by this Team. */
export function agentTeamHumanActor(): AgentTeamHumanActor {
  return HUMAN_ACTOR
}

const HOST_ACTOR: AgentTeamHostActor = Object.freeze({ kind: 'host', handle: 'agent-team' })

/** Finished Tasks the board keeps per Project. */
export const TASK_BOARD_FINISHED_PER_PROJECT = 5

/** Highest validation-rules version this build implements; a ledger segment without a marker is version 1. */
export const AGENT_TEAM_RULES_VERSION = 3

function freezeActor(actor: AgentTeamActor): AgentTeamActor {
  if (actor.kind === 'host') return Object.freeze({ kind: 'host', handle: actor.handle })
  if (actor.kind === 'human') return Object.freeze({ kind: 'human', memberId: actor.memberId, handle: actor.handle })
  return Object.freeze({ kind: 'member', memberId: actor.memberId, handle: actor.handle })
}

export function agentTeamHostActor(): AgentTeamHostActor {
  return HOST_ACTOR
}

/** Caller-owned payload of the idempotent Team initialization request. */
export interface AgentTeamInitializeRequest {
  readonly requestId: AgentTeamRequestId
  readonly actor: AgentTeamHumanActor
  readonly humanMemberId: AgentTeamMemberId
}

export interface AgentTeamAuthorizedCreateProjectRequest extends AgentTeamCreateProjectRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedAddMemberRequest extends AgentTeamAddMemberRequest {
  readonly actor: AgentTeamHumanActor
  readonly member: AgentTeamAgentMember
  /** The Session this Member starts on, minted by the Host at creation. */
  readonly sessionId: SessionId
  /**
   * The Host's resolution of the baseline in force at creation. Absent keeps the
   * legacy creation (no unified selection); `complete` mints the baseline grants
   * plus an empty legacy set in this same operation, and `refused` creates nothing.
   */
  readonly baseline?: AgentTeamBaselineResolution
  readonly initialProfile?: { readonly sourceRevisionId: AgentTeamProfileRevisionId; readonly modelOverride?: AgentTeamAgentProfileModel }
}

export interface AgentTeamAuthorizedSetMemberStateRequest extends AgentTeamSetMemberStateRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedSubmitAgentProfileRequest extends AgentTeamSubmitAgentProfileRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedSubmitMemberProfileRequest extends AgentTeamSubmitMemberProfileRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedSetMemberDesiredProfileRequest extends AgentTeamSetMemberDesiredProfileRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedJoinProjectRequest extends AgentTeamJoinProjectRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedRemoveProjectMemberRequest extends AgentTeamRemoveProjectMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedJoinWorkspaceRequest extends AgentTeamJoinWorkspaceRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedLeaveWorkspaceRequest extends AgentTeamLeaveWorkspaceRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamLedgerCall {
  assertCurrent(): void
  factsVisible(facts: readonly AgentTeamThreadReadFact[], thread: AgentTeamThreadRef): boolean
  mainEntriesVisible(entries: readonly AgentTeamMainTimelineEntry[], project: AgentTeamProjectRef): boolean
}

export interface AgentTeamAuthorizedPostMainMessageRequest extends AgentTeamPostMainMessageRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly resolvedAttachments?: readonly AgentTeamMessageAttachment[] | undefined
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedStartThreadRequest extends AgentTeamStartThreadRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly resolvedAttachments?: readonly AgentTeamMessageAttachment[] | undefined
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedMainStreamReadRequest extends AgentTeamMainStreamReadRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedReplyRequest extends AgentTeamReplyRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  /** Metadata the Host resolved from the attachment cache before the append. */
  readonly resolvedAttachments?: readonly AgentTeamMessageAttachment[] | undefined
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedClaimRequest extends AgentTeamClaimRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedTaskRequest extends AgentTeamTaskRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedWriteTaskWhiteboardRequest extends AgentTeamWriteTaskWhiteboardRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedTransferTaskRequest extends AgentTeamTransferTaskRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedPromoteThreadRequest extends AgentTeamPromoteThreadRequest {
  /** A Member actor is judged against the rules version: only Project owners may promote from version 2, and nobody but the Human before. */
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedThreadAttentionRequest extends AgentTeamThreadAttentionRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedThreadReadRequest extends AgentTeamThreadReadRequest {
  readonly actor: AgentTeamHumanActor | AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
  /**
   * Host-internal confirmation bound: acknowledge only the default unread
   * batch's prefix through this Thread sequence. `0` acknowledges no fact and
   * consumes no marker or Task reminder. Absent means the default batch, and a
   * stored receipt without the field keeps that same meaning on replay.
   */
  readonly selectedThroughSequence?: number | undefined
}

/** A narrow control read, with the Member authority it acts for. Only an enabled Member reads its own receipts. */
export interface AgentTeamAuthorizedControlReadRequest extends AgentTeamControlReadRequest {
  readonly actor: AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedRemoveMemberRequest extends AgentTeamRemoveMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedArchiveMemberRequest extends AgentTeamArchiveMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedUpdateProjectRequest extends AgentTeamUpdateProjectRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedProjectOwnerRequest extends AgentTeamProjectOwnerRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedArchiveProjectRequest extends AgentTeamArchiveProjectRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedUpdateMemberRequest extends AgentTeamUpdateMemberRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedSubmitMemberModelTargetRequest extends AgentTeamSubmitMemberModelTargetRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedDmRequest extends AgentTeamDmRequest {
  readonly actor: AgentTeamMemberActor
  readonly call?: AgentTeamLedgerCall | undefined
}

export interface AgentTeamAuthorizedGrantMemberManagementRequest extends AgentTeamGrantMemberManagementRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedRevokeMemberManagementRequest extends AgentTeamRevokeMemberManagementRequest {
  readonly actor: AgentTeamHumanActor
}

export interface AgentTeamAuthorizedManagedMemberUpdateRequest extends AgentTeamManagedMemberUpdateRequest {
  readonly actor: AgentTeamMemberActor
  readonly defaultRoute: AgentTeamModelSelection | null
}

export interface AgentTeamRepeatedEntityRef {
  readonly ref: string
  readonly sequence: number
  readonly operationId: AgentTeamOperationId
}

/** Construction hooks used to make durable operation creation deterministic in tests. */
export interface AgentTeamLedgerOptions {
  readonly operationId?: () => AgentTeamOperationId
  readonly occurredAt?: () => string
  readonly ref?: (kind: 'project' | 'message' | 'task' | 'thread' | 'claim' | 'activity') => string
  /**
   * Whether one unread fact is already on the named Member's model-visible
   * surface, in full. The Host supplies it: it owns the live Agent sessions,
   * the ledger owns durable state and must never reach into a runtime.
   *
   * Returning false refuses the write. A true answer exempts this one write
   * only: nothing is persisted, no watermark advances, no marker is consumed.
   */
  readonly areFactsVisible?: ((memberId: AgentTeamMemberId, facts: readonly AgentTeamThreadReadFact[], threadRef: AgentTeamThreadRef) => boolean) | undefined
  readonly areMainEntriesVisible?: ((memberId: AgentTeamMemberId, entries: readonly AgentTeamMainTimelineEntry[], projectRef: AgentTeamProjectRef) => boolean) | undefined
  /** Highest rules version to adopt and accept; defaults to `AGENT_TEAM_RULES_VERSION`. */
  readonly rulesVersion?: number
}

/** One address discard: a committed transition, or the state that made it undecidable (a refusal, never a fault). */
export type AgentTeamDiscardExecutionOutcome =
  | AgentTeamLedgerResult<AgentTeamBindingTransitionResult>
  | { readonly committed: false; readonly refused: 'not-in-recovery' | 'no-binding' | 'member-not-enabled' }

/** Internal append result indicating whether this call committed a new record. */
export interface AgentTeamLedgerResult<T> {
  readonly value: T
  readonly committed: boolean
}

/**
 * Outcome of one Thread read. A read that committed always carries the receipt
 * of the operation it wrote; a read that committed nothing — an already-read
 * Thread — answers with the current picture instead, and only a retry of a
 * read that did commit still carries that original receipt.
 */
export type AgentTeamThreadReadOutcome =
  | { readonly value: AgentTeamThreadReadResult & { readonly receipt: AgentTeamOperationReceipt }; readonly committed: true }
  | { readonly value: AgentTeamThreadReadResult; readonly committed: false }

interface AgentTeamDurableMemberResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly member: AgentTeamAgentMember
}

export type { AgentTeamDurableMemberResult }


/**
 * Everything one Thread read durably claims, plus the projection state the
 * picture derivation needs. `unread` and `attentionBefore` are derivation
 * inputs, not durable content: the receipt written to the ledger is the
 * watermark, the Inbox delta and the Thread they belong to.
 */
interface PreparedReadReceipt {
  readonly task?: AgentTeamTask | undefined
  readonly thread: AgentTeamThread
  /** Every fact unread for this reader, used to keep unread bodies out of the background window. */
  readonly unread: readonly AgentTeamThreadReadFact[]
  /** The default first 20 unread facts, or their prefix through a Host-selected bound: what this read answers with and acknowledges. */
  readonly batch: readonly AgentTeamThreadReadFact[]
  /** The Host-selected bound this receipt stores, when the caller gave one. Absent means the default batch. */
  readonly selectedThroughSequence?: number | undefined
  readonly reminders: readonly import('./types/requests-results.ts').AgentTeamInboxReminder[]
  readonly attentionBefore?: AgentTeamThreadAttention | undefined
  readonly readThroughSequence: number
  readonly attention?: AgentTeamThreadAttention | undefined
  readonly consumedDirectMarkers: readonly AgentTeamDirectMarker[]
  readonly inbox: AgentTeamInboxDelta
}

interface PreparedRead extends PreparedReadReceipt {
  readonly whiteboard?: AgentTeamTaskWhiteboard | undefined
  readonly claims: readonly AgentTeamClaim[]
  readonly anchor: AgentTeamMessage
  readonly anchorMentions: readonly AgentTeamMemberId[]
  readonly facts: readonly AgentTeamThreadReadFact[]
  readonly remainingUnreadCount: number
  readonly earlierFactCount: number
}

interface Projection {
  readonly byRequest: Map<AgentTeamRequestId, AgentTeamOperation>
  readonly byOperation: Map<AgentTeamOperationId, AgentTeamOperation>
  readonly ordered: AgentTeamOperation[]
  /** Committing instant per ledger sequence, so a fact's instant is a lookup rather than an index into `ordered`. */
  readonly occurredAtBySequence: Map<number, string>
  readonly projects: Map<AgentTeamProjectRef, AgentTeamProject>
  readonly members: Map<AgentTeamMemberId, AgentTeamAgentMember>
  /** Member ↔ Workspace participation relation: the Workspace authorization set, seeded by member-added with the Member's default Workspace. */
  readonly participations: Map<AgentTeamMemberId, Set<WorkspaceId>>
  readonly executionBindings: Map<string, AgentTeamWorkspaceExecutionBinding>
  readonly agentProfiles: Map<AgentTeamProfileId, AgentTeamAgentProfile>
  readonly agentProfileRevisions: Map<AgentTeamProfileRevisionId, AgentTeamProfileRevision>
  readonly desiredProfiles: Map<AgentTeamMemberId, AgentTeamMemberDesiredProfile>
  readonly bindingRecycles: Map<string, AgentTeamMemberBindingRecycledOperation>
  readonly memberships: Map<AgentTeamProjectRef, Set<AgentTeamMemberId>>
  readonly claims: Map<AgentTeamClaimRef, AgentTeamClaim>
  readonly tasks: Map<AgentTeamTaskRef, AgentTeamTask>
  readonly threads: Map<AgentTeamThreadRef, AgentTeamThread>
  readonly attention: Map<string, AgentTeamThreadAttention>
  readonly directMarkers: Map<string, AgentTeamDirectMarker>
  readonly activityMarkers: Map<string, AgentTeamActivityMarker>
  readonly reminderMarkers: Map<string, AgentTeamReminderMarker>
  /** Complete reminder episodes, including consumed markers, for durable deduplication. */
  readonly reminderEpisodes: Map<string, AgentTeamReminderRaisedOperation>
  readonly taskContexts: Map<AgentTeamTaskRef, AgentTeamTaskContext>
  readonly taskWhiteboards: Map<AgentTeamTaskRef, AgentTeamTaskWhiteboard>
  /** Current Task status and the operation that entered it; ordinary replies do not move this baseline. */
  readonly taskStatusBaselines: Map<AgentTeamTaskRef, { readonly status: AgentTeamTask['status']; readonly sequence: number }>
  /** Derived read indexes; rebuilt by replay, never a second durable authority. */
  readonly orderedFacts: AgentTeamThreadFact[]
  /** Claims per Task, in the order `claims` first took them: the bucket that keeps a per-Task read from walking every Claim. */
  readonly claimsByTask: Map<AgentTeamTaskRef, AgentTeamClaim[]>
  readonly claimCreatedSequenceByRef: Map<AgentTeamClaimRef, number>
  readonly factsByThread: Map<AgentTeamThreadRef, AgentTeamThreadFact[]>
  /** Owning Project of each Thread, established by the anchor Message and immutable afterwards. */
  readonly projectRefByThread: Map<AgentTeamThreadRef, AgentTeamProjectRef>
  /** Structured mention refs per Message, derived from the originating send operations. */
  readonly mentionsByMessage: Map<AgentTeamMessageRef, readonly AgentTeamMemberId[]>
  readonly messageCountByThread: Map<AgentTeamThreadRef, number>
  /** Ref index over the Message facts, written by `appendMessageFact` alone. */
  readonly messagesByRef: Map<AgentTeamMessageRef, AgentTeamMessage>
  readonly attentionByThread: Map<AgentTeamThreadRef, Set<AgentTeamMemberId>>
  readonly sessionTransitions: Map<AgentTeamMemberId, { readonly previousSessionId: SessionId; readonly targetSessionId: SessionId; readonly inputFromSeq?: SessionLogOffset }>
  /** Top-level anchor Message per Thread; the first topLevel Message wins. */
  readonly anchorByThread: Map<AgentTeamThreadRef, AgentTeamMessage>
  /** Display ordinal per Task, in per-Project creation order; workspace filtering happens at read time. */
  readonly taskNumberByTask: Map<AgentTeamTaskRef, number>
  readonly taskCountByProject: Map<AgentTeamProjectRef, number>
  /** Threads each Member follows — the reverse of attentionByThread, for per-reader Inbox candidates. */
  readonly attentionThreadsByMember: Map<AgentTeamMemberId, Set<AgentTeamThreadRef>>
  /** Threads each Member has written a Message in; participation is what the recent slice admits. */
  readonly threadsByWriter: Map<AgentTeamMemberId, Set<AgentTeamThreadRef>>
  /** Direct markers bucketed per recipient Member and Thread, kept sorted by sequence. */
  readonly directMarkersByMember: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamDirectMarker[]>>
  /** Activity markers bucketed per recipient Member and Thread, kept sorted by sequence. */
  readonly activityMarkersByMember: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamActivityMarker[]>>
  readonly reminderMarkersByMember: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamReminderMarker[]>>
  /** Replay-order Attention observations per Thread, appended by committed Inbox deltas only. */
  readonly observationsByThread: Map<AgentTeamThreadRef, AgentTeamAttentionObservation[]>
  /** Rules version the next record is validated under: the newest marker replayed so far, else 1. */
  rulesVersion: number
  /** Agent owners per Project with the sequence that made each one an owner; the Human owns every Project and is never stored. */
  readonly owners: Map<AgentTeamProjectRef, Map<AgentTeamMemberId, number>>
  /** Members named by a mention anywhere in each Project; one input to rules-version-2 Project membership. */
  readonly mentionedByProject: Map<AgentTeamProjectRef, Set<AgentTeamMemberId>>
  /** Main stream entries per Project in ledger order: Messages, owner Activities, and one card source per Thread anchor. */
  readonly mainSourcesByProject: Map<AgentTeamProjectRef, MainSource[]>
  /** Main Messages and Activities by their ref, for marker validation and reply targets. */
  readonly mainSourceByRef: Map<string, MainSource>
  readonly mainMarkers: Map<string, AgentTeamMainMarker>
  /** Main stream markers bucketed per recipient Member and Project, kept sorted by sequence. */
  readonly mainMarkersByMember: Map<AgentTeamMemberId, Map<AgentTeamProjectRef, AgentTeamMainMarker[]>>
  /** Current Main stream Attention per Member and Project; absence means the Main stream's ordinary updates never reach this Member. */
  readonly mainAttention: Map<string, AgentTeamMainAttention>
  /** The Human's own Main stream read watermark per Project. The Human's attention is derived, so its read state is the one piece that must be stored. */
  readonly humanMainWatermarks: Map<AgentTeamProjectRef, number>
  /** Live recipient-private control receipts, keyed by Member and original fact identity. */
  readonly controlFacts: Map<string, AgentTeamControlFact>
  /** Control receipts bucketed per Member and Thread, kept sorted by sequence for stable ordering. */
  readonly controlFactsByMember: Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamControlFact[]>>
  /** The model the Human chose when the Member was created from a Profile revision; the projection prefers it only while no explicit target exists. */
  readonly profileModelOverrides: Map<AgentTeamMemberId, AgentTeamAgentProfileModel>
  /** Per-Member monotonic version of the durable model target; 0 means no target has been accepted yet. */
  readonly modelTargetVersions: Map<AgentTeamMemberId, number>
  /** Receipt ref of the operation that produced each Member's current model target; absent before the first acceptance. */
  readonly modelTargetReceipts: Map<AgentTeamMemberId, AgentTeamReceiptRef>
  /**
   * Members whose model the Human set explicitly in the editor. Replay rebuilds it from the one accepting fold, so it is
   * projection state rather than a cache: a later Profile revision choice must not overwrite the Human's own selection.
   */
  readonly explicitModelTargets: Set<AgentTeamMemberId>
  readonly managementGrants: Map<AgentTeamManagementGrantRef, AgentTeamManagementGrant>
  /**
   * Route admission attempts folded from the ledger's own operations, keyed by
   * attempt identity. Derived cache only: every fact re-derives on replay, and
   * nothing here is a second authority — the operations are the record.
   */
  readonly routeAttempts: Map<string, RouteAttemptFoldState>
  readonly sessionResets: Map<string, readonly MemberSessionResetFold[]>
  readonly resetSettlements: Map<string, SessionId>
}

const resetSettlementKey = (resetKey: string, previousSessionId: SessionId, previousGeneration: number): string =>
  `${resetKey}\n${String(previousSessionId)}\n${previousGeneration}`

export interface MemberSessionResetFold {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly previousSessionId: SessionId
  readonly previousGeneration: number
  readonly successorSessionId: SessionId
  readonly droppedInputIds: readonly string[]
  readonly liveBefore: boolean
  readonly dropped: boolean
}

/** One route admission attempt as the fold currently derives it from the operations seen. */
export interface RouteAttemptFoldState {
  readonly attempt: AgentTeamRouteAttempt
  /** The Workspace the prepared operation recorded: only that address may read this history back. */
  readonly workspaceId: WorkspaceId
  readonly phase: 'first' | 'same' | 'effort-only' | 'migration'
  readonly sessionCutoffSeq: number
  readonly turn: number
  readonly step: number
  /** The safe range this attempt selected before its effect ran, when one did. */
  readonly range?: { readonly startSeq: number; readonly endSeq: number }
  readonly pendingMessageIds: readonly string[]
  /** How far the attempt has durably progressed; terminal states stop further progress. */
  readonly status: 'prepared' | 'stopped' | 'committed' | 'associated' | 'paused' | 'cancelled' | 'recovered' | 'abandoned'
  readonly compactionId?: string
  readonly startSeq?: number
  readonly endSeq?: number
  readonly flushParticipated?: boolean
  readonly headerSeq?: number
  readonly stage?: string
  readonly detail?: string
  /** The dispatch verdict the pause recorded; absent means unknown. */
  readonly dispatched?: boolean
  /** The ledger sequence of the pause record itself, derived on replay; absent for a RAM-only latch. */
  readonly pausedSequence?: number
  readonly settlementType?: 'assistant/message' | 'assistant/attempt'
  readonly settlementSeq?: number
}

/** Kinds a rules-version-1 segment rejects (owner operations carry their own check), and the one kind version 2 stops writing. */
const V2_ONLY_KINDS: readonly string[] = ['team/main-message-posted', 'team/main-stream-read', 'team/thread-started', 'team/task-accountable-changed', 'team/reminder-raised']
const REPLACED_AT_V2_KINDS: readonly string[] = ['team/message-sent']

/** One entry of a reader's unread Main stream: why it is unread (ordinary owner unread, a marker, or both). */
interface MainUnreadItem {
  readonly source: MainSource
  readonly ordinary: boolean
  readonly direct: boolean
}

/** Entries a Main stream read answers with; the read still acknowledges everything through its sequence. */
const MAIN_READ_PAGE_SIZE = 20

/** One Main stream entry before projection into a timeline entry. A Thread source is a card; `unreadable` marks the v2 discussion anchors that count as unread. */
type MainSource =
  | { readonly kind: 'message'; readonly sequence: number; readonly message: AgentTeamMainMessage }
  | { readonly kind: 'activity'; readonly sequence: number; readonly activity: AgentTeamMainActivity }
  | { readonly kind: 'thread'; readonly sequence: number; readonly threadRef: AgentTeamThreadRef; readonly unreadable: boolean; readonly hidden?: boolean }

/** Minimal replay-time Attention observation; the read projection adds the current Task ref. */
interface AgentTeamAttentionObservation {
  readonly sequence: number
  readonly memberId: AgentTeamMemberId
  readonly action: 'follow' | 'unfollow'
}

/**
 * Operation kinds whose durable record is history alone: they must replay, but
 * they move no projection state, so replay skips them after indexing the
 * operation itself. The predicate form is load-bearing — the exhaustiveness
 * assert at the end of `applyTo` only accepts the kinds this excludes if the
 * check narrows the operation itself, not merely its `kind`.
 */
const AUDIT_ONLY_KINDS = [
  'team/member-session-restarted',
  'team/member-context-cleared',
  'team/dm-sent',
] as const satisfies readonly AgentTeamOperation['kind'][]

function isAuditOnlyOperation(operation: AgentTeamOperation): operation is Extract<AgentTeamOperation, { kind: typeof AUDIT_ONLY_KINDS[number] }> {
  return (AUDIT_ONLY_KINDS as readonly string[]).includes(operation.kind)
}

function emptyProjection(): Projection {
  return { byRequest: new Map(), byOperation: new Map(), ordered: [], occurredAtBySequence: new Map(), projects: new Map(), members: new Map(), participations: new Map(), memberships: new Map(),
    claims: new Map(), tasks: new Map(), threads: new Map(), attention: new Map(), directMarkers: new Map(), activityMarkers: new Map(),
    executionBindings: new Map(), bindingRecycles: new Map(),
    reminderMarkers: new Map(), reminderEpisodes: new Map(), taskStatusBaselines: new Map(), orderedFacts: [], claimsByTask: new Map(), claimCreatedSequenceByRef: new Map(), taskContexts: new Map(), taskWhiteboards: new Map(), factsByThread: new Map(), projectRefByThread: new Map(), mentionsByMessage: new Map(), messageCountByThread: new Map(),
    messagesByRef: new Map(),
    attentionByThread: new Map(), sessionTransitions: new Map(),
    anchorByThread: new Map(), taskNumberByTask: new Map(), taskCountByProject: new Map(), attentionThreadsByMember: new Map(),
    threadsByWriter: new Map(),
    directMarkersByMember: new Map(), activityMarkersByMember: new Map(), reminderMarkersByMember: new Map(), observationsByThread: new Map(), rulesVersion: 1, owners: new Map(), mentionedByProject: new Map(),
    mainSourcesByProject: new Map(), mainSourceByRef: new Map(), mainMarkers: new Map(), mainMarkersByMember: new Map(), mainAttention: new Map(), humanMainWatermarks: new Map(),
    controlFacts: new Map(), controlFactsByMember: new Map(),
    profileModelOverrides: new Map(), modelTargetVersions: new Map(), modelTargetReceipts: new Map(), explicitModelTargets: new Set(), managementGrants: new Map(), routeAttempts: new Map(), sessionResets: new Map(), resetSettlements: new Map(),
    agentProfiles: new Map(), agentProfileRevisions: new Map(), desiredProfiles: new Map() }
}

/** Exhaustiveness guard for the closed operation union: adding a kind must update every dispatch. */
function assertUnhandledKind(operation: never): never {
  throw new Error(`agent-team ledger does not handle operation kind '${(operation as AgentTeamOperation).kind}'`)
}

// Bounds the schema cannot enforce: the ledger is where a hand-edited record is refused.
const WHITEBOARD_GOAL_MAX_CHARS = 600
const WHITEBOARD_GATE_MAX_ROWS = 20
const WHITEBOARD_GATE_MAX_CHARS = 200
const WHITEBOARD_ATTEMPT_MAX_CHARS = 600

function freezeWhiteboardWrite(write: AgentTeamWhiteboardWrite): AgentTeamWhiteboardWrite {
  if (write.kind === 'appendAttempt') return Object.freeze({ kind: 'appendAttempt' as const, text: write.text.trim() })
  return write.kind === 'define'
    ? Object.freeze({ kind: 'define' as const, goal: write.goal.trim(), gates: Object.freeze(write.gates.map(label => label.trim())) })
    : Object.freeze({ kind: 'tick' as const, gateId: write.gateId, checked: write.checked,
      ...(write.version === undefined ? {} : { version: write.version }) })
}

/** The one definition shape, applied by Task creation and the define writer alike: the trimmed halves, or the fault to refuse for. */
export function whiteboardDefineShape(goal: string | undefined, gates: readonly string[] | undefined):
  { readonly goal: string; readonly gates: readonly string[] } | { readonly fault: string } {
  const text = (goal ?? '').trim()
  const labels = (gates ?? []).map(label => label.trim())
  if (text === '') return { fault: 'the goal is empty' }
  if (text.length > WHITEBOARD_GOAL_MAX_CHARS) return { fault: `the goal is ${text.length} characters` }
  if (labels.length > WHITEBOARD_GATE_MAX_ROWS) return { fault: `there are ${labels.length} gates` }
  const blank = labels.findIndex(label => label === '')
  if (blank >= 0) return { fault: `gate ${blank + 1} is empty` }
  const endless = labels.findIndex(label => label.length > WHITEBOARD_GATE_MAX_CHARS)
  if (endless >= 0) return { fault: `gate ${endless + 1} is ${labels[endless]!.length} characters` }
  const repeated = labels.findIndex((label, index) => labels.indexOf(label) !== index)
  if (repeated >= 0) return { fault: `gate ${repeated + 1} repeats an earlier gate` }
  return { goal: text, gates: Object.freeze(labels) }
}

/** An Agent's Task definition, or the typed refusal: creating a Task carries both halves, in one admissible shape. */
export function agentTaskWhiteboard(goal: string | undefined, gates: readonly string[] | undefined):
  { readonly goal: string; readonly gates: readonly string[] } {
  // An absent pair and a pair that is only blanks are the same empty card.
  if ((goal ?? '').trim() === '' || (gates ?? []).filter(label => label.trim() !== '').length === 0) {
    throw new Error(`that Task carries no goal and gates (task_goal_required) — ${recoveryFor('task_goal_required').sentence({})}`)
  }
  const shape = whiteboardDefineShape(goal, gates)
  if ('fault' in shape) throw new Error(`that Task whiteboard is refused (task_goal_shape: ${shape.fault}) — ${recoveryFor('task_goal_shape').sentence({})}`)
  return shape
}

/** The board a carried definition creates when its Task is born. */
export function createdWhiteboard(actor: AgentTeamMemberId, define: { readonly goal: string; readonly gates: readonly string[] },
  occurredAt: string): AgentTeamTaskWhiteboard {
  return Object.freeze({ ...unversionedWhiteboard(actor, define, occurredAt), version: 1 })
}

/** The same board as a writer that predates versions recorded it: rebuilt whole, no version, no re-check stamp. */
const unversionedWhiteboard = (actor: AgentTeamMemberId, define: { readonly goal: string; readonly gates: readonly string[] },
  occurredAt: string): AgentTeamTaskWhiteboard => Object.freeze({
  goal: Object.freeze({ text: define.goal, author: actor, at: occurredAt }),
  gates: Object.freeze(define.gates.map((label, index) => Object.freeze({ gateId: `gate-${index + 1}`, label }))),
})

const whiteboardAsRead = (board: AgentTeamTaskWhiteboard): AgentTeamTaskWhiteboard =>
  board.version === undefined ? Object.freeze({ ...board, version: 1 }) : board

function sameWhiteboardDefinition(prior: AgentTeamTaskWhiteboard | undefined,
  define: { readonly goal: string; readonly gates: readonly string[] }): prior is AgentTeamTaskWhiteboard {
  if (prior === undefined) return false
  if ((prior.goal?.text ?? '').trim() !== define.goal.trim()) return false
  const held = prior.gates.map(gate => gate.label.trim())
  return held.length === define.gates.length && held.every((label, index) => label === define.gates[index]!.trim())
}

function whiteboardActivityFrom(activityRef: AgentTeamActivityRef, actor: AgentTeamMemberId, task: AgentTeamTask,
  prior: AgentTeamTaskWhiteboard | undefined, next: AgentTeamTaskWhiteboard, sequence: number): AgentTeamWhiteboardActivity {
  const priorLabels = (prior?.gates ?? []).map(gate => `${gate.gateId}\u0000${gate.label.trim()}`)
  const nextLabels = next.gates.map(gate => `${gate.gateId}\u0000${gate.label.trim()}`)
  return Object.freeze({ activityRef, kind: 'whiteboard' as const, taskRef: task.taskRef, threadRef: task.threadRef,
    actor, sequence, version: next.version ?? 1, previousVersion: prior === undefined ? 0 : (prior.version ?? 1),
    goalChanged: (prior?.goal?.text ?? '').trim() !== (next.goal?.text ?? '').trim(),
    gatesChanged: priorLabels.length !== nextLabels.length || priorLabels.some((label, index) => label !== nextLabels[index]) })
}

function redefinedWhiteboard(prior: AgentTeamTaskWhiteboard | undefined, actor: AgentTeamMemberId,
  define: { readonly goal: string; readonly gates: readonly string[] }, occurredAt: string): AgentTeamTaskWhiteboard {
  if (prior === undefined) return createdWhiteboard(actor, define, occurredAt)
  const version = (prior.version ?? 1) + 1
  const held = new Map(prior.gates.map(gate => [gate.gateId, gate]))
  return Object.freeze({
    goal: Object.freeze({ text: define.goal, author: actor, at: occurredAt }),
    gates: Object.freeze(define.gates.map((label, index) => {
      const gateId = `gate-${index + 1}`
      const priorGate = held.get(gateId)
      return priorGate?.signedBy === undefined
        ? Object.freeze({ gateId, label })
        : Object.freeze({ gateId, label, recheckOf: Object.freeze({
          signedBy: priorGate.signedBy, signedAt: priorGate.signedAt ?? occurredAt, version: prior.version ?? 1 }) })
    })),
    ...(prior.attempts === undefined ? {} : { attempts: prior.attempts }),
    version,
  })
}


/** Opening-line gist: the first non-empty line, trimmed, then bounded as a wire guard far above any display width — the Client bounds its own display, and a cut inside `**…**` would leave a marker pair unclosed. */
function boundedOpeningLine(body: string, max: number): string {
  const firstLine = body.split('\n').map(line => line.trim()).find(line => line !== '') ?? ''
  return firstLine.length > max ? `${firstLine.slice(0, max - 1)}…` : firstLine
}

/** The gist guard shared by the Inbox row, Thread card, chip title, Task title and quote excerpt: what crosses the wire, not what the reader sees — only text the Client has projected to plain may be cut. */
const GIST_SOURCE_MAX_CHARACTERS = 2048

/** How many Threads one Workspace's 「最近活跃」 slice may carry: the Client trims the merged list to `RECENT_ROWS_LIMIT`, which must stay at or below this so no Workspace is cut short; the unread slice keeps its own `limit`. */
const RECENT_INBOX_LIMIT = 10

/** Whether one operation's Inbox delta would change nothing: a read finding no unread fact for its reader and no marker to consume writes none. */
function isEmptyInboxDelta(delta: AgentTeamInboxDelta): boolean {
  return delta.attention.set.length === 0 && delta.attention.removed.length === 0
    && delta.directMarkers.added.length === 0 && delta.directMarkers.removed.length === 0
    && delta.activityMarkers.added.length === 0 && delta.activityMarkers.removed.length === 0
    && (delta.reminderMarkers === undefined || (delta.reminderMarkers.added.length === 0 && delta.reminderMarkers.removed.length === 0))
    && (delta.mainMarkers === undefined || (delta.mainMarkers.added.length === 0 && delta.mainMarkers.removed.length === 0))
    && (delta.control === undefined || (delta.control.added.length === 0 && delta.control.removed.length === 0))
}

function reminderMarkerKey(marker: AgentTeamReminderMarker): string {
  return `${marker.memberId}|${marker.taskRef}|${marker.kind}|${marker.baselineSequence}`
}

function assertCheckpointSource(source: AgentTeamCheckpointSource | undefined, index: number): void {
  const named = (value: unknown): boolean => typeof value === 'string' && value.length > 0
  if (source === undefined || typeof source !== 'object' || !named((source as { kind?: unknown }).kind)) {
    throw new Error(`Agent Team Checkpoint fact ${index} source must name a known kind and the ref it points at`)
  }
  if (source.kind === 'file' && named(source.path)) return
  if (source.kind === 'operation' && named(source.operationId)) return
  if (source.kind === 'message' && named(source.messageRef)) return
  if (source.kind === 'thread' && named(source.threadRef)) return
  throw new Error(`Agent Team Checkpoint fact ${index} source must name a known kind and the ref it points at`)
}

function sameTaskContextPayload(kind: AgentTeamOperation['kind'], recorded: Record<string, unknown>, asked: Record<string, unknown>): boolean {
  if (kind === 'team/task-checkpoint-recorded') return sameCheckpoint(recorded.checkpoint as AgentTeamResearchCheckpoint, asked.checkpoint as AgentTeamResearchCheckpoint)
  if (kind === 'team/task-manifest-recorded') return isDeepStrictEqual(recorded.manifest, asked.manifest)
  if (kind === 'team/task-attempt-recorded') return sameAttempt(recorded.attempt as AgentTeamAttempt, asked.attempt as AgentTeamAttempt)
  if (kind === 'team/task-artifact-recorded') {
    const left = recorded.artifact as AgentTeamArtifact
    const right = asked.artifact as AgentTeamArtifact
    return left?.artifactId === right?.artifactId && left?.attemptId === right?.attemptId
      && left?.candidateRevision === right?.candidateRevision && left?.kind === right?.kind && left?.ref === right?.ref
  }
  if (kind === 'team/task-rejection-recorded') {
    const left = recorded.rejection as AgentTeamRejection
    const right = asked.rejection as AgentTeamRejection
    if (left?.candidateRevision !== right?.candidateRevision || left?.verifierAttemptId !== right?.verifierAttemptId) return false
    if (left?.findings.length !== right?.findings.length) return false
    return left.findings.every((finding, index) => sameFinding(finding, right.findings[index]))
  }
  return false
}

function sameSource(left: AgentTeamCheckpointSource | undefined, right: AgentTeamCheckpointSource | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  if (left.kind !== right.kind) return false
  if (left.kind === 'file' && right.kind === 'file') return left.path === right.path
  if (left.kind === 'operation' && right.kind === 'operation') return left.operationId === right.operationId
  if (left.kind === 'message' && right.kind === 'message') return left.messageRef === right.messageRef
  if (left.kind === 'thread' && right.kind === 'thread') return left.threadRef === right.threadRef
  return false
}

function sameFinding(left: AgentTeamRejectionFinding | undefined, right: AgentTeamRejectionFinding | undefined): boolean {
  return left?.findingId === right?.findingId && left?.judgement === right?.judgement && left?.observation === right?.observation
}

function sameCheckpoint(left: AgentTeamResearchCheckpoint | undefined, right: AgentTeamResearchCheckpoint | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  if (left.checkpointId !== right.checkpointId || left.revision !== right.revision) return false
  if (left.goal !== right.goal || left.acceptanceContract !== right.acceptanceContract) return false
  if (left.facts.length !== right.facts.length) return false
  if (!left.facts.every((fact, index) => fact.statement === right.facts[index]?.statement && sameSource(fact.source, right.facts[index]?.source))) return false
  if (left.value !== right.value) return false
  if (left.explicitUnknowns?.length !== right.explicitUnknowns?.length) return false
  if (left.explicitUnknowns !== undefined && left.explicitUnknowns.some((entry, index) => entry !== right.explicitUnknowns?.[index])) return false
  if (left.nonGoals?.length !== right.nonGoals?.length) return false
  if (left.nonGoals !== undefined && left.nonGoals.some((entry, index) => entry !== right.nonGoals?.[index])) return false
  return true
}

function sameAttempt(left: AgentTeamAttempt | undefined, right: AgentTeamAttempt | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.attemptId === right.attemptId && left.checkpointId === right.checkpointId
    && left.profileRevisionId === right.profileRevisionId && left.memberId === right.memberId
    && left.kind === right.kind && left.candidateRevision === right.candidateRevision && left.status === right.status
    && left.inheritedPrefix.fromSeq === right.inheritedPrefix.fromSeq
    && left.inheritedPrefix.throughSeq === right.inheritedPrefix.throughSeq
}

function freezeManifest(manifest: AgentTeamInclusionManifest): AgentTeamInclusionManifest {
  return Object.freeze({
    manifestId: manifest.manifestId,
    entries: Object.freeze(manifest.entries.map(entry => Object.freeze({ ...entry }) as AgentTeamInclusionEntry)),
  })
}

function freezeCheckpoint(checkpoint: AgentTeamResearchCheckpoint): AgentTeamResearchCheckpoint {
  return Object.freeze({
    checkpointId: checkpoint.checkpointId, revision: checkpoint.revision,
    goal: checkpoint.goal, acceptanceContract: checkpoint.acceptanceContract,
    facts: Object.freeze(checkpoint.facts.map(fact => Object.freeze({ statement: fact.statement, source: Object.freeze({ ...fact.source }) as typeof fact.source }))),
    value: checkpoint.value,
    explicitUnknowns: checkpoint.explicitUnknowns === undefined ? undefined : Object.freeze([...checkpoint.explicitUnknowns]),
    nonGoals: checkpoint.nonGoals === undefined ? undefined : Object.freeze([...checkpoint.nonGoals]),
  })
}

function reminderEpisodeKey(taskRef: AgentTeamTaskRef, kind: AgentTeamReminderMarker['kind'], recipient: AgentTeamMemberId, baselineSequence: number): string {
  return `${taskRef}|${kind}|${recipient}|${baselineSequence}`
}

function mainMarkerKey(marker: AgentTeamMainMarker): string {
  return `${marker.memberId}|${marker.projectRef}|${'messageRef' in marker ? marker.messageRef : marker.activityRef}`
}

/** Identity of one control receipt inside its owner's private set: the Member and the fact — its Activity when it has one, its operation otherwise; two roles on one fact merge. */
function controlFactKey(fact: Pick<AgentTeamControlFact, 'memberId' | 'activityRef' | 'operationId'>): string {
  return controlReceiptKey(fact.memberId, fact.activityRef, fact.operationId)
}

/** The same identity from its parts, so a read can address a receipt it has not loaded yet. */
function controlReceiptKey(memberId: string, activityRef: string | undefined, operationId: string | undefined): string {
  return `${memberId}|${activityRef ?? operationId}`
}

/** One Main stream Attention period's identity, as the projection's flat key. */
function mainAttentionKey(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef): string {
  return `${memberId}|${projectRef}`
}

function bindingKey(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): string {
  return `${memberId}|${workspaceId}`
}

/** The Member's latest storage snapshot, exactly what the record carried (no runtime field needed). */
export function latestStoredMemberOf(operations: readonly AgentTeamOperation[], memberId: AgentTeamMemberId, beforeSequence?: number): StoredAgentTeamMember | undefined {
  for (let index = operations.length - 1; index >= 0; index -= 1) {
    const operation = operations[index]!
    if (beforeSequence !== undefined && operation.sequence >= beforeSequence) continue
    if ('member' in operation.data && operation.data.member.memberId === memberId) return operation.data.member
  }
  return undefined
}

export function isThreadReadSnapshot(data: AgentTeamThreadReadData): data is AgentTeamThreadReadSnapshot {
  return 'thread' in data
}

/** The Thread and optional Task one read targeted, whichever form the record holds. */
export function threadReadTargetOf(data: AgentTeamThreadReadData): { readonly threadRef: AgentTeamThreadRef; readonly taskRef?: AgentTeamTaskRef | undefined } {
  return isThreadReadSnapshot(data)
    ? { threadRef: data.thread.threadRef, ...(data.task === undefined ? {} : { taskRef: data.task.taskRef }) }
    : { threadRef: data.threadRef, ...(data.taskRef === undefined ? {} : { taskRef: data.taskRef }) }
}

/** Deep-freeze a Member capability overlay; absent stays absent. */
function freezeCapabilities(capabilities: AgentTeamMemberCapabilities | undefined): { capabilities?: AgentTeamMemberCapabilities } {
  if (capabilities === undefined) return {}
  const freezeAllow = (allow: readonly string[] | undefined): { allow?: readonly string[] } =>
    allow === undefined ? {} : { allow: Object.freeze([...allow]) }
  return {
    capabilities: Object.freeze({
      ...(capabilities.tools === undefined ? {} : { tools: Object.freeze(freezeAllow(capabilities.tools.allow)) }),
      ...(capabilities.skills === undefined ? {} : { skills: Object.freeze(freezeAllow(capabilities.skills.allow)) }),
    }),
  }
}

function memberWithProjection(prior: AgentTeamAgentMember, projection: AgentTeamMemberDesiredProfileProjection): AgentTeamAgentMember {
  const { model: _priorModel, capabilities: _priorCapabilities, ...priorWithoutOverlays } = prior
  return Object.freeze({
    ...priorWithoutOverlays,
    ...(projection.model === null ? {} : { model: Object.freeze({ ...projection.model }) }),
    ...freezeCapabilities(projection.capabilities),
  })
}

/** The model target a Member record carries: its durable selection, or `null` for Host-default inheritance. */
function modelTargetOf(member: AgentTeamAgentMember): AgentTeamMemberModelIntent {
  return member.model ?? null
}

/** The stable receipt ref of the operation that accepted a model target: `receipt:` over the operation's own identity, so replay re-derives the same ref. */
function modelTargetReceiptOf(operationId: AgentTeamOperationId): AgentTeamReceiptRef {
  return `receipt:${operationId.slice('operation:'.length)}` as AgentTeamReceiptRef
}

function managementFieldsOf(patch: AgentTeamManagedModelPatch, priorTarget: AgentTeamMemberModelIntent): readonly AgentTeamManagementField[] {
  if (patch.kind === 'clear') return ['model']
  const fields: AgentTeamManagementField[] = []
  const namesRoute = patch.provider !== undefined || patch.model !== undefined
  const formsDedicatedTarget = namesRoute || priorTarget === null
  if (formsDedicatedTarget) fields.push('model')
  if (patch.reasoningEffort !== undefined) fields.push('reasoningEffort')
  return fields
}

function managementGrantRefOf(operationId: AgentTeamOperationId): AgentTeamManagementGrantRef {
  return `grant:${operationId.slice('operation:'.length)}` as AgentTeamManagementGrantRef
}

/** The operation a target receipt names, so a reader can order the acceptance it records. */
export function modelTargetOperationOf(receipt: AgentTeamReceiptRef): AgentTeamOperationId | undefined {
  const prefix = 'receipt:'
  if (!receipt.startsWith(prefix)) return undefined
  const rest = receipt.slice(prefix.length)
  if (rest === '') return undefined
  return `operation:${rest}` as AgentTeamOperationId
}

/**
 * Raised when a Member already governed by the unified tool authority receives
 * a tools write through the old `capabilities.tools` surface. Skills-only and
 * non-tool fields keep their narrow path; the field no longer takes effect.
 */
export class AgentTeamToolCapabilityWriteRefusedError extends Error {
  readonly refusal: import('./types/tool-catalog-contract.ts').AgentTeamToolCapabilityWriteRefusal = 'tool-selection-required'
  constructor() {
    super("member tools are unified: this tools write is refused ('tool-selection-required'); use the tool selection authority")
    this.name = 'AgentTeamToolCapabilityWriteRefusedError'
  }
}

export class AgentTeamProfileRevisionUnavailableError extends Error {
  readonly reason = 'revision-unavailable' as const
  constructor() {
    super("initial Profile revision is unavailable: it must exist and must not be another Member's personal revision")
    this.name = 'AgentTeamProfileRevisionUnavailableError'
  }
}

/** Host-authorized adoption; both halves are resolved by the Host before the ledger queue sees them. */
export interface AgentTeamAuthorizedToolAdoptionRequest extends AgentTeamMemberToolAdoption {
  readonly actor: AgentTeamHumanActor
}

/** Host-authorized unified submission; both collections resolve fresh inside the ledger queue. */
export interface AgentTeamAuthorizedUnifiedToolSelectionRequest extends AgentTeamMemberToolSelectionSubmission {
  readonly actor: AgentTeamHumanActor
  readonly resolve: (prior: AgentTeamAgentMember) => import('./types/tool-selection.ts').AgentTeamUnifiedToolSelectionResolution
}

/** Current-source validation used only for a fresh acceptance inside the ledger queue. */
export type AgentTeamToolChoiceResolution =
  | { readonly kind: 'resolved'; readonly grants: readonly AgentTeamToolGrant[] }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamToolSelectionRejection }

/** Host-authorized tool submission; credentials are resolved only after retry and version checks. */
export interface AgentTeamAuthorizedToolSelectionRequest extends AgentTeamSubmitMemberToolSelectionRequest {
  readonly actor: AgentTeamHumanActor
  readonly resolve: (prior: AgentTeamAgentMember) => AgentTeamToolChoiceResolution
}

/** The fresh outcomes a model target submission can produce; rejections are mapped before the ledger is reached. The accepted variant carries the committing operation's full receipt for the Host's invalidation, which the Remote shape does not expose. */
export type AgentTeamSubmitMemberModelTargetOutcome =
  | (Extract<AgentTeamSubmitMemberModelTargetResult, { readonly kind: 'accepted' }> & { readonly operationReceipt: AgentTeamOperationReceipt })
  | Extract<AgentTeamSubmitMemberModelTargetResult, { readonly kind: 'unchanged' | 'conflict' | 'rejected' }>

export type AgentTeamGrantMemberManagementOutcome =
  | { readonly kind: 'accepted'; readonly grant: AgentTeamManagementGrant; readonly operationReceipt: AgentTeamOperationReceipt }
  | Extract<AgentTeamGrantMemberManagementResult, { readonly kind: 'unchanged' | 'rejected' }>

export type AgentTeamRevokeMemberManagementOutcome =
  | { readonly kind: 'accepted'; readonly operationReceipt: AgentTeamOperationReceipt }
  | Extract<AgentTeamRevokeMemberManagementResult, { readonly kind: 'unchanged' | 'rejected' }>

export type AgentTeamManagedMemberUpdateOutcome =
  | (Extract<AgentTeamManagedMemberUpdateResult, { readonly kind: 'accepted' }> & { readonly operationReceipt: AgentTeamOperationReceipt })
  | Extract<AgentTeamManagedMemberUpdateResult, { readonly kind: 'unchanged' | 'conflict' | 'rejected' }>



/** Replay and append logic behind the Agent Team service interface. */
export class AgentTeamLedger {
  /** Live projection; record validation replays build independent Projection values instead. */
  private readonly state: Projection = emptyProjection()
  private readonly createOperationId: () => AgentTeamOperationId
  private readonly createOccurredAt: () => string
  private readonly createRef: (kind: 'project' | 'message' | 'task' | 'thread' | 'claim' | 'activity') => string
  /** Host-supplied surface visibility probe; absent means no write is ever exempt. */
  private readonly areFactsVisible?: ((memberId: AgentTeamMemberId, facts: readonly AgentTeamThreadReadFact[], threadRef: AgentTeamThreadRef) => boolean) | undefined
  private readonly areMainEntriesVisible: AgentTeamLedgerOptions['areMainEntriesVisible']
  private readonly rulesVersion: number
  /** A one-call read set lets notificationFacts and mainNotificationFacts reuse material memberInbox already derived. */
  private notificationReadSet: { readonly memberId: AgentTeamMemberId; readonly facts: Map<AgentTeamThreadRef, readonly AgentTeamThreadReadFact[]>; readonly main: Map<AgentTeamProjectRef, readonly MainUnreadItem[]> } | undefined
  private operationTail: Promise<void> = Promise.resolve()
  /**
   * Runtime human display name. Durable identity stays `member:human`; only
   * the handle read by @ matching and handle-uniqueness follows this value.
   * The Host syncs it from the `agent-team-human` settings namespace; the
   * ledger never persists it, so a rename affects only later resolutions.
   */
  private humanHandle: string = AGENT_TEAM_HUMAN_HANDLE
  /**
   * Head of the durable records the constructor's record-level replay
   * validated, adoptable once by the invariant mount. See `validateAtMount`.
   */
  private bootValidation: { readonly records: number; readonly lastSequence: number; readonly lastOperationId: AgentTeamOperationId | null } | undefined
  /**
   * Sequence of the newest committed record that invalidated the shared
   * projection — the durable position the Client's change cursors compare
   * against, rebuilt by replay like every other index.
   *
   * Records whose commit is private read progress or audit-only
   * (`changeScopesOf` derives no scope for them) never move it, so one
   * Member's Thread read cannot make a parked Client believe that something it
   * watches changed. Being a ledger position rather than a process counter, it
   * also stays monotone across a restart.
   */
  private projectionVersion = 0
  private bootRepeatedRefs: readonly AgentTeamRepeatedEntityRef[] = Object.freeze([])
  private repeatedRefSink: ((ref: string) => boolean) | undefined

  constructor(
    private readonly table: KvTable<AgentTeamOperationId, AgentTeamOperation>,
    options: AgentTeamLedgerOptions = {},
  ) {
    this.createOperationId = options.operationId ?? (() => `operation:${randomUUID()}` as AgentTeamOperationId)
    this.createOccurredAt = options.occurredAt ?? (() => new Date().toISOString())
    this.createRef = options.ref ?? (kind => `${kind}:${randomUUID()}`)
    this.areFactsVisible = options.areFactsVisible
    this.areMainEntriesVisible = options.areMainEntriesVisible
    this.rulesVersion = options.rulesVersion ?? AGENT_TEAM_RULES_VERSION
    this.replay()
    const head = this.state.ordered.at(-1)
    this.bootValidation = Object.freeze({
      records: this.state.ordered.length,
      lastSequence: head?.sequence ?? 0,
      lastOperationId: head?.operationId ?? null,
    })
  }

  /** Current human display name for @ matching and uniqueness checks. */
  humanDisplayHandle(): string {
    return this.humanHandle
  }

  /** Read-only inputs for one event-evaluated reminder pass. */
  reminderFacts(): readonly import('./task-reminders.ts').ReminderTaskFacts[] {
    return Object.freeze([...this.state.tasks.values()].filter(task => task.resolution === 'open').map(task => {
      const latest = this.state.factsByThread.get(task.threadRef)?.at(-1)
      const statusBaseline = this.state.taskStatusBaselines.get(task.taskRef)
      if (latest === undefined || statusBaseline === undefined) throw new Error('invalid Task reminder baseline')
      return Object.freeze({ task, projectActive: this.state.projects.get(task.projectRef)?.state === 'active',
        statusBaselineSequence: statusBaseline.sequence,
        statusBaselineOccurredAt: this.state.occurredAtBySequence.get(statusBaseline.sequence) ?? '',
        latestPublicSequence: latest.sequence,
        latestPublicOccurredAt: latest.occurredAt,
        claims: Object.freeze((this.state.claimsByTask.get(task.taskRef) ?? []).map(claim => Object.freeze({ claim,
          createdSequence: this.state.claimCreatedSequenceByRef.get(claim.claimRef) ?? latest.sequence }))),
      })
    }))
  }

  heldTaskClaim(taskRef: AgentTeamTaskRef, memberId: AgentTeamMemberId): boolean {
    return this.heldTaskClaimFrom(this.state, taskRef, memberId)
  }

  reminderEpisodeExists(taskRef: AgentTeamTaskRef, kind: import('./task-reminders.ts').ReminderKind,
    recipient: AgentTeamMemberId, baselineSequence: number): boolean {
    return this.state.reminderEpisodes.has(reminderEpisodeKey(taskRef, kind, recipient, baselineSequence))
  }

  hasUnreadResponsibility(taskRef: AgentTeamTaskRef, recipient: AgentTeamMemberId): boolean {
    const threadRef = this.state.tasks.get(taskRef)?.threadRef
    return threadRef !== undefined && this.activityMarkersForFrom(this.state, recipient, threadRef).length > 0
  }

  planReminders(nowMs: number, idleMs: (memberId: AgentTeamMemberId) => number | undefined,
    taskRef?: AgentTeamTaskRef): readonly import('./task-reminders.ts').ReminderCandidate[] {
    return planTaskReminders({ nowMs, tasks: this.reminderFacts().filter(facts => taskRef === undefined || facts.task.taskRef === taskRef),
      isOwner: (projectRef, memberId) => memberId === AGENT_TEAM_HUMAN_MEMBER_ID || this.projectOwnerIds(projectRef).includes(memberId),
      isAvailable: memberId => memberId === AGENT_TEAM_HUMAN_MEMBER_ID || this.getMember(memberId)?.state === 'enabled',
      idleMs, heldEver: (taskRef, memberId) => this.heldTaskClaim(taskRef, memberId),
      episodeExists: (taskRef, kind, recipient, baselineSequence) => this.reminderEpisodeExists(taskRef, kind, recipient, baselineSequence),
      hasUnreadResponsibility: (taskRef, recipient) => this.hasUnreadResponsibility(taskRef, recipient) })
  }

  /** Recheck the whole condition after earlier writes in the queue; a stale baseline or recipient is not committable. */
  raiseReminder(candidate: import('./task-reminders.ts').ReminderCandidate, nowMs: number,
    idleMs: (memberId: AgentTeamMemberId) => number | undefined): Promise<AgentTeamOperationReceipt | undefined> {
    return this.enqueue(async () => {
      const { taskRef, kind, recipient, baselineSequence } = candidate
      const candidateKey = reminderEpisodeKey(taskRef, kind, recipient, baselineSequence)
      if (!this.planReminders(nowMs, idleMs, taskRef).some(current => reminderEpisodeKey(current.taskRef, current.kind, current.recipient, current.baselineSequence) === candidateKey)) return undefined
      const task = this.state.tasks.get(taskRef)
      const project = task === undefined ? undefined : this.state.projects.get(task.projectRef)
      if (task === undefined || project === undefined || project.state !== 'active'
        || (kind === 'review-backlog' ? task.status !== 'in_review' : task.status !== 'in_progress')) return undefined
      const sequence = this.nextSequence()
      const marker: AgentTeamReminderMarker = Object.freeze({ memberId: recipient, threadRef: task.threadRef, taskRef, kind, baselineSequence, sequence })
      const requestId = `agent-team:reminder:${taskRef}:${kind}:${recipient}:${baselineSequence}` as AgentTeamRequestId
      const operation: AgentTeamReminderRaisedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, sequence), kind: 'team/reminder-raised',
        data: Object.freeze({ workspaceId: project.workspaceId, taskRef, kind, recipient, baselineSequence,
          inbox: this.inboxDelta([], [], [], [], [], [], [], [], [marker]) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.receipt(operation)
    })
  }

  /**
   * Sync the runtime human display name from Host settings. Never persisted:
   * a rename affects only later @ resolutions and handle checks.
   */
  setHumanDisplayHandle(handle: string): void {
    const name = handle.normalize('NFKC').trim()
    if (name !== '') this.humanHandle = name
  }

  initialize(request: AgentTeamInitializeRequest = {
    requestId: AGENT_TEAM_INITIALIZE_REQUEST_ID,
    actor: HUMAN_ACTOR,
    humanMemberId: AGENT_TEAM_HUMAN_MEMBER_ID,
  }): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameInitialization(existing, request)
        await this.adoptRulesVersion()
        return this.resolved(this.receipt(existing))
      }
      if (this.state.ordered.length !== 0) throw new Error('agent-team ledger has operations but no initialization request')
      const operation: AgentTeamInitializedOperation = Object.freeze({
        sequence: 1,
        operationId: this.createOperationId(),
        requestId: request.requestId,
        occurredAt: this.createOccurredAt(),
        actor: Object.freeze({ ...request.actor }),
        previousOperationId: null,
        kind: 'team/initialized',
        data: Object.freeze({ humanMemberId: request.humanMemberId }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      await this.adoptRulesVersion()
      return this.committed(this.receipt(operation))
    })
  }

  /**
   * Append the marker for a rules version this build implements but the ledger has not adopted.
   * It runs inside initialize's queued task, so it precedes every later write — startup recovery's included.
   */
  private async adoptRulesVersion(): Promise<void> {
    if (this.state.rulesVersion >= this.rulesVersion) return
    const operation: AgentTeamRulesVersionAdoptedOperation = Object.freeze({
      ...this.operationBase({ requestId: `agent-team:rules-version-${this.rulesVersion}` as AgentTeamRequestId, actor: HOST_ACTOR }, this.nextSequence()),
      kind: 'team/rules-version-adopted',
      actor: HOST_ACTOR,
      data: Object.freeze({ version: this.rulesVersion }),
    })
    await this.table.put(operation.operationId, operation)
    this.applyAndAdvanceProjectionVersion(operation)
  }

  createProject(request: AgentTeamAuthorizedCreateProjectRequest): Promise<AgentTeamLedgerResult<AgentTeamCreateProjectResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameProjectCreation(existing, request, this.normalizeUnique(request.memberIds, 'initial Project members'))
        return this.resolved(this.projectResult(existing))
      }
      this.assertHumanActor(request.actor)
      const name = request.name.trim()
      const description = request.description.trim()
      if (name === '') throw new Error('project name must not be empty')
      const memberIds = this.normalizeUnique(request.memberIds, 'initial Project members')
      for (const memberId of memberIds) this.assertJoinableMember(request.workspaceId, memberId)
      const sequence = this.nextSequence()
      const project: AgentTeamProject = Object.freeze({
        projectRef: this.ref('project'), workspaceId: request.workspaceId, name, description, createdAtSequence: sequence, state: 'active' as const,
      })
      const operation: AgentTeamProjectCreatedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind: 'team/project-created',
        data: Object.freeze({ workspaceId: request.workspaceId, project, memberIds }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.projectResult(operation))
    })
  }

  /** Human rename of one Project's display facts; identity refs are immutable. */
  updateProject(request: AgentTeamAuthorizedUpdateProjectRequest): Promise<AgentTeamLedgerResult<AgentTeamUpdateProjectResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameProjectUpdate(existing, request)
        return this.resolved(this.projectUpdateResult(existing))
      }
      this.assertHumanActor(request.actor)
      const name = request.name.trim()
      const description = request.description.trim()
      if (name === '') throw new Error('project name must not be empty')
      const project = Object.freeze({ ...this.requireActiveProject(request.workspaceId, request.projectRef), name, description })
      const operation: AgentTeamProjectUpdatedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/project-updated',
        data: Object.freeze({ workspaceId: request.workspaceId, project }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.projectUpdateResult(operation))
    })
  }

  addProjectOwner(request: AgentTeamAuthorizedProjectOwnerRequest): Promise<AgentTeamLedgerResult<AgentTeamProjectOwnerResult>> {
    return this.changeProjectOwner(request, 'team/project-owner-added')
  }

  removeProjectOwner(request: AgentTeamAuthorizedProjectOwnerRequest): Promise<AgentTeamLedgerResult<AgentTeamProjectOwnerResult>> {
    return this.changeProjectOwner(request, 'team/project-owner-removed')
  }

  private changeProjectOwner(
    request: AgentTeamAuthorizedProjectOwnerRequest,
    kind: 'team/project-owner-added' | 'team/project-owner-removed',
  ): Promise<AgentTeamLedgerResult<AgentTeamProjectOwnerResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        if (existing.kind !== kind || !this.sameActor(existing.actor, request.actor) || existing.data.workspaceId !== request.workspaceId
          || existing.data.projectRef !== request.projectRef || existing.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
        return this.resolved(this.projectOwnerResult(existing))
      }
      this.assertHumanActor(request.actor)
      const base = { workspaceId: request.workspaceId, projectRef: request.projectRef, memberId: request.memberId }
      const problem = this.projectOwnerChangeProblem(this.state, kind, base)
      if (problem !== undefined) throw new Error(problem)
      const sequence = this.nextSequence()
      const envelope = this.operationBase(request, sequence)
      const activity: AgentTeamMainActivity = Object.freeze({ activityRef: this.ref('activity'), projectRef: request.projectRef,
        kind: kind === 'team/project-owner-added' ? 'owner-added' as const : 'owner-removed' as const,
        memberId: request.memberId, actor: request.actor.memberId, sequence, occurredAt: envelope.occurredAt })
      const returned = kind === 'team/project-owner-removed' ? this.accountabilityReturnsFrom(this.state, request.memberId, sequence, new Set([request.projectRef]))
        : { transfers: [], tasks: [], threads: [], markers: [] }
      const ownerInbox = this.ownerActivityInboxDelta(activity)
      // An owner's default attention is the Main stream, never every Thread: the
      // grant starts following the stream from here, so it inherits no backlog.
      // A Member already following the stream keeps its own row — that following
      // is its own choice and its read progress, not the grant's to reset.
      const grantedMainAttention = kind === 'team/project-owner-added'
        && this.mainAttentionForFrom(this.state, request.memberId, request.projectRef) === undefined
        ? [this.startMainAttention(request.memberId, request.projectRef, sequence, 'project-owner')] : []
      const inbox = this.inboxDelta([], [], [], [], returned.markers, [], ownerInbox.mainMarkers?.added ?? [], [], [], [], grantedMainAttention)
      // The receipt derivation reads only this operation's own committed bytes — the Activity, the handovers it wrote
      // against the pre-operation projection, and the Workspace — so a replay derives identical sources from the
      // stored data, and the receipts ride inside the same operation.
      const controlFacts = this.controlReceiptsForWrite(this.state, kind,
        { ...base, activity, ...(kind === 'team/project-owner-removed' ? { transfers: returned.transfers } : {}) }, envelope)
      const data = Object.freeze({ ...base, activity, inbox: this.mergeControlFacts(inbox, controlFacts),
        ...(kind === 'team/project-owner-removed' ? { transfers: returned.transfers, tasks: returned.tasks, threads: returned.threads } : {}) })
      const operation: AgentTeamProjectOwnerAddedOperation | AgentTeamProjectOwnerRemovedOperation = Object.freeze({
        ...envelope, kind, data,
      }) as AgentTeamProjectOwnerAddedOperation | AgentTeamProjectOwnerRemovedOperation
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.projectOwnerResult(operation))
    })
  }

  /** The one owner-change rule, judged against the live projection on write and the replay projection on load. */
  private projectOwnerChangeProblem(
    projection: Projection,
    kind: 'team/project-owner-added' | 'team/project-owner-removed',
    data: { readonly workspaceId: WorkspaceId; readonly projectRef: AgentTeamProjectRef; readonly memberId: AgentTeamMemberId },
  ): string | undefined {
    if (projection.rulesVersion < 2) return `Project owners need rules version 2; this ledger runs version ${projection.rulesVersion}`
    const project = projection.projects.get(data.projectRef)
    if (project === undefined || project.workspaceId !== data.workspaceId) return `unknown Project '${data.projectRef}' in Workspace '${data.workspaceId}'`
    if (project.state === 'archived') return `Project '${data.projectRef}' is archived and no longer accepts Team work`
    if (data.memberId === AGENT_TEAM_HUMAN_MEMBER_ID) {
      return kind === 'team/project-owner-added' ? 'the Human already owns every Project' : 'the Human owns every Project and cannot be removed'
    }
    const owned = projection.owners.get(data.projectRef)?.has(data.memberId) === true
    if (kind === 'team/project-owner-removed') return owned ? undefined : `Agent Member '${data.memberId}' does not own Project '${data.projectRef}'`
    const member = projection.members.get(data.memberId)
    if (member === undefined) return `unknown Agent Member '${data.memberId}'`
    if (member.state !== 'enabled' && member.state !== 'suspended') return `Agent Member '${member.handle}' is ${member.state} and cannot own a Project`
    if (!this.participatesInFrom(projection, member.memberId, project.workspaceId)) return `Agent Member '${member.handle}' does not participate in Workspace '${project.workspaceId}'`
    if (owned) return `Agent Member '${member.handle}' already owns Project '${data.projectRef}'`
    return undefined
  }

  addMember(request: AgentTeamAuthorizedAddMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberAdd(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const handle = request.handle.trim()
      const description = request.description.trim()
      const presetId = request.presetId.trim()
      if (handle === '') throw new Error('member handle must not be empty')
      if (presetId === '') throw new Error('member preset must not be empty')
      // Description and initial Projects are optional: a Member with neither is
      // still drivable through its DM view, and joins Projects later.
      const projectRefs = this.normalizeUnique(request.projectRefs, 'initial Member Projects')
      for (const projectRef of projectRefs) this.requireActiveProject(request.workspaceId, projectRef)
      this.assertHandleAvailable(request.workspaceId, handle)
      this.assertModelSelection(request.member.model)
      this.assertCapabilities(request.member.capabilities)
      if (request.member.toolSelection !== undefined) throw new Error('Initial Member creation cannot grant optional tools')
      // Creation mints the baseline grants＋empty legacy set in this same operation; an unresolved baseline creates nothing.
      const baseline = request.baseline
      // Creation has no rejection vocabulary: a refused or inadmissible baseline is a typed caller breach and creates nothing.
      if (baseline !== undefined && baseline.outcome === 'refused') throw new AgentTeamToolCapabilityWriteRefusedError()
      const createdSelection = baseline === undefined ? undefined : this.creationSelection(baseline.grants)
      if (baseline !== undefined && createdSelection === undefined) throw new AgentTeamToolCapabilityWriteRefusedError()
      const member = storedMember({
        ...request.member, handle, description, presetId, state: 'enabled' as const,
        ...(request.member.model === undefined ? {} : { model: Object.freeze({ ...request.member.model }) }),
        ...freezeCapabilities(request.member.capabilities),
        ...(createdSelection === undefined ? {} : { toolSelection: createdSelection }),
      }, request.sessionId)
      const initialProfile = this.initialProfileFor(request, member.memberId)
      const operation: AgentTeamMemberAddedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-added',
        data: Object.freeze({
          member, projectRefs,
          ...(request.fork === undefined ? {} : { fork: Object.freeze({ ...request.fork }) }),
          ...(initialProfile === undefined ? {} : { initialProfile }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  private initialProfileFor(request: AgentTeamAuthorizedAddMemberRequest, memberId: AgentTeamMemberId): AgentTeamInitialProfile | undefined {
    const sourceRevisionId = request.initialProfile?.sourceRevisionId
    if (sourceRevisionId === undefined) return undefined
    const source = this.state.agentProfileRevisions.get(sourceRevisionId)
    if (source === undefined) throw new AgentTeamProfileRevisionUnavailableError()
    const profileId = `profile:${memberId}` as AgentTeamProfileId
    if (source.profileId.startsWith('profile:member:')) throw new AgentTeamProfileRevisionUnavailableError()
    const revision = this.mintProfileRevision(profileId, 1, source.name, freezeCopy(source.config), {
      kind: 'member-local', memberId, sourceRevisionId, diff: {},
    })
    const profile = this.mintProfileHead(revision, undefined)
    const desired = this.mintDesired(memberId, revision.revisionId, undefined)
    const modelOverride = request.initialProfile?.modelOverride
    return Object.freeze({
      profile, revision, desired,
      ...(modelOverride === undefined ? {} : { modelOverride }),
    })
  }

  /** Human edit of one Member's mutable facts; identity, preset, and lifecycle state are preserved. */
  updateMember(request: AgentTeamAuthorizedUpdateMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberUpdate(existing, request)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const prior = this.requireMember(request.memberId)
      if (prior.state === 'inactive') throw new Error(`Agent Member '${prior.memberId}' is inactive and can no longer be edited`)
      if (prior.state === 'archived') throw new Error(`Agent Member '${prior.memberId}' is archived and can no longer be edited`)
      const handle = request.handle.trim()
      const description = request.description.trim()
      if (handle === '') throw new Error('member handle must not be empty')
      if (handle !== prior.handle) for (const workspaceId of this.workspacesOf(prior.memberId)) this.assertHandleAvailable(workspaceId, handle, prior.memberId)
      this.assertModelSelection(request.model)
      this.assertCapabilities(request.capabilities)
      const nextModel = request.model === undefined ? prior.model
        : request.model === null ? undefined : Object.freeze({ ...request.model })
      const nextCapabilities = request.capabilities === undefined ? prior.capabilities
        : request.capabilities === null ? undefined : request.capabilities
      // A write that would change `capabilities.tools` no longer takes effect: refuse it instead of ignoring it.
      if (prior.toolSelection?.authority === 'unified'
        && !isDeepStrictEqual(nextCapabilities?.tools ?? undefined, prior.capabilities?.tools ?? undefined)) {
        throw new AgentTeamToolCapabilityWriteRefusedError()
      }
      // Both overlays come off `prior` before being re-added, or a cleared field
      // would survive in the spread and the null branch would do nothing.
      const { model: _priorModel, capabilities: _priorCapabilities, ...priorWithoutOverlays } = prior
      const member = storedMember({
        ...priorWithoutOverlays, handle, description,
        ...(nextModel === undefined ? {} : { model: nextModel }),
        ...freezeCapabilities(nextCapabilities),
      }, this.durableMemberSessionOf(prior))
      const operation: AgentTeamMemberUpdatedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-updated',
        data: Object.freeze({ member }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  submitAgentProfile(request: AgentTeamAuthorizedSubmitAgentProfileRequest): Promise<AgentTeamLedgerResult<AgentTeamSubmitAgentProfileResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.profileReplayOutcome(existing, request))
      if (!this.hasHumanAuthority(request.actor)) return this.committed({ kind: 'rejected' as const, reason: 'unauthorized' as const })
      let normalized: AgentTeamAgentProfileConfig
      try { normalized = normalizeConfig(request.config) }
      catch { return this.committed({ kind: 'rejected' as const, reason: 'invalid-request' as const }) }
      if (normalized.preset.trim() === '') return this.committed({ kind: 'rejected' as const, reason: 'preset-unavailable' as const })
      if (request.name.trim() === '') return this.committed({ kind: 'rejected' as const, reason: 'invalid-request' as const })
      if (request.profileId !== undefined && request.profileId.startsWith('profile:member:')) {
        return this.committed({ kind: 'rejected' as const, reason: 'reserved-profile' as const })
      }
      const prior = request.profileId === undefined ? undefined : this.state.agentProfiles.get(request.profileId)
      if (request.profileId !== undefined && prior === undefined) {
        return this.committed({ kind: 'rejected' as const, reason: 'profile-unavailable' as const })
      }
      if (request.expectedVersion !== (prior?.headVersion ?? 0)) {
        if (prior === undefined) return this.committed({ kind: 'rejected' as const, reason: 'profile-unavailable' as const })
        return this.committed({ kind: 'conflict' as const, profile: prior, headVersion: prior.headVersion })
      }
      const head = prior === undefined ? undefined : this.state.agentProfileRevisions.get(prior.headRevisionId)
      if (head !== undefined && head.name === request.name && isDeepStrictEqual(head.config, normalized)) {
        return this.committed({ kind: 'unchanged' as const, profile: prior!, revision: head })
      }
      const renaming = head === undefined || this.profileNameKey(head.name) !== this.profileNameKey(request.name)
      if (renaming && this.sharedProfileNameTaken(this.profileNameKey(request.name), prior?.profileId)) {
        return this.committed({ kind: 'rejected' as const, reason: 'name-conflict' as const })
      }
      const revision = this.mintProfileRevision(prior?.profileId ?? `profile:${randomUUID()}` as AgentTeamProfileId,
        (prior?.headVersion ?? 0) + 1, request.name, normalized, { kind: 'authored' })
      const profile = this.mintProfileHead(revision, prior)
      const operation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()),
        kind: (prior === undefined ? 'team/agent-profile-created' : 'team/agent-profile-revised') as 'team/agent-profile-created',
        data: Object.freeze({ profile, revision }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted' as const, profile, revision, receipt: this.receipt(operation) })
    })
  }

  submitMemberProfile(request: AgentTeamAuthorizedSubmitMemberProfileRequest): Promise<AgentTeamLedgerResult<AgentTeamSubmitMemberProfileResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.memberProfileReplayOutcome(existing, request))
      if (!this.hasHumanAuthority(request.actor)) return this.committed({ kind: 'rejected' as const, reason: 'unauthorized' as const })
      const member = this.state.members.get(request.memberId)
      if (member === undefined || member.state !== 'enabled') {
        return this.committed({ kind: 'rejected' as const, reason: 'member-unavailable' as const })
      }
      const source = this.state.agentProfileRevisions.get(request.sourceRevisionId)
      if (source === undefined || source.profileId.startsWith('profile:member:')) {
        return this.committed({ kind: 'rejected' as const, reason: 'revision-unavailable' as const })
      }
      const profileId = `profile:${request.memberId}` as AgentTeamProfileId
      const prior = this.state.agentProfiles.get(profileId)
      if (request.expectedVersion !== (prior?.headVersion ?? 0)) {
        return this.committed({ kind: 'conflict' as const, profile: prior, headVersion: prior?.headVersion ?? 0 })
      }
      const config = applyDiff(source.config, request.diff)
      const name = request.name ?? source.name
      const head = prior === undefined ? undefined : this.state.agentProfileRevisions.get(prior.headRevisionId)
      if (head !== undefined && head.name === name && isDeepStrictEqual(head.config, config)) {
        return this.committed({ kind: 'unchanged' as const, profile: prior!, revision: head })
      }
      const adoption = prior === undefined ? this.legacyAdoptionFor(member) : undefined
      const adoptedVersion = adoption === undefined ? (prior?.headVersion ?? 0) : adoption.revision.version
      const revision = this.mintProfileRevision(profileId, adoptedVersion + 1, name, config,
        { kind: 'member-local', memberId: request.memberId, sourceRevisionId: request.sourceRevisionId, diff: request.diff })
      const profile = this.mintProfileHead(revision, prior)
      const desired = this.mintDesired(request.memberId, revision.revisionId, this.state.desiredProfiles.get(request.memberId))
      const operation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()),
        kind: 'team/member-profile-adopted' as const,
        data: Object.freeze({ profile, revision, desired, ...(adoption === undefined ? {} : { adoption }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted' as const, profile, revision, receipt: this.receipt(operation) })
    })
  }

  setMemberDesiredProfile(request: AgentTeamAuthorizedSetMemberDesiredProfileRequest): Promise<AgentTeamLedgerResult<AgentTeamSetMemberDesiredProfileResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.desiredReplayOutcome(existing, request))
      if (!this.hasHumanAuthority(request.actor)) return this.committed({ kind: 'rejected' as const, reason: 'unauthorized' as const })
      const member = this.state.members.get(request.memberId)
      if (member === undefined || member.state !== 'enabled') {
        return this.committed({ kind: 'rejected' as const, reason: 'member-unavailable' as const })
      }
      const source = this.state.agentProfileRevisions.get(request.revisionId)
      const personalId = `profile:${request.memberId}`
      if (source === undefined || (source.profileId.startsWith('profile:member:') && source.profileId !== personalId)) {
        return this.committed({ kind: 'rejected' as const, reason: 'revision-unavailable' as const })
      }
      const prior = this.state.desiredProfiles.get(request.memberId)
      if (request.expectedDesiredVersion !== (prior?.version ?? 0)) {
        return this.committed({ kind: 'conflict' as const, desired: prior })
      }
      if (prior !== undefined && prior.revisionId === request.revisionId) {
        return this.committed({ kind: 'unchanged' as const, desired: prior })
      }
      const adoption = this.state.agentProfiles.has(personalId as AgentTeamProfileId) ? undefined : this.legacyAdoptionFor(member)
      const base = this.operationBase(request, this.nextSequence())
      const desired = this.mintDesired(request.memberId, request.revisionId, prior)
      const operation = Object.freeze({
        ...base,
        kind: 'team/member-desired-profile-set' as const,
        data: Object.freeze({
          desired,
          projection: this.desiredProfileProjection(member, source, base.operationId),
          ...(adoption === undefined ? {} : { adoption }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted' as const, desired, receipt: this.receipt(operation) })
    })
  }

  suspendMember(request: AgentTeamAuthorizedSetMemberStateRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.setMemberState(request, 'suspended')
  }

  /**
   * Accept one Member's persistent model target: the one submission logic the
   * edit entry and every legacy entry the Host delegates submit through.
   *
   * The verdict order is fixed: the requestId's durable identity first — the
   * same request replays its original acceptance and a reused requestId with a
   * different intent answers the current target without entering the version
   * fence — then the fence, then same-value suppression. The acceptance moves
   * the Member's model fact, bumps the per-Member version, and names the
   * receipt a retry replays. Authorization and route checks stay with the
   * caller; they map onto the closed rejection vocabulary there.
   */
  submitMemberModelTarget(request: AgentTeamAuthorizedSubmitMemberModelTargetRequest): Promise<AgentTeamLedgerResult<AgentTeamSubmitMemberModelTargetOutcome>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.modelTargetReplayOutcome(existing, request))
      this.assertHumanActor(request.actor)
      const prior = this.state.members.get(request.memberId)
      if (prior === undefined) return this.committed({ kind: 'rejected' as const, reason: 'binding-unresolved' as const })
      if (prior.state !== 'enabled') return this.committed({ kind: 'rejected' as const, reason: 'member-not-enabled' as const })
      if (request.model !== null && (request.model.provider.trim() === '' || request.model.model.trim() === '')) {
        return this.committed({ kind: 'rejected' as const, reason: 'invalid-request' as const })
      }
      const currentVersion = this.state.modelTargetVersions.get(request.memberId) ?? 0
      const currentTarget = modelTargetOf(prior)
      if (request.expectedTargetVersion !== currentVersion) {
        return this.committed({ kind: 'conflict' as const, currentTarget, currentTargetVersion: currentVersion as AgentTeamTargetVersion })
      }
      if (isDeepStrictEqual(currentTarget, request.model)) {
        return this.committed({ kind: 'unchanged' as const, target: currentTarget, targetVersion: currentVersion as AgentTeamTargetVersion })
      }
      const targetVersion = currentVersion + 1
      const base = this.operationBase(request, this.nextSequence())
      const operation: AgentTeamMemberModelTargetSubmittedOperation = Object.freeze({
        ...base, kind: 'team/member-model-target-submitted',
        data: Object.freeze({
          member: this.memberWithModel(prior, this.durableMemberSessionOf(prior), request.model),
          model: request.model === null ? null : Object.freeze({ ...request.model }),
          targetVersion,
          receipt: modelTargetReceiptOf(base.operationId),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({
        kind: 'accepted' as const,
        target: request.model,
        targetVersion: targetVersion as AgentTeamTargetVersion,
        receipt: modelTargetReceiptOf(operation.operationId),
        operationReceipt: this.receipt(operation),
      })
    })
  }

  /** One Member record with its model overlay replaced; the snapshot rides the Member's durable Session. */
  private memberWithModel(prior: AgentTeamAgentMember, sessionId: SessionId, model: AgentTeamMemberModelIntent): StoredAgentTeamMember {
    const { model: _priorModel, ...priorWithoutModel } = prior
    return storedMember({
      ...priorWithoutModel,
      ...(model === null ? {} : { model: Object.freeze({ ...model }) }),
    }, sessionId)
  }

  private desiredProfileProjection(member: AgentTeamAgentMember, revision: AgentTeamProfileRevision, operationId: AgentTeamOperationId): AgentTeamMemberDesiredProfileProjection {
    const config = revision.config
    // Three tiers, highest first: the model the Human set in the editor, the choice made at creation, then this revision.
    const explicit = this.state.explicitModelTargets.has(member.memberId)
    const chosen = explicit ? undefined : (this.state.profileModelOverrides.get(member.memberId) ?? config.model)
    const pinned = chosen !== undefined && chosen.kind !== 'inherit-host-default' ? chosen : undefined
    const model: AgentTeamMemberModelIntent = explicit ? modelTargetOf(member) : pinned === undefined ? null : Object.freeze({
      provider: pinned.provider,
      model: pinned.model,
      ...(pinned.reasoningEffort === undefined ? {} : { reasoningEffort: pinned.reasoningEffort as ReasoningEffortId }),
    })
    const skills = config.skills.kind === 'unrestricted' ? undefined : Object.freeze({ allow: Object.freeze([...config.skills.allow]) })
    const priorTools = member.capabilities?.tools
    const tools = priorTools === undefined ? undefined : Object.freeze({ allow: Object.freeze([...(priorTools.allow ?? [])]) })
    const named = config.tools.kind === 'unrestricted' ? undefined : config.tools.allow
    const toolsAgree = named === undefined || isDeepStrictEqual([...named].sort(), [...(priorTools?.allow ?? [])].sort())
    const changed = !isDeepStrictEqual(modelTargetOf(member), model)
    const receipt = changed ? modelTargetReceiptOf(operationId) : this.state.modelTargetReceipts.get(member.memberId)
    return Object.freeze({
      model,
      ...(tools === undefined && skills === undefined
        ? {}
        : { capabilities: Object.freeze({ ...(tools === undefined ? {} : { tools }), ...(skills === undefined ? {} : { skills }) }) }),
      targetVersion: ((this.state.modelTargetVersions.get(member.memberId) ?? 0) + (changed ? 1 : 0)) as AgentTeamTargetVersion,
      tools: toolsAgree ? 'unchanged' : 'held-by-tool-selection',
      ...(receipt === undefined ? {} : { receipt }),
    })
  }

  /**
   * What a retried model target submission answers with, decided from the
   * durable requestId association alone: the same Member and intent replays the
   * original acceptance, and any different intent answers the Member's current
   * target as a conflict without entering the version fence.
   */
  private modelTargetReplayOutcome(operation: AgentTeamOperation, request: AgentTeamAuthorizedSubmitMemberModelTargetRequest): AgentTeamSubmitMemberModelTargetOutcome {
    if (operation.kind !== 'team/member-model-target-submitted') this.throwRequestCollision(request.requestId)
    if (this.sameActor(operation.actor, request.actor) && operation.data.member.memberId === request.memberId
      && isDeepStrictEqual(operation.data.model, request.model)) {
      return {
        kind: 'accepted',
        target: operation.data.model,
        targetVersion: operation.data.targetVersion as AgentTeamTargetVersion,
        receipt: operation.data.receipt,
        operationReceipt: this.receipt(operation),
      }
    }
    const current = this.state.members.get(request.memberId)
    return {
      kind: 'conflict',
      currentTarget: current === undefined ? null : modelTargetOf(current),
      currentTargetVersion: (this.state.modelTargetVersions.get(request.memberId) ?? 0) as AgentTeamTargetVersion,
    }
  }


  managementGrants(request: AgentTeamManagementGrantsRequest): AgentTeamManagementGrantsResult {
    const grants: AgentTeamManagementGrant[] = []
    for (const grant of this.state.managementGrants.values()) {
      if (grant.managerId === request.memberId) grants.push(this.freezeGrant(grant))
    }
    return Object.freeze({ grants: Object.freeze(grants) })
  }

  private freezeGrant(grant: AgentTeamManagementGrant): AgentTeamManagementGrant {
    return Object.freeze({
      grantRef: grant.grantRef,
      managerId: grant.managerId,
      updateTargets: Object.freeze([...grant.updateTargets]),
      updateFields: Object.freeze([...grant.updateFields]),
    })
  }

  private sameGrantScope(
    grant: AgentTeamManagementGrant,
    request: { readonly managerId: AgentTeamMemberId; readonly updateTargets: readonly AgentTeamMemberId[]; readonly updateFields: readonly AgentTeamManagementField[] },
  ): boolean {
    return grant.managerId === request.managerId
      && isDeepStrictEqual([...grant.updateTargets].sort(), [...request.updateTargets].sort())
      && isDeepStrictEqual([...grant.updateFields].sort(), [...request.updateFields].sort())
  }

  private grantScopeRejection(
    request: { readonly managerId: AgentTeamMemberId; readonly updateTargets: readonly AgentTeamMemberId[]; readonly updateFields: readonly AgentTeamManagementField[] },
  ): AgentTeamManagementRejection | undefined {
    const manager = this.state.members.get(request.managerId)
    if (manager === undefined) return 'binding-unresolved'
    if (manager.state !== 'enabled') return 'member-not-enabled'
    if (request.updateTargets.length === 0 || request.updateFields.length === 0) return 'invalid-request'
    if (new Set(request.updateTargets).size !== request.updateTargets.length) return 'invalid-request'
    if (new Set(request.updateFields).size !== request.updateFields.length) return 'invalid-request'
    const human = this.initialization().data.humanMemberId
    for (const field of request.updateFields) {
      if (field !== 'model' && field !== 'reasoningEffort') return 'field-not-allowed'
    }
    for (const targetId of request.updateTargets) {
      const target = this.state.members.get(targetId)
      if (target === undefined || target.state !== 'enabled' || targetId === request.managerId || targetId === human) return 'target-not-allowed'
    }
    return undefined
  }

  async grantMemberManagement(request: AgentTeamAuthorizedGrantMemberManagementRequest): Promise<AgentTeamLedgerResult<AgentTeamGrantMemberManagementOutcome>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.grantReplayOutcome(existing, request))
      this.assertHumanActor(request.actor)
      const rejection = this.grantScopeRejection(request)
      if (rejection !== undefined) return this.committed({ kind: 'rejected' as const, reason: rejection })
      for (const grant of this.state.managementGrants.values()) {
        if (this.sameGrantScope(grant, request)) return this.committed({ kind: 'unchanged' as const, grant: this.freezeGrant(grant) })
      }
      const base = this.operationBase(request, this.nextSequence())
      const grant: AgentTeamManagementGrant = Object.freeze({
        grantRef: managementGrantRefOf(base.operationId),
        managerId: request.managerId,
        updateTargets: Object.freeze([...request.updateTargets]),
        updateFields: Object.freeze([...request.updateFields]),
      })
      const operation: AgentTeamMemberManagementGrantedOperation = Object.freeze({
        ...base, kind: 'team/member-management-granted', data: Object.freeze({ grant }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted' as const, grant: this.freezeGrant(grant), operationReceipt: this.receipt(operation) })
    })
  }

  private grantReplayOutcome(operation: AgentTeamOperation, request: AgentTeamAuthorizedGrantMemberManagementRequest): AgentTeamGrantMemberManagementOutcome {
    if (operation.kind === 'team/member-management-granted' && operation.actor.kind === 'human'
      && this.sameGrantScope(operation.data.grant, request)) {
      return {
        kind: 'accepted',
        grant: this.freezeGrant(operation.data.grant),
        operationReceipt: this.receipt(operation),
      }
    }
    this.throwRequestCollision(request.requestId)
  }

  async revokeMemberManagement(request: AgentTeamAuthorizedRevokeMemberManagementRequest): Promise<AgentTeamLedgerResult<AgentTeamRevokeMemberManagementOutcome>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.revokeReplayOutcome(existing, request))
      this.assertHumanActor(request.actor)
      const grant = this.state.managementGrants.get(request.grantRef)
      if (grant === undefined) return this.committed({ kind: 'rejected' as const, reason: 'grant-unknown' as const })
      const base = this.operationBase(request, this.nextSequence())
      const operation: AgentTeamMemberManagementRevokedOperation = Object.freeze({
        ...base, kind: 'team/member-management-revoked',
        data: Object.freeze({ grantRef: request.grantRef, managerId: grant.managerId, updateTargets: Object.freeze([...grant.updateTargets]) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted' as const, operationReceipt: this.receipt(operation) })
    })
  }

  private revokeReplayOutcome(operation: AgentTeamOperation, request: AgentTeamAuthorizedRevokeMemberManagementRequest): AgentTeamRevokeMemberManagementOutcome {
    if (operation.kind === 'team/member-management-revoked' && operation.actor.kind === 'human'
      && operation.data.grantRef === request.grantRef) {
      return { kind: 'accepted', operationReceipt: this.receipt(operation) }
    }
    this.throwRequestCollision(request.requestId)
  }

  managedMemberInspect(actor: AgentTeamMemberActor, request: AgentTeamManageInspectRequest): AgentTeamManageInspectResult {
    const manager = this.assertMemberActor(actor)
    const grants: AgentTeamManagementGrant[] = []
    for (const grant of this.state.managementGrants.values()) {
      if (grant.managerId === manager.memberId) grants.push(this.freezeGrant(grant))
    }
    const targetId = request.targetMemberId
    if (targetId === undefined) return Object.freeze({ managerId: manager.memberId, grants: Object.freeze(grants) })
    const covering = grants.filter(grant => grant.updateTargets.includes(targetId))
    const target = this.state.members.get(targetId)
    if (target === undefined || covering.length === 0) return Object.freeze({ managerId: manager.memberId, grants: Object.freeze(grants) })
    if (target.state !== 'enabled') {
      return Object.freeze({
        managerId: manager.memberId,
        grants: Object.freeze(grants),
        target: Object.freeze({ kind: 'unavailable' as const, memberId: target.memberId, handle: target.handle, state: target.state }),
      })
    }
    const fields: AgentTeamManagementField[] = []
    for (const grant of covering) for (const field of grant.updateFields) if (!fields.includes(field)) fields.push(field)
    return Object.freeze({
      managerId: manager.memberId,
      grants: Object.freeze(grants),
      target: Object.freeze({
        kind: 'usable' as const,
        memberId: target.memberId,
        handle: target.handle,
        state: target.state,
        updateFields: Object.freeze(fields),
        target: modelTargetOf(target),
        targetVersion: (this.state.modelTargetVersions.get(targetId) ?? 0) as AgentTeamTargetVersion,
      }),
    })
  }

  private composeManagedTarget(
    prior: AgentTeamMemberModelIntent,
    patch: AgentTeamManagedModelPatch,
    defaultRoute: AgentTeamModelSelection | null,
  ): { readonly kind: 'composed'; readonly target: AgentTeamMemberModelIntent }
    | { readonly kind: 'rejected'; readonly reason: AgentTeamManagedMemberUpdateRejection; readonly detail: string } {
    if (patch.kind === 'clear') return { kind: 'composed', target: null }
    const hasProvider = patch.provider !== undefined && patch.provider.trim() !== ''
    const hasModel = patch.model !== undefined && patch.model.trim() !== ''
    if (hasProvider !== hasModel) {
      return { kind: 'rejected', reason: 'invalid-request', detail: 'a model patch carries provider and model together or not at all' }
    }
    if (!hasProvider && patch.reasoningEffort === undefined) {
      return { kind: 'rejected', reason: 'invalid-request', detail: 'the model patch changes nothing' }
    }
    const route = hasProvider ? { provider: patch.provider as string, model: patch.model as string } : (prior ?? defaultRoute)
    if (route === null) {
      return { kind: 'rejected', reason: 'unsupported-configuration', detail: 'the target inherits a Host default route this Host cannot resolve' }
    }
    const sameRoute = prior !== null && prior.provider === route.provider && prior.model === route.model
    const effort = patch.reasoningEffort !== undefined ? patch.reasoningEffort : (sameRoute ? prior.reasoningEffort : undefined)
    const target: AgentTeamModelSelection = effort === undefined
      ? { provider: route.provider, model: route.model }
      : { provider: route.provider, model: route.model, reasoningEffort: effort }
    return { kind: 'composed', target: Object.freeze(target) }
  }

  async submitManagedMemberUpdate(request: AgentTeamAuthorizedManagedMemberUpdateRequest): Promise<AgentTeamLedgerResult<AgentTeamManagedMemberUpdateOutcome>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) return this.resolved(this.managedUpdateReplayOutcome(existing, request))
      const manager = this.assertMemberActor(request.actor)
      const target = this.state.members.get(request.targetMemberId)
      if (target === undefined) return this.committed({ kind: 'rejected' as const, reason: 'binding-unresolved' as const })
      if (target.state !== 'enabled') return this.committed({ kind: 'rejected' as const, reason: 'member-not-enabled' as const })
      if (request.targetMemberId === manager.memberId || request.targetMemberId === this.initialization().data.humanMemberId) {
        return this.committed({ kind: 'rejected' as const, reason: 'target-not-allowed' as const })
      }
      const prior = modelTargetOf(target)
      const spent = managementFieldsOf(request.modelPatch, prior)
      const covering = [...this.state.managementGrants.values()].filter(grant => grant.managerId === manager.memberId
        && grant.updateTargets.includes(request.targetMemberId) && spent.every(field => grant.updateFields.includes(field)))
      if (covering.length === 0) {
        const coversTarget = [...this.state.managementGrants.values()]
          .some(grant => grant.managerId === manager.memberId && grant.updateTargets.includes(request.targetMemberId))
        return this.committed({ kind: 'rejected' as const, reason: coversTarget ? 'field-not-allowed' as const : 'target-not-allowed' as const })
      }
      const composed = this.composeManagedTarget(prior, request.modelPatch, request.defaultRoute)
      if (composed.kind === 'rejected') return this.committed({ kind: 'rejected' as const, reason: composed.reason, detail: composed.detail })
      const currentVersion = this.state.modelTargetVersions.get(request.targetMemberId) ?? 0
      if (request.expectedTargetVersion !== currentVersion) {
        return this.committed({
          kind: 'conflict' as const, conflictKind: 'stale-target' as const,
          currentTarget: prior, currentTargetVersion: currentVersion as AgentTeamTargetVersion,
        })
      }
      if (isDeepStrictEqual(prior, composed.target)) {
        return this.committed({ kind: 'unchanged' as const, target: prior, targetVersion: currentVersion as AgentTeamTargetVersion })
      }
      const targetVersion = currentVersion + 1
      const base = this.operationBase(request, this.nextSequence())
      const operation: AgentTeamMemberManagedModelUpdatedOperation = Object.freeze({
        ...base, kind: 'team/member-managed-model-updated',
        data: Object.freeze({
          member: this.memberWithModel(target, this.durableMemberSessionOf(target), composed.target),
          managerId: manager.memberId,
          grantRefs: Object.freeze(covering.map(grant => grant.grantRef)),
          intent: Object.freeze({
            expectedTargetVersion: request.expectedTargetVersion,
            patch: Object.freeze({ ...request.modelPatch }) as AgentTeamManagedModelPatch,
          }),
          targetVersion,
          receipt: modelTargetReceiptOf(base.operationId),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({
        kind: 'accepted' as const,
        target: composed.target,
        targetVersion: targetVersion as AgentTeamTargetVersion,
        receipt: modelTargetReceiptOf(operation.operationId),
        operationReceipt: this.receipt(operation),
      })
    })
  }

  private managedUpdateReplayOutcome(operation: AgentTeamOperation, request: AgentTeamAuthorizedManagedMemberUpdateRequest): AgentTeamManagedMemberUpdateOutcome {
    const current = this.state.members.get(request.targetMemberId)
    if (operation.kind === 'team/member-managed-model-updated' && operation.actor.kind === 'member'
      && operation.actor.memberId === request.actor.memberId
      && operation.data.member.memberId === request.targetMemberId
      && operation.data.intent.expectedTargetVersion === request.expectedTargetVersion
      && isDeepStrictEqual(operation.data.intent.patch, request.modelPatch)) {
      return {
        kind: 'accepted',
        target: modelTargetOf(operation.data.member),
        targetVersion: operation.data.targetVersion as AgentTeamTargetVersion,
        receipt: operation.data.receipt,
        operationReceipt: this.receipt(operation),
      }
    }
    return {
      kind: 'conflict',
      conflictKind: 'request-collision',
      currentTarget: current === undefined ? null : modelTargetOf(current),
      currentTargetVersion: (this.state.modelTargetVersions.get(request.targetMemberId) ?? 0) as AgentTeamTargetVersion,
    }
  }

  /** Read saved optional-tool grants without consulting the current runtime registry. */
  toolSelectionOf(memberId: AgentTeamMemberId): { readonly saved: readonly AgentTeamToolGrant[]; readonly selectionVersion: AgentTeamToolSelectionVersion } {
    const selection = this.state.members.get(memberId)?.toolSelection
    // Unified authority: only identity-proven grants are bindable; adopted legacy intent stays removable intent.
    return { saved: selection?.grants ?? [], selectionVersion: selection?.version ?? 0 as AgentTeamToolSelectionVersion }
  }

  /** The full durable selection shape, unified or legacy, plus its version. */
  private selectionOf(memberId: AgentTeamMemberId): { readonly saved: import('./types/tool-catalog-contract.ts').AgentTeamSavedToolSelection; readonly selectionVersion: AgentTeamToolSelectionVersion } {
    const selection = this.state.members.get(memberId)?.toolSelection
    // A Member with no saved selection yet answers with the empty legacy shape: version 0, no grants.
    return {
      saved: selection ?? { version: 0 as AgentTeamToolSelectionVersion, grants: [] },
      selectionVersion: selection?.version ?? 0 as AgentTeamToolSelectionVersion,
    }
  }

  /** The unified selection a new Member starts from: the Host's complete baseline resolution as identity-proven grants plus an empty legacy set, version 1; `undefined` means inadmissible. */
  private creationSelection(
    baseline: readonly import('./types/tool-catalog-contract.ts').AgentTeamBaselineToolGrant[],
  ): import('./types/tool-catalog-contract.ts').AgentTeamUnifiedToolSelection | undefined {
    const grants = baseline.map(grant => Object.freeze({
      ...grant,
      sourceIdentity: Object.freeze({ ...grant.sourceIdentity }),
      ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: Object.freeze({ ...grant.sourceEvidence }) }),
    }))
    if (grants.length === 0) return Object.freeze({ authority: 'unified' as const, version: 1 as AgentTeamToolSelectionVersion, grants: Object.freeze([]), legacyGrants: Object.freeze([]) })
    if (!this.assertToolAdoption(grants, [])) return undefined
    return Object.freeze({ authority: 'unified' as const, version: 1 as AgentTeamToolSelectionVersion, grants: Object.freeze(grants), legacyGrants: Object.freeze([]) })
  }

  /** Structural admission: grant refs and tool names unique across both collections; refusals here are payload defects, not durable states. */
  private assertToolAdoption(
    grants: readonly import('./types/tool-catalog-contract.ts').AgentTeamUnifiedToolGrant[],
    legacyGrants: readonly import('./types/tool-catalog-contract.ts').AgentTeamLegacyToolGrant[],
  ): boolean {
    const refs = new Set<AgentTeamToolGrantRef>()
    const names = new Set<string>()
    // Every unified grant carries a proven identity; adopted legacy intent may not.
    if (grants.some(grant => grant.sourceIdentity === undefined)) return false
    for (const grant of [...grants, ...legacyGrants]) {
      if (refs.has(grant.grantRef) || names.has(grant.name) || grant.name.trim() === ''
        || !/^tool-grant:[^:]+$/.test(grant.grantRef) || !/^[a-f0-9]{64}$/.test(grant.declarationDigest)) return false
      refs.add(grant.grantRef)
      names.add(grant.name)
    }
    return true
  }

  /** Adopt one Member's pre-unified tool facts into the unified authority: the resolved baseline, the unified grants and the adopted legacy intent land in one operation under one version. A refused baseline adopts nothing; the allow snapshot fences a late old writer. */
  adoptMemberToolSelection(request: AgentTeamAuthorizedToolAdoptionRequest): Promise<AgentTeamLedgerResult<AgentTeamMemberToolAdoptionResult>> {
    return this.enqueue(async () => {
      this.assertHumanActor(request.actor)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/member-tool-adopted') return this.resolved({ kind: 'conflict', ...this.selectionOf(request.memberId) })
        const { adoption } = existing.data
        if (adoption.memberId !== request.memberId) return this.resolved({ kind: 'conflict', ...this.selectionOf(request.memberId) })
        const selection = existing.data.member.toolSelection
        if (selection === undefined || selection.authority !== 'unified') return this.resolved({ kind: 'conflict', ...this.selectionOf(request.memberId) })
        return this.resolved({ kind: 'adopted', saved: selection, receipt: this.receipt(existing) })
      }
      const prior = this.state.members.get(request.memberId)
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived') return this.resolved({ kind: 'refused', refusal: 'member-unavailable' })
      if (request.baseline.outcome === 'refused') return this.resolved({ kind: 'refused', refusal: 'baseline-unresolved' })
      const current = this.selectionOf(request.memberId)
      if (request.expectedSelectionVersion !== current.selectionVersion
        || !isDeepStrictEqual(request.allowSnapshot, prior.capabilities?.tools?.allow ?? [])) {
        return this.resolved({ kind: 'conflict', ...current })
      }
      const allowSnapshot = Object.freeze([...request.allowSnapshot])
      const grants = Object.freeze(request.grants.map(grant => Object.freeze({
        ...grant,
        sourceIdentity: Object.freeze({ ...grant.sourceIdentity }),
        ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: Object.freeze({ ...grant.sourceEvidence }) }),
      })))
      const legacyGrants = Object.freeze(request.legacyGrants.map(grant => Object.freeze({
        ...grant,
        ...(grant.sourceIdentity === undefined ? {} : { sourceIdentity: Object.freeze({ ...grant.sourceIdentity }) }),
        ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: Object.freeze({ ...grant.sourceEvidence }) }),
      })))
      if (!this.assertToolAdoption(grants, legacyGrants)) return this.resolved({ kind: 'refused', refusal: 'host-not-ready' })
      const version = current.selectionVersion + 1 as AgentTeamToolSelectionVersion
      const selection = Object.freeze({ authority: 'unified' as const, version, grants, legacyGrants })
      const adoption: AgentTeamMemberToolAdoption = Object.freeze({
        requestId: request.requestId, memberId: request.memberId,
        expectedSelectionVersion: request.expectedSelectionVersion, allowSnapshot,
        baseline: request.baseline, grants, legacyGrants,
      })
      const operation: AgentTeamMemberToolAdoptedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()),
        kind: 'team/member-tool-adopted',
        data: Object.freeze({ member: storedMember({ ...prior, toolSelection: selection }, this.durableMemberSessionOf(prior)), allowSnapshot, adoption }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'adopted', saved: selection, receipt: this.receipt(operation) })
    })
  }

  /**
   * Commit one Human submission against a unified Member: a plain `replace`
   * whose per-token currentness the Host has already resolved, or a
   * `restore-baseline-defaults` that atomically replaces the whole manageable
   * selection with the complete baseline of one read. Both collections land in
   * one operation under one selection version; a refused resolution appends
   * nothing, and the same request with the same payload replays its original
   * acceptance.
   */
  replaceUnifiedToolSelection(request: AgentTeamAuthorizedUnifiedToolSelectionRequest): Promise<AgentTeamLedgerResult<AgentTeamUnifiedToolSelectionOutcome>> {
    return this.enqueue(async () => {
      this.assertHumanActor(request.actor)
      // The retry identity comes first: a replay answers its stored record even
      // when the live projection has moved on, and never resolves fresh sources.
      const existing = this.state.byRequest.get(request.requestId)
      const submission = Object.freeze({
        requestId: request.requestId, memberId: request.memberId,
        expectedSelectionVersion: request.expectedSelectionVersion, intent: request.intent,
      })
      if (existing !== undefined) {
        // A same-request retry answers its original acceptance; a reused request
        // id with a different payload answers conflict, never a fresh commit.
        const stored = existing.kind === 'team/member-tool-selection-replaced' ? existing : undefined
        const storedSelection = stored?.data.member.toolSelection
        if (stored !== undefined && isDeepStrictEqual(stored.data.submission, submission)
          && storedSelection?.authority === 'unified') {
          return this.resolved({ kind: 'accepted', saved: storedSelection, receipt: this.receipt(stored) })
        }
        // A reused request id with a different payload answers conflict against the current selection.
        return this.resolved({ kind: 'conflict', ...this.selectionOf(request.memberId) })
      }
      const prior = this.state.members.get(request.memberId)
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived') {
        return this.resolved({ kind: 'rejected', reason: 'member-unavailable' })
      }
      // Everything below is a fresh acceptance: only a unified Member can take one.
      const current = prior.toolSelection
      if (current === undefined || current.authority !== 'unified') return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      if (request.expectedSelectionVersion !== current.version) return this.resolved({ kind: 'rejected', reason: 'selection-expired' })
      const resolved = request.resolve(prior)
      if (resolved.kind === 'rejected') return this.resolved({ kind: 'rejected', reason: resolved.reason })
      // Restore-default is exactly the complete baseline of one read; a plain
      // replace may keep or drop adopted legacy intent, but never invents it.
      const legacyGrants = request.intent.kind === 'restore-baseline-defaults'
        ? Object.freeze([]) as readonly AgentTeamLegacyToolGrant[]
        : Object.freeze(resolved.legacyGrants.map(grant => Object.freeze({
            ...grant,
            ...(grant.sourceIdentity === undefined ? {} : { sourceIdentity: Object.freeze({ ...grant.sourceIdentity }) }),
            ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: Object.freeze({ ...grant.sourceEvidence }) }),
          })))
      if (request.intent.kind === 'restore-baseline-defaults' && resolved.legacyGrants.length !== 0) {
        return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      }
      // A grant without a proven identity is not admissible: `{ ...undefined }`
      // would silently fabricate an empty identity, so the check runs first.
      if (resolved.grants.some(grant => grant.sourceIdentity === undefined)) {
        return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      }
      const grants = Object.freeze(resolved.grants.map(grant => Object.freeze({
        ...grant, sourceIdentity: Object.freeze({ ...grant.sourceIdentity }),
        ...(grant.sourceEvidence === undefined ? {} : { sourceEvidence: Object.freeze({ ...grant.sourceEvidence }) }),
      })))
      if (!this.assertUnifiedSelection(grants, legacyGrants, current)) return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      const persistedGrantRefs = this.persistedGrantRefs()
      const heldGrantRefs = new Set(current.grants.map(grant => grant.grantRef))
      if (grants.some(grant => !heldGrantRefs.has(grant.grantRef) && persistedGrantRefs.has(grant.grantRef))) {
        return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      }
      if (isDeepStrictEqual(current.grants, grants) && isDeepStrictEqual(current.legacyGrants, legacyGrants)) {
        return this.resolved({ kind: 'unchanged', saved: current })
      }
      if (current.version === Number.MAX_SAFE_INTEGER) return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      const selection = Object.freeze({ authority: 'unified' as const, version: (current.version + 1) as AgentTeamToolSelectionVersion, grants, legacyGrants })
      const member = storedMember({ ...prior, toolSelection: selection }, this.durableMemberSessionOf(prior))
      const operation: AgentTeamMemberToolSelectionReplacedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()),
        kind: 'team/member-tool-selection-replaced',
        data: Object.freeze({ member, submission }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted', saved: selection, receipt: this.receipt(operation) })
    })
  }

  /**
   * Structural admission for one resolved submission: grant refs and tool names
   * unique across both collections, every unified grant proven, and a retained
   * grant byte-identical to the entry it keeps. Refusals here are payload
   * defects, never durable states.
   */
  private persistedGrantRefs(): Set<AgentTeamToolGrantRef> {
    const refs = new Set<AgentTeamToolGrantRef>()
    for (const operation of this.state.ordered) {
      const selection = (operation.data as { readonly member?: { readonly toolSelection?: { readonly grants?: readonly AgentTeamToolGrant[]; readonly legacyGrants?: readonly AgentTeamLegacyToolGrant[] } } }).member?.toolSelection
      for (const grant of selection?.grants ?? []) refs.add(grant.grantRef)
      for (const grant of selection?.legacyGrants ?? []) refs.add(grant.grantRef)
    }
    return refs
  }

  private assertUnifiedSelection(
    grants: readonly AgentTeamUnifiedToolGrant[],
    legacyGrants: readonly AgentTeamLegacyToolGrant[],
    current: AgentTeamUnifiedToolSelection,
  ): boolean {
    const refs = new Set<AgentTeamToolGrantRef>()
    const names = new Set<string>()
    // Every unified grant carries a proven identity; adopted legacy intent may not.
    if (grants.some(grant => grant.sourceIdentity === undefined)) return false
    for (const grant of [...grants, ...legacyGrants]) {
      if (refs.has(grant.grantRef) || names.has(grant.name) || grant.name.trim() === ''
        || !/^tool-grant:[^:]+$/.test(grant.grantRef) || !/^[a-f0-9]{64}$/.test(grant.declarationDigest)) return false
      refs.add(grant.grantRef)
      names.add(grant.name)
      const original = [...current.grants, ...current.legacyGrants].find(value => value.grantRef === grant.grantRef)
      if (original !== undefined && !isDeepStrictEqual(original, grant)) return false
    }
    return true
  }

  /** Commit one narrow optional-tool edit after durable retry identity and the selection-version fence. */
  submitMemberToolSelection(request: AgentTeamAuthorizedToolSelectionRequest): Promise<AgentTeamLedgerResult<AgentTeamSubmitMemberToolSelectionResult>> {
    return this.enqueue(async () => {
      this.assertHumanActor(request.actor)
      const existing = this.state.byRequest.get(request.requestId)
      const current = this.toolSelectionOf(request.memberId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/member-tool-selection-submitted') return this.resolved({ kind: 'conflict', ...current })
        const { resolve: _resolve, actor: _actor, ...submission } = request
        if (!this.sameActor(existing.actor, request.actor) || !isDeepStrictEqual(existing.data.submission, submission)) {
          return this.resolved({ kind: 'conflict', ...current })
        }
        const selection = existing.data.member.toolSelection!
        return this.resolved({ kind: 'accepted', saved: selection.grants, selectionVersion: selection.version, receipt: this.receipt(existing) })
      }
      const prior = this.state.members.get(request.memberId)
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived') {
        return this.resolved({ kind: 'rejected', reason: 'member-unavailable' })
      }
      // A unified Member's tools move only through the unified authority; this legacy entry would drop their identity and adopted intent.
      if (prior.toolSelection?.authority === 'unified') throw new AgentTeamToolCapabilityWriteRefusedError()
      if (request.expectedSelectionVersion !== current.selectionVersion) return this.resolved({ kind: 'conflict', ...current })
      const resolved = request.resolve(prior)
      if (resolved.kind === 'rejected') return this.resolved(resolved)
      const names = new Set<string>()
      const refs = new Set<AgentTeamToolGrantRef>()
      for (const grant of resolved.grants) {
        if (grant.name.trim() === '' || !/^tool-grant:[^:]+$/.test(grant.grantRef) || !/^[a-f0-9]{64}$/.test(grant.declarationDigest)
          || names.has(grant.name) || refs.has(grant.grantRef)) return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
        names.add(grant.name)
        refs.add(grant.grantRef)
      }
      if (isDeepStrictEqual(current.saved, resolved.grants)) return this.resolved({ kind: 'unchanged', ...current })
      if (current.selectionVersion === Number.MAX_SAFE_INTEGER) return this.resolved({ kind: 'rejected', reason: 'invalid-request' })
      const version = current.selectionVersion + 1 as AgentTeamToolSelectionVersion
      const grants = Object.freeze(resolved.grants.map(grant => Object.freeze({ ...grant })))
      const { resolve: _resolve, actor: _actor, ...submission } = request
      const operation: AgentTeamMemberToolSelectionSubmittedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()),
        kind: 'team/member-tool-selection-submitted',
        data: Object.freeze({
          member: storedMember({ ...prior, toolSelection: Object.freeze({ version, grants }) }, this.durableMemberSessionOf(prior)),
          submission: Object.freeze({ ...submission, selected: Object.freeze(submission.selected.map(choice => Object.freeze({ ...choice }))) }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed({ kind: 'accepted', saved: grants, selectionVersion: version, receipt: this.receipt(operation) })
    })
  }

  resumeMember(request: AgentTeamAuthorizedSetMemberStateRequest): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.setMemberState(request, 'enabled')
  }

  getMember(memberId: AgentTeamMemberId): AgentTeamAgentMember | undefined {
    return this.state.members.get(memberId)
  }

  /**
   * Record one prepared route admission attempt before any external effect
   * runs. The attempt identity anchors the write: a retry replays the same
   * receipt instead of appending a second prepared record, and a different
   * payload under the same identity is refused rather than silently adopted.
   * The idempotent branch answers before any authorization, exactly as every
   * other kind's request path does, so a retried identity is never re-admitted
   * against later state.
   */
  recordRouteAdmissionPrepared(request: AgentTeamHostRouteAttemptRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-prepared:${request.attempt.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/route-admission-prepared'
          || !isDeepStrictEqual(existing.data.attempt, request.attempt)
          || existing.data.phase !== request.phase
          || existing.data.workspaceId !== request.workspaceId
          || existing.data.sessionCutoffSeq !== request.sessionCutoffSeq
          || existing.data.turn !== request.turn || existing.data.step !== request.step
          || (existing.data.range?.startSeq ?? null) !== (request.range?.startSeq ?? null)
          || (existing.data.range?.endSeq ?? null) !== (request.range?.endSeq ?? null)
          || !isDeepStrictEqual(existing.data.pendingMessageIds, [...request.pendingMessageIds])) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      this.assertRouteAttemptMember(request.attempt)
      // Both endpoints of a migration's range are history the Session already
      // held, and both lie strictly before the cut this attempt opened at: the
      // cut is the gap offset, not part of that history, and the compaction
      // markers land after it. Its ordering is the surface's — the compaction
      // engine compacts a positional span, whose sequence numbers a replacement
      // node may leave non-monotonic — so the gate proves the span's positions
      // and tool pairing before it writes, and this ledger refuses a range whose
      // either endpoint is not history before the cut.
      if (request.range !== undefined
        && (!Number.isSafeInteger(request.range.startSeq) || request.range.startSeq < 0
          || !Number.isSafeInteger(request.range.endSeq) || request.range.endSeq < 0
          || request.range.startSeq >= request.sessionCutoffSeq
          || request.range.endSeq >= request.sessionCutoffSeq)) {
        throw new Error('a migration range must be history whose both endpoints lie before the attempt cut')
      }
      const operation: AgentTeamRouteAdmissionPreparedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-admission-prepared',
        data: Object.freeze({
          attempt: request.attempt,
          workspaceId: request.workspaceId,
          phase: request.phase,
          sessionCutoffSeq: request.sessionCutoffSeq,
          turn: request.turn,
          step: request.step,
          ...(request.range === undefined ? {} : { range: Object.freeze({ startSeq: request.range.startSeq, endSeq: request.range.endSeq }) }),
          pendingMessageIds: Object.freeze([...request.pendingMessageIds]),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  /** Record one attempt that ended before any external effect ran; no effect record may follow it. */
  recordRouteAdmissionStopped(request: AgentTeamHostRouteStopRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-stopped:${request.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/route-admission-stopped' || existing.data.detail !== request.detail) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      if (request.detail.trim() === '') throw new Error('a stopped route attempt needs its diagnostic detail')
      const attempt = this.routeAttemptForWrite(request.attemptId, 'prepared')
      this.assertRouteAttemptMember(attempt)
      const operation: AgentTeamRouteAdmissionStoppedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-admission-stopped',
        data: Object.freeze({ attempt, detail: request.detail }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  /**
   * Record one migration summary's durable association with its attempt. The
   * association names the exact compaction transaction and whether a real
   * persistence listener joined the barrier that preceded this record; it
   * never asserts the summary content itself.
   */
  recordRouteMigrationCommitted(request: AgentTeamHostRouteCommitRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-committed:${request.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/route-migration-committed'
          || existing.data.compactionId !== request.compactionId
          || existing.data.startSeq !== request.startSeq || existing.data.endSeq !== request.endSeq
          || existing.data.flushParticipated !== request.flushParticipated) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      // A completion is durable only when a real persistence listener joined
      // the barrier that preceded it: `false` is refused here, never folded as
      // a committed migration.
      if (request.flushParticipated !== true) throw new Error('a migration commit requires a barrier a persistence listener joined')
      // The completion is the transition itself: the attempt must still be the
      // prepared migration this ledger holds, and only a migration phase closes
      // this way.
      const attempt = this.routeAttemptForWrite(request.attemptId, 'prepared')
      const live = this.state.routeAttempts.get(request.attemptId)!
      if (live.phase !== 'migration') throw new Error(`the route attempt '${request.attemptId}' is not a prepared migration`)
      this.assertRouteAttemptMember(attempt)
      if (request.compactionId.trim() === '' || !Number.isSafeInteger(request.startSeq) || !Number.isSafeInteger(request.endSeq)
        || request.startSeq >= request.endSeq || request.startSeq < live.sessionCutoffSeq) {
        throw new Error('the migration completion names an unusable compaction transaction')
      }
      const operation: AgentTeamRouteMigrationCommittedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-migration-committed',
        data: Object.freeze({
          attempt,
          compactionId: request.compactionId,
          startSeq: request.startSeq,
          endSeq: request.endSeq,
          flushParticipated: request.flushParticipated,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  /** Record that one real ordinary request went out under its attempt, by the header position it logged. */
  recordRouteRequestAssociated(request: AgentTeamHostRouteAssociationRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-associated:${request.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        // §17.3: the retry compares the whole frozen association payload — a
        // field that may be undefined on both sides proves nothing.
        if (existing.kind !== 'team/route-request-associated'
          || existing.data.settlementType !== request.settlementType
          || existing.data.settlementSeq !== request.settlementSeq
          || existing.data.turn !== request.turn || existing.data.step !== request.step
          || (existing.data.headerSeq ?? null) !== (request.headerSeq ?? null)) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      const attempt = this.routeAttemptForAssociation(request.attemptId)
      this.assertRouteAttemptMember(attempt)
      const live = this.state.routeAttempts.get(request.attemptId)!
      // §15: the settlement identity must be this attempt's own call — its turn
      // and step, and a position at or after the cut the record opened with.
      // The header in force then is the route evidence the settlement cannot
      // carry (a model source names provider and model, never the effort), so it
      // is part of the association identity, not an optional annotation.
      if (!Number.isSafeInteger(request.settlementSeq) || request.settlementSeq < live.sessionCutoffSeq
        || !Number.isSafeInteger(request.headerSeq) || request.headerSeq < 0
        || request.turn !== live.turn || request.step !== live.step) {
        throw new Error('the request association names an unusable settlement identity')
      }
      const operation: AgentTeamRouteRequestAssociatedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-request-associated',
        data: Object.freeze({
          attempt,
          settlementType: request.settlementType,
          settlementSeq: request.settlementSeq,
          headerSeq: request.headerSeq,
          turn: request.turn,
          step: request.step,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  /** Record one admission failure as a durable pause of the Member's new normal. */
  recordRouteAdmissionPaused(request: AgentTeamHostRoutePauseRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-paused:${request.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        // The verdict is part of the pause's identity: a differing retry collides.
        if (existing.kind !== 'team/route-admission-paused'
          || existing.data.stage !== request.stage || existing.data.detail !== request.detail
          || existing.data.dispatched !== request.dispatched) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      if (request.detail.trim() === '') throw new Error('a paused route attempt needs its diagnostic detail')
      const attempt = this.routeAttemptForWrite(request.attemptId, 'prepared')
      const operation: AgentTeamRouteAdmissionPausedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-admission-paused',
        data: Object.freeze({
          attempt, stage: request.stage, detail: request.detail,
          ...(request.dispatched === undefined ? {} : { dispatched: request.dispatched }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

    recordRouteAdmissionCancelled(request: AgentTeamHostRouteCancelRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-cancelled:${request.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/route-admission-cancelled' || existing.data.detail !== request.detail) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      if (request.detail.trim() === '') throw new Error('a cancelled route attempt needs its diagnostic detail')
      const attempt = this.routeAttemptForWrite(request.attemptId, 'prepared')
      const operation: AgentTeamRouteAdmissionCancelledOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-admission-cancelled',
        data: Object.freeze({ attempt, detail: request.detail }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

    recordRouteAdmissionRecovered(request: AgentTeamHostRouteRecoveryRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-recovered:${request.pausedSequence}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/route-admission-recovered' || existing.data.attempt.attemptId !== request.attemptId
          || existing.data.detail !== request.detail) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      if (request.detail.trim() === '') throw new Error('a recovered route attempt needs its diagnostic detail')
      if (!Number.isSafeInteger(request.pausedSequence) || request.pausedSequence < 1) throw new Error('invalid recovery pause sequence')
      const live = this.state.routeAttempts.get(request.attemptId)
      if (live === undefined || live.status !== 'paused' || live.pausedSequence !== request.pausedSequence) {
        throw new Error('the named route attempt has no current pause to recover')
      }
      const operation: AgentTeamRouteAdmissionRecoveredOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-admission-recovered',
        data: Object.freeze({ attempt: live.attempt, pausedSequence: request.pausedSequence, detail: request.detail }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  /** The attempt one abandonment resolves: whichever the fold keeps open — prepared or paused — never one whose outcome is already known. */
  private routeAttemptForAbandon(attemptId: string): AgentTeamRouteAttempt {
    const live = this.state.routeAttempts.get(attemptId)
    if (live === undefined) throw new Error(`the route attempt '${attemptId}' is unknown to this ledger`)
    if (live.status !== 'prepared' && live.status !== 'paused') {
      throw new Error(`the route attempt '${attemptId}' holds no outcome this ledger cannot already prove`)
    }
    return live.attempt
  }

  /** Record the user's explicit abandonment of one attempt whose effect can never be proven. */
  recordRouteAdmissionAbandoned(request: AgentTeamHostRouteAbandonRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:route-abandoned:${request.attemptId}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/route-admission-abandoned' || existing.data.detail !== request.detail) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      if (request.detail.trim() === '') throw new Error('an abandoned route attempt needs its diagnostic detail')
      const attempt = this.routeAttemptForAbandon(request.attemptId)
      const operation: AgentTeamRouteAdmissionAbandonedOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: HOST_ACTOR }, this.nextSequence()),
        kind: 'team/route-admission-abandoned',
        data: Object.freeze({ attempt, detail: request.detail }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  /** Every route admission attempt the ledger fold currently derives, for the Host's cold reconciliation and projection. */
  routeAttemptStates(): ReadonlyMap<string, RouteAttemptFoldState> {
    return this.state.routeAttempts
  }

  committedReceiptOf(requestId: AgentTeamRequestId): AgentTeamOperationReceipt | undefined {
    const stored = this.state.byRequest.get(requestId)
    return stored === undefined ? undefined : this.receipt(stored)
  }

  sessionResetIntentOf(requestId: AgentTeamRequestId): AgentTeamMemberSessionResetIntentOperation['data'] | undefined {
    const stored = this.state.byRequest.get(`agent-team:session-reset-intent:${String(requestId)}` as AgentTeamRequestId)
    return stored !== undefined && stored.kind === 'team/member-session-reset-intent' ? stored.data : undefined
  }

  droppedInputIdsOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): ReadonlySet<string> {
    const proven = this.state.sessionResets.get(bindingKey(memberId, workspaceId)) ?? []
    return new Set(proven.filter(reset => reset.dropped).flatMap(reset => reset.droppedInputIds))
  }

  memberSessionResetOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): { readonly sessionId: SessionId; readonly droppedInputCount: number; readonly liveBefore: boolean; readonly switched: boolean } | undefined {
    const key = bindingKey(memberId, workspaceId)
    const proven = (this.state.sessionResets.get(key) ?? []).filter(reset => reset.dropped)
    const reset = proven.at(-1)
    if (reset === undefined) return undefined
    let open = 0
    let closed = 0
    for (const record of proven) {
      open += record.droppedInputIds.length
      if (this.state.resetSettlements.get(resetSettlementKey(key, record.previousSessionId, record.previousGeneration)) === record.successorSessionId) {
        closed = open
        open = 0
      }
    }
    const binding = this.state.executionBindings.get(key)
    const switched = binding !== undefined && binding.state === 'active' && binding.currentSessionId === reset.successorSessionId
    return Object.freeze({
      sessionId: reset.successorSessionId,
      droppedInputCount: switched ? closed : open,
      liveBefore: reset.liveBefore,
      switched,
    })
  }

  private requireHostActor(actor: AgentTeamActor): void {
    if (actor.kind !== 'host') throw new Error('route admission records require Host authority')
  }

  /**
   * The attempt a later route record belongs to, as this ledger's own prepared
   * record holds it. A record naming an attempt the fold does not hold in the
   * state its kind requires is refused, and the stored record carries the
   * prepared identity — never a caller's restatement of it.
   */
  private routeAttemptForWrite(attemptId: string, expected: 'prepared' | 'committed'): AgentTeamRouteAttempt {
    const live = this.state.routeAttempts.get(attemptId)
    if (live === undefined) throw new Error(`the route attempt '${attemptId}' is unknown to this ledger`)
    if (expected === 'prepared' && live.status !== 'prepared') throw new Error(`the route attempt '${attemptId}' is not prepared`)
    if (expected === 'committed' && (live.status !== 'committed' || live.phase !== 'migration')) {
      throw new Error(`the route attempt '${attemptId}' has no committed migration`)
    }
    return live.attempt
  }

  /**
   * The attempt a request association belongs to: a migration's real request
   * closes only after its migration committed, while a first, same, or
   * effort-only admission closes straight from its prepared attempt — those
   * phases run no compaction, so demanding a commit would leave them open
   * forever.
   */
  private routeAttemptForAssociation(attemptId: string): AgentTeamRouteAttempt {
    const live = this.state.routeAttempts.get(attemptId)
    if (live === undefined) throw new Error(`the route attempt '${attemptId}' is unknown to this ledger`)
    if (live.phase === 'migration') {
      if (live.status !== 'committed') throw new Error(`the route attempt '${attemptId}' has no committed migration to associate a request with`)
      return live.attempt
    }
    if (live.status !== 'prepared' && live.status !== 'associated') throw new Error(`the route attempt '${attemptId}' is not an open admission`)
    return live.attempt
  }

  /**
   * The live attempt one later route record belongs to, as the fold derives it
   * from the records before it. The validator refuses a log whose record
   * arrives without the attempt it names, so a missing or terminal attempt
   * here means this fold was driven outside that validation and no substitute
   * state is invented for it.
   */
  private routeAttemptAt(target: Projection, attemptId: string, liveStatus: 'prepare' | 'commit'): RouteAttemptFoldState {
    const prior = target.routeAttempts.get(attemptId)
    if (prior === undefined || (liveStatus === 'prepare' && prior.status !== 'prepared') || (liveStatus === 'commit' && prior.status !== 'committed')) {
      throw new Error(`the route record for attempt '${attemptId}' names an attempt the ledger does not hold as ${liveStatus}d`)
    }
    return prior
  }

  /**
   * The attempt one request association closes: a migration's request after its
   * migration committed, any other phase's request straight from its prepared
   * attempt. Mirrors the validator so a validated log never folds differently.
   */
  private routeAttemptForAssociationFold(target: Projection, attemptId: string): RouteAttemptFoldState {
    const prior = target.routeAttempts.get(attemptId)
    if (prior === undefined || (prior.phase === 'migration' ? prior.status !== 'committed' : prior.status !== 'prepared')) {
      throw new Error(`the request association for attempt '${attemptId}' names an attempt this ledger does not hold open for it`)
    }
    return prior
  }

  private assertRouteAttemptMember(attempt: AgentTeamRouteAttempt): void {
    const member = this.state.members.get(attempt.memberId)
    if (member === undefined || member.state !== 'enabled') throw new Error(`Agent Member '${attempt.memberId}' is unavailable for a route admission record`)
    if (attempt.sessionId.trim() === '') throw new Error('a route attempt names no Session')
    const version = attempt.targetVersion
    if (!Number.isSafeInteger(version) || version < 0) throw new Error('a route attempt names an invalid target version')
    if (version > 0 && attempt.receiptRef === undefined) throw new Error('a target-versioned route attempt names no acceptance receipt')
    if (version === 0 && attempt.receiptRef !== undefined) throw new Error('a version-zero route attempt names no acceptance receipt')
    if (version > (this.state.modelTargetVersions.get(attempt.memberId) ?? 0)) throw new Error('a route attempt froze a target version this ledger has not accepted')
  }

  /** The durable model target facts of one Member: the accepted intent, its monotonic version, and the receipt of the operation that accepted it. */
  modelTargetOf(memberId: AgentTeamMemberId): {
    readonly target: AgentTeamMemberModelIntent
    readonly targetVersion: AgentTeamTargetVersion
    readonly receipt?: AgentTeamReceiptRef | undefined
  } {
    const member = this.state.members.get(memberId)
    const receipt = this.state.modelTargetReceipts.get(memberId)
    return {
      target: member === undefined ? null : modelTargetOf(member),
      targetVersion: (this.state.modelTargetVersions.get(memberId) ?? 0) as AgentTeamTargetVersion,
      ...(receipt === undefined ? {} : { receipt }),
    }
  }

  /**
   * The retired Session this Member most recently left through a swap — the
   * lineage parent a crash between the durable binding commit and the new
   * Session's activation recreates the successor from, read from the audit projection.
   */
  previousSessionForMember(memberId: AgentTeamMemberId): SessionId | undefined {
    return this.state.sessionTransitions.get(memberId)?.previousSessionId
  }

  /** The latest session transition this Member committed, which crash recovery redelivers against. */
  lastTransitionForMember(memberId: AgentTeamMemberId): { readonly previousSessionId: SessionId; readonly targetSessionId: SessionId; readonly inputFromSeq?: SessionLogOffset } | undefined {
    return this.state.sessionTransitions.get(memberId) === undefined
      ? undefined
      : { ...this.state.sessionTransitions.get(memberId)! }
  }

  taskContext(taskRef: AgentTeamTaskRef): AgentTeamTaskContext | undefined {
    return this.state.taskContexts.get(taskRef)
  }

  taskContextFor(workspaceId: WorkspaceId, taskRef: AgentTeamTaskRef): AgentTeamTaskContextResult {
    const task = this.requireTask(workspaceId, taskRef)
    return this.taskContextResult(task.taskRef)
  }

  recordTaskCheckpoint(request: AgentTeamAuthorizedRecordTaskCheckpointRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskContextResult>> {
    return this.enqueue(async () => {
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Task Context recording requires Host authority')
      const checkpoint = this.assertTaskContextPayload(taskCheckpointSchema, request.checkpoint) as unknown as AgentTeamResearchCheckpoint
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTaskContextRequest(existing, { taskRef: request.taskRef, checkpoint })
        return this.resolved(this.taskContextResult(request.taskRef))
      }
      const task = this.requireContextTask(request.workspaceId, request.taskRef)
      for (const [index, fact] of checkpoint.facts.entries()) this.assertCheckpointSource(fact.source as AgentTeamCheckpointSource, index, task)
      const held = this.state.taskContexts.get(task.taskRef)
      const next = (held?.checkpoints.at(-1)?.revision ?? 0) + 1
      if (checkpoint.revision !== next) throw new Error(`the next Checkpoint revision of this Task is ${next}`)
      const operation: AgentTeamTaskCheckpointRecordedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/task-checkpoint-recorded',
        data: Object.freeze({ taskRef: task.taskRef, checkpoint: freezeCheckpoint(checkpoint) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.taskContextResult(operation.data.taskRef))
    })
  }

  /**
   * Record what a spawned Member received. The manifest is bounded twice — entry count by the schema, serialized size
   * here — because the size bound is a number a caller can exceed in one statement and the count alone would let a few
   * long statements carry a transcript through a doorway this card exists to keep narrow.
   */
  recordTaskManifest(request: AgentTeamAuthorizedRecordTaskManifestRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskContextResult>> {
    return this.enqueue(async () => {
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Task Context recording requires Host authority')
      const manifest = this.assertTaskContextPayload(inclusionManifestSchema, request.manifest) as unknown as AgentTeamInclusionManifest
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTaskContextRequest(existing, { taskRef: request.taskRef, manifest })
        return this.resolved(this.taskContextResult(request.taskRef))
      }
      const task = this.requireContextTask(request.workspaceId, request.taskRef)
      const size = JSON.stringify(manifest.entries).length
      if (size > INCLUSION_MANIFEST_MAX_CHARS) {
        throw new Error(`Inclusion Manifest '${manifest.manifestId}' is ${size} characters, over the ${INCLUSION_MANIFEST_MAX_CHARS}-character bound`)
      }
      const held = this.state.taskContexts.get(task.taskRef)
      if (held?.manifests.some(entry => entry.manifestId === manifest.manifestId) === true) {
        throw new Error(`Inclusion Manifest '${manifest.manifestId}' is already recorded on this Task`)
      }
      manifest.entries.forEach((entry, index) => {
        if (entry.kind === 'fact' && held?.checkpoints.some(owned => owned.checkpointId === entry.checkpointId) !== true) {
          throw new Error(`Inclusion Manifest '${manifest.manifestId}' entry ${index} names Checkpoint '${entry.checkpointId}', which this Task does not hold`)
        }
        if (entry.kind === 'artifact' && held?.artifacts.some(owned => owned.artifactId === entry.artifactId) !== true) {
          throw new Error(`Inclusion Manifest '${manifest.manifestId}' entry ${index} names Artifact '${entry.artifactId}', which this Task does not hold`)
        }
      })
      const operation: AgentTeamTaskManifestRecordedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/task-manifest-recorded',
        data: Object.freeze({ taskRef: task.taskRef, manifest: freezeManifest(manifest) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.taskContextResult(operation.data.taskRef))
    })
  }

  recordTaskAttempt(request: AgentTeamAuthorizedRecordTaskAttemptRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskContextResult>> {
    return this.enqueue(async () => {
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Task Context recording requires Host authority')
      const attempt = this.assertTaskContextPayload(taskAttemptSchema, request.attempt) as unknown as AgentTeamAttempt
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTaskContextRequest(existing, { taskRef: request.taskRef, attempt })
        return this.resolved(this.taskContextResult(request.taskRef))
      }
      const task = this.requireContextTask(request.workspaceId, request.taskRef)
      const held = this.state.taskContexts.get(task.taskRef)
      if (held?.attempts.some(entry => entry.attemptId === attempt.attemptId) === true) throw new Error(`Attempt '${attempt.attemptId}' is already recorded on this Task`)
      if (held?.checkpoints.some(entry => entry.checkpointId === attempt.checkpointId) !== true) throw new Error(`Attempt '${attempt.attemptId}' names Checkpoint '${attempt.checkpointId}', which this Task does not hold`)
      if (attempt.inheritedPrefix.fromSeq !== 0) throw new Error(`Attempt '${attempt.attemptId}' inherited prefix must start at seq 0, not ${attempt.inheritedPrefix.fromSeq}`)
      if (attempt.kind === 'verification') {
        if (held?.rejections.some(entry => entry.candidateRevision === attempt.candidateRevision) === true) {
          throw new Error(`Attempt '${attempt.attemptId}' verifies candidate revision ${attempt.candidateRevision}, which this Task already refused`)
        }
        const implementer = held?.attempts.find(entry => entry.kind !== 'verification' && entry.candidateRevision === attempt.candidateRevision && entry.memberId === attempt.memberId)
        if (implementer !== undefined) {
          throw new Error(`Attempt '${attempt.attemptId}' verifies candidate revision ${attempt.candidateRevision}, which Member '${attempt.memberId}' implemented in '${implementer.attemptId}'`)
        }
      } else {
        const refused = held?.rejections.reduce((highest, entry) => Math.max(highest, entry.candidateRevision), 0) ?? 0
        if (attempt.candidateRevision !== refused + 1) throw new Error(`Attempt '${attempt.attemptId}' targets candidate revision ${attempt.candidateRevision}, but the revision after the last rejection is ${refused + 1}`)
        if (refused >= 1 && attempt.kind !== 'repair') throw new Error(`Attempt '${attempt.attemptId}' advances candidate revision ${attempt.candidateRevision} after a rejection, so its kind must be repair`)
        if (attempt.kind === 'repair' && held?.rejections.some(entry => entry.candidateRevision === refused) !== true) {
          throw new Error(`Attempt '${attempt.attemptId}' is a repair, but repair needs a rejection of candidate revision ${refused}`)
        }
        if (held?.attempts.some(entry => entry.kind !== 'verification' && entry.candidateRevision === attempt.candidateRevision) === true) {
          throw new Error(`Attempt '${attempt.attemptId}' repeats candidate revision ${attempt.candidateRevision}, which this Task already recorded`)
        }
        const reviewer = held?.attempts.find(entry => entry.kind === 'verification' && entry.candidateRevision === attempt.candidateRevision && entry.memberId === attempt.memberId)
        if (reviewer !== undefined) {
          throw new Error(`Attempt '${attempt.attemptId}' writes candidate revision ${attempt.candidateRevision} as Member '${attempt.memberId}', which already reviewed it in '${reviewer.attemptId}'`)
        }
      }
      const recorded = Object.freeze({ ...attempt, inheritedPrefix: Object.freeze({ ...attempt.inheritedPrefix }) })
      const operation: AgentTeamTaskAttemptRecordedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/task-attempt-recorded',
        data: Object.freeze({ taskRef: task.taskRef, attempt: recorded }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.taskContextResult(operation.data.taskRef))
    })
  }

  recordTaskArtifact(request: AgentTeamAuthorizedRecordTaskArtifactRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskContextResult>> {
    return this.enqueue(async () => {
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Task Context recording requires Host authority')
      const artifact = this.assertTaskContextPayload(taskArtifactSchema, request.artifact) as unknown as AgentTeamArtifact
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTaskContextRequest(existing, { taskRef: request.taskRef, artifact })
        return this.resolved(this.taskContextResult(request.taskRef))
      }
      const task = this.requireContextTask(request.workspaceId, request.taskRef)
      const held = this.state.taskContexts.get(task.taskRef)
      const attempt = held?.attempts.find(entry => entry.attemptId === artifact.attemptId)
      if (attempt === undefined) throw new Error(`Artifact '${request.artifact.artifactId}' names Attempt '${request.artifact.attemptId}', which this Task does not hold`)
      if (artifact.candidateRevision !== attempt.candidateRevision) throw new Error(`Artifact '${artifact.artifactId}' must belong to candidate revision ${attempt.candidateRevision}`)
      if (held?.artifacts.some(entry => entry.artifactId === artifact.artifactId) === true) throw new Error(`Artifact '${artifact.artifactId}' is already recorded on this Task`)
      const recordedArtifact = Object.freeze({ ...artifact })
      const operation: AgentTeamTaskArtifactRecordedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/task-artifact-recorded',
        data: Object.freeze({ taskRef: task.taskRef, artifact: recordedArtifact }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.taskContextResult(operation.data.taskRef))
    })
  }

  recordTaskRejection(request: AgentTeamAuthorizedRecordTaskRejectionRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskContextResult>> {
    return this.enqueue(async () => {
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Task Context recording requires Host authority')
      const rejection = this.assertTaskContextPayload(taskRejectionSchema, request.rejection) as unknown as AgentTeamRejection
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTaskContextRequest(existing, { taskRef: request.taskRef, rejection })
        return this.resolved(this.taskContextResult(request.taskRef))
      }
      const task = this.requireContextTask(request.workspaceId, request.taskRef)
      const held = this.state.taskContexts.get(task.taskRef)
      if (rejection.findings.length === 0) throw new Error(`rejection of candidate revision ${rejection.candidateRevision} must state at least one finding`)
      if (held?.attempts.some(entry => entry.kind !== 'verification' && entry.candidateRevision === rejection.candidateRevision) !== true) {
        throw new Error(`rejection of candidate revision ${rejection.candidateRevision} needs an attempt that produced that candidate, which this Task does not hold`)
      }
      const verifier = held?.attempts.find(entry => entry.attemptId === rejection.verifierAttemptId)
      if (verifier === undefined || verifier.kind !== 'verification') throw new Error(`rejection of candidate revision ${rejection.candidateRevision} needs a verification attempt, not '${rejection.verifierAttemptId}'`)
      if (verifier.candidateRevision !== rejection.candidateRevision) {
        throw new Error(`rejection of candidate revision ${rejection.candidateRevision} names verification '${rejection.verifierAttemptId}', which verifies candidate revision ${verifier.candidateRevision}`)
      }
      const recorded = Object.freeze({ candidateRevision: rejection.candidateRevision, verifierAttemptId: rejection.verifierAttemptId,
        findings: Object.freeze(rejection.findings.map(entry => Object.freeze({ ...entry }))) })
      const operation: AgentTeamTaskRejectionRecordedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/task-rejection-recorded',
        data: Object.freeze({ taskRef: task.taskRef, rejection: recorded }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.taskContextResult(operation.data.taskRef))
    })
  }

  private requireContextTask(workspaceId: WorkspaceId, taskRef: AgentTeamTaskRef): AgentTeamTask {
    const task = this.state.tasks.get(taskRef)
    if (task === undefined) throw new Error(`Task '${taskRef}' is not in this ledger`)
    if (this.state.projects.get(task.projectRef)?.workspaceId !== workspaceId) throw new Error(`Task '${taskRef}' does not belong to Workspace '${workspaceId}'`)
    // Terminal Context is an append-only archive: the resolution this Task already
    // reached is final, so every Context write through this shared precondition stops
    // here — before any payload guard can mistake a refusal for a fresh record.
    if (task.resolution !== 'open') throw new Error(`Task '${taskRef}' is ${task.resolution}; its Context is read-only after resolution`)
    return task
  }

  private assertTaskContextPayload<T>(schema: ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data
    const issue = parsed.error.issues[0]
    const at = issue === undefined || issue.path.length === 0 ? 'payload' : `payload.${issue.path.join('.')}`
    throw new Error(`Agent Team Task Context ${at} is not a recordable shape: ${issue?.message ?? 'invalid'}`)
  }

  private assertCheckpointSource(source: AgentTeamCheckpointSource | undefined, index: number, task: AgentTeamTask): void {
    const refuse = (why: string): never => {
      throw new Error(`Agent Team Checkpoint fact ${index} source ${why}`)
    }
    const record = source as AgentTeamCheckpointSource
    if (record.kind === 'file') return
    if (record.kind === 'thread') {
      const threadRef = record.threadRef as AgentTeamThreadRef
      const owner = this.state.projectRefByThread.get(threadRef)
      if (owner === undefined) refuse(`names Thread '${record.threadRef}', which this ledger does not hold`)
      else if (owner !== task.projectRef) refuse(`names Thread '${record.threadRef}', which belongs to another Project`)
      return
    }
    if (record.kind === 'message') {
      const message = this.state.messagesByRef.get(record.messageRef as AgentTeamMessageRef)
      if (message === undefined) refuse(`names Message '${record.messageRef}', which this ledger does not hold`)
      else if (this.state.projectRefByThread.get(message.threadRef) !== task.projectRef) refuse(`names Message '${record.messageRef}', which belongs to another Project`)
      return
    }
    if (!this.state.byOperation.has(record.operationId)) refuse(`names operation '${record.operationId}', which this ledger does not hold`)
  }

  private assertSameTaskContextRequest(existing: AgentTeamOperation, request: unknown): void {
    const asked = request as Record<string, unknown>
    const recorded = (existing as { data: Record<string, unknown> }).data
    if (recorded.taskRef !== asked.taskRef || !sameTaskContextPayload(existing.kind, recorded, asked)) {
      throw new Error(`request '${existing.requestId}' was already committed with a different payload`)
    }
  }

  private taskContextResult(taskRef: AgentTeamTaskRef): AgentTeamTaskContextResult {
    const context = this.state.taskContexts.get(taskRef)
    if (context === undefined) throw new Error(`Task '${taskRef}' has no recorded context`)
    return Object.freeze({ context })
  }

  listMembers(): readonly AgentTeamAgentMember[] {
    return Object.freeze([...this.state.members.values()])
  }

  /**
   * Join one Agent Member to one additional Workspace. Participation is a
   * pure relation — no Session is created or moved; the Member's Session
   * stays rooted in its default Workspace and collaboration in the joined
   * Workspace is ledger work addressed by the workspaceId.
   */
  joinWorkspace(request: AgentTeamAuthorizedJoinWorkspaceRequest): Promise<AgentTeamLedgerResult<AgentTeamJoinWorkspaceResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWorkspaceJoin(existing, request)
        return this.resolved(this.workspaceJoinResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is inactive and cannot join a Workspace`)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is archived and cannot join a Workspace`)
      if (this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' already participates in Workspace '${request.workspaceId}'`)
      // Handles resolve per Workspace: a second live Member with the same
      // handle in the target would make mentions ambiguous there.
      this.assertHandleAvailable(request.workspaceId, member.handle)
      const operation: AgentTeamMemberWorkspaceJoinedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-workspace-joined',
        data: Object.freeze({ workspaceId: request.workspaceId, memberId: member.memberId }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.workspaceJoinResult(operation))
    })
  }

  createExecutionBinding(request: AgentTeamAuthorizedCreateExecutionBindingRequest): Promise<AgentTeamLedgerResult<AgentTeamCreateExecutionBindingResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameExecutionBindingCreate(existing, request)
        return this.resolved(this.executionBindingResult(existing))
      }
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Member Binding creation requires Host authority')
      const member = this.requireMember(request.memberId)
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.memberId}' cannot bind a Session: ${member.state}`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      const key = bindingKey(member.memberId, request.workspaceId)
      const held = this.state.executionBindings.get(key)
      if (held !== undefined) throw new Error(`Agent Member '${member.memberId}' already has a Binding in Workspace '${request.workspaceId}' (${held.state})`)
      const operation: AgentTeamMemberBindingCreatedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-binding-created',
        data: Object.freeze({ binding: Object.freeze({
          memberId: member.memberId, workspaceId: request.workspaceId,
          currentSessionId: request.sessionId, generation: 1, state: 'active' as const,
        }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.executionBindingResult(operation))
    })
  }

  recordMemberSessionResetIntent(request: AgentTeamHostMemberSessionResetIntentRequest): Promise<AgentTeamLedgerResult<AgentTeamOperationReceipt>> {
    return this.enqueue(async () => {
      const requestId = `agent-team:session-reset-${request.dropped ? 'dropped' : 'intent'}:${String(request.requestId)}` as AgentTeamRequestId
      const existing = this.state.byRequest.get(requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/member-session-reset-intent'
          || existing.data.memberId !== request.memberId || existing.data.workspaceId !== request.workspaceId
          || existing.data.previousSessionId !== request.expectedSessionId
          || existing.data.previousGeneration !== request.expectedGeneration
          || existing.data.successorSessionId !== request.successorSessionId
          || existing.data.liveBefore !== request.liveBefore
          || existing.data.dropped !== request.dropped
          || !isDeepStrictEqual([...existing.data.droppedInputIds], [...request.droppedInputIds])) {
          this.throwRequestCollision(requestId)
        }
        return this.resolved(this.receipt(existing))
      }
      this.requireHostActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.memberId}' cannot reset a Session: ${member.state}`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      const held = this.state.executionBindings.get(bindingKey(member.memberId, request.workspaceId))
      if (held === undefined || (held.state !== 'active' && held.state !== 'discarded')) throw new Error(`Agent Member '${member.memberId}' has no active Binding in Workspace '${request.workspaceId}' to reset`)
      if (held.currentSessionId !== request.expectedSessionId || held.generation !== request.expectedGeneration) throw new Error(`Agent Member '${member.memberId}' holds a different Binding in Workspace '${request.workspaceId}' than the one this reset expects`)
      if (request.successorSessionId === held.currentSessionId) throw new Error(`Agent Member '${member.memberId}' names its own Sessions as the successor of a reset`)
      const operation: AgentTeamMemberSessionResetIntentOperation = Object.freeze({
        ...this.operationBase({ requestId, actor: request.actor }, this.nextSequence()), kind: 'team/member-session-reset-intent',
        data: Object.freeze({
          memberId: member.memberId, workspaceId: request.workspaceId,
          previousSessionId: held.currentSessionId, previousGeneration: held.generation,
          successorSessionId: request.successorSessionId, droppedInputIds: Object.freeze([...request.droppedInputIds]),
          liveBefore: request.liveBefore, dropped: request.dropped,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.receipt(operation))
    })
  }

  replaceExecutionBinding(request: AgentTeamAuthorizedReplaceExecutionBindingRequest): Promise<AgentTeamLedgerResult<AgentTeamBindingTransitionResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameExecutionBindingReplace(existing, request)
        return this.resolved(this.bindingTransitionResult(existing))
      }
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Member Binding replacement requires Host authority')
      const member = this.requireMember(request.memberId)
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.memberId}' cannot replace a Binding: ${member.state}`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      const held = this.state.executionBindings.get(bindingKey(member.memberId, request.workspaceId))
      if (held === undefined) throw new Error(`Agent Member '${member.memberId}' has no Binding in Workspace '${request.workspaceId}' to replace`)
      if (held.state !== 'active' && held.state !== 'discarded') throw new Error(`Agent Member '${member.memberId}' cannot replace a ${held.state} Binding in Workspace '${request.workspaceId}'`)
      if (held.currentSessionId !== request.expectedSessionId || held.generation !== request.expectedGeneration) throw new Error(`Agent Member '${member.memberId}' holds a different Binding in Workspace '${request.workspaceId}' than the one this request expects`)
      const generation = held.generation + 1
      if (!Number.isSafeInteger(generation)) throw new Error(`Agent Member '${member.memberId}' has exhausted the Binding generations of Workspace '${request.workspaceId}'`)
      const operation: AgentTeamMemberBindingReplacedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-binding-replaced',
        data: Object.freeze({
          binding: Object.freeze({
            memberId: member.memberId, workspaceId: request.workspaceId,
            currentSessionId: request.sessionId, generation, state: 'active' as const,
          }),
          previousSessionId: held.currentSessionId, previousGeneration: held.generation,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.bindingTransitionResult(operation))
    })
  }

  suspendExecutionBinding(request: AgentTeamAuthorizedSetExecutionBindingStateRequest): Promise<AgentTeamLedgerResult<AgentTeamBindingTransitionResult>> {
    return this.setExecutionBindingState(request, 'suspended')
  }

  resumeExecutionBinding(request: AgentTeamAuthorizedSetExecutionBindingStateRequest): Promise<AgentTeamLedgerResult<AgentTeamBindingTransitionResult>> {
    return this.setExecutionBindingState(request, 'active')
  }

  private setExecutionBindingState(
    request: AgentTeamAuthorizedSetExecutionBindingStateRequest,
    state: 'active' | 'suspended',
  ): Promise<AgentTeamLedgerResult<AgentTeamBindingTransitionResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameExecutionBindingState(existing, request, state)
        return this.resolved(this.bindingTransitionResult(existing))
      }
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Member Binding lifecycle requires Host authority')
      const member = this.requireMember(request.memberId)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is archived: no address of it can change lifecycle state`)
      const held = this.state.executionBindings.get(bindingKey(member.memberId, request.workspaceId))
      if (held === undefined) throw new Error(`Agent Member '${member.memberId}' has no Binding in Workspace '${request.workspaceId}' to ${state === 'suspended' ? 'suspend' : 'resume'}`)
      const wanted = state === 'suspended' ? 'active' : 'suspended'
      if (held.state !== wanted) throw new Error(`Agent Member '${member.memberId}' holds a ${held.state} Binding in Workspace '${request.workspaceId}', not a ${wanted} one`)
      if (held.currentSessionId !== request.expectedSessionId || held.generation !== request.expectedGeneration) throw new Error(`Agent Member '${member.memberId}' holds a different Binding in Workspace '${request.workspaceId}' than the one this request expects`)
      const operation: AgentTeamMemberBindingSuspendedOperation | AgentTeamMemberBindingResumedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()),
        kind: state === 'suspended' ? 'team/member-binding-suspended' : 'team/member-binding-resumed',
        data: Object.freeze({
          binding: Object.freeze({
            memberId: member.memberId, workspaceId: request.workspaceId,
            currentSessionId: held.currentSessionId, generation: held.generation, state,
          }),
          previousSessionId: held.currentSessionId, previousGeneration: held.generation,
        }),
      } as AgentTeamMemberBindingSuspendedOperation | AgentTeamMemberBindingResumedOperation)
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.bindingTransitionResult(operation))
    })
  }

  retireExecutionBinding(request: AgentTeamAuthorizedRetireExecutionBindingRequest): Promise<AgentTeamLedgerResult<AgentTeamBindingTransitionResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameExecutionBindingRetire(existing, request)
        return this.resolved(this.bindingTransitionResult(existing))
      }
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Member Binding retirement requires Host authority')
      const member = this.requireMember(request.memberId)
      const held = this.state.executionBindings.get(bindingKey(member.memberId, request.workspaceId))
      if (held === undefined) throw new Error(`Agent Member '${member.memberId}' has no Binding in Workspace '${request.workspaceId}' to retire`)
      if (held.state !== 'active') throw new Error(`Agent Member '${member.memberId}' cannot retire a ${held.state} Binding in Workspace '${request.workspaceId}'`)
      if (held.currentSessionId !== request.expectedSessionId || held.generation !== request.expectedGeneration) throw new Error(`Agent Member '${member.memberId}' holds a different Binding in Workspace '${request.workspaceId}' than the one this request expects`)
      const operation: AgentTeamMemberBindingRetiredOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-binding-retired',
        data: Object.freeze({
          binding: Object.freeze({
            memberId: member.memberId, workspaceId: request.workspaceId,
            currentSessionId: held.currentSessionId, generation: held.generation, state: 'retired' as const,
          }),
          previousSessionId: held.currentSessionId, previousGeneration: held.generation,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.bindingTransitionResult(operation))
    })
  }

  /** End the execution one address holds: the Binding keeps its identity, so nothing can activate from it again. */
  discardExecutionBinding(request: AgentTeamAuthorizedDiscardExecutionRequest): Promise<AgentTeamDiscardExecutionOutcome> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameExecutionDiscard(existing, request)
        return this.resolved(this.bindingTransitionResult(existing))
      }
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Discarding one address execution requires Host authority')
      const member = this.requireMember(request.memberId)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      // These three are answers, not faults: each names a different fact, so none throws.
      if (member.state !== 'enabled') return Object.freeze({ committed: false as const, refused: 'member-not-enabled' as const })
      const held = this.state.executionBindings.get(bindingKey(member.memberId, request.workspaceId))
      if (held === undefined) return Object.freeze({ committed: false as const, refused: 'no-binding' as const })
      if (held.state === 'discarded' || held.state === 'retired') return Object.freeze({ committed: false as const, refused: 'not-in-recovery' as const })
      const operation: AgentTeamMemberExecutionDiscardedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-execution-discarded',
        data: Object.freeze({
          binding: Object.freeze({
            memberId: member.memberId, workspaceId: request.workspaceId,
            currentSessionId: held.currentSessionId, generation: held.generation, state: 'discarded' as const,
          }),
          previousSessionId: held.currentSessionId, previousGeneration: held.generation,
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.bindingTransitionResult(operation))
    })
  }

  /** The operation one request id already committed, if any: a caller that refuses on state asks here first, so a replay answers the stored record. */
  operationCommittedBy(requestId: AgentTeamRequestId): AgentTeamOperation | undefined {
    return this.state.byRequest.get(requestId)
  }

  executionBindingOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamWorkspaceExecutionBinding | undefined {
    return this.state.executionBindings.get(bindingKey(memberId, workspaceId))
  }

  /**
   * Whether one Session was retired from this Member's origin Binding by a
   * recorded recycle. Reads the operation history rather than the latest
   * transition alone: every generation this Member left through a recycle
   * stays a source of its own, because a retired Session outlives the
   * transition that replaced it.
   */
  wasRecycledOriginSessionOf(memberId: AgentTeamMemberId, sessionId: SessionId): boolean {
    const origin = this.state.members.get(memberId)?.workspaceId
    if (origin === undefined) return false
    return this.state.ordered.some(operation =>
      operation.kind === 'team/member-binding-recycled'
      && operation.data.binding.memberId === memberId
      && operation.data.binding.workspaceId === origin
      && operation.data.previousSessionId === sessionId)
  }

  recycleExecutionBinding(request: AgentTeamAuthorizedRecycleExecutionBindingRequest): Promise<AgentTeamLedgerResult<AgentTeamBindingTransitionResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameExecutionBindingRecycle(existing, request)
        return this.resolved(this.bindingTransitionResult(existing))
      }
      if (request.actor.kind !== 'host' || request.actor.handle !== 'agent-team') throw new Error('Member Binding recycling requires Host authority')
      if (request.inputFromSeq !== undefined && (!Number.isSafeInteger(request.inputFromSeq) || request.inputFromSeq < 0)) throw new Error('Member Binding recycling requires a non-negative input log offset')
      const member = this.requireMember(request.memberId)
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.memberId}' cannot recycle a Binding: ${member.state}`)
      if (member.workspaceId !== request.workspaceId) throw new Error(`Agent Member '${member.memberId}' does not originate in Workspace '${request.workspaceId}'`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      const held = this.state.executionBindings.get(bindingKey(member.memberId, request.workspaceId))
      if (held === undefined) throw new Error(`Agent Member '${member.memberId}' has no Binding in Workspace '${request.workspaceId}' to recycle`)
      if (held.state !== 'active') throw new Error(`Agent Member '${member.memberId}' cannot recycle a ${held.state} Binding in Workspace '${request.workspaceId}'`)
      if (held.currentSessionId !== request.expectedSessionId || held.generation !== request.expectedGeneration) throw new Error(`Agent Member '${member.memberId}' holds a different Binding in Workspace '${request.workspaceId}' than the one this request expects`)
      if (request.sessionId === held.currentSessionId) throw new Error(`Agent Member '${member.memberId}' already runs Session '${request.sessionId}' in Workspace '${request.workspaceId}'`)
      const generation = held.generation + 1
      if (!Number.isSafeInteger(generation)) throw new Error(`Agent Member '${member.memberId}' has exhausted the Binding generations of Workspace '${request.workspaceId}'`)
      const operation: AgentTeamMemberBindingRecycledOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/member-binding-recycled',
        data: Object.freeze({
          binding: Object.freeze({
            memberId: member.memberId, workspaceId: request.workspaceId,
            currentSessionId: request.sessionId, generation, state: 'active' as const,
          }),
          previousSessionId: held.currentSessionId, previousGeneration: held.generation,
          member: storedMember(member, request.sessionId),
          ...(request.inputFromSeq === undefined ? {} : { inputFromSeq: request.inputFromSeq }),
        }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.bindingTransitionResult(operation))
    })
  }

  executionTransitionOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamExecutionTransition | undefined {
    return executionTransitionFrom({
      workspaceId,
      binding: this.state.executionBindings.get(bindingKey(memberId, workspaceId)),
      recycle: this.state.bindingRecycles.get(bindingKey(memberId, workspaceId)),
      member: this.state.members.get(memberId),
      legacy: this.state.sessionTransitions.get(memberId),
    })
  }

  originBootstrapIntentOf(memberId: AgentTeamMemberId): AgentTeamOriginBootstrapIntent | undefined {
    const member = this.state.members.get(memberId)
    return originBootstrapIntentFrom(member,
      member === undefined ? undefined : this.state.executionBindings.get(bindingKey(memberId, member.workspaceId)),
      this.state.ordered)
  }

  runtimeMemberOf(memberId: AgentTeamMemberId): import('./types/entities.ts').AgentTeamMemberExecutionView | undefined {
    const member = this.state.members.get(memberId)
    if (member === undefined) return undefined
    const bound = this.state.executionBindings.get(bindingKey(memberId, member.workspaceId))
    if (bound === undefined) return undefined
    return Object.freeze({ ...member, sessionId: bound.currentSessionId })
  }

  /**
   * Withdraw one Agent Member from one of its non-default Workspaces. The
   * default Workspace cannot be left — ending it is the archive path. Every
   * active Claim the Member holds on the Workspace's Threads releases with
   * public Activities, its Attention and markers on those Threads clear, and
   * its Project memberships there end; identity, Session, and remaining
   * participations are untouched.
   */
  leaveWorkspace(request: AgentTeamAuthorizedLeaveWorkspaceRequest): Promise<AgentTeamLedgerResult<AgentTeamLeaveWorkspaceResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWorkspaceLeave(existing, request)
        return this.resolved(this.workspaceLeaveResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is already inactive`)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is already archived`)
      if (request.workspaceId === member.workspaceId) throw new Error(`Agent Member '${member.memberId}' cannot leave its default Workspace '${request.workspaceId}'; archive the Member instead`)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error(`Agent Member '${member.memberId}' does not participate in Workspace '${request.workspaceId}'`)
      const threadRefs = this.workspaceThreadRefs(request.workspaceId)
      const releasedClaims = [...this.state.claims.values()]
        .filter(claim => claim.owner === member.memberId && claim.state === 'active' && threadRefs.has(claim.threadRef))
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const snapshot = this.buildReleaseSnapshot({
        claims: releasedClaims, projected: projectedClaims, activities,
        memberId: member.memberId,
        projectRefs: this.workspaceProjectRefsFrom(this.state, request.workspaceId), sequence,
        cleanup: this.removeMemberThreadInbox(member.memberId, threadRefs, this.workspaceProjectRefsFrom(this.state, request.workspaceId)),
      })
      // Leaving a Workspace releases this Member's Claims there and returns the
      // Tasks it was accountable for: each released Activity and each
      // responsibility transfer names its own subject, and gets its own receipt.
      const envelope = this.operationBase(request, sequence)
      const operation: AgentTeamMemberWorkspaceLeftOperation = Object.freeze({
        ...envelope, kind: 'team/member-workspace-left',
        data: Object.freeze({ workspaceId: request.workspaceId, memberId: member.memberId, ...snapshot,
          inbox: this.departureInbox(snapshot.inbox, 'team/member-workspace-left', envelope, { ...snapshot, workspaceId: request.workspaceId }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.workspaceLeaveResult(operation))
    })
  }

  /**
   * Archive one Project: hidden from every surface, facts kept recoverable.
   * Every active Claim on the Project's Threads releases with one public
   * Activity per (owner, Thread), and every Member's Attention and markers
   * for those Threads clear — a hidden Project must not leave Tasks stuck in
   * progress behind it or phantom unread counts.
   */
  archiveProject(request: AgentTeamAuthorizedArchiveProjectRequest): Promise<AgentTeamLedgerResult<AgentTeamArchiveProjectResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameProjectArchival(existing, request)
        return this.resolved(this.projectArchivalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const project = this.requireProject(request.workspaceId, request.projectRef)
      if (project.state === 'archived') throw new Error(`Project '${project.projectRef}' is already archived`)
      const nextProject = Object.freeze({ ...project, state: 'archived' as const })
      const threadRefs = this.projectThreadRefs(project.projectRef)
      const releasedClaims = [...this.state.claims.values()]
        .filter(claim => claim.state === 'active' && threadRefs.has(claim.threadRef))
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const nextClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) nextClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      // Archiving a Project releases every owner's Claims, so one Activity per
      // (owner, Thread) with the owners sorted — the shape the validator
      // recomputes from the same projection.
      const owners = [...new Set(releasedClaims.map(claim => claim.owner))].sort()
      const activities = Object.freeze(owners.flatMap(owner => this.releaseSummaries(releasedClaims.filter(claim => claim.owner === owner), owner, sequence)))
      const snapshot = this.buildReleaseSnapshot({
        claims: releasedClaims, projected: nextClaims, activities,
        memberId: undefined, projectRefs: new Set([project.projectRef]), sequence,
        cleanup: this.projectArchivalInbox(threadRefs, project.projectRef),
      })
      // Archiving hides the Project from every surface and releases its Claims:
      // every released owner, and every Member whose open Task returns to the
      // Human, gets a receipt for the Activity that records it.
      const envelope = this.operationBase(request, sequence)
      const operation: AgentTeamProjectArchivedOperation = Object.freeze({
        ...envelope, kind: 'team/project-archived',
        data: Object.freeze({ workspaceId: request.workspaceId, project: nextProject, ...snapshot,
          inbox: this.departureInbox(snapshot.inbox, 'team/project-archived', envelope, { ...snapshot, workspaceId: request.workspaceId }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.projectArchivalResult(operation))
    })
  }

  reply(request: AgentTeamAuthorizedReplyRequest): Promise<AgentTeamLedgerResult<AgentTeamReplyResult>> {
    return this.enqueue(async () => {
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread, projectRef } = this.threadContextForActor(actor, request.workspaceId, request)
      const v2 = this.state.rulesVersion >= 2
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      const project = this.requireProject(request.workspaceId, projectRef)
      const parent = this.requireReplyParent(request, thread.threadRef)
      // Answering a Member delivers to them the way a mention does: a reply the
      // recipient never learns about is not a reply. Before version 2 the Human
      // is skipped — they read the Thread directly — as is the author's own
      // Message.
      const answered = parent === undefined || parent.sender === actor.memberId || (!v2 && parent.sender === AGENT_TEAM_HUMAN_MEMBER_ID)
        ? []
        : [parent.sender]
      const recipients = this.deliveryRecipientsFor(actor.memberId, projectRef, body, answered)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameReply(existing, request, recipients)
        return this.resolved(this.replyResult(existing, v2 ? [] : this.undeliverableRecipients(actor, thread.threadRef, recipients)))
      }
      this.assertMentionTargets(project, recipients)
      const deferred = this.deferredThreadWrite(actor.memberId, task, thread, request.baseRevision, request.call)
      if (deferred !== undefined) return this.resolved(deferred)
      if (task?.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is closed; reopen it before replying`)
      // An Agent cannot invite into an existing Thread, so a body mention the
      // Thread has never carried is dropped and reported back rather than
      // failing the send. Version 2 delivers every addressable recipient.
      const undelivered = v2 ? Object.freeze([] as AgentTeamMemberId[]) : this.undeliverableRecipients(actor, thread.threadRef, recipients)
      const delivered = undelivered.length === 0 ? recipients : recipients.filter(memberId => !undelivered.includes(memberId))
      // Version 2: a mention or an answer delivers one direct marker and never starts or resumes Attention.
      const unfollowedAgents = v2 ? [] : delivered.filter(memberId => this.state.members.has(memberId) && !this.isFollowing(thread.threadRef, memberId))
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const message: AgentTeamMessage = Object.freeze({
        messageRef: this.ref('message'), projectRef, threadRef: thread.threadRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef }), sender: request.actor.memberId, body,
        ...(request.resolvedAttachments === undefined ? {} : { attachments: request.resolvedAttachments }),
        ...(parent === undefined ? {} : { replyToMessageRef: parent.messageRef }),
        topLevel: false, sequence, occurredAt: base.occurredAt,
      })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      const started = unfollowedAgents.map(memberId => this.startAttention(memberId, thread.threadRef, sequence, 'mention'))
      const inbox = this.messageInboxDelta(message, request.actor.memberId, delivered, started)
      const operation: AgentTeamThreadRepliedOperation = Object.freeze({
        ...base, kind: 'team/thread-replied',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          mentions: delivered, message, ...(task === undefined ? {} : { task }), thread: nextThread, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.replyResult(operation, undelivered))
    }, request.call)
  }

  /**
   * Post one Main stream Message: the Project-level conversation outside every Thread. Any Project member may write; a
   * writer holding Main stream unread (an owner's ordinary unread, or any Member's markers) reads first.
   */
  postMainMessage(request: AgentTeamAuthorizedPostMainMessageRequest): Promise<AgentTeamLedgerResult<AgentTeamPostMainMessageResult>> {
    return this.enqueue(async () => {
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const project = this.requireActiveProject(request.workspaceId, request.projectRef)
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      const parent = this.requireMainReplyParent(request.replyToMessageRef, project.projectRef)
      const answered = parent === undefined || parent.sender === actor.memberId ? [] : [parent.sender]
      const recipients = this.deliveryRecipientsFor(actor.memberId, project.projectRef, body, answered)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMainMessage(existing, request, recipients)
        return this.resolved(this.mainPostResult(existing))
      }
      this.requireRulesVersion2('the Main stream')
      this.requireProjectMemberActor(actor, project.projectRef)
      this.assertMentionTargets(project, recipients)
      const unread = this.mainUnreadFrom(this.state, actor.memberId, project.projectRef)
      if (unread.length > 0 && !this.mainEntriesVisibleFor(request.call, actor.memberId,
        this.mainEntries(unread.map(item => item.source), unread), project.projectRef)) {
        return this.resolved(this.mainUnreadRequired(project.projectRef, unread))
      }
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const message: AgentTeamMainMessage = Object.freeze({
        messageRef: this.ref('message'), projectRef: project.projectRef, scope: 'main', sender: actor.memberId, body,
        ...(request.resolvedAttachments === undefined ? {} : { attachments: request.resolvedAttachments }),
        ...(parent === undefined ? {} : { replyToMessageRef: parent.messageRef }), sequence, occurredAt: base.occurredAt,
      })
      const operation: AgentTeamMainMessagePostedOperation = Object.freeze({
        ...base, kind: 'team/main-message-posted',
        data: Object.freeze({ workspaceId: request.workspaceId, mentions: recipients, message,
          inbox: this.mainMessageInboxDelta(message, recipients) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.mainPostResult(operation))
    }, request.call)
  }

  /**
   * Acknowledge the Main stream through one sequence (default the head): an owner's watermark advances and the reader's
   * markers up to it are consumed. A read that changes neither writes nothing, like a Thread read.
   */
  readMainStream(request: AgentTeamAuthorizedMainStreamReadRequest, select?: (preview: AgentTeamMainStreamReadResult) => number): Promise<AgentTeamLedgerResult<AgentTeamMainStreamReadResult>> {
    return this.enqueue(async () => {
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const project = this.requireActiveProject(request.workspaceId, request.projectRef)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMainRead(existing, request, project.projectRef)
        return this.resolved(this.mainReadResult(actor.memberId, project.projectRef, existing.data.readThroughSequence, [], this.receipt(existing)))
      }
      this.requireRulesVersion2('the Main stream')
      this.requireProjectMemberActor(actor, project.projectRef)
      // Selection runs inside the queue against the state this write will
      // actually see, so an entry queued ahead of it is never skipped. The
      // preview derives the same bound without writing anything.
      const selected = select === undefined ? undefined : select(this.previewMainStreamRead({ ...request, actor }))
      const { readThrough, inbox, noOp, consumed } = this.planMainRead(actor.memberId, project.projectRef, request.readThroughSequence, selected)
      if (noOp) {
        return this.resolved(this.mainReadResult(actor.memberId, project.projectRef, readThrough, []))
      }
      const operation: AgentTeamMainStreamReadOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/main-stream-read',
        data: Object.freeze({ workspaceId: request.workspaceId, projectRef: project.projectRef, memberId: actor.memberId,
          readThroughSequence: readThrough, inbox }),
      })
      // The picture shows what the reader saw before this read, so it is taken ahead of the commit.
      const picture = this.mainReadPage(actor.memberId, project.projectRef, consumed, readThrough)
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(Object.freeze({ receipt: this.receipt(operation), projectRef: project.projectRef, readThroughSequence: readThrough,
        entries: picture, consumedMarkers: consumed, standing: this.mainStandingFrom(this.state, actor.memberId, project.projectRef) }))
    }, request.call)
  }

  /**
   * Answer what a Main stream read would return right now without committing
   * or acknowledging anything: the same page, consumed markers and post-read
   * standing the read would produce.
   */
  previewMainStreamRead(request: AgentTeamAuthorizedMainStreamReadRequest): AgentTeamMainStreamReadResult {
    const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
    const project = this.requireActiveProject(request.workspaceId, request.projectRef)
    this.requireRulesVersion2('the Main stream')
    this.requireProjectMemberActor(actor, project.projectRef)
    const { readThrough, noOp, consumed } = this.planMainRead(actor.memberId, project.projectRef, request.readThroughSequence)
    const unread = this.mainUnreadFrom(this.state, actor.memberId, project.projectRef)
    const entries = new Map(this.mainReadPage(actor.memberId, project.projectRef, consumed, readThrough).map(entry => [entry.sequence, entry]))
    for (const entry of this.mainEntries(unread.filter(item => item.source.sequence <= readThrough).map(item => item.source), unread)) entries.set(entry.sequence, entry)
    return Object.freeze({ projectRef: project.projectRef, readThroughSequence: readThrough,
      entries: Object.freeze([...entries.values()].sort((left, right) => left.sequence - right.sequence)), consumedMarkers: consumed,
      standing: noOp ? this.mainStandingFrom(this.state, actor.memberId, project.projectRef)
        : this.mainStandingAfterRead(actor.memberId, project.projectRef, readThrough) })
  }

  /**
   * The bound one Main stream read acknowledges, and the delta committing it
   * would write. An explicit bound wins; without one the read acknowledges only
   * the first page of unread, so a backlog is read page by page, never skipped.
   * `hasBacklog` distinguishes a bound already chosen from one still defaulted.
   */
  private planMainRead(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef, requested: number | undefined, selected?: number): {
    readThrough: number; inbox: AgentTeamInboxDelta; noOp: boolean; consumed: readonly AgentTeamMainMarker[] } {
    const head = this.mainHeadFrom(this.state, projectRef)
    const backlog = selected === undefined && requested === undefined
      ? this.mainUnreadFrom(this.state, memberId, projectRef) : []
    const readThrough = selected ?? requested
      ?? (backlog.length > MAIN_READ_PAGE_SIZE ? backlog[MAIN_READ_PAGE_SIZE - 1]!.source.sequence : head)
    if (!Number.isInteger(readThrough) || readThrough < 0 || readThrough > head) {
      throw new Error(`readThroughSequence must be an integer from 0 to the Main stream head ${head}`)
    }
    const prepared = this.prepareMainReadFrom(this.state, memberId, projectRef, readThrough)
    const noOp = !prepared.advances && isEmptyInboxDelta(prepared.inbox)
    return { readThrough, inbox: prepared.inbox, noOp, consumed: noOp ? [] : prepared.consumed }
  }

  /** Start a discussion or Task Thread: a Project owner's act. Mentions deliver a direct marker only; the creator alone follows. */
  startThread(request: AgentTeamAuthorizedStartThreadRequest): Promise<AgentTeamLedgerResult<AgentTeamStartThreadResult>> {
    return this.enqueue(async () => {
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const project = this.requireActiveProject(request.workspaceId, request.projectRef)
      const body = request.body.trim()
      if (body === '') throw new Error('message body must not be empty')
      const recipients = this.deliveryRecipientsFor(actor.memberId, project.projectRef, body, [])
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameThreadStart(existing, request, recipients)
        return this.resolved(this.startThreadResult(existing))
      }
      this.requireRulesVersion2('starting a Thread')
      this.requireProjectMemberActor(actor, project.projectRef)
      this.requireProjectOwnerActor(actor, project.projectRef)
      this.assertMentionTargets(project, recipients)
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const threadRef = this.ref('thread')
      const taskRef = request.kind === 'task' ? this.ref('task') : undefined
      if (request.kind === 'task' && actor.kind === 'member' && request.accountable !== undefined && request.accountable !== actor.memberId) {
        throw new Error(`An Agent may name only itself as accountable when starting a Task (accountable_self_only) — ${recoveryFor('accountable_self_only').sentence({})}`)
      }
      const accountable = request.kind === 'task' ? this.resolveAccountable(project.projectRef, actor, request.accountable) : undefined
      if (request.kind !== 'task' && (request.accountable !== undefined || request.sourceThreadRefs !== undefined)) throw new Error('only a Task accepts accountable and sourceThreadRefs')
      if (actor.kind === 'member' && request.kind !== 'task' && (request.goal !== undefined || request.gates !== undefined)) {
        throw new Error('a discussion carries no Task whiteboard (task_goal_shape) — pass them only with kind: \'task\'')
      }
      const sourceThreadRefs = request.kind === 'task' ? this.validateTaskSources(project.projectRef, request.sourceThreadRefs) : []
      // An Agent's Task is born with its goal and gates: no second step can leave a card without them.
      const whiteboard = request.kind === 'task' && actor.kind === 'member'
        ? createdWhiteboard(actor.memberId, agentTaskWhiteboard(request.goal, request.gates), base.occurredAt) : undefined
      const task = taskRef === undefined || accountable === undefined ? undefined
        : Object.freeze({ taskRef, projectRef: project.projectRef, threadRef, status: 'todo' as const, resolution: 'open' as const, accountable, sourceThreadRefs })
      const taskActivity = task === undefined ? undefined : Object.freeze({ activityRef: this.ref('activity'), kind: 'promote' as const,
        taskRef: task.taskRef, threadRef, actor: actor.memberId, sequence })
      const thread: AgentTeamThread = Object.freeze({ threadRef, ...(taskRef === undefined ? {} : { taskRef }), revision: sequence })
      const anchor: AgentTeamMessage = Object.freeze({
        messageRef: this.ref('message'), projectRef: project.projectRef, threadRef, ...(taskRef === undefined ? {} : { taskRef }),
        sender: actor.memberId, body,
        ...(request.resolvedAttachments === undefined ? {} : { attachments: request.resolvedAttachments }),
        topLevel: true, sequence, occurredAt: base.occurredAt,
      })
      const inbox = taskActivity === undefined
        ? this.messageInboxDelta(anchor, actor.memberId, recipients, [this.startAttention(actor.memberId, threadRef, sequence, 'thread-author')])
        : this.inboxDeltaForTaskResponsibility(this.state, task!, taskActivity, anchor, recipients)
      const operation: AgentTeamThreadStartedOperation = Object.freeze({
        ...base, kind: 'team/thread-started',
        data: Object.freeze({ workspaceId: request.workspaceId, projectRef: project.projectRef, kind: request.kind, mentions: recipients,
          anchor, ...(task === undefined ? {} : { task }), ...(taskActivity === undefined ? {} : { activity: taskActivity }),
          ...(whiteboard === undefined ? {} : { whiteboard }), thread, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.startThreadResult(operation))
    }, request.call)
  }

  /** One page of a Project's Main stream, oldest first, with the reader's own standing. Never writes. */
  mainStreamHistory(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamMainStreamHistoryRequest): AgentTeamMainStreamHistory {
    this.requireRulesVersion2('the Main stream')
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const project = this.requireActiveProject(request.workspaceId, request.projectRef)
    this.requireProjectMemberActor(authorized, project.projectRef)
    const limit = request.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('history limit must be an integer between 1 and 100')
    const sources = this.mainSourcesFrom(this.state, project.projectRef).filter(source => source.kind !== 'thread' || source.hidden !== true)
    const before = request.beforeSequence ?? (sources.at(-1)?.sequence ?? 0) + 1
    if (!Number.isInteger(before) || before < 1) throw new Error('beforeSequence must be a positive integer')
    const older = sources.filter(source => source.sequence < before)
    const page = older.slice(-limit)
    const unread = this.mainUnreadFrom(this.state, authorized.memberId, project.projectRef)
    return Object.freeze({ projectRef: project.projectRef, entries: this.mainEntries(page, unread),
      cursor: page.length === 0 ? before : page[0]!.sequence, hasMore: older.length > page.length,
      standing: this.mainStandingFrom(this.state, authorized.memberId, project.projectRef) })
  }

  /**
   * Read-only Latest Threads material: every Project Thread that is a Main source at `throughSequence`, each with its
   * last committed Message at or before that boundary and — while it is still visible — its current card. With
   * `threadRefs`, only those refs are considered; the caller learns the absent ones by set difference.
   */
  latestThreadMaterial(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly throughSequence: number
    readonly threadRefs?: readonly AgentTeamThreadRef[]
  }): readonly AgentTeamLatestThreadMaterial[] {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const project = this.requireActiveProject(request.workspaceId, request.projectRef)
    this.requireProjectMemberActor(authorized, project.projectRef)
    const wanted = request.threadRefs === undefined ? undefined : new Set(request.threadRefs)
    const material: AgentTeamLatestThreadMaterial[] = []
    for (const source of this.mainSourcesFrom(this.state, project.projectRef)) {
      if (source.kind !== 'thread' || source.sequence > request.throughSequence) continue
      if (wanted !== undefined && !wanted.has(source.threadRef)) continue
      const visible = source.hidden !== true
      const latest = this.latestMessageFactFrom(source.threadRef, request.throughSequence)
      if (latest === undefined) continue
      material.push(Object.freeze({
        threadRef: source.threadRef,
        anchorSequence: source.sequence,
        latestMessage: Object.freeze({ messageRef: latest.message.messageRef, sequence: latest.sequence, occurredAt: latest.occurredAt }),
        ...(visible ? { card: this.mainThreadCard(source.threadRef) } : {}),
        visible,
      }))
    }
    return Object.freeze(material)
  }

  /** Read-only update detection: Project Threads visible now that committed a Message after `afterSequence`, one ref each, newest first. */
  latestThreadsWithNewMessages(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: {
    readonly workspaceId: WorkspaceId
    readonly projectRef: AgentTeamProjectRef
    readonly afterSequence: number
  }): readonly AgentTeamThreadRef[] {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const project = this.requireActiveProject(request.workspaceId, request.projectRef)
    this.requireProjectMemberActor(authorized, project.projectRef)
    const eligible = new Set(this.latestCandidateThreadRefsFrom(project.projectRef, Number.MAX_SAFE_INTEGER))
    const found: AgentTeamThreadRef[] = []
    for (let index = this.state.orderedFacts.length - 1; index >= 0; index -= 1) {
      const fact = this.state.orderedFacts[index]!
      if (fact.sequence <= request.afterSequence) break
      if (fact.kind !== 'message' || fact.message.projectRef !== project.projectRef || !eligible.has(fact.message.threadRef)) continue
      if (!found.includes(fact.message.threadRef)) found.push(fact.message.threadRef)
    }
    return Object.freeze(found)
  }

  /** Threads that are visible Main sources of one Project at or before `throughSequence`. */
  private latestCandidateThreadRefsFrom(projectRef: AgentTeamProjectRef, throughSequence: number): readonly AgentTeamThreadRef[] {
    const refs: AgentTeamThreadRef[] = []
    for (const source of this.mainSourcesFrom(this.state, projectRef)) {
      if (source.kind === 'thread' && source.hidden !== true && source.sequence <= throughSequence) refs.push(source.threadRef)
    }
    return refs
  }

  /** The Thread's last committed Message fact at or before `throughSequence`; facts are sequence-ordered, so the scan runs from the end and skips Activities. */
  private latestMessageFactFrom(threadRef: AgentTeamThreadRef, throughSequence: number): Extract<AgentTeamThreadFact, { kind: 'message' }> | undefined {
    const facts = this.threadFactsFrom(this.state, threadRef)
    for (let index = facts.length - 1; index >= 0; index -= 1) {
      const fact = facts[index]!
      if (fact.sequence > throughSequence) continue
      if (fact.kind === 'message') return fact
    }
    return undefined
  }

  /** One Member's unread Main stream entries, per Project, for the Host's wake: an owner's ordinary unread and every reader's markers. */
  mainNotificationFacts(memberId: AgentTeamMemberId): readonly { readonly project: AgentTeamProject; readonly entries: readonly AgentTeamMainTimelineEntry[] }[] {
    const result: { project: AgentTeamProject; entries: readonly AgentTeamMainTimelineEntry[] }[] = []
    for (const project of this.state.projects.values()) {
      if (this.visibleProject(project) === undefined || !this.participatesIn(memberId, project.workspaceId)) continue
      // The Main stream is read and written only by Project members, so an
      // Attention row left behind by a departed Member delivers nothing. The
      // Human owns every Project, so membership never has to be asked of it.
      if (memberId !== AGENT_TEAM_HUMAN_MEMBER_ID && !this.isProjectMemberFrom(this.state, project.projectRef, memberId)) continue
      const unread = this.mainUnreadForNotification(memberId, project.projectRef)
      if (unread.length > 0) result.push({ project, entries: this.mainEntries(unread.map(item => item.source), unread) })
    }
    return Object.freeze(result)
  }

  promoteThread(request: AgentTeamAuthorizedPromoteThreadRequest): Promise<AgentTeamLedgerResult<AgentTeamPromoteThreadResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSamePromotion(existing, request)
        return this.resolved(this.promotionResult(existing))
      }
      const v2 = this.state.rulesVersion >= 2
      if (v2 && request.actor.kind === 'member') this.assertMemberActor(request.actor)
      else this.assertHumanActor(request.actor)
      const { task: existingTask, thread, projectRef } = this.threadContextForActor(request.actor, request.workspaceId, request)
      if (v2) this.requireProjectOwnerActor(request.actor, projectRef)
      if (existingTask !== undefined) throw new Error(`Thread '${thread.threadRef}' already has Task '${existingTask.taskRef}'`)
      const deferred = this.deferredThreadWrite(request.actor.memberId, undefined, thread, request.baseRevision, request.call)
      if (deferred !== undefined) return this.resolved(deferred)
      const sequence = this.nextSequence()
      const base = this.operationBase(request, sequence)
      const taskRef = this.ref('task')
      if (request.actor.kind === 'member' && request.accountable !== undefined && request.accountable !== request.actor.memberId) {
        throw new Error(`An Agent may name only itself as accountable when promoting a Task (accountable_self_only) — ${recoveryFor('accountable_self_only').sentence({})}`)
      }
      const accountable = this.resolveAccountable(projectRef, request.actor, request.accountable)
      // The promotion carries the same pair a start does: one requirement, one shape.
      const whiteboard = request.actor.kind === 'member'
        ? createdWhiteboard(request.actor.memberId, agentTaskWhiteboard(request.goal, request.gates), base.occurredAt) : undefined
      const task: AgentTeamTask = Object.freeze({ taskRef, projectRef, threadRef: thread.threadRef, status: 'todo', resolution: 'open', accountable, sourceThreadRefs: [] })
      const nextThread: AgentTeamThread = Object.freeze({ threadRef: thread.threadRef, taskRef, revision: sequence })
      const activity: AgentTeamTaskActivity = Object.freeze({ activityRef: this.ref('activity'), kind: 'promote',
        taskRef, threadRef: thread.threadRef, actor: request.actor.memberId, sequence })
      const inbox = this.state.rulesVersion >= 2
        ? this.responsibilityInboxDeltaFrom(this.state, task, activity, request.actor.memberId, true)
        : this.promoteThreadInbox(activity, thread.threadRef)
      const operation: AgentTeamThreadPromotedOperation = Object.freeze({
        ...base, kind: 'team/thread-promoted',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          activity, task, ...(whiteboard === undefined ? {} : { whiteboard }), thread: nextThread, inbox }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.promotionResult(operation))
    }, request.call)
  }

  changeClaim(request: AgentTeamAuthorizedClaimRequest): Promise<AgentTeamLedgerResult<AgentTeamClaimResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameClaim(existing, request)
        return this.resolved(this.claimResult(existing))
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread } = this.threadForActor(actor, request.workspaceId, request.taskRef)
      const deferred = this.deferredThreadWrite(actor.memberId, task, thread, request.baseRevision, request.call)
      if (deferred !== undefined) return this.resolved(deferred)
      if (task.resolution !== 'open') throw new Error(`Task '${task.taskRef}' is ${task.status}; reopen it before changing Claims`)
      if (actor.kind !== 'member') throw new Error('Human cannot change an Agent Claim')
      let claim: AgentTeamClaim
      let kind: AgentTeamClaimChangedOperation['kind']
      let activityKind: AgentTeamClaimActivity['kind']
      if (request.action === 'claim') {
        if (request.claimRef !== undefined) throw new Error('claim action does not accept claimRef')
        const direction = request.direction?.trim() ?? ''
        const normalizedDirection = this.normalizeDirection(direction)
        if (normalizedDirection === '') throw new Error('claim direction must not be empty')
        if ((this.state.claimsByTask.get(task.taskRef) ?? []).some(candidate =>
          candidate.state === 'active' && candidate.normalizedDirection === normalizedDirection)) {
          throw new Error(`Direction '${direction}' already has an active Claim`)
        }
        claim = Object.freeze({ claimRef: this.ref('claim'), taskRef: task.taskRef, threadRef: task.threadRef,
          owner: actor.memberId, direction, normalizedDirection, state: 'active' })
        kind = 'team/claim-created'
        activityKind = 'claim'
      } else {
        if (request.direction !== undefined) throw new Error(`${request.action} action does not accept direction`)
        const previous = request.claimRef === undefined ? undefined : this.state.claims.get(this.requireRefKey(this.state.claims, request.claimRef, 'claim', 'Claim'))
        if (previous === undefined) {
          throw new Error(`unknown Claim '${request.claimRef ?? ''}'${request.claimRef === undefined ? '' : this.unknownRefHint(request.claimRef, 'claim', 'Claim')}`)
        }
        if (previous.taskRef !== task.taskRef || previous.owner !== actor.memberId) {
          throw new Error(`Member can modify only its own Claim on this Task — ${recoveryFor('claim_owned_by_another').sentence({ refused: `claim ${previous.claimRef}` })}`)
        }
        if (previous.state !== 'active') throw new Error(`Claim '${previous.claimRef}' is already ${previous.state}`)
        claim = Object.freeze({ ...previous, state: request.action === 'done' ? 'done' : 'released' })
        kind = request.action === 'done' ? 'team/claim-done' : 'team/claim-released'
        activityKind = request.action
      }
      const sequence = this.nextSequence()
      const projected = new Map(this.state.claims).set(claim.claimRef, claim)
      const nextTask: AgentTeamTask = Object.freeze({ ...task, status: this.deriveTaskStatus(task.taskRef, projected.values()) })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      const activity: AgentTeamClaimActivity = Object.freeze({
        activityRef: this.ref('activity'), kind: activityKind, taskRef: task.taskRef,
        threadRef: task.threadRef, actor: actor.memberId, claimRef: claim.claimRef, sequence,
      })
      const ownAttention = request.action === 'claim' && actor.kind === 'member' && !this.isFollowing(thread.threadRef, actor.memberId)
        ? [this.startAttention(actor.memberId, thread.threadRef, sequence, 'claim')] : []
      const inbox = this.inboxDelta(ownAttention, [], [], [], this.responsibilityActivityRecipientsFrom(this.state, nextTask, actor.memberId)
        .map(memberId => Object.freeze({ memberId, threadRef: thread.threadRef, activityRef: activity.activityRef, sequence })))
      const operation: AgentTeamClaimChangedOperation = Object.freeze({
        ...this.operationBase(request, sequence), kind,
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          activity, claim, task: nextTask, thread: nextThread, inbox }),
      }) as AgentTeamClaimChangedOperation
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.claimResult(operation))
    }, request.call)
  }

  transferTask(request: AgentTeamAuthorizedTransferTaskRequest): Promise<AgentTeamLedgerResult<AgentTeamTransferTaskResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        if (existing.kind !== 'team/task-accountable-changed' || !this.sameActor(existing.actor, request.actor)
          || existing.data.workspaceId !== request.workspaceId || existing.data.task.taskRef !== request.taskRef
          || existing.data.task.accountable !== request.target || existing.data.baseRevision !== request.baseRevision) this.throwRequestCollision(request.requestId)
        return this.resolved(this.transferTaskResult(existing))
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread } = this.threadForActor(actor, request.workspaceId, request.taskRef)
      if (actor.kind === 'member' && (this.requireMember(actor.memberId).state !== 'enabled'
        || (task.resolution !== 'open' || task.accountable !== actor.memberId))) {
        throw new Error(`Only the current accountable can transfer an open Task (accountable_owner_required) — ${recoveryFor('accountable_owner_required').sentence({ taskRef: task.taskRef })}`)
      }
      const target = this.resolveAccountable(task.projectRef, actor, request.target)
      if (target === task.accountable) throw new Error(`Task '${task.taskRef}' is already accountable to '${target}'`)
      const deferred = this.deferredThreadWrite(actor.memberId, task, thread, request.baseRevision, request.call)
      if (deferred !== undefined) return this.resolved(deferred)
      const sequence = this.nextSequence()
      const nextTask: AgentTeamTask = Object.freeze({ ...task, accountable: target })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      const activity: AgentTeamTaskActivity = Object.freeze({ activityRef: this.ref('activity'), kind: 'transfer', taskRef: task.taskRef,
        threadRef: thread.threadRef, actor: actor.memberId, from: task.accountable, to: target, sequence })
      const attention = target === actor.memberId || this.isFollowing(thread.threadRef, target) ? []
        : [this.followAttention(target, thread.threadRef, 'accountable')]
      const operationId = this.createOperationId()
      const occurredAt = this.createOccurredAt()
      const data = Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision, activity, task: nextTask, thread: nextThread })
      // Control receipts are version 3 semantics: derived from the operation's own
      // fields plus the projection as it stood before it, then committed inside
      // the very same operation as the transfer they describe.
      const controlFacts = this.controlReceiptsForWrite(this.state, 'team/task-accountable-changed', data, { operationId, sequence, occurredAt })
      const inbox = this.inboxDelta(attention, [], [], [], [{ memberId: target, threadRef: thread.threadRef, activityRef: activity.activityRef, sequence }], [], [], [], [], [], [], [], controlFacts, [])
      const operation: AgentTeamTaskAccountableChangedOperation = Object.freeze({
        sequence, operationId, requestId: request.requestId, occurredAt,
        actor: freezeActor(request.actor), previousOperationId: this.state.ordered.at(-1)?.operationId ?? null,
        kind: 'team/task-accountable-changed', data: Object.freeze({ ...data, inbox }) })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.transferTaskResult(operation))
    }, request.call)
  }

  changeTask(request: AgentTeamAuthorizedTaskRequest): Promise<AgentTeamLedgerResult<AgentTeamTaskResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameTask(existing, request)
        return this.resolved(this.taskResult(existing))
      }
      this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread } = this.threadForActor(request.actor, request.workspaceId, request.taskRef)
      if (request.actor.kind === 'member') {
        const member = this.requireMember(request.actor.memberId)
        if (member.state !== 'enabled') throw new Error(`Agent Member '${member.handle}' is ${member.state}`)
        if (request.action === 'accept') {
          if (!this.isProjectOwnerFrom(this.state, task.projectRef, request.actor.memberId)) throw new Error(`Only a Project owner can accept this Task (project_owner_required) — ${recoveryFor('project_owner_required').sentence({ projectRef: task.projectRef })}`)
          if (this.heldTaskClaimFrom(this.state, task.taskRef, request.actor.memberId)) throw new Error(`An Agent who held any Claim cannot accept this Task (self_acceptance_forbidden) — ${recoveryFor('self_acceptance_forbidden').sentence({ taskRef: task.taskRef })}`)
        } else if (task.accountable !== request.actor.memberId) {
          throw new Error(`Only the accountable owner can ${request.action} this Task (accountable_owner_required) — ${recoveryFor('accountable_owner_required').sentence({ taskRef: task.taskRef })}`)
        }
      }
      if (request.action === 'reopen' && !this.accountableIsValidFrom(this.state, task)) throw new Error(`The previous accountable is no longer a Project owner (accountable_target_invalid) — ${recoveryFor('accountable_target_invalid').sentence({ taskRef: task.taskRef })}`)
      const deferred = this.deferredThreadWrite(request.actor.memberId, task, thread, request.baseRevision, request.call)
      if (deferred !== undefined) return this.resolved(deferred)
      if (request.action === 'accept' && task.resolution !== 'open') throw new Error(`Task '${task.taskRef}' is already ${task.resolution}`)
      if (request.action === 'close' && task.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is already closed`)
      // Acceptance normally waits for every Claim to finish (in_review);
      // a Human may also accept early while work is in progress, which then
      // completes the still-active Claims inside the same atomic operation.
      // A never-claimed todo Task may be accepted directly as well: work
      // finished outside the ledger is declared complete by the Human.
      if (request.action === 'accept' && request.actor.kind === 'member' && task.status !== 'in_review') {
        throw new Error(`An Agent may accept only an in_review Task; current status is '${task.status}' (accept_requires_in_review) — ${recoveryFor('accept_requires_in_review').sentence({ taskRef: task.taskRef })}`)
      }
      if (request.action === 'accept' && task.status !== 'in_review' && task.status !== 'in_progress' && task.status !== 'todo') {
        throw new Error(`Task '${task.taskRef}' must be in_review, in_progress, or todo before acceptance`)
      }
      const priorActiveClaims = (this.state.claimsByTask.get(task.taskRef) ?? []).filter(claim => claim.state === 'active')
      if (request.action === 'accept' && task.status === 'in_progress' && priorActiveClaims.length === 0) {
        throw new Error(`Task '${task.taskRef}' has no active Claims to complete for early acceptance`)
      }
      if (request.action === 'reopen' && task.resolution === 'open') throw new Error(`Task '${task.taskRef}' is already open`)
      const sequence = this.nextSequence()
      const claims = (this.state.claimsByTask.get(task.taskRef) ?? []).map(claim =>
        request.action === 'close' && claim.state === 'active' ? Object.freeze({ ...claim, state: 'released' as const })
          : request.action === 'accept' && claim.state === 'active' ? Object.freeze({ ...claim, state: 'done' as const })
            : claim)
      const releasedClaims = claims.filter(claim => claim.state === 'released' && this.state.claims.get(claim.claimRef)?.state === 'active')
      const completedClaims = claims.filter(claim => claim.state === 'done' && this.state.claims.get(claim.claimRef)?.state === 'active')
      // Every done Claim at commit time, pre-finished and atomically
      // completed alike, is the acceptance discriminator and the list accept
      // markers deliver from. Sorted lexically so replay validation compares
      // stably regardless of claim-ref generation order.
      const acceptedClaims = request.action === 'accept'
        ? claims.filter(claim => claim.state === 'done').sort((left, right) => left.claimRef.localeCompare(right.claimRef))
        : []
      const resolution = request.action === 'reopen' ? 'open' as const : request.action === 'accept' ? 'accepted' as const : 'closed' as const
      const status = resolution === 'accepted' ? 'done' as const : resolution === 'closed' ? 'closed' as const
        : this.deriveTaskStatus(task.taskRef, claims)
      const nextTask: AgentTeamTask = Object.freeze({ ...task, resolution, status })
      const nextThread: AgentTeamThread = Object.freeze({ ...thread, revision: sequence })
      const activity: AgentTeamTaskActivity = Object.freeze({ activityRef: this.ref('activity'), kind: request.action,
        taskRef: task.taskRef, threadRef: task.threadRef, actor: request.actor.memberId, sequence,
        ...(releasedClaims.length === 0 ? {} : { releasedClaimRefs: Object.freeze(releasedClaims.map(claim => claim.claimRef)) }),
        ...(completedClaims.length === 0 ? {} : { completedClaimRefs: Object.freeze(completedClaims.map(claim => claim.claimRef)) }),
        ...(request.action === 'accept' ? { acceptedClaimRefs: Object.freeze(acceptedClaims.map(claim => claim.claimRef)) } : {}),
        ...(request.action === 'reopen' && task.accountable !== request.actor.memberId && !this.isFollowing(thread.threadRef, task.accountable)
          ? { refollowedMembers: Object.freeze([task.accountable]) } : request.action === 'reopen' ? { refollowedMembers: Object.freeze([]) } : {}) })
      const inbox = request.action === 'close'
        ? this.closeThreadInbox(activity, thread.threadRef)
        : request.action === 'reopen'
          ? this.reopenThreadInbox(activity, thread.threadRef)
          : this.withReminderCleanup(this.acceptThreadInbox(activity, thread.threadRef, acceptedClaims.map(claim => claim.owner)), this.state, thread.threadRef)
      // Closing, accepting or reopening ends or moves this Task's responsibility:
      // the event-time accountable and the owners of the Claims this operation
      // released or completed each get their own receipt, inside this operation.
      const envelope = this.operationBase(request, sequence)
      const data = Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
        activity, task: nextTask, thread: nextThread, claims: Object.freeze(claims),
        inbox: this.mergeControlFacts(inbox, this.controlReceiptsForWrite(this.state, 'team/task-changed',
          { workspaceId: request.workspaceId, activity, task: nextTask, thread: nextThread }, envelope)) })
      const operation: AgentTeamTaskChangedOperation = Object.freeze({
        ...envelope, kind: 'team/task-changed', data,
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.taskResult(operation))
    }, request.call)
  }

  writeTaskWhiteboard(request: AgentTeamAuthorizedWriteTaskWhiteboardRequest): Promise<AgentTeamLedgerResult<AgentTeamWriteTaskWhiteboardResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameWhiteboard(existing, request)
        return this.resolved(this.whiteboardResult(existing))
      }
      this.assertActorForWorkspace(request.actor, request.workspaceId)
      const { task, thread } = this.threadForActor(request.actor, request.workspaceId, request.taskRef)
      const deferred = this.deferredThreadWrite(request.actor.memberId, task, thread, request.baseRevision, request.call)
      if (deferred !== undefined) return this.resolved(deferred)
      if (request.write.kind === 'tick' && request.write.version === undefined) {
        return this.resolved({ kind: 'rejected', reason: 'whiteboard-version' })
      }
      const sequence = this.nextSequence()
      const envelope = this.operationBase(request, sequence)
      const transition = this.whiteboardTransitionFrom(this.state, request.actor.memberId, task,
        this.state.taskWhiteboards.get(task.taskRef), request.write, envelope.occurredAt)
      if (transition.kind === 'rejected') return this.resolved(transition)
      const priorWhiteboard = this.state.taskWhiteboards.get(task.taskRef)
      const activity = request.write.kind === 'define' && priorWhiteboard !== transition.whiteboard
        ? whiteboardActivityFrom(this.ref('activity'), request.actor.memberId, task, priorWhiteboard, transition.whiteboard, sequence)
        : undefined
      const operation: AgentTeamTaskWhiteboardChangedOperation = Object.freeze({
        ...envelope, kind: 'team/task-whiteboard-changed',
        data: Object.freeze({ workspaceId: request.workspaceId, baseRevision: request.baseRevision,
          command: freezeWhiteboardWrite(request.write), taskRef: task.taskRef, thread: Object.freeze({ ...thread, revision: sequence }),
          whiteboard: transition.whiteboard, ...(activity === undefined ? {} : { activity }), inbox: this.inboxDelta() }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.whiteboardResult(operation))
    }, request.call)
  }

  removeMember(request: AgentTeamAuthorizedRemoveMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamRemoveMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameRemoval(existing, request)
        return this.resolved(this.removalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is already inactive`)
      const nextMember = storedMember({ ...member, state: 'inactive' as const }, this.durableMemberSessionOf(member))
      const releasedClaims = [...this.state.claims.values()].filter(claim => claim.owner === member.memberId && claim.state === 'active')
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const snapshot = this.buildReleaseSnapshot({
        claims: releasedClaims, projected: projectedClaims, activities,
        memberId: member.memberId, projectRefs: undefined, sequence,
        cleanup: this.removeMemberThreadInbox(member.memberId, new Set(this.state.threads.keys())),
      })
      // Archiving or removing a Member releases its Claims and returns the open
      // Tasks it was accountable for: those Activities keep their own subjects.
      const envelope = this.operationBase(request, sequence)
      const operation: AgentTeamMemberRemovedOperation = Object.freeze({
        ...envelope, kind: 'team/member-removed',
        data: Object.freeze({ member: nextMember, ...snapshot,
          inbox: this.departureInbox(snapshot.inbox, 'team/member-removed', envelope, { ...snapshot }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.removalResult(operation))
    })
  }

  /**
   * Archive one Member: hidden from every surface, data kept recoverable.
   * The release shape matches removal — active Claims release with public
   * Activities and the Member's Attention/markers clear — because a hidden
   * Member must not leave Tasks stuck in progress or phantom unread counts.
   */
  archiveMember(request: AgentTeamAuthorizedArchiveMemberRequest): Promise<AgentTeamLedgerResult<AgentTeamArchiveMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameArchival(existing, request)
        return this.resolved(this.archivalResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      if (member.state === 'inactive') throw new Error(`Agent Member '${member.memberId}' is already inactive`)
      if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is already archived`)
      const nextMember = storedMember({ ...member, state: 'archived' as const }, this.durableMemberSessionOf(member))
      const releasedClaims = [...this.state.claims.values()].filter(claim => claim.owner === member.memberId && claim.state === 'active')
        .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
      const projectedClaims = new Map(this.state.claims)
      for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
      const sequence = this.nextSequence()
      const activities = this.releaseSummaries(releasedClaims, member.memberId, sequence)
      const snapshot = this.buildReleaseSnapshot({
        claims: releasedClaims, projected: projectedClaims, activities,
        memberId: member.memberId, projectRefs: undefined, sequence,
        cleanup: this.removeMemberThreadInbox(member.memberId, new Set(this.state.threads.keys())),
      })
      // Archiving or removing a Member releases its Claims and returns the open
      // Tasks it was accountable for: those Activities keep their own subjects.
      const envelope = this.operationBase(request, sequence)
      const operation: AgentTeamMemberArchivedOperation = Object.freeze({
        ...envelope, kind: 'team/member-archived',
        data: Object.freeze({ member: nextMember, ...snapshot,
          inbox: this.departureInbox(snapshot.inbox, 'team/member-archived', envelope, { ...snapshot }) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.archivalResult(operation))
    })
  }

  changeAttention(
    request: AgentTeamAuthorizedThreadAttentionRequest,
  ): Promise<AgentTeamLedgerResult<AgentTeamThreadAttentionResult | AgentTeamMainAttentionResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameAttention(existing, request)
        // Only the two Attention kinds can answer a replayed Attention request:
        // the assertion above already refused every other kind as a collision.
        if (existing.kind === 'team/main-attention-changed') {
          return this.resolved(this.mainAttentionResult(existing, existing.data.inbox.mainAttention?.set[0]))
        }
        return this.resolved(this.attentionResult(existing as AgentTeamThreadAttentionChangedOperation))
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      // One scope per request: the Main stream is addressed by its own Project
      // ref and a Thread by its Thread or Task ref. Accepting both would make
      // the same request shape mean two different scopes depending on commit
      // history, so the Remote refuses what the tool already refuses.
      if (request.projectRef !== undefined && (request.threadRef !== undefined || request.taskRef !== undefined)) {
        throw new Error('A Main stream Attention request takes projectRef or a Thread ref, never both')
      }
      if (request.projectRef !== undefined) return this.writeMainAttention(actor, request)
      const { task, thread } = this.threadContextForActor(actor, request.workspaceId, request)
      const current = this.attentionFor(actor.memberId, thread.threadRef)
      if (request.action === 'follow') {
        if (task?.resolution === 'closed') throw new Error(`Task '${task.taskRef}' is closed; reopen it before following`)
        if (current !== undefined) throw new Error(`Member is already following Thread '${thread.threadRef}'`)
        const attention = this.followAttention(actor.memberId, thread.threadRef, 'self')
        const operation: AgentTeamThreadAttentionChangedOperation = Object.freeze({
          ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-attention-changed',
          data: Object.freeze({ workspaceId: request.workspaceId, action: 'follow', memberId: actor.memberId,
            ...(task === undefined ? {} : { task }), thread, inbox: this.inboxDelta([attention]) }),
        })
        await this.table.put(operation.operationId, operation)
        this.applyAndAdvanceProjectionVersion(operation)
        return this.committed(this.attentionResult(operation))
      }
      if (current === undefined) throw new Error(`Member is already unfollowed from Thread '${thread.threadRef}'`)
      if (task !== undefined && this.hasActiveClaim(actor.memberId, task.taskRef)) throw new Error(`Member cannot unfollow Thread '${thread.threadRef}' while owning an active Claim on Task '${task.taskRef}'; finish the work or release the Claim first`)
      const operation: AgentTeamThreadAttentionChangedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-attention-changed',
        data: Object.freeze({ workspaceId: request.workspaceId, action: 'unfollow', memberId: actor.memberId,
          ...(task === undefined ? {} : { task }), thread, inbox: this.inboxDelta([], [{ memberId: actor.memberId, threadRef: thread.threadRef }], [], this.directMarkersFor(actor.memberId, thread.threadRef)) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.attentionResult(operation))
    }, request.call)
  }

  /**
   * Follow or unfollow one Project's Main stream. Same shape as a Thread's
   * Attention: absent means the ordinary updates never reach this Member, present
   * means they do, and direct markers and responsibility Activities are untouched
   * either way. The Human's own row is derived, so the write is a no-op for them.
   */
  private async writeMainAttention(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    request: AgentTeamAuthorizedThreadAttentionRequest,
  ): Promise<AgentTeamLedgerResult<AgentTeamMainAttentionResult>> {
    const project = this.requireActiveProject(request.workspaceId, request.projectRef!)
    // Reading and writing the Main stream both require Project membership, so
    // following one cannot be the door that gets a Member in.
    this.requireProjectMemberActor(actor, project.projectRef)
    const projectRef = project.projectRef
    const current = this.mainAttentionForFrom(this.state, actor.memberId, projectRef)
    if (request.action === 'follow') {
      if (current !== undefined) throw new Error(`Member is already following the Main stream of Project '${projectRef}'`)
      const attention = this.startMainAttention(actor.memberId, projectRef, (this.mainSourcesFrom(this.state, projectRef).at(-1)?.sequence ?? 0) + 1, 'self')
      const operation: AgentTeamMainAttentionChangedOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/main-attention-changed',
        data: Object.freeze({ workspaceId: request.workspaceId, action: 'follow', memberId: actor.memberId, project: project,
          inbox: this.inboxDelta([], [], [], [], [], [], [], [], [], [], [attention], []) }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.mainAttentionResult(operation, attention))
    }
    if (current === undefined) throw new Error(`Member is already unfollowed from the Main stream of Project '${projectRef}'`)
    // The Human's Attention is derived from owning the Project, so it cannot
    // end: an unfollow would record an operation that changes nothing while
    // answering as though the row was gone, and the next unfollow would
    // commit again. Refuse it instead of recording a lie.
    if (actor.memberId === AGENT_TEAM_HUMAN_MEMBER_ID) {
      throw new Error(`The Human's Main stream Attention follows from owning Project '${projectRef}' and cannot be unfollowed; read the stream to acknowledge its updates`)
    }
    const stored = this.state.mainAttention.get(mainAttentionKey(actor.memberId, projectRef))
    const operation: AgentTeamMainAttentionChangedOperation = Object.freeze({
      ...this.operationBase(request, this.nextSequence()), kind: 'team/main-attention-changed',
      data: Object.freeze({ workspaceId: request.workspaceId, action: 'unfollow', memberId: actor.memberId, project: project,
        inbox: this.inboxDelta([], [], [], [], [], [], [], [], [], [], [],
          stored === undefined ? [] : [{ memberId: actor.memberId, projectRef }]) }),
    })
    await this.table.put(operation.operationId, operation)
    this.applyAndAdvanceProjectionVersion(operation)
    return this.committed(this.mainAttentionResult(operation, undefined))
  }

  /**
   * Append one Member-to-Member direct message as an audit-only operation.
   * A DM is pure delivery: no Project, Thread, revision, attention, or
   * markers change, so apply() is a marker and no projection state moves.
   */
  sendDm(request: AgentTeamAuthorizedDmRequest): Promise<AgentTeamLedgerResult<AgentTeamDmResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameDm(existing, request)
        return this.resolved(this.dmResult(existing))
      }
      // Only an enabled Member in this Workspace may send a DM; the Human is
      // not a sendable peer, and Members in other Workspaces are unreachable.
      const sender = this.assertActorForWorkspace(request.actor, request.workspaceId)
      if (sender.kind !== 'member') throw new Error('agent-team DM requires Member authority')
      const body = request.body.trim()
      if (body === '') throw new Error('DM body must not be empty')
      const recipient = this.requireMember(request.recipientMemberId)
      if (!this.participatesIn(recipient.memberId, request.workspaceId)) throw new Error(`Agent Member '${recipient.memberId}' is not in Workspace '${request.workspaceId}'`)
      if (recipient.state !== 'enabled') throw new Error(`Agent Member '${recipient.memberId}' is ${recipient.state}; DM delivery requires an enabled Member`)
    if (recipient.memberId === AGENT_TEAM_HUMAN_MEMBER_ID) throw new Error('DM recipient must be an Agent Member')
      if (recipient.memberId === sender.memberId) throw new Error('Members cannot DM themselves')
      const operation: AgentTeamDmSentOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/dm-sent',
        data: Object.freeze({ workspaceId: request.workspaceId, senderMemberId: sender.memberId,
          recipientMemberId: recipient.memberId, body }),
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.dmResult(operation))
    }, request.call)
  }

  /**
   * Bounded adjacent context for a DM relay: the truncated body of the most
   * recent earlier DM between the two sessions, newest first. Returns
   * undefined when this is their first exchange. `excluding` skips the
   * operation id of the DM being delivered right now, so the context line is
   * the adjacent prior exchange rather than a self-reference. Direction
   * labels are from the reader's perspective: the reader is the recipient of
   * the DM being delivered, so messages the reader sent are `you → them`.
   */
  dmHistoryBetween(senderSessionId: SessionId, recipientMemberId: AgentTeamMemberId, excluding?: AgentTeamOperationId): string | undefined {
    // Only a bound generation sends, so the sender resolves through its execution binding.
    const sender = [...this.state.members.values()].find(member => {
      const bound = this.state.executionBindings.get(bindingKey(member.memberId, member.workspaceId))
      return bound === undefined
        ? latestStoredMemberOf(this.state.ordered, member.memberId)?.sessionId === senderSessionId
        : bound.currentSessionId === senderSessionId
    })
    if (sender === undefined) return undefined
    for (let index = this.state.ordered.length - 1; index >= 0; index -= 1) {
      const operation = this.state.ordered[index]!
      if (operation.kind !== 'team/dm-sent' || operation.operationId === excluding) continue
      const sentByOther = operation.data.senderMemberId === sender.memberId && operation.data.recipientMemberId === recipientMemberId
      const sentByReader = operation.data.senderMemberId === recipientMemberId && operation.data.recipientMemberId === sender.memberId
      if (!sentByOther && !sentByReader) continue
      const direction = sentByOther ? 'them → you' : 'you → them'
      const truncated = operation.data.body.length > 160 ? `${operation.data.body.slice(0, 160)}…` : operation.data.body
      return `(${direction}, at ${formatTeamTimestamp(operation.occurredAt)}) ${truncated}`
    }
    return undefined
  }

  attentionStatus(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: {
    workspaceId: WorkspaceId
    threadRef?: AgentTeamThreadRef | undefined
    taskRef?: AgentTeamTaskRef | undefined
  }): AgentTeamThreadAttentionStatus {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const { task, thread } = this.threadContextForActor(authorized, request.workspaceId, request)
    const attention = this.attentionFor(authorized.memberId, thread.threadRef)
    return Object.freeze({ ...(task === undefined ? {} : { task }), thread, ...(attention === undefined ? {} : { attention }) })
  }

  /** The reader's own Main stream Attention on one Project, answered without writing. */
  mainAttentionStatus(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: {
    workspaceId: WorkspaceId
    projectRef: AgentTeamProjectRef
  }): AgentTeamMainAttentionStatus {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const project = this.requireActiveProject(request.workspaceId, request.projectRef)
    this.requireProjectMemberActor(authorized, project.projectRef)
    const attention = this.mainAttentionForFrom(this.state, authorized.memberId, project.projectRef)
    return Object.freeze({ project, ...(attention === undefined ? {} : { attention }) })
  }

  inbox(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamInboxRequest): AgentTeamInbox {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    return this.inboxForWorkspaces(authorized, [request.workspaceId], request.limit)
  }

  memberInbox(actor: AgentTeamMemberActor, request: { readonly limit?: number }): AgentTeamInbox {
    const workspaces = this.workspacesOf(actor.memberId)
    for (const workspaceId of workspaces) this.assertActorForWorkspace(actor, workspaceId)
    return this.inboxForWorkspaces(actor, workspaces, request.limit)
  }

  /**
   * One Member's receipts, on their own page. The ordinary Inbox answers "what
   * should this reader look at next", and a receipt whose source it can no longer
   * reach has no row there; this listing answers "what control facts named this
   * reader", which is the one place such a receipt can be discovered. It is
   * deliberately separate from the ordinary page in both directions: a full
   * ordinary page never hides it, and it never widens what an ordinary read may
   * open.
   */
  memberControlInbox(actor: AgentTeamMemberActor, request: AgentTeamControlInboxRequest = {}): AgentTeamControlInbox {
    const member = this.assertMemberActor(actor)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('control inbox limit must be an integer between 1 and 100')
    // The reader's own receipts decide the sources, so a departed or archived
    // Workspace is matched without consulting a participation list that no
    // longer holds it — and no other Member's source can be enumerated through
    // a guessed ref.
    const owned = [...this.state.controlFacts.values()].filter(fact => fact.memberId === member.memberId)
    const workspaceIds = this.matchControlSourceWorkspaces(owned, request.controlSourceWorkspace)
    const facts = owned.filter(fact => workspaceIds === undefined || workspaceIds.has(fact.workspaceId))
      .sort((left, right) => right.sequence - left.sequence || right.order - left.order)
    const rows = facts.slice(0, limit).map(fact => this.controlItemFor(member.memberId, fact))
    const last = facts[limit - 1]
    return Object.freeze({ controlCount: facts.length, items: Object.freeze(rows), hasMore: facts.length > rows.length,
      ...(facts.length > rows.length && last !== undefined ? { continueAfter: Object.freeze({ sequence: last.sequence,
        ...(last.activityRef === undefined ? {} : { activityRef: last.activityRef }), operationId: last.operationId }) } : {}) })
  }

  /**
   * The Workspaces one `controlSourceWorkspace` argument names, or undefined when
   * the argument is absent (every source). Only ids this reader really holds a
   * receipt in can match, so the argument narrows a reader's own page and can
   * never be used to learn whether some other source exists.
   */
  private matchControlSourceWorkspaces(facts: readonly AgentTeamControlFact[], requested: string | undefined): Set<WorkspaceId> | undefined {
    const matched = this.controlSourceWorkspacesOf(facts, requested)
    if (matched === undefined) return undefined
    if (requested !== undefined && matched.size === 0) throw new Error(`unknown control source Workspace '${requested}'`)
    if (matched.size > 1) throw new Error(`control source Workspace '${requested}' is ambiguous`)
    return matched
  }

  /**
   * The same match without a verdict: an exact id, or a unique prefix of at
   * least six hex characters, resolved against this reader's own receipts only.
   * Nothing matched is an empty set and an ambiguous prefix keeps both, so the
   * caller decides whether that is a refusal or a denial.
   */
  private controlSourceWorkspacesOf(facts: readonly AgentTeamControlFact[], requested: string | undefined): Set<WorkspaceId> | undefined {
    if (requested === undefined) return undefined
    const exact = facts.find(fact => fact.workspaceId === requested)
    if (exact !== undefined) return new Set([exact.workspaceId])
    const prefix = requested.toLowerCase()
    if (!/^[0-9a-f]{6,}$/.test(prefix)) return new Set()
    return new Set(facts.map(fact => fact.workspaceId)
      .filter(workspaceId => workspaceId.slice('workspace:'.length).startsWith(prefix)))
  }

  /**
   * One receipt as a listing row. `reachable` is derived now, from whether the
   * source is still visible and still readable by this Member — it is never
   * stored, because access is today's state and the fact's content is the past's.
   * A Main stream fact lives in its Project's stream rather than in a Thread, so
   * its Project is the source that has to be open.
   */
  /**
   * Today's access statement for one receipt's source, derived when it is asked
   * for and never stored: access is today's state, while the fact's content is
   * the past's. It is the single authority both the listing row and the narrow
   * read answer from, so the two can never disagree about a source. A Main
   * stream fact lives in its Project's stream rather than in a Thread, so the
   * Project is the source that has to be open.
   */
  private controlAccessOf(memberId: AgentTeamMemberId, fact: AgentTeamControlFact): { readonly reachable: boolean; readonly access: string } {
    const project = this.visibleProject(this.state.projects.get(fact.projectRef))
    if (project === undefined) return Object.freeze({ reachable: false, access: 'the source Project is archived or gone' })
    if (fact.threadRef !== undefined && this.state.threads.get(fact.threadRef) === undefined) {
      return Object.freeze({ reachable: false, access: 'the source Thread is gone' })
    }
    if (!this.participatesIn(memberId, project.workspaceId)) {
      return Object.freeze({ reachable: false, access: 'you no longer take part in the source Workspace' })
    }
    return Object.freeze({ reachable: true, access: 'the source is still reachable through an ordinary read' })
  }

  private controlItemFor(memberId: AgentTeamMemberId, fact: AgentTeamControlFact): AgentTeamControlItem {
    const reachable = this.controlAccessOf(memberId, fact).reachable
    return Object.freeze({ ...(fact.activityRef === undefined ? {} : { activityRef: fact.activityRef }),
      operationId: fact.operationId, sequence: fact.sequence, occurredAt: fact.occurredAt, kind: fact.kind, role: fact.role,
      workspaceId: fact.workspaceId, projectRef: fact.projectRef,
      ...(fact.threadRef === undefined ? {} : { threadRef: fact.threadRef }),
      ...(fact.taskRef === undefined ? {} : { taskRef: fact.taskRef }),
      claimRefs: fact.claimRefs, reachable })
  }

  private inboxForWorkspaces(authorized: AgentTeamHumanActor | AgentTeamMemberActor, workspaceIds: readonly WorkspaceId[], requestedLimit?: number): AgentTeamInbox {
    const limit = requestedLimit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('inbox limit must be an integer between 1 and 100')
    const taskNumbers = new Map(workspaceIds.flatMap(workspaceId => [...this.taskNumbers(workspaceId)]))
    const unreadThreads = new Set<AgentTeamThreadRef>()
    // Candidates carry only what ranking and the totals need; a row's preview
    // text, actor and live Claim owners are materialized only for the rows
    // this response returns.
    type Candidate = { readonly workspaceId: WorkspaceId; readonly projectRef: AgentTeamProjectRef; readonly projectName: string
      readonly task?: AgentTeamTask; readonly taskNumber?: number; readonly thread: AgentTeamThread
      readonly unreadCount: number; readonly directCount: number
      readonly newestSequence: number; readonly newestOccurredAt: string; readonly newestActor: AgentTeamInboxActor
      readonly reminders: readonly import('./types/requests-results.ts').AgentTeamInboxReminder[]
      readonly attention?: AgentTeamThreadAttention }
    const candidates: Candidate[] = []
    for (const threadRef of this.inboxCandidateThreads(authorized.memberId)) {
      const thread = this.state.threads.get(threadRef)
      if (thread === undefined) continue
      const projectRef = this.projectRefForThread(thread.threadRef)
      if (projectRef === undefined) continue
      const project = this.state.projects.get(projectRef)
      if (project === undefined || !workspaceIds.includes(project.workspaceId)) continue
      if (this.visibleProject(project) === undefined) continue
      const workspaceId = project.workspaceId
      if (authorized.kind === 'member' && !this.isProjectMember(projectRef, authorized.memberId)) continue
      const unread = this.unreadFor(authorized.memberId, thread.threadRef)
      const reminders = this.remindersFor(authorized.memberId, thread.threadRef)
      if (unread.length === 0 && reminders.length === 0) continue
      unreadThreads.add(thread.threadRef)
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const directCount = unread.filter(item => item.direct).length + reminders.length
      const attention = this.attentionFor(authorized.memberId, thread.threadRef)
      const newest = unread.at(-1)?.fact
      const latestReminder = reminders.at(-1)
      const reminderIsNewest = latestReminder !== undefined && latestReminder.sequence > (newest?.sequence ?? 0)
      const newestSequence = reminderIsNewest ? latestReminder.sequence : newest?.sequence ?? latestReminder?.sequence ?? 0
      const newestOccurredAt = reminderIsNewest ? latestReminder.occurredAt : newest?.occurredAt ?? latestReminder?.occurredAt ?? ''
      const newestActor = reminderIsNewest || newest === undefined
        ? Object.freeze({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, name: 'Agent Team' }) : this.inboxActorFor(newest)
      const taskNumber = task === undefined ? undefined : taskNumbers.get(task.taskRef)
      candidates.push({ workspaceId, projectRef, projectName: project.name,
        ...(task === undefined ? {} : { task }), ...(taskNumber === undefined ? {} : { taskNumber }), thread,
        unreadCount: unread.length + reminders.length, directCount, newestSequence, newestOccurredAt, newestActor, reminders,
        ...(attention === undefined ? {} : { attention }) })
    }
    candidates.sort((left, right) => right.directCount - left.directCount || right.newestSequence - left.newestSequence || left.thread.threadRef.localeCompare(right.thread.threadRef))
    const selected = candidates.slice(0, limit).map(candidate => Object.freeze({ workspaceId: candidate.workspaceId, projectRef: candidate.projectRef,
      projectName: candidate.projectName, ...(candidate.task === undefined ? {} : { task: candidate.task }),
      ...(candidate.taskNumber === undefined ? {} : { taskNumber: candidate.taskNumber }), thread: candidate.thread,
      unreadCount: candidate.unreadCount, directCount: candidate.directCount, reminders: candidate.reminders,
      previewText: boundedOpeningLine(this.threadAnchor(candidate.thread.threadRef).body, GIST_SOURCE_MAX_CHARACTERS),
      newestSequence: candidate.newestSequence, newestOccurredAt: candidate.newestOccurredAt,
      newestActor: candidate.newestActor, liveClaimOwners: this.liveClaimOwners(candidate.task),
      ...(candidate.attention === undefined ? {} : { attention: candidate.attention }) }))
    const recent = authorized.kind === 'human'
      ? this.recentInboxItems(authorized.memberId, workspaceIds[0]!, unreadThreads, taskNumbers)
      : Object.freeze([] as AgentTeamInboxItem[])
    const main = this.mainInboxItems(authorized.memberId, workspaceIds)
    // Control receipts. A receipt whose Activity this reader can be shown is
    // already one of that Thread's unread facts, so it is counted exactly once —
    // never once as ordinary unread and again as a receipt. Only a receipt with
    // no presentable Activity at all is added, because nothing else carries it.
    // A receipt in a source this reader can no longer reach is not part of this
    // page at all: it belongs to the isolated control listing, which is the one
    // place such a fact stays discoverable.
    const controlFacts = authorized.kind === 'member'
      ? [...this.state.controlFacts.values()].filter(fact => fact.memberId === authorized.memberId
        && workspaceIds.includes(fact.workspaceId) && this.controlItemFor(authorized.memberId, fact).reachable)
      : []
    const unpresentableControlCount = controlFacts.filter(fact => fact.activityRef === undefined).length
    return Object.freeze({ humanMemberId: this.initialization().data.humanMemberId,
      items: Object.freeze(selected), hasMore: candidates.length > selected.length, main, recent,
      controlCount: controlFacts.length,
      totalUnreadCount: [...candidates, ...main].reduce((sum, item) => sum + item.unreadCount, 0) + unpresentableControlCount,
      totalDirectCount: [...candidates, ...main].reduce((sum, item) => sum + item.directCount, 0) })
  }

  taskBoard(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamTaskBoardRequest): AgentTeamTaskBoard {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    return this.taskBoardFor(authorized, [request.workspaceId], request)
  }

  memberTaskBoard(actor: AgentTeamMemberActor, request: Omit<AgentTeamTaskBoardRequest, 'workspaceId'>): AgentTeamTaskBoard {
    const workspaces = this.workspacesOf(actor.memberId)
    for (const workspaceId of workspaces) this.assertActorForWorkspace(actor, workspaceId)
    return this.taskBoardFor(actor, workspaces, request)
  }

  private taskBoardFor(authorized: AgentTeamHumanActor | AgentTeamMemberActor, workspaceIds: readonly WorkspaceId[],
    request: Omit<AgentTeamTaskBoardRequest, 'workspaceId'>): AgentTeamTaskBoard {
    const memberId = authorized.memberId
    const finishedLimit = request.finishedLimit ?? TASK_BOARD_FINISHED_PER_PROJECT
    if (!Number.isInteger(finishedLimit) || finishedLimit < 1 || finishedLimit > 100) throw new Error('finished limit must be an integer between 1 and 100')
    if (request.projectRef !== undefined) {
      const project = this.state.projects.get(request.projectRef)
      if (project === undefined || !workspaceIds.includes(project.workspaceId)) throw new Error(`unknown Project ref '${request.projectRef}'`)
      this.requireActiveProject(project.workspaceId, request.projectRef)
      if (authorized.kind === 'member' && !this.isProjectMember(request.projectRef, memberId)) throw new Error(`Agent Member '${memberId}' is not authorized for Project '${request.projectRef}'`)
    }
    const taskNumbers = new Map(workspaceIds.flatMap(workspaceId => [...this.taskNumbers(workspaceId)]))
    const open: AgentTeamTaskBoardItem[] = []
    const finishedByProject = new Map<AgentTeamProjectRef, AgentTeamTaskBoardItem[]>()
    for (const task of this.state.tasks.values()) {
      if (request.projectRef !== undefined && task.projectRef !== request.projectRef) continue
      const project = this.visibleProject(this.state.projects.get(task.projectRef))
      if (project === undefined || !workspaceIds.includes(project.workspaceId)) continue
      if (authorized.kind === 'member' && !this.isProjectMember(task.projectRef, memberId)) continue
      const executor = this.hasActiveClaim(memberId, task.taskRef)
      const accountable = task.accountable === memberId
      if (request.mine === true && !executor && !accountable) continue
      const newest = (this.state.factsByThread.get(task.threadRef) ?? []).at(-1)
      if (newest === undefined) continue
      const item: AgentTeamTaskBoardItem = Object.freeze({ workspaceId: project.workspaceId, projectRef: project.projectRef, projectName: project.name,
        task, taskNumber: taskNumbers.get(task.taskRef) ?? 0, threadRef: task.threadRef,
        subject: boundedOpeningLine(this.threadAnchor(task.threadRef).body, GIST_SOURCE_MAX_CHARACTERS),
        liveClaimOwners: this.liveClaimOwners(task), accountableOwner: {
          ...this.memberActor(task.accountable),
          ...(this.state.members.get(task.accountable)?.state === undefined ? {} : { state: this.state.members.get(task.accountable)!.state }),
        },
        lastActivitySequence: newest.sequence, lastActivityAt: newest.occurredAt,
        relation: accountable ? 'accountable' : executor ? 'executor' : authorized.kind === 'human' || this.isProjectOwnerFrom(this.state, task.projectRef, memberId) ? 'project-owner' : 'none',
        needsAcceptance: task.status === 'in_review' && (authorized.kind === 'human' || this.isProjectOwnerFrom(this.state, task.projectRef, memberId)) && !this.heldTaskClaimFrom(this.state, task.taskRef, memberId) })
      if (task.status === 'done' || task.status === 'closed') {
        const finished = finishedByProject.get(task.projectRef) ?? []
        finished.push(item)
        finishedByProject.set(task.projectRef, finished)
      } else {
        open.push(item)
      }
    }
    const newestFirst = (left: AgentTeamTaskBoardItem, right: AgentTeamTaskBoardItem) => right.lastActivitySequence - left.lastActivitySequence
    const sortedByProject = [...finishedByProject.values()].map(items => items.sort(newestFirst))
    // A full page is not proof of an older one, and a Client that cannot tell a
    // page that ends here from a page the Host cut will offer a control that
    // changes nothing. Only the Host knows which it was, so it says so.
    const finishedTruncated = sortedByProject.some(items => items.length > finishedLimit)
    const finished = sortedByProject.flatMap(items => items.slice(0, finishedLimit)).sort(newestFirst)
    return Object.freeze({ humanMemberId: this.initialization().data.humanMemberId, open: Object.freeze(open.sort(newestFirst)),
      finished: Object.freeze(finished), finishedTruncated })
  }

  private mainInboxItems(memberId: AgentTeamMemberId, workspaceIds: readonly WorkspaceId[]): readonly AgentTeamMainInboxItem[] {
    const rows: AgentTeamMainInboxItem[] = []
    for (const project of this.state.projects.values()) {
      if (!workspaceIds.includes(project.workspaceId) || this.visibleProject(project) === undefined) continue
      if (memberId !== AGENT_TEAM_HUMAN_MEMBER_ID && !this.isProjectMemberFrom(this.state, project.projectRef, memberId)) continue
      const unread = this.mainUnreadForNotification(memberId, project.projectRef)
      if (unread.length === 0) continue
      const newest = unread.at(-1)!
      const entry = this.mainEntry(newest.source, true, newest.direct)
      const previewText = entry.kind === 'message' ? boundedOpeningLine(entry.message.body, GIST_SOURCE_MAX_CHARACTERS)
        : entry.kind === 'thread-card' ? entry.card.anchor.preview : undefined
      rows.push(Object.freeze({ workspaceId: project.workspaceId, projectRef: project.projectRef, projectName: project.name,
        unreadCount: unread.length, directCount: unread.filter(item => item.direct).length,
        ...(previewText === undefined ? {} : { previewText }), newestSequence: newest.source.sequence, newestOccurredAt: entry.occurredAt,
        newestActor: this.memberActor(this.mainProducerFrom(this.state, newest.source) ?? this.initialization().data.humanMemberId) }))
    }
    rows.sort((left, right) => right.directCount - left.directCount || right.newestSequence - left.newestSequence)
    return Object.freeze(rows)
  }

  private inboxActorFor(fact: AgentTeamThreadFact): AgentTeamInboxActor {
    return this.memberActor(fact.kind === 'message' ? fact.message.sender : fact.activity.actor)
  }

  /**
   * One Member as a row draws them: the id carries the identity hue, the handle
   * the initial. The Human is the one Member the Agent roster never holds, so
   * their row reads the runtime display name rather than falling back to the
   * durable `member:human` id — the same name every other seat and @ matching
   * already use.
   */
  private memberActor(memberId: AgentTeamMemberId): AgentTeamInboxActor {
    if (memberId === this.initialization().data.humanMemberId) return Object.freeze({ memberId, name: this.humanHandle })
    return Object.freeze({ memberId, name: this.state.members.get(memberId)?.handle ?? memberId })
  }

  /**
   * The people a Task still has on it, resolved the way a row draws them: owners
   * of its live Claims, in claim order, deduped. A released Claim is not work,
   * and a done or closed Task keeps its Claims as history rather than as
   * presence — deliberately the same rule the Project feed applies to the same
   * Task, so 「谁在这个 Task 上」 never acquires a second definition.
   */
  private liveClaimOwners(task: AgentTeamTask | undefined): readonly AgentTeamInboxActor[] {
    if (task === undefined || (task.status !== 'in_progress' && task.status !== 'in_review')) return Object.freeze([] as AgentTeamInboxActor[])
    const owners: AgentTeamMemberId[] = []
    for (const claim of this.claimsForTask(task.taskRef)) {
      if (claim.state === 'released' || owners.includes(claim.owner)) continue
      owners.push(claim.owner)
    }
    return Object.freeze(owners.map(owner => this.memberActor(owner)))
  }

  /**
   * The Human Inbox's 「最近活跃」 slice: the Threads this reader has written in, a
   * durable way back into work. Participation is the whole admission rule,
   * whether or not the reader follows the Thread; starting a Thread counts
   * because it writes its anchor. Attention plays no part: it decides what
   * notifies a reader, and a reply does not implicitly follow a Thread. A
   * Thread the reader later unfollowed stays, since unfollowing stops
   * notifications, not the record. Threads still holding unread are excluded
   * because the unread queue already carries them. Newest activity first,
   * bounded by `RECENT_INBOX_LIMIT`. Rows have the same shape as unread rows
   * with every count at zero.
   */
  private recentInboxItems(memberId: AgentTeamMemberId, workspaceId: WorkspaceId,
    unreadThreads: ReadonlySet<AgentTeamThreadRef>, taskNumbers: ReadonlyMap<AgentTeamTaskRef, number>): readonly AgentTeamInboxItem[] {
    const recent: AgentTeamInboxItem[] = []
    for (const threadRef of this.state.threadsByWriter.get(memberId) ?? []) {
      if (unreadThreads.has(threadRef)) continue
      const thread = this.state.threads.get(threadRef)
      if (thread === undefined) continue
      const projectRef = this.projectRefForThread(thread.threadRef)
      if (projectRef === undefined) continue
      const project = this.state.projects.get(projectRef)
      if (project === undefined || project.workspaceId !== workspaceId) continue
      if (this.visibleProject(project) === undefined) continue
      const facts = this.state.factsByThread.get(thread.threadRef) ?? []
      const newest = facts.at(-1)
      if (newest === undefined) continue
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const taskNumber = task === undefined ? undefined : taskNumbers.get(task.taskRef)
      recent.push(Object.freeze({ workspaceId, projectRef,
        projectName: this.state.projects.get(projectRef)?.name ?? '',
        ...(task === undefined ? {} : { task }), ...(taskNumber === undefined ? {} : { taskNumber }), thread,
        unreadCount: 0, directCount: 0,
        previewText: boundedOpeningLine(this.threadAnchor(thread.threadRef).body, GIST_SOURCE_MAX_CHARACTERS),
        newestSequence: newest.sequence, newestOccurredAt: newest.occurredAt,
        newestActor: this.inboxActorFor(newest), liveClaimOwners: this.liveClaimOwners(task), reminders: [] }))
    }
    recent.sort((left, right) => right.newestSequence - left.newestSequence || left.thread.threadRef.localeCompare(right.thread.threadRef))
    return Object.freeze(recent.slice(0, RECENT_INBOX_LIMIT))
  }

  /**
   * Threads that can hold unread facts for one reader, from the per-reader
   * derived indexes: Attention follows plus direct and activity markers.
   * Every unread source is covered — ordinary unread requires Attention, and
   * marker unread requires a marker — so no full Thread scan is needed.
   */
  private inboxCandidateThreads(memberId: AgentTeamMemberId): Iterable<AgentTeamThreadRef> {
    const refs = new Set<AgentTeamThreadRef>()
    for (const source of [this.state.attentionThreadsByMember.get(memberId), this.state.directMarkersByMember.get(memberId), this.state.activityMarkersByMember.get(memberId), this.state.reminderMarkersByMember.get(memberId), this.state.controlFactsByMember.get(memberId)]) {
      for (const threadRef of source?.keys() ?? []) refs.add(threadRef)
    }
    return refs
  }

  /** Model-visible notification material derived from the recipient's current durable unread state. */
  notificationFacts(memberId: AgentTeamMemberId, request?: AgentTeamInboxRequest): readonly {
    readonly item: AgentTeamInboxItem
    readonly facts: readonly AgentTeamThreadReadFact[]
    readonly reminders: readonly import('./types/requests-results.ts').AgentTeamInboxReminder[]
    /** Activity refs of this reader's live control receipts in the Thread: the facts they name are the reader's own obligation. */
    readonly controlActivityRefs: readonly AgentTeamActivityRef[]
  }[] {
    const member = this.requireMember(memberId)
    if (request !== undefined && !this.participatesIn(memberId, request.workspaceId)) throw new Error('Member cannot inspect another Workspace')
    const actor = { kind: 'member' as const, memberId, handle: member.handle }
    return this.withNotificationReadSet(memberId, () => {
      const inbox = request === undefined ? this.memberInbox(actor, {}) : this.inbox(actor, request)
      return Object.freeze(inbox.items.map(item => Object.freeze({ item,
        facts: this.notificationReadSet?.facts.get(item.thread.threadRef) ?? this.unreadFor(memberId, item.thread.threadRef), reminders: item.reminders,
        controlActivityRefs: Object.freeze(this.controlFactsForFrom(this.state, memberId, item.thread.threadRef)
          .flatMap(fact => fact.activityRef === undefined ? [] : [fact.activityRef])) })))
    })
  }

  /** Thread and Main notification material share one bounded read set for one delivery attempt; a request narrows the same read to one Workspace. */
  notificationSnapshot(memberId: AgentTeamMemberId, request?: AgentTeamInboxRequest): {
    readonly threads: ReturnType<AgentTeamLedger['notificationFacts']>
    readonly main: ReturnType<AgentTeamLedger['mainNotificationFacts']>
  } {
    return this.withNotificationReadSet(memberId, () => ({ threads: this.notificationFacts(memberId, request), main: this.scopedMainNotificationFacts(memberId, request) }))
  }

  private scopedMainNotificationFacts(memberId: AgentTeamMemberId, request?: AgentTeamInboxRequest): ReturnType<AgentTeamLedger['mainNotificationFacts']> {
    const main = this.mainNotificationFacts(memberId)
    if (request === undefined) return main
    return Object.freeze(main.filter(entry => entry.project.workspaceId === request.workspaceId))
  }

  private withNotificationReadSet<T>(memberId: AgentTeamMemberId, read: () => T): T {
    const previous = this.notificationReadSet
    if (previous?.memberId === memberId) return read()
    this.notificationReadSet = { memberId, facts: new Map(), main: new Map() }
    try {
      return read()
    } finally {
      this.notificationReadSet = previous
    }
  }

  private mainUnreadForNotification(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef): readonly MainUnreadItem[] {
    const readSet = this.notificationReadSet
    if (readSet?.memberId === memberId && readSet.main.has(projectRef)) return readSet.main.get(projectRef)!
    const unread = this.mainUnreadFrom(this.state, memberId, projectRef)
    if (readSet?.memberId === memberId) readSet.main.set(projectRef, unread)
    return unread
  }

  /**
   * Answer what a read would return right now without committing or
   * acknowledging anything. The Host uses this to see the bounded batch it can
   * deliver before deciding which prefix it actually did deliver.
   */
  previewThreadRead(request: AgentTeamAuthorizedThreadReadRequest): AgentTeamThreadReadResult {
    const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
    return this.readPicture(this.prepareRead(actor.memberId, request.workspaceId, request))
  }

  readThread(request: AgentTeamAuthorizedThreadReadRequest, select?: (preview: AgentTeamThreadReadResult) => number): Promise<AgentTeamThreadReadOutcome> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameThreadRead(existing, request)
        const selectedThroughSequence = isThreadReadSnapshot(existing.data) ? undefined : existing.data.selectedThroughSequence
        const current = this.prepareRead(existing.data.memberId, existing.data.workspaceId, { ...request,
          ...(selectedThroughSequence === undefined ? {} : { selectedThroughSequence: 0 }) })
        return Object.freeze({ value: Object.freeze({ receipt: this.receipt(existing), ...this.readPicture(current),
          ...(selectedThroughSequence === undefined ? {} : { readThroughSequence: existing.data.readThroughSequence }) }), committed: false })
      }
      const actor = this.assertActorForWorkspace(request.actor, request.workspaceId)
      // Selection runs inside the queue against the state this write will
      // actually see, so a fact queued ahead of it is never skipped.
      const selectedThroughSequence = select === undefined
        ? request.selectedThroughSequence
        : select(this.previewThreadRead({ ...request, actor }))
      const prepared = this.prepareRead(actor.memberId, request.workspaceId, { ...request, selectedThroughSequence })
      // A read whose Inbox delta is empty writes nothing: the watermark does
      // not advance and no marker is consumed. It answers with the same picture
      // and no receipt, so the caller learns "no operation" from the result's
      // committed flag, never from a sequence this read did not write.
      if (isEmptyInboxDelta(prepared.inbox)) return Object.freeze({ value: this.readPicture(prepared), committed: false })
      // The record carries progress, not the picture: the Thread, its facts,
      // the anchor and the reader's Attention are projection state every replay
      // already holds.
      const data: AgentTeamThreadReadReceipt = Object.freeze({ workspaceId: request.workspaceId, memberId: actor.memberId,
        threadRef: prepared.thread.threadRef, ...(prepared.task === undefined ? {} : { taskRef: prepared.task.taskRef }),
        readThroughSequence: prepared.readThroughSequence,
        ...(prepared.selectedThroughSequence === undefined ? {} : { selectedThroughSequence: prepared.selectedThroughSequence }),
        inbox: prepared.inbox })
      const operation: AgentTeamThreadReadOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/thread-read', data,
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return Object.freeze({ value: Object.freeze({ receipt: this.receipt(operation), ...this.readPicture(prepared) }), committed: true })
    }, request.call)
  }

  /**
   * One narrow control read: this reader's own receipts, confirmed whole or not
   * at all. It is the only way a receipt whose source the reader can no longer
   * open is ever confirmed — the ordinary read keeps its permission refusal, and
   * this read never widens what that refusal covers.
   *
   * The capacity decision runs inside the queue, against the state the write
   * will see and before the record exists: a result that does not fit the fixed
   * reading budget consumes nothing, exactly as a read that never happened.
   */
  readControlFact(request: AgentTeamAuthorizedControlReadRequest,
    select?: (preview: AgentTeamControlReadResult) => boolean): Promise<AgentTeamLedgerResult<AgentTeamControlReadResult>> {
    return this.enqueue(async () => {
      const member = this.assertMemberActor(request.actor)
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameControlRead(existing, request)
        // A retry answers with the very facts this read confirmed, read back out
        // of the record's own delta: they are no longer in the projection, and
        // the reader is owed that same answer rather than a second consumption.
        const facts = (existing.data as AgentTeamControlReadReceipt).inbox.control?.removed ?? []
        return this.resolved(Object.freeze({ receipt: this.receipt(existing), ...this.controlReadPicture(member.memberId, facts) }))
      }
      const prepared = this.controlFactsAddressedFrom(this.state, member.memberId, request)
      // An unknown ref, another Member's receipt and a source the reader holds no
      // receipt in are one answer: this reader has no such receipt. Nothing here
      // says whether the ref exists for somebody else.
      if (prepared.length === 0) {
        const addressed = request.activityRef ?? request.operationId ?? ''
        throw new Error(`no control receipt of Member '${member.memberId}' is named by '${addressed}' — ${recoveryFor('control_read_unknown').sentence({ refused: `'${addressed}'` })}`)
      }
      if (select !== undefined && !select(this.controlReadPicture(member.memberId, prepared))) {
        return this.resolved(this.controlReadPicture(member.memberId, prepared))
      }
      const data: AgentTeamControlReadReceipt = Object.freeze({
        memberId: member.memberId,
        ...(request.activityRef === undefined ? {} : { activityRef: request.activityRef }),
        ...(request.operationId === undefined ? {} : { operationId: request.operationId }),
        inbox: this.inboxDelta([], [], [], [], [], [], [], [], [], [], [], [], [], prepared),
      })
      const operation: AgentTeamControlReadOperation = Object.freeze({
        ...this.operationBase(request, this.nextSequence()), kind: 'team/control-read', data,
      })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(Object.freeze({ receipt: this.receipt(operation), ...this.controlReadPicture(member.memberId, prepared) }))
    }, request.call)
  }

  /**
   * Resolve one narrow control read against a prior projection: this reader's
   * own receipts, addressed either by the original Activity or by the operation
   * that committed them. The two forms answer different questions — one event,
   * or this reader's whole atomic group from one operation — and neither may
   * name another Member's receipt. An empty answer is not an error here: the
   * write path refuses it with a way out, and replay judges it as a forgery.
   */
  private controlFactsAddressedFrom(projection: Projection, memberId: AgentTeamMemberId,
    request: AgentTeamControlReadRequest): readonly AgentTeamControlFact[] {
    if ((request.activityRef === undefined) === (request.operationId === undefined)) {
      throw new Error(`a control read takes exactly one of activityRef or operationId — ${recoveryFor('control_read_address').sentence({ action: 'read' })}`)
    }
    const owned = [...projection.controlFacts.values()].filter(fact => fact.memberId === memberId)
    const addressed = request.activityRef === undefined
      ? owned.filter(fact => fact.operationId === request.operationId).sort((left, right) => left.order - right.order)
      : owned.filter(fact => fact.activityRef === request.activityRef)
    // A source argument only disambiguates which of this reader's own sources is
    // meant, so it is matched the same way the control listing matches one — and
    // a value that names none of them addresses nothing.
    const sources = this.controlSourceWorkspacesOf(owned, request.controlSourceWorkspace)
    return Object.freeze(sources === undefined ? addressed : addressed.filter(fact => sources.has(fact.workspaceId)))
  }

  /**
   * The picture one narrow control read answers with: the reader's own events in
   * the operation's original order, the source address that routes them back,
   * and today's access statement. `receipt` is absent when this read confirmed
   * nothing.
   */
  private controlReadPicture(memberId: AgentTeamMemberId, facts: readonly AgentTeamControlFact[]): AgentTeamControlReadResult {
    const first = facts[0]
    // Both callers reach this with a non-empty set: the resolution refuses an
    // empty one and a stored record always consumed at least one receipt.
    if (first === undefined) throw new Error('a control read confirms at least one receipt')
    const access = this.controlAccessOf(memberId, first)
    return Object.freeze({ facts: Object.freeze([...facts]), workspaceId: first.workspaceId, projectRef: first.projectRef,
      ...(first.threadRef === undefined ? {} : { threadRef: first.threadRef }),
      ...(first.taskRef === undefined ? {} : { taskRef: first.taskRef }),
      reachable: access.reachable, access: access.access })
  }

  threadObservations(actor: AgentTeamHumanActor, request: AgentTeamThreadObservationsRequest): AgentTeamThreadObservations {
    this.assertHumanActor(actor)
    const { task, thread } = this.threadContextForActor(actor, request.workspaceId, request)
    const limit = request.limit ?? 50
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('observation limit must be an integer between 1 and 100')
    const threadRef = thread.threadRef
    // Both slices are replay-derived: the observation log is appended by
    // committed Inbox deltas in ledger order, and the live follower set is
    // the same Attention index the follow history converges to.
    const log = this.state.observationsByThread.get(threadRef) ?? []
    const observations = log.slice(-limit)
      .map(event => Object.freeze({ sequence: event.sequence, threadRef, ...(task === undefined ? {} : { taskRef: task.taskRef }),
        memberId: event.memberId, action: event.action }))
    return Object.freeze({ items: Object.freeze(observations), hasMore: log.length > observations.length,
      followers: Object.freeze([...this.state.attentionByThread.get(threadRef) ?? []]) })
  }

  /** Every operation carrying an inbox delta drives the Inbox projection; the payload shape decides, not a per-kind list. */
  private attentionDelta(operation: AgentTeamOperation): AgentTeamInboxDelta | undefined {
    return 'inbox' in operation.data ? operation.data.inbox : undefined
  }

  /**
   * Every Activity the operation itself commits, whichever field carries it.
   * Control-receipt validation needs them as one set: a receipt may name an
   * Activity that this very operation appends and the projection has not yet
   * seen.
   */
  private activitiesOfOperation(operation: AgentTeamOperation): readonly AgentTeamActivity[] {
    const data = operation.data as unknown as Record<string, unknown>
    const found: AgentTeamActivity[] = []
    if (data['activity'] !== undefined) found.push(data['activity'] as AgentTeamActivity)
    for (const key of ['activities', 'transfers'] as const) {
      const list = data[key]
      if (Array.isArray(list)) found.push(...list as AgentTeamActivity[])
    }
    return found
  }

  /** Attachment ids referenced by any stored Message — the GC's keep-set oracle. */
  referencedAttachmentIds(): Set<AgentTeamAttachmentId> {
    const referenced = new Set<AgentTeamAttachmentId>()
    for (const fact of this.state.orderedFacts) {
      if (fact.kind !== 'message') continue
      for (const attachment of fact.message.attachments ?? []) referenced.add(attachment.attachmentId)
    }
    for (const source of this.state.mainSourceByRef.values()) {
      if (source.kind !== 'message') continue
      for (const attachment of source.message.attachments ?? []) referenced.add(attachment.attachmentId)
    }
    return referenced
  }

  threadHistory(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamThreadHistoryRequest): AgentTeamThreadHistory {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const { task, thread } = this.threadContextForActor(authorized, request.workspaceId, request)
    const limit = request.limit ?? 20
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('history limit must be an integer between 1 and 100')
    const before = request.beforeSequence ?? this.currentTail(thread.threadRef) + 1
    if (!Number.isInteger(before) || before < 1) throw new Error('beforeSequence must be a positive integer')
    const all = this.threadFacts(thread.threadRef).filter(fact => fact.sequence < before)
    const facts = all.slice(-limit)
    const anchor = this.threadAnchor(thread.threadRef)
    return Object.freeze({ ...(task === undefined ? {} : { task }), thread, anchor, anchorMentions: this.state.mentionsByMessage.get(anchor.messageRef) ?? [],
      claims: task === undefined ? Object.freeze([]) : this.claimsForTask(task.taskRef), facts: Object.freeze(facts),
      ...(task === undefined ? { taskCards: this.derivedTaskCards(thread.threadRef) } : {}),
      cursor: facts.length === 0 ? before : facts[0]!.sequence, hasMore: all.length > facts.length })
  }

  /**
   * The Tasks this discussion spawned, as the cards the Thread renders at their creation points. Each card is the Main
   * stream's own `mainThreadCard` projection of the Task's Thread, so the two faces cannot drift apart.
   */
  private derivedTaskCards(threadRef: AgentTeamThreadRef): readonly AgentTeamThreadTaskCard[] {
    const cards: AgentTeamThreadTaskCard[] = []
    for (const task of this.state.tasks.values()) {
      if (!task.sourceThreadRefs.includes(threadRef)) continue
      const anchor = this.state.anchorByThread.get(task.threadRef)
      if (anchor === undefined) continue
      const card = this.mainThreadCard(task.threadRef)
      // The Task's own Thread always carries its taskRef, so the facet is present; the guard is what tells the type so.
      if (card.task === undefined) continue
      cards.push(Object.freeze({ sequence: anchor.sequence, card: { ...card, task: card.task } }))
    }
    return Object.freeze(cards.sort((left, right) => left.sequence - right.sequence
      || left.card.task.taskRef.localeCompare(right.card.task.taskRef)))
  }

  listClaims(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: { workspaceId: WorkspaceId; taskRef: AgentTeamTaskRef }): AgentTeamClaimList {
    const authorized = this.assertActorForWorkspace(actor, request.workspaceId)
    const { task, thread } = this.threadForActor(authorized, request.workspaceId, request.taskRef)
    return Object.freeze({ task, thread, claims: this.claimsForTask(task.taskRef) })
  }

  getTask(taskRef: AgentTeamTaskRef): AgentTeamTask | undefined {
    return this.state.tasks.get(taskRef)
  }

  getClaim(claimRef: AgentTeamClaimRef): AgentTeamClaim | undefined {
    return this.state.claims.get(claimRef)
  }

  /** Navigation facts for message-body Thread refs; unknown refs are omitted. */
  resolveThreadRefs(workspaceId: WorkspaceId, threadRefs: readonly AgentTeamThreadRef[]): AgentTeamResolvedThreadRef[] {
    const numbers = this.taskNumbers(workspaceId)
    const resolved: AgentTeamResolvedThreadRef[] = []
    for (const threadRef of threadRefs) {
      const key = this.uniqueRefKey(this.state.threads, threadRef, 'thread')
      const thread = key === undefined ? undefined : this.state.threads.get(key)
      const projectRef = thread === undefined ? undefined : this.projectRefForThread(thread.threadRef)
      const project = projectRef === undefined ? undefined : this.state.projects.get(projectRef)
      if (thread === undefined || projectRef === undefined || project?.workspaceId !== workspaceId || this.visibleProject(project) === undefined) continue
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      resolved.push(Object.freeze({
        threadRef: thread.threadRef,
        projectRef,
        ...(task === undefined ? {} : { taskRef: task.taskRef, taskNumber: numbers.get(task.taskRef) ?? 0 }),
        title: boundedOpeningLine(this.threadAnchor(thread.threadRef).body, GIST_SOURCE_MAX_CHARACTERS),
      }))
    }
    return resolved
  }

  /**
   * Context for Messages cited by `replyToMessageRef`; unknown refs are omitted.
   *
   * A reply stores only its parent's identity, so the author and the excerpt a
   * quote block renders are derived here from the recorded Message. Resolving
   * through the ledger rather than the reader's loaded window is what lets a
   * quote survive history paging — the parent may be far outside the facts the
   * reader currently holds.
   */
  resolveMessageRefs(workspaceId: WorkspaceId, messageRefs: readonly AgentTeamMessageRef[]): AgentTeamResolvedMessageRef[] {
    const resolved: AgentTeamResolvedMessageRef[] = []
    for (const messageRef of messageRefs) {
      const main = this.state.mainSourceByRef.get(messageRef)
      if (main?.kind === 'message') {
        if (this.visibleProject(this.state.projects.get(main.message.projectRef))?.workspaceId !== workspaceId) continue
        resolved.push(Object.freeze({ messageRef, sender: main.message.sender, excerpt: boundedOpeningLine(main.message.body, GIST_SOURCE_MAX_CHARACTERS) }))
        continue
      }
      const message = this.state.messagesByRef.get(messageRef)
      if (message === undefined) continue
      const project = this.state.projects.get(message.projectRef)
      if (this.visibleProject(project)?.workspaceId !== workspaceId) continue
      resolved.push(Object.freeze({
        messageRef: message.messageRef,
        threadRef: message.threadRef,
        sender: message.sender,
        excerpt: boundedOpeningLine(message.body, GIST_SOURCE_MAX_CHARACTERS),
      }))
    }
    return resolved
  }

  /**
   * Read one Message back verbatim, inside the Thread that carries it.
   *
   * Authorization comes first and comes from the Thread: a reader must be able
   * to address the Thread at all, which is where membership and Project
   * archival are decided, so this opens no path that reading the Thread did
   * not already open. The Message is then looked up by identity in the index —
   * never by position — so a ref resolves the same Message whatever else has
   * been written since, and an answer can never quietly become a neighbour.
   *
   * The body is returned whole. The quote a Message renders is a bounded
   * summary by design; this is the other thing, for the reader that has to
   * answer it.
   */
  readMessage(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamReadMessageRequest): AgentTeamReadMessageResult {
    if ((request.threadRef === undefined) === (request.projectRef === undefined)) throw new Error('readMessage needs exactly one of threadRef and projectRef')
    if (request.projectRef !== undefined) return this.readMainMessage(actor, request.workspaceId, request.projectRef, request.messageRef)
    // Addressing the Thread is the authorization: unknown, foreign, and
    // archived all refuse here, and refuse distinguishably.
    const context = this.threadContextForActor(actor, request.workspaceId, { threadRef: request.threadRef! })
    const message = this.state.messagesByRef.get(request.messageRef)
    if (message === undefined) throw new Error(`Message '${request.messageRef}' is not a recorded Message${this.unknownRefHint(request.messageRef, 'message', 'Message')} — ${recoveryFor('message_read_unknown').sentence({ refused: `'${request.messageRef}'` })}`)
    if (message.threadRef !== context.thread.threadRef) throw new Error(`Message '${request.messageRef}' belongs to another Thread — ${recoveryFor('message_read_foreign').sentence({ refused: `'${request.messageRef}'` })}`)
    return Object.freeze({
      messageRef: message.messageRef,
      threadRef: message.threadRef,
      projectRef: context.projectRef,
      sender: message.sender,
      sequence: message.sequence,
      ...(message.occurredAt === undefined ? {} : { occurredAt: message.occurredAt }),
      body: message.body,
    })
  }

  /** A Main stream Message read back whole; the Main stream itself is the authorization. */
  private readMainMessage(actor: AgentTeamHumanActor | AgentTeamMemberActor, workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef, messageRef: AgentTeamMessageRef): AgentTeamReadMessageResult {
    this.requireRulesVersion2('the Main stream')
    const authorized = this.assertActorForWorkspace(actor, workspaceId)
    const project = this.requireActiveProject(workspaceId, projectRef)
    this.requireProjectMemberActor(authorized, project.projectRef)
    const source = this.state.mainSourceByRef.get(messageRef)
    if (source?.kind !== 'message') throw new Error(`Message '${messageRef}' is not a recorded Main stream Message${this.unknownRefHint(messageRef, 'message', 'Message')} — ${recoveryFor('message_read_unknown').sentence({ refused: `'${messageRef}'` })}`)
    if (source.message.projectRef !== project.projectRef) throw new Error(`Message '${messageRef}' belongs to another Project — ${recoveryFor('message_read_foreign_project').sentence({ refused: `'${messageRef}'` })}`)
    const { message } = source
    return Object.freeze({ messageRef, projectRef: project.projectRef, sender: message.sender, sequence: message.sequence, occurredAt: message.occurredAt, body: message.body })
  }

  /** Navigation facts for message-body Task refs; unknown refs are omitted. */
  resolveTaskRefs(workspaceId: WorkspaceId, taskRefs: readonly AgentTeamTaskRef[]): AgentTeamResolvedTaskRef[] {
    const numbers = this.taskNumbers(workspaceId)
    const resolved: AgentTeamResolvedTaskRef[] = []
    for (const taskRef of taskRefs) {
      const key = this.uniqueRefKey(this.state.tasks, taskRef, 'task')
      const task = key === undefined ? undefined : this.state.tasks.get(key)
      const project = task === undefined ? undefined : this.state.projects.get(task.projectRef)
      if (task === undefined || this.visibleProject(project)?.workspaceId !== workspaceId) continue
      resolved.push(Object.freeze({ taskRef: task.taskRef, projectRef: task.projectRef, threadRef: task.threadRef, taskNumber: numbers.get(task.taskRef) ?? 0 }))
    }
    return resolved
  }

  view(request: AgentTeamViewRequest, memberId?: AgentTeamMemberId): AgentTeamView {
    const limit = request.limit ?? 20
    const direction = request.direction ?? 'after'
    const cursor = request.cursor ?? 0
    if (direction !== 'after' && direction !== 'before') throw new Error('direction must be after or before')
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('limit must be an integer between 1 and 100')
    if (!Number.isInteger(cursor) || cursor < 0) throw new Error('cursor must be a non-negative integer sequence')
    if (memberId !== undefined) {
      const member = this.requireMember(memberId)
      if (!this.participatesIn(member.memberId, request.workspaceId)) throw new Error('Member cannot view another Workspace')
    }
    const projectRefFilter = request.projectRef === undefined
      ? undefined
      : this.requireActiveProject(request.workspaceId, request.projectRef).projectRef
    if (projectRefFilter !== undefined) {
      if (memberId !== undefined && !this.isProjectMember(projectRefFilter, memberId)) throw new Error(`Agent Member '${memberId}' is not authorized for Project '${request.projectRef}'`)
    }
    let threadRefFilter: AgentTeamThreadRef | undefined
    if (request.threadRef !== undefined) {
      const thread = this.requireThread(request.threadRef)
      threadRefFilter = thread.threadRef
      const projectRef = this.projectRefForThread(thread.threadRef)
      if (projectRef === undefined) throw new Error(`unknown Thread ref '${request.threadRef}'`)
      if (this.state.projects.get(projectRef)?.workspaceId !== request.workspaceId) throw new Error(`Thread '${request.threadRef}' does not belong to Workspace '${request.workspaceId}'`)
      this.assertThreadProjectActive(projectRef)
      if (projectRefFilter !== undefined && projectRef !== projectRefFilter) throw new Error(`Thread '${request.threadRef}' does not belong to Project '${request.projectRef}'`)
      if (memberId !== undefined && !this.isProjectMember(projectRef, memberId)) throw new Error(`Agent Member '${memberId}' is not authorized for Project '${projectRef}'`)
    }
    const projects = [...this.state.projects.values()].filter(project => project.workspaceId === request.workspaceId
      && this.visibleProject(project) !== undefined
      && (memberId === undefined || this.isProjectMember(project.projectRef, memberId)))
    const projectRefs = new Set(projects.map(project => project.projectRef))
    const before = request.cursor ?? this.state.ordered.length + 1
    const matches = (fact: AgentTeamThreadFact): boolean => {
      const threadRef = fact.kind === 'message' ? fact.message.threadRef : fact.activity.threadRef
      const projectRef = this.projectRefForThread(threadRef)
      if (projectRef === undefined || !projectRefs.has(projectRef)) return false
      if (projectRefFilter !== undefined && projectRef !== projectRefFilter) return false
      if (threadRefFilter !== undefined && threadRef !== threadRefFilter) return false
      if (request.topLevelOnly && (fact.kind !== 'message' || !fact.message.topLevel)) return false
      if (request.includeActivities === false && fact.kind === 'activity') return false
      return direction === 'before' ? fact.sequence < before : fact.sequence > cursor
    }
    const selected: AgentTeamThreadFact[] = []
    let hasMore = false
    // A cursor is a sequence bound, but one operation can append two facts
    // under the same sequence (a Task's anchor Message and its promote
    // activity). A page boundary must never split such a run: the next page
    // would address it by the same sequence and silently drop the half left
    // behind. So a full page absorbs the rest of its boundary sequence.
    if (direction === 'before') {
      for (let index = this.state.orderedFacts.length - 1; index >= 0; index -= 1) {
        const fact = this.state.orderedFacts[index]!
        if (!matches(fact)) continue
        if (selected.length < limit) selected.push(fact)
        else {
          hasMore = true
          let run = index
          while (run >= 0) {
            const candidate = this.state.orderedFacts[run]!
            if (!matches(candidate) || candidate.sequence !== fact.sequence) break
            selected.push(candidate)
            run -= 1
          }
          break
        }
      }
      selected.reverse()
    } else {
      for (let index = 0; index < this.state.orderedFacts.length; index += 1) {
        const fact = this.state.orderedFacts[index]!
        if (!matches(fact)) continue
        if (selected.length < limit) selected.push(fact)
        else {
          hasMore = true
          let run = index
          while (run < this.state.orderedFacts.length) {
            const candidate = this.state.orderedFacts[run]!
            if (!matches(candidate) || candidate.sequence !== fact.sequence) break
            selected.push(candidate)
            run += 1
          }
          break
        }
      }
    }
    // What this response's catalog describes. A caller that asked for the
    // catalog wants the whole request scope (the address-book radar). Every
    // other read describes its own facts: the Threads this page's facts
    // belong to plus the Thread it names, resolved by ref through the page's
    // own lookups.
    const catalogThreadRefs = new Set<AgentTeamThreadRef>()
    if (request.includeCatalog === true) {
      for (const thread of this.state.threads.values()) catalogThreadRefs.add(thread.threadRef)
    } else {
      if (threadRefFilter !== undefined) catalogThreadRefs.add(threadRefFilter)
      for (const fact of selected) catalogThreadRefs.add(fact.kind === 'message' ? fact.message.threadRef : fact.activity.threadRef)
    }
    const scopeCache = new Map<AgentTeamThreadRef, boolean>()
    const inScope = (threadRef: AgentTeamThreadRef): boolean => {
      const cached = scopeCache.get(threadRef)
      if (cached !== undefined) return cached
      const projectRef = this.projectRefForThread(threadRef)
      const scoped = projectRef !== undefined && projectRefs.has(projectRef)
        && (projectRefFilter === undefined || projectRef === projectRefFilter)
        && (threadRefFilter === undefined || threadRef === threadRefFilter)
      scopeCache.set(threadRef, scoped)
      return scoped
    }
    const catalogThreads = request.includeCatalog === true
      ? [...this.state.threads.values()].filter(thread => inScope(thread.threadRef))
      : [...catalogThreadRefs].map(threadRef => this.state.threads.get(threadRef)).filter((thread): thread is AgentTeamThread => thread !== undefined && inScope(thread.threadRef))
    const catalogTasks = request.includeCatalog === true
      ? [...this.state.tasks.values()].filter(task => inScope(task.threadRef))
      : catalogThreads.flatMap(thread => thread.taskRef === undefined ? [] : [this.state.tasks.get(thread.taskRef)])
        .filter((task): task is AgentTeamTask => task !== undefined)
    const taskNumbers = this.taskNumbers(request.workspaceId)
    const items = selected.filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'message' }> => fact.kind === 'message').map(fact => {
      const message = fact.message
      const thread = this.requireThread(message.threadRef)
      const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
      const facts = this.state.factsByThread.get(thread.threadRef) ?? []
      return Object.freeze({ message, mentions: fact.mentions, ...(task === undefined ? {} : { task, taskNumber: taskNumbers.get(task.taskRef) ?? 0 }), thread,
        liveClaimOwners: this.liveClaimOwners(task),
        messageCount: this.state.messageCountByThread.get(thread.threadRef) ?? 0,
        lastActivityAt: facts.at(-1)?.occurredAt ?? '' })
    })
    const initialization = this.initialization()
    const nextCursor = selected.length === 0 ? cursor : direction === 'before' ? selected[0]!.sequence : selected.at(-1)!.sequence
    return Object.freeze({
      humanMemberId: initialization.data.humanMemberId,
      workspaces: Object.freeze(memberId === undefined ? [] : this.workspacesOfFrom(this.state, memberId)
        .map(workspaceId => Object.freeze({ workspaceId, default: workspaceId === this.state.members.get(memberId)?.workspaceId }))),
      projects: Object.freeze(projects),
      // Project participation is derived, so this roster is too: every Member
      // that takes part in a visible Project, by explicit enrolment a ledger
      // still carries or by having taken part in one of its Threads. Reading
      // the membership table directly would hide Members that mention rules
      // let you address.
      members: Object.freeze([...projectRefs].flatMap(projectRef => [...this.state.members.keys()]
        .filter(memberId => {
          const state = this.state.members.get(memberId)?.state
          return state !== undefined && state !== 'inactive' && state !== 'archived'
            && this.isProjectMemberFrom(this.state, projectRef, memberId)
        }).sort().map(memberId => Object.freeze({ projectRef, memberId })))),
      owners: Object.freeze([...projectRefs].flatMap(projectRef => this.projectOwnerIds(projectRef)
        .map(memberId => Object.freeze({ projectRef, memberId })))),
      rulesVersion: this.state.rulesVersion,
      tasks: Object.freeze(catalogTasks),
      threads: Object.freeze(catalogThreads),
      taskNumbers: Object.freeze(catalogTasks.map(task => Object.freeze({ taskRef: task.taskRef, taskNumber: taskNumbers.get(task.taskRef) ?? 0 }))),
      items: Object.freeze(items),
      claims: this.claimsForVisibleTasks(catalogTasks),
      activities: Object.freeze(selected.filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'activity' }> => fact.kind === 'activity').map(fact => fact.activity)),
      cursor: nextCursor,
      hasMore,
    })
  }

  status(): AgentTeamStatus {
    const initialization = this.initialization()
    return Object.freeze({ initialized: true, sequence: this.state.ordered.length, operationCount: this.state.ordered.length,
      projectCount: this.state.projects.size, agentMemberCount: this.state.members.size, humanMemberId: initialization.data.humanMemberId,
      rulesVersion: this.state.rulesVersion })
  }

  getProject(projectRef: AgentTeamProjectRef): AgentTeamProject | undefined {
    return this.state.projects.get(projectRef)
  }

  /** Stable identity of this durable ledger: the first record's operation id, replayed from facts like every other index. */
  instanceOperationId(): AgentTeamOperationId | null {
    return this.state.ordered.at(0)?.operationId ?? null
  }

  /** Sequence of the newest durable record (0 when empty): the boundary an as-of read is evaluated through. */
  headSequence(): number {
    return this.state.ordered.at(-1)?.sequence ?? 0
  }

  /** Agent owners of one Project, sorted. The Human owns every Project and is not listed. */
  projectOwnerIds(projectRef: AgentTeamProjectRef): readonly AgentTeamMemberId[] {
    return Object.freeze([...this.state.owners.get(projectRef)?.keys() ?? []].sort())
  }

  /** Active Projects the Agent Member owns, in creation order. */
  ownedProjects(memberId: AgentTeamMemberId): readonly AgentTeamProject[] {
    return Object.freeze([...this.state.projects.values()]
      .filter(project => project.state === 'active' && this.state.owners.get(project.projectRef)?.has(memberId) === true))
  }

  validate(): void {
    this.validateRecords(this.sortedRecords(), repeat => this.bootRepeatedRefs.some(known =>
      known.sequence === repeat.sequence && known.operationId === repeat.operationId && known.ref === repeat.ref))
  }

  repeatedEntityRefs(): readonly AgentTeamRepeatedEntityRef[] {
    return this.bootRepeatedRefs
  }

  validateAtMount(): void {
    const boot = this.bootValidation
    this.bootValidation = undefined
    const head = this.state.ordered.at(-1)
    if (boot !== undefined
      && boot.records === this.state.ordered.length
      && boot.lastSequence === (head?.sequence ?? 0)
      && boot.lastOperationId === (head?.operationId ?? null)) return
    this.validate()
  }

  hasCommitted(requestId: AgentTeamRequestId): boolean {
    return this.state.byRequest.has(requestId)
  }

  /** Return one stored committed operation by id. */
  getOperation(operationId: AgentTeamOperationId): AgentTeamOperation | undefined {
    return this.state.byOperation.get(operationId)
  }

  private withReleasedActivityScopes(
    scopes: AgentTeamChangeScope[],
    tasks: readonly AgentTeamTask[],
    activities: readonly AgentTeamActivity[],
  ): AgentTeamChangeScope[] {
    const projectByTask = new Map(tasks.map(task => [task.taskRef, task.projectRef]))
    for (const activity of activities) {
      scopes.push({ kind: 'thread', threadRef: activity.threadRef })
      const projectRef = projectByTask.get(activity.taskRef)
      if (projectRef !== undefined && !scopes.some(scope => scope.kind === 'project' && scope.projectRef === projectRef)) {
        scopes.push({ kind: 'project', projectRef })
      }
    }
    return scopes
  }

  /** One workspace change scope per Workspace the Member participates in — member-level commits wake every panel that lists it. */
  private memberWorkspaceScopes(memberId: AgentTeamMemberId): AgentTeamChangeScope[] {
    return [...(this.state.participations.get(memberId) ?? [])].map(workspaceId => ({ kind: 'workspace' as const, workspaceId }))
  }

  /**
   * Durable position of the newest shared-projection commit: the version every
   * change waiter outside the presence scope observes. It only moves when a
   * commit has scopes somebody could refetch (`changeScopesOf`), never for
   * private read progress or an audit-only record.
   */
  projectionSequence(): number {
    return this.projectionVersion
  }

  /** Scopes whose projections one committed operation invalidates; undefined wakes every waiter. */
  agentProfiles(): readonly AgentTeamAgentProfile[] {
    return Object.freeze([...this.state.agentProfiles.values()])
  }

  agentProfileRevisionsOf(profileId: AgentTeamProfileId): readonly AgentTeamProfileRevision[] {
    return Object.freeze([...this.state.agentProfileRevisions.values()]
      .filter(revision => revision.profileId === profileId)
      .sort((left, right) => left.version - right.version))
  }

  profileRevisionOf(revisionId: AgentTeamProfileRevisionId): AgentTeamProfileRevision | undefined {
    return this.state.agentProfileRevisions.get(revisionId)
  }

  profileOf(profileId: AgentTeamProfileId): AgentTeamAgentProfile | undefined {
    return this.state.agentProfiles.get(profileId)
  }

  desiredProfileOf(memberId: AgentTeamMemberId): AgentTeamMemberDesiredProfile | undefined {
    return this.state.desiredProfiles.get(memberId)
  }

  changeScopesOf(operation: AgentTeamOperation): readonly AgentTeamChangeScope[] | undefined {
    switch (operation.kind) {
      case 'team/initialized':
        return undefined
      case 'team/project-created':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/project-updated':
        // The rename is visible in the sidebar list and any open Project/Thread header.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'project', projectRef: operation.data.project.projectRef }]
      case 'team/member-added':
      case 'team/member-suspended':
      case 'team/member-resumed':
      case 'team/member-session-restarted':
      case 'team/member-context-cleared':
      case 'team/member-session-renewed':
      case 'team/member-session-rolled-over':
      case 'team/member-session-recycled':
      case 'team/member-binding-recycled':
      case 'team/member-updated':
      case 'team/member-model-target-submitted':
      case 'team/member-tool-selection-submitted':
      case 'team/member-removed':
        return this.memberWorkspaceScopes(operation.data.member.memberId)
      case 'team/member-tool-adopted':
      case 'team/member-tool-selection-replaced':
        return []
      case 'team/member-archived':
        return this.withReleasedActivityScopes(
          this.memberWorkspaceScopes(operation.data.member.memberId),
          operation.data.tasks,
          operation.data.activities,
        )
      case 'team/member-workspace-joined':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/member-session-reset-intent':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }]
      case 'team/member-binding-created':
      case 'team/member-binding-replaced':
      case 'team/member-binding-retired':
      case 'team/member-binding-suspended':
      case 'team/member-binding-resumed':
        return [{ kind: 'workspace', workspaceId: operation.data.binding.workspaceId }]
      case 'team/member-execution-discarded':
        return [{ kind: 'workspace', workspaceId: operation.data.binding.workspaceId }]
      case 'team/member-workspace-left':
        return this.withReleasedActivityScopes(
          [{ kind: 'workspace', workspaceId: operation.data.workspaceId }],
          operation.data.tasks,
          operation.data.activities,
        )
      case 'team/project-member-added':
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'project', projectRef: operation.data.projectRef }]
      case 'team/project-member-removed':
        return this.withReleasedActivityScopes(
          [
            { kind: 'workspace', workspaceId: operation.data.workspaceId },
            { kind: 'project', projectRef: operation.data.projectRef },
          ],
          operation.data.tasks,
          operation.data.activities,
        )
      case 'team/project-archived': {
        const scopes: AgentTeamChangeScope[] = [
          { kind: 'workspace', workspaceId: operation.data.workspaceId },
          { kind: 'project', projectRef: operation.data.project.projectRef },
        ]
        for (const activity of operation.data.activities) scopes.push({ kind: 'thread', threadRef: activity.threadRef })
        return scopes
      }
      case 'team/message-sent':
      case 'team/thread-replied':
        return [{ kind: 'project', projectRef: operation.data.message.projectRef }, { kind: 'thread', threadRef: operation.data.message.threadRef }]
      case 'team/thread-started':
        return [{ kind: 'project', projectRef: operation.data.projectRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/main-message-posted':
        return [{ kind: 'project', projectRef: operation.data.message.projectRef }]
      case 'team/main-stream-read':
        // Private read progress, like a Thread read: nobody else has anything to refetch.
        return []
      case 'team/thread-promoted':
        return [{ kind: 'project', projectRef: operation.data.task.projectRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/claim-created':
      case 'team/claim-done':
      case 'team/claim-released':
      case 'team/task-changed':
      case 'team/task-accountable-changed':
        return [{ kind: 'project', projectRef: operation.data.task.projectRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/thread-attention-changed':
        return [{ kind: 'thread', threadRef: operation.data.thread.threadRef }]
      case 'team/task-whiteboard-changed': {
        const task = this.state.tasks.get(operation.data.taskRef)
        return task === undefined
          ? [{ kind: 'thread', threadRef: operation.data.thread.threadRef }]
          : [{ kind: 'project', projectRef: task.projectRef }, { kind: 'thread', threadRef: operation.data.thread.threadRef }]
      }
      case 'team/main-attention-changed':
        return [{ kind: 'project', projectRef: operation.data.project.projectRef }]
      case 'team/reminder-raised': {
        const task = this.state.tasks.get(operation.data.taskRef)
        return task === undefined ? [] : [{ kind: 'thread', threadRef: task.threadRef }]
      }
      case 'team/thread-read':
        // A read advances only the reader's private watermark; no projection
        // visible to other participants changes, so nobody is woken.
        return []
      case 'team/control-read':
        // Confirming one's own receipt is as private as the receipt: it moves no
        // projection another participant reads, so no waiter has anything to
        // refetch.
        return []
      case 'team/dm-sent':
        // A DM changes no shared projection: delivery is a session-level
        // runtime effect, so no change waiter has anything to refetch.
        return []
      case 'team/rules-version-adopted':
        // Later records validate differently; no projection anybody reads changes.
        return []
      case 'team/member-management-granted':
      case 'team/member-management-revoked': {
        const scopes: AgentTeamChangeScope[] = []
        const involved = operation.kind === 'team/member-management-granted'
          ? [operation.data.grant.managerId, ...operation.data.grant.updateTargets]
          : [operation.data.managerId, ...operation.data.updateTargets]
        for (const memberId of involved) {
          for (const workspaceId of this.state.participations.get(memberId) ?? []) {
            if (!scopes.some(existing => existing.kind === 'workspace' && existing.workspaceId === workspaceId)) scopes.push({ kind: 'workspace', workspaceId })
          }
        }
        return scopes
      }
      case 'team/member-managed-model-updated':
        return this.memberWorkspaceScopes(operation.data.member.memberId)
      case 'team/route-admission-prepared':
      case 'team/route-admission-stopped':
      case 'team/route-migration-committed':
      case 'team/route-request-associated':
      case 'team/route-admission-paused':
      case 'team/route-admission-cancelled':
      case 'team/route-admission-recovered':
      case 'team/route-admission-abandoned':
        // A route fact moves one Member's admission projection and nothing
        // shared: no Message, Activity, Inbox marker or Attention is produced,
        // so the narrow scope is exactly that Member's workspace participation.
        return this.memberWorkspaceScopes(operation.data.attempt.memberId)
      case 'team/project-owner-added':
        // Ownership shows on the Project rows and widens who sees the Project.
        return [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'project', projectRef: operation.data.projectRef }]
      case 'team/project-owner-removed':
        // Removal also appends transfer facts on the Tasks it returns, so an
        // open Thread re-renders its new responsibility line.
        return this.withReleasedActivityScopes(
          [{ kind: 'workspace', workspaceId: operation.data.workspaceId }, { kind: 'project', projectRef: operation.data.projectRef }],
          operation.data.tasks,
          operation.data.transfers,
        )
      case 'team/agent-profile-created':
      case 'team/agent-profile-revised':
      case 'team/member-desired-profile-set':
      case 'team/member-profile-adopted':
      case 'team/task-checkpoint-recorded':
      case 'team/task-attempt-recorded':
      case 'team/task-artifact-recorded':
      case 'team/task-rejection-recorded':
      case 'team/task-manifest-recorded':
        return []
      default:
        return assertUnhandledKind(operation)
    }
  }

  /** Members whose Inbox projection may have changed; the Host notifies only live ones. */
  affectedMembersOf(operation: AgentTeamOperation): readonly AgentTeamMemberId[] {
    if (operation.kind === 'team/member-tool-selection-replaced') return [operation.data.member.memberId]
    const members = new Set<AgentTeamMemberId>()
    const delta = this.attentionDelta(operation)
    if (delta !== undefined) {
      for (const attention of delta.attention.set) members.add(attention.memberId)
      for (const key of delta.attention.removed) members.add(key.memberId)
      for (const marker of delta.directMarkers.added) members.add(marker.memberId)
      for (const marker of delta.directMarkers.removed) members.add(marker.memberId)
      for (const marker of delta.activityMarkers.added) members.add(marker.memberId)
      for (const marker of delta.activityMarkers.removed) members.add(marker.memberId)
      for (const marker of delta.reminderMarkers?.added ?? []) members.add(marker.memberId)
      for (const marker of delta.reminderMarkers?.removed ?? []) members.add(marker.memberId)
      for (const marker of delta.mainMarkers?.added ?? []) members.add(marker.memberId)
      for (const marker of delta.mainMarkers?.removed ?? []) members.add(marker.memberId)
      for (const fact of delta.control?.added ?? []) members.add(fact.memberId)
      for (const fact of delta.control?.removed ?? []) members.add(fact.memberId)
    }
    for (const threadRef of this.touchedThreadRefs(operation)) {
      for (const follower of this.state.attentionByThread.get(threadRef) ?? []) members.add(follower)
    }
    if (operation.kind === 'team/member-workspace-joined' || operation.kind === 'team/member-workspace-left') members.add(operation.data.memberId)
    // Ordinary Main stream sources wake everyone whose Main stream Attention
    // covers that stream, and nobody else: a new Task does not — the others
    // read it off the board. Without this the wake only follows inbox deltas,
    // so an Attention-covered reader's unread grows with no commit ever
    // notifying them. An owner's row is derived rather than stored, so the
    // owner ids join the stored rows here.
    if (operation.kind === 'team/main-message-posted'
      || (operation.kind === 'team/thread-started' && operation.data.task === undefined)
      || operation.kind === 'team/project-owner-added'
      || operation.kind === 'team/project-owner-removed') {
      const sender = operation.actor.kind === 'host' ? undefined : operation.actor.memberId
      const projectRef = operation.kind === 'team/main-message-posted' ? operation.data.message.projectRef : operation.data.projectRef
      for (const memberId of this.mainStreamRecipientsFrom(this.state, projectRef)) {
        if (sender === undefined || memberId !== sender) members.add(memberId)
      }
    }
    if (operation.actor.kind === 'member') members.add(operation.actor.memberId)
    return [...members]
  }

  private touchedThreadRefs(operation: AgentTeamOperation): readonly AgentTeamThreadRef[] {
    switch (operation.kind) {
      case 'team/message-sent':
      case 'team/thread-replied':
        return [operation.data.message.threadRef]
      case 'team/thread-started':
        return [operation.data.anchor.threadRef]
      case 'team/thread-promoted':
        return [operation.data.activity.threadRef]
      case 'team/claim-created':
      case 'team/claim-done':
      case 'team/claim-released':
      case 'team/task-changed':
      case 'team/task-accountable-changed':
      case 'team/task-whiteboard-changed':
      case 'team/thread-attention-changed':
        return [operation.data.thread.threadRef]
      case 'team/main-attention-changed':
        return []
      case 'team/project-member-removed':
      case 'team/project-archived':
      case 'team/member-removed':
      case 'team/member-archived':
      case 'team/member-workspace-left':
        return operation.data.activities.map(activity => activity.threadRef)
      case 'team/initialized':
      case 'team/project-created':
      case 'team/project-updated':
      case 'team/member-added':
      case 'team/member-workspace-joined':
      case 'team/member-suspended':
      case 'team/member-resumed':
      case 'team/member-session-restarted':
      case 'team/member-context-cleared':
      case 'team/member-session-renewed':
      case 'team/member-session-rolled-over':
      case 'team/member-session-recycled':
      case 'team/member-updated':
      case 'team/member-model-target-submitted':
      case 'team/member-tool-selection-submitted':
      case 'team/member-tool-adopted':
      case 'team/member-tool-selection-replaced':
      case 'team/project-member-added':
      case 'team/thread-read':
      case 'team/control-read':
      case 'team/reminder-raised':
      case 'team/main-message-posted':
      case 'team/main-stream-read':
      case 'team/dm-sent':
      case 'team/rules-version-adopted':
      case 'team/route-admission-prepared':
      case 'team/route-admission-stopped':
      case 'team/route-migration-committed':
      case 'team/route-request-associated':
      case 'team/route-admission-paused':
      case 'team/route-admission-cancelled':
      case 'team/route-admission-recovered':
      case 'team/route-admission-abandoned':
      case 'team/project-owner-added':
      case 'team/project-owner-removed':
      case 'team/member-session-reset-intent':
      case 'team/member-binding-created':
      case 'team/member-binding-replaced':
      case 'team/member-binding-retired':
      case 'team/member-execution-discarded':
      case 'team/member-binding-recycled':
      case 'team/member-binding-suspended':
      case 'team/member-binding-resumed':
      case 'team/member-management-granted':
      case 'team/member-management-revoked':
      case 'team/member-managed-model-updated':
      case 'team/agent-profile-created':
      case 'team/agent-profile-revised':
      case 'team/member-desired-profile-set':
      case 'team/member-profile-adopted':
      case 'team/task-checkpoint-recorded':
      case 'team/task-attempt-recorded':
      case 'team/task-artifact-recorded':
      case 'team/task-rejection-recorded':
      case 'team/task-manifest-recorded':
        return []
      default:
        return assertUnhandledKind(operation)
    }
  }

  private replay(): void {
    const records = this.sortedRecords()
    const repeated: AgentTeamRepeatedEntityRef[] = []
    this.validateRecords(records, repeat => {
      repeated.push(repeat)
      return true
    })
    this.bootRepeatedRefs = Object.freeze(repeated)
    for (const [, operation] of records) this.applyAndAdvanceProjectionVersion(operation)
  }

  private validateRecords(records: readonly [AgentTeamOperationId, AgentTeamOperation][],
    acceptRepeatedRef: (repeat: AgentTeamRepeatedEntityRef) => boolean): void {
    const projection = emptyProjection()
    const operationIds = new Set<AgentTeamOperationId>()
    const requestIds = new Set<AgentTeamRequestId>()
    const refs = new Set<string>()
    let previous: AgentTeamOperationId | null = null
    for (const [index, [key, operation]] of records.entries()) {
      const sequence = index + 1
      if (key !== operation.operationId) throw new Error(`agent-team operation key '${key}' differs from record id '${operation.operationId}'`)
      if (operation.sequence !== sequence) throw new Error(`agent-team ledger expected sequence ${sequence}, found ${operation.sequence}`)
      if (operation.previousOperationId !== previous) throw new Error(`agent-team operation ${sequence} has a broken previous-operation link`)
      if (operationIds.has(operation.operationId)) throw new Error(`agent-team ledger repeats operation id '${operation.operationId}'`)
      if (requestIds.has(operation.requestId)) throw new Error(`agent-team ledger repeats request id '${operation.requestId}'`)
      this.repeatedRefSink = ref => acceptRepeatedRef(Object.freeze({ ref, sequence, operationId: operation.operationId }))
      if (sequence === 1) this.assertInitializationRecord(operation)
      else {
        this.validateOperation(operation, projection, refs)
        // Recipient-private receipts are validated against the projection as it
        // stood before their own operation, so a later state can never justify
        // a receipt the operation did not derive. The set the operation had to
        // write is re-derived here, once, for every kind that can carry one —
        // by the same walk the write path ran.
        const delta = this.attentionDelta(operation)
        if (delta !== undefined) {
          const expected = this.controlReceiptsFor(projection, operation)
          if (expected.length > 0) {
            if (delta.control === undefined || !isDeepStrictEqual(delta.control.added, expected)) {
              throw new Error('invalid control receipts for this operation')
            }
          } else if (delta.control !== undefined && delta.control.added.length > 0) {
            throw new Error('control receipts need a control fact to record')
          }
          this.validateControlDelta(delta, projection, operation, this.activitiesOfOperation(operation))
        }
      }
      this.applyTo(projection, operation)
      operationIds.add(operation.operationId)
      requestIds.add(operation.requestId)
      previous = operation.operationId
    }
    this.repeatedRefSink = undefined
  }

  private validateOperation(operation: AgentTeamOperation, projection: Projection, refs: Set<string>): void {
    const human = projection.ordered[0]
    if (human === undefined || human.kind !== 'team/initialized') throw new Error('agent-team ledger has no Human Member')
    const humanMemberId = human.data.humanMemberId
    const assertHuman = (): void => {
      // memberId is the durable Human authority; the handle is display-only
      // and may carry a configured name (old records carry the historic
      // literal), so replay never judges it here.
      if (operation.actor.kind !== 'human' || actorMemberId() !== humanMemberId) {
        throw new Error(`agent-team operation ${operation.sequence} has invalid Human authority`)
      }
    }
    const actorMemberId = (): AgentTeamMemberId => {
      if (operation.actor.kind === 'host') throw new Error(`agent-team operation ${operation.sequence} has no Member actor`)
      return operation.actor.memberId
    }
    const assertMember = (): AgentTeamAgentMember => {
      if (operation.actor.kind !== 'member') throw new Error(`agent-team operation ${operation.sequence} requires Member authority`)
      const member = projection.members.get(actorMemberId())
      if (member === undefined || member.state !== 'enabled' || member.handle !== operation.actor.handle) {
        throw new Error(`agent-team operation ${operation.sequence} has invalid Member authority`)
      }
      return member
    }
    if (operation.kind === 'team/initialized') throw new Error('agent-team initialization must be first')
    if (REPLACED_AT_V2_KINDS.includes(operation.kind) && projection.rulesVersion >= 2) {
      throw new Error(`agent-team operation ${operation.sequence} (${operation.kind}) is not written under rules version ${projection.rulesVersion}`)
    }
    if (V2_ONLY_KINDS.includes(operation.kind) && projection.rulesVersion < 2) {
      throw new Error(`agent-team operation ${operation.sequence} (${operation.kind}) needs rules version 2; its segment runs version ${projection.rulesVersion}`)
    }
    if (operation.kind === 'team/project-created') {
      assertHuman()
      const { project, memberIds } = operation.data
      if (projection.projects.has(project.projectRef) || project.createdAtSequence !== operation.sequence || project.workspaceId !== operation.data.workspaceId) throw new Error('invalid Project creation')
      this.addRef(refs, project.projectRef)
      const unique = new Set(memberIds)
      if (unique.size !== memberIds.length) throw new Error('invalid initial Project members')
      for (const memberId of memberIds) {
        const member = projection.members.get(memberId)
        if (member === undefined || !this.participatesInFrom(projection, member.memberId, project.workspaceId) || member.state !== 'enabled') throw new Error('invalid initial Project Member')
      }
      return
    }
    if (operation.kind === 'team/member-added') {
      assertHuman()
      const { member, projectRefs, initialProfile } = operation.data
      const creation = member.toolSelection
      if (projection.members.has(member.memberId) || new Set(projectRefs).size !== projectRefs.length
        || (creation !== undefined && (creation.authority !== 'unified' || creation.version !== 1
          || creation.legacyGrants.length !== 0
          || creation.grants.some(grant => grant.sourceIdentity.kind !== 'baseline')))) throw new Error('invalid Member creation')
      if (initialProfile !== undefined) {
        const personalProfileId = `profile:${member.memberId}`
        const { profile, revision, desired } = initialProfile
        if (profile.profileId !== personalProfileId || revision.profileId !== personalProfileId
          || profile.headRevisionId !== revision.revisionId || profile.headVersion !== 1 || profile.name !== revision.name
          || revision.version !== 1 || desired.version !== 1
          || desired.memberId !== member.memberId || desired.revisionId !== revision.revisionId
          || revision.origin.kind !== 'member-local' || revision.origin.memberId !== member.memberId
          || Object.keys(revision.origin.diff).length !== 0
          || projection.agentProfiles.has(profile.profileId)
          || projection.agentProfileRevisions.has(revision.revisionId)
          || projection.desiredProfiles.has(desired.memberId)) throw new Error('invalid initial Member Profile')
        const source = projection.agentProfileRevisions.get(revision.origin.sourceRevisionId)
        if (source === undefined || source.profileId.startsWith('profile:member:')
          || !isDeepStrictEqual(revision.config, source.config)) throw new Error('invalid initial Member Profile source')
      }
      this.addRef(refs, member.memberId)
      for (const projectRef of projectRefs) {
        const project = projection.projects.get(projectRef)
        if (project === undefined || project.workspaceId !== member.workspaceId) throw new Error('invalid initial Member Project')
      }
      return
    }
    if (operation.kind === 'team/member-suspended' || operation.kind === 'team/member-resumed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      const expected = operation.kind === 'team/member-suspended' ? 'enabled' : 'suspended'
      const next = operation.kind === 'team/member-suspended' ? 'suspended' : 'enabled'
      if (prior === undefined || prior.state !== expected || operation.data.member.state !== next || !this.sameMemberIdentity(projection, prior, operation.data.member, operation.sequence)) throw new Error('invalid Member lifecycle transition')
      return
    }
    if (operation.kind === 'team/member-session-restarted') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      // The restart records the unchanged Member: same identity, still enabled.
      if (prior === undefined || prior.state !== 'enabled' || !this.sameMemberIdentity(projection, prior, operation.data.member, operation.sequence)) throw new Error('invalid Member restart')
      return
    }
    if (operation.kind === 'team/member-context-cleared') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state !== 'enabled' || !this.sameMemberIdentity(projection, prior, operation.data.member, operation.sequence)) throw new Error('invalid Member context clear')
      return
    }
    if (operation.kind === 'team/member-session-renewed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      // The renewal moves exactly the sessionId: the prior Member must be
      // enabled on the recorded previous Session, and every other fact must
      // carry over unchanged.
      if (prior === undefined || prior.state !== 'enabled'
        || (this.priorSessionOf(projection, prior, operation.sequence) ?? operation.data.previousSessionId) !== operation.data.previousSessionId
        || operation.data.member.sessionId === operation.data.previousSessionId
        || !this.sameMemberFacts(prior, operation.data.member)) throw new Error('invalid Member session renewal')
      return
    }
    if (operation.kind === 'team/project-owner-added' || operation.kind === 'team/project-owner-removed') {
      assertHuman()
      const problem = this.projectOwnerChangeProblem(projection, operation.kind, operation.data)
      if (problem !== undefined) throw new Error(`agent-team operation ${operation.sequence}: ${problem}`)
      const { activity } = operation.data
      if (activity.projectRef !== operation.data.projectRef || activity.memberId !== operation.data.memberId
        || activity.kind !== (operation.kind === 'team/project-owner-added' ? 'owner-added' : 'owner-removed')
        || activity.actor !== actorMemberId() || activity.sequence !== operation.sequence || activity.occurredAt !== operation.occurredAt) {
        throw new Error('invalid Project owner activity')
      }
      this.addRef(refs, activity.activityRef)
      const returned = operation.kind === 'team/project-owner-removed'
        ? this.accountabilityReturnsFrom(projection, operation.data.memberId, operation.sequence, new Set([operation.data.projectRef]))
        : { transfers: [], tasks: [], threads: [], markers: [] }
      const ownerInbox = this.ownerActivityInboxDelta(activity)
      // The grant writes a row only for a Member not already following the
      // stream. A ledger written by a build that overwrote unconditionally
      // replays as the row it actually stored, so both shapes stay valid.
      const alreadyFollowing = operation.kind === 'team/project-owner-added'
        && this.mainAttentionForFrom(projection, operation.data.memberId, operation.data.projectRef) !== undefined
      const grantedMainAttention = operation.kind === 'team/project-owner-added' && !alreadyFollowing
        ? [this.startMainAttention(operation.data.memberId, operation.data.projectRef, operation.sequence, 'project-owner')] : []
      const expectedInbox = this.inboxDelta([], [], [], [], returned.markers, [], ownerInbox.mainMarkers?.added ?? [], [], [], [], grantedMainAttention)
      const transfers = operation.kind === 'team/project-owner-removed' ? operation.data.transfers : []
      if (!this.sameInboxDelta(operation.data.inbox, expectedInbox, transfers)) throw new Error('invalid Project owner inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], transfers, [], [activity])
      if (operation.kind === 'team/project-owner-removed') {
        this.validateAccountabilityReturns(operation.data, returned, projection, refs)
      }
      return
    }
    if (operation.kind === 'team/rules-version-adopted') {
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid rules version authority')
      const { version } = operation.data
      if (version <= projection.rulesVersion) throw new Error(`agent-team operation ${operation.sequence} adopts rules version ${version} after version ${projection.rulesVersion}`)
      if (version > this.rulesVersion) {
        throw new Error(`agent-team ledger adopted rules version ${version}, but this build implements up to ${this.rulesVersion}; open it with a newer release`)
      }
      return
    }
    if (operation.kind === 'team/member-session-recycled') {
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member session recycling authority')
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state !== 'enabled'
        || (this.priorSessionOf(projection, prior, operation.sequence) ?? operation.data.previousSessionId) !== operation.data.previousSessionId
        || operation.data.member.sessionId !== operation.data.newSessionId
        || operation.data.member.sessionId === operation.data.previousSessionId
        || !this.sameMemberFacts(prior, operation.data.member)) throw new Error('invalid Member session recycling')
      return
    }
    if (operation.kind === 'team/member-session-rolled-over') {
      // The rollover's actor is the calling Member itself: self-scoped, and the transition moves only the Session.
      const actorMember = assertMember()
      const prior = projection.members.get(operation.data.member.memberId)
      if (actorMember.memberId !== operation.data.member.memberId) throw new Error('rolled-over Member must match its actor')
      if (prior === undefined || prior.state !== 'enabled'
        || (this.priorSessionOf(projection, prior, operation.sequence) ?? operation.data.previousSessionId) !== operation.data.previousSessionId
        || operation.data.member.sessionId !== operation.data.newSessionId
        || operation.data.member.sessionId === operation.data.previousSessionId
        || !this.sameMemberFacts(prior, operation.data.member)) throw new Error('invalid Member session rollover')
      if (operation.data.sourceSessionId !== undefined && operation.data.sourceThroughSeq === undefined) throw new Error('rolled-over checkpoint seed requires a through sequence')
      if (operation.data.sourceThroughSeq !== undefined && operation.data.sourceSessionId === undefined) throw new Error('rolled-over through sequence requires a source Session')
      if ((operation.data.checkpointRef !== undefined) !== (operation.data.sourceSessionId !== undefined)) throw new Error('rolled-over checkpoint fields must appear together')
      return
    }
    if (operation.kind === 'team/project-updated') {
      assertHuman()
      const prior = projection.projects.get(operation.data.project.projectRef)
      if (prior === undefined || prior.workspaceId !== operation.data.workspaceId
        || operation.data.project.workspaceId !== prior.workspaceId || operation.data.project.createdAtSequence !== prior.createdAtSequence
        || operation.data.project.state !== prior.state) {
        throw new Error('invalid Project update')
      }
      return
    }
    if (operation.kind === 'team/member-updated') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      // Unified tool authority: a replayed update that still moves tools is corrupt.
      if (prior !== undefined && operation.data.member.toolSelection?.authority === 'unified'
        && !isDeepStrictEqual(operation.data.member.capabilities?.tools ?? undefined, prior.capabilities?.tools ?? undefined)) {
        throw new Error('invalid Member update: tools moved through the unified authority')
      }
      const priorSession = prior === undefined ? undefined : this.projectionSessionOf(projection, prior)
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived' || operation.data.member.state !== prior.state
        || (priorSession !== undefined && operation.data.member.sessionId !== priorSession) || operation.data.member.workspaceId !== prior.workspaceId
        || operation.data.member.presetId !== prior.presetId
        || operation.data.member.privateMemoryPath !== prior.privateMemoryPath
        || !isDeepStrictEqual(operation.data.member.toolSelection, prior.toolSelection)) throw new Error('invalid Member update')
      // The renamed handle must stay unique among the live Members sharing any Workspace participation.
      const normalized = operation.data.member.handle.normalize('NFKC').trim().toLowerCase()
      for (const other of projection.members.values()) {
        if (other.memberId !== prior.memberId && other.state !== 'inactive' && this.participationOverlapFrom(projection, other.memberId, prior.memberId)
          && other.handle.normalize('NFKC').trim().toLowerCase() === normalized) throw new Error('invalid Member update handle')
      }
      if (normalized === this.humanHandle.normalize('NFKC').trim().toLowerCase()) throw new Error('invalid Member update handle')
      return
    }
    if (operation.kind === 'team/member-tool-adopted') {
      assertHuman()
      const prior = projection.members.get(operation.data.adoption.memberId)
      const selection = operation.data.member.toolSelection
      const adoption = operation.data.adoption
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived' || selection === undefined
        || selection.authority !== 'unified' || adoption.memberId !== prior.memberId || adoption.requestId !== operation.requestId
        || adoption.expectedSelectionVersion !== (prior.toolSelection?.version ?? 0)
        || selection.version !== adoption.expectedSelectionVersion + 1
        || !isDeepStrictEqual(operation.data.allowSnapshot, prior.capabilities?.tools?.allow ?? [])
        || (adoption.allowSnapshot !== undefined
          && !isDeepStrictEqual(operation.data.allowSnapshot, adoption.allowSnapshot))) {
        throw new Error('invalid tool adoption acceptance')
      }
      const { toolSelection: _previous, ...previousFacts } = prior
      // The storage snapshot's Session and brand are not facts of the projection it was written from.
      const { toolSelection: _next, ...nextFacts } = projectMember(operation.data.member)
      if (!isDeepStrictEqual(previousFacts, nextFacts)) throw new Error('invalid tool adoption fields')
      if (adoption.baseline.outcome === 'refused' && adoption.baseline.reason !== 'baseline-unresolved') throw new Error('invalid tool adoption fields')
      // Resolved grants and adopted intent together must be exactly the two collections, and every
      // unified grant carries a proven source identity — legacy intent never binds.
      if (!isDeepStrictEqual(selection.grants, adoption.grants) || !isDeepStrictEqual(selection.legacyGrants, adoption.legacyGrants)) {
        throw new Error('invalid tool adoption fields')
      }
      const refs = new Set<AgentTeamToolGrantRef>()
      for (const grant of [...selection.grants, ...selection.legacyGrants]) {
        if (refs.has(grant.grantRef)) throw new Error('invalid tool adoption fields')
        refs.add(grant.grantRef)
      }
      const names = new Set([...selection.grants, ...selection.legacyGrants].map(grant => grant.name))
      if (names.size !== selection.grants.length + selection.legacyGrants.length) throw new Error('invalid tool adoption fields')
      return
    }
    if (operation.kind === 'team/member-tool-selection-replaced') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      const selection = operation.data.member.toolSelection
      const submission = operation.data.submission
      // The version fence and the two collections' shape are the durable
      // contract; the resolution itself belongs to the Host that produced it.
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived'
        || prior.toolSelection?.authority !== 'unified' || selection?.authority !== 'unified'
        || submission.memberId !== prior.memberId || submission.requestId !== operation.requestId
        || submission.expectedSelectionVersion !== prior.toolSelection.version
        || selection.version !== prior.toolSelection.version + 1
        || selection.grants.some(grant => grant.sourceIdentity === undefined)
        || (submission.intent.kind === 'restore-baseline-defaults' && selection.legacyGrants.length !== 0)) {
        throw new Error('invalid unified tool selection replacement')
      }
      // Both sides are compared as the projected view: the storage snapshot's Session and brand are not facts.
      const { toolSelection: _previousUnified, ...previousUnifiedFacts } = prior
      const { toolSelection: _nextUnified, ...nextUnifiedFacts } = projectMember(operation.data.member)
      if (!isDeepStrictEqual(previousUnifiedFacts, nextUnifiedFacts)) throw new Error('invalid unified tool selection fields')
      const seen = new Set<AgentTeamToolGrantRef>()
      const names = new Set<string>()
      const carried = [...prior.toolSelection.grants, ...prior.toolSelection.legacyGrants]
      for (const grant of [...selection.grants, ...selection.legacyGrants]) {
        if (seen.has(grant.grantRef) || names.has(grant.name) || grant.name.trim() === '') {
          throw new Error('invalid unified tool selection fields')
        }
        seen.add(grant.grantRef)
        names.add(grant.name)
        const original = carried.find(value => value.grantRef === grant.grantRef)
        if (original !== undefined) {
          if (!isDeepStrictEqual(original, grant)) throw new Error('invalid retained unified tool grant')
          continue
        }
        // A newly minted grant is a fresh unique ref: the ledger registry must not already own it.
        this.addRef(refs, grant.grantRef)
      }
      return
    }
    if (operation.kind === 'team/member-tool-selection-submitted') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      const selection = operation.data.member.toolSelection
      const submission = operation.data.submission
      if (prior === undefined || prior.state === 'inactive' || prior.state === 'archived' || selection === undefined
        || submission.memberId !== prior.memberId || submission.requestId !== operation.requestId
        || submission.expectedSelectionVersion !== (prior.toolSelection?.version ?? 0)
        || selection.version !== submission.expectedSelectionVersion + 1) throw new Error('invalid tool selection acceptance')
      const { toolSelection: _previous, ...previousFacts } = prior
      const { toolSelection: _next, ...nextFacts } = projectMember(operation.data.member)
      if (!isDeepStrictEqual(previousFacts, nextFacts) || selection.grants.length !== submission.selected.length
        || new Set(selection.grants.map(grant => grant.name)).size !== selection.grants.length
        || new Set(selection.grants.map(grant => grant.grantRef)).size !== selection.grants.length) throw new Error('invalid tool selection fields')
      for (const [index, choice] of submission.selected.entries()) {
        const grant = selection.grants[index]!
        if (choice.kind === 'retain') {
          const original = prior.toolSelection?.grants.find(value => value.grantRef === choice.grantRef)
          if (original === undefined || !isDeepStrictEqual(original, grant)) throw new Error('invalid retained tool grant')
        } else {
          this.addRef(refs, grant.grantRef)
        }
      }
      return
    }
    if (operation.kind === 'team/member-model-target-submitted') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      const priorSession = prior === undefined ? undefined : this.projectionSessionOf(projection, prior)
      if (prior === undefined || operation.data.member.state !== prior.state
        || (priorSession !== undefined && operation.data.member.sessionId !== priorSession) || operation.data.member.workspaceId !== prior.workspaceId
        || operation.data.member.handle !== prior.handle || operation.data.member.description !== prior.description
        || operation.data.member.presetId !== prior.presetId
        || operation.data.member.privateMemoryPath !== prior.privateMemoryPath
        || !isDeepStrictEqual(operation.data.member.toolSelection, prior.toolSelection)) throw new Error('invalid model target submission')
      // The acceptance moves only the model overlay, and the recorded version
      // must be exactly the next one this Member's target sequence produced.
      if (!isDeepStrictEqual(modelTargetOf(operation.data.member), operation.data.model)) throw new Error('invalid model target submission')
      if (operation.data.targetVersion !== (projection.modelTargetVersions.get(operation.data.member.memberId) ?? 0) + 1) throw new Error('invalid model target version')
      return
    }
    if (operation.kind === 'team/member-management-granted') {
      assertHuman()
      const grant = operation.data.grant
      const manager = projection.members.get(grant.managerId)
      if (manager === undefined || manager.state !== 'enabled' || projection.managementGrants.has(grant.grantRef)) throw new Error('invalid management grant')
      if (grant.updateTargets.length === 0 || grant.updateFields.length === 0
        || new Set(grant.updateTargets).size !== grant.updateTargets.length
        || new Set(grant.updateFields).size !== grant.updateFields.length) throw new Error('invalid management grant scope')
      for (const field of grant.updateFields) if (field !== 'model' && field !== 'reasoningEffort') throw new Error('invalid management grant field')
      for (const targetId of grant.updateTargets) {
        const target = projection.members.get(targetId)
        if (target === undefined || target.state !== 'enabled' || targetId === grant.managerId || targetId === humanMemberId) throw new Error('invalid management grant target')
      }
      return
    }
    if (operation.kind === 'team/member-management-revoked') {
      assertHuman()
      const revoked = projection.managementGrants.get(operation.data.grantRef)
      if (revoked === undefined || revoked.managerId !== operation.data.managerId
        || !isDeepStrictEqual([...revoked.updateTargets].sort(), [...operation.data.updateTargets].sort())) {
        throw new Error('management revocation names no active grant')
      }
      return
    }
    if (operation.kind === 'team/member-managed-model-updated') {
      const manager = assertMember()
      const { member, intent } = operation.data
      if (operation.data.managerId !== manager.memberId) throw new Error('invalid managed update manager')
      const prior = projection.members.get(member.memberId)
      if (prior === undefined || member.memberId === manager.memberId || member.memberId === humanMemberId) throw new Error('invalid managed update target')
      // The session leg reads the projection's own record of the Member's Session.
      const priorSession = this.projectionSessionOf(projection, prior)
      if (member.state !== prior.state || (priorSession !== undefined && member.sessionId !== priorSession) || member.workspaceId !== prior.workspaceId
        || member.handle !== prior.handle || member.description !== prior.description
        || member.presetId !== prior.presetId || member.privateMemoryPath !== prior.privateMemoryPath
        || !isDeepStrictEqual(member.toolSelection, prior.toolSelection)) throw new Error('invalid managed update acceptance')
      const priorTargetForFields = modelTargetOf(prior)
      const spent = managementFieldsOf(intent.patch, priorTargetForFields)
      if (operation.data.grantRefs.length === 0) throw new Error('managed update spent no grant')
      for (const grantRef of operation.data.grantRefs) {
        const grant = projection.managementGrants.get(grantRef)
        if (grant === undefined || grant.managerId !== manager.memberId || !grant.updateTargets.includes(member.memberId)
          || !spent.every(field => grant.updateFields.includes(field))) throw new Error('managed update lacks an active grant')
      }
      if (operation.data.targetVersion !== (projection.modelTargetVersions.get(member.memberId) ?? 0) + 1) throw new Error('invalid managed update version')
      const priorTarget = modelTargetOf(prior)
      const accepted = modelTargetOf(member)
      if (intent.patch.kind === 'clear') {
        if (accepted !== null) throw new Error('invalid managed update acceptance')
      } else if (accepted === null) {
        throw new Error('invalid managed update acceptance')
      } else if (intent.patch.provider !== undefined) {
        if (accepted.provider !== intent.patch.provider || accepted.model !== intent.patch.model) throw new Error('invalid managed update acceptance')
        const sameRoute = priorTarget !== null && priorTarget.provider === intent.patch.provider && priorTarget.model === intent.patch.model
        const expectedEffort = intent.patch.reasoningEffort !== undefined ? intent.patch.reasoningEffort : (sameRoute ? priorTarget.reasoningEffort : undefined)
        if (accepted.reasoningEffort !== expectedEffort) throw new Error('invalid managed update effort')
      } else {
        if (priorTarget !== null && (accepted.provider !== priorTarget.provider || accepted.model !== priorTarget.model)) throw new Error('invalid managed update route')
        if (accepted.reasoningEffort !== intent.patch.reasoningEffort) throw new Error('invalid managed update effort')
      }
      return
    }
    if (operation.kind === 'team/project-member-added') {
      assertHuman()
      const project = projection.projects.get(operation.data.projectRef)
      const member = projection.members.get(operation.data.memberId)
      if (project === undefined || member === undefined || !this.participatesInFrom(projection, member.memberId, project.workspaceId) || operation.data.workspaceId !== project.workspaceId || projection.memberships.get(project.projectRef)?.has(member.memberId)) throw new Error('invalid Project membership')
      return
    }
    if (operation.kind === 'team/project-member-removed') {
      assertHuman()
      const project = projection.projects.get(operation.data.projectRef)
      const member = projection.members.get(operation.data.memberId)
      if (project === undefined || member === undefined || operation.data.workspaceId !== project.workspaceId
        || !this.participatesInFrom(projection, member.memberId, project.workspaceId) || !projection.memberships.get(project.projectRef)?.has(member.memberId)) throw new Error('invalid Project membership removal')
      const threadRefs = new Set([...projection.threads.keys()].filter(threadRef => this.projectRefForThreadFrom(projection, threadRef) === project.projectRef))
      this.validateReleaseCleanup(operation.data, projection, member.memberId, threadRefs, operation.sequence, refs, new Set([project.projectRef]))
      return
    }
    if (operation.kind === 'team/member-workspace-joined') {
      assertHuman()
      const member = projection.members.get(operation.data.memberId)
      if (member === undefined || member.state === 'inactive' || member.state === 'archived'
        || this.participatesInFrom(projection, member.memberId, operation.data.workspaceId)) throw new Error('invalid Workspace join')
      this.assertHandleAvailableFrom(projection, operation.data.workspaceId, member.handle)
      return
    }
    if (operation.kind === 'team/member-workspace-left') {
      assertHuman()
      const member = projection.members.get(operation.data.memberId)
      if (member === undefined || member.state === 'inactive' || member.state === 'archived'
        || operation.data.workspaceId === member.workspaceId
        || !this.participatesInFrom(projection, member.memberId, operation.data.workspaceId)) throw new Error('invalid Workspace leave')
      const threadRefs = this.workspaceThreadRefsFrom(projection, operation.data.workspaceId)
      this.validateReleaseCleanup(operation.data, projection, member.memberId, threadRefs, operation.sequence, refs, this.workspaceProjectRefsFrom(projection, operation.data.workspaceId))
      return
    }
    if (operation.kind === 'team/project-archived') {
      assertHuman()
      const prior = projection.projects.get(operation.data.project.projectRef)
      if (prior === undefined || prior.state !== 'active' || operation.data.project.state !== 'archived'
        || operation.data.project.workspaceId !== prior.workspaceId || operation.data.workspaceId !== prior.workspaceId
        || operation.data.project.name !== prior.name || operation.data.project.description !== prior.description
        || operation.data.project.createdAtSequence !== prior.createdAtSequence) throw new Error('invalid Project archival')
      const threadRefs = new Set([...projection.threads.keys()].filter(threadRef => this.projectRefForThreadFrom(projection, threadRef) === prior.projectRef))
      this.validateReleaseCleanup(operation.data, projection, undefined, threadRefs, operation.sequence, refs, new Set([prior.projectRef]))
      return
    }
    if (operation.kind === 'team/member-removed') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || prior.state === 'inactive' || operation.data.member.state !== 'inactive' || !this.sameMemberIdentity(projection, prior, operation.data.member, operation.sequence)) throw new Error('invalid Member removal')
      const threadRefs = new Set(projection.threads.keys())
      this.validateReleaseCleanup(operation.data, projection, prior.memberId, threadRefs, operation.sequence, refs, undefined)
      return
    }
    if (operation.kind === 'team/member-archived') {
      assertHuman()
      const prior = projection.members.get(operation.data.member.memberId)
      if (prior === undefined || (prior.state !== 'enabled' && prior.state !== 'suspended') || operation.data.member.state !== 'archived' || !this.sameMemberIdentity(projection, prior, operation.data.member, operation.sequence)) throw new Error('invalid Member archival')
      const threadRefs = new Set(projection.threads.keys())
      this.validateReleaseCleanup(operation.data, projection, prior.memberId, threadRefs, operation.sequence, refs, undefined)
      return
    }
    if (operation.kind === 'team/thread-attention-changed') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      if (operation.actor.kind === 'host' || operation.data.memberId !== operation.actor.memberId) throw new Error('Attention operation has wrong actor')
      const thread = projection.threads.get(operation.data.thread.threadRef)
      const task = operation.data.task
      const currentTask = thread?.taskRef === undefined ? undefined : projection.tasks.get(thread.taskRef)
      const projectRef = thread === undefined ? undefined : this.projectRefForThreadFrom(projection, thread.threadRef)
      if (thread === undefined || projectRef === undefined || !this.sameThread(thread, operation.data.thread)
        || (task === undefined ? currentTask !== undefined : currentTask === undefined || !this.sameTask(currentTask, task) || thread.taskRef !== task.taskRef)
        || (actor !== undefined && !this.participatesInProjectWorkspaceFrom(projection, projectRef, actor.memberId))) throw new Error('invalid Attention operation')
      const current = this.attentionForFrom(projection, operation.data.memberId, thread.threadRef)
      if ((operation.data.action === 'follow' && (task?.resolution === 'closed' || current !== undefined))
        || (operation.data.action === 'unfollow' && (current === undefined || (task !== undefined && this.hasActiveClaimFrom(projection, operation.data.memberId, task.taskRef))))) {
        throw new Error('invalid Attention transition')
      }
      const expected = operation.data.action === 'follow'
        ? this.inboxDelta([this.followAttentionFrom(projection, operation.data.memberId, thread.threadRef, 'self')])
        : this.inboxDelta([], [{ memberId: operation.data.memberId, threadRef: thread.threadRef }], [], this.frozenMarkerSnapshot(projection, operation.data.memberId, thread.threadRef))
      if (!isDeepStrictEqual(operation.data.inbox, expected)) throw new Error('invalid Attention projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/main-attention-changed') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      if (operation.actor.kind === 'host' || operation.data.memberId !== operation.actor.memberId) throw new Error('Main stream Attention operation has wrong actor')
      const project = projection.projects.get(operation.data.project.projectRef)
      if (project === undefined || project.workspaceId !== operation.data.project.workspaceId || project.name !== operation.data.project.name
        || project.state !== operation.data.project.state
        || (actor !== undefined && !this.participatesInProjectWorkspaceFrom(projection, project.projectRef, actor.memberId))) {
        throw new Error('invalid Main stream Attention operation')
      }
      const current = this.mainAttentionForFrom(projection, operation.data.memberId, project.projectRef)
      if ((operation.data.action === 'follow' && current !== undefined)
        || (operation.data.action === 'unfollow' && current === undefined)) throw new Error('invalid Main stream Attention transition')
      // The Human's row is derived from owning the Project, so it can never end
      // and an unfollow naming it is a shape this build refuses to write. A
      // ledger holding one from an earlier build replays as the no-op it was,
      // because the derived row still stands and the delta removed nothing.
      if (operation.data.action === 'unfollow' && operation.data.memberId === AGENT_TEAM_HUMAN_MEMBER_ID
        && (operation.data.inbox.mainAttention?.removed.length ?? 0) > 0) throw new Error('invalid Main stream Attention projection')
      const stored = projection.mainAttention.get(mainAttentionKey(operation.data.memberId, project.projectRef))
      const expected = operation.data.action === 'follow'
        ? this.inboxDelta([], [], [], [], [], [], [], [], [], [], [this.startMainAttention(operation.data.memberId, project.projectRef, (this.mainSourcesFrom(projection, project.projectRef).at(-1)?.sequence ?? 0) + 1, 'self')], [])
        : this.inboxDelta([], [], [], [], [], [], [], [], [], [], [], stored === undefined ? [] : [{ memberId: operation.data.memberId, projectRef: project.projectRef }])
      if (!isDeepStrictEqual(operation.data.inbox, expected)) throw new Error('invalid Main stream Attention projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/thread-read') {
      if (operation.actor.kind === 'member') assertMember(); else assertHuman()
      const data = operation.data
      if (operation.actor.kind === 'host' || data.memberId !== operation.actor.memberId) throw new Error('Thread read has wrong actor')
      const target = threadReadTargetOf(data)
      if (isThreadReadSnapshot(data)) this.validateLegacyThreadReadSnapshot(data, projection, target)
      else this.validateThreadReadReceipt(data, projection, target)
      this.validateInboxDelta(data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/control-read') {
      // Only an enabled Member reads its own receipts, and the record may name
      // no other Member: the Human has no receipt and no Agent reads another's.
      assertMember()
      const data = operation.data
      if (data.memberId !== actorMemberId()) throw new Error('control read has wrong actor')
      const addressed = this.controlFactsAddressedFrom(projection, data.memberId, {
        requestId: operation.requestId,
        ...(data.activityRef === undefined ? {} : { activityRef: data.activityRef }),
        ...(data.operationId === undefined ? {} : { operationId: data.operationId }),
      })
      // A record whose address resolves to nothing consumed nothing, which is a
      // shape this build never writes; anything else has to match exactly.
      if (addressed.length === 0 || !isDeepStrictEqual(data.inbox,
        this.inboxDelta([], [], [], [], [], [], [], [], [], [], [], [], [], addressed))) throw new Error('invalid control read receipt')
      this.validateInboxDelta(data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/thread-promoted') {
      const promoter = operation.actor.kind === 'member' && projection.rulesVersion >= 2 ? assertMember() : (assertHuman(), undefined)
      const { activity, task, thread } = operation.data
      const priorThread = projection.threads.get(thread.threadRef)
      const projectRef = priorThread === undefined ? undefined : this.projectRefForThreadFrom(projection, thread.threadRef)
      if (priorThread === undefined || priorThread.taskRef !== undefined || projection.tasks.has(task.taskRef)
        || projectRef === undefined || task.projectRef !== projectRef
        || projection.projects.get(projectRef)?.workspaceId !== operation.data.workspaceId
        || operation.data.baseRevision !== priorThread.revision
        || task.status !== 'todo' || task.resolution !== 'open'
        || thread.revision !== operation.sequence || task.threadRef !== thread.threadRef || thread.taskRef !== task.taskRef
        || !this.sameThread(thread, { ...priorThread, taskRef: task.taskRef, revision: operation.sequence })
        || activity.kind !== 'promote' || activity.sequence !== operation.sequence || activity.actor !== actorMemberId()
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef) throw new Error('invalid Thread promotion')
      if (promoter !== undefined && !this.isProjectOwnerFrom(projection, projectRef, actorMemberId())) throw new Error('invalid Thread promotion: not a Project owner')
      const expectedAccountable = promoter?.memberId ?? AGENT_TEAM_HUMAN_MEMBER_ID
      if (projection.rulesVersion >= 2 && (task.accountable !== expectedAccountable || task.sourceThreadRefs.length !== 0)) throw new Error('invalid Task accountability on promotion')
      if (projection.rulesVersion < 2 && (task.accountable !== AGENT_TEAM_HUMAN_MEMBER_ID || task.sourceThreadRefs.length !== 0)) throw new Error('invalid legacy Task defaults')
      // A carried whiteboard is re-derived from its own cells: only an Agent writes one, and only its own goal at this instant plus gates in creation order.
      if (operation.data.whiteboard !== undefined) {
        const shape = whiteboardDefineShape(operation.data.whiteboard.goal?.text, operation.data.whiteboard.gates.map(gate => gate.label))
        if (promoter === undefined || 'fault' in shape
          || !isDeepStrictEqual(whiteboardAsRead(operation.data.whiteboard), createdWhiteboard(promoter.memberId, shape, operation.occurredAt))) throw new Error('invalid Task whiteboard on promotion')
      }
      this.addRef(refs, task.taskRef)
      this.addRef(refs, activity.activityRef)
      const expectedInbox = projection.rulesVersion >= 2
        ? this.responsibilityInboxDeltaFrom(projection, task, activity, actorMemberId(), true)
        : this.promoteThreadInboxFrom(projection, activity, thread.threadRef)
      if (!isDeepStrictEqual(operation.data.inbox, expectedInbox)) throw new Error('invalid Promotion inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [activity])
      return
    }
    if (operation.kind === 'team/thread-started') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { anchor, task, thread, projectRef, kind, mentions, activity: storedActivity } = operation.data
      const project = projection.projects.get(projectRef)
      if (project === undefined || project.workspaceId !== operation.data.workspaceId || project.state === 'archived'
        || anchor.projectRef !== projectRef || anchor.sender !== actorMemberId() || !anchor.topLevel
        || anchor.sequence !== operation.sequence || anchor.occurredAt !== operation.occurredAt
        || thread.revision !== operation.sequence || anchor.threadRef !== thread.threadRef || projection.threads.has(thread.threadRef)
        || (kind === 'task') !== (task !== undefined)
        || (task === undefined ? anchor.taskRef !== undefined || thread.taskRef !== undefined
          : anchor.taskRef !== task.taskRef || thread.taskRef !== task.taskRef || task.threadRef !== thread.threadRef
            || task.projectRef !== projectRef || task.status !== 'todo' || task.resolution !== 'open' || projection.tasks.has(task.taskRef))) {
        throw new Error('invalid Thread start')
      }
      if (actor !== undefined && !this.isProjectOwnerFrom(projection, projectRef, actorMemberId())) throw new Error('invalid Thread start: not a Project owner')
      if (task !== undefined && (task.sourceThreadRefs.some(threadRef => {
        const source = projection.threads.get(threadRef)
        return source === undefined || source.taskRef !== undefined || this.projectRefForThreadFrom(projection, threadRef) !== projectRef
      }) || new Set(task.sourceThreadRefs).size !== task.sourceThreadRefs.length)) throw new Error('invalid Task source Threads')
      // The unreleased 06/07 dev builds of this train started Tasks without
      // the creation activity and with the discussion's plain inbox; a Task
      // without an activity is exactly that shape, replayed as it was written.
      const legacyTaskStart = task !== undefined && storedActivity === undefined
      // An Agent Task creator is the accountable; the Human may name an enabled Project owner or itself.
      if (task !== undefined && !legacyTaskStart) {
        const validAccountable = actor !== undefined
          ? task.accountable === actorMemberId()
          : task.accountable === AGENT_TEAM_HUMAN_MEMBER_ID
            || (projection.members.get(task.accountable)?.state === 'enabled' && this.isProjectOwnerFrom(projection, projectRef, task.accountable))
        if (!validAccountable) throw new Error('invalid Task accountable')
      } else if (task !== undefined && task.accountable !== AGENT_TEAM_HUMAN_MEMBER_ID
        && !this.isProjectOwnerFrom(projection, projectRef, task.accountable)) throw new Error('invalid Task accountable')
      this.addRef(refs, thread.threadRef)
      if (task !== undefined) this.addRef(refs, task.taskRef)
      if (operation.data.whiteboard !== undefined) {
        const shape = whiteboardDefineShape(operation.data.whiteboard.goal?.text, operation.data.whiteboard.gates.map(gate => gate.label))
        if (actor === undefined || task === undefined || 'fault' in shape
          || !isDeepStrictEqual(whiteboardAsRead(operation.data.whiteboard), createdWhiteboard(actor.memberId, shape, operation.occurredAt))) throw new Error('invalid Task whiteboard on start')
      }
      this.addRef(refs, anchor.messageRef)
      this.validateMentions(mentions, anchor, projection)
      const taskActivity = storedActivity
      if (!legacyTaskStart && (task === undefined) !== (taskActivity === undefined)) throw new Error('invalid Task creation activity')
      if (taskActivity !== undefined && (task === undefined || taskActivity.kind !== 'promote' || taskActivity.taskRef !== task.taskRef
        || taskActivity.threadRef !== thread.threadRef || taskActivity.sequence !== operation.sequence || taskActivity.actor !== actorMemberId())) throw new Error('invalid Task creation activity')
      const expected = taskActivity === undefined
        ? this.messageInboxDelta(anchor, anchor.sender, mentions, [this.startAttention(anchor.sender, thread.threadRef, operation.sequence, 'thread-author')])
        : this.inboxDeltaForTaskResponsibility(projection, task!, taskActivity, anchor, mentions)
      if (!isDeepStrictEqual(operation.data.inbox, expected)) throw new Error('invalid Thread start inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [thread.threadRef], [anchor], taskActivity === undefined ? [] : [taskActivity])
      return
    }
    if (operation.kind === 'team/main-message-posted') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { message, mentions } = operation.data
      const project = projection.projects.get(message.projectRef)
      if (project === undefined || project.workspaceId !== operation.data.workspaceId || project.state === 'archived'
        || message.sender !== actorMemberId() || message.sequence !== operation.sequence || message.occurredAt !== operation.occurredAt
        || (actor !== undefined && !this.isProjectMemberFrom(projection, project.projectRef, actor.memberId))) throw new Error('invalid Main stream Message')
      const parentSource = message.replyToMessageRef === undefined ? undefined : projection.mainSourceByRef.get(message.replyToMessageRef)
      if (message.replyToMessageRef !== undefined && (parentSource?.kind !== 'message' || parentSource.message.projectRef !== project.projectRef
        || (parentSource.message.sender !== message.sender && !mentions.includes(parentSource.message.sender)))) throw new Error('invalid Main stream reply target')
      this.addRef(refs, message.messageRef)
      this.validateMentions(mentions, message, projection)
      if (!isDeepStrictEqual(operation.data.inbox, this.mainMessageInboxDelta(message, mentions))) throw new Error('invalid Main stream inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [], [message])
      return
    }
    if (operation.kind === 'team/main-stream-read') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { projectRef, memberId, readThroughSequence } = operation.data
      const project = projection.projects.get(projectRef)
      if (project === undefined || project.workspaceId !== operation.data.workspaceId || project.state === 'archived'
        || memberId !== actorMemberId() || readThroughSequence > this.mainHeadFrom(projection, projectRef)
        || (actor !== undefined && !this.isProjectMemberFrom(projection, projectRef, actor.memberId))) throw new Error('invalid Main stream read')
      const expected = this.prepareMainReadFrom(projection, memberId, projectRef, readThroughSequence)
      if (!isDeepStrictEqual(operation.data.inbox, expected.inbox)) throw new Error('invalid Main stream read receipt')
      this.validateInboxDelta(operation.data.inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { message, task, thread } = operation.data
      const project = projection.projects.get(message.projectRef)
      if (project === undefined || project.workspaceId !== operation.data.workspaceId || message.sender !== actorMemberId()
        || message.sequence !== operation.sequence || thread.revision !== operation.sequence
        || message.threadRef !== thread.threadRef
        || (task === undefined ? message.taskRef !== undefined || thread.taskRef !== undefined
          : message.taskRef !== task.taskRef || thread.taskRef !== task.taskRef || task.threadRef !== thread.threadRef || task.projectRef !== project.projectRef)
        || (actor !== undefined && !this.participatesInProjectWorkspaceFrom(projection, project.projectRef, actor.memberId))) throw new Error('invalid Message operation')
      if (operation.kind === 'team/message-sent') {
        if (!message.topLevel || projection.threads.has(thread.threadRef) || (task !== undefined && projection.tasks.has(task.taskRef))) {
          throw new Error('invalid top-level Message operation')
        }
        this.addRef(refs, thread.threadRef)
        if (task !== undefined) this.addRef(refs, task.taskRef)
      } else {
        const priorThread = projection.threads.get(thread.threadRef)
        const priorTask = task === undefined ? undefined : projection.tasks.get(task.taskRef)
        if (message.topLevel || priorThread === undefined || operation.data.baseRevision !== priorThread.revision
          || priorThread.taskRef !== thread.taskRef
          || (task === undefined ? priorTask !== undefined : priorTask === undefined || !this.sameTask(priorTask, task))) {
          throw new Error('invalid Thread reply')
        }
        if (projection.rulesVersion >= 2 && actor !== undefined && !this.isProjectMemberFrom(projection, project.projectRef, actor.memberId)) {
          throw new Error('invalid Thread reply: not a Project member')
        }
      }
      this.addRef(refs, message.messageRef)
      this.validateMentions(operation.data.mentions, message, projection)
      this.validateInboxDelta(operation.data.inbox, projection, refs, [thread.threadRef], [message])
      this.validateMessageInbox(operation, projection)
      return
    }
    if (operation.kind === 'team/claim-created' || operation.kind === 'team/claim-done' || operation.kind === 'team/claim-released') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { task, thread, claim, activity } = operation.data
      const priorTask = projection.tasks.get(task.taskRef)
      const priorThread = projection.threads.get(thread.threadRef)
      if (priorTask === undefined || priorThread === undefined || priorThread.revision !== operation.data.baseRevision
        || !this.sameTaskIdentity(priorTask, task) || task.threadRef !== thread.threadRef || task.taskRef !== thread.taskRef
        || thread.revision !== operation.sequence || activity.sequence !== operation.sequence || activity.actor !== actorMemberId()
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef || activity.claimRef !== claim.claimRef
        || (actor !== undefined && !this.participatesInProjectWorkspaceFrom(projection, task.projectRef, actor.memberId))) throw new Error('invalid Claim operation')
      const creates = operation.kind === 'team/claim-created'
      const expectedKind = creates ? 'claim' : operation.kind === 'team/claim-done' ? 'done' : 'release'
      if (activity.kind !== expectedKind || claim.taskRef !== task.taskRef || claim.threadRef !== thread.threadRef) throw new Error('invalid Claim activity')
      if (operation.actor.kind !== 'member') throw new Error('invalid Claim authority')
      if ((creates && projection.claims.has(claim.claimRef))
        || (creates && claim.owner !== actorMemberId()) || (creates && claim.state !== 'active')) throw new Error('invalid Claim creation')
      if (creates && projection.rulesVersion >= 2 && !this.isProjectMemberFrom(projection, task.projectRef, actorMemberId())) throw new Error('invalid Claim creation: not a Project member')
      const previousClaim = projection.claims.get(claim.claimRef)
      if (!creates && (previousClaim === undefined || previousClaim.state !== 'active' || !this.sameClaimIdentity(previousClaim, claim)
        || (operation.actor.kind === 'member' && previousClaim.owner !== operation.actor.memberId)
        || claim.state !== (operation.kind === 'team/claim-done' ? 'done' : 'released'))) throw new Error('invalid Claim transition')
      if (task.status !== this.deriveResolvedTaskStatus(task, new Map(projection.claims).set(claim.claimRef, claim).values())) throw new Error('invalid Claim Task status')
      this.addRef(refs, activity.activityRef)
      if (creates) this.addRef(refs, claim.claimRef)
      const expectedInbox = creates && !this.isFollowingFrom(projection, thread.threadRef, actorMemberId())
        ? this.inboxDelta([this.startAttention(actorMemberId(), thread.threadRef, operation.sequence, 'claim')])
        : this.inboxDelta()
      const projectedTask = { ...task, status: this.deriveResolvedTaskStatus(task, new Map(projection.claims).set(claim.claimRef, claim).values()) }
      const withResponsibility = projection.rulesVersion >= 2
        ? this.inboxDelta(expectedInbox.attention.set, [], [], [], this.responsibilityActivityRecipientsFrom(projection, projectedTask, actorMemberId())
          .map(memberId => Object.freeze({ memberId, threadRef: thread.threadRef, activityRef: activity.activityRef, sequence: operation.sequence })))
        : expectedInbox
      // The unreleased 06/07 dev builds recorded claim transitions without
      // the responsibility markers; either inbox is the one that era could
      // have written, so replay accepts both.
      if (!isDeepStrictEqual(operation.data.inbox, withResponsibility) && !isDeepStrictEqual(operation.data.inbox, expectedInbox)) {
        throw new Error('invalid Claim inbox projection')
      }
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [activity])
      return
    }
    if (operation.kind === 'team/task-accountable-changed') {
      const actor = operation.actor.kind === 'member' ? assertMember() : (assertHuman(), undefined)
      const { task, thread, activity } = operation.data
      const priorTask = projection.tasks.get(task.taskRef)
      const priorThread = projection.threads.get(thread.threadRef)
      if (priorTask === undefined || priorThread === undefined || priorThread.revision !== operation.data.baseRevision
        || !this.sameTask({ ...priorTask, accountable: task.accountable }, task) || !this.sameThread(thread, { ...priorThread, revision: operation.sequence })
        || activity.kind !== 'transfer' || activity.actor !== actorMemberId() || activity.sequence !== operation.sequence
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef || activity.from !== priorTask.accountable
        || activity.to !== task.accountable || task.accountable === priorTask.accountable
        || (actor !== undefined && (priorTask.resolution !== 'open' || priorTask.accountable !== actor.memberId))
        || (task.accountable !== AGENT_TEAM_HUMAN_MEMBER_ID
          && (projection.members.get(task.accountable)?.state !== 'enabled' || !this.isProjectOwnerFrom(projection, task.projectRef, task.accountable)))) {
        throw new Error('invalid Task accountable transfer')
      }
      this.addRef(refs, activity.activityRef)
      const attention = task.accountable === actorMemberId() || this.isFollowingFrom(projection, thread.threadRef, task.accountable) ? []
        : [this.followAttentionFrom(projection, task.accountable, thread.threadRef, 'accountable')]
      // Version-3 receipts are re-derived for every kind by `validateRecords`,
      // which runs before this branch and against the same prior projection.
      if (!this.sameStoredInbox(operation.data.inbox, this.inboxDelta(attention, [], [], [],
        [{ memberId: task.accountable, threadRef: thread.threadRef, activityRef: activity.activityRef, sequence: operation.sequence }]))) {
        throw new Error('invalid Task transfer inbox')
      }
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [activity])
      return
    }
    if (operation.kind === 'team/task-changed') {
      if (projection.rulesVersion >= 2) {
        if (operation.actor.kind === 'member') assertMember(); else assertHuman()
      } else assertHuman()
      const { task, thread, activity } = operation.data
      const actor = actorMemberId()
      const priorTask = projection.tasks.get(task.taskRef)
      const priorThread = projection.threads.get(thread.threadRef)
      if (priorTask === undefined || priorThread === undefined || priorThread.revision !== operation.data.baseRevision
        || task.threadRef !== thread.threadRef || !this.sameThread(thread, { ...priorThread, revision: operation.sequence })
        || activity.sequence !== operation.sequence || activity.actor !== actorMemberId()
        || activity.taskRef !== task.taskRef || activity.threadRef !== thread.threadRef) throw new Error('invalid Task operation')
      if (activity.kind === 'reopen' && !this.accountableIsValidFrom(projection, priorTask)) throw new Error('invalid Task accountable on reopen')
      if (projection.rulesVersion >= 2 && operation.actor.kind === 'member') {
        if (activity.kind === 'accept' && (!this.isProjectOwnerFrom(projection, task.projectRef, actor) || this.heldTaskClaimFrom(projection, task.taskRef, actor))) throw new Error('invalid Agent acceptance authority')
        if (activity.kind !== 'accept' && task.accountable !== actor) throw new Error('invalid accountable Task authority')
      }
      const expectedResolution = activity.kind === 'accept' ? 'accepted' : activity.kind === 'close' ? 'closed' : 'open'
      const expectedStatus = expectedResolution === 'accepted' ? 'done' : expectedResolution === 'closed' ? 'closed'
        : this.deriveTaskStatus(task.taskRef, operation.data.claims)
      const expectedCompletedClaimRefs = operation.data.claims
        .filter(claim => projection.claims.get(claim.claimRef)?.state === 'active' && claim.state === 'done')
        .map(claim => claim.claimRef)
      // New-shape accepts carry the acceptance discriminator: every done
      // Claim at commit time, sorted. Legacy accepts without it keep
      // completed-only wake semantics as recorded.
      const expectedAcceptedClaimRefs = operation.data.claims
        .filter(claim => claim.state === 'done')
        .map(claim => claim.claimRef)
        .sort((left, right) => left.localeCompare(right))
      if (task.resolution !== expectedResolution || task.status !== expectedStatus
        || (activity.kind !== 'close' && activity.releasedClaimRefs !== undefined)
        || (activity.kind !== 'accept' && activity.completedClaimRefs !== undefined)
        || (activity.kind !== 'accept' && activity.acceptedClaimRefs !== undefined)
        || (activity.kind !== 'reopen' && activity.refollowedMembers !== undefined)
        || (activity.kind === 'close' && !this.sameList(activity.releasedClaimRefs ?? [], operation.data.claims
          .filter(claim => projection.claims.get(claim.claimRef)?.state === 'active' && claim.state === 'released')
          .map(claim => claim.claimRef)))
        || !this.sameList(activity.completedClaimRefs ?? [], expectedCompletedClaimRefs)
        || (activity.kind === 'accept' && activity.acceptedClaimRefs !== undefined
          && !this.sameList(activity.acceptedClaimRefs, expectedAcceptedClaimRefs))
        || (activity.refollowedMembers !== undefined && !this.sameList(activity.refollowedMembers,
          priorTask.accountable !== actor && !this.isFollowingFrom(projection, thread.threadRef, priorTask.accountable) ? [priorTask.accountable] : []))) {
        throw new Error('invalid Task state transition')
      }
      const priorClaims = [...(projection.claimsByTask.get(task.taskRef) ?? [])].sort((left, right) => left.claimRef.localeCompare(right.claimRef))
      const operationClaims = [...operation.data.claims].sort((left, right) => left.claimRef.localeCompare(right.claimRef))
      if (priorClaims.length !== operationClaims.length || priorClaims.some((claim, index) => claim.claimRef !== operationClaims[index]?.claimRef)) throw new Error('invalid Task Claim set')
      for (const claim of operationClaims) {
        const previousClaim = projection.claims.get(claim.claimRef)
        if (previousClaim === undefined || !this.sameClaimIdentity(previousClaim, claim)) throw new Error('invalid Task Claim identity')
        const legal = activity.kind === 'close'
          ? (previousClaim.state === 'active' ? claim.state === 'released' : claim.state === previousClaim.state)
          : activity.kind === 'accept'
            ? (previousClaim.state === 'active' ? claim.state === 'done' : claim.state === previousClaim.state)
            : claim.state === previousClaim.state
        if (!legal) throw new Error('invalid Task Claim transition')
      }
      this.addRef(refs, activity.activityRef)
      const expectedInbox = activity.kind === 'close'
        ? this.closeThreadInboxFrom(projection, activity, thread.threadRef)
        : activity.kind === 'reopen'
          ? this.reopenThreadInboxFrom(projection, activity, thread.threadRef)
          : this.withReminderCleanup(this.acceptThreadInboxFrom(projection, activity, thread.threadRef,
            activity.acceptedClaimRefs !== undefined ? activity.acceptedClaimRefs : expectedCompletedClaimRefs), projection, thread.threadRef)
      if (!this.sameStoredInbox(operation.data.inbox, expectedInbox)) throw new Error('invalid Task inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], [activity])
      return
    }
    if (operation.kind === 'team/task-whiteboard-changed') {
      if (operation.actor.kind === 'member') assertMember(); else assertHuman()
      const { taskRef, thread } = operation.data
      const priorTask = projection.tasks.get(taskRef)
      const priorThread = priorTask === undefined ? undefined : projection.threads.get(priorTask.threadRef)
      if (priorTask === undefined || priorThread === undefined || priorThread.revision !== operation.data.baseRevision
        || operation.data.thread.threadRef !== priorTask.threadRef
        || !this.sameThread(thread, { ...priorThread, revision: operation.sequence })) throw new Error('invalid Task whiteboard write')
      // The judgement is re-run against the projection as it stood before this record.
      const transition = this.whiteboardTransitionFrom(projection, actorMemberId(), priorTask,
        projection.taskWhiteboards.get(taskRef), operation.data.command, operation.occurredAt)
      // A version-less board has two possible writers — the era before versions, which rebuilt the whole board from this record's command, and today's, which hands an unchanged definition back as it stands — so the accepted value is that set, each member byte-strict and computable from the record itself.
      const unversioned = operation.data.whiteboard.version === undefined
      const eraDefine = transition.kind !== 'rejected' && unversioned && operation.data.command.kind === 'define'
        ? whiteboardDefineShape(operation.data.command.goal, operation.data.command.gates) : undefined
      const accepted = transition.kind === 'rejected' ? []
        : [transition.whiteboard, ...(eraDefine === undefined || 'fault' in eraDefine
          ? [] : [unversionedWhiteboard(actorMemberId(), eraDefine, operation.occurredAt)])]
      if (!accepted.some(candidate => isDeepStrictEqual(candidate, operation.data.whiteboard))) {
        throw new Error('invalid Task whiteboard projection')
      }
      const defines = operation.data.command.kind === 'define'
      const changed = !isDeepStrictEqual(operation.data.whiteboard, projection.taskWhiteboards.get(taskRef))
      if (changed && defines && operation.data.activity === undefined && !unversioned) throw new Error('invalid Task whiteboard activity')
      if (operation.data.activity !== undefined) {
        if (!changed || !defines) throw new Error('invalid Task whiteboard activity')
        const expected = whiteboardActivityFrom(operation.data.activity.activityRef, actorMemberId(), priorTask,
          projection.taskWhiteboards.get(taskRef), operation.data.whiteboard, operation.sequence)
        if (!isDeepStrictEqual(expected, operation.data.activity)) throw new Error('invalid Task whiteboard activity')
      }
      if (!this.sameStoredInbox(operation.data.inbox, this.inboxDelta())) throw new Error('invalid Task whiteboard inbox projection')
      this.validateInboxDelta(operation.data.inbox, projection, refs, [], [], operation.data.activity === undefined ? [] : [operation.data.activity])
      return
    }
    if (operation.kind === 'team/reminder-raised') {
      if (operation.actor.kind !== 'host') throw new Error('invalid Task reminder authority')
      const { taskRef, kind, recipient, baselineSequence, inbox } = operation.data
      const task = projection.tasks.get(taskRef)
      const thread = task === undefined ? undefined : projection.threads.get(task.threadRef)
      const project = task === undefined ? undefined : projection.projects.get(task.projectRef)
      const marker = inbox.reminderMarkers?.added[0]
      const key = reminderEpisodeKey(taskRef, kind, recipient, baselineSequence)
      if (task === undefined || thread === undefined || project === undefined || project.workspaceId !== operation.data.workspaceId
        || (kind === 'review-backlog' ? task.status !== 'in_review' : task.status !== 'in_progress')
        || projection.reminderEpisodes.has(key) || baselineSequence >= operation.sequence
        || !projection.occurredAtBySequence.has(baselineSequence)
        || (kind === 'review-backlog'
          ? projection.taskStatusBaselines.get(taskRef)?.sequence !== baselineSequence
          : baselineSequence !== Math.max(projection.factsByThread.get(task.threadRef)?.at(-1)?.sequence ?? 0,
            ...(projection.claimsByTask.get(taskRef) ?? []).filter(claim => claim.state === 'active')
              .map(claim => projection.claimCreatedSequenceByRef.get(claim.claimRef) ?? 0)))
        || (recipient !== humanMemberId && (projection.members.get(recipient)?.state === undefined || !this.participatesInFrom(projection, recipient, project.workspaceId)))
        || marker === undefined || inbox.reminderMarkers?.added.length !== 1 || inbox.reminderMarkers.removed.length !== 0
        || !isDeepStrictEqual(marker, { memberId: recipient, threadRef: task.threadRef, taskRef, kind, baselineSequence, sequence: operation.sequence })
        || !isDeepStrictEqual(inbox, this.inboxDelta([], [], [], [], [], [], [], [], [marker]))) {
        throw new Error('invalid Task reminder projection')
      }
      this.validateInboxDelta(inbox, projection, refs)
      return
    }
    if (operation.kind === 'team/dm-sent') {
      const sender = assertMember()
      const recipient = projection.members.get(operation.data.recipientMemberId)
      if (recipient === undefined || !this.participatesInFrom(projection, recipient.memberId, operation.data.workspaceId)
        || recipient.state !== 'enabled' || recipient.memberId === AGENT_TEAM_HUMAN_MEMBER_ID
        || operation.data.senderMemberId !== sender.memberId
        || operation.data.recipientMemberId === sender.memberId
        || operation.data.body.trim() === '' || operation.data.body !== operation.data.body.trim()) {
        throw new Error('invalid DM operation')
      }
      return
    }
    if (operation.kind === 'team/route-admission-prepared') {
      const member = projection.members.get(operation.data.attempt.memberId)
      if (member === undefined || member.state !== 'enabled'
        || !this.participatesInFrom(projection, member.memberId, operation.data.workspaceId)
        || operation.data.attempt.attemptId.trim() === ''
        || operation.data.attempt.sessionId.trim() === ''
        || !Number.isSafeInteger(operation.data.sessionCutoffSeq) || operation.data.sessionCutoffSeq < 0
        || !Number.isSafeInteger(operation.data.turn) || !Number.isSafeInteger(operation.data.step)
        || !Number.isSafeInteger(operation.data.attempt.targetVersion) || operation.data.attempt.targetVersion < 0
        || (operation.data.attempt.targetVersion === 0 && operation.data.attempt.receiptRef !== undefined)
        || (operation.data.attempt.targetVersion > 0 && operation.data.attempt.receiptRef === undefined)
        || (operation.data.attempt.targetVersion > 0
          && operation.data.attempt.targetVersion > (projection.modelTargetVersions.get(member.memberId) ?? 0) + 1)
        // Every phase may name the durable actual it starts from — the actual
        // exists with or without an accepted target, so its presence is not the
        // phase's tell. A named range is the safe history this attempt selected
        // before its effect ran: a positional span of the original Session's
        // surface, all of it before the cut — the cut is the gap the attempt
        // opened at, not part of that history, while the compaction markers land
        // after it. Its ordering is the surface's own, so replay checks that the
        // span is history before the cut and leaves the positions to the gate.
        || (operation.data.range !== undefined
          && (!Number.isSafeInteger(operation.data.range.startSeq) || operation.data.range.startSeq < 0
            || !Number.isSafeInteger(operation.data.range.endSeq) || operation.data.range.endSeq < 0
            || operation.data.range.startSeq >= operation.data.sessionCutoffSeq
            || operation.data.range.endSeq >= operation.data.sessionCutoffSeq))
        ) {
        throw new Error('invalid route admission prepared operation')
      }
      return
    }
    if (operation.kind === 'team/route-admission-stopped') {
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || prior.status !== 'prepared' || operation.data.detail.trim() === '') {
        throw new Error('invalid route admission stopped operation')
      }
      return
    }
    if (operation.kind === 'team/route-migration-committed') {
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || prior.status !== 'prepared' || prior.phase !== 'migration'
        || !Number.isSafeInteger(operation.data.startSeq) || !Number.isSafeInteger(operation.data.endSeq)
        || operation.data.startSeq >= operation.data.endSeq
        || operation.data.startSeq < prior.sessionCutoffSeq
        || operation.data.compactionId.trim() === ''
        || operation.data.flushParticipated !== true) {
        throw new Error('invalid route migration committed operation')
      }
      return
    }
    if (operation.kind === 'team/route-request-associated') {
      // A migration's request closes only after its migration committed; a
      // first, same, or effort-only admission closes straight from its prepared
      // attempt, and one association is all an attempt ever carries.
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined
        || (prior.phase === 'migration' ? prior.status !== 'committed' : prior.status !== 'prepared' && prior.status !== 'associated')
        || !Number.isSafeInteger(operation.data.settlementSeq) || operation.data.settlementSeq < prior.sessionCutoffSeq
        || operation.data.turn !== prior.turn || operation.data.step !== prior.step
        || !Number.isSafeInteger(operation.data.headerSeq) || operation.data.headerSeq < 0) {
        throw new Error('invalid route request associated operation')
      }
      return
    }
    if (operation.kind === 'team/route-admission-paused') {
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || prior.status !== 'prepared' || operation.data.detail.trim() === '') {
        throw new Error('invalid route admission paused operation')
      }
      return
    }
    if (operation.kind === 'team/route-admission-cancelled') {
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || prior.status !== 'prepared' || operation.data.detail.trim() === '') {
        throw new Error('invalid route admission cancelled operation')
      }
      return
    }
    if (operation.kind === 'team/route-admission-recovered') {
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || prior.status !== 'paused' || prior.pausedSequence !== operation.data.pausedSequence
        || operation.data.detail.trim() === '') {
        throw new Error('invalid route admission recovered operation')
      }
      return
    }
    if (operation.kind === 'team/route-admission-abandoned') {
      const prior = projection.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || (prior.status !== 'prepared' && prior.status !== 'paused') || operation.data.detail.trim() === '') {
        throw new Error('invalid route admission abandoned operation')
      }
      return
    }
    if (operation.kind === 'team/member-session-reset-intent') {
      const { memberId: resetMemberId, workspaceId: resetWorkspaceId, previousSessionId, previousGeneration, successorSessionId, droppedInputIds } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member Session reset intent authority')
      const member = projection.members.get(resetMemberId)
      const prior = projection.executionBindings.get(bindingKey(resetMemberId, resetWorkspaceId))
      if (member === undefined || member.state !== 'enabled'
        || !this.participatesInFrom(projection, resetMemberId, resetWorkspaceId)
        || prior === undefined || (prior.state !== 'active' && prior.state !== 'discarded')
        || prior.currentSessionId !== previousSessionId || prior.generation !== previousGeneration
        || successorSessionId === previousSessionId
        || droppedInputIds.some(id => id.trim() === '')) {
        throw new Error('invalid Member Session reset intent')
      }
      return
    }
    if (operation.kind === 'team/member-binding-created') {
      const { binding } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member Binding creation authority')
      const member = projection.members.get(binding.memberId)
      if (member === undefined || member.state !== 'enabled'
        || !this.participatesInFrom(projection, binding.memberId, binding.workspaceId)
        || projection.executionBindings.has(bindingKey(binding.memberId, binding.workspaceId))
        || binding.generation !== 1 || binding.state !== 'active') {
        throw new Error('invalid Member Binding creation')
      }
      return
    }
    if (operation.kind === 'team/member-binding-replaced') {
      const { binding, previousSessionId, previousGeneration } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member Binding replacement authority')
      const member = projection.members.get(binding.memberId)
      const prior = projection.executionBindings.get(bindingKey(binding.memberId, binding.workspaceId))
      if (member === undefined || member.state !== 'enabled'
        || !this.participatesInFrom(projection, binding.memberId, binding.workspaceId)
        || prior === undefined || (prior.state !== 'active' && prior.state !== 'discarded')
        || prior.currentSessionId !== previousSessionId || prior.generation !== previousGeneration
        || binding.state !== 'active' || binding.generation !== previousGeneration + 1) {
        throw new Error('invalid Member Binding replacement')
      }
      return
    }
    if (operation.kind === 'team/member-binding-recycled') {
      const { binding, member, previousSessionId, previousGeneration, inputFromSeq } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member Binding recycling authority')
      const priorMember = projection.members.get(binding.memberId)
      const prior = projection.executionBindings.get(bindingKey(binding.memberId, binding.workspaceId))
      if (priorMember === undefined || priorMember.state !== 'enabled' || priorMember.workspaceId !== binding.workspaceId
        || !this.participatesInFrom(projection, binding.memberId, binding.workspaceId)
        || prior === undefined || prior.state !== 'active'
        || prior.currentSessionId !== previousSessionId || prior.generation !== previousGeneration
        || binding.state !== 'active' || binding.generation !== previousGeneration + 1
        || binding.currentSessionId === previousSessionId
        || member.memberId !== binding.memberId || member.workspaceId !== binding.workspaceId
        || member.sessionId !== binding.currentSessionId
        || !isDeepStrictEqual(projectMember(member), priorMember)
        || (inputFromSeq !== undefined && (!Number.isSafeInteger(inputFromSeq) || inputFromSeq < 0))) {
        throw new Error('invalid Member Binding recycling')
      }
      return
    }
    if (operation.kind === 'team/member-binding-retired') {
      const { binding, previousSessionId, previousGeneration } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member Binding retirement authority')
      const prior = projection.executionBindings.get(bindingKey(binding.memberId, binding.workspaceId))
      if (!projection.members.has(binding.memberId) || prior === undefined || prior.state !== 'active'
        || prior.currentSessionId !== previousSessionId || prior.generation !== previousGeneration
        || binding.state !== 'retired' || binding.generation !== previousGeneration
        || binding.currentSessionId !== previousSessionId) {
        throw new Error('invalid Member Binding retirement')
      }
      return
    }
    if (operation.kind === 'team/member-execution-discarded') {
      const { binding, previousSessionId, previousGeneration } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid execution discard authority')
      const prior = projection.executionBindings.get(bindingKey(binding.memberId, binding.workspaceId))
      if (!projection.members.has(binding.memberId) || prior === undefined
        || (prior.state !== 'active' && prior.state !== 'suspended')
        || prior.currentSessionId !== previousSessionId || prior.generation !== previousGeneration
        || binding.state !== 'discarded' || binding.generation !== previousGeneration
        || binding.currentSessionId !== previousSessionId) {
        throw new Error('invalid execution discard')
      }
      return
    }
    if (operation.kind === 'team/member-binding-suspended' || operation.kind === 'team/member-binding-resumed') {
      const { binding, previousSessionId, previousGeneration } = operation.data
      if (operation.actor.kind !== 'host' || operation.actor.handle !== 'agent-team') throw new Error('invalid Member Binding lifecycle authority')
      const prior = projection.executionBindings.get(bindingKey(binding.memberId, binding.workspaceId))
      const wanted = operation.kind === 'team/member-binding-suspended' ? 'active' : 'suspended'
      // A suspension that moved Session or generation would resume into a generation nobody asked for.
      if (!projection.members.has(binding.memberId) || prior === undefined || prior.state !== wanted
        || prior.currentSessionId !== previousSessionId || prior.generation !== previousGeneration
        || binding.generation !== previousGeneration || binding.currentSessionId !== previousSessionId
        || binding.state === 'retired') {
        throw new Error('invalid Member Binding lifecycle state')
      }
      return
    }
    if (operation.kind === 'team/agent-profile-created' || operation.kind === 'team/agent-profile-revised') {
      const { profile, revision } = operation.data
      if (operation.actor.kind !== 'human') throw new Error('invalid Agent Profile authoring authority')
      const prior = projection.agentProfiles.get(profile.profileId)
      if (revision.version !== (prior?.headVersion ?? 0) + 1 || revision.profileId !== profile.profileId
        || profile.headVersion !== revision.version || profile.headRevisionId !== revision.revisionId) {
        throw new Error('invalid Agent Profile revision')
      }
      if (projection.agentProfileRevisions.has(revision.revisionId)) throw new Error('repeated Agent Profile revision')
      return
    }
    if (operation.kind === 'team/member-desired-profile-set') {
      const { desired, adoption } = operation.data
      if (operation.actor.kind !== 'human') throw new Error('invalid Member desired authority')
      if (!projection.members.has(desired.memberId)) throw new Error('invalid Member desired target')
      if (desired.version !== (projection.desiredProfiles.get(desired.memberId)?.version ?? 0) + 1) {
        throw new Error('invalid Member desired version')
      }
      if (adoption !== undefined) {
        const held = this.versionsOfProfile(projection, adoption.profile.profileId)
        if (held.size > 0 || held.has(adoption.revision.version)) {
          throw new Error('adoption of an existing Agent Profile')
        }
      }
      return
    }
    if (operation.kind === 'team/member-profile-adopted') {
      const { profile, revision, desired, adoption } = operation.data
      if (operation.actor.kind !== 'human') throw new Error('invalid Member personalization authority')
      if (!projection.members.has(desired.memberId)) throw new Error('invalid Member personalization target')
      const held = this.versionsOfProfile(projection, profile.profileId)
      if (adoption !== undefined) {
        if (adoption.revision.profileId !== profile.profileId) throw new Error('invalid Agent Profile adoption target')
        const adoptedVersion = adoption.revision.version
        if (held.has(adoptedVersion) || revision.version !== adoptedVersion + 1) {
          throw new Error('invalid Member personalization adoption version')
        }
      } else if (held.has(revision.version) || revision.version !== held.size + 1) {
        throw new Error('invalid Member personalization revision')
      }
      if (profile.headRevisionId !== revision.revisionId) {
        throw new Error('invalid Member personalization head')
      }
      if (desired.version !== (projection.desiredProfiles.get(desired.memberId)?.version ?? 0) + 1) {
        throw new Error('invalid Member personalization desired version')
      }
      if (adoption !== undefined && projection.agentProfiles.has(adoption.profile.profileId)) {
        throw new Error('adoption of an existing Agent Profile')
      }
      return
    }
    if (operation.kind === 'team/task-checkpoint-recorded' || operation.kind === 'team/task-attempt-recorded'
      || operation.kind === 'team/task-artifact-recorded' || operation.kind === 'team/task-rejection-recorded'
      || operation.kind === 'team/task-manifest-recorded') {
      return
    }
    assertUnhandledKind(operation)
  }

  /**
   * Validation of one operation's Inbox delta against the projection it was
   * derived from.
   *
   * Direct marker references resolve through the replay-derived Message index:
   * this runs once per inbox-carrying record, so a rescan of the Message list
   * here would make every record cost the whole ledger. The index is written by
   * the same fact appends that build `factsByThread`, so a lookup sees exactly
   * the records replayed before this one and can never reach a Message that
   * arrives later — which is why the operation's own entity, not yet in the
   * projection, needs the `additional*` fallbacks. The commit path resolved the
   * projection first and then its own record, and that precedence is kept.
   */
  private validateInboxDelta(
    delta: AgentTeamInboxDelta,
    projection: Projection,
    _refs: Set<string>,
    additionalThreadRefs: readonly AgentTeamThreadRef[] = [],
    additionalMessages: readonly AgentTeamMessage[] = [],
    additionalActivities: readonly AgentTeamActivity[] = [],
    additionalMainMessages: readonly AgentTeamMainMessage[] = [],
    additionalMainActivities: readonly AgentTeamMainActivity[] = [],
  ): void {
    const attentionKeys = new Set<string>()
    for (const attention of delta.attention.set) {
      if ((!projection.threads.has(attention.threadRef) && !additionalThreadRefs.includes(attention.threadRef)) || attention.startSequence < 1
        || attention.readThroughSequence < attention.startSequence - 1) {
        throw new Error('invalid Attention delta')
      }
      const key = this.attentionKey(attention.memberId, attention.threadRef)
      if (attentionKeys.has(key)) throw new Error('repeated Attention delta')
      attentionKeys.add(key)
    }
    for (const key of delta.attention.removed) {
      if (attentionKeys.has(this.attentionKey(key.memberId, key.threadRef))) throw new Error('conflicting Attention delta')
    }
    const mainAttentionKeys = new Set<string>()
    for (const attention of delta.mainAttention?.set ?? []) {
      const key = mainAttentionKey(attention.memberId, attention.projectRef)
      if (mainAttentionKeys.has(key)) throw new Error('repeated Main stream Attention delta')
      mainAttentionKeys.add(key)
      // A Main stream Attention period starts at a sequence the stream has not
      // reached yet, so `startSequence` can exceed the current head by one.
      if (attention.startSequence < 1 || attention.readThroughSequence < attention.startSequence - 1) {
        throw new Error('invalid Main stream Attention delta')
      }
    }
    for (const key of delta.mainAttention?.removed ?? []) {
      if (mainAttentionKeys.has(mainAttentionKey(key.memberId, key.projectRef))) throw new Error('conflicting Main stream Attention delta')
    }
    const markerKeys = new Set<string>()
    for (const marker of delta.directMarkers.added) {
      const key = this.directMarkerKey(marker)
      if (markerKeys.has(key) || projection.directMarkers.has(key)) throw new Error('invalid direct marker addition')
      markerKeys.add(key)
      const message = projection.messagesByRef.get(marker.messageRef) ?? additionalMessages.find(candidate => candidate.messageRef === marker.messageRef)
      if (message === undefined || message.threadRef !== marker.threadRef || message.sequence !== marker.sequence
        || !this.validMentionTarget(projection, message.projectRef, marker.memberId)) throw new Error('invalid direct marker addition')
    }
    for (const marker of delta.directMarkers.removed) {
      const key = this.directMarkerKey(marker)
      if (markerKeys.has(key) || !projection.directMarkers.has(key)) throw new Error('invalid direct marker removal')
      markerKeys.add(key)
      const current = projection.directMarkers.get(key)!
      const message = projection.messagesByRef.get(marker.messageRef) ?? additionalMessages.find(candidate => candidate.messageRef === marker.messageRef)
      if (!isDeepStrictEqual(current, marker) || message === undefined || message.threadRef !== marker.threadRef
        || message.sequence !== marker.sequence || !this.validMentionTarget(projection, message.projectRef, marker.memberId)) {
        throw new Error('invalid direct marker removal')
      }
    }
    const activityMarkerKeys = new Set<string>()
    for (const marker of delta.activityMarkers.added) {
      const key = this.activityMarkerKey(marker)
      // Every activity marker is minted for the activity the same record
      // carries (promotion, close, reopen, acceptance), and a removal never
      // looks an activity up, so this record's own list is the whole
      // resolution space: scanning recorded activities would add nothing.
      const activity = additionalActivities.find(candidate => candidate.activityRef === marker.activityRef)
      if (activityMarkerKeys.has(key) || projection.activityMarkers.has(key) || activity === undefined
        || activity.threadRef !== marker.threadRef || activity.sequence !== marker.sequence) throw new Error('invalid activity marker addition')
      activityMarkerKeys.add(key)
    }
    for (const marker of delta.activityMarkers.removed) {
      const key = this.activityMarkerKey(marker)
      if (activityMarkerKeys.has(key) || !isDeepStrictEqual(projection.activityMarkers.get(key), marker)) {
        throw new Error('invalid activity marker removal')
      }
      activityMarkerKeys.add(key)
    }
    const reminderKeys = new Set<string>()
    for (const marker of delta.reminderMarkers?.added ?? []) {
      const key = reminderMarkerKey(marker)
      if (reminderKeys.has(key) || projection.reminderMarkers.has(key)) throw new Error('invalid Task reminder marker addition')
      reminderKeys.add(key)
    }
    for (const marker of delta.reminderMarkers?.removed ?? []) {
      const key = reminderMarkerKey(marker)
      if (reminderKeys.has(key) || !isDeepStrictEqual(projection.reminderMarkers.get(key), marker)) throw new Error('invalid Task reminder marker removal')
      reminderKeys.add(key)
    }
    const mainKeys = new Set<string>()
    for (const marker of delta.mainMarkers?.added ?? []) {
      const key = mainMarkerKey(marker)
      // A Main stream marker always points at the Message or Activity its own record carries.
      const target = 'messageRef' in marker
        ? additionalMainMessages.find(candidate => candidate.messageRef === marker.messageRef)
        : additionalMainActivities.find(candidate => candidate.activityRef === marker.activityRef)
      if (mainKeys.has(key) || projection.mainMarkers.has(key) || target === undefined || target.projectRef !== marker.projectRef
        || target.sequence !== marker.sequence || !this.validMentionTarget(projection, marker.projectRef, marker.memberId)) throw new Error('invalid Main stream marker addition')
      mainKeys.add(key)
    }
    for (const marker of delta.mainMarkers?.removed ?? []) {
      const key = mainMarkerKey(marker)
      if (mainKeys.has(key) || !isDeepStrictEqual(projection.mainMarkers.get(key), marker)) throw new Error('invalid Main stream marker removal')
      mainKeys.add(key)
    }
  }

  /**
   * Replay validation of one departure's release snapshot against the
   * projection it was derived from. `memberId` scopes everything to a single
   * departing Member; `undefined` validates every owner, which is what
   * archiving a whole Project releases. The two scopes differ in exactly four
   * ways, all of them visible here rather than spread over two copies:
   *
   * 1. released Claims are owner-filtered for a Member, unfiltered for a Project;
   * 2. Activities group per (owner, Thread) with owners sorted, which for a
   *    single departing Member collapses to one Activity per Thread — the shape
   *    the commit path writes;
   * 3. the inbox cleanup covers the departing Member's Attention and markers, or
   *    every Member's on the archived Project's Threads;
   * 4. the failure message names which of the two paths lost its cleanup.
   */
  private validateReleaseCleanup(
    data: AgentTeamProjectMemberRemovedOperation['data'] | AgentTeamMemberRemovedOperation['data']
      | AgentTeamMemberArchivedOperation['data'] | AgentTeamProjectArchivedOperation['data']
      | AgentTeamMemberWorkspaceLeftOperation['data'],
    projection: Projection,
    memberId: AgentTeamMemberId | undefined,
    threadRefs: ReadonlySet<AgentTeamThreadRef>,
    sequence: number,
    refs: Set<string>,
    projectRefs: ReadonlySet<AgentTeamProjectRef> | undefined,
  ): void {
    const releasedClaims = [...projection.claims.values()]
      .filter(claim => (memberId === undefined || claim.owner === memberId) && claim.state === 'active' && threadRefs.has(claim.threadRef))
      .map(claim => Object.freeze({ ...claim, state: 'released' as const }))
    if (data.claims.length !== releasedClaims.length || data.claims.some((claim, index) => {
      const expected = releasedClaims[index]
      return expected === undefined || !this.sameClaim(expected, claim)
    })) throw new Error('invalid released Claim projection')

    // One Activity per (owner, Thread), owners sorted like the commit path.
    const byOwner = new Map<AgentTeamMemberId, Map<AgentTeamThreadRef, AgentTeamClaim[]>>()
    for (const claim of releasedClaims) {
      const byThread = byOwner.get(claim.owner) ?? new Map<AgentTeamThreadRef, AgentTeamClaim[]>()
      byOwner.set(claim.owner, byThread)
      byThread.set(claim.threadRef, [...(byThread.get(claim.threadRef) ?? []), claim])
    }
    const expectedActivities = [...byOwner.keys()].sort().flatMap(owner =>
      [...byOwner.get(owner)!.entries()].map(([threadRef, claims]) => ({
        kind: 'claims_released' as const, taskRef: claims[0]!.taskRef, threadRef, actor: owner, sequence,
        claimRefs: claims.map(claim => claim.claimRef).sort(),
      })))
    if (data.activities.length !== expectedActivities.length || data.activities.some((activity, index) => {
      const expected = expectedActivities[index]
      return expected === undefined || activity.kind !== expected.kind || activity.taskRef !== expected.taskRef
        || activity.threadRef !== expected.threadRef || activity.actor !== expected.actor || activity.sequence !== expected.sequence
        || !this.sameList(activity.claimRefs, expected.claimRefs)
    })) throw new Error('invalid released Claim activities')
    for (const claim of data.claims) {
      const prior = projection.claims.get(claim.claimRef)
      if (prior === undefined) throw new Error('invalid released Claim reference')
    }
    for (const activity of data.activities) this.addRef(refs, activity.activityRef)

    const projectedClaims = new Map(projection.claims)
    for (const claim of releasedClaims) projectedClaims.set(claim.claimRef, claim)
    const expectedTasks = [...new Set(releasedClaims.map(claim => claim.taskRef))].map(taskRef => {
      const task = projection.tasks.get(taskRef)!
      return Object.freeze({ ...task, status: this.deriveResolvedTaskStatus(task, projectedClaims.values()) })
    })
    const expectedThreads = expectedActivities.map(activity => {
      const thread = projection.threads.get(activity.threadRef)!
      return Object.freeze({ ...thread, revision: sequence })
    })
    if (projection.rulesVersion < 2 && (!isDeepStrictEqual(data.tasks, expectedTasks) || !isDeepStrictEqual(data.threads, expectedThreads))) {
      throw new Error('invalid released Claim Task or Thread projection')
    }

    const expectedAttention = [...projection.attention.values()]
      .filter(attention => (memberId === undefined || attention.memberId === memberId) && threadRefs.has(attention.threadRef))
      .map(attention => ({ memberId: attention.memberId, threadRef: attention.threadRef }))
    const expectedMarkers = [...projection.directMarkers.values()]
      .filter(marker => (memberId === undefined || marker.memberId === memberId) && threadRefs.has(marker.threadRef))
    const expectedActivityMarkers = [...projection.activityMarkers.values()]
      .filter(marker => (memberId === undefined || marker.memberId === memberId) && threadRefs.has(marker.threadRef))
    const expectedReminderMarkers = [...projection.reminderMarkers.values()]
      .filter(marker => (memberId === undefined || marker.memberId === memberId) && threadRefs.has(marker.threadRef))
    if (projection.rulesVersion < 2) {
      const expectedInbox = this.inboxDelta([], expectedAttention, [], expectedMarkers, [], expectedActivityMarkers, [], this.mainMarkersToClear(projection, memberId, projectRefs), [], [])
      if (!this.sameStoredInbox(data.inbox, expectedInbox)) throw new Error('invalid Member inbox cleanup')
      this.validateInboxDelta(data.inbox, projection, refs)
      return
    }
    const returned = this.accountabilityReturnsForCleanup(projection, memberId, sequence, projectRefs)
    const { tasks: mergedTasks, threads: mergedThreads } = this.mergeResponsibilityReturn(expectedTasks, expectedThreads, returned)
    if (!isDeepStrictEqual(data.tasks, mergedTasks) || !isDeepStrictEqual(data.threads, mergedThreads)) throw new Error('invalid released Claim Task or Thread projection')
    this.validateAccountabilityReturns(data, returned, projection, refs)
    const expectedInbox = this.inboxDelta([], expectedAttention, [], expectedMarkers,
      returned.markers, expectedActivityMarkers, [], this.mainMarkersToClear(projection, memberId, projectRefs), [], expectedReminderMarkers)
    if (!this.sameInboxDelta(data.inbox, expectedInbox, data.transfers)) {
      throw new Error(memberId === undefined ? 'invalid Project archival inbox cleanup' : 'invalid Member inbox cleanup')
    }
    this.validateInboxDelta(data.inbox, projection, refs, [], [], [...data.activities, ...data.transfers])
  }

  /**
   * Whether a departure's stored Inbox delta is the one replay derives. Two
   * things keep this from being a plain comparison: the delta carries the
   * freshly generated activity refs of its transfer Activities, so those marker
   * refs are normalized and then checked against the transfers recorded beside
   * them; and it carries this operation's own control receipts, which replay
   * validates on its own against the same Activity identities.
   */
  private sameInboxDelta(actual: AgentTeamInboxDelta, expected: AgentTeamInboxDelta, transfers: readonly AgentTeamActivity[]): boolean {
    const byKey = new Map(transfers.map(activity => [`${activity.threadRef}:${activity.sequence}`, activity]))
    const normalize = (delta: AgentTeamInboxDelta): AgentTeamInboxDelta => {
      const { control: _control, ...rest } = delta
      return {
        ...rest,
        activityMarkers: {
          ...delta.activityMarkers,
          added: delta.activityMarkers.added.map(marker => byKey.has(`${marker.threadRef}:${marker.sequence}`)
            ? { ...marker, activityRef: `transfer:${marker.threadRef}:${marker.sequence}` as AgentTeamActivityRef } : marker),
        },
      }
    }
    if (!isDeepStrictEqual(normalize(actual), normalize(expected))) return false
    for (const marker of actual.activityMarkers.added) {
      const transfer = byKey.get(`${marker.threadRef}:${marker.sequence}`)
      if (transfer !== undefined && marker.activityRef !== transfer.activityRef) return false
    }
    return true
  }

  private accountabilityReturnsForCleanup(projection: Projection, memberId: AgentTeamMemberId | undefined, sequence: number,
    projectRefs: ReadonlySet<AgentTeamProjectRef> | undefined) {
    const members = memberId === undefined
      ? [...new Set([...projection.owners.values()].flatMap(owners => [...owners.keys()]))].sort()
      : [memberId]
    const returns = members.map(owner => this.accountabilityReturnsFrom(projection, owner, sequence, projectRefs))
    return { transfers: returns.flatMap(item => item.transfers), tasks: returns.flatMap(item => item.tasks),
      threads: returns.flatMap(item => item.threads), markers: returns.flatMap(item => item.markers) }
  }

  private validateAccountabilityReturns(
    data: { readonly transfers: readonly AgentTeamTaskActivity[] },
    expected: { readonly transfers: readonly AgentTeamTaskActivity[] },
    projection: Projection,
    refs: Set<string>,
  ): void {
    if (data.transfers.length !== expected.transfers.length || data.transfers.some((activity, index) => {
      const other = expected.transfers[index]
      return other === undefined || activity.kind !== other.kind || activity.taskRef !== other.taskRef || activity.threadRef !== other.threadRef
        || activity.actor !== other.actor || activity.sequence !== other.sequence || activity.from !== other.from || activity.to !== other.to
    })) throw new Error('invalid accountable return to Human')
    for (const activity of data.transfers) {
      const task = projection.tasks.get(activity.taskRef)
      if (activity.kind !== 'transfer' || activity.from !== task?.accountable || activity.to !== AGENT_TEAM_HUMAN_MEMBER_ID
        || activity.actor !== AGENT_TEAM_HUMAN_MEMBER_ID || activity.threadRef !== task?.threadRef) throw new Error('invalid accountable transfer Activity')
      this.addRef(refs, activity.activityRef)
    }
  }

  private validateMessageInbox(operation: AgentTeamMessageSentOperation | AgentTeamThreadRepliedOperation, projection: Projection): void {
    const { message, mentions } = operation.data
    const mentionedAgents = mentions.filter(memberId => projection.members.has(memberId))
    const v2 = projection.rulesVersion >= 2
    // Top-level mentions are open to every actor; only a Member reply may not
    // pull an unfollowed Member into an existing Thread. Version 2 has no such invitation rule.
    if (!v2 && operation.actor.kind === 'member' && operation.kind === 'team/thread-replied'
      && mentionedAgents.some(memberId => !this.everParticipatedFrom(projection, message.threadRef, memberId))) {
      throw new Error('invalid Agent mention projection')
    }
    if (v2 && message.replyToMessageRef !== undefined) {
      const parent = projection.messagesByRef.get(message.replyToMessageRef)
      if (parent === undefined || parent.threadRef !== message.threadRef
        || (parent.sender !== message.sender && !mentions.includes(parent.sender))) throw new Error('invalid Message reply target')
    }
    const started = v2 ? []
      : operation.kind === 'team/message-sent'
        ? [this.startAttention(message.sender, message.threadRef, message.sequence, 'mention'),
          ...mentionedAgents.map(memberId => this.startAttention(memberId, message.threadRef, message.sequence, 'mention'))]
        : mentionedAgents.filter(memberId => !this.isFollowingFrom(projection, message.threadRef, memberId))
          .map(memberId => this.startAttention(memberId, message.threadRef, message.sequence, 'mention'))
    const markers = mentions.map(memberId => Object.freeze({ memberId, threadRef: message.threadRef,
      messageRef: message.messageRef, sequence: message.sequence }))
    const expected = this.inboxDelta(started, [], markers)
    if (!isDeepStrictEqual(operation.data.inbox, expected)) throw new Error('invalid Message inbox projection')
  }

  private validateMentions(
    mentions: readonly AgentTeamMemberId[],
    message: Pick<AgentTeamMessage, 'sender' | 'projectRef'>,
    projection: Projection,
  ): void {
    if (mentions.includes(message.sender) || !this.sameList(mentions, [...new Set(mentions)].sort())) throw new Error('invalid Message mentions')
    for (const memberId of mentions) if (!this.validMentionTarget(projection, message.projectRef, memberId)) throw new Error('invalid Message mention target')
  }

  private validMentionTarget(projection: Projection, projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): boolean {
    if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) return true
    const member = projection.members.get(memberId)
    const projectWorkspaceId = projection.projects.get(projectRef)?.workspaceId
    return member !== undefined && member.state !== 'inactive' && member.state !== 'archived'
      && projectWorkspaceId !== undefined && this.participatesInFrom(projection, memberId, projectWorkspaceId)
  }

  /**
   * Apply one committed operation to the live projection, then advance the
   * version shared-projection consumers compare against — but only when the
   * operation invalidated a scope somebody could refetch. Private read progress
   * and audit-only records (`changeScopesOf` derives no scope for them) leave it
   * where it was, so one Member's Thread read cannot make a parked Client
   * believe that something it watches changed.
   */
  private applyAndAdvanceProjectionVersion(operation: AgentTeamOperation): void {
    this.applyTo(this.state, operation)
    const scopes = this.changeScopesOf(operation)
    if (scopes === undefined || scopes.length !== 0) this.projectionVersion = operation.sequence
  }

  private applyTo(target: Projection, operation: AgentTeamOperation): void {
    target.ordered.push(operation)
    target.occurredAtBySequence.set(operation.sequence, operation.occurredAt)
    target.byRequest.set(operation.requestId, operation)
    target.byOperation.set(operation.operationId, operation)
    if (operation.kind === 'team/initialized') return
    if (isAuditOnlyOperation(operation)) return
    if (operation.kind === 'team/project-created') {
      target.projects.set(operation.data.project.projectRef, operation.data.project)
      target.memberships.set(operation.data.project.projectRef, new Set(operation.data.memberIds))
      return
    }
    if (operation.kind === 'team/member-added') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      // Creation seeds the first Workspace participation; member.workspaceId
      // stays the default Workspace the Session roots in, immutable after add.
      target.participations.set(operation.data.member.memberId, new Set([operation.data.member.workspaceId]))
      for (const projectRef of operation.data.projectRefs) this.addMembership(target, projectRef, operation.data.member.memberId)
      const initialProfile = operation.data.initialProfile
      if (initialProfile?.modelOverride !== undefined) {
        target.profileModelOverrides.set(operation.data.member.memberId, initialProfile.modelOverride)
      }
      if (initialProfile !== undefined) {
        target.agentProfiles.set(initialProfile.profile.profileId, initialProfile.profile)
        target.agentProfileRevisions.set(initialProfile.revision.revisionId, initialProfile.revision)
        target.desiredProfiles.set(initialProfile.desired.memberId, initialProfile.desired)
      }
      return
    }
    if (operation.kind === 'team/member-suspended' || operation.kind === 'team/member-resumed') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      return
    }
    if (operation.kind === 'team/member-session-renewed') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      target.sessionTransitions.set(operation.data.member.memberId, {
        previousSessionId: operation.data.previousSessionId,
        targetSessionId: operation.data.member.sessionId,
      })
      return
    }
    if (operation.kind === 'team/rules-version-adopted') {
      target.rulesVersion = operation.data.version
      return
    }
    if (operation.kind === 'team/project-owner-added') {
      const owners = target.owners.get(operation.data.projectRef) ?? new Map<AgentTeamMemberId, number>()
      owners.set(operation.data.memberId, operation.sequence)
      target.owners.set(operation.data.projectRef, owners)
      this.recordNamed(target, operation.data.projectRef, [operation.data.memberId])
      this.appendMainActivity(target, operation.data.activity)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/project-owner-removed') {
      target.owners.get(operation.data.projectRef)?.delete(operation.data.memberId)
      // A removed owner was named in this Project's Main stream, so it stays a member.
      this.recordNamed(target, operation.data.projectRef, [operation.data.memberId])
      this.appendMainActivity(target, operation.data.activity)
      this.applyReleaseSnapshot(target, operation, { ...operation.data, claims: [], activities: [] }, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-session-recycled') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      target.sessionTransitions.set(operation.data.member.memberId, {
        previousSessionId: operation.data.previousSessionId,
        targetSessionId: operation.data.member.sessionId,
        ...(operation.data.inputFromSeq === undefined ? {} : { inputFromSeq: operation.data.inputFromSeq }),
      })
      return
    }
    if (operation.kind === 'team/member-session-rolled-over') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      target.sessionTransitions.set(operation.data.member.memberId, {
        previousSessionId: operation.data.previousSessionId,
        targetSessionId: operation.data.member.sessionId,
      })
      return
    }
    if (operation.kind === 'team/project-updated') {
      target.projects.set(operation.data.project.projectRef, operation.data.project)
      return
    }
    if (operation.kind === 'team/member-updated') {
      const prior = target.members.get(operation.data.member.memberId)
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      // A model change through the config path is an accepted target change
      // too: the version must advance or a stale fence would pass. The config
      // path has no separate receipt semantics; the operation's own ref serves.
      if (prior !== undefined && !isDeepStrictEqual(modelTargetOf(prior), modelTargetOf(operation.data.member))) {
        target.modelTargetVersions.set(operation.data.member.memberId, (target.modelTargetVersions.get(operation.data.member.memberId) ?? 0) + 1)
        target.modelTargetReceipts.set(operation.data.member.memberId, modelTargetReceiptOf(operation.operationId))
      }
      return
    }
    if (operation.kind === 'team/member-tool-selection-submitted' || operation.kind === 'team/member-tool-adopted'
      || operation.kind === 'team/member-tool-selection-replaced') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      return
    }
    if (operation.kind === 'team/member-model-target-submitted') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      target.explicitModelTargets.add(operation.data.member.memberId)
      target.modelTargetVersions.set(operation.data.member.memberId, operation.data.targetVersion)
      target.modelTargetReceipts.set(operation.data.member.memberId, operation.data.receipt)
      return
    }
    if (operation.kind === 'team/member-management-granted') {
      target.managementGrants.set(operation.data.grant.grantRef, operation.data.grant)
      return
    }
    if (operation.kind === 'team/member-management-revoked') {
      target.managementGrants.delete(operation.data.grantRef)
      return
    }
    if (operation.kind === 'team/member-managed-model-updated') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      target.modelTargetVersions.set(operation.data.member.memberId, operation.data.targetVersion)
      target.modelTargetReceipts.set(operation.data.member.memberId, operation.data.receipt)
      return
    }
    if (operation.kind === 'team/route-admission-prepared') {
      // One durable attempt identity opens (or is unchanged on replay): the
      // attempt's phase, cutoff, and pending input identities ride along.
      target.routeAttempts.set(operation.data.attempt.attemptId, {
        attempt: operation.data.attempt,
        workspaceId: operation.data.workspaceId,
        phase: operation.data.phase,
        sessionCutoffSeq: operation.data.sessionCutoffSeq,
        turn: operation.data.turn,
        step: operation.data.step,
        ...(operation.data.range === undefined ? {} : { range: operation.data.range }),
        pendingMessageIds: operation.data.pendingMessageIds,
        status: 'prepared',
      })
      return
    }
    if (operation.kind === 'team/route-admission-stopped') {
      // A stopped-before-effect attempt is terminal and preempts any later
      // effect record for the same identity.
      const prior = this.routeAttemptAt(target, operation.data.attempt.attemptId, 'prepare')
      target.routeAttempts.set(prior.attempt.attemptId, { ...prior, status: 'stopped', detail: operation.data.detail })
      return
    }
    if (operation.kind === 'team/route-migration-committed') {
      // The real compaction is associated with its attempt: only the exact
      // transaction the operation names counts, and the association never
      // asserts the summary content itself.
      const prior = this.routeAttemptAt(target, operation.data.attempt.attemptId, 'prepare')
      target.routeAttempts.set(prior.attempt.attemptId, {
        ...prior,
        status: 'committed',
        compactionId: operation.data.compactionId,
        startSeq: operation.data.startSeq,
        endSeq: operation.data.endSeq,
        flushParticipated: operation.data.flushParticipated,
      })
      return
    }
    if (operation.kind === 'team/route-request-associated') {
      // A real ordinary request associates with its attempt by the settlement
      // that proves the call, plus the header in force at that moment.
      const prior = this.routeAttemptForAssociationFold(target, operation.data.attempt.attemptId)
      target.routeAttempts.set(prior.attempt.attemptId, {
        ...prior,
        status: 'associated',
        settlementType: operation.data.settlementType,
        settlementSeq: operation.data.settlementSeq,
        headerSeq: operation.data.headerSeq,
      })
      return
    }
    if (operation.kind === 'team/route-admission-cancelled') {
      const prior = this.routeAttemptAt(target, operation.data.attempt.attemptId, 'prepare')
      target.routeAttempts.set(prior.attempt.attemptId, { ...prior, status: 'cancelled', detail: operation.data.detail })
      return
    }
    if (operation.kind === 'team/route-admission-recovered') {
      const prior = target.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || prior.status !== 'paused') throw new Error(`the route record for attempt '${operation.data.attempt.attemptId}' names no current pause`)
      target.routeAttempts.set(prior.attempt.attemptId, { ...prior, status: 'recovered', detail: operation.data.detail })
      return
    }
    if (operation.kind === 'team/route-admission-paused') {
      // A pause is a durable terminal state of one attempt, with its structured stage.
      const prior = this.routeAttemptAt(target, operation.data.attempt.attemptId, 'prepare')
      target.routeAttempts.set(prior.attempt.attemptId, {
        ...prior, status: 'paused', stage: operation.data.stage, detail: operation.data.detail,
        ...(operation.data.dispatched === undefined ? {} : { dispatched: operation.data.dispatched }),
        // The record's own order, derived here so a replayed row needs no backfill.
        pausedSequence: operation.sequence,
      })
      return
    }
    if (operation.kind === 'team/route-admission-abandoned') {
      // The user's explicit abandonment resolves whichever the fold still holds open:
      // an attempt no verdict ever reached, prepared or paused. A known outcome is never abandonable.
      const prior = target.routeAttempts.get(operation.data.attempt.attemptId)
      if (prior === undefined || (prior.status !== 'prepared' && prior.status !== 'paused')) {
        throw new Error(`the abandonment for attempt '${operation.data.attempt.attemptId}' names no attempt this ledger holds open`)
      }
      target.routeAttempts.set(prior.attempt.attemptId, { ...prior, status: 'abandoned', detail: operation.data.detail })
      return
    }
    if (operation.kind === 'team/project-member-added') {
      this.addMembership(target, operation.data.projectRef, operation.data.memberId)
      return
    }
    if (operation.kind === 'team/project-member-removed') {
      target.memberships.get(operation.data.projectRef)?.delete(operation.data.memberId)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-workspace-joined') {
      const workspaces = target.participations.get(operation.data.memberId) ?? new Set<WorkspaceId>()
      workspaces.add(operation.data.workspaceId)
      target.participations.set(operation.data.memberId, workspaces)
      return
    }
    if (operation.kind === 'team/member-workspace-left') {
      target.participations.get(operation.data.memberId)?.delete(operation.data.workspaceId)
      // Departure ends Project memberships inside the left Workspace — unlike
      // archival, which keeps them hidden for a possible restore.
      for (const project of target.projects.values()) {
        if (project.workspaceId !== operation.data.workspaceId) continue
        target.memberships.get(project.projectRef)?.delete(operation.data.memberId)
        target.owners.get(project.projectRef)?.delete(operation.data.memberId)
      }
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/project-archived') {
      // Archival keeps Memberships: hidden state, not departure — a future
      // restore returns every Member to the Project. Visibility filters by
      // project state instead.
      target.projects.set(operation.data.project.projectRef, operation.data.project)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-removed') {
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      for (const membership of target.memberships.values()) membership.delete(operation.data.member.memberId)
      for (const owners of target.owners.values()) owners.delete(operation.data.member.memberId)
      target.modelTargetVersions.delete(operation.data.member.memberId)
      target.modelTargetReceipts.delete(operation.data.member.memberId)
      target.explicitModelTargets.delete(operation.data.member.memberId)
      this.dropMainAttention(target, operation.data.member.memberId)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/member-archived') {
      // Archival keeps Memberships: hidden state, not departure — a future
      // restore returns the Member to its Projects. Visibility filters by
      // member state instead. Ownership is a responsibility, not membership: it ends here.
      target.members.set(operation.data.member.memberId, projectMember(operation.data.member))
      for (const owners of target.owners.values()) owners.delete(operation.data.member.memberId)
      this.dropMainAttention(target, operation.data.member.memberId)
      this.applyReleaseSnapshot(target, operation, operation.data, operation.occurredAt)
      return
    }
    if (operation.kind === 'team/thread-promoted') {
      this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      this.recordTaskSnapshot(target, operation.data.task.taskRef, operation.data.task, operation.sequence)
      if (operation.data.whiteboard !== undefined) target.taskWhiteboards.set(operation.data.task.taskRef, operation.data.whiteboard)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordTaskNumber(target, operation.data.task)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
      const { message, mentions } = operation.data
      this.recordMentions(target, message.messageRef, message.projectRef, mentions)
      this.appendMessageFact(target, message, mentions, message.occurredAt ?? operation.occurredAt)
      if (operation.data.task !== undefined) this.recordTaskSnapshot(target, operation.data.task.taskRef, operation.data.task, operation.sequence)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      if (message.topLevel) {
        target.projectRefByThread.set(message.threadRef, message.projectRef)
        // The anchor is the Thread's first topLevel Message; a later topLevel
        // Message must not displace it.
        if (!target.anchorByThread.has(message.threadRef)) target.anchorByThread.set(message.threadRef, message)
      }
      // Only message-sent mints a Task ordinal; thread-replied may echo the
      // Task without renumbering it.
      if (operation.kind === 'team/message-sent' && operation.data.task !== undefined) this.recordTaskNumber(target, operation.data.task)
      if (operation.kind === 'team/message-sent') this.appendMainSource(target, message.projectRef, { kind: 'thread', sequence: message.sequence, threadRef: message.threadRef, unreadable: false })
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/thread-started') {
      const { anchor, mentions, task, thread } = operation.data
      this.recordMentions(target, anchor.messageRef, anchor.projectRef, mentions)
      this.appendMessageFact(target, anchor, mentions, anchor.occurredAt ?? operation.occurredAt)
      if (operation.data.activity !== undefined) this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      if (task !== undefined) {
        this.recordTaskSnapshot(target, task.taskRef, task, operation.sequence)
        this.recordTaskNumber(target, task)
        if (operation.data.whiteboard !== undefined) target.taskWhiteboards.set(task.taskRef, operation.data.whiteboard)
      }
      target.threads.set(thread.threadRef, thread)
      target.projectRefByThread.set(anchor.threadRef, anchor.projectRef)
      target.anchorByThread.set(anchor.threadRef, anchor)
      this.appendMainSource(target, anchor.projectRef, { kind: 'thread', sequence: anchor.sequence, threadRef: anchor.threadRef,
        unreadable: operation.data.kind === 'discussion', hidden: task !== undefined && task.sourceThreadRefs.length > 0 })
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/main-message-posted') {
      const { message, mentions } = operation.data
      this.recordMentions(target, message.messageRef, message.projectRef, mentions)
      this.appendMainSource(target, message.projectRef, { kind: 'message', sequence: message.sequence, message })
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/main-stream-read') {
      // The reader's own Main stream Attention row is the watermark: the delta
      // carries it, so replay re-derives the same standing without an owner test.
      // The Human's attention is derived, so its read watermark is the one piece
      // the projection stores.
      if (operation.data.memberId === AGENT_TEAM_HUMAN_MEMBER_ID) {
        const floor = this.humanMainAttentionFrom(target, operation.data.projectRef)?.readThroughSequence ?? 0
        target.humanMainWatermarks.set(operation.data.projectRef, Math.max(floor, operation.data.readThroughSequence))
      }
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/claim-created' || operation.kind === 'team/claim-done' || operation.kind === 'team/claim-released') {
      if (operation.kind === 'team/claim-created') target.claimCreatedSequenceByRef.set(operation.data.claim.claimRef, operation.sequence)
      this.upsertClaimKeepingPosition(target, operation.data.claim)
      this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      this.recordTaskSnapshot(target, operation.data.task.taskRef, operation.data.task, operation.sequence)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/task-changed' || operation.kind === 'team/task-accountable-changed') {
      if (operation.kind === 'team/task-changed') for (const claim of operation.data.claims) this.upsertClaimKeepingPosition(target, claim)
      this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      this.recordTaskSnapshot(target, operation.data.task.taskRef, operation.data.task, operation.sequence)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/task-whiteboard-changed') {
      if (operation.data.activity !== undefined) this.appendActivityFact(target, operation.data.activity, operation.occurredAt)
      target.taskWhiteboards.set(operation.data.taskRef, operation.data.whiteboard)
      target.threads.set(operation.data.thread.threadRef, operation.data.thread)
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/reminder-raised') {
      const key = reminderEpisodeKey(operation.data.taskRef, operation.data.kind, operation.data.recipient, operation.data.baselineSequence)
      target.reminderEpisodes.set(key, operation)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/control-read') {
      // A narrow control read moves only the reader's own receipts: it observes
      // no Attention and revises no Thread, Task or Project.
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/thread-attention-changed' || operation.kind === 'team/thread-read') {
      this.recordAttentionObservations(target, operation, operation.data.inbox)
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/main-attention-changed') {
      // A Main stream Attention row is private state, not an observation log:
      // only the delta moves, so replay re-derives the same standing.
      this.applyInboxDelta(target, operation.data.inbox)
      return
    }
    if (operation.kind === 'team/member-session-reset-intent') {
      const { memberId: resetMemberId, workspaceId: resetWorkspaceId, previousSessionId, previousGeneration, successorSessionId, droppedInputIds, liveBefore, dropped } = operation.data
      const resetKey = bindingKey(resetMemberId, resetWorkspaceId)
      target.sessionResets.set(resetKey, [...(target.sessionResets.get(resetKey) ?? []), {
        memberId: resetMemberId, workspaceId: resetWorkspaceId, previousSessionId, previousGeneration, successorSessionId, droppedInputIds, liveBefore, dropped,
      }])
      return
    }
    if (operation.kind === 'team/member-binding-created') {
      const { binding } = operation.data
      target.executionBindings.set(bindingKey(binding.memberId, binding.workspaceId), binding)
      return
    }
    if (operation.kind === 'team/member-binding-suspended' || operation.kind === 'team/member-binding-resumed') {
      const { binding } = operation.data
      target.executionBindings.set(bindingKey(binding.memberId, binding.workspaceId), binding)
      return
    }
    if (operation.kind === 'team/member-binding-replaced' || operation.kind === 'team/member-binding-retired'
      || operation.kind === 'team/member-execution-discarded') {
      const { binding } = operation.data
      const key = bindingKey(binding.memberId, binding.workspaceId)
      target.executionBindings.set(key, binding)
      if (operation.kind === 'team/member-binding-replaced') {
        target.resetSettlements.set(resetSettlementKey(key, operation.data.previousSessionId, operation.data.previousGeneration), binding.currentSessionId)
      }
      return
    }
    if (operation.kind === 'team/member-binding-recycled') {
      const { binding, member, previousSessionId, inputFromSeq } = operation.data
      target.executionBindings.set(bindingKey(binding.memberId, binding.workspaceId), binding)
      target.bindingRecycles.set(bindingKey(binding.memberId, binding.workspaceId), operation)
      target.members.set(member.memberId, projectMember(member))
      target.sessionTransitions.set(member.memberId, {
        previousSessionId,
        targetSessionId: binding.currentSessionId,
        ...(inputFromSeq === undefined ? {} : { inputFromSeq }),
      })
      return
    }
    if (operation.kind === 'team/agent-profile-created' || operation.kind === 'team/agent-profile-revised') {
      const { profile, revision } = operation.data
      target.agentProfiles.set(profile.profileId, profile)
      target.agentProfileRevisions.set(revision.revisionId, revision)
      return
    }
    if (operation.kind === 'team/member-desired-profile-set') {
      const { desired, adoption, projection } = operation.data
      if (adoption !== undefined) {
        target.agentProfiles.set(adoption.profile.profileId, adoption.profile)
        target.agentProfileRevisions.set(adoption.revision.revisionId, adoption.revision)
      }
      target.desiredProfiles.set(desired.memberId, desired)
      if (projection !== undefined) {
        const member = target.members.get(desired.memberId)
        if (member === undefined) throw new Error(`a desired-profile projection names Agent Member '${desired.memberId}', which this ledger has no row for`)
        target.members.set(desired.memberId, memberWithProjection(member, projection))
        target.modelTargetVersions.set(desired.memberId, projection.targetVersion)
        if (projection.receipt === undefined) target.modelTargetReceipts.delete(desired.memberId)
        else target.modelTargetReceipts.set(desired.memberId, projection.receipt)
      }
      return
    }
    if (operation.kind === 'team/task-checkpoint-recorded' || operation.kind === 'team/task-attempt-recorded'
      || operation.kind === 'team/task-artifact-recorded' || operation.kind === 'team/task-rejection-recorded'
      || operation.kind === 'team/task-manifest-recorded') {
      const held = target.taskContexts.get(operation.data.taskRef)
      const base = held ?? Object.freeze({ taskRef: operation.data.taskRef, checkpoints: [], attempts: [], artifacts: [], rejections: [], manifests: [] })
      const appended = operation.kind === 'team/task-checkpoint-recorded'
        ? { ...base, checkpoints: [...base.checkpoints, operation.data.checkpoint] }
        : operation.kind === 'team/task-attempt-recorded'
          ? { ...base, attempts: [...base.attempts, operation.data.attempt] }
          : operation.kind === 'team/task-artifact-recorded'
            ? { ...base, artifacts: [...base.artifacts, operation.data.artifact] }
            : operation.kind === 'team/task-manifest-recorded'
              ? { ...base, manifests: [...base.manifests, operation.data.manifest] }
              : { ...base, rejections: [...base.rejections, operation.data.rejection] }
      target.taskContexts.set(operation.data.taskRef, Object.freeze(appended))
      return
    }
    if (operation.kind === 'team/member-profile-adopted') {
      const { profile, revision, desired, adoption } = operation.data
      if (adoption !== undefined) {
        target.agentProfiles.set(adoption.profile.profileId, adoption.profile)
        target.agentProfileRevisions.set(adoption.revision.revisionId, adoption.revision)
      }
      target.agentProfiles.set(profile.profileId, profile)
      target.agentProfileRevisions.set(revision.revisionId, revision)
      target.desiredProfiles.set(desired.memberId, desired)
      return
    }
    assertUnhandledKind(operation)
  }

  /**
   * Replay the departure snapshot a releasing operation carries. The listed
   * order is replay semantics: an Activity references a Claim, and the inbox
   * delta reads the Tasks and Threads. Each caller still applies its own
   * identifying writes (member, membership, project) around this call.
   */
  private applyReleaseSnapshot(
    target: Projection,
    operation: AgentTeamOperation,
    data: AgentTeamReleaseSnapshot,
    occurredAt: string,
  ): void {
    this.applyReleasedClaims(target, data.claims)
    this.applyReleasedActivities(target, [...data.activities, ...data.transfers], occurredAt)
    this.applyReleasedTargets(target, data.tasks, data.threads, operation.sequence)
    this.applyReleasedInbox(target, operation, data.inbox)
  }

  private applyReleasedClaims(target: Projection, claims: readonly AgentTeamClaim[]): void {
    for (const claim of claims) this.upsertClaimKeepingPosition(target, claim)
  }

  private applyReleasedActivities(target: Projection, activities: readonly AgentTeamActivity[], occurredAt: string): void {
    for (const activity of activities) this.appendActivityFact(target, activity, occurredAt)
  }

  private applyReleasedTargets(target: Projection, tasks: readonly AgentTeamTask[], threads: readonly AgentTeamThread[], sequence: number): void {
    for (const task of tasks) this.recordTaskSnapshot(target, task.taskRef, task, sequence)
    for (const thread of threads) target.threads.set(thread.threadRef, thread)
  }

  private applyReleasedInbox(target: Projection, operation: AgentTeamOperation, inbox: AgentTeamInboxDelta): void {
    this.recordAttentionObservations(target, operation, inbox)
    this.applyInboxDelta(target, inbox)
  }

  /** Facts arrive in ledger sequence order, so global and per-thread lists stay sorted by append only. */
  private appendMessageFact(
    target: Pick<Projection, 'orderedFacts' | 'factsByThread' | 'messageCountByThread' | 'messagesByRef' | 'threadsByWriter'>,
    message: AgentTeamMessage,
    mentions: readonly AgentTeamMemberId[],
    occurredAt: string,
  ): void {
    const fact: AgentTeamThreadFact = Object.freeze({ kind: 'message', sequence: message.sequence, message, mentions, occurredAt })
    target.orderedFacts.push(fact)
    const facts = target.factsByThread.get(message.threadRef) ?? []
    facts.push(fact)
    target.factsByThread.set(message.threadRef, facts)
    target.messageCountByThread.set(message.threadRef, (target.messageCountByThread.get(message.threadRef) ?? 0) + 1)
    // The ref index is written in this same step, so it is exactly the set of
    // replayed Messages: a validator lookup can never reach a later record.
    target.messagesByRef.set(message.messageRef, message)
    // Participation is indexed per writer as the fact lands, so the Human
    // recent slice asks who wrote where without scanning the whole ledger.
    const written = target.threadsByWriter.get(message.sender) ?? new Set<AgentTeamThreadRef>()
    written.add(message.threadRef)
    target.threadsByWriter.set(message.sender, written)
  }

  private appendActivityFact(target: Pick<Projection, 'orderedFacts' | 'factsByThread'>, activity: AgentTeamActivity, occurredAt: string): void {
    const fact: AgentTeamThreadFact = Object.freeze({ kind: 'activity', sequence: activity.sequence, activity, occurredAt })
    target.orderedFacts.push(fact)
    const facts = target.factsByThread.get(activity.threadRef) ?? []
    facts.push(fact)
    target.factsByThread.set(activity.threadRef, facts)
  }

  /** Display ordinals are a per-Project creation counter; the workspace filter happens at read time. */
  private recordTaskNumber(target: Projection, task: AgentTeamTask): void {
    const ordinal = (target.taskCountByProject.get(task.projectRef) ?? 0) + 1
    target.taskCountByProject.set(task.projectRef, ordinal)
    target.taskNumberByTask.set(task.taskRef, ordinal)
  }

  /** One shared bucket for a Task's Claims, created on first write. */
  private claimBucketFor(target: Projection, taskRef: AgentTeamTaskRef): AgentTeamClaim[] {
    const bucket = target.claimsByTask.get(taskRef)
    if (bucket !== undefined) return bucket
    const created: AgentTeamClaim[] = []
    target.claimsByTask.set(taskRef, created)
    return created
  }

  /**
   * Write one Claim into the projection and its Task bucket, keeping the
   * position a Claim already holds: read projections paginate by bucket order,
   * so an update must not move its Claim to the end.
   */
  private upsertClaimKeepingPosition(target: Projection, claim: AgentTeamClaim): void {
    target.claims.set(claim.claimRef, claim)
    const bucket = this.claimBucketFor(target, claim.taskRef)
    const known = bucket.findIndex(entry => entry.claimRef === claim.claimRef)
    if (known === -1) bucket.push(claim); else bucket[known] = claim
  }

  /**
   * Replay-order Attention observations, appended from committed Inbox deltas
   * only (the hypothetical read projection applies its delta directly).
   *
   * Removals are evaluated before sets, exactly like the scan's loop order. A
   * removal records only when Attention existed, and a set records unless it is
   * the Thread-creating Message (initial Attention) or merely advances the same
   * follow's watermark.
   */
  private recordAttentionObservations(target: Projection, operation: AgentTeamOperation, delta: AgentTeamInboxDelta): void {
    if (delta.attention.removed.length === 0 && delta.attention.set.length === 0) return
    const retired = this.recordUnfollowObservations(target, operation, delta.attention.removed)
    this.recordFollowObservations(target, operation, delta.attention.set, retired)
  }

  /** Append one `unfollow` per removal that had Attention to end; returns the keys that ended. */
  private recordUnfollowObservations(
    target: Projection,
    operation: AgentTeamOperation,
    removed: AgentTeamInboxDelta['attention']['removed'],
  ): ReadonlySet<string> {
    const retired = new Set<string>()
    for (const key of removed) {
      retired.add(this.attentionKey(key.memberId, key.threadRef))
      if (!target.attention.has(this.attentionKey(key.memberId, key.threadRef))) continue
      this.appendObservation(target, key.threadRef, { sequence: operation.sequence, memberId: key.memberId, action: 'unfollow' })
    }
    return retired
  }

  /** Append one `follow` for each set that starts a new Attention rather than restating an existing one. */
  private recordFollowObservations(
    target: Projection,
    operation: AgentTeamOperation,
    set: AgentTeamInboxDelta['attention']['set'],
    retired: ReadonlySet<string>,
  ): void {
    for (const next of set) {
      const prior = retired.has(this.attentionKey(next.memberId, next.threadRef)) ? undefined : target.attention.get(this.attentionKey(next.memberId, next.threadRef))
      if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-started' || (prior !== undefined && prior.startSequence === next.startSequence)) continue
      this.appendObservation(target, next.threadRef, { sequence: operation.sequence, memberId: next.memberId, action: 'follow' })
    }
  }

  private appendObservation(target: Projection, threadRef: AgentTeamThreadRef, observation: AgentTeamAttentionObservation): void {
    const observations = target.observationsByThread.get(threadRef) ?? []
    observations.push(Object.freeze(observation))
    target.observationsByThread.set(threadRef, observations)
  }

  private applyInboxDelta(target: Projection, delta: AgentTeamInboxDelta): void {
    for (const key of delta.attention.removed) {
      target.attention.delete(this.attentionKey(key.memberId, key.threadRef))
      const followers = target.attentionByThread.get(key.threadRef)
      if (followers !== undefined) {
        followers.delete(key.memberId)
        if (followers.size === 0) target.attentionByThread.delete(key.threadRef)
      }
      const threads = target.attentionThreadsByMember.get(key.memberId)
      if (threads !== undefined) {
        threads.delete(key.threadRef)
        if (threads.size === 0) target.attentionThreadsByMember.delete(key.memberId)
      }
    }
    for (const attention of delta.attention.set) {
      target.attention.set(this.attentionKey(attention.memberId, attention.threadRef), attention)
      const followers = target.attentionByThread.get(attention.threadRef) ?? new Set<AgentTeamMemberId>()
      followers.add(attention.memberId)
      target.attentionByThread.set(attention.threadRef, followers)
      const threads = target.attentionThreadsByMember.get(attention.memberId) ?? new Set<AgentTeamThreadRef>()
      threads.add(attention.threadRef)
      target.attentionThreadsByMember.set(attention.memberId, threads)
    }
    for (const marker of delta.directMarkers.removed) {
      target.directMarkers.delete(this.directMarkerKey(marker))
      this.removeBucketedMarker(target.directMarkersByMember, marker.memberId, marker.threadRef, this.directMarkerKey(marker), candidate => this.directMarkerKey(candidate))
    }
    for (const marker of delta.directMarkers.added) {
      target.directMarkers.set(this.directMarkerKey(marker), marker)
      this.insertBucketedMarker(target.directMarkersByMember, marker.memberId, marker.threadRef, marker)
    }
    for (const marker of delta.activityMarkers.removed) {
      target.activityMarkers.delete(this.activityMarkerKey(marker))
      this.removeBucketedMarker(target.activityMarkersByMember, marker.memberId, marker.threadRef, this.activityMarkerKey(marker), candidate => this.activityMarkerKey(candidate))
    }
    for (const marker of delta.activityMarkers.added) {
      target.activityMarkers.set(this.activityMarkerKey(marker), marker)
      this.insertBucketedMarker(target.activityMarkersByMember, marker.memberId, marker.threadRef, marker)
    }
    for (const marker of delta.reminderMarkers?.removed ?? []) {
      target.reminderMarkers.delete(reminderMarkerKey(marker))
      this.removeBucketedMarker(target.reminderMarkersByMember, marker.memberId, marker.threadRef, reminderMarkerKey(marker), reminderMarkerKey)
    }
    for (const marker of delta.reminderMarkers?.added ?? []) {
      target.reminderMarkers.set(reminderMarkerKey(marker), marker)
      this.insertBucketedMarker(target.reminderMarkersByMember, marker.memberId, marker.threadRef, marker)
    }
    for (const marker of delta.mainMarkers?.removed ?? []) {
      target.mainMarkers.delete(mainMarkerKey(marker))
      this.removeBucketedMarker(target.mainMarkersByMember, marker.memberId, marker.projectRef, mainMarkerKey(marker), candidate => mainMarkerKey(candidate))
    }
    for (const marker of delta.mainMarkers?.added ?? []) {
      target.mainMarkers.set(mainMarkerKey(marker), marker)
      this.insertBucketedMarker(target.mainMarkersByMember, marker.memberId, marker.projectRef, marker)
    }
    for (const key of delta.mainAttention?.removed ?? []) {
      target.mainAttention.delete(mainAttentionKey(key.memberId, key.projectRef))
    }
    for (const attention of delta.mainAttention?.set ?? []) {
      target.mainAttention.set(mainAttentionKey(attention.memberId, attention.projectRef), attention)
    }
    for (const fact of delta.control?.removed ?? []) {
      target.controlFacts.delete(controlFactKey(fact))
      if (fact.threadRef !== undefined) {
        this.removeBucketedMarker(target.controlFactsByMember, fact.memberId, fact.threadRef, controlFactKey(fact), controlFactKey)
      }
    }
    for (const fact of delta.control?.added ?? []) {
      target.controlFacts.set(controlFactKey(fact), fact)
      // Only a Thread-scoped fact belongs in the per-Thread bucket the Thread
      // read and the Inbox candidate walk consult; a Main stream fact is found
      // through the flat map alone.
      if (fact.threadRef !== undefined) this.insertBucketedMarker(target.controlFactsByMember, fact.memberId, fact.threadRef, fact)
    }
  }

  /** Structured mentions per Message, and the Project-wide set that feeds rules-version-2 membership. */
  private recordMentions(target: Projection, messageRef: AgentTeamMessageRef, projectRef: AgentTeamProjectRef, mentions: readonly AgentTeamMemberId[]): void {
    target.mentionsByMessage.set(messageRef, Object.freeze([...mentions]))
    this.recordNamed(target, projectRef, mentions)
  }

  private recordNamed(target: Projection, projectRef: AgentTeamProjectRef, memberIds: readonly AgentTeamMemberId[]): void {
    if (memberIds.length === 0) return
    const named = target.mentionedByProject.get(projectRef) ?? new Set<AgentTeamMemberId>()
    for (const memberId of memberIds) named.add(memberId)
    target.mentionedByProject.set(projectRef, named)
  }

  private recordTaskSnapshot(target: Projection, taskRef: AgentTeamTaskRef, task: AgentTeamTask, sequence: number): void {
    const previous = target.tasks.get(taskRef)
    target.tasks.set(taskRef, task)
    if (previous?.status !== task.status) target.taskStatusBaselines.set(taskRef, { status: task.status, sequence })
  }

  private appendMainSource(target: Projection, projectRef: AgentTeamProjectRef, source: MainSource): void {
    const sources = target.mainSourcesByProject.get(projectRef) ?? []
    sources.push(source)
    target.mainSourcesByProject.set(projectRef, sources)
    if (source.kind === 'message') target.mainSourceByRef.set(source.message.messageRef, source)
    if (source.kind === 'activity') target.mainSourceByRef.set(source.activity.activityRef, source)
  }

  private appendMainActivity(target: Projection, activity: AgentTeamMainActivity): void {
    this.appendMainSource(target, activity.projectRef, { kind: 'activity', sequence: activity.sequence, activity })
  }

  /** Departure ends every Main stream Attention this Member holds, as it ends its Thread Attention. */
  private dropMainAttention(target: Projection, memberId: AgentTeamMemberId): void {
    for (const key of [...target.mainAttention.keys()]) {
      if (key.startsWith(`${memberId}|`)) target.mainAttention.delete(key)
    }
  }

  /** Insert into the Member's Thread bucket keeping the sequence order the read path must see. */
  private insertBucketedMarker<K extends string, M extends { readonly sequence: number }>(
    index: Map<AgentTeamMemberId, Map<K, M[]>>,
    memberId: AgentTeamMemberId,
    threadRef: K,
    marker: M,
  ): void {
    const threads = index.get(memberId) ?? new Map<K, M[]>()
    index.set(memberId, threads)
    const bucket = threads.get(threadRef) ?? []
    threads.set(threadRef, bucket)
    let position = bucket.length
    while (position > 0 && bucket[position - 1]!.sequence > marker.sequence) position -= 1
    bucket.splice(position, 0, marker)
  }

  private removeBucketedMarker<K extends string, M>(
    index: Map<AgentTeamMemberId, Map<K, M[]>>,
    memberId: AgentTeamMemberId,
    threadRef: K,
    key: string,
    identityOf: (marker: M) => string,
  ): void {
    const threads = index.get(memberId)
    const bucket = threads?.get(threadRef)
    if (bucket === undefined) return
    const position = bucket.findIndex(item => identityOf(item) === key)
    if (position >= 0) bucket.splice(position, 1)
    if (bucket.length === 0) {
      threads!.delete(threadRef)
      if (threads!.size === 0) index.delete(memberId)
    }
  }

  private prepareRead(memberId: AgentTeamMemberId, workspaceId: WorkspaceId, request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined; selectedThroughSequence?: number | undefined }): PreparedRead {
    return this.prepareReadFrom(this.state, memberId, workspaceId, request)
  }

  /** Validate one Host-selected confirmation bound against the Thread it targets. */
  private threadReadSelection(revision: number, selected: number | undefined): number | undefined {
    if (selected === undefined) return undefined
    if (!Number.isInteger(selected) || selected < 0) throw new Error('selectedThroughSequence must be a non-negative integer')
    if (selected > revision) throw new Error(`selectedThroughSequence ${selected} exceeds Thread revision ${revision}`)
    return selected
  }

  /**
   * Derive the durable receipt of one Thread read from a prior projection: the
   * Thread it targeted, the watermark it reaches, the Attention row it writes
   * and the Inbox delta it consumes. This is the whole durable content of a
   * receipt-shaped read and the only thing `validateRecords` re-derives for
   * one; the picture derivation below builds on the same result, so the two can
   * never drift.
   */
  private prepareReadReceiptFrom(projection: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId, request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined; selectedThroughSequence?: number | undefined }): PreparedReadReceipt {
    const { task, thread, projectRef } = this.threadContextFrom(projection, workspaceId, request)
    if (memberId !== AGENT_TEAM_HUMAN_MEMBER_ID) {
      const member = projection.members.get(memberId)
      if (member === undefined || !this.participatesInProjectWorkspaceFrom(projection, projectRef, member.memberId)) {
        throw new Error(`Agent Member '${memberId}' is not authorized for Project '${projectRef}'`)
      }
      // Version-1 read receipts predate Project membership as a read gate.
      if (projection.rulesVersion >= 2) this.requireProjectMemberActorFrom(projection, { kind: 'member', memberId, handle: member.handle }, projectRef)
    }
    const selectedThroughSequence = this.threadReadSelection(thread.revision, request.selectedThroughSequence)
    const attention = this.attentionForFrom(projection, memberId, thread.threadRef)
    const unread = this.unreadForFrom(projection, memberId, thread.threadRef)
    // The default batch is fixed at 20. A Host selection only takes a prefix of
    // that batch, so a continuing reader can never skip an incomplete fact or
    // reach past the bounded batch in one read.
    const batch = selectedThroughSequence === undefined
      ? unread.slice(0, 20)
      : unread.slice(0, 20).filter(item => item.fact.sequence <= selectedThroughSequence)
    // Direct markers are sparse acknowledgements, not part of the contiguous
    // follower watermark. Consuming an old marker after a later follow must
    // never move that watermark backwards.
    const ordinaryUnread = batch.filter(item => item.fact.sequence >= (attention?.startSequence ?? Number.MAX_SAFE_INTEGER)
      && this.visibleToFollower(item.fact, memberId))
    const readThroughSequence = Math.max(attention?.readThroughSequence ?? 0, ordinaryUnread.at(-1)?.fact.sequence ?? 0)
    const nextAttention = attention === undefined || readThroughSequence === attention.readThroughSequence ? []
      : [Object.freeze({ ...attention, readThroughSequence })]
    const consumedDirectMarkers = new Set(batch.flatMap(item => item.direct && item.fact.kind === 'message'
      ? [this.directMarkerKey({ memberId, threadRef: thread.threadRef, messageRef: item.fact.message.messageRef })] : []))
    const consumed = this.frozenMarkerSnapshot(projection, memberId, thread.threadRef)
      .filter(marker => consumedDirectMarkers.has(this.directMarkerKey(marker)))
    const activityMarkers = this.activityMarkersForFrom(projection, memberId, thread.threadRef)
      .filter(marker => batch.some(item => item.fact.kind === 'activity' && item.fact.activity.activityRef === marker.activityRef))
    // A receipt is consumed by the same rule that consumes its Activity marker:
    // only when this read actually presented that Activity. A receipt whose fact
    // this read never reached — a truncated batch, another Thread, a Main read of
    // an unrelated Thread — stays unread.
    const consumedControlFacts = this.controlFactsForFrom(projection, memberId, thread.threadRef)
      .filter(fact => fact.activityRef !== undefined
        && batch.some(item => item.fact.kind === 'activity' && item.fact.activity.activityRef === fact.activityRef))
    // A selection that confirms no fact must not spend a Task reminder it never
    // reached. An unread-free read still confirms reminders as before, and a
    // selection that reaches at least one fact confirms them normally.
    const withholdsMarkers = selectedThroughSequence !== undefined && batch.length === 0 && unread.length > 0
    const reminderMarkers = withholdsMarkers ? [] : this.reminderMarkersForFrom(projection, memberId, thread.threadRef)
    const inbox = this.inboxDelta(nextAttention, [], [], consumed, [], activityMarkers, [], [], [], reminderMarkers, [], [], [], consumedControlFacts)
    return Object.freeze({ ...(task === undefined ? {} : { task }), thread, unread, batch,
      ...(selectedThroughSequence === undefined ? {} : { selectedThroughSequence }),
      reminders: this.remindersFor(memberId, thread.threadRef),
      ...(attention === undefined ? {} : { attentionBefore: attention }), readThroughSequence,
      ...(attention === undefined ? {} : { attention: nextAttention[0] ?? attention }),
      consumedDirectMarkers: Object.freeze(consumed), inbox })
  }

  /** Derive the only legal durable result of one Thread read from a prior projection. */
  private prepareReadFrom(projection: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId, request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined; selectedThroughSequence?: number | undefined }): PreparedRead {
    const receipt = this.prepareReadReceiptFrom(projection, memberId, workspaceId, request)
    const { task, thread } = receipt
    const anchor = this.threadAnchorFrom(projection, thread.threadRef)
    // The first read of a Thread after following also shows the bounded
    // background that preceded the follow, so a reader sees what they joined.
    const firstRead = receipt.attentionBefore !== undefined && receipt.attentionBefore.readThroughSequence < receipt.attentionBefore.startSequence
    const unreadFactKeys = new Set(receipt.unread.map(item => this.threadFactKey(item.fact)))
    const background = firstRead
      ? this.threadFactsFrom(projection, thread.threadRef)
        .filter((fact): fact is Extract<AgentTeamThreadFact, { kind: 'message' }> => fact.kind === 'message'
          && fact.sequence < receipt.attentionBefore!.startSequence)
        .map(fact => Object.freeze({ kind: 'message' as const, sequence: fact.sequence, message: fact.message,
          mentions: projection.mentionsByMessage.get(fact.message.messageRef) ?? [],
          occurredAt: this.occurredAtForFactFrom(projection, fact.sequence, fact.message.occurredAt) }))
        .filter(fact => !unreadFactKeys.has(this.threadFactKey(fact))).slice(-12)
      : []
    const combined = [...background.map(fact => this.readFactFrom(projection, memberId, fact, false)), ...receipt.batch]
      .sort((left, right) => left.fact.sequence - right.fact.sequence)
    const remainingUnreadCount = this.remainingUnreadAfter(projection, memberId, receipt)
    // What this bounded read leaves behind it: the Thread facts that precede the
    // watermark it reaches, which is where this reader now stands in the Thread
    // and how much of it that position has never shown it. Anchoring on the
    // watermark rather than on the response's own oldest fact is what keeps a
    // returning reader honest — the background window starts at the Thread's
    // first fact whenever the Thread is short enough to fit it, so measuring
    // from the response would report nothing behind a reader that has in fact
    // never read the Thread. Derived from the projection the read resolved
    // against, like every other field of this picture, so a replay re-derives
    // the same number.
    const earlierFactCount = this.threadFactsFrom(projection, thread.threadRef)
      .filter(fact => fact.sequence < receipt.readThroughSequence).length
    return Object.freeze({ ...receipt, claims: task === undefined ? Object.freeze([]) : this.claimsForTaskFrom(projection, task.taskRef),
      ...(task === undefined ? {} : this.whiteboardFieldOf(projection, task.taskRef)), anchor,
      anchorMentions: projection.mentionsByMessage.get(anchor.messageRef) ?? [],
      facts: Object.freeze(combined), remainingUnreadCount, earlierFactCount })
  }

  private whiteboardFieldOf(projection: Projection, taskRef: AgentTeamTaskRef): { readonly whiteboard?: AgentTeamTaskWhiteboard } {
    const whiteboard = projection.taskWhiteboards.get(taskRef)
    return whiteboard === undefined ? {} : { whiteboard }
  }

  private readFactFrom(projection: Projection, memberId: AgentTeamMemberId, fact: AgentTeamThreadFact, unread: boolean): AgentTeamThreadReadFact {
    // A direct fact is one the reader was personally summoned to: a mention
    // marker on a Message, or the activity marker a responsibility event
    // minted for their role. Both render as the Inbox's direct class.
    const direct = fact.kind === 'message'
      ? projection.directMarkers.has(this.directMarkerKey({ memberId, threadRef: fact.message.threadRef,
        messageRef: fact.message.messageRef, sequence: fact.sequence }))
      : projection.activityMarkers.has(this.activityMarkerKey({ memberId, threadRef: fact.activity.threadRef,
        activityRef: fact.activity.activityRef, sequence: fact.sequence }))
    return Object.freeze({ fact, unread, direct })
  }

  private unreadFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamThreadReadFact[] {
    const readSet = this.notificationReadSet
    if (readSet?.memberId === memberId && readSet.facts.has(threadRef)) return readSet.facts.get(threadRef)!
    const facts = this.unreadForFrom(this.state, memberId, threadRef)
    if (readSet?.memberId === memberId) readSet.facts.set(threadRef, facts)
    return facts
  }

  private unreadForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamThreadReadFact[] {
    const attention = this.attentionForFrom(projection, memberId, threadRef)
    const directKeys = new Set(this.frozenMarkerSnapshot(projection, memberId, threadRef).map(marker => this.directMarkerKey(marker)))
    const activityKeys = new Set(this.activityMarkersForFrom(projection, memberId, threadRef).map(marker => this.activityMarkerKey(marker)))
    const controlKeys = new Set(this.controlFactsForFrom(projection, memberId, threadRef).flatMap(fact => fact.activityRef === undefined ? [] : [fact.activityRef]))
    const result: AgentTeamThreadReadFact[] = []
    for (const fact of this.threadFactsFrom(projection, threadRef)) {
      if (this.isUnreadFact(fact, memberId, threadRef, attention, directKeys, activityKeys, controlKeys)) {
        result.push(this.readFactFrom(projection, memberId, fact, true))
      }
    }
    return Object.freeze(result)
  }

  /**
   * Whether a stored Inbox delta is the one a derivation produces, ignoring the
   * control receipts it may carry: those are re-derived and compared on their
   * own, ahead of every per-kind Inbox check, so each rule is stated once. A
   * delta that never carried receipts passes through unchanged.
   */
  private sameStoredInbox(actual: AgentTeamInboxDelta, expected: AgentTeamInboxDelta): boolean {
    if (actual.control === undefined) return isDeepStrictEqual(actual, expected)
    const { control: _control, ...rest } = actual
    return isDeepStrictEqual(rest, expected)
  }

  /** This reader's live control receipts in one Thread, in sequence order. */
  private controlFactsForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamControlFact[] {
    const facts = projection.controlFactsByMember.get(memberId)?.get(threadRef)
    return facts === undefined ? [] : Object.freeze([...facts])
  }

  /**
   * The single authority on "this fact is unread for this reader". The picture
   * derivation and the remaining-count derivation both go through it, so the
   * count a read reports can never disagree with the facts it lists. Marker
   * membership arrives as key sets: the caller may be looking at a state the
   * projection has not applied yet.
   */
  private isUnreadFact(
    fact: AgentTeamThreadFact,
    memberId: AgentTeamMemberId,
    threadRef: AgentTeamThreadRef,
    attention: AgentTeamThreadAttention | undefined,
    directKeys: ReadonlySet<string>,
    activityKeys: ReadonlySet<string>,
    controlKeys: ReadonlySet<string> = new Set<string>(),
  ): boolean {
    const marker = fact.kind === 'message' && directKeys.has(this.directMarkerKey({ memberId, threadRef,
      messageRef: fact.message.messageRef, sequence: fact.sequence }))
    const activityMarker = fact.kind === 'activity' && activityKeys.has(this.activityMarkerKey({ memberId, threadRef,
      activityRef: fact.activity.activityRef, sequence: fact.sequence }))
    // A control receipt is its own claim on the fact: the Member owed this
    // Activity even when it does not follow the Thread, and even when it caused
    // it. It never invents a second fact — one Activity is one unread fact
    // however many ways its reader is owed it, so a receipt that overlaps an
    // Activity marker is not counted twice.
    const control = fact.kind === 'activity' && controlKeys.has(fact.activity.activityRef)
    const ordinary = attention !== undefined && fact.sequence >= attention.startSequence
      && fact.sequence > attention.readThroughSequence && this.visibleToFollower(fact, memberId)
    return marker || activityMarker || control || ordinary
  }

  /**
   * Unread count once this read's own Inbox delta has been applied, derived
   * without materializing a hypothetical projection. The delta can only touch
   * the reader's own Attention row and its own marker keys in one Thread, and
   * every lookup in `isUnreadFact` is scoped to that same (member, Thread)
   * pair, so the post-delta state is the Attention row the receipt already
   * derived plus those marker keys with the delta's own removals and additions
   * applied.
   */
  private remainingUnreadAfter(projection: Projection, memberId: AgentTeamMemberId, receipt: PreparedReadReceipt): number {
    const threadRef = receipt.thread.threadRef
    const directKeys = new Set(this.frozenMarkerSnapshot(projection, memberId, threadRef).map(marker => this.directMarkerKey(marker)))
    for (const marker of receipt.inbox.directMarkers.removed) directKeys.delete(this.directMarkerKey(marker))
    for (const marker of receipt.inbox.directMarkers.added) directKeys.add(this.directMarkerKey(marker))
    const activityKeys = new Set(this.activityMarkersForFrom(projection, memberId, threadRef).map(marker => this.activityMarkerKey(marker)))
    for (const marker of receipt.inbox.activityMarkers.removed) activityKeys.delete(this.activityMarkerKey(marker))
    for (const marker of receipt.inbox.activityMarkers.added) activityKeys.add(this.activityMarkerKey(marker))
    const controlKeys = new Set(this.controlFactsForFrom(projection, memberId, threadRef).flatMap(fact => fact.activityRef === undefined ? [] : [fact.activityRef]))
    for (const fact of receipt.inbox.control?.removed ?? []) if (fact.activityRef !== undefined) controlKeys.delete(fact.activityRef)
    for (const fact of receipt.inbox.control?.added ?? []) if (fact.activityRef !== undefined) controlKeys.add(fact.activityRef)
    let count = this.liveReminderMarkersFrom(projection, memberId, threadRef)
      .filter(marker => !receipt.inbox.reminderMarkers?.removed.some(removed => reminderMarkerKey(removed) === reminderMarkerKey(marker))).length
    for (const marker of receipt.inbox.reminderMarkers?.added ?? []) {
      if (!this.reminderMarkersForFrom(projection, memberId, threadRef).some(current => reminderMarkerKey(current) === reminderMarkerKey(marker))) count += 1
    }
    for (const fact of this.threadFactsFrom(projection, threadRef)) {
      if (this.isUnreadFact(fact, memberId, threadRef, receipt.attention, directKeys, activityKeys, controlKeys)) count += 1
    }
    return count
  }

  private visibleToFollower(fact: AgentTeamThreadFact, memberId: AgentTeamMemberId): boolean {
    const sender = fact.kind === 'message' ? fact.message.sender : fact.activity.actor
    return sender !== memberId
  }

  private threadFacts(threadRef: AgentTeamThreadRef): readonly AgentTeamThreadFact[] {
    return this.threadFactsFrom(this.state, threadRef)
  }

  private threadFactsFrom(projection: Projection, threadRef: AgentTeamThreadRef): readonly AgentTeamThreadFact[] {
    return projection.factsByThread.get(threadRef) ?? []
  }

  /**
   * Check a receipt against its own independent derivation: the progress it
   * claims and the Inbox delta it consumed, nothing else. The picture and the
   * unread count left behind are projection state a replay re-derives for the
   * surfaces that need them, not content of this record. The Task ref is
   * derived rather than copied back, so a Task Thread read cannot drop the Task
   * it belongs to and shrink its own claim unchecked.
   */
  private validateThreadReadReceipt(
    data: Extract<AgentTeamThreadReadData, { threadRef: AgentTeamThreadRef }>,
    projection: Projection,
    target: { readonly threadRef?: AgentTeamThreadRef | undefined; readonly taskRef?: AgentTeamTaskRef | undefined },
  ): void {
    const expected = this.prepareReadReceiptFrom(projection, data.memberId, data.workspaceId, {
      ...target,
      ...(data.selectedThroughSequence === undefined ? {} : { selectedThroughSequence: data.selectedThroughSequence }),
    })
    const expectedData = Object.freeze({ workspaceId: data.workspaceId, memberId: data.memberId, threadRef: data.threadRef,
      ...(expected.task === undefined ? {} : { taskRef: expected.task.taskRef }),
      readThroughSequence: expected.readThroughSequence,
      ...(expected.selectedThroughSequence === undefined ? {} : { selectedThroughSequence: expected.selectedThroughSequence }),
      inbox: expected.inbox })
    if (!isDeepStrictEqual(data, expectedData)) throw new Error('invalid Thread read receipt')
  }

  /**
   * Check a pre-receipt snapshot against the same derivation that wrote it. That
   * shape is frozen: a field added to a read afterwards, like the orientation
   * count, is deliberately not compared, because no stored record carries it and
   * expecting one would reject every ledger written before the field existed.
   */
  private validateLegacyThreadReadSnapshot(
    data: AgentTeamThreadReadSnapshot,
    projection: Projection,
    target: { readonly threadRef?: AgentTeamThreadRef | undefined; readonly taskRef?: AgentTeamTaskRef | undefined },
  ): void {
    const expected = this.prepareReadFrom(projection, data.memberId, data.workspaceId, target)
    const expectedData = Object.freeze({ workspaceId: data.workspaceId, memberId: data.memberId,
      ...(expected.task === undefined ? {} : { task: expected.task }), thread: expected.thread, claims: expected.claims, anchor: expected.anchor,
      anchorMentions: expected.anchorMentions, facts: expected.facts,
      readThroughSequence: expected.readThroughSequence, remainingUnreadCount: expected.remainingUnreadCount,
      ...(expected.attention === undefined ? {} : { attention: expected.attention }), inbox: expected.inbox })
    // Snapshot reads predate responsibility events, so their activity facts
    // were flagged direct by the mention-only rule of the era that wrote them;
    // replay judges those flags by that rule, not by today's.
    const eraDirect = <T extends { readonly fact: { readonly kind: string }; readonly direct: boolean }>(facts: readonly T[]): readonly T[] =>
      facts.map(entry => (entry.fact.kind === 'activity' && entry.direct ? { ...entry, direct: false } : entry))
    const stripSource = (snapshot: AgentTeamThreadReadSnapshot): unknown => ({
      ...snapshot,
      ...(snapshot.attention === undefined ? {} : { attention: (() => {
        const { source: _source, ...attention } = snapshot.attention
        return attention
      })() }),
      inbox: { ...snapshot.inbox, attention: { ...snapshot.inbox.attention,
        set: snapshot.inbox.attention.set.map(attention => {
          const { source: _source, ...rest } = attention
          return rest
        }) } },
    })
    const stored = stripSource({ ...data, facts: eraDirect(data.facts) })
    const derived = stripSource({ ...expectedData, facts: eraDirect(expectedData.facts) })
    if (!isDeepStrictEqual(stored, derived)) {
      throw new Error('invalid Thread read projection')
    }
  }

  private occurredAtForFactFrom(projection: Projection, sequence: number, fallback?: string | undefined): string {
    if (fallback !== undefined) return fallback
    return projection.occurredAtBySequence.get(sequence) ?? ''
  }

  private messageInboxDelta(
    message: AgentTeamMessage,
    sender: AgentTeamMemberId,
    mentions: readonly AgentTeamMemberId[],
    attention: readonly AgentTeamThreadAttention[],
  ): AgentTeamInboxDelta {
    const markers = mentions.map(memberId => Object.freeze({ memberId, threadRef: message.threadRef,
      messageRef: message.messageRef, sequence: message.sequence }))
    return this.inboxDelta(attention, [], markers)
  }

  private closeThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    return this.closeThreadInboxFrom(this.state, activity, threadRef)
  }

  private closeThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const recipients = new Set([...projection.attention.values()]
      .filter(attention => attention.threadRef === threadRef && attention.memberId !== activity.actor)
      .map(attention => attention.memberId))
    const removed = activity.kind === 'close' ? [...projection.attention.values()].filter(attention => attention.threadRef === threadRef)
      .map(attention => Object.freeze({ memberId: attention.memberId, threadRef: attention.threadRef })) : []
    const activityMarkers = [...recipients].map(memberId => Object.freeze({ memberId, threadRef,
      activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], removed, [], activity.kind === 'close' ? [...projection.directMarkers.values()].filter(marker => marker.threadRef === threadRef) : [],
      activityMarkers, activity.kind === 'close' ? [...projection.activityMarkers.values()].filter(marker => marker.threadRef === threadRef) : [],
      [], [], [], activity.kind === 'close' ? [...projection.reminderMarkers.values()].filter(marker => marker.threadRef === threadRef) : [])
  }

  private withReminderCleanup(delta: AgentTeamInboxDelta, projection: Projection, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const removed = [...projection.reminderMarkers.values()].filter(marker => marker.threadRef === threadRef)
    return removed.length === 0 ? delta : Object.freeze({ ...delta, reminderMarkers: Object.freeze({ added: Object.freeze([]), removed: Object.freeze(removed) }) })
  }

  /**
   * Acceptance notifies every done Claim owner, pre-finished (the normal
   * flow) and atomically completed (early acceptance) alike, through activity
   * markers regardless of whether they still follow the Thread. The actor
   * never notifies itself. Legacy records without the acceptance
   * discriminator keep completed-only wake semantics on replay.
   */
  private acceptThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef, acceptedOwners: readonly AgentTeamMemberId[]): AgentTeamInboxDelta {
    if (acceptedOwners.length === 0) return this.inboxDelta()
    const recipients = [...new Set(acceptedOwners)].filter(memberId => memberId !== activity.actor)
    const markers = recipients.map(memberId => Object.freeze({ memberId, threadRef,
      activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], [], [], [], markers)
  }

  private acceptThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef, claimRefs: readonly AgentTeamClaimRef[]): AgentTeamInboxDelta {
    if (claimRefs.length === 0) return this.inboxDelta()
    const owners = claimRefs.map(claimRef => projection.claims.get(claimRef)?.owner).filter(owner => owner !== undefined)
    return this.acceptThreadInbox(activity, threadRef, owners)
  }

  private reopenThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    return this.reopenThreadInboxFrom(this.state, activity, threadRef)
  }

  private reopenThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const recipients = new Set([...projection.activityMarkers.values()]
      .filter(marker => marker.threadRef === threadRef).map(marker => marker.memberId))
    // The accountable owns the Task's revival regardless of Attention: a
    // close cleared their follow, so the marker is their direct wake.
    if (projection.rulesVersion >= 2) {
      const task = [...projection.tasks.values()].find(candidate => candidate.threadRef === threadRef)
      if (task !== undefined && task.accountable !== activity.actor) recipients.add(task.accountable)
    }
    const markers = [...recipients].map(memberId => Object.freeze({ memberId, threadRef,
      activityRef: activity.activityRef, sequence: activity.sequence }))
    const attention = activity.refollowedMembers === undefined ? []
      : activity.refollowedMembers.map(memberId => this.followAttentionFrom(projection, memberId, threadRef, 'accountable'))
    return this.inboxDelta(attention, [], [], [], markers)
  }

  private promoteThreadInbox(activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    return this.promoteThreadInboxFrom(this.state, activity, threadRef)
  }

  private promoteThreadInboxFrom(projection: Projection, activity: AgentTeamTaskActivity, threadRef: AgentTeamThreadRef): AgentTeamInboxDelta {
    const markers = [...projection.attention.values()]
      .filter(attention => attention.threadRef === threadRef && attention.memberId !== activity.actor)
      .map(attention => Object.freeze({ memberId: attention.memberId, threadRef,
        activityRef: activity.activityRef, sequence: activity.sequence }))
    return this.inboxDelta([], [], [], [], markers)
  }

  /** `projectRefs` scopes the Main stream markers a departure clears; undefined means every Project. */
  private removeMemberThreadInbox(memberId: AgentTeamMemberId, threadRefs: ReadonlySet<AgentTeamThreadRef>, projectRefs?: ReadonlySet<AgentTeamProjectRef>): AgentTeamInboxDelta {
    return this.removeMemberThreadInboxFrom(this.state, memberId, threadRefs, projectRefs)
  }

  private removeMemberThreadInboxFrom(projection: Projection, memberId: AgentTeamMemberId, threadRefs: ReadonlySet<AgentTeamThreadRef>, projectRefs?: ReadonlySet<AgentTeamProjectRef>): AgentTeamInboxDelta {
    const removed = [...projection.attention.values()].filter(attention => attention.memberId === memberId && threadRefs.has(attention.threadRef))
      .map(attention => Object.freeze({ memberId, threadRef: attention.threadRef }))
    const markers = [...projection.directMarkers.values()].filter(marker => marker.memberId === memberId && threadRefs.has(marker.threadRef))
    const activityMarkers = [...projection.activityMarkers.values()].filter(marker => marker.memberId === memberId && threadRefs.has(marker.threadRef))
    const reminders = [...projection.reminderMarkers.values()].filter(marker => marker.memberId === memberId && threadRefs.has(marker.threadRef))
    return this.inboxDelta([], removed, [], markers, [], activityMarkers, [], this.mainMarkersToClear(projection, memberId, projectRefs), [], reminders)
  }

  /** Live Main stream markers a departure clears, in sequence order so write and replay derive the same list. */
  private mainMarkersToClear(projection: Projection, memberId: AgentTeamMemberId | undefined, projectRefs: ReadonlySet<AgentTeamProjectRef> | undefined): readonly AgentTeamMainMarker[] {
    return [...projection.mainMarkers.values()]
      .filter(marker => (memberId === undefined || marker.memberId === memberId) && (projectRefs === undefined || projectRefs.has(marker.projectRef)))
      .sort((left, right) => left.sequence - right.sequence || mainMarkerKey(left).localeCompare(mainMarkerKey(right)))
  }

  /** Attention and marker cleanup for EVERY Member on the given Threads. */
  private projectArchivalInbox(threadRefs: ReadonlySet<AgentTeamThreadRef>, projectRef: AgentTeamProjectRef): AgentTeamInboxDelta {
    return this.projectArchivalInboxFrom(this.state, threadRefs, projectRef)
  }

  private projectArchivalInboxFrom(projection: Projection, threadRefs: ReadonlySet<AgentTeamThreadRef>, projectRef: AgentTeamProjectRef): AgentTeamInboxDelta {
    const removed = [...projection.attention.values()].filter(attention => threadRefs.has(attention.threadRef))
      .map(attention => Object.freeze({ memberId: attention.memberId, threadRef: attention.threadRef }))
    const markers = [...projection.directMarkers.values()].filter(marker => threadRefs.has(marker.threadRef))
    const activityMarkers = [...projection.activityMarkers.values()].filter(marker => threadRefs.has(marker.threadRef))
    const reminders = [...projection.reminderMarkers.values()].filter(marker => threadRefs.has(marker.threadRef))
    return this.inboxDelta([], removed, [], markers, [], activityMarkers, [], this.mainMarkersToClear(projection, undefined, new Set([projectRef])), [], reminders)
  }

  /**
   * Attach one operation's control receipts to the Inbox delta it already built.
   * A write whose delta comes from a `…Inbox` derivation adds its receipts here,
   * so the business delta stays exactly what it was and the receipts ride inside
   * the same committed operation. An empty set changes no byte.
   */
  private mergeControlFacts(delta: AgentTeamInboxDelta, added: readonly AgentTeamControlFact[]): AgentTeamInboxDelta {
    if (added.length === 0) return delta
    return Object.freeze({ ...delta, control: Object.freeze({ added: Object.freeze([...added]),
      removed: Object.freeze(delta.control?.removed ?? []) }) })
  }

  /**
   * A departure's Inbox delta — the Attention and marker cleanup it writes — plus
   * the receipts its own released-Claim Activities and responsibility transfers
   * commit. The receipts are derived from the snapshot that is about to be
   * stored, so they name exactly the subjects those Activities record.
   */
  private departureInbox(inbox: AgentTeamInboxDelta, kind: AgentTeamOperation['kind'],
    envelope: { readonly operationId: AgentTeamOperationId; readonly sequence: number; readonly occurredAt: string },
    data: unknown): AgentTeamInboxDelta {
    return this.mergeControlFacts(inbox, this.controlReceiptsForWrite(this.state, kind, data, envelope))
  }

  private inboxDelta(
    set: readonly AgentTeamThreadAttention[] = [],
    removed: readonly AgentTeamThreadAttentionKey[] = [],
    addedMarkers: readonly AgentTeamDirectMarker[] = [],
    removedMarkers: readonly AgentTeamDirectMarker[] = [],
    addedActivityMarkers: readonly AgentTeamActivityMarker[] = [],
    removedActivityMarkers: readonly AgentTeamActivityMarker[] = [],
    addedMainMarkers: readonly AgentTeamMainMarker[] = [],
    removedMainMarkers: readonly AgentTeamMainMarker[] = [],
    addedReminderMarkers: readonly AgentTeamReminderMarker[] = [],
    removedReminderMarkers: readonly AgentTeamReminderMarker[] = [],
    setMainAttention: readonly AgentTeamMainAttention[] = [],
    removedMainAttention: readonly AgentTeamMainAttentionKey[] = [],
    addedControlFacts: readonly AgentTeamControlFact[] = [],
    removedControlFacts: readonly AgentTeamControlFact[] = [],
  ): AgentTeamInboxDelta {
    return Object.freeze({
      attention: Object.freeze({ set: Object.freeze(set), removed: Object.freeze(removed) }),
      directMarkers: Object.freeze({ added: Object.freeze(addedMarkers), removed: Object.freeze(removedMarkers) }),
      activityMarkers: Object.freeze({ added: Object.freeze(addedActivityMarkers), removed: Object.freeze(removedActivityMarkers) }),
      ...(addedReminderMarkers.length === 0 && removedReminderMarkers.length === 0 ? {}
        : { reminderMarkers: Object.freeze({ added: Object.freeze(addedReminderMarkers), removed: Object.freeze(removedReminderMarkers) }) }),
      // Absent unless it changes something: a rules-version-1 delta keeps its stored bytes.
      ...(addedMainMarkers.length === 0 && removedMainMarkers.length === 0 ? {}
        : { mainMarkers: Object.freeze({ added: Object.freeze(addedMainMarkers), removed: Object.freeze(removedMainMarkers) }) }),
      // Absent unless it changes something, so every delta written before Main stream Attention existed keeps its stored bytes.
      ...(setMainAttention.length === 0 && removedMainAttention.length === 0 ? {}
        : { mainAttention: Object.freeze({ set: Object.freeze(setMainAttention), removed: Object.freeze(removedMainAttention) }) }),
      // Absent unless it changes something, so every delta written before control receipts existed keeps its stored bytes.
      ...(addedControlFacts.length === 0 && removedControlFacts.length === 0 ? {}
        : { control: Object.freeze({ added: Object.freeze(addedControlFacts), removed: Object.freeze(removedControlFacts) }) }),
    })
  }

  /** A Thread Attention period starting at `startSequence`, established by `source`. */
  private startAttention(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef, startSequence: number, source: AgentTeamAttentionSource): AgentTeamThreadAttention {
    return Object.freeze({ memberId, threadRef, startSequence, readThroughSequence: Math.max(0, startSequence - 1), source })
  }

  /** A Thread Attention period starting after everything the Thread holds now, so it inherits no backlog. */
  private followAttention(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef, source: AgentTeamAttentionSource): AgentTeamThreadAttention {
    return this.followAttentionFrom(this.state, memberId, threadRef, source)
  }

  private followAttentionFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef, source: AgentTeamAttentionSource): AgentTeamThreadAttention {
    const tail = this.threadFactsFrom(projection, threadRef).at(-1)?.sequence ?? 1
    return this.startAttention(memberId, threadRef, tail + 1, source)
  }

  private currentTail(threadRef: AgentTeamThreadRef): number {
    return this.threadFacts(threadRef).at(-1)?.sequence ?? 1
  }

  /**
   * A Main stream Attention period anchored at `sequence`: the reader saw
   * everything before it and nothing after. An explicit follow anchors at the
   * stream's current tail, so a new follower inherits no backlog; an ownership
   * grant anchors at the grant itself.
   */
  private startMainAttention(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef, sequence: number, source: AgentTeamAttentionSource): AgentTeamMainAttention {
    return Object.freeze({ memberId, projectRef, startSequence: sequence, readThroughSequence: Math.max(0, sequence - 1), source })
  }

  /**
   * The Human's Main stream Attention, derived rather than stored: the Human
   * owns every Project without a stored grant, so its Main stream attention is
   * the one identity-derived fact that survives — it starts at the Project's
   * creation and is advanced only by its own reads. Every other Member's comes
   * from its own durable row.
   */
  private humanMainAttentionFrom(projection: Projection, projectRef: AgentTeamProjectRef): AgentTeamMainAttention | undefined {
    const project = projection.projects.get(projectRef)
    if (project === undefined) return undefined
    const readThrough = Math.max(project.createdAtSequence - 1, projection.humanMainWatermarks.get(projectRef) ?? 0)
    return Object.freeze({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, projectRef, startSequence: project.createdAtSequence, readThroughSequence: readThrough, source: 'project-owner' as const })
  }

  private mainAttentionForFrom(projection: Projection, memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef): AgentTeamMainAttention | undefined {
    return memberId === AGENT_TEAM_HUMAN_MEMBER_ID
      ? this.humanMainAttentionFrom(projection, projectRef)
      : projection.mainAttention.get(mainAttentionKey(memberId, projectRef))
  }

  private isFollowingMainFrom(projection: Projection, projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): boolean {
    return this.mainAttentionForFrom(projection, memberId, projectRef) !== undefined
  }

  /**
   * Everyone whose Main stream Attention covers one Project: the stored rows
   * plus the Human, whose row is derived from owning the Project. Membership is
   * re-checked, because a row survives the departure that should have ended it
   * and a departed Member must not be woken for a stream it can no longer read.
   */
  private mainStreamRecipientsFrom(projection: Projection, projectRef: AgentTeamProjectRef): readonly AgentTeamMemberId[] {
    if (!projection.projects.has(projectRef)) return []
    const found = new Set<AgentTeamMemberId>([AGENT_TEAM_HUMAN_MEMBER_ID])
    for (const attention of projection.mainAttention.values()) {
      if (attention.projectRef !== projectRef) continue
      if (!this.isProjectMemberFrom(projection, projectRef, attention.memberId)) continue
      found.add(attention.memberId)
    }
    return [...found]
  }

  private attentionFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): AgentTeamThreadAttention | undefined {
    return this.attentionForFrom(this.state, memberId, threadRef)
  }

  private attentionForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): AgentTeamThreadAttention | undefined {
    return projection.attention.get(this.attentionKey(memberId, threadRef))
  }

  private isFollowing(threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    return this.attentionFor(memberId, threadRef) !== undefined
  }

  private isFollowingFrom(projection: Projection, threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    return this.attentionForFrom(projection, memberId, threadRef) !== undefined
  }

  private directMarkersFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamDirectMarker[] {
    return this.frozenMarkerSnapshot(this.state, memberId, threadRef)
  }

  /** One Member's live Inbox markers for one Thread, snapshotted so a caller cannot freeze the live bucket's array. */
  private frozenMarkerSnapshot(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamDirectMarker[] {
    const markers = projection.directMarkersByMember.get(memberId)?.get(threadRef)
    return markers === undefined ? [] : Object.freeze([...markers])
  }

  private reminderMarkersForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamReminderMarker[] {
    const markers = projection.reminderMarkersByMember.get(memberId)?.get(threadRef)
    return markers === undefined ? [] : Object.freeze([...markers])
  }

  /** Current conditions decide whether a durable reminder still deserves a row or a wake; stale markers stay stored until a Task read or lifecycle cleanup. */
  private liveReminderMarkersFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamReminderMarker[] {
    return this.reminderMarkersForFrom(projection, memberId, threadRef).filter(marker => {
      const task = projection.tasks.get(marker.taskRef)
      const episode = projection.reminderEpisodes.get(reminderEpisodeKey(marker.taskRef, marker.kind, memberId, marker.baselineSequence))
      if (task === undefined || task.resolution !== 'open' || this.visibleProject(projection.projects.get(task.projectRef)) === undefined) return false
      if (marker.kind === 'review-backlog') {
        return task.status === 'in_review'
          && projection.taskStatusBaselines.get(task.taskRef)?.sequence === marker.baselineSequence
          && reviewReminderRecipient(task,
            (projectRef, candidate) => candidate === AGENT_TEAM_HUMAN_MEMBER_ID || this.isProjectOwnerFrom(projection, projectRef, candidate),
            (taskRef, candidate) => this.heldTaskClaimFrom(projection, taskRef, candidate)) === memberId
      }
      return task.status === 'in_progress' && marker.memberId === task.accountable
        && (projection.factsByThread.get(task.threadRef)?.at(-1)?.sequence ?? 0) <= marker.baselineSequence
        && (episode?.sequence ?? marker.sequence) === marker.sequence
    })
  }

  private remindersFor(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly import('./types/requests-results.ts').AgentTeamInboxReminder[] {
    return Object.freeze(this.liveReminderMarkersFrom(this.state, memberId, threadRef).map(marker => Object.freeze({
      taskRef: marker.taskRef, kind: marker.kind, recipient: marker.memberId, baselineSequence: marker.baselineSequence,
      sequence: marker.sequence, occurredAt: this.state.occurredAtBySequence.get(marker.sequence) ?? '',
    })))
  }

  private activityMarkersForFrom(projection: Projection, memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): readonly AgentTeamActivityMarker[] {
    const markers = projection.activityMarkersByMember.get(memberId)?.get(threadRef)
    return markers === undefined ? [] : Object.freeze([...markers])
  }


  private assertMentionTargets(project: AgentTeamProject, recipients: readonly AgentTeamMemberId[]): void {
    for (const memberId of recipients) {
      if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) continue
      const member = this.requireMember(memberId)
      if (member.state === 'inactive' || member.state === 'archived' || !this.participatesIn(member.memberId, project.workspaceId)) {
        throw new Error(`Agent Member '${memberId}' is not authorized for Project '${project.projectRef}'`)
      }
    }
  }

  private requireRulesVersion2(what: string): void {
    if (this.state.rulesVersion < 2) throw new Error(`${what} needs rules version 2; this ledger runs version ${this.state.rulesVersion}`)
  }

  private requireProjectMemberActor(actor: AgentTeamHumanActor | AgentTeamMemberActor, projectRef: AgentTeamProjectRef): void {
    this.requireProjectMemberActorFrom(this.state, actor, projectRef)
  }

  private requireProjectMemberActorFrom(projection: Projection, actor: AgentTeamHumanActor | AgentTeamMemberActor, projectRef: AgentTeamProjectRef): void {
    if (actor.kind === 'member' && !this.isProjectMemberFrom(projection, projectRef, actor.memberId)) {
      throw new Error(`Agent Member '${actor.handle}' is not a member of Project '${projectRef}' (not_project_member) — ${recoveryFor('not_project_member').sentence({ projectRef })}`)
    }
  }

  private resolveAccountable(projectRef: AgentTeamProjectRef, actor: AgentTeamHumanActor | AgentTeamMemberActor, requested?: AgentTeamMemberId): AgentTeamMemberId {
    const accountable = requested ?? (actor.kind === 'member' ? actor.memberId : AGENT_TEAM_HUMAN_MEMBER_ID)
    if (accountable !== AGENT_TEAM_HUMAN_MEMBER_ID) {
      const member = this.requireMember(accountable)
      if (member.state !== 'enabled' || !this.isProjectOwnerFrom(this.state, projectRef, accountable)) {
        throw new Error(`Task accountable '${member.handle}' must be an enabled Project owner or the Human (accountable_target_invalid) — ${recoveryFor('accountable_target_invalid').sentence({})}`)
      }
    }
    return accountable
  }

  private validateTaskSources(projectRef: AgentTeamProjectRef, requested?: readonly AgentTeamThreadRef[]): readonly AgentTeamThreadRef[] {
    const sourceThreadRefs = Object.freeze([...new Set(requested ?? [])])
    if (sourceThreadRefs.length !== (requested?.length ?? 0)) throw new Error('sourceThreadRefs contains duplicate Threads')
    for (const threadRef of sourceThreadRefs) {
      const thread = this.state.threads.get(threadRef)
      if (thread === undefined || thread.taskRef !== undefined || this.projectRefForThreadFrom(this.state, threadRef) !== projectRef) {
        throw new Error(`source Thread '${threadRef}' must be a discussion in the Task's Project`)
      }
    }
    return sourceThreadRefs
  }

  private heldTaskClaimFrom(projection: Projection, taskRef: AgentTeamTaskRef, memberId: AgentTeamMemberId): boolean {
    return (projection.claimsByTask.get(taskRef) ?? []).some(claim => claim.owner === memberId)
  }

  private accountableIsValidFrom(projection: Projection, task: AgentTeamTask): boolean {
    return task.accountable === AGENT_TEAM_HUMAN_MEMBER_ID || this.isProjectOwnerFrom(projection, task.projectRef, task.accountable)
  }

  private responsibilityActivityRecipientsFrom(projection: Projection, task: AgentTeamTask, actor: AgentTeamMemberId): readonly AgentTeamMemberId[] {
    const recipients = new Set<AgentTeamMemberId>()
    if (task.status === 'in_review') {
      if (task.accountable === AGENT_TEAM_HUMAN_MEMBER_ID || !this.heldTaskClaimFrom(projection, task.taskRef, task.accountable)) recipients.add(task.accountable)
      else recipients.add(AGENT_TEAM_HUMAN_MEMBER_ID)
    } else if (task.status === 'todo') recipients.add(task.accountable)
    recipients.delete(actor)
    return [...recipients]
  }

  private mergeResponsibilityReturn(
    tasks: readonly AgentTeamTask[],
    threads: readonly AgentTeamThread[],
    returned: { readonly tasks: readonly AgentTeamTask[]; readonly threads: readonly AgentTeamThread[] },
  ): { readonly tasks: readonly AgentTeamTask[]; readonly threads: readonly AgentTeamThread[] } {
    const taskMap = new Map(tasks.map(task => [task.taskRef, task]))
    for (const task of returned.tasks) taskMap.set(task.taskRef, task)
    const threadMap = new Map(threads.map(thread => [thread.threadRef, thread]))
    for (const thread of returned.threads) threadMap.set(thread.threadRef, thread)
    return { tasks: [...taskMap.values()], threads: [...threadMap.values()] }
  }

  private accountabilityReturnsFrom(projection: Projection, memberId: AgentTeamMemberId, sequence: number,
    projectRefs?: ReadonlySet<AgentTeamProjectRef>): {
    readonly transfers: readonly AgentTeamTaskActivity[]
    readonly tasks: readonly AgentTeamTask[]
    readonly threads: readonly AgentTeamThread[]
    readonly markers: readonly AgentTeamActivityMarker[]
  } {
    const transfers: AgentTeamTaskActivity[] = []
    const tasks: AgentTeamTask[] = []
    const threads: AgentTeamThread[] = []
    const markers: AgentTeamActivityMarker[] = []
    for (const task of projection.tasks.values()) {
      if (task.accountable !== memberId || task.resolution !== 'open' || (projectRefs !== undefined && !projectRefs.has(task.projectRef))) continue
      const activity: AgentTeamTaskActivity = Object.freeze({ activityRef: this.ref('activity'), kind: 'transfer', taskRef: task.taskRef,
        threadRef: task.threadRef, actor: AGENT_TEAM_HUMAN_MEMBER_ID, from: memberId, to: AGENT_TEAM_HUMAN_MEMBER_ID, sequence })
      transfers.push(activity)
      tasks.push(Object.freeze({ ...task, accountable: AGENT_TEAM_HUMAN_MEMBER_ID }))
      threads.push(Object.freeze({ ...projection.threads.get(task.threadRef)!, revision: sequence }))
      markers.push(Object.freeze({ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, threadRef: task.threadRef, activityRef: activity.activityRef, sequence }))
    }
    return { transfers, tasks, threads, markers }
  }

  private responsibilityInboxDeltaFrom(projection: Projection, task: AgentTeamTask, activity: AgentTeamTaskActivity,
    actor: AgentTeamMemberId, follow: boolean = false): AgentTeamInboxDelta {
    const recipients = new Set(this.responsibilityActivityRecipientsFrom(projection, task, actor))
    for (const attention of projection.attention.values()) {
      if (attention.threadRef === task.threadRef && attention.memberId !== actor) recipients.add(attention.memberId)
    }
    const attention = follow && task.accountable !== actor && !this.isFollowingFrom(projection, task.threadRef, task.accountable)
      ? [this.startAttention(task.accountable, task.threadRef, activity.sequence, 'accountable')] : []
    return this.inboxDelta(attention, [], [], [], [...recipients].map(memberId => Object.freeze({ memberId, threadRef: task.threadRef, activityRef: activity.activityRef, sequence: activity.sequence })))
  }

  private inboxDeltaForTaskResponsibility(projection: Projection, task: AgentTeamTask, activity: AgentTeamTaskActivity,
    anchor: AgentTeamMessage, mentions: readonly AgentTeamMemberId[] = []): AgentTeamInboxDelta {
    const attention = [this.startAttention(anchor.sender, task.threadRef, activity.sequence, 'thread-author')]
    if (task.accountable !== anchor.sender && !this.isFollowingFrom(projection, task.threadRef, task.accountable)) attention.push(this.startAttention(task.accountable, task.threadRef, activity.sequence, 'accountable'))
    const markers = mentions.map(memberId => Object.freeze({ memberId, threadRef: task.threadRef, messageRef: anchor.messageRef, sequence: activity.sequence }))
    const responsible = task.accountable === anchor.sender ? [] : [Object.freeze({ memberId: task.accountable, threadRef: task.threadRef, activityRef: activity.activityRef, sequence: activity.sequence })]
    return this.inboxDelta(attention, [], markers, [], responsible)
  }

  private requireProjectOwnerActor(actor: AgentTeamHumanActor | AgentTeamMemberActor, projectRef: AgentTeamProjectRef): void {
    if (actor.kind === 'member' && !this.isProjectOwnerFrom(this.state, projectRef, actor.memberId)) {
      throw new Error(`Only a Project owner can do this in Project '${projectRef}' (project_owner_required) — ${recoveryFor('project_owner_required').sentence({ projectRef })}`)
    }
  }

  /** The Human owns every Project; an Agent owns it from its grant until the grant ends. */
  private isProjectOwnerFrom(projection: Projection, projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): boolean {
    if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) return projection.projects.has(projectRef)
    return projection.owners.get(projectRef)?.has(memberId) === true
  }

  private mainSourcesFrom(projection: Projection, projectRef: AgentTeamProjectRef): readonly MainSource[] {
    return projection.mainSourcesByProject.get(projectRef) ?? []
  }

  private mainHeadFrom(projection: Projection, projectRef: AgentTeamProjectRef): number {
    return [...this.mainSourcesFrom(projection, projectRef).filter(source => source.kind !== 'thread' || source.hidden !== true).values()].at(-1)?.sequence ?? 0
  }

  private mainProducerFrom(projection: Projection, source: MainSource): AgentTeamMemberId | undefined {
    if (source.kind === 'message') return source.message.sender
    if (source.kind === 'activity') return source.activity.actor
    return projection.anchorByThread.get(source.threadRef)?.sender
  }

  /**
   * One reader's unread Main stream, oldest first. Ordinary unread comes from the
   * reader's own Main stream Attention: whatever the stream holds after that
   * period's read watermark, minus what the reader produced. There is no
   * identity-derived ordinary unread, so a reader who does not follow the Main
   * stream has markers alone — exactly as a Thread reader who does not follow it.
   * Task cards and earlier-version Thread anchors are never unread.
   */
  private mainUnreadFrom(projection: Projection, memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef): readonly MainUnreadItem[] {
    const found = new Map<number, MainUnreadItem>()
    const attention = this.mainAttentionForFrom(projection, memberId, projectRef)
    if (attention !== undefined) {
      const floor = attention.readThroughSequence
      const sources = this.mainSourcesFrom(projection, projectRef)
      for (let index = sources.length - 1; index >= 0 && sources[index]!.sequence > floor; index -= 1) {
        const source = sources[index]!
        if (source.kind === 'thread' && !source.unreadable) continue
        if (this.mainProducerFrom(projection, source) === memberId) continue
        found.set(source.sequence, { source, ordinary: true, direct: false })
      }
    }
    for (const marker of projection.mainMarkersByMember.get(memberId)?.get(projectRef) ?? []) {
      const source = projection.mainSourceByRef.get('messageRef' in marker ? marker.messageRef : marker.activityRef)
      if (source !== undefined) found.set(source.sequence, { source, ordinary: found.get(source.sequence)?.ordinary ?? false, direct: true })
    }
    return Object.freeze([...found.values()].sort((left, right) => left.source.sequence - right.source.sequence))
  }

  private mainStandingFrom(projection: Projection, memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef): AgentTeamMainStreamStanding {
    const unread = this.mainUnreadFrom(projection, memberId, projectRef)
    return Object.freeze({ following: this.isFollowingMainFrom(projection, projectRef, memberId),
      head: this.mainHeadFrom(projection, projectRef), unreadCount: unread.length,
      directCount: unread.filter(item => item.direct).length,
      markers: Object.freeze([...projection.mainMarkersByMember.get(memberId)?.get(projectRef) ?? []]) })
  }

  /**
   * Standing as it will read once a Main stream read through `readThrough`
   * commits, derived without materializing the committed delta. Only this
   * reader's ordinary unread and markers up to the bound can change.
   */
  private mainStandingAfterRead(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef, readThrough: number): AgentTeamMainStreamStanding {
    const remaining = this.mainUnreadFrom(this.state, memberId, projectRef).filter(item => item.source.sequence > readThrough)
    return Object.freeze({ following: this.isFollowingMainFrom(this.state, projectRef, memberId),
      head: this.mainHeadFrom(this.state, projectRef), unreadCount: remaining.length,
      directCount: remaining.filter(item => item.direct).length,
      markers: Object.freeze([...this.state.mainMarkersByMember.get(memberId)?.get(projectRef) ?? []]
        .filter(marker => marker.sequence > readThrough)) })
  }

  /**
   * The only legal durable result of reading through `readThrough`: the markers it consumes, and whether the
   * reader's own Main stream Attention watermark moves. The watermark itself is replayed from the operation,
   * so the delta carries the Attention row and the markers alone.
   *
   * A Main stream Activity that is also this reader's control receipt is consumed by the same rule as its
   * marker: the read presented the fact, so the receipt for it has arrived. A receipt whose Activity this
   * read did not present — because the bound stops short of it — is left for the read that does.
   */
  private prepareMainReadFrom(projection: Projection, memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef, readThrough: number): {
    readonly advances: boolean
    readonly consumed: readonly AgentTeamMainMarker[]
    readonly inbox: AgentTeamInboxDelta
  } {
    const unread = this.mainUnreadFrom(projection, memberId, projectRef)
    const attention = this.mainAttentionForFrom(projection, memberId, projectRef)
    const advances = attention !== undefined && readThrough > attention.readThroughSequence
      && unread.some(item => item.ordinary && item.source.sequence <= readThrough)
    const consumed = Object.freeze((projection.mainMarkersByMember.get(memberId)?.get(projectRef) ?? []).filter(marker => marker.sequence <= readThrough))
    const consumedControlFacts = this.consumedControlFactsFor(projection, memberId, consumed)
    // The Human's Attention is derived rather than stored, so its read advances
    // the stored watermark instead of a delta row; every other Member's row is
    // carried by the delta so replay re-derives the same standing.
    const inbox = memberId === AGENT_TEAM_HUMAN_MEMBER_ID
      ? this.inboxDelta([], [], [], [], [], [], [], consumed)
      : advances && attention !== undefined
        ? this.inboxDelta([], [], [], [], [], [], [], consumed, [], [], [Object.freeze({ ...attention, readThroughSequence: readThrough })], [], [], consumedControlFacts)
        : this.inboxDelta([], [], [], [], [], [], [], consumed, [], [], [], [], [], consumedControlFacts)
    return Object.freeze({ advances, consumed, inbox })
  }

  /**
   * This reader's Main stream receipts whose Activity the read is consuming. The
   * lookup goes through the receipt identity the projection stores, so a Main
   * fact is found by the very Activity that presented it and a Thread fact —
   * which no Main marker names — can never be caught by this rule.
   */
  private consumedControlFactsFor(projection: Projection, memberId: AgentTeamMemberId,
    consumed: readonly AgentTeamMainMarker[]): readonly AgentTeamControlFact[] {
    const facts: AgentTeamControlFact[] = []
    for (const marker of consumed) {
      if (!('activityRef' in marker)) continue
      const fact = projection.controlFacts.get(controlReceiptKey(memberId, marker.activityRef, ''))
      if (fact !== undefined) facts.push(fact)
    }
    return Object.freeze(facts)
  }

  /** The newest page through `readThrough` a read answers with, plus any older entry whose marker the read consumes, so no marker is cleared unseen. */
  private mainReadPage(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef, consumed: readonly AgentTeamMainMarker[], readThrough: number): readonly AgentTeamMainTimelineEntry[] {
    const sources = this.mainSourcesFrom(this.state, projectRef)
      .filter(source => source.sequence <= readThrough && (source.kind !== 'thread' || source.hidden !== true))
    const marked = new Set(consumed.map(marker => this.state.mainSourceByRef.get('messageRef' in marker ? marker.messageRef : marker.activityRef)?.sequence))
    const page = sources.filter((source, index) => index >= sources.length - MAIN_READ_PAGE_SIZE || marked.has(source.sequence))
    return this.mainEntries(page, this.mainUnreadFrom(this.state, memberId, projectRef))
  }

  private mainReadResult(memberId: AgentTeamMemberId, projectRef: AgentTeamProjectRef, readThrough: number,
    consumed: readonly AgentTeamMainMarker[], receipt?: AgentTeamOperationReceipt): AgentTeamMainStreamReadResult {
    return Object.freeze({ ...(receipt === undefined ? {} : { receipt }), projectRef, readThroughSequence: readThrough,
      entries: this.mainReadPage(memberId, projectRef, consumed, readThrough), consumedMarkers: consumed,
      standing: this.mainStandingFrom(this.state, memberId, projectRef) })
  }

  private mainEntries(sources: readonly MainSource[], unread: readonly MainUnreadItem[]): readonly AgentTeamMainTimelineEntry[] {
    const flags = new Map(unread.map(item => [item.source.sequence, item.direct]))
    return Object.freeze(sources.map(source => this.mainEntry(source, flags.has(source.sequence), flags.get(source.sequence) === true)))
  }

  private mainEntry(source: MainSource, unread: boolean, direct: boolean): AgentTeamMainTimelineEntry {
    if (source.kind === 'activity') {
      return Object.freeze({ kind: 'activity', sequence: source.sequence, occurredAt: source.activity.occurredAt, unread, direct, activity: source.activity })
    }
    if (source.kind === 'thread') {
      const card = this.mainThreadCard(source.threadRef)
      return Object.freeze({ kind: 'thread-card', sequence: source.sequence, occurredAt: card.anchor.occurredAt, unread, direct, card })
    }
    const parentRef = source.message.replyToMessageRef
    const parent = parentRef === undefined ? undefined : this.state.mainSourceByRef.get(parentRef)
    const replyTo = parent?.kind === 'message'
      ? Object.freeze({ sender: this.printableSender(parent.message.sender), excerpt: boundedOpeningLine(parent.message.body, GIST_SOURCE_MAX_CHARACTERS) })
      : undefined
    return Object.freeze({ kind: 'message', sequence: source.sequence, occurredAt: source.message.occurredAt, unread, direct,
      message: source.message, mentions: this.state.mentionsByMessage.get(source.message.messageRef) ?? [],
      ...(replyTo === undefined ? {} : { replyTo }) })
  }

  /** A card is the current state of its Thread, rebuilt on every read; it keeps no copy of the Thread's progress. */
  private mainThreadCard(threadRef: AgentTeamThreadRef): AgentTeamMainThreadCard {
    const thread = this.state.threads.get(threadRef)!
    const anchor = this.threadAnchor(threadRef)
    const facts = this.threadFacts(threadRef)
    const writers: AgentTeamMemberId[] = []
    let replyCount = 0
    for (const fact of facts) {
      if (fact.kind !== 'message') continue
      if (fact.message.messageRef !== anchor.messageRef) replyCount += 1
      if (!writers.includes(fact.message.sender)) writers.push(fact.message.sender)
    }
    const newest = facts.at(-1)!
    const task = thread.taskRef === undefined ? undefined : this.state.tasks.get(thread.taskRef)
    return Object.freeze({
      threadRef, anchor: Object.freeze({ messageRef: anchor.messageRef, sender: anchor.sender,
        preview: boundedOpeningLine(anchor.body, GIST_SOURCE_MAX_CHARACTERS), sequence: anchor.sequence, occurredAt: anchor.occurredAt }),
      ...(task === undefined ? {} : { task: Object.freeze({ taskRef: task.taskRef, taskNumber: this.state.taskNumberByTask.get(task.taskRef) ?? 0,
        status: task.status, resolution: task.resolution, accountable: task.accountable, liveClaimOwners: this.liveClaimOwners(task) }) }),
      replyCount, participants: Object.freeze(writers.map(memberId => this.memberActor(memberId))),
      newestSequence: newest.sequence, newestOccurredAt: newest.occurredAt, newestActor: this.inboxActorFor(newest),
    })
  }

  private printableSender(memberId: AgentTeamMemberId): string {
    return memberId === AGENT_TEAM_HUMAN_MEMBER_ID ? AGENT_TEAM_HUMAN_HANDLE : this.state.members.get(memberId)?.handle ?? memberId
  }

  private mainUnreadRequired(projectRef: AgentTeamProjectRef, unread: readonly MainUnreadItem[]): AgentTeamMainUnreadRequired {
    return Object.freeze({ kind: 'main_unread_required', projectRef, unreadCount: unread.length,
      directCount: unread.filter(item => item.direct).length, head: this.mainHeadFrom(this.state, projectRef),
      entries: this.mainEntries(unread.slice(-MAIN_READ_PAGE_SIZE).map(item => item.source), unread) })
  }

  /** The Agent whose ownership changed learns of it through a Main stream marker. */
  private ownerActivityInboxDelta(activity: AgentTeamMainActivity): AgentTeamInboxDelta {
    const marker: AgentTeamMainActivityMarker = Object.freeze({ memberId: activity.memberId, projectRef: activity.projectRef,
      activityRef: activity.activityRef, sequence: activity.sequence })
    return this.inboxDelta([], [], [], [], [], [], [marker])
  }

  private mainMessageInboxDelta(message: AgentTeamMainMessage, mentions: readonly AgentTeamMemberId[]): AgentTeamInboxDelta {
    const markers: AgentTeamMainMessageMarker[] = mentions.map(memberId => Object.freeze({ memberId, projectRef: message.projectRef,
      messageRef: message.messageRef, sequence: message.sequence }))
    return this.inboxDelta([], [], [], [], [], [], markers)
  }

  /** A Main stream reply answers a Main stream Message of the same Project; a Thread Message is never a target. */
  private requireMainReplyParent(ref: AgentTeamMessageRef | undefined, projectRef: AgentTeamProjectRef): AgentTeamMainMessage | undefined {
    if (ref === undefined) return undefined
    const source = this.state.mainSourceByRef.get(ref)
    if (source?.kind === 'message') {
      if (source.message.projectRef !== projectRef) throw new Error(`reply target '${ref}' belongs to another Project`)
      return source.message
    }
    const reason = this.state.messagesByRef.has(ref) ? 'is a Thread Message, and the Main stream answers only Main stream Messages'
      : `is not a recorded Message${this.unknownRefHint(ref, 'message', 'Message')}`
    throw new Error(`reply target '${ref}' ${reason} — ${recoveryFor('reply_target_unknown').sentence({ refused: `'${ref}'` })}`)
  }

  private mainPostResult(operation: AgentTeamMainMessagePostedOperation): AgentTeamPostMainMessageCommittedResult {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), message: operation.data.message,
      markers: operation.data.inbox.mainMarkers?.added ?? [] })
  }

  private startThreadResult(operation: AgentTeamThreadStartedOperation): AgentTeamStartThreadResult {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), message: operation.data.anchor,
      ...(operation.data.task === undefined ? {} : { task: operation.data.task }), thread: operation.data.thread,
      attention: operation.data.inbox.attention.set, directMarkers: operation.data.inbox.directMarkers.added,
      ...(operation.data.whiteboard === undefined ? {} : { whiteboard: operation.data.whiteboard }) })
  }

  private assertSameMainMessage(operation: AgentTeamOperation, request: AgentTeamAuthorizedPostMainMessageRequest, recipients: readonly AgentTeamMemberId[]): asserts operation is AgentTeamMainMessagePostedOperation {
    if (operation.kind !== 'team/main-message-posted' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.message.projectRef !== request.projectRef
      || operation.data.message.body !== request.body.trim() || !this.sameList(operation.data.mentions, recipients)
      || operation.data.message.replyToMessageRef !== request.replyToMessageRef
      || !this.sameList(operation.data.message.attachments?.map(attachment => attachment.attachmentId) ?? [],
        request.resolvedAttachments?.map(attachment => attachment.attachmentId) ?? [])) this.throwRequestCollision(request.requestId)
  }

  private assertSameThreadStart(operation: AgentTeamOperation, request: AgentTeamAuthorizedStartThreadRequest, recipients: readonly AgentTeamMemberId[]): asserts operation is AgentTeamThreadStartedOperation {
    if (operation.kind !== 'team/thread-started' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.projectRef !== request.projectRef
      || operation.data.kind !== request.kind || operation.data.anchor.body !== request.body.trim()
      || (operation.data.task?.accountable ?? undefined) !== (request.kind === 'task' ? request.accountable ?? (request.actor.kind === 'member' ? request.actor.memberId : AGENT_TEAM_HUMAN_MEMBER_ID) : undefined)
      || operation.data.whiteboard?.goal?.text !== (operation.data.task === undefined ? undefined : request.goal?.trim())
      || !this.sameList(operation.data.whiteboard?.gates.map(gate => gate.label) ?? [],
        operation.data.task === undefined ? [] : (request.gates ?? []).map(label => label.trim()))
      || !this.sameList(operation.data.task?.sourceThreadRefs ?? [], request.kind === 'task' ? request.sourceThreadRefs ?? [] : [])
      || !this.sameList(operation.data.mentions, recipients)
      || !this.sameList(operation.data.anchor.attachments?.map(attachment => attachment.attachmentId) ?? [],
        request.resolvedAttachments?.map(attachment => attachment.attachmentId) ?? [])) this.throwRequestCollision(request.requestId)
  }

  private assertSameMainRead(operation: AgentTeamOperation, request: AgentTeamAuthorizedMainStreamReadRequest, projectRef: AgentTeamProjectRef): asserts operation is AgentTeamMainStreamReadOperation {
    if (operation.kind !== 'team/main-stream-read' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.projectRef !== projectRef
      || (request.readThroughSequence !== undefined && operation.data.readThroughSequence !== request.readThroughSequence)) this.throwRequestCollision(request.requestId)
  }

  private unreadRequired(task: AgentTeamTask | undefined, thread: AgentTeamThread, unread: readonly AgentTeamThreadReadFact[]): AgentTeamUnreadRequired {
    return Object.freeze({ kind: 'unread_required', ...(task === undefined ? {} : { taskRef: task.taskRef }), threadRef: thread.threadRef,
      revision: thread.revision, unreadCount: unread.length, directCount: unread.filter(item => item.direct).length,
      facts: unread })
  }

  private staleRevision(actorMemberId: AgentTeamMemberId, task: AgentTeamTask | undefined, thread: AgentTeamThread, expectedRevision: number): AgentTeamStaleRevision {
    const relation = this.revisionRelationTo(thread, expectedRevision)
    const staleTokenKind = relation === 'reached' ? undefined : relation === 'known-absent' ? 'unrecognized' : 'unknown'
    return Object.freeze({ kind: 'stale_revision', ...(task === undefined ? {} : { taskRef: task.taskRef }), threadRef: thread.threadRef,
      expectedRevision, revision: thread.revision,
      ...(staleTokenKind === undefined ? {} : { staleTokenKind }),
      facts: this.factsAfter(actorMemberId, thread.threadRef, expectedRevision) })
  }

  /**
   * How the token a stale writer used relates to this Thread's revisions.
   *
   * `before-first-fact` is a token from before this Thread existed — the writer
   * may simply have read it a moment too early. `known-absent` is a token this
   * Thread's revisions skipped over: the writer copied it from another Thread or
   * invented it, so the way out names that instead of pointing at facts that
   * were never missed. `reached` means the revision really was a point this
   * Thread passed, so the write is a plain race.
   */
  private revisionRelationTo(thread: AgentTeamThread, expectedRevision: number): 'before-first-fact' | 'known-absent' | 'reached' {
    const facts = this.threadFactsFrom(this.state, thread.threadRef)
    const first = facts[0]?.sequence
    if (first === undefined || expectedRevision < first) return 'before-first-fact'
    return facts.some(fact => fact.sequence === expectedRevision) ? 'reached' : 'known-absent'
  }

  /**
   * The facts committed strictly after `sequence` — the increment a stale
   * writer never saw. `unread_required` already carries its own batch through
   * `unreadFor`; this is the revision gate's equivalent, where the missed
   * facts are simply those past the obsolete token. `unread` is true by
   * construction (the writer's token predates them) and `direct` resolves
   * through the same marker lookup a read uses, so the two surfaces can never
   * disagree about which facts were aimed at this reader.
   */
  private factsAfter(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef, sequence: number): readonly AgentTeamThreadReadFact[] {
    const projection = this.state
    const result: AgentTeamThreadReadFact[] = []
    for (const fact of this.threadFactsFrom(projection, threadRef)) {
      if (fact.sequence <= sequence) continue
      result.push(this.readFactFrom(projection, memberId, fact, true))
    }
    return Object.freeze(result)
  }

  /**
   * Assemble the departure snapshot every releasing entry persists. The four
   * entries differ in scope (which Claims release, whose Attention and markers
   * clear), in the shape of their release Activities (per owner and Thread for a
   * Project, one per Thread for a Member), and in the responsibility-return
   * range; those differences are arguments here, not branches in the callers.
   *
   * Pure by contract: it reads the live projection through the existing helpers
   * and returns a frozen snapshot. It never writes a table, never advances the
   * projection, and never mints an operation — each entry still owns its
   * operation kind, its primary entity's state change, and the membership
   * difference that makes archive a hidden state and remove a real departure.
   */
  private buildReleaseSnapshot(input: {
    /** Claims this entry releases, already filtered by scope. */
    readonly claims: readonly AgentTeamClaim[]
    /** Claims projected as released, so a Task's status derives from the post-release set. */
    readonly projected: ReadonlyMap<AgentTeamClaimRef, AgentTeamClaim>
    /** Release Activities, already grouped and ordered the way this entry writes them. */
    readonly activities: readonly AgentTeamClaimsReleasedActivity[]
    /** The Member whose open Tasks return to the Human; `undefined` validates every owner, which is what archiving a Project releases. */
    readonly memberId: AgentTeamMemberId | undefined
    /** Project scoping the responsibility return; `undefined` searches every Project. */
    readonly projectRefs: ReadonlySet<AgentTeamProjectRef> | undefined
    readonly sequence: number
    /** Attention and marker cleanup for the departing scope. */
    readonly cleanup: AgentTeamInboxDelta
  }): AgentTeamReleaseSnapshot {
    const returned = this.accountabilityReturnsForCleanup(this.state, input.memberId, input.sequence, input.projectRefs)
    const { tasks, threads } = this.mergeResponsibilityReturn(
      this.tasksForClaims(input.claims, input.projected),
      this.threadsForActivities(input.activities),
      returned,
    )
    // The responsibility return carries its own activity markers, so they are
    // the only ones added here; every other bucket is the entry's own cleanup.
    const inbox = this.inboxDelta([], input.cleanup.attention.removed, [], input.cleanup.directMarkers.removed,
      returned.markers, input.cleanup.activityMarkers.removed, [], input.cleanup.mainMarkers?.removed ?? [],
      [], input.cleanup.reminderMarkers?.removed ?? [])
    // The caller's array is copied, not frozen in place: the snapshot is what the
    // operation data and the released result both hand out, so the copy is what
    // keeps a caller from editing committed Claim records through the array it
    // passed in. Every other bucket is already built here from frozen parts.
    return Object.freeze({
      claims: Object.freeze([...input.claims]),
      activities: input.activities,
      transfers: returned.transfers,
      tasks,
      threads,
      inbox,
    })
  }

  private releaseSummaries(
    claims: readonly AgentTeamClaim[],
    actor: AgentTeamMemberId,
    sequence: number,
  ): readonly AgentTeamClaimsReleasedActivity[] {
    const byThread = new Map<AgentTeamThreadRef, AgentTeamClaim[]>()
    for (const claim of claims) {
      const grouped = byThread.get(claim.threadRef) ?? []
      grouped.push(claim)
      byThread.set(claim.threadRef, grouped)
    }
    return Object.freeze([...byThread.entries()].map(([threadRef, grouped]) => Object.freeze({ activityRef: this.ref('activity'),
      kind: 'claims_released' as const, taskRef: grouped[0]!.taskRef, threadRef, actor, sequence,
      claimRefs: Object.freeze(grouped.map(claim => claim.claimRef).sort()) })))
  }

  private threadsForActivities(activities: readonly AgentTeamClaimsReleasedActivity[]): readonly AgentTeamThread[] {
    return Object.freeze(activities.map(activity => Object.freeze({ ...this.requireThread(activity.threadRef), revision: activity.sequence })))
  }

  private claimsForTask(taskRef: AgentTeamTaskRef): readonly AgentTeamClaim[] {
    return this.claimsForTaskFrom(this.state, taskRef)
  }

  private claimsForTaskFrom(projection: Projection, taskRef: AgentTeamTaskRef): readonly AgentTeamClaim[] {
    return Object.freeze([...(projection.claimsByTask.get(taskRef) ?? [])])
  }

  private claimsForVisibleTasks(tasks: readonly AgentTeamTask[]): readonly AgentTeamClaim[] {
    return Object.freeze(tasks.flatMap(task => [...(this.state.claimsByTask.get(task.taskRef) ?? [])]))
  }

  private tasksForClaims(claims: readonly AgentTeamClaim[], projected: ReadonlyMap<AgentTeamClaimRef, AgentTeamClaim>): readonly AgentTeamTask[] {
    return Object.freeze([...new Set(claims.map(claim => claim.taskRef))].map(taskRef => {
      const task = this.state.tasks.get(taskRef)!
      return Object.freeze({ ...task, status: this.deriveResolvedTaskStatus(task, projected.values()) })
    }))
  }

  /** Resolve one Task's Thread for a workspace-authorized actor; Member actors must belong to the Task's Project. */
  private threadForActor(actor: AgentTeamHumanActor | AgentTeamMemberActor, workspaceId: WorkspaceId, taskRef: AgentTeamTaskRef): { readonly task: AgentTeamTask; readonly thread: AgentTeamThread } {
    const task = this.requireTask(workspaceId, taskRef)
    const thread = this.requireThread(task.threadRef)
    this.assertThreadProjectActive(task.projectRef)
    if (this.state.rulesVersion >= 2) this.requireProjectMemberActor(actor, task.projectRef)
    else if (actor.kind === 'member') this.requireMemberProject(this.requireMember(actor.memberId), task.projectRef)
    return { task, thread }
  }

  /**
   * Business outcomes that defer a thread write: unread work first, then a
   * stale revision.
   *
   * The unread gate has a second chance before it refuses: when every unread
   * fact is already on this Member's model-visible surface in full, the model
   * has genuinely read the content, and refusing the write would buy nothing
   * but a round-trip. That exemption writes no ledger state — no watermark
   * advance, no marker consumed — it only declines to refuse this one write,
   * so the durable "has this been read" answer stays exactly what it was.
   */
  private deferredThreadWrite(actorMemberId: AgentTeamMemberId, task: AgentTeamTask | undefined, thread: AgentTeamThread, baseRevision: number, call?: AgentTeamLedgerCall | undefined): AgentTeamUnreadRequired | AgentTeamStaleRevision | undefined {
    const unread = this.unreadFor(actorMemberId, thread.threadRef)
    if (unread.length > 0 && !this.factsVisibleFor(call, actorMemberId, unread, thread.threadRef)) return this.unreadRequired(task, thread, unread)
    if (baseRevision !== thread.revision) return this.staleRevision(actorMemberId, task, thread, baseRevision)
    return undefined
  }

  /**
   * Whether every unread fact is already on this Member's visible surface.
   * Fail-closed in every direction: an absent probe, an empty answer, or one
   * fact the surface cannot show means the write is not exempt. The probe is
   * the Host's, because the surface is runtime state the ledger never holds.
   */
  private visibleSurfaceExempts(memberId: AgentTeamMemberId, unread: readonly AgentTeamThreadReadFact[], threadRef: AgentTeamThreadRef): boolean {
    const probe = this.areFactsVisible
    if (probe === undefined) return false
    return probe(memberId, unread, threadRef)
  }

  private factsVisibleFor(call: AgentTeamLedgerCall | undefined, memberId: AgentTeamMemberId, unread: readonly AgentTeamThreadReadFact[], threadRef: AgentTeamThreadRef): boolean {
    if (call !== undefined) return call.factsVisible(unread, threadRef)
    return this.visibleSurfaceExempts(memberId, unread, threadRef)
  }

  private mainEntriesVisibleFor(call: AgentTeamLedgerCall | undefined, memberId: AgentTeamMemberId, entries: readonly AgentTeamMainTimelineEntry[], projectRef: AgentTeamProjectRef): boolean {
    if (call !== undefined) return call.mainEntriesVisible(entries, projectRef)
    return this.areMainEntriesVisible?.(memberId, entries, projectRef) ?? false
  }

  /** Commit projections shared by the Message-sent and Thread-replied results. */
  private committedMessageResult(operation: AgentTeamThreadRepliedOperation, undelivered: readonly AgentTeamMemberId[] = []) {
    return { kind: 'committed' as const, receipt: this.receipt(operation), message: operation.data.message,
      ...(operation.data.task === undefined ? {} : { task: operation.data.task }), thread: operation.data.thread, attention: operation.data.inbox.attention.set,
      directMarkers: operation.data.inbox.directMarkers.added,
      ...(undelivered.length === 0 ? {} : { undeliveredMentions: undelivered }) }
  }

  private threadAnchor(threadRef: AgentTeamThreadRef): AgentTeamMessage {
    return this.threadAnchorFrom(this.state, threadRef)
  }

  private threadAnchorFrom(projection: Projection, threadRef: AgentTeamThreadRef): AgentTeamMessage {
    const anchor = projection.anchorByThread.get(threadRef)
    if (anchor === undefined) throw new Error(`Thread '${threadRef}' has no anchor Message`)
    return anchor
  }

  private threadFactKey(fact: AgentTeamThreadFact): string {
    return fact.kind === 'message' ? `message:${fact.message.messageRef}` : `activity:${fact.activity.activityRef}`
  }

  /**
   * Display numbers for Tasks: one counter per home Project, in creation
   * order. This is the single numbering authority — Project cards, Thread
   * headings, cross-project ref resolution, and inbox renders all show the
   * ordinal the Task holds inside its own Project. The ordinals are derived
   * at replay time (`taskNumberByTask`); this read only filters them to one
   * Workspace.
   */
  private taskNumbers(workspaceId: WorkspaceId): Map<AgentTeamTaskRef, number> {
    const numbers = new Map<AgentTeamTaskRef, number>()
    for (const [taskRef, taskNumber] of this.state.taskNumberByTask) {
      const task = this.state.tasks.get(taskRef)
      if (task === undefined || this.state.projects.get(task.projectRef)?.workspaceId !== workspaceId) continue
      numbers.set(taskRef, taskNumber)
    }
    return numbers
  }

  private hasActiveClaim(memberId: AgentTeamMemberId, taskRef: AgentTeamTaskRef): boolean {
    return this.hasActiveClaimFrom(this.state, memberId, taskRef)
  }

  private hasActiveClaimFrom(projection: Projection, memberId: AgentTeamMemberId, taskRef: AgentTeamTaskRef): boolean {
    return [...projection.claims.values()].some(claim => claim.owner === memberId && claim.taskRef === taskRef && claim.state === 'active')
  }

  private deriveResolvedTaskStatus(task: AgentTeamTask, claims: Iterable<AgentTeamClaim>): AgentTeamTask['status'] {
    return task.resolution === 'accepted' ? 'done' : task.resolution === 'closed' ? 'closed' : this.deriveTaskStatus(task.taskRef, claims)
  }

  private deriveTaskStatus(taskRef: AgentTeamTaskRef, claims: Iterable<AgentTeamClaim>): AgentTeamTask['status'] {
    const relevant = [...claims].filter(claim => claim.taskRef === taskRef)
    if (relevant.some(claim => claim.state === 'active')) return 'in_progress'
    if (relevant.some(claim => claim.state === 'done')) return 'in_review'
    return 'todo'
  }

  private setMemberState(request: AgentTeamAuthorizedSetMemberStateRequest, state: 'enabled' | 'suspended'): Promise<AgentTeamLedgerResult<AgentTeamDurableMemberResult>> {
    return this.enqueue(async () => {
      const existing = this.state.byRequest.get(request.requestId)
      if (existing !== undefined) {
        this.assertSameMemberState(existing, request, state)
        return this.resolved(this.memberResult(existing))
      }
      this.assertHumanActor(request.actor)
      const member = this.requireMember(request.memberId)
      const prior = state === 'suspended' ? 'enabled' : 'suspended'
      if (member.state !== prior) throw new Error(`Agent Member '${member.memberId}' is already ${member.state}`)
      const next = storedMember({ ...member, state }, this.durableMemberSessionOf(member))
      const operation: AgentTeamMemberSuspendedOperation | AgentTeamMemberResumedOperation = state === 'suspended'
        ? Object.freeze({ ...this.operationBase(request, this.nextSequence()), kind: 'team/member-suspended', data: Object.freeze({ member: next }) })
        : Object.freeze({ ...this.operationBase(request, this.nextSequence()), kind: 'team/member-resumed', data: Object.freeze({ member: next }) })
      await this.table.put(operation.operationId, operation)
      this.applyAndAdvanceProjectionVersion(operation)
      return this.committed(this.memberResult(operation))
    })
  }

  private assertActorForWorkspace(actor: AgentTeamHumanActor | AgentTeamMemberActor, workspaceId: WorkspaceId): AgentTeamHumanActor | AgentTeamMemberActor {
    if (actor.kind === 'human') {
      this.assertHumanActor(actor)
      return actor
    }
    const member = this.assertMemberActor(actor)
    if (!this.participatesIn(member.memberId, workspaceId)) throw new Error('Member cannot mutate another Workspace')
    return actor
  }

  private assertHumanActor(actor: AgentTeamActor): void {
    const initialization = this.initialization()
    // memberId is the durable Human authority; the handle is display-only.
    if (actor.kind !== 'human' || actor.memberId !== initialization.data.humanMemberId) {
      throw new Error('agent-team operation lacks Human authority')
    }
  }

  private assertMemberActor(actor: AgentTeamMemberActor): AgentTeamAgentMember {
    const member = this.requireMember(actor.memberId)
    if (member.state !== 'enabled' || member.handle !== actor.handle) throw new Error('agent-team operation lacks enabled Member authority')
    return member
  }

  /** Shortest accepted UUID abbreviation after the branded prefix. */
  private static readonly MIN_REF_UUID_PREFIX = 6

  private isRefAbbreviationTail(tail: string): boolean {
    return tail.length >= AgentTeamLedger.MIN_REF_UUID_PREFIX && /^[0-9a-f]+$/i.test(tail)
  }

  /**
   * Full map key for one branded ref, tolerating a unique UUID abbreviation.
   * Exact refs win; an abbreviated ref (prefix plus at least 6 hex chars,
   * hyphens ignored) resolves only when it matches exactly one key. Returns
   * undefined for unknown or ambiguous refs so lenient callers can degrade
   * without throwing.
   */
  private uniqueRefKey<TKey extends string>(map: ReadonlyMap<TKey, unknown>, ref: string, prefix: string): TKey | undefined {
    if (map.has(ref as TKey)) return ref as TKey
    const tail = ref.startsWith(`${prefix}:`) ? ref.slice(prefix.length + 1).replaceAll('-', '') : undefined
    if (tail === undefined || !this.isRefAbbreviationTail(tail)) return undefined
    const lower = tail.toLowerCase()
    const candidates = [...map.keys()].filter(key => key.slice(prefix.length + 1).replaceAll('-', '').startsWith(lower))
    return candidates.length === 1 ? candidates[0] : undefined
  }

  /** uniqueRefKey with the established unknown/ambiguous error contract and hints. */
  private requireRefKey<TKey extends string>(map: ReadonlyMap<TKey, unknown>, ref: string, prefix: string, label: string): TKey {
    const key = this.uniqueRefKey(map, ref, prefix)
    if (key !== undefined) return key
    const tail = ref.startsWith(`${prefix}:`) ? ref.slice(prefix.length + 1).replaceAll('-', '') : undefined
    if (tail !== undefined && this.isRefAbbreviationTail(tail)) {
      const lower = tail.toLowerCase()
      const candidates = [...map.keys()].filter(candidate => candidate.slice(prefix.length + 1).replaceAll('-', '').toLowerCase().startsWith(lower))
      if (candidates.length > 1) {
        throw new Error(`ambiguous ${label} ref '${ref}' matches ${candidates.map(candidate => `'${candidate}'`).join(', ')} — ${recoveryFor('ambiguous_ref').sentence({ refused: `'${ref}'` })}`)
      }
    }
    throw new Error(`unknown ${label} ref '${ref}'${this.unknownRefHint(ref, prefix, label)} — ${recoveryFor('unknown_ref').sentence({ refused: `${label} '${ref}'` })}`)
  }

  /** Agents strip the branded prefix or abbreviate UUIDs when echoing refs; point at the fix instead of a bare lookup failure. */
  private unknownRefHint(ref: string, prefix: string, label: string): string {
    if (!ref.startsWith(`${prefix}:`)) {
      return ` A ${label} ref must start with '${prefix}:'; reuse the full ref exactly as returned by Team tools ('${prefix}:${ref}').`
    }
    const tail = ref.slice(prefix.length + 1).replaceAll('-', '')
    return this.isRefAbbreviationTail(tail)
      ? ` No ${label} matches this UUID prefix; reuse the full ref exactly as returned by Team tools.`
      : ` A ${label} ref needs at least 6 hex characters after '${prefix}:', or the full ref exactly as returned by Team tools.`
  }

  private requireTask(workspaceId: WorkspaceId, taskRef: AgentTeamTaskRef): AgentTeamTask {
    const task = this.state.tasks.get(this.requireRefKey(this.state.tasks, taskRef, 'task', 'Task'))
    if (task === undefined) throw new Error(`unknown Task ref '${taskRef}'${this.unknownRefHint(taskRef, 'task', 'Task')}`)
    if (this.state.projects.get(task.projectRef)?.workspaceId !== workspaceId) throw new Error(`Task '${taskRef}' does not belong to Workspace '${workspaceId}'`)
    return task
  }

  private requireThread(threadRef: AgentTeamThreadRef): AgentTeamThread {
    const thread = this.state.threads.get(this.requireRefKey(this.state.threads, threadRef, 'thread', 'Thread'))
    if (thread === undefined) throw new Error(`unknown Thread ref '${threadRef}'${this.unknownRefHint(threadRef, 'thread', 'Thread')}`)
    return thread
  }

  private projectRefForThread(threadRef: AgentTeamThreadRef): AgentTeamProjectRef | undefined {
    return this.projectRefForThreadFrom(this.state, threadRef)
  }

  /**
   * The Project one read resolves against, or undefined when it is not on Team
   * read surfaces at all.
   *
   * Archival removes a Project and everything it owns from every read: its
   * Threads, Tasks, Claims, and Messages stop resolving, and participation ends
   * with it. This is the single definition of that rule for reads; writes use
   * `requireActiveProject`, and Thread-scoped writes `assertThreadProjectActive`.
   */
  private visibleProject(project: AgentTeamProject | undefined): AgentTeamProject | undefined {
    return project?.state === 'archived' ? undefined : project
  }

  private projectRefForThreadFrom(projection: Projection, threadRef: AgentTeamThreadRef): AgentTeamProjectRef | undefined {
    return projection.projectRefByThread.get(threadRef)
  }

  private threadContextForActor(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    workspaceId: WorkspaceId,
    request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined },
  ): { readonly task?: AgentTeamTask; readonly thread: AgentTeamThread; readonly projectRef: AgentTeamProjectRef } {
    const resolved = this.threadContextFrom(this.state, workspaceId, request)
    if (actor.kind === 'member') {
      if (this.state.rulesVersion >= 2) this.requireProjectMemberActor(actor, resolved.projectRef)
      else this.requireMemberProject(this.requireMember(actor.memberId), resolved.projectRef)
    }
    return resolved
  }

  private threadContextFrom(
    projection: Projection,
    workspaceId: WorkspaceId,
    request: { threadRef?: AgentTeamThreadRef | undefined; taskRef?: AgentTeamTaskRef | undefined },
  ): { readonly task?: AgentTeamTask; readonly thread: AgentTeamThread; readonly projectRef: AgentTeamProjectRef } {
    if (request.threadRef === undefined && request.taskRef === undefined) throw new Error('Thread addressing requires threadRef or taskRef')
    let thread: AgentTeamThread | undefined
    let task: AgentTeamTask | undefined
    if (request.threadRef !== undefined) {
      const threadKey = this.requireRefKey(projection.threads, request.threadRef, 'thread', 'Thread')
      thread = projection.threads.get(threadKey)
      if (thread === undefined) throw new Error(`unknown Thread ref '${request.threadRef}'${this.unknownRefHint(request.threadRef, 'thread', 'Thread')}`)
      task = thread.taskRef === undefined ? undefined : projection.tasks.get(thread.taskRef)
    }
    if (request.taskRef !== undefined) {
      const taskKey = this.requireRefKey(projection.tasks, request.taskRef, 'task', 'Task')
      const byTask = projection.tasks.get(taskKey)
      if (byTask === undefined) throw new Error(`unknown Task ref '${request.taskRef}'${this.unknownRefHint(request.taskRef, 'task', 'Task')}`)
      if (task !== undefined && task.taskRef !== byTask.taskRef) throw new Error(`Task '${request.taskRef}' does not belong to Thread '${request.threadRef}'`)
      if (thread !== undefined && byTask.threadRef !== thread.threadRef) throw new Error(`Task '${request.taskRef}' does not belong to Thread '${thread.threadRef}'`)
      task = byTask
      thread = projection.threads.get(byTask.threadRef)
      if (thread === undefined) throw new Error(`unknown Thread ref '${byTask.threadRef}'`)
    }
    if (thread === undefined) throw new Error('unknown Thread')
    const projectRef = this.projectRefForThreadFrom(projection, thread.threadRef)
    if (projectRef === undefined) throw new Error(`Thread '${thread.threadRef}' has no Project`)
    if (projection.projects.get(projectRef)?.workspaceId !== workspaceId) throw new Error(`Thread '${thread.threadRef}' does not belong to Workspace '${workspaceId}'`)
    // Replay stays honest: operations predating the archival resolve against
    // the then-active Project because replay applies in sequence.
    if (projection.projects.get(projectRef)?.state === 'archived') {
      throw new Error(`Project '${projectRef}' is archived and no longer accepts Team work`)
    }
    if (task !== undefined && task.projectRef !== projectRef) throw new Error(`Task '${task.taskRef}' does not belong to Thread '${thread.threadRef}'`)
    return { ...(task === undefined ? {} : { task }), thread, projectRef }
  }

  private requireProject(workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef): AgentTeamProject {
    const project = this.state.projects.get(this.requireRefKey(this.state.projects, projectRef, 'project', 'Project'))
    if (project === undefined) throw new Error(`unknown Project ref '${projectRef}'${this.unknownRefHint(projectRef, 'project', 'Project')}`)
    if (project.workspaceId !== workspaceId) throw new Error(`Project '${projectRef}' does not belong to Workspace '${workspaceId}'`)
    return project
  }

  /** Guard for every mutating or Project-scoped surface flow: archived Projects reject. */
  private requireActiveProject(workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef): AgentTeamProject {
    const project = this.requireProject(workspaceId, projectRef)
    if (project.state === 'archived') throw new Error(`Project '${projectRef}' is archived and no longer accepts Team work`)
    return project
  }

  /** Thread-mutation guard: the Project owning the Thread must still be active. */
  private assertThreadProjectActive(projectRef: AgentTeamProjectRef): void {
    if (this.state.projects.get(projectRef)?.state === 'archived') {
      throw new Error(`Project '${projectRef}' is archived and no longer accepts Team work`)
    }
  }

  private requireMember(memberId: AgentTeamMemberId): AgentTeamAgentMember {
    const member = this.state.members.get(this.requireRefKey(this.state.members, memberId, 'member', 'Agent Member'))
    if (member === undefined) throw new Error(`unknown Agent Member '${memberId}'`)
    return member
  }

  /** The Session a Member's stored snapshot carries: origin binding, else its latest stored snapshot. */
  durableMemberSessionOf(member: { readonly memberId: AgentTeamMemberId; readonly workspaceId?: WorkspaceId }): SessionId {
    // The Session the Member's records carry: the value every lifecycle, tool and model write
    // preserves, and the one a binding replacement leaves untouched.
    const stored = latestStoredMemberOf(this.state.ordered, member.memberId)
    if (stored !== undefined) return stored.sessionId
    const workspaceId = member.workspaceId ?? this.state.members.get(member.memberId)?.workspaceId
    if (workspaceId !== undefined) {
      const bound = this.state.executionBindings.get(bindingKey(member.memberId, workspaceId))
      if (bound !== undefined) return bound.currentSessionId
    }
    throw new Error(`Agent Member '${member.memberId}' has no recorded Session`)
  }

  bindingSessionOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): SessionId | undefined {
    return this.state.executionBindings.get(bindingKey(memberId, workspaceId))?.currentSessionId
  }
  storedSessionOf(memberId: AgentTeamMemberId, beforeSequence?: number): SessionId | undefined {
    return latestStoredMemberOf(this.state.ordered, memberId, beforeSequence)?.sessionId
  }

  originMemberSnapshotOf(memberId: AgentTeamMemberId): StoredAgentTeamMember | undefined {
    return latestStoredMemberOf(this.state.ordered, memberId)
  }

  /**
   * Live-side write gate for a Member acting in a Project: participation in the
   * Workspace that owns the Project. Joining the Project is not a prerequisite —
   * a Member who works in this Workspace can reply, claim, follow and read here.
   */
  private requireMemberProject(member: AgentTeamAgentMember, projectRef: AgentTeamProjectRef): void {
    const project = this.state.projects.get(projectRef)
    if (project === undefined || !this.participatesIn(member.memberId, project.workspaceId)) {
      throw new Error(`Agent Member '${member.memberId}' is not authorized for Project '${projectRef}'`)
    }
  }

  /**
   * Replay-side write authorization for one Project's operations:
   * participation in the Workspace that owns the Project. Project membership
   * is a Human-side organisation and is not a write gate, but historical
   * operations were checked against it; every actor that passed the
   * membership form also participates, so this form never rejects a record
   * the membership form accepted.
   */
  private participatesInProjectWorkspaceFrom(projection: Projection, projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): boolean {
    const workspaceId = projection.projects.get(projectRef)?.workspaceId
    return workspaceId !== undefined && this.participatesInFrom(projection, memberId, workspaceId)
  }

  /**
   * Whether a Member takes part in a Project (the visibility question),
   * derived from taking part in any Thread of the Project, or from an
   * explicit membership a historical ledger still carries. The explicit half
   * keeps old ledgers reproducible (a Member added by `project-member-joined`
   * who never wrote a word must still see the Project); nothing new is
   * enrolled. Deriving from Threads is what makes a Member mentioned into a
   * Thread see the Project that Thread belongs to.
   */
  private isProjectMember(projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): boolean {
    return this.isProjectMemberFrom(this.state, projectRef, memberId)
  }

  private isProjectMemberFrom(projection: Projection, projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): boolean {
    // Deriving stays inside the Workspace boundary: a Member who has left the
    // Workspace stops seeing its Projects even though the Threads it wrote
    // there are still on the record.
    if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID) return false
    const project = projection.projects.get(projectRef)
    if (project === undefined || !this.participatesInFrom(projection, memberId, project.workspaceId)) return false
    if (projection.rulesVersion >= 2) {
      // Version 2 widens membership to owners and anyone ever named in the Project, and drops departed Members,
      // enrolled ones included: the rule intersects every source with the Member lifecycle (spec §2).
      const state = projection.members.get(memberId)?.state
      if (state === 'inactive' || state === 'archived') return false
      if (projection.owners.get(projectRef)?.has(memberId) === true) return true
      if (projection.mentionedByProject.get(projectRef)?.has(memberId) === true) return true
      if (projection.memberships.get(projectRef)?.has(memberId) === true) return true
    } else if (projection.memberships.get(projectRef)?.has(memberId) === true) {
      return true
    }
    for (const threadRef of this.projectThreadRefsFrom(projection, projectRef)) {
      if (this.everParticipatedFrom(projection, threadRef, memberId)) return true
    }
    return false
  }

  /** Every Thread of the Project, taskful or taskless — the scope both cleanup validators replay against. */
  private projectThreadRefs(projectRef: AgentTeamProjectRef): Set<AgentTeamThreadRef> {
    return this.projectThreadRefsFrom(this.state, projectRef)
  }

  private projectThreadRefsFrom(projection: Projection, projectRef: AgentTeamProjectRef): Set<AgentTeamThreadRef> {
    return new Set([...projection.threads.keys()].filter(threadRef => this.projectRefForThreadFrom(projection, threadRef) === projectRef))
  }

  /** The Workspace authorization question: does this Member participate in this Workspace. */
  participatesIn(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): boolean {
    return this.participatesInFrom(this.state, memberId, workspaceId)
  }

  private participatesInFrom(projection: Projection, memberId: AgentTeamMemberId, workspaceId: WorkspaceId): boolean {
    return projection.participations.get(memberId)?.has(workspaceId) === true
  }

  /** Every Workspace the Member participates in: the default first, then the rest sorted. */
  workspacesOf(memberId: AgentTeamMemberId): readonly WorkspaceId[] {
    return Object.freeze(this.workspacesOfFrom(this.state, memberId))
  }

  private workspacesOfFrom(projection: Projection, memberId: AgentTeamMemberId): WorkspaceId[] {
    const member = projection.members.get(memberId)
    if (member === undefined) return []
    const rest = [...(projection.participations.get(memberId) ?? new Set<WorkspaceId>())]
      .filter(workspaceId => workspaceId !== member.workspaceId).sort()
    return [member.workspaceId, ...rest]
  }

  /** Whether two Members share at least one Workspace participation — the handle-uniqueness scope. */
  private participationOverlapFrom(projection: Projection, leftMemberId: AgentTeamMemberId, rightMemberId: AgentTeamMemberId): boolean {
    const left = projection.participations.get(leftMemberId)
    const right = projection.participations.get(rightMemberId)
    if (left === undefined || right === undefined) return false
    for (const workspaceId of left) if (right.has(workspaceId)) return true
    return false
  }

  /** Every Thread in the Workspace — the scope a Workspace leave replays its cleanup against. */
  private workspaceThreadRefs(workspaceId: WorkspaceId): Set<AgentTeamThreadRef> {
    return this.workspaceThreadRefsFrom(this.state, workspaceId)
  }

  private workspaceProjectRefsFrom(projection: Projection, workspaceId: WorkspaceId): Set<AgentTeamProjectRef> {
    return new Set([...projection.projects.values()].filter(project => project.workspaceId === workspaceId).map(project => project.projectRef))
  }

  private workspaceThreadRefsFrom(projection: Projection, workspaceId: WorkspaceId): Set<AgentTeamThreadRef> {
    return new Set([...projection.threads.keys()].filter(threadRef => {
      const projectRef = this.projectRefForThreadFrom(projection, threadRef)
      return projectRef !== undefined && projection.projects.get(projectRef)?.workspaceId === workspaceId
    }))
  }

  private assertJoinableMember(workspaceId: WorkspaceId, memberId: AgentTeamMemberId): void {
    const member = this.requireMember(memberId)
    if (!this.participatesIn(memberId, workspaceId)) throw new Error(`Agent Member '${memberId}' does not participate in Workspace '${workspaceId}'`)
    if (member.state !== 'enabled') throw new Error(`Agent Member '${memberId}' is ${member.state}; only enabled Members can join a Project`)
  }

  private normalizeUnique<T extends string>(values: readonly T[] | undefined, label: string): readonly T[] {
    const unique = new Set(values ?? [])
    if (unique.size !== (values?.length ?? 0)) throw new Error(`${label} contains duplicate Member refs`)
    return Object.freeze([...unique].sort())
  }

  /**
   * Names a Message body may address in one Project: every live Member who
   * participates in the Project's Workspace plus the Human. A name outside this
   * set stays prose, which is what keeps an incidental name-drop from reaching
   * someone the Workspace cannot deliver to.
   *
   * Participation, not Project membership, is the boundary: Project membership
   * is a Human-side organisation of the Workspace, so a Member who works in
   * this Workspace is addressable here without first being enrolled in the
   * Project. `@all` is narrower than this set — see `allRecipientsFor`.
   *
   * The Human is reachable under two names: the current display handle and the
   * permanent `human` alias, so a rename never silently orphans `@human`
   * (matching ignores case, and chips render the display name either way).
   * The alias yields when another candidate already answers to it, so one
   * written name never notifies two different Members; enrollment reserves the
   * literal, so that yield only ever covers data predating the reservation.
   */
  private mentionCandidatesFor(projectRef: AgentTeamProjectRef): readonly AgentTeamBodyMentionCandidate[] {
    const workspaceId = this.state.projects.get(projectRef)?.workspaceId
    const candidates: AgentTeamBodyMentionCandidate[] = [{ memberId: AGENT_TEAM_HUMAN_MEMBER_ID, handle: this.humanHandle }]
    for (const member of this.state.members.values()) {
      if (member.state === 'inactive' || member.state === 'archived') continue
      if (workspaceId === undefined || !this.participatesIn(member.memberId, workspaceId)) continue
      candidates.push({ memberId: member.memberId, handle: member.handle })
    }
    return this.withHumanAlias(candidates)
  }

  /**
   * The Member set `@all` stands for in one Project: the Members who take part
   * in that Project plus the Human. Deliberately narrower than the names a body
   * may address — a Member can be named by hand from anywhere in the Workspace,
   * while `@all` only reaches the people already in this conversation.
   */
  private allRecipientsFor(projectRef: AgentTeamProjectRef): readonly AgentTeamMemberId[] {
    const memberIds: AgentTeamMemberId[] = [AGENT_TEAM_HUMAN_MEMBER_ID]
    for (const member of this.state.members.values()) {
      if (member.state === 'inactive' || member.state === 'archived') continue
      if (!this.isProjectMember(projectRef, member.memberId)) continue
      memberIds.push(member.memberId)
    }
    return Object.freeze(memberIds.sort())
  }

  private withHumanAlias(candidates: readonly AgentTeamBodyMentionCandidate[]): readonly AgentTeamBodyMentionCandidate[] {
    const taken = candidates.some(candidate => candidate.handle.normalize('NFKC').trim().toLowerCase() === AGENT_TEAM_HUMAN_HANDLE)
    if (taken || this.humanHandle.normalize('NFKC').trim().toLowerCase() === AGENT_TEAM_HUMAN_HANDLE) return Object.freeze([...candidates])
    return Object.freeze([...candidates, { memberId: AGENT_TEAM_HUMAN_MEMBER_ID, handle: AGENT_TEAM_HUMAN_HANDLE }])
  }

  /**
   * Resolve the Message one reply answers, inside the Thread being written.
   *
   * The ref is checked against the ledger's own Message index instead of being
   * trusted: a ref from another Thread would render as a quote of a
   * conversation this reader cannot follow, and an unknown ref would render as
   * a dangling quote. Both are refused at write time, so every stored reply has
   * a parent a reader can actually be taken to.
   */
  private requireReplyParent(request: AgentTeamAuthorizedReplyRequest, threadRef: AgentTeamThreadRef): AgentTeamMessage | undefined {
    const ref = request.replyToMessageRef
    if (ref === undefined) return undefined
    const parent = this.state.messagesByRef.get(ref)
    if (parent === undefined) throw new Error(`reply target '${ref}' is not a recorded Message${this.unknownRefHint(ref, 'message', 'Message')} — ${recoveryFor('reply_target_unknown').sentence({ refused: `'${ref}'` })}`)
    if (parent.threadRef !== threadRef) throw new Error(`reply target '${ref}' belongs to another Thread`)
    return parent
  }

  /**
   * The recipient set one write delivers to. The body is the sole authority on
   * mentions: the `@Handle` scan below is the only thing a caller can name with,
   * and it is the same scan for an Agent and for Human input typed by hand. The
   * one input besides the body is `answered`, the parent Message's author, whom
   * a reply reaches the way a mention does.
   */
  private deliveryRecipientsFor(
    sender: AgentTeamMemberId,
    projectRef: AgentTeamProjectRef,
    body: string,
    answered: readonly AgentTeamMemberId[],
  ): readonly AgentTeamMemberId[] {
    const candidates = this.mentionCandidatesFor(projectRef)
    const resolution = resolveBodyMentions(body, candidates, sender)
    // `@all` stands for its expansion as of this write: the Member set is
    // snapshotted into the recipient list, so a later roster change cannot
    // retroactively alter what this operation delivered. It expands to the
    // Project's own participants, not to every name the body could address.
    const authored = resolution.all && this.state.rulesVersion < 2 ? this.allRecipientsFor(projectRef) : resolution.memberIds
    const merged = new Set([...answered, ...authored])
    merged.delete(sender)
    return Object.freeze([...merged].sort())
  }

  /**
   * Whether one Member has ever held Attention on one Thread. Committed Inbox
   * deltas append a follow/unfollow observation, and the live index covers the
   * Thread-creating Message whose initial Attention is never observed — so the
   * two together answer "was this Member ever part of this Thread" without
   * adding a second durable authority.
   */
  private everParticipated(threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    return this.everParticipatedFrom(this.state, threadRef, memberId)
  }

  private everParticipatedFrom(projection: Projection, threadRef: AgentTeamThreadRef, memberId: AgentTeamMemberId): boolean {
    if (this.isFollowingFrom(projection, threadRef, memberId)) return true
    return (projection.observationsByThread.get(threadRef) ?? []).some(observation => observation.memberId === memberId)
  }

  /**
   * Split the Agent recipients an existing Thread cannot deliver to: those the
   * body named that the Thread has never carried. The send still commits — a
   * text mention must never fail the write — and the author is told through the
   * result, because inviting a Member into an existing Thread stays a Human
   * decision.
   */
  private undeliverableRecipients(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    threadRef: AgentTeamThreadRef,
    recipients: readonly AgentTeamMemberId[],
  ): readonly AgentTeamMemberId[] {
    if (actor.kind !== 'member') return Object.freeze([])
    return Object.freeze(recipients.filter(memberId => this.state.members.has(memberId) && !this.everParticipated(threadRef, memberId)))
  }

  private normalizeDirection(direction: string): string {
    return direction.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  }

  private assertHandleAvailable(workspaceId: WorkspaceId, handle: string, exceptMemberId?: AgentTeamMemberId): void {
    this.assertHandleAvailableFrom(this.state, workspaceId, handle, exceptMemberId)
  }

  private assertHandleAvailableFrom(projection: Projection, workspaceId: WorkspaceId, handle: string, exceptMemberId?: AgentTeamMemberId): void {
    const normalized = handle.normalize('NFKC').trim().toLowerCase()
    if ([...projection.members.values()].some(member => member.memberId !== exceptMemberId && member.state !== 'inactive'
      && this.participatesInFrom(projection, member.memberId, workspaceId)
      && member.handle.normalize('NFKC').trim().toLowerCase() === normalized)) {
      throw new Error(`Agent Member handle '${handle}' is already active in Workspace '${workspaceId}'`)
    }
    // The human display name shares the @ namespace: an agent handle colliding
    // with it would make body mentions ambiguous, so it is reserved globally.
    // The ledger's runtime humanHandle is the single source; replay uses the
    // Host-synced value, and the default equals the historic literal.
    // The historic literal itself is reserved permanently alongside it: `@human`
    // is the documented permanent alias for the Human, so it must never belong
    // to an agent even after a rename moves the display name elsewhere.
    const humanNormalized = this.humanHandle.normalize('NFKC').trim().toLowerCase()
    if (humanNormalized !== '' && normalized === humanNormalized) {
      throw new Error(`Agent Member handle '${handle}' collides with the human display name`)
    }
    if (normalized === AGENT_TEAM_HUMAN_HANDLE) {
      throw new Error(`Agent Member handle '${handle}' collides with the reserved human alias`)
    }
  }

  private assertModelSelection(model: AgentTeamUpdateMemberRequest['model']): void {
    if (model === undefined || model === null) return
    if (model.provider.trim() === '' || model.model.trim() === '') throw new Error('member model selection must name a provider route and a model id')
  }

  /**
   * Capability allow-list entries are exact identifiers (skill names,
   * reserved tool names); only whitespace-only values are rejected. Unknown
   * names are intent, not errors — committing must stay replayable across
   * Harness upgrades, so divergence is derived at activation instead.
   */
  private assertCapabilities(capabilities: AgentTeamUpdateMemberRequest['capabilities']): void {
    for (const surface of [capabilities?.tools?.allow, capabilities?.skills?.allow]) {
      if (surface === undefined) continue
      if (surface.some(name => name.trim() === '')) throw new Error('capability allow-list names must not be empty')
    }
  }

  private initialization(): AgentTeamInitializedOperation {
    const operation = this.state.ordered[0]
    if (operation === undefined) throw new Error('agent-team ledger is not initialized')
    this.assertInitializationRecord(operation)
    return operation
  }

  private assertInitializationRecord(operation: AgentTeamOperation): asserts operation is AgentTeamInitializedOperation {
    if (operation.kind !== 'team/initialized' || operation.sequence !== 1 || operation.previousOperationId !== null
      || operation.actor.kind !== 'human' || operation.actor.memberId !== operation.data.humanMemberId) {
      throw new Error('agent-team initialization operation has an invalid payload')
    }
  }

  private assertSameInitialization(operation: AgentTeamOperation, request: AgentTeamInitializeRequest): asserts operation is AgentTeamInitializedOperation {
    if (operation.kind !== 'team/initialized' || !this.sameActor(operation.actor, request.actor) || operation.data.humanMemberId !== request.humanMemberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameProjectCreation(operation: AgentTeamOperation, request: AgentTeamAuthorizedCreateProjectRequest, memberIds: readonly AgentTeamMemberId[]): asserts operation is AgentTeamProjectCreatedOperation {
    if (operation.kind !== 'team/project-created' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.project.name !== request.name.trim()
      || operation.data.project.description !== request.description.trim() || !this.sameList(operation.data.memberIds, memberIds)) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberAdd(operation: AgentTeamOperation, request: AgentTeamAuthorizedAddMemberRequest): asserts operation is AgentTeamMemberAddedOperation {
    if (operation.kind !== 'team/member-added' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.sessionId !== request.sessionId
      || operation.data.member.workspaceId !== request.workspaceId || operation.data.member.handle !== request.handle.trim()
      || operation.data.member.description !== request.description.trim() || operation.data.member.presetId !== request.presetId.trim()
      || !isDeepStrictEqual(operation.data.member.model ?? undefined, request.member.model ?? undefined)
      || !isDeepStrictEqual(operation.data.member.capabilities ?? undefined, request.member.capabilities ?? undefined)
      || !isDeepStrictEqual(operation.data.initialProfile?.revision.origin.kind === 'member-local'
        ? operation.data.initialProfile.revision.origin.sourceRevisionId : undefined, request.initialProfile?.sourceRevisionId)
      || !isDeepStrictEqual(operation.data.fork ?? undefined, request.fork ?? undefined)
      || !this.sameList(operation.data.projectRefs, this.normalizeUnique(request.projectRefs, 'initial Member Projects'))) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberState(operation: AgentTeamOperation, request: AgentTeamAuthorizedSetMemberStateRequest, state: 'enabled' | 'suspended'): asserts operation is AgentTeamMemberSuspendedOperation | AgentTeamMemberResumedOperation {
    const kind = state === 'suspended' ? 'team/member-suspended' : 'team/member-resumed'
    if (operation.kind !== kind || !this.sameActor(operation.actor, request.actor) || operation.data.member.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameProjectUpdate(operation: AgentTeamOperation, request: AgentTeamAuthorizedUpdateProjectRequest): asserts operation is AgentTeamProjectUpdatedOperation {
    if (operation.kind !== 'team/project-updated' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.project.projectRef !== request.projectRef
      || operation.data.project.name !== request.name.trim() || operation.data.project.description !== request.description.trim()) this.throwRequestCollision(request.requestId)
  }

  private assertSameMemberUpdate(operation: AgentTeamOperation, request: AgentTeamAuthorizedUpdateMemberRequest): asserts operation is AgentTeamMemberUpdatedOperation {
    if (operation.kind !== 'team/member-updated' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId || operation.data.member.handle !== request.handle.trim()
      || operation.data.member.description !== request.description.trim()
      // Only fields the request actually states are comparable: an absent one
      // means "keep the stored value", which the record cannot distinguish from
      // a request that stated the same value.
      || (request.model !== undefined && !isDeepStrictEqual(operation.data.member.model ?? undefined, request.model ?? undefined))
      || (request.capabilities !== undefined && !isDeepStrictEqual(operation.data.member.capabilities ?? undefined, request.capabilities ?? undefined))) this.throwRequestCollision(request.requestId)
  }

  private assertSameProjectJoin(operation: AgentTeamOperation, request: AgentTeamAuthorizedJoinProjectRequest): asserts operation is AgentTeamProjectMemberAddedOperation {
    if (operation.kind !== 'team/project-member-added' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.projectRef !== request.projectRef || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameProjectMemberRemoval(operation: AgentTeamOperation, request: AgentTeamAuthorizedRemoveProjectMemberRequest): asserts operation is AgentTeamProjectMemberRemovedOperation {
    if (operation.kind !== 'team/project-member-removed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.projectRef !== request.projectRef || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameWorkspaceJoin(operation: AgentTeamOperation, request: AgentTeamAuthorizedJoinWorkspaceRequest): asserts operation is AgentTeamMemberWorkspaceJoinedOperation {
    if (operation.kind !== 'team/member-workspace-joined' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameWorkspaceLeave(operation: AgentTeamOperation, request: AgentTeamAuthorizedLeaveWorkspaceRequest): asserts operation is AgentTeamMemberWorkspaceLeftOperation {
    if (operation.kind !== 'team/member-workspace-left' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameExecutionBindingCreate(operation: AgentTeamOperation, request: AgentTeamAuthorizedCreateExecutionBindingRequest): asserts operation is AgentTeamMemberBindingCreatedOperation {
    if (operation.kind !== 'team/member-binding-created' || !this.sameActor(operation.actor, request.actor)
      || operation.data.binding.memberId !== request.memberId || operation.data.binding.workspaceId !== request.workspaceId
      || operation.data.binding.currentSessionId !== request.sessionId) this.throwRequestCollision(request.requestId)
  }

  private assertSameExecutionBindingReplace(operation: AgentTeamOperation, request: AgentTeamAuthorizedReplaceExecutionBindingRequest): asserts operation is AgentTeamMemberBindingReplacedOperation {
    if (operation.kind !== 'team/member-binding-replaced' || !this.sameActor(operation.actor, request.actor)
      || operation.data.binding.memberId !== request.memberId || operation.data.binding.workspaceId !== request.workspaceId
      || operation.data.previousSessionId !== request.expectedSessionId || operation.data.previousGeneration !== request.expectedGeneration
      || operation.data.binding.currentSessionId !== request.sessionId) this.throwRequestCollision(request.requestId)
  }

  private assertSameExecutionBindingRecycle(operation: AgentTeamOperation, request: AgentTeamAuthorizedRecycleExecutionBindingRequest): asserts operation is AgentTeamMemberBindingRecycledOperation {
    if (operation.kind !== 'team/member-binding-recycled' || !this.sameActor(operation.actor, request.actor)
      || operation.data.binding.memberId !== request.memberId || operation.data.binding.workspaceId !== request.workspaceId
      || operation.data.previousSessionId !== request.expectedSessionId || operation.data.previousGeneration !== request.expectedGeneration
      || operation.data.binding.currentSessionId !== request.sessionId
      || operation.data.inputFromSeq !== request.inputFromSeq) this.throwRequestCollision(request.requestId)
  }

  private assertSameExecutionBindingRetire(operation: AgentTeamOperation, request: AgentTeamAuthorizedRetireExecutionBindingRequest): asserts operation is AgentTeamMemberBindingRetiredOperation {
    if (operation.kind !== 'team/member-binding-retired' || !this.sameActor(operation.actor, request.actor)
      || operation.data.binding.memberId !== request.memberId || operation.data.binding.workspaceId !== request.workspaceId
      || operation.data.binding.currentSessionId !== request.expectedSessionId
      || operation.data.binding.generation !== request.expectedGeneration) this.throwRequestCollision(request.requestId)
  }

  private assertSameExecutionDiscard(operation: AgentTeamOperation, request: AgentTeamAuthorizedDiscardExecutionRequest): asserts operation is AgentTeamMemberExecutionDiscardedOperation {
    if (operation.kind !== 'team/member-execution-discarded' || !this.sameActor(operation.actor, request.actor)
      || operation.data.binding.memberId !== request.memberId
      || operation.data.binding.workspaceId !== request.workspaceId) this.throwRequestCollision(request.requestId)
  }

  private assertSameExecutionBindingState(operation: AgentTeamOperation, request: AgentTeamAuthorizedSetExecutionBindingStateRequest, state: 'active' | 'suspended'): asserts operation is AgentTeamMemberBindingSuspendedOperation | AgentTeamMemberBindingResumedOperation {
    const kind = state === 'suspended' ? 'team/member-binding-suspended' : 'team/member-binding-resumed'
    if (operation.kind !== kind || !this.sameActor(operation.actor, request.actor)
      || operation.data.binding.memberId !== request.memberId || operation.data.binding.workspaceId !== request.workspaceId
      || operation.data.binding.currentSessionId !== request.expectedSessionId
      || operation.data.binding.generation !== request.expectedGeneration) this.throwRequestCollision(request.requestId)
  }

  private assertSameProjectArchival(operation: AgentTeamOperation, request: AgentTeamAuthorizedArchiveProjectRequest): asserts operation is AgentTeamProjectArchivedOperation {
    if (operation.kind !== 'team/project-archived' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.project.projectRef !== request.projectRef) this.throwRequestCollision(request.requestId)
  }

  private assertSameDm(operation: AgentTeamOperation, request: AgentTeamAuthorizedDmRequest): asserts operation is AgentTeamDmSentOperation {
    if (operation.kind !== 'team/dm-sent' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.senderMemberId !== request.actor.memberId
      || operation.data.recipientMemberId !== request.recipientMemberId
      || operation.data.body !== request.body.trim()) this.throwRequestCollision(request.requestId)
  }

  private dmResult(operation: AgentTeamDmSentOperation): AgentTeamDmResult {
    return Object.freeze({ receipt: this.receipt(operation), recipient: this.requireMember(operation.data.recipientMemberId) })
  }

  private assertSameReply(operation: AgentTeamOperation, request: AgentTeamAuthorizedReplyRequest, recipients: readonly AgentTeamMemberId[]): asserts operation is AgentTeamThreadRepliedOperation {
    if (operation.kind !== 'team/thread-replied' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || (request.threadRef !== undefined && operation.data.thread.threadRef !== request.threadRef)
      || (request.taskRef !== undefined && operation.data.task?.taskRef !== request.taskRef)
      || (request.threadRef === undefined && request.taskRef === undefined)
      || operation.data.message.body !== request.body.trim() || operation.data.baseRevision !== request.baseRevision
      || operation.data.message.replyToMessageRef !== request.replyToMessageRef
      || !this.sameList(operation.data.message.attachments?.map(attachment => attachment.attachmentId) ?? [],
        request.resolvedAttachments?.map(attachment => attachment.attachmentId) ?? [])
      || !this.sameList(operation.data.mentions, recipients)) this.throwRequestCollision(request.requestId)
  }

  private assertSamePromotion(operation: AgentTeamOperation, request: AgentTeamAuthorizedPromoteThreadRequest): asserts operation is AgentTeamThreadPromotedOperation {
    if (operation.kind !== 'team/thread-promoted' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || operation.data.thread.threadRef !== request.threadRef
      || operation.data.baseRevision !== request.baseRevision
      || (operation.data.task.accountable ?? AGENT_TEAM_HUMAN_MEMBER_ID) !== (request.accountable ?? (request.actor.kind === 'member' ? request.actor.memberId : AGENT_TEAM_HUMAN_MEMBER_ID))
      || operation.data.whiteboard?.goal?.text !== (request.actor.kind === 'member' ? request.goal?.trim() : undefined)
      || !this.sameList(operation.data.whiteboard?.gates.map(gate => gate.label) ?? [],
        request.actor.kind === 'member' ? (request.gates ?? []).map(label => label.trim()) : [])) {
      this.throwRequestCollision(request.requestId)
    }
  }

  private assertSameClaim(operation: AgentTeamOperation, request: AgentTeamAuthorizedClaimRequest): asserts operation is AgentTeamClaimChangedOperation {
    const kind = request.action === 'claim' ? 'team/claim-created' : request.action === 'done' ? 'team/claim-done' : 'team/claim-released'
    if (operation.kind !== kind || !this.sameActor(operation.actor, request.actor) || operation.data.workspaceId !== request.workspaceId
      || operation.data.task.taskRef !== request.taskRef || operation.data.baseRevision !== request.baseRevision
      || (request.action === 'claim' ? operation.data.claim.direction !== request.direction?.trim() : operation.data.claim.claimRef !== request.claimRef)) this.throwRequestCollision(request.requestId)
  }

  private assertSameTask(operation: AgentTeamOperation, request: AgentTeamAuthorizedTaskRequest): asserts operation is AgentTeamTaskChangedOperation {
    if (operation.kind !== 'team/task-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.task.taskRef !== request.taskRef
      || operation.data.baseRevision !== request.baseRevision || operation.data.activity.kind !== request.action) this.throwRequestCollision(request.requestId)
  }

  private assertSameWhiteboard(operation: AgentTeamOperation, request: AgentTeamAuthorizedWriteTaskWhiteboardRequest): asserts operation is AgentTeamTaskWhiteboardChangedOperation {
    if (operation.kind !== 'team/task-whiteboard-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId || operation.data.taskRef !== request.taskRef
      || operation.data.baseRevision !== request.baseRevision
      || !isDeepStrictEqual(operation.data.command, freezeWhiteboardWrite(request.write))) this.throwRequestCollision(request.requestId)
  }

  private assertSameRemoval(operation: AgentTeamOperation, request: AgentTeamAuthorizedRemoveMemberRequest): asserts operation is AgentTeamMemberRemovedOperation {
    if (operation.kind !== 'team/member-removed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  private assertSameArchival(operation: AgentTeamOperation, request: AgentTeamAuthorizedArchiveMemberRequest): asserts operation is AgentTeamMemberArchivedOperation {
    if (operation.kind !== 'team/member-archived' || !this.sameActor(operation.actor, request.actor)
      || operation.data.member.memberId !== request.memberId) this.throwRequestCollision(request.requestId)
  }

  /** A replayed Attention request must address the same scope it first wrote, whichever face it used. */
  private assertSameAttention(operation: AgentTeamOperation, request: AgentTeamAuthorizedThreadAttentionRequest): void {
    if (operation.kind === 'team/main-attention-changed') {
      if (request.projectRef === undefined || !this.sameActor(operation.actor, request.actor)
        || operation.data.workspaceId !== request.workspaceId
        || operation.data.project.projectRef !== request.projectRef
        || operation.data.action !== request.action) this.throwRequestCollision(request.requestId)
      return
    }
    if (operation.kind !== 'team/thread-attention-changed' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || (request.threadRef !== undefined && operation.data.thread.threadRef !== request.threadRef)
      || (request.taskRef !== undefined && operation.data.task?.taskRef !== request.taskRef)
      || (request.threadRef === undefined && request.taskRef === undefined)
      || operation.data.action !== request.action) this.throwRequestCollision(request.requestId)
  }

  private assertSameThreadRead(operation: AgentTeamOperation, request: AgentTeamAuthorizedThreadReadRequest): asserts operation is AgentTeamThreadReadOperation {
    if (operation.kind !== 'team/thread-read' || !this.sameActor(operation.actor, request.actor)
      || operation.data.workspaceId !== request.workspaceId
      || (request.threadRef !== undefined && threadReadTargetOf(operation.data).threadRef !== request.threadRef)
      || (request.taskRef !== undefined && threadReadTargetOf(operation.data).taskRef !== request.taskRef)
      // A computed selection is not part of the request payload; only an
      // explicit one has to match the stored receipt.
      || (request.selectedThroughSequence !== undefined
        && request.selectedThroughSequence !== (isThreadReadSnapshot(operation.data) ? undefined : operation.data.selectedThroughSequence))
      || (request.threadRef === undefined && request.taskRef === undefined)) this.throwRequestCollision(request.requestId)
  }

  /**
   * A replayed control read must address the same receipt it first confirmed.
   * The two identity forms are not interchangeable, so a retry that switches
   * form is a different payload on a spent request id rather than a retry.
   */
  private assertSameControlRead(operation: AgentTeamOperation, request: AgentTeamAuthorizedControlReadRequest): asserts operation is AgentTeamControlReadOperation {
    if (operation.kind !== 'team/control-read' || !this.sameActor(operation.actor, request.actor)
      || (request.activityRef !== undefined && operation.data.activityRef !== request.activityRef)
      || (request.operationId !== undefined && operation.data.operationId !== request.operationId)) this.throwRequestCollision(request.requestId)
  }

  private sameTask(left: AgentTeamTask, right: AgentTeamTask): boolean {
    return this.sameTaskIdentity(left, right) && left.status === right.status && left.resolution === right.resolution
      && (left.accountable ?? AGENT_TEAM_HUMAN_MEMBER_ID) === (right.accountable ?? AGENT_TEAM_HUMAN_MEMBER_ID)
      && this.sameList(left.sourceThreadRefs ?? [], right.sourceThreadRefs ?? [])
  }

  private sameTaskIdentity(left: AgentTeamTask, right: AgentTeamTask): boolean {
    return left.taskRef === right.taskRef && left.projectRef === right.projectRef && left.threadRef === right.threadRef
  }

  private sameClaim(left: AgentTeamClaim, right: AgentTeamClaim): boolean {
    return this.sameClaimIdentity(left, right) && left.state === right.state
  }

  private sameClaimIdentity(left: AgentTeamClaim, right: AgentTeamClaim): boolean {
    return left.claimRef === right.claimRef && left.taskRef === right.taskRef && left.threadRef === right.threadRef
      && left.owner === right.owner && left.direction === right.direction && left.normalizedDirection === right.normalizedDirection
  }

  private sameThread(left: AgentTeamThread, right: AgentTeamThread): boolean {
    return left.threadRef === right.threadRef && left.taskRef === right.taskRef && left.revision === right.revision
  }

  /** The Session the projection's own records name: execution binding, else folded transition target. */
  private projectionSessionOf(projection: Projection, member: AgentTeamAgentMember): SessionId | undefined {
    return projection.executionBindings.get(bindingKey(member.memberId, member.workspaceId))?.currentSessionId
      ?? projection.sessionTransitions.get(member.memberId)?.targetSessionId
  }

  /** The prior Session, read strictly before the record under validation: a validating fold holds that record at the tail. */
  private priorSessionOf(projection: Projection, member: AgentTeamAgentMember, currentSequence: number): SessionId | undefined {
    // Replay and the mount re-check both pass a projection without this operation; `beforeSequence` also covers a populated state.
    return this.projectionSessionOf(projection, member)
      ?? latestStoredMemberOf(projection.ordered, member.memberId, currentSequence)?.sessionId
  }

  private sameMemberIdentity(projection: Projection, left: AgentTeamAgentMember, right: StoredAgentTeamMember, currentSequence: number): boolean {
    const leftSession = this.priorSessionOf(projection, left, currentSequence)
    return (leftSession === undefined || right.sessionId === leftSession) && this.sameMemberFacts(left, right)
  }

  private sameMemberFacts(left: AgentTeamAgentMember, right: AgentTeamAgentMember): boolean {
    return left.memberId === right.memberId && left.workspaceId === right.workspaceId
      && left.handle === right.handle && left.description === right.description && left.presetId === right.presetId
      && isDeepStrictEqual(left.model ?? undefined, right.model ?? undefined)
      && left.privateMemoryPath === right.privateMemoryPath
      && isDeepStrictEqual(left.toolSelection, right.toolSelection)
  }

  private sameActor(left: AgentTeamActor, right: AgentTeamActor): boolean {
    if (left.kind !== right.kind || left.handle !== right.handle) return false
    if (left.kind === 'host') return true
    return right.kind !== 'host' && left.memberId === right.memberId
  }

  private sameList<T>(left: readonly T[], right: readonly T[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index])
  }

  private attentionKey(memberId: AgentTeamMemberId, threadRef: AgentTeamThreadRef): string {
    return `${memberId}\u0000${threadRef}`
  }

  private directMarkerKey(marker: Pick<AgentTeamDirectMarker, 'memberId' | 'threadRef' | 'messageRef'> & Partial<Pick<AgentTeamDirectMarker, 'sequence'>>): string {
    return `${marker.memberId}\u0000${marker.threadRef}\u0000${marker.messageRef}`
  }

  private activityMarkerKey(marker: Pick<AgentTeamActivityMarker, 'memberId' | 'threadRef' | 'activityRef'> & Partial<Pick<AgentTeamActivityMarker, 'sequence'>>): string {
    return `${marker.memberId}\u0000${marker.threadRef}\u0000${marker.activityRef}`
  }

  /**
   * Validate one operation's control receipts where the derivation cannot: what
   * an operation may ADD is compared as a whole set against the same derivation
   * the write ran (`validateRecords`), so only the consumed half is judged here.
   * A removal must name a receipt its own reader really holds, exactly as it was
   * committed, and no operation may add and remove one identity at once.
   */
  private validateControlDelta(
    delta: AgentTeamInboxDelta,
    projection: Projection,
    operation: AgentTeamOperation,
    additionalActivities: readonly AgentTeamActivity[],
  ): void {
    const added = delta.control?.added ?? []
    const removed = delta.control?.removed ?? []
    if (added.length === 0 && removed.length === 0) {
      if (delta.control !== undefined) throw new Error('empty control delta')
      return
    }
    if (projection.rulesVersion < 3) throw new Error('control receipts need rules version 3')
    const seenRemoved = new Set<string>()
    for (const fact of removed) {
      const key = controlFactKey(fact)
      if (seenRemoved.has(key) || !projection.controlFacts.has(key)) throw new Error('invalid control receipt removal')
      if (added.some(candidate => controlFactKey(candidate) === key)) throw new Error('conflicting control receipt delta')
      seenRemoved.add(key)
      // A removal is the consumed receipt itself, whole: a Member's read takes
      // back the fact it was shown and cannot rewrite it on the way out.
      if (!isDeepStrictEqual(projection.controlFacts.get(key), fact)) throw new Error('control receipt removal does not match the stored receipt')
    }
  }

  private addMembership(target: Pick<Projection, 'memberships'>, projectRef: AgentTeamProjectRef, memberId: AgentTeamMemberId): void {
    const members = target.memberships.get(projectRef) ?? new Set<AgentTeamMemberId>()
    members.add(memberId)
    target.memberships.set(projectRef, members)
  }

  private addRef(refs: Set<string>, ref: string): void {
    if (!refs.has(ref)) {
      refs.add(ref)
      return
    }
    if (this.repeatedRefSink?.(ref) === true) return
    throw new Error(`agent-team ledger repeats entity ref '${ref}'`)
  }

  private throwRequestCollision(requestId: AgentTeamRequestId): never {
    throw new Error(`agent-team request id '${requestId}' was reused with a different operation or payload`)
  }

  private projectResult(operation: AgentTeamProjectCreatedOperation): AgentTeamCreateProjectResult {
    return Object.freeze({ receipt: this.receipt(operation), project: operation.data.project, memberIds: operation.data.memberIds })
  }

  private projectOwnerResult(operation: AgentTeamProjectOwnerAddedOperation | AgentTeamProjectOwnerRemovedOperation): AgentTeamProjectOwnerResult {
    return Object.freeze({ receipt: this.receipt(operation), projectRef: operation.data.projectRef, ownerIds: this.projectOwnerIds(operation.data.projectRef) })
  }

  private projectUpdateResult(operation: AgentTeamProjectUpdatedOperation): AgentTeamUpdateProjectResult {
    return Object.freeze({ receipt: this.receipt(operation), project: operation.data.project })
  }

  private memberResult(operation: AgentTeamMemberAddedOperation | AgentTeamMemberSuspendedOperation | AgentTeamMemberResumedOperation | AgentTeamMemberSessionRecycledOperation | AgentTeamMemberUpdatedOperation): AgentTeamDurableMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), member: projectMember(operation.data.member) })
  }

  private joinResult(operation: AgentTeamProjectMemberAddedOperation): AgentTeamJoinProjectResult {
    return Object.freeze({ receipt: this.receipt(operation), projectRef: operation.data.projectRef, memberId: operation.data.memberId })
  }

  private projectMemberRemovalResult(operation: AgentTeamProjectMemberRemovedOperation): AgentTeamRemoveProjectMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), projectRef: operation.data.projectRef, memberId: operation.data.memberId,
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private workspaceJoinResult(operation: AgentTeamMemberWorkspaceJoinedOperation): AgentTeamJoinWorkspaceResult {
    return Object.freeze({ receipt: this.receipt(operation), memberId: operation.data.memberId, workspaceId: operation.data.workspaceId })
  }

  private executionBindingResult(operation: AgentTeamMemberBindingCreatedOperation): AgentTeamCreateExecutionBindingResult {
    return Object.freeze({ receipt: this.receipt(operation), binding: operation.data.binding })
  }

  private bindingTransitionResult(operation: AgentTeamMemberExecutionDiscardedOperation | AgentTeamMemberBindingReplacedOperation | AgentTeamMemberBindingRetiredOperation | AgentTeamMemberBindingRecycledOperation | AgentTeamMemberBindingSuspendedOperation | AgentTeamMemberBindingResumedOperation): AgentTeamBindingTransitionResult {
    return Object.freeze({ receipt: this.receipt(operation), binding: operation.data.binding })
  }

  private workspaceLeaveResult(operation: AgentTeamMemberWorkspaceLeftOperation): AgentTeamLeaveWorkspaceResult {
    return Object.freeze({ receipt: this.receipt(operation), memberId: operation.data.memberId, workspaceId: operation.data.workspaceId,
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private projectArchivalResult(operation: AgentTeamProjectArchivedOperation): AgentTeamArchiveProjectResult {
    return Object.freeze({ receipt: this.receipt(operation), project: operation.data.project,
      releasedClaims: operation.data.claims })
  }

  private replyResult(operation: AgentTeamThreadRepliedOperation, undelivered: readonly AgentTeamMemberId[] = []): Extract<AgentTeamReplyResult, { kind: 'committed' }> {
    return Object.freeze(this.committedMessageResult(operation, undelivered))
  }

  private claimResult(operation: AgentTeamClaimChangedOperation): Extract<AgentTeamClaimResult, { kind: 'committed' }> {
    const attention = operation.data.inbox.attention.set.find(candidate => candidate.memberId === operation.data.claim.owner)
    const base = { kind: 'committed' as const, receipt: this.receipt(operation), activity: operation.data.activity,
      claim: operation.data.claim, task: operation.data.task, thread: operation.data.thread }
    return attention === undefined ? Object.freeze(base) : Object.freeze({ ...base, attention })
  }

  private taskResult(operation: AgentTeamTaskChangedOperation): Extract<AgentTeamTaskResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), activity: operation.data.activity,
      task: operation.data.task, thread: operation.data.thread, claims: operation.data.claims })
  }

  private whiteboardResult(operation: AgentTeamTaskWhiteboardChangedOperation): Extract<AgentTeamWriteTaskWhiteboardResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), whiteboard: operation.data.whiteboard, thread: operation.data.thread })
  }

  private whiteboardTransitionFrom(projection: Projection, actor: AgentTeamMemberId, task: AgentTeamTask,
    prior: AgentTeamTaskWhiteboard | undefined, write: AgentTeamWhiteboardWrite, occurredAt: string):
    | { readonly kind: 'accepted'; readonly whiteboard: AgentTeamTaskWhiteboard }
    | { readonly kind: 'rejected'; readonly reason: AgentTeamWhiteboardRejection } {
    if (task.resolution !== 'open') return { kind: 'rejected', reason: 'whiteboard-timing' }
    if (write.kind === 'define') {
      if (task.accountable !== actor) return { kind: 'rejected', reason: 'whiteboard-writer' }
      // 「接手」 is history, not current state: a done Claim still means a member worked against these targets.
      const claimed = (projection.claimsByTask.get(task.taskRef) ?? []).length > 0
      if (claimed) return { kind: 'rejected', reason: 'whiteboard-timing' }
      const shape = whiteboardDefineShape(write.goal, write.gates)
      if ('fault' in shape) return { kind: 'rejected', reason: 'whiteboard-shape' }
      // Re-saving the same promise is not a rewrite: bumping the version would demand every signature again.
      if (sameWhiteboardDefinition(prior, shape)) return { kind: 'accepted', whiteboard: prior }
      return { kind: 'accepted', whiteboard: redefinedWhiteboard(prior, actor, shape, occurredAt) }
    }
    const isHuman = actor === AGENT_TEAM_HUMAN_MEMBER_ID
    if (write.kind === 'appendAttempt') {
      const holds = (projection.claimsByTask.get(task.taskRef) ?? []).some(claim => claim.state === 'active' && claim.owner === actor)
      if (!holds) return { kind: 'rejected', reason: 'whiteboard-writer' }
      const text = write.text.trim()
      if (text === '' || text.length > WHITEBOARD_ATTEMPT_MAX_CHARS) return { kind: 'rejected', reason: 'whiteboard-shape' }
      return { kind: 'accepted', whiteboard: Object.freeze({
        ...(prior?.goal === undefined ? {} : { goal: prior.goal }),
        gates: prior?.gates ?? Object.freeze([]),
        attempts: Object.freeze([...(prior?.attempts ?? []), Object.freeze({ text, author: actor, at: occurredAt })]),
        ...(prior?.version === undefined ? {} : { version: prior.version }),
      }) }
    }
    if (!isHuman && (!this.isProjectOwnerFrom(projection, task.projectRef, actor) || this.heldTaskClaimFrom(projection, task.taskRef, actor))) {
      return { kind: 'rejected', reason: 'whiteboard-writer' }
    }
    const gate = (prior?.gates ?? []).find(candidate => candidate.gateId === write.gateId)
    if (gate === undefined) return { kind: 'rejected', reason: 'whiteboard-shape' }
    if (write.version !== undefined && write.version !== (prior?.version ?? 1)) {
      return { kind: 'rejected', reason: 'whiteboard-version' }
    }
    if (gate.signedBy !== undefined && gate.signedBy !== actor) return { kind: 'rejected', reason: 'whiteboard-writer' }
    const signed = write.checked
      ? gate.signedBy === actor ? gate : Object.freeze({ gateId: gate.gateId, label: gate.label, signedBy: actor, signedAt: occurredAt })
      : Object.freeze({ gateId: gate.gateId, label: gate.label })
    return { kind: 'accepted', whiteboard: Object.freeze({
      ...(prior?.goal === undefined ? {} : { goal: prior.goal }),
      gates: Object.freeze((prior?.gates ?? []).map(candidate => candidate.gateId === gate.gateId ? signed : candidate)),
      ...(prior?.attempts === undefined ? {} : { attempts: prior.attempts }),
      ...(prior?.version === undefined ? {} : { version: prior.version }),
    }) }
  }

  private transferTaskResult(operation: AgentTeamTaskAccountableChangedOperation): AgentTeamTransferTaskResult {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), activity: operation.data.activity,
      task: operation.data.task, thread: operation.data.thread })
  }

  /**
   * The receipts one operation commits: derived before the operation is applied and re-derived identically
   * during strict replay, from the same walk over its committed fields and the same recipient rules, so a
   * receipt can never describe a state the operation did not commit.
   */
  private controlReceiptsFor(projection: Projection, operation: AgentTeamOperation): readonly AgentTeamControlFact[] {
    if (projection.rulesVersion < 3) return Object.freeze([])
    return this.controlReceiptsForSources(projection, controlSourcesOf(operation.kind, operation.data,
      { operationId: operation.operationId, sequence: operation.sequence, occurredAt: operation.occurredAt }))
  }

  /**
   * The same derivation for a write that has not built its operation record yet:
   * the source walk runs over the data it is about to commit, so the delta it
   * writes is byte-identical to the one replay re-derives from the record.
   */
  private controlReceiptsForWrite(projection: Projection, kind: AgentTeamOperation['kind'], data: unknown,
    envelope: { readonly operationId: AgentTeamOperationId; readonly sequence: number; readonly occurredAt: string }): readonly AgentTeamControlFact[] {
    if (projection.rulesVersion < 3) return Object.freeze([])
    return this.controlReceiptsForSources(projection, controlSourcesOf(kind, data, envelope))
  }

  private controlReceiptsForSources(projection: Projection, sources: readonly ControlSource[]): readonly AgentTeamControlFact[] {
    const facts: AgentTeamControlFact[] = []
    for (const source of sources) {
      const addressed = this.addressedControlSource(projection, source)
      if (addressed === undefined) continue
      // An Activity that records a handover has endpoints and takes the transfer
      // rule; one that records a released Claim or a stopped responsibility has
      // none and takes the affected-owner rule. The distinction is the fact's
      // own committed shape, not the operation kind that carried it.
      const recipients = source.from !== undefined && source.to !== undefined
        ? transferRecipients({ from: source.from, to: source.to,
          activityRef: addressed.activityRef, isReceivable: memberId => this.hasPrivateInboxFrom(projection, memberId) })
        // An ownership change names one subject: the Member whose own owner
        // standing moved. A withdrawal's handovers were walked as separate
        // sources, so this rule never has to reach for their endpoints.
        : source.subject !== undefined
          ? ownerRecipients({ memberId: source.subject, activityRef: addressed.activityRef,
            isReceivable: memberId => this.hasPrivateInboxFrom(projection, memberId) })
          // A close or an acceptance ends the accountable's Task; a reopen hands
          // it back. A departure that released Claims does not touch another
          // Task's accountable, so only the released owners are its subjects.
          : taskFactRecipients({
            accountable: (addressed.kind === 'close' || addressed.kind === 'accept' || addressed.kind === 'reopen') && addressed.taskRef !== undefined
              ? projection.tasks.get(addressed.taskRef)?.accountable : undefined,
            affected: affectedClaims(source.claimRefs, claimRef => projection.claims.get(claimRef)?.owner),
            activityRef: addressed.activityRef,
            isReceivable: memberId => this.hasPrivateInboxFrom(projection, memberId),
          })
      facts.push(...controlFactsFor(addressed, recipients))
    }
    // One operation's facts share one positional order, so replay compares the
    // whole added set positionally rather than per source.
    return Object.freeze(facts.map((fact, order) => fact.order === order ? fact : Object.freeze({ ...fact, order })))
  }

  /**
   * Resolve the source address a fact needs to be routable from the projection
   * the operation was derived against: the Thread names its Project, the Project
   * names its Workspace, and the Task names the Thread. A Main stream fact has no
   * Thread, so it is addressed by the Project its Activity names. A source whose
   * address cannot be resolved is not a fact this ledger can hand anyone a route
   * to, so it is dropped rather than written with a half address.
   */
  private addressedControlSource(projection: Projection, source: ControlSource): (ControlFactSource & { readonly activityRef: AgentTeamActivityRef }) | undefined {
    // A handover that names only one endpoint is not a fact anyone can be routed
    // to; every other kind is identified by its Activity alone.
    if ((source.from === undefined) !== (source.to === undefined)) return undefined
    const threadRef = source.threadRef ?? (source.taskRef === undefined ? undefined : projection.tasks.get(source.taskRef)?.threadRef)
    const projectRef = threadRef === undefined ? source.projectRef : source.projectRef ?? this.projectRefForThreadFrom(projection, threadRef)
    if (projectRef === undefined) return undefined
    const workspaceId = source.workspaceId ?? projection.projects.get(projectRef)?.workspaceId
    if (workspaceId === undefined || source.activityRef === undefined) return undefined
    return Object.freeze({ kind: source.kind, operationId: source.operationId, sequence: source.sequence, occurredAt: source.occurredAt,
      workspaceId, projectRef, ...(threadRef === undefined ? {} : { threadRef }), ...(source.taskRef === undefined ? {} : { taskRef: source.taskRef }),
      activityRef: source.activityRef })
  }

  /**
   * Whether an identity has a private Agent Inbox that can hold a receipt. The
   * Human's Activity and Inbox contract is unchanged, so the Human never is one.
   */
  private hasPrivateInboxFrom(projection: Projection, memberId: AgentTeamMemberId): boolean {
    return memberId !== AGENT_TEAM_HUMAN_MEMBER_ID && projection.members.has(memberId)
  }

  private attentionResult(operation: AgentTeamThreadAttentionChangedOperation): AgentTeamThreadAttentionResult {
    return Object.freeze({ receipt: this.receipt(operation), ...(operation.data.task === undefined ? {} : { task: operation.data.task }), thread: operation.data.thread,
      ...(operation.data.inbox.attention.set[0] === undefined ? {} : { attention: operation.data.inbox.attention.set[0] }) })
  }

  /**
   * A Main stream Attention change answers with the Project it addressed and the
   * row now standing, so the caller can state the scope without a Thread ref.
   */
  private mainAttentionResult(operation: AgentTeamMainAttentionChangedOperation, attention: AgentTeamMainAttention | undefined): AgentTeamMainAttentionResult {
    return Object.freeze({ receipt: this.receipt(operation), project: operation.data.project,
      ...(attention === undefined ? {} : { attention }) })
  }

  private promotionResult(operation: AgentTeamThreadPromotedOperation): Extract<AgentTeamPromoteThreadResult, { kind: 'committed' }> {
    return Object.freeze({ kind: 'committed', receipt: this.receipt(operation), activity: operation.data.activity,
      task: operation.data.task, thread: operation.data.thread,
      ...(operation.data.whiteboard === undefined ? {} : { whiteboard: operation.data.whiteboard }) })
  }

  /**
   * The Thread picture a read answers with, derived from the projection the
   * read resolved against. Committed reads, no-op reads and retries all share
   * this one derivation, so a read that writes nothing still returns the same
   * Attention, facts, watermark and unread count a committed one would.
   */
  private readPicture(prepared: PreparedRead): Omit<AgentTeamThreadReadResult, 'receipt'> {
    return Object.freeze({ ...(prepared.task === undefined ? {} : { task: prepared.task }),
      ...(prepared.whiteboard === undefined ? {} : { whiteboard: prepared.whiteboard }), thread: prepared.thread,
      claims: prepared.claims, anchor: prepared.anchor, anchorMentions: prepared.anchorMentions, facts: prepared.facts,
      readThroughSequence: prepared.readThroughSequence, remainingUnreadCount: prepared.remainingUnreadCount,
      earlierFactCount: prepared.earlierFactCount,
      ...(prepared.attention === undefined ? {} : { attention: prepared.attention }),
      consumedDirectMarkers: prepared.inbox.directMarkers.removed, reminders: prepared.reminders })
  }

  private versionsOfProfile(projection: Projection, profileId: AgentTeamProfileId): ReadonlySet<number> {
    const versions = new Set<number>()
    for (const revision of projection.agentProfileRevisions.values()) {
      if (revision.profileId === profileId) versions.add(revision.version)
    }
    return versions
  }

  private hasHumanAuthority(actor: AgentTeamActor): boolean {
    const initialization = this.initialization()
    return actor.kind === 'human' && actor.memberId === initialization.data.humanMemberId
  }

  private mintProfileRevision(profileId: AgentTeamProfileId, version: number, name: string,
    config: AgentTeamAgentProfileConfig, origin: AgentTeamProfileOrigin): AgentTeamProfileRevision {
    return Object.freeze({
      revisionId: `profile-revision:${randomUUID()}` as AgentTeamProfileRevisionId,
      profileId, version, name, config, origin,
      createdAt: this.createOccurredAt(), createdBy: 'human' as const,
    })
  }

  private mintProfileHead(revision: AgentTeamProfileRevision, prior: AgentTeamAgentProfile | undefined): AgentTeamAgentProfile {
    return Object.freeze({
      profileId: revision.profileId, name: revision.name,
      headRevisionId: revision.revisionId, headVersion: revision.version,
      createdAt: prior?.createdAt ?? revision.createdAt, createdBy: 'human' as const,
    })
  }

  private mintDesired(memberId: AgentTeamMemberId, revisionId: AgentTeamProfileRevisionId,
    prior: AgentTeamMemberDesiredProfile | undefined): AgentTeamMemberDesiredProfile {
    return Object.freeze({ memberId, revisionId, version: (prior?.version ?? 0) + 1, updatedAt: this.createOccurredAt() })
  }

  private legacyAdoptionFor(member: AgentTeamAgentMember): { readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision } {
    const synthesized = synthesizeProfile({
      memberId: member.memberId, presetId: member.presetId, handle: member.handle,
      ...(member.model === undefined ? {} : { model: member.model }),
      ...(member.capabilities === undefined ? {} : { capabilities: member.capabilities }),
    })
    return Object.freeze({
      profile: Object.freeze({
        profileId: synthesized.profileId, name: synthesized.name,
        headRevisionId: synthesized.revisionId, headVersion: synthesized.version,
        createdAt: synthesized.createdAt, createdBy: 'human' as const,
      }),
      revision: synthesized,
    })
  }

  /** The "same name" rule: both sides trimmed and lower-cased; a Member-local copy never occupies a shared name. */
  private profileNameKey(name: string): string { return name.trim().toLowerCase() }

  private sharedProfileNameTaken(name: string, ownProfileId: AgentTeamProfileId | undefined): boolean {
    for (const profile of this.state.agentProfiles.values()) {
      if (profile.profileId === ownProfileId || profile.profileId.startsWith('profile:member:')) continue
      if (this.profileNameKey(this.state.agentProfileRevisions.get(profile.headRevisionId)?.name ?? '') === name) return true
    }
    return false
  }

  private profileReplayOutcome(existing: AgentTeamOperation, request: AgentTeamAuthorizedSubmitAgentProfileRequest): AgentTeamSubmitAgentProfileResult {
    if (existing.kind !== 'team/agent-profile-created' && existing.kind !== 'team/agent-profile-revised') {
      return { kind: 'rejected', reason: 'invalid-request' }
    }
    const { profile, revision } = existing.data
    let normalized: AgentTeamAgentProfileConfig | undefined
    try { normalized = normalizeConfig(request.config) } catch { normalized = undefined }
    const same = normalized !== undefined && revision.name === request.name
      && isDeepStrictEqual(revision.config, normalized)
      && (request.profileId === undefined || request.profileId === profile.profileId)
    if (!same) return { kind: 'conflict', profile, headVersion: profile.headVersion }
    return { kind: 'accepted', profile, revision, receipt: this.receipt(existing) }
  }

  private memberProfileReplayOutcome(existing: AgentTeamOperation, request: AgentTeamAuthorizedSubmitMemberProfileRequest): AgentTeamSubmitMemberProfileResult {
    if (existing.kind !== 'team/member-profile-adopted') return { kind: 'rejected', reason: 'invalid-request' }
    const { profile, revision, desired } = existing.data
    const same = desired.memberId === request.memberId
      && request.sourceRevisionId === (revision.origin.kind === 'member-local' ? revision.origin.sourceRevisionId : undefined)
      && (request.name === undefined || request.name === revision.name)
    if (!same) return { kind: 'conflict', profile, headVersion: profile.headVersion }
    return { kind: 'accepted', profile, revision, receipt: this.receipt(existing) }
  }

  private desiredReplayOutcome(existing: AgentTeamOperation, request: AgentTeamAuthorizedSetMemberDesiredProfileRequest): AgentTeamSetMemberDesiredProfileResult {
    if (existing.kind !== 'team/member-desired-profile-set' && existing.kind !== 'team/member-profile-adopted') {
      return { kind: 'rejected', reason: 'invalid-request' }
    }
    const desired = existing.data.desired
    if (desired.memberId !== request.memberId || desired.revisionId !== request.revisionId) {
      return { kind: 'conflict', desired }
    }
    return { kind: 'accepted', desired, receipt: this.receipt(existing) }
  }

  private receipt(operation: AgentTeamOperation): AgentTeamOperationReceipt {
    return Object.freeze({ operationId: operation.operationId, requestId: operation.requestId, sequence: operation.sequence, occurredAt: operation.occurredAt })
  }

  private removalResult(operation: AgentTeamMemberRemovedOperation): AgentTeamRemoveMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), member: projectMember(operation.data.member),
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private archivalResult(operation: AgentTeamMemberArchivedOperation): AgentTeamArchiveMemberResult {
    return Object.freeze({ receipt: this.receipt(operation), member: projectMember(operation.data.member),
      releasedClaims: operation.data.claims, removedAttention: operation.data.inbox.attention.removed })
  }

  private operationBase(request: { readonly requestId: AgentTeamRequestId; readonly actor: AgentTeamActor }, sequence: number) {
    return { sequence, operationId: this.createOperationId(), requestId: request.requestId, occurredAt: this.createOccurredAt(),
      actor: freezeActor(request.actor), previousOperationId: this.state.ordered.at(-1)?.operationId ?? null }
  }

  private nextSequence(): number {
    if (this.state.ordered.length === 0) throw new Error('agent-team ledger is not initialized')
    return this.state.ordered.length + 1
  }

  private ref(kind: 'project'): AgentTeamProjectRef
  private ref(kind: 'message'): AgentTeamMessageRef
  private ref(kind: 'task'): AgentTeamTaskRef
  private ref(kind: 'thread'): AgentTeamThreadRef
  private ref(kind: 'claim'): AgentTeamClaimRef
  private ref(kind: 'activity'): AgentTeamActivityRef
  private ref(kind: 'project' | 'message' | 'task' | 'thread' | 'claim' | 'activity') {
    return this.createRef(kind)
  }

  private committed<T>(value: T): AgentTeamLedgerResult<T> { return Object.freeze({ value, committed: true }) }
  private resolved<T>(value: T): AgentTeamLedgerResult<T> { return Object.freeze({ value, committed: false }) }

  private sortedRecords(): Array<[AgentTeamOperationId, AgentTeamOperation]> {
    const records = [...this.table.entries()].sort((left, right) => left[1].sequence - right[1].sequence)
    const occurrences = new Map<AgentTeamMessageRef, string>()
    const instants = new Map<number, string>()
    for (const [, operation] of records) {
      instants.set(operation.sequence, operation.occurredAt)
      if (operation.kind === 'team/message-sent' || operation.kind === 'team/thread-replied') {
        occurrences.set(operation.data.message.messageRef, operation.data.message.occurredAt ?? operation.occurredAt)
      }
    }
    // Replay against a scratch projection while normalizing, so a legacy
    // cleanup repair sees the same state its validator will.
    const projection = emptyProjection()
    return records.map(([id, operation]) => {
      const normalized = this.repairLegacyProjectCleanup(this.repairLegacyMainStreamRead(this.repairLegacyMainAttentionGrantOverwrite(this.repairLegacyMainAttentionGrant(this.repairLegacyAttentionSource(this.normalizeOperation(operation, occurrences, instants), projection), projection), projection), projection), projection)
      this.applyTo(projection, normalized)
      return [id, normalized]
    })
  }

  /**
   * Attention rows written before the source field existed carry none, and a
   * replay validator re-derives the row it expects from the projection — which
   * always has one. The missing source is supplied in memory, so an old record
   * validates against the same row the projection holds. `self` is the only
   * source that claims a cause the stored bytes never had, so it is the honest
   * default: a row whose origin the ledger cannot know is treated as the
   * Member's own choice.
   */
  private repairLegacyAttentionSource(operation: AgentTeamOperation, projection: Projection): AgentTeamOperation {
    if (!('inbox' in operation.data)) return operation
    const { inbox } = operation.data
    const threadRows = inbox.attention.set.filter(attention => attention.source === undefined)
    const mainRows = (inbox.mainAttention?.set ?? []).filter(attention => attention.source === undefined)
    if (threadRows.length === 0 && mainRows.length === 0) return operation
    // The cause is derived from the operation, not guessed from a version: the
    // validator re-derives the same row, so a repair that guessed would leave
    // the record failing against it. Every kind that establishes Attention
    // names its own cause, and the one that cannot is the Member's own choice —
    // the only source that claims nothing.
    const fallback = this.legacyAttentionSourceOf(operation, projection)
    const withThread = (attention: AgentTeamThreadAttention): AgentTeamThreadAttention => (
      attention.source === undefined ? { ...attention, source: fallback } : attention)
    const withMain = (attention: AgentTeamMainAttention): AgentTeamMainAttention => (
      attention.source === undefined ? { ...attention, source: fallback } : attention)
    const repaired = {
      ...inbox,
      attention: { ...inbox.attention, set: inbox.attention.set.map(withThread) },
      ...(inbox.mainAttention === undefined ? {} : { mainAttention: { ...inbox.mainAttention, set: inbox.mainAttention.set.map(withMain) } }),
    }
    return { ...operation, data: { ...operation.data, inbox: repaired } } as typeof operation
  }

  /** What an operation whose Attention rows carry no source established them by. */
  private legacyAttentionSourceOf(operation: AgentTeamOperation, projection: Projection): AgentTeamAttentionSource {
    switch (operation.kind) {
      case 'team/project-owner-added':
        return 'project-owner'
      case 'team/claim-created':
        return 'claim'
      case 'team/task-changed':
        // A reopen re-establishes its accountable's Attention; close and accept
        // end it instead of starting it, so only a refollow is attributable.
        return 'accountable'
      case 'team/message-sent':
      case 'team/thread-replied':
        // Version 1 delivered Attention through the mention rule, which is the
        // only source version 2 no longer produces.
        return projection.rulesVersion >= 2 ? 'self' : 'mention'
      case 'team/thread-attention-changed':
      case 'team/main-attention-changed':
        return 'self'
      case 'team/thread-read': {
        const target = threadReadTargetOf(operation.data)
        return this.attentionForFrom(projection, operation.data.memberId, target.threadRef)?.source ?? 'self'
      }
      case 'team/main-stream-read':
        return this.mainAttentionForFrom(projection, operation.data.memberId, operation.data.projectRef)?.source ?? 'self'
      case 'team/thread-started':
        return 'thread-author'
      case 'team/task-accountable-changed':
        return 'accountable'
      default:
        return 'self'
    }
  }

  /**
   * An owner grant written before Main stream Attention existed carries the
   * era's inbox: a Main marker alone, with no `mainAttention` row. That grant
   * still started its Member's default attention, so the missing row is
   * re-minted from the grant's own sequence and the record is repaired in
   * memory. Any other shape — a row already present, or a delta that differs
   * from the era's in some other way — is left alone, so it still fails
   * validation and a forgery is not silently accepted.
   */
  private repairLegacyMainAttentionGrant(operation: AgentTeamOperation, projection: Projection): AgentTeamOperation {
    if (operation.kind !== 'team/project-owner-added') return operation
    const { inbox, memberId, projectRef } = operation.data
    if (inbox.mainAttention !== undefined) return operation
    const granted = [this.startMainAttention(memberId, projectRef, operation.sequence, 'project-owner')]
    // The era's delta: the owner-added Main marker and nothing else. A delta
    // that differs in any other way is a shape this build never wrote, so it
    // is left alone and still fails validation.
    const legacy = this.inboxDelta([], [], [], [], [], [], inbox.mainMarkers?.added ?? [])
    if (!isDeepStrictEqual(inbox, legacy)) return operation
    return { ...operation, data: { ...operation.data, inbox: this.inboxDelta([], [], [], [], [], [], inbox.mainMarkers?.added ?? [], [], [], [], granted) } }
  }

  /**
   * An owner grant written before the grant learned to leave an existing follow
   * alone overwrote the Member's Main stream Attention with a fresh row anchored
   * at the grant, discarding the read watermark its own follow had earned. The
   * Member was already following, so the correct durable result of that grant is
   * no row at all: the existing one stands. The overwriting row is dropped in
   * memory, which restores the progress the write destroyed. Only that exact
   * shape is repaired — a grant that minted a row for a Member not yet following
   * is what this build writes and is left alone.
   */
  private repairLegacyMainAttentionGrantOverwrite(operation: AgentTeamOperation, projection: Projection): AgentTeamOperation {
    if (operation.kind !== 'team/project-owner-added') return operation
    const { inbox, memberId, projectRef } = operation.data
    const set = inbox.mainAttention?.set ?? []
    if (set.length !== 1) return operation
    if (this.mainAttentionForFrom(projection, memberId, projectRef) === undefined) return operation
    const overwrite = [this.startMainAttention(memberId, projectRef, operation.sequence, 'project-owner')]
    if (!isDeepStrictEqual(set, overwrite)) return operation
    return { ...operation, data: { ...operation.data,
      inbox: this.inboxDelta([], [], [], [], [], [], inbox.mainMarkers?.added ?? [], [], [], [], [], []) } }
  }

  /**
   * An Agent's Main stream read written before Main stream Attention existed
   * carried only the markers it consumed: its watermark lived in a projection
   * field that no longer exists, so replay alone would lose every byte of read
   * progress and hand the reader its whole history as unread. The row is
   * re-minted from the read's own `readThroughSequence`, so the era's progress
   * survives. Only the era's shape is repaired — a receipt that differs in any
   * other way is a shape this build never wrote and still fails validation.
   */
  private repairLegacyMainStreamRead(operation: AgentTeamOperation, projection: Projection): AgentTeamOperation {
    if (operation.kind !== 'team/main-stream-read') return operation
    const { inbox, memberId, projectRef, readThroughSequence } = operation.data
    if (memberId === AGENT_TEAM_HUMAN_MEMBER_ID || inbox.mainAttention !== undefined) return operation
    const attention = this.mainAttentionForFrom(projection, memberId, projectRef)
    if (attention === undefined) return operation
    // The era's receipt: the markers it consumed and nothing else.
    if (!isDeepStrictEqual(inbox, this.inboxDelta([], [], [], [], [], [], [], inbox.mainMarkers?.removed ?? []))) return operation
    // A read that advanced nothing is a shape this build still writes: a read
    // consuming only markers leaves the watermark alone, so repairing it would
    // mint a row the current replay expectation refuses.
    if (!this.prepareMainReadFrom(projection, memberId, projectRef, readThroughSequence).advances) return operation
    const advanced = Object.freeze({ ...attention, readThroughSequence: Math.max(attention.readThroughSequence, readThroughSequence) })
    return { ...operation, data: { ...operation.data,
      inbox: this.inboxDelta([], [], [], [], [], [], [], inbox.mainMarkers?.removed ?? [], [], [], [advanced]) } }
  }

  /**
   * Records written by releases that scoped Project archival and Project
   * member-removal inbox cleanup to taskful Threads only (the collector read
   * the Task projection) carry an incomplete inbox when the Project holds a
   * taskless Thread with Attention or markers. They are repaired in memory
   * the same way pre-envelope Thread reads are; any other inbox still fails
   * validation, so a forgery is not silently accepted.
   */
  private repairLegacyProjectCleanup(operation: AgentTeamOperation, projection: Projection): AgentTeamOperation {
    if (operation.kind === 'team/project-archived') {
      const projectRef = operation.data.project.projectRef
      const expected = this.projectArchivalInboxFrom(projection, this.projectThreadRefsFrom(projection, projectRef), projectRef)
      if (!isDeepStrictEqual(operation.data.inbox, expected)
        && isDeepStrictEqual(operation.data.inbox, this.projectArchivalInboxFrom(projection, this.legacyProjectThreadRefs(projection, projectRef), projectRef))) {
        return { ...operation, data: { ...operation.data, inbox: expected } }
      }
      return operation
    }
    if (operation.kind === 'team/project-member-removed') {
      const { projectRef, memberId } = operation.data
      const expected = this.removeMemberThreadInboxFrom(projection, memberId, this.projectThreadRefsFrom(projection, projectRef), new Set([projectRef]))
      if (!isDeepStrictEqual(operation.data.inbox, expected)
        && isDeepStrictEqual(operation.data.inbox, this.removeMemberThreadInboxFrom(projection, memberId, this.legacyProjectThreadRefs(projection, projectRef), new Set([projectRef])))) {
        return { ...operation, data: { ...operation.data, inbox: expected } }
      }
      return operation
    }
    return operation
  }

  /** The legacy Project Thread scope: only Threads carrying a Task. */
  private legacyProjectThreadRefs(projection: Projection, projectRef: AgentTeamProjectRef): Set<AgentTeamThreadRef> {
    return new Set([...projection.tasks.values()].filter(task => task.projectRef === projectRef).map(task => task.threadRef))
  }

  /**
   * Ledgers written before message occurredAt existed store bare messages;
   * snapshot-shaped Thread reads resolve instants from the originating
   * operations. A receipt-shaped read carries no message at all, so it passes
   * through untouched — the load path must never touch a shape it does not
   * have, and it never writes either form back.
   */
  private normalizeOperation(operation: AgentTeamOperation, occurrences: Map<AgentTeamMessageRef, string>, instants: Map<number, string>): AgentTeamOperation {
    if (operation.kind !== 'team/thread-read' || !isThreadReadSnapshot(operation.data)) return operation
    const data = operation.data
    const stamp = (message: AgentTeamStoredMessage): AgentTeamMessage => (
      message.occurredAt === undefined
        ? { ...message, occurredAt: occurrences.get(message.messageRef) ?? operation.occurredAt }
        : { ...message, occurredAt: message.occurredAt }
    )
    const stampEnvelope = (envelope: AgentTeamStoredThreadFact): AgentTeamThreadFact => envelope.kind === 'message'
      ? { kind: 'message', sequence: envelope.sequence, message: stamp(envelope.message), mentions: envelope.mentions,
        occurredAt: envelope.occurredAt ?? envelope.message.occurredAt ?? occurrences.get(envelope.message.messageRef) ?? operation.occurredAt }
      : { kind: 'activity', sequence: envelope.sequence, activity: envelope.activity,
        occurredAt: envelope.occurredAt ?? instants.get(envelope.sequence) ?? operation.occurredAt }
    const facts = data.facts.map((fact): AgentTeamThreadReadFact => (
      { ...fact, fact: stampEnvelope(fact.fact) }
    ))
    return { ...operation, data: { ...data, anchor: stamp(data.anchor), facts } }
  }

  private enqueue<T>(operation: () => Promise<T>, call?: AgentTeamLedgerCall | undefined): Promise<T> {
    const result = this.operationTail.then(() => {
      call?.assertCurrent()
      return operation()
    })
    this.operationTail = result.then(() => {}, () => {})
    return result
  }
}

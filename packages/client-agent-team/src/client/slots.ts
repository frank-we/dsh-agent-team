import type { SessionId } from '@deepseek-ai/dsh-session'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  AgentTeamAbandonMemberSessionRequest,
  AgentTeamAbandonMemberSessionResult,
  AgentTeamAddMemberFromProfileRequest,
  AgentTeamAddMemberFromProfileResult,
  AgentTeamAddMemberRequest,
  AgentTeamArchiveProjectRequest,
  AgentTeamArchiveProjectResult,
  AgentTeamArchiveMemberRequest,
  AgentTeamArchiveMemberResult,
  AgentTeamProjectOwnerRequest,
  AgentTeamProjectOwnerResult,
  AgentTeamProjectRef,
  AgentTeamClientMemberStatus,
  AgentTeamCreateProjectRequest,
  AgentTeamCreateProjectResult,
  AgentTeamInbox,
  AgentTeamInboxRequest,
  AgentTeamTaskBoard,
  AgentTeamTaskBoardRequest,
  AgentTeamReadTaskArtifactsRequest,
  AgentTeamTaskContextResult,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamJoinWorkspaceResult,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamLeaveWorkspaceResult,
  AgentTeamGetAttachmentRequest,
  AgentTeamGetAttachmentResult,
  AgentTeamPutAttachmentRequest,
  AgentTeamPutAttachmentResult,
  AgentTeamMemberResult,
  AgentTeamAddMemberResult,
  AgentTeamRecoverMemberRequest,
  AgentTeamManagementGrantsRequest,
  AgentTeamManagementGrantsResult,
  AgentTeamGrantMemberManagementRequest,
  AgentTeamGrantMemberManagementResult,
  AgentTeamRevokeMemberManagementRequest,
  AgentTeamRevokeMemberManagementResult,
  AgentTeamRecoverMemberResult,
  AgentTeamMembersRequest,
  AgentTeamReplyRequest,
  AgentTeamThreadAttentionRequest,
  AgentTeamThreadAttentionResult,
  AgentTeamTransferTaskRequest,
  AgentTeamTransferTaskResult,
  AgentTeamResolveTaskRefsRequest,
  AgentTeamResolveTaskRefsResult,
  AgentTeamResolveMessageRefsRequest,
  AgentTeamResolveMessageRefsResult,
  AgentTeamResolveThreadRefsRequest,
  AgentTeamResolveThreadRefsResult,
  AgentTeamReplyResult,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadObservations,
  AgentTeamThreadObservationsRequest,
  AgentTeamThreadReadRequest,
  AgentTeamThreadReadResult,
  AgentTeamPromoteThreadRequest,
  AgentTeamPromoteThreadResult,
  AgentTeamTaskRequest,
  AgentTeamTaskResult,
  AgentTeamWriteTaskWhiteboardRequest,
  AgentTeamWriteTaskWhiteboardResult,
  AgentTeamStartThreadRequest,
  AgentTeamStartThreadResult,
  AgentTeamPostMainMessageRequest,
  AgentTeamPostMainMessageResult,
  AgentTeamMainAttentionResult,
  AgentTeamMainStreamReadRequest,
  AgentTeamMainStreamReadResult,
  AgentTeamMainStreamHistoryRequest,
  AgentTeamMainStreamHistory,
  AgentTeamCheckMemberModelRouteRequest,
  AgentTeamCheckMemberModelRouteResult,
  AgentTeamMemberMemoryRequest,
  AgentTeamMemberMemoryTree,
  AgentTeamMemberAdoptedPersonaRequest,
  AgentTeamMemberAdoptedPersonaResult,
  AgentTeamMemberMemoryFileRequest,
  AgentTeamMemberMemoryFileResult,
  AgentTeamMemberModelTargetRequest,
  AgentTeamMemberModelTargetResult,
  AgentTeamSubmitMemberModelTargetRequest,
  AgentTeamSubmitMemberModelTargetResult,
  AgentTeamMemberToolOptionsRequest,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamUpdateProjectRequest,
  AgentTeamUpdateProjectResult,
  AgentTeamUpdateMemberRequest,
  AgentTeamView,
  AgentTeamViewRequest,
  AgentTeamProjectLatestThreadsRequest,
  AgentTeamProjectLatestThreadsResult,
  AgentTeamProjectLatestThreadsStateRequest,
  AgentTeamProjectLatestThreadsStateResult,
} from '@contexera/dsh-agent-team/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { TeamNavigationActions, TeamNavigationSnapshot } from './navigation.ts'
import type { TeamChangeListener, TeamChangeScope } from './team-changes.ts'
import type { TeamDraftStore } from './drafts.ts'
import type { TeamHumanIdentitySource } from './human-identity.ts'
import type { ProfileAuthoringService } from './profile/profile-authoring-service.ts'

export interface TeamNavigationSource {
  getSnapshot: () => TeamNavigationSnapshot
  subscribe: (listener: () => void) => () => void
}

/** Subscribe to one projection scope's invalidation stream; disposal aborts the shared poll. */
export type SubscribeTeamChanges = (scope: TeamChangeScope, listener: TeamChangeListener) => () => void

export interface TeamModelEffortOption {
  readonly id: string
  readonly name: string
}

export interface TeamModelOption {
  readonly id: string
  readonly name: string
  /** Selectable reasoning levels when the adapter exposes them. */
  readonly reasoning?: {
    readonly efforts: readonly TeamModelEffortOption[]
  }
}

export interface TeamModelProviderGroup {
  readonly id: string
  readonly name: string
  readonly models: readonly TeamModelOption[]
}

/** Host-scoped catalog load result; per-provider listing failures ride `failures`. */
export interface TeamModelCatalog {
  readonly groups: readonly TeamModelProviderGroup[]
  readonly failures: readonly { readonly id: string; readonly name: string; readonly message: string }[]
}

export type TeamSidebarProps = PropsRuntime<'sidebar.workspaces'>
  & PropsLocale<'team'>
  & TeamNavigationActions
  & {
    navigation: TeamNavigationSource
    /** The Member editor's own Profile authoring service: same Remotes, its own snapshot, addressed to one Member. */
    memberProfiles: ProfileAuthoringService
    loadMembers: (request: AgentTeamMembersRequest) => Promise<RemoteResult<readonly AgentTeamClientMemberStatus[]>>
    /** Human direct-only Inbox slice; the badge sums each visible Workspace's total. */
    loadInbox: (request: AgentTeamInboxRequest) => Promise<RemoteResult<AgentTeamInbox>>
    loadTaskBoard: (request: AgentTeamTaskBoardRequest) => Promise<RemoteResult<AgentTeamTaskBoard>>
    /** Fired after every committed durable Thread read; the badge refreshes without waiting for a changes wake. */
    subscribeReads: (listener: () => void) => () => void
    subscribeChanges: SubscribeTeamChanges
    addMember: (request: AgentTeamAddMemberRequest) => Promise<RemoteResult<AgentTeamAddMemberResult>>
    /** Creation whose initial configuration is one shared Profile revision the Human picked; the Host owns the atomic
     * creation, so this path carries no second configuration input and no fallback into the manual one. */
    addMemberFromProfile: (request: AgentTeamAddMemberFromProfileRequest) => Promise<RemoteResult<AgentTeamAddMemberFromProfileResult>>
    loadProjects: (request: AgentTeamViewRequest) => Promise<RemoteResult<AgentTeamView>>
    createProject: (request: AgentTeamCreateProjectRequest) => Promise<RemoteResult<AgentTeamCreateProjectResult>>
    updateProject: (request: AgentTeamUpdateProjectRequest) => Promise<RemoteResult<AgentTeamUpdateProjectResult>>
    archiveProject: (request: AgentTeamArchiveProjectRequest) => Promise<RemoteResult<AgentTeamArchiveProjectResult>>
    addProjectOwner: (request: AgentTeamProjectOwnerRequest) => Promise<RemoteResult<AgentTeamProjectOwnerResult>>
    removeProjectOwner: (request: AgentTeamProjectOwnerRequest) => Promise<RemoteResult<AgentTeamProjectOwnerResult>>
    humanIdentity: TeamHumanIdentitySource
    updateMember: (request: AgentTeamUpdateMemberRequest) => Promise<RemoteResult<AgentTeamMemberResult>>
    /** M04 read: the accepted model target with its derived echo and application states; a Workspace-scope wake re-reads it, because those states move without a payload. */
    memberModelTarget: (request: AgentTeamMemberModelTargetRequest) => Promise<RemoteResult<AgentTeamMemberModelTargetResult>>
    /** M04 write: the narrow target submission. It carries no handle or description override, and the answer is a result variant — a business refusal never arrives as a thrown error. */
    submitMemberModelTarget: (request: AgentTeamSubmitMemberModelTargetRequest) => Promise<RemoteResult<AgentTeamSubmitMemberModelTargetResult>>
    /** Unified tool-catalog read (C0 contract): the six row classes with the Member's saved selection — proven grants
     * and adopted legacy intent — its effective set, and the application state; a Workspace-scope wake re-reads it. */
    memberToolOptions: (request: AgentTeamMemberToolOptionsRequest) => Promise<RemoteResult<AgentTeamMemberToolOptionsContract>>
    /** Unified tools write: one narrow Human-only submission whose `intent` keeps the checkbox replace apart from the
     * explicit baseline-defaults restore. Tokens are process-local, so a stale draft answers `selection-expired`. */
    submitMemberToolSelection: (request: AgentTeamMemberToolSelectionSubmission) => Promise<RemoteResult<AgentTeamSubmitMemberToolSelectionResult>>
    /** Management authority read: the grants this Member holds, its targets and fields. A Workspace-scope wake re-reads it. */
    managementGrants: (request: AgentTeamManagementGrantsRequest) => Promise<RemoteResult<AgentTeamManagementGrantsResult>>
    /** Human grant write: an explicit target list and field set, never a Team-wide default. */
    grantMemberManagement: (request: AgentTeamGrantMemberManagementRequest) => Promise<RemoteResult<AgentTeamGrantMemberManagementResult>>
    /** Human revoke write, addressed by the grant's stable ref. */
    revokeMemberManagement: (request: AgentTeamRevokeMemberManagementRequest) => Promise<RemoteResult<AgentTeamRevokeMemberManagementResult>>
    memberMemory: (request: AgentTeamMemberMemoryRequest) => Promise<RemoteResult<AgentTeamMemberMemoryTree>>
    memberAdoptedPersona: (request: AgentTeamMemberAdoptedPersonaRequest) => Promise<RemoteResult<AgentTeamMemberAdoptedPersonaResult>>
    memberMemoryFile: (request: AgentTeamMemberMemoryFileRequest) => Promise<RemoteResult<AgentTeamMemberMemoryFileResult>>
    recoverMember: (request: AgentTeamRecoverMemberRequest) => Promise<RemoteResult<AgentTeamRecoverMemberResult>>
    abandonMemberSession: (request: AgentTeamAbandonMemberSessionRequest) => Promise<RemoteResult<AgentTeamAbandonMemberSessionResult>>
    archiveMember: (request: AgentTeamArchiveMemberRequest) => Promise<RemoteResult<AgentTeamArchiveMemberResult>>
    joinWorkspace: (request: AgentTeamJoinWorkspaceRequest) => Promise<RemoteResult<AgentTeamJoinWorkspaceResult>>
    leaveWorkspace: (request: AgentTeamLeaveWorkspaceRequest) => Promise<RemoteResult<AgentTeamLeaveWorkspaceResult>>
    /** Read-only route pre-check for a Member that does not exist yet; `null` asks for the inherited default.
     * The Host resolves the real route, so an `available` answer means the route parsed — not that nothing threw. */
    checkModelRoute: (request: AgentTeamCheckMemberModelRouteRequest) => Promise<RemoteResult<AgentTeamCheckMemberModelRouteResult>>
    /** Session-independent Host model catalog (`llm.models`); needs no live Member. */
    loadModels: () => Promise<RemoteResult<TeamModelCatalog>>
    openMemberSession: (sessionId: SessionId, reportFailure?: (message: string) => void) => void
    selectedProjectRef?: AgentTeamProjectRef
  }

export type TeamConversationProps = PropsRuntime<'main'> & PropsLocale<'team'> & TeamNavigationActions & {
  navigation: TeamNavigationSource
  drafts: TeamDraftStore
  /** The Human's own identity: the display name and avatar every seat that names or draws them reads. */
  humanIdentity: TeamHumanIdentitySource
  loadProjects: (request: AgentTeamViewRequest) => Promise<RemoteResult<AgentTeamView>>
  /** The Human's create-project write, shared by the sidebar's button and the first screen's entry. */
  createProject: (request: AgentTeamCreateProjectRequest) => Promise<RemoteResult<AgentTeamCreateProjectResult>>
  readThread: (request: AgentTeamThreadReadRequest) => Promise<RemoteResult<AgentTeamThreadReadResult>>
  loadThreadHistory: (request: AgentTeamThreadHistoryRequest) => Promise<RemoteResult<AgentTeamThreadHistory>>
  subscribeChanges: SubscribeTeamChanges
  putAttachment: (request: AgentTeamPutAttachmentRequest) => Promise<RemoteResult<AgentTeamPutAttachmentResult>>
  getAttachment: (request: AgentTeamGetAttachmentRequest) => Promise<RemoteResult<AgentTeamGetAttachmentResult>>
  /** Main stream: post, read, page, and start Threads (owners only). */
  postMainMessage: (request: AgentTeamPostMainMessageRequest) => Promise<RemoteResult<AgentTeamPostMainMessageResult>>
  startThread: (request: AgentTeamStartThreadRequest) => Promise<RemoteResult<AgentTeamStartThreadResult>>
  readMainStream: (request: AgentTeamMainStreamReadRequest) => Promise<RemoteResult<AgentTeamMainStreamReadResult>>
  mainStreamHistory: (request: AgentTeamMainStreamHistoryRequest) => Promise<RemoteResult<AgentTeamMainStreamHistory>>
  reply: (request: AgentTeamReplyRequest) => Promise<RemoteResult<AgentTeamReplyResult>>
  /** Human's own Thread Attention write; the Thread faces' follow control reads its answer, never an optimistic guess. */
  changeAttention: (request: AgentTeamThreadAttentionRequest) => Promise<RemoteResult<AgentTeamThreadAttentionResult | AgentTeamMainAttentionResult>>
  /** Human-only Task responsibility transfer; the Host judges the target and the fences. */
  transferTask: (request: AgentTeamTransferTaskRequest) => Promise<RemoteResult<AgentTeamTransferTaskResult>>
  changeTask: (request: AgentTeamTaskRequest) => Promise<RemoteResult<AgentTeamTaskResult>>
  writeTaskWhiteboard: (request: AgentTeamWriteTaskWhiteboardRequest) => Promise<RemoteResult<AgentTeamWriteTaskWhiteboardResult>>
  promoteThread: (request: AgentTeamPromoteThreadRequest) => Promise<RemoteResult<AgentTeamPromoteThreadResult>>
  resolveTaskRefs: (request: AgentTeamResolveTaskRefsRequest) => Promise<RemoteResult<AgentTeamResolveTaskRefsResult>>
  resolveThreadRefs: (request: AgentTeamResolveThreadRefsRequest) => Promise<RemoteResult<AgentTeamResolveThreadRefsResult>>
  /** Read-only reply-parent lookup; the Thread face fills its quote blocks from it. */
  resolveMessageRefs: (request: AgentTeamResolveMessageRefsRequest) => Promise<RemoteResult<AgentTeamResolveMessageRefsResult>>
  loadMembers: (request: AgentTeamMembersRequest) => Promise<RemoteResult<readonly AgentTeamClientMemberStatus[]>>
  /** Human direct-only Inbox slice; the Inbox page merges one call per visible Workspace. */
  loadInbox: (request: AgentTeamInboxRequest) => Promise<RemoteResult<AgentTeamInbox>>
  loadTaskBoard: (request: AgentTeamTaskBoardRequest) => Promise<RemoteResult<AgentTeamTaskBoard>>
  readTaskArtifacts: (request: AgentTeamReadTaskArtifactsRequest) => Promise<RemoteResult<AgentTeamTaskContextResult>>
  /** Human-only Thread Attention observations; the Thread composer ranks the returned followers first. */
  threadObservations: (request: AgentTeamThreadObservationsRequest) => Promise<RemoteResult<AgentTeamThreadObservations>>
  /** Latest Threads navigation: one fixed-order snapshot page per call; without a cursor the Host opens a new snapshot. */
  projectLatestThreads: (request: AgentTeamProjectLatestThreadsRequest) => Promise<RemoteResult<AgentTeamProjectLatestThreadsResult>>
  /** Latest Threads re-check: which known Threads still belong to a snapshot, and how many distinct visible ones gained Messages. */
  projectLatestThreadsState: (request: AgentTeamProjectLatestThreadsStateRequest) => Promise<RemoteResult<AgentTeamProjectLatestThreadsStateResult>>
  /** Agent-card session jump, shared by every slot; message member chips reuse it. */
  openMemberSession: (sessionId: SessionId, reportFailure?: (message: string) => void) => void
}

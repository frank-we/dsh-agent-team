import type {
  AgentTeamAgentProfile,
  AgentTeamAgentProfileModel,
  AgentTeamMemberDesiredProfile,
  AgentTeamMemberDesiredProfileRejection,
  AgentTeamMemberProfileRejection,
  AgentTeamProfileId,
  AgentTeamProfileRevision,
  AgentTeamProfileRevisionId,
} from './profile.ts'
import type { WorkspaceId } from "@deepseek-ai/dsh-workspace"
import type { SessionId } from "@deepseek-ai/dsh-session"
import type { Branded } from "@deepseek-ai/dsh-brand"
import type { AgentTeamToolCatalogChangeScope } from './tool-catalog-contract.ts'
import type { AgentTeamRouteAdmissionPauseStage } from './operations.ts'
import type { AgentTeamAttemptKind, AgentTeamInheritedPrefix } from './task-context.ts'
import type {
  AgentTeamActivity,
  AgentTeamActivityRef,
  AgentTeamAgentMember,
  AgentTeamAgentMemberStatus,
  AgentTeamAttachmentId,
  AgentTeamClientMemberSession,
  AgentTeamProject,
  AgentTeamProjectMembership,
  AgentTeamProjectRef,
  AgentTeamClaim,
  AgentTeamClaimActivity,
  AgentTeamClaimRef,
  AgentTeamControlFact,
  AgentTeamControlKind,
  AgentTeamControlRole,
  AgentTeamDirectMarker,
  AgentTeamMainActivity,
  AgentTeamMainMarker,
  AgentTeamMainMessage,
  AgentTeamManagedModelPatch,
  AgentTeamManagementField,
  AgentTeamManagementGrant,
  AgentTeamManagementGrantRef,
  AgentTeamMemberCapabilities,
  AgentTeamMemberId,
  AgentTeamMemberModelIntent,
  AgentTeamMemberModelRoute,
  AgentTeamMessage,
  AgentTeamMessageRef,
  AgentTeamMessageReplyContext,
  AgentTeamModelSelection,
  AgentTeamOperationId,
  AgentTeamReceiptRef,
  AgentTeamRequestId,
  AgentTeamTargetVersion,
  AgentTeamTask,
  AgentTeamTaskActivity,
  AgentTeamTaskRef,
  AgentTeamTaskWhiteboard,
  AgentTeamWhiteboardWrite,
  AgentTeamThread,
  AgentTeamThreadAttention,
  AgentTeamMainAttention,
  AgentTeamThreadAttentionKey,
  AgentTeamThreadFact,
  AgentTeamThreadReadFact,
  AgentTeamThreadRef,
} from "./entities.ts"

/** Receipt returned after an operation is durable or an identical retry resolves it. */
export interface AgentTeamOperationReceipt {
  readonly operationId: AgentTeamOperationId
  readonly requestId: AgentTeamRequestId
  readonly sequence: number
  /** Wall-clock instant of the committing operation; the one source results carry for optimistic fact instants. */
  readonly occurredAt: string
}

/** Human intent to create a Workspace Project with its initial Members. */
export interface AgentTeamCreateProjectRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly name: string
  /** Display purpose text; may be empty and filled in later through an edit. */
  readonly description: string
  readonly memberIds?: readonly AgentTeamMemberId[]
}

/** Result of creating or idempotently resolving a Project and its initial Members. */
export interface AgentTeamCreateProjectResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly project: AgentTeamProject
  readonly memberIds: readonly AgentTeamMemberId[]
}

/** Human intent to provision one team-managed Agent Member with initial Projects. */
export interface AgentTeamAddMemberRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly handle: string
  /** Display purpose text; may be empty and filled in later through an edit. */
  readonly description: string
  readonly presetId: string
  /** Absent inherits the Host default model selection. */
  readonly model?: AgentTeamModelSelection
  /** Durable capability intent; see AgentTeamMemberCapabilities. */
  readonly capabilities?: AgentTeamMemberCapabilities
  /** Existing Projects in this Workspace; may be empty — the Member joins Projects later and stays reachable through its DM view. */
  readonly projectRefs: readonly AgentTeamProjectRef[]
  readonly fork?: { readonly sourceSessionId: SessionId; readonly throughSeq: number }
  readonly attempt?: {
    readonly taskRef: AgentTeamTaskRef
    readonly checkpointId: string
    readonly profileRevisionId: string
    readonly kind: AgentTeamAttemptKind
    readonly candidateRevision: number
  }
}

/** Human intent to rename one Project's display facts. */
export interface AgentTeamUpdateProjectRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly name: string
  /** Display purpose text; may be empty, matching creation. */
  readonly description: string
}

/** Result of updating or idempotently resolving one Project's display facts. */
export interface AgentTeamUpdateProjectResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly project: AgentTeamProject
}

/** Human intent to grant or withdraw one Agent Member's ownership of a Project. The Human owns every Project and is never named. */
export interface AgentTeamProjectOwnerRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
}

/** Result of changing or idempotently resolving one Project owner, with the Project's Agent owners after it. */
export interface AgentTeamProjectOwnerResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly projectRef: AgentTeamProjectRef
  readonly ownerIds: readonly AgentTeamMemberId[]
}

/** Human intent to archive one Project: hidden everywhere, facts kept. */
export interface AgentTeamArchiveProjectRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
}

/** Result of Project archival: hidden with every fact recoverable; active Claims on its Threads were released. */
export interface AgentTeamArchiveProjectResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly project: AgentTeamProject
  readonly releasedClaims: readonly AgentTeamClaim[]
}

/** Human intent to edit one Member's mutable facts, as a partial update: an absent optional field keeps the current value and an explicit `null` clears the override (Host default model / full standard capability surface). */
export interface AgentTeamUpdateMemberRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly handle: string
  /** Display purpose text; may be empty, matching creation. */
  readonly description: string
  /** Absent keeps the current selection; `null` clears it back to the Host default. */
  readonly model?: AgentTeamModelSelection | null
  /** Absent keeps the current override; `null` clears it back to the full surface. */
  readonly capabilities?: AgentTeamMemberCapabilities | null
}

/** Human intent to suspend or resume one Agent Member. */
export interface AgentTeamSetMemberStateRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamSetWorkspaceExecutionStateRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly expectedSessionId: SessionId
  readonly expectedGeneration: number
}

/** Spawn one Member from a Task's recorded Checkpoint plus the manifest of what it received; no transcript is inherited. */
export interface AgentTeamCheckpointSpawnRequest extends AgentTeamAddMemberRequest {
  readonly taskRef: AgentTeamTaskRef
  readonly manifest: import('./task-context.ts').AgentTeamInclusionManifest
}

export interface AgentTeamRecordTaskCheckpointRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly checkpoint: import('./task-context.ts').AgentTeamResearchCheckpoint
}

export interface AgentTeamRecordTaskArtifactRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly artifact: import('./task-context.ts').AgentTeamArtifact
}

export interface AgentTeamReadTaskArtifactsRequest {
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
}

export interface AgentTeamRecordTaskAttemptRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly attempt: import('./task-context.ts').AgentTeamAttempt
}

export interface AgentTeamRecordTaskRejectionRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly rejection: import('./task-context.ts').AgentTeamRejection
}

/** Human intent to archive one Agent Member: hidden everywhere, data kept. */
export interface AgentTeamArchiveMemberRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
}

/** Result of archival: the Member is hidden with data recoverable; its active Claims were released so no Task stays in progress behind it. */
export interface AgentTeamArchiveMemberResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly member: AgentTeamAgentMember
  readonly releasedClaims: readonly AgentTeamClaim[]
  readonly removedAttention: readonly AgentTeamThreadAttentionKey[]
}

/** Result of a Member lifecycle operation. */
export interface AgentTeamMemberResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly status: AgentTeamAgentMemberStatus
}

/** How a configuration edit's runtime effects landed: installed now, already in force, or saved but deferred to the next activation (with the reason). A failed apply is a rejection, never listed here. */
export type AgentTeamMemberEffect =
  | 'applied'
  | 'already-applied'
  | 'deferred:no-live-handle'
  | 'deferred:generation-changed'

/** Result of a configuration edit: lifecycle status plus its effect outcome. */
export interface AgentTeamUpdateMemberResult extends AgentTeamMemberResult {
  readonly effect: AgentTeamMemberEffect
}

/** Result of creating a Member: lifecycle status plus the participation set the Host seeded at creation. */
export interface AgentTeamAddMemberResult extends AgentTeamMemberResult {
  readonly workspaceIds: readonly WorkspaceId[]
  readonly sessions: readonly AgentTeamClientMemberSession[]
  readonly inheritedPrefix?: AgentTeamInheritedPrefix
}

export interface AgentTeamAddMemberFromProfileRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly handle: string
  readonly description: string
  readonly projectRefs: readonly AgentTeamProjectRef[]
  readonly profileRevisionId: AgentTeamProfileRevisionId
  /** The model this Member starts on; absent keeps today's rule and derives it from the revision. */
  readonly model?: AgentTeamAgentProfileModel
}

export type AgentTeamAddMemberFromProfileRejection =
  | 'unauthorized' | 'host-not-ready' | 'invalid-request'
  | 'revision-unavailable' | 'preset-unavailable'

export type AgentTeamAddMemberFromProfileResult =
  | { readonly kind: 'accepted'; readonly value: AgentTeamAddMemberResult }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamAddMemberFromProfileRejection }

/** Why the derived Session echo of an accepted model target is known to have failed. The target stays saved; the echo rebuilds from durable facts. */
export type AgentTeamMemberModelEchoFailure =
  /** The live Session refused or missed the echo write, so its effective selection does not reflect the accepted target. */
  | 'selection-echo-refused'

/** Derived echo of the accepted model target onto the Member's current Session binding. It always derives from the newest accepted target — a later acceptance retires every earlier echo state, and it is never a stored state machine. */
export type AgentTeamMemberModelEchoState =
  | { readonly kind: 'confirmed' }
  /** The echo is not knowable yet: no live Session binding, or none has reflected the target. It rebuilds from durable facts at activation. */
  | { readonly kind: 'pending' }
  | { readonly kind: 'failed'; readonly code: AgentTeamMemberModelEchoFailure; readonly detail?: string | undefined }

/** Why a Member's model application is paused awaiting explicit Human recovery. */
export type AgentTeamMemberModelApplicationPause =
  /** Safe route-migration preparation failed; the target stays saved. */
  | 'preparation-failed'
  /** The durable commit outcome could not be proven; fail closed until trusted state is re-established. */
  | 'commit-uncertain'

/** The durable stage a paused application reports: the ledger's closed stage set, plus the `ROUTE_ADMISSION_PAUSED` fallback — a value, never an inference from `detail`. */
export type AgentTeamMemberRoutePauseStage = AgentTeamRouteAdmissionPauseStage | 'ROUTE_ADMISSION_PAUSED'

/** Read-only projection of how a Member's accepted model target has been applied. Only a real ordinary request proves `applied`; an echo or a selection read never does. `preparing` and `paused` exist from the start but stay unreachable until safe admission lands. */
export type AgentTeamMemberModelApplicationState =
  | { readonly kind: 'idle' }
  /** The target is saved but no real ordinary request has used it yet. */
  | { readonly kind: 'pending' }
  | { readonly kind: 'preparing' }
  | { readonly kind: 'applied' }
  | {
      readonly kind: 'paused'
      readonly code: AgentTeamMemberModelApplicationPause
      readonly detail?: string | undefined
      /** What the original medium proved: `none` (nothing sent), `unknown`, or `unverified` (unread — never `none`). */
      readonly effectState?: 'unverified' | 'none' | 'unknown' | undefined
      readonly stage: AgentTeamMemberRoutePauseStage
    }

/** Read-only pre-check of one model route, for a Member that does not exist yet; `null` asks for the inherited default. */
export interface AgentTeamCheckMemberModelRouteRequest {
  readonly workspaceId: WorkspaceId
  readonly model: AgentTeamModelSelection | null
}

/** What the Host's route resolution proved: the resolved object, or the original failure text. */
export type AgentTeamCheckMemberModelRouteResult =
  | { readonly kind: 'available'; readonly route: AgentTeamModelSelection }
  | { readonly kind: 'unavailable'; readonly route: AgentTeamModelSelection | null; readonly detail: string }

/** Closed vocabulary of business rejections for a Member model target submission. Business rejections always ride the `rejected` result variant; branded errors carry transport-level failures only. */
export type AgentTeamMemberModelSubmitRejection =
  | 'unauthorized'
  | 'binding-unresolved'
  | 'host-not-ready'
  | 'member-not-enabled'
  | 'invalid-request'

/** Read one Member's model target projection at one Workspace: the Member-wide target and version, and the actuals that address's execution proves. */
export interface AgentTeamMemberModelTargetRequest {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

export interface AgentTeamMemberModelTargetResult {
  /** The accepted target, or `null` when the Member inherits the Host default. */
  readonly target: AgentTeamMemberModelIntent
  /** Monotonic version of the accepted target; 0 means none has been accepted yet. */
  readonly targetVersion: AgentTeamTargetVersion
  /** Echo onto the live selection of the execution in the requested Workspace; `pending` where none exists. */
  readonly echo: AgentTeamMemberModelEchoState
  /** How the target was applied at that address; see AgentTeamMemberModelApplicationState. */
  readonly application: AgentTeamMemberModelApplicationState
  /** Route of the last real ordinary request at that address, proven from its Session; `null` when none is provable. Never the selection read. */
  readonly lastActual: AgentTeamMemberModelRoute | null
}

/** Human intent to submit one Member's persistent model target through the narrow Team interface; it never carries handle or description overrides. Authorization rides the Member's durable workspace binding, so the request carries no workspace claim. */
export interface AgentTeamSubmitMemberModelTargetRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  /** The target, or `null` to clear the dedicated target and inherit the Host default. */
  readonly model: AgentTeamMemberModelIntent
  /** Target version the caller read; a mismatch rejects as `conflict` instead of overwriting a later target. */
  readonly expectedTargetVersion: AgentTeamTargetVersion
}

/** Outcome of one Member model target submission. Business rejections are the `rejected` variant, never a thrown branded error. */
export type AgentTeamSubmitMemberModelTargetResult =
  | {
      readonly kind: 'accepted'
      readonly target: AgentTeamMemberModelIntent
      readonly targetVersion: AgentTeamTargetVersion
      readonly receipt: AgentTeamReceiptRef
    }
  | {
      /** Same-value suppression: the intent equals the currently accepted target; nothing was resubmitted and no version moved. A success outcome for the Client. */
      readonly kind: 'unchanged'
      readonly target: AgentTeamMemberModelIntent
      readonly targetVersion: AgentTeamTargetVersion
    }
  | {
      /** The version fence failed, or the requestId was reused with a different intent: the current target was not overwritten. */
      readonly kind: 'conflict'
      readonly currentTarget: AgentTeamMemberModelIntent
      readonly currentTargetVersion: AgentTeamTargetVersion
    }
  | {
      readonly kind: 'rejected'
      readonly reason: AgentTeamMemberModelSubmitRejection
    }

export interface AgentTeamManagementGrantsRequest {
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamManagementGrantsResult {
  readonly grants: readonly AgentTeamManagementGrant[]
}

export type AgentTeamManagementRejection =
  | 'host-not-ready'
  | 'binding-unresolved'
  | 'unauthorized'
  | 'invalid-request'
  | 'member-not-enabled'
  | 'target-not-allowed'
  | 'field-not-allowed'
  | 'grant-unknown'

export interface AgentTeamGrantMemberManagementRequest {
  readonly requestId: AgentTeamRequestId
  readonly managerId: AgentTeamMemberId
  readonly updateTargets: readonly AgentTeamMemberId[]
  readonly updateFields: readonly AgentTeamManagementField[]
}

export type AgentTeamGrantMemberManagementResult =
  | { readonly kind: 'accepted'; readonly grant: AgentTeamManagementGrant; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly grant: AgentTeamManagementGrant }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamManagementRejection }

export interface AgentTeamRevokeMemberManagementRequest {
  readonly requestId: AgentTeamRequestId
  readonly grantRef: AgentTeamManagementGrantRef
}

export type AgentTeamRevokeMemberManagementResult =
  | { readonly kind: 'accepted'; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamManagementRejection }

export interface AgentTeamManageInspectRequest {
  readonly targetMemberId?: AgentTeamMemberId | undefined
}

export type AgentTeamManageInspectTarget =
  | {
      readonly kind: 'usable'
      readonly memberId: AgentTeamMemberId
      readonly handle: string
      readonly state: AgentTeamAgentMember['state']
      readonly updateFields: readonly AgentTeamManagementField[]
      readonly target: AgentTeamMemberModelIntent
      readonly targetVersion: AgentTeamTargetVersion
    }
  | {
      readonly kind: 'unavailable'
      readonly memberId: AgentTeamMemberId
      readonly handle: string
      readonly state: AgentTeamAgentMember['state']
    }

export interface AgentTeamManageInspectResult {
  readonly managerId: AgentTeamMemberId
  readonly grants: readonly AgentTeamManagementGrant[]
  readonly target?: AgentTeamManageInspectTarget | undefined
}

export interface AgentTeamManagedMemberUpdateRequest {
  readonly requestId: AgentTeamRequestId
  readonly targetMemberId: AgentTeamMemberId
  readonly expectedTargetVersion: AgentTeamTargetVersion
  readonly modelPatch: AgentTeamManagedModelPatch
}

export type AgentTeamManagedMemberUpdateRejection =
  | 'host-not-ready'
  | 'binding-unresolved'
  | 'member-not-enabled'
  | 'unauthorized'
  | 'target-not-allowed'
  | 'field-not-allowed'
  | 'invalid-request'
  | 'unsupported-configuration'

export type AgentTeamManagedMemberUpdateResult =
  | {
      readonly kind: 'accepted'
      readonly target: AgentTeamMemberModelIntent
      readonly targetVersion: AgentTeamTargetVersion
      readonly receipt: AgentTeamReceiptRef
    }
  | {
      readonly kind: 'unchanged'
      readonly target: AgentTeamMemberModelIntent
      readonly targetVersion: AgentTeamTargetVersion
    }
  | {
      readonly kind: 'conflict'
      readonly conflictKind: 'stale-target' | 'request-collision'
      readonly currentTarget: AgentTeamMemberModelIntent
      readonly currentTargetVersion: AgentTeamTargetVersion
    }
  | {
      readonly kind: 'rejected'
      readonly reason: AgentTeamManagedMemberUpdateRejection
      readonly detail?: string | undefined
    }

/** Operator intent to nudge one error-stopped Member into continuing its work. */
export interface AgentTeamRecoverMemberRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
}

/** Result of a recovery nudge; runtime-only steering, so there is no ledger receipt. */
export interface AgentTeamRecoverMemberResult {
  readonly status: AgentTeamAgentMemberStatus
}

/** Human intent to end one address's execution; the Member and every other address stay. */
export interface AgentTeamDiscardExecutionRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

/** Why a discard was refused: evidence for the record, never interface text. */
export type AgentTeamDiscardExecutionRejection = 'running' | 'not-in-recovery' | 'no-binding' | 'member-not-enabled'

export type AgentTeamDiscardExecutionResult =
  | { readonly kind: 'discarded'; readonly receipt: AgentTeamOperationReceipt; readonly status: AgentTeamAgentMemberStatus }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamDiscardExecutionRejection }

/** Human intent to give one address a fresh Session over an attempt whose outcome can never be proven; the successor is established first, so no generation runs with its block already gone. */
export interface AgentTeamAbandonMemberSessionRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

/** Why the fresh-session recovery was refused: evidence for the record, never interface text. */
export type AgentTeamAbandonMemberSessionRejection =
  /** A turn is still in flight here; this action never interrupts one. */
  | 'running'
  /** The address holds no live generation to abandon for. */
  | 'no-binding'
  /** The binding is suspended or retired: this action switches an active or a discarded one, never those. */
  | 'binding-unavailable'
  | 'member-not-enabled'
  /** The address is healthy and holds no attempt: a switch here would discard a Session nothing asked to replace. */
  | 'no-open-attempt'
  /** The old generation's pending input could not be discarded, so the switch was not started. */
  | 'pending-input-uncanceled'
  /** The successor Session could not be bound; the pause stands exactly as it did. */
  | 'restart-refused'

export type AgentTeamAbandonMemberSessionResult =
  /** The successor is bound and the attempt is abandoned: the address can take work again. */
  | {
    readonly kind: 'restarted'
    readonly receipt: AgentTeamOperationReceipt
    readonly status: AgentTeamAgentMemberStatus
    readonly droppedInputCount: number
  }
  /**
   * The switch has not finished: the successor is bound and the attempt not yet abandoned, or the
   * input already left and the record of it did not land. Either way the same request re-enters and
   * converges, and a refusal would claim a switch that never moved the address.
   */
  | { readonly kind: 'unresolved'; readonly status: AgentTeamAgentMemberStatus }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamAbandonMemberSessionRejection }

/** Human intent to remove one Agent Member from one Project. */
export interface AgentTeamRemoveProjectMemberRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
}

/** Result of Project-scoped member cleanup. */
export interface AgentTeamRemoveProjectMemberResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
  readonly releasedClaims: readonly AgentTeamClaim[]
  readonly removedAttention: readonly AgentTeamThreadAttentionKey[]
}

/** Human intent to join one Agent Member to one additional Workspace. */
export interface AgentTeamJoinWorkspaceRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamJoinWorkspaceResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

/** Human intent to withdraw one Agent Member from a non-default Workspace: participation ends, Workspace-scoped Claims release, and Attention/markers on its Threads clear. */
export interface AgentTeamLeaveWorkspaceRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamLeaveWorkspaceResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly releasedClaims: readonly AgentTeamClaim[]
  readonly removedAttention: readonly AgentTeamThreadAttentionKey[]
}

/** Human intent to add one Agent Member to one Project. */
export interface AgentTeamJoinProjectRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamJoinProjectResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
}

/** Upload one composer attachment into the Team attachment cache. */
export interface AgentTeamPutAttachmentRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly name: string
  readonly mediaType?: string | undefined
  readonly bytesBase64: string
}

export interface AgentTeamPutAttachmentResult {
  readonly attachmentId: AgentTeamAttachmentId
  /** Absolute path members read the bytes from; stable for the cache lifetime. */
  readonly path: string
  readonly name: string
  readonly byteSize: number
  readonly mediaType: string
}

/** Read one uploaded attachment back for client-side display. */
export interface AgentTeamGetAttachmentRequest {
  readonly attachmentId: AgentTeamAttachmentId
}

export interface AgentTeamGetAttachmentResult {
  readonly name: string
  readonly mediaType: string
  readonly byteSize: number
  readonly bytesBase64: string
}

/** Human profile read: name + avatar reference + version footnote facts. */
export interface AgentTeamHumanProfileRequest {
}

export interface AgentTeamHumanProfileResult {
  readonly name: string
  readonly avatarRef?: string | undefined
  /** Bundle version shown in the settings footnote. */
  readonly version: string
  /** Repository home the footnote links to. */
  readonly repoUrl: string
  /** A newer published release, when known. Best-effort and cached Host-side (npm `latest`, 12 h TTL, silent on failure); absent until a background refresh observes one. */
  readonly latestVersion?: string | undefined
}

/** Local environment read: how the running DSH compares to the declared support line. */
export interface AgentTeamEnvironmentRequest {
}

/** `undetermined` answers every fact this Host cannot establish (unreadable runtime version, unstated support range) and is never a guessed verdict; the two causes are indistinguishable to the reader and recorded only in `reason`. */
export type AgentTeamEnvironmentVerdict = 'ok' | 'out-of-range' | 'undetermined'

/** Declared DSH support line, stated in words by the page rather than as a range string. */
export interface AgentTeamEnvironmentSupportRange {
  /** Lower bound of the declared range, which is also the certified baseline. */
  readonly lower: string
  /** Exclusive upper bound of the declared range. */
  readonly upper: string
}

export interface AgentTeamEnvironmentResult {
  readonly verdict: AgentTeamEnvironmentVerdict
  /** Host-side diagnostic behind an `undetermined` verdict; not rendered as user copy. */
  readonly reason?: string | undefined
  readonly bundleVersion?: string | undefined
  /** The running DSH version the page states it is running; distinct from `certifiedDshVersion`, the line this bundle declares. */
  readonly dshVersion?: string | undefined
  /** Lower bound of the declared range: the certified, actually-tested DSH line. */
  readonly certifiedDshVersion?: string | undefined
  readonly supportRange?: AgentTeamEnvironmentSupportRange | undefined
}

/** Human profile write: each Client-supplied field is optional and independent. */
export interface AgentTeamSetHumanProfileRequest {
  /** New display name; omitted keeps the current one. */
  readonly name?: string | undefined
  readonly avatarRef?: string | null | undefined
}

/** Resolved Human profile after a write; the same two fields the read returns. */
export interface AgentTeamSetHumanProfileResult {
  readonly name: string
  readonly avatarRef?: string | undefined
}

/** Upload one human avatar image into the persistent avatar store. */
export interface AgentTeamPutHumanAvatarRequest {
  readonly name: string
  readonly mediaType?: string | undefined
  readonly bytesBase64: string
}

export interface AgentTeamPutHumanAvatarResult {
  readonly avatarRef: string
  /** Absolute path members read the bytes from; stable until removed. */
  readonly path: string
  readonly name: string
  readonly byteSize: number
  readonly mediaType: string
}

/** Read one human avatar back for client-side display. */
export interface AgentTeamGetHumanAvatarRequest {
  readonly avatarRef: string
}

export interface AgentTeamGetHumanAvatarResult {
  readonly name: string
  readonly mediaType: string
  readonly byteSize: number
  readonly bytesBase64: string
}

/** Remove one human avatar entry; the profile falls back to hue/initial. */
export interface AgentTeamRemoveHumanAvatarRequest {
  readonly avatarRef: string
}

export interface AgentTeamRemoveHumanAvatarResult {
  readonly removed: boolean
}

/** Intent to append one public Message to an existing Thread. */
export interface AgentTeamReplyRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  readonly body: string
  readonly baseRevision: number
  /** The Message this reply answers. The Host refuses an unknown ref or one from another Thread; the parent's author is delivered to, so answering a Member reaches them. */
  readonly replyToMessageRef?: AgentTeamMessageRef
  /** Agent-supplied absolute file paths, resolved like startThread's. */
  readonly attachmentPaths?: readonly string[] | undefined
  /** Attachment cache IDs from the Human picker, resolved like startThread's. */
  readonly attachments?: readonly AgentTeamAttachmentId[] | undefined
}

/** Existing unread work must be read before this Thread mutation can proceed. */
export interface AgentTeamUnreadRequired {
  readonly kind: 'unread_required'
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly revision: number
  readonly unreadCount: number
  readonly directCount: number
  readonly facts?: readonly AgentTeamThreadReadFact[]
}

/** A public Thread mutation used an obsolete optimistic-concurrency revision. */
export interface AgentTeamStaleRevision {
  readonly kind: 'stale_revision'
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly expectedRevision: number
  readonly revision: number
  /** How the writer's token relates to this Thread's revisions; absent for a token the Thread really reached (a plain race). `unknown` is a token from before the Thread's first fact (possibly read too early); `unrecognized` is one the Thread's revisions skipped, copied from another Thread or invented. */
  readonly staleTokenKind?: 'unknown' | 'unrecognized'
  /** The facts committed inside `(expectedRevision, revision]`, in the shape of a Thread read's facts; absent when the increment carries nothing renderable. */
  readonly facts?: readonly AgentTeamThreadReadFact[]
}

/** An Agent tried to address an Agent who is not already following. */
export interface AgentTeamMemberNotFollowing {
  readonly kind: 'member_not_following'
  readonly memberIds: readonly AgentTeamMemberId[]
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef?: AgentTeamThreadRef
  readonly revision?: number
}

export interface AgentTeamStartThreadResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly message: AgentTeamMessage
  readonly task?: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly attention: readonly AgentTeamThreadAttention[]
  readonly directMarkers: readonly AgentTeamDirectMarker[]
  readonly whiteboard?: AgentTeamTaskWhiteboard
}

/** Which Thread a Main stream card stands for, and the current state it shows. A card is a projection of its Thread, never a stored fact: it changes as the Thread does. */
export interface AgentTeamMainThreadCard {
  readonly threadRef: AgentTeamThreadRef
  readonly anchor: {
    readonly messageRef: AgentTeamMessageRef
    readonly sender: AgentTeamMemberId
    /** Bounded opening line of the anchor Message. */
    readonly preview: string
    readonly sequence: number
    readonly occurredAt: string
  }
  /** Present when the Thread is a Task: the card shows its current status, resolution and live Claim owners instead of a discussion summary. */
  readonly task?: {
    readonly taskRef: AgentTeamTaskRef
    readonly taskNumber: number
    readonly status: AgentTeamTask['status']
    readonly resolution: AgentTeamTask['resolution']
    readonly accountable: AgentTeamMemberId
    readonly liveClaimOwners: readonly AgentTeamInboxActor[]
  }
  /** Messages after the anchor. */
  readonly replyCount: number
  /** Members who wrote in the Thread, in order of their first Message. */
  readonly participants: readonly AgentTeamInboxActor[]
  readonly newestSequence: number
  readonly newestOccurredAt: string
  readonly newestActor: AgentTeamInboxActor
}

interface AgentTeamMainTimelineBase {
  /** Position in the ledger; a card sits where its Thread's anchor was written. */
  readonly sequence: number
  readonly occurredAt: string
  /** Unread for the reader: ordinary unread (owners only) or carrying one of the reader's Main stream markers. Task cards are never unread. */
  readonly unread: boolean
  /** Carries one of the reader's Main stream markers. */
  readonly direct: boolean
}

/** One entry of a Project's Main stream, in ledger order. */
export type AgentTeamMainTimelineEntry =
  | (AgentTeamMainTimelineBase & {
    readonly kind: 'message'
    readonly message: AgentTeamMainMessage
    /** Members this Message mentions or answers; each holds a Main stream marker. */
    readonly mentions: readonly AgentTeamMemberId[]
    readonly replyTo?: AgentTeamMessageReplyContext | undefined
  })
  | (AgentTeamMainTimelineBase & { readonly kind: 'activity'; readonly activity: AgentTeamMainActivity })
  | (AgentTeamMainTimelineBase & { readonly kind: 'thread-card'; readonly card: AgentTeamMainThreadCard })

/** The reader's own Main stream standing in one Project. */
export interface AgentTeamMainStreamStanding {
  /** Whether this reader's own Attention covers the Main stream; without it the ordinary updates never reach them. */
  readonly following: boolean
  /** Newest sequence the Main stream holds (0 when empty): what a read can pass as `readThroughSequence`. */
  readonly head: number
  readonly unreadCount: number
  readonly directCount: number
  readonly markers: readonly AgentTeamMainMarker[]
}

/** Intent to post one Main stream Message. */
export interface AgentTeamPostMainMessageRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly body: string
  /** The Main stream Message this answers; its author is delivered to. */
  readonly replyToMessageRef?: AgentTeamMessageRef
  readonly attachments?: readonly AgentTeamAttachmentId[] | undefined
  readonly attachmentPaths?: readonly string[] | undefined
}

export interface AgentTeamPostMainMessageCommittedResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly message: AgentTeamMainMessage
  readonly markers: readonly AgentTeamMainMarker[]
}

/** The writer has unread Main stream entries or markers and must read them before posting. */
export interface AgentTeamMainUnreadRequired {
  readonly kind: 'main_unread_required'
  readonly projectRef: AgentTeamProjectRef
  readonly unreadCount: number
  readonly directCount: number
  readonly head: number
  readonly entries: readonly AgentTeamMainTimelineEntry[]
}

export type AgentTeamPostMainMessageResult = AgentTeamPostMainMessageCommittedResult | AgentTeamMainUnreadRequired

/** Atomically acknowledge the Main stream up to one sequence. Without `readThroughSequence` the read reaches the current head. */
export interface AgentTeamMainStreamReadRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly readThroughSequence?: number
}

export interface AgentTeamMainStreamReadResult {
  /** Receipt of the durable read this response committed; absent when nothing was left to acknowledge, since no operation was appended. */
  readonly receipt?: AgentTeamOperationReceipt
  readonly projectRef: AgentTeamProjectRef
  readonly readThroughSequence: number
  /** The newest entries (plus any entry carrying a marker this read consumed), oldest first, flagged as the reader saw them before this read. */
  readonly entries: readonly AgentTeamMainTimelineEntry[]
  readonly consumedMarkers: readonly AgentTeamMainMarker[]
  /** Standing after this read. */
  readonly standing: AgentTeamMainStreamStanding
}

/** Non-mutating Main stream page. */
export interface AgentTeamMainStreamHistoryRequest {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  /** Page entries older than this sequence (exclusive); default the newest page. */
  readonly beforeSequence?: number
  /** Entries per page: an integer from 1 to 100, default 20. */
  readonly limit?: number
}

export interface AgentTeamMainStreamHistory {
  readonly projectRef: AgentTeamProjectRef
  readonly entries: readonly AgentTeamMainTimelineEntry[]
  readonly cursor: number
  readonly hasMore: boolean
  readonly standing: AgentTeamMainStreamStanding
}

/** Host-signed opaque token naming one fixed-order Latest Threads snapshot; only the Host issues and validates it, and it is not a Team ref. */
export type AgentTeamLatestSnapshot = Branded<'AgentTeamLatestSnapshot'>

/** Host-signed opaque continuation token bound to one Latest Threads snapshot and page position; only the Host issues and validates it, and it is not a Team ref. */
export type AgentTeamLatestCursor = Branded<'AgentTeamLatestCursor'>

/** One Latest Threads navigation row: the Thread's current Main card plus the Message that orders it. */
export interface AgentTeamLatestThreadItem {
  readonly card: AgentTeamMainThreadCard
  /** The Thread's last committed Message (anchor or reply), not its last Activity; its `occurredAt` is the row's display time. */
  readonly latestMessage: {
    readonly messageRef: AgentTeamMessageRef
    readonly sequence: number
    readonly occurredAt: string
  }
}

/** Read one page of a Project's Latest Threads navigation; without `cursor` the Host opens a new snapshot and returns its first page. */
export interface AgentTeamProjectLatestThreadsRequest {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  /** Continuation inside one snapshot; a stale or foreign token is refused instead of silently reopening a snapshot. */
  readonly cursor?: AgentTeamLatestCursor
  /** Rows per page: an integer from 1 to 100, default 20. */
  readonly limit?: number
}

export interface AgentTeamProjectLatestThreadsResult {
  readonly projectRef: AgentTeamProjectRef
  readonly snapshot: AgentTeamLatestSnapshot
  readonly items: readonly AgentTeamLatestThreadItem[]
  readonly nextCursor: AgentTeamLatestCursor | null
  readonly hasMore: boolean
  /** Ledger sequence the fixed-order snapshot was evaluated through; the update counter counts Messages committed after it. */
  readonly evaluatedThroughSequence: number
}

/** Re-check one Latest Threads snapshot: which known Threads still belong, and how many distinct visible Threads gained Messages since it. */
export interface AgentTeamProjectLatestThreadsStateRequest {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly snapshot: AgentTeamLatestSnapshot
  /** Threads the caller already shows, re-checked against current visibility; at most 100 per call, batched by the caller. */
  readonly knownThreadRefs: readonly AgentTeamThreadRef[]
}

export interface AgentTeamProjectLatestThreadsStateResult {
  readonly projectRef: AgentTeamProjectRef
  readonly snapshot: AgentTeamLatestSnapshot
  readonly evaluatedThroughSequence: number
  /** Distinct currently visible Threads with a Message committed after the snapshot; one Thread's several replies count once. */
  readonly newThreadCount: number
  /** Current rows for exactly the requested refs, in request order; the caller overlays them without reordering its list. */
  readonly retainedItems: readonly AgentTeamLatestThreadItem[]
  /** Requested refs the Host no longer returns as visible: revoked, archived, or never part of this snapshot. */
  readonly removedThreadRefs: readonly AgentTeamThreadRef[]
}

/** One Project Thread's Latest Threads material: the snapshot-boundary Message selection plus current state, for the query module to order and page. */
export interface AgentTeamLatestThreadMaterial {
  readonly threadRef: AgentTeamThreadRef
  /** Sequence of the Thread's Main stream anchor source; the snapshot boundary bounds candidacy with it. */
  readonly anchorSequence: number
  /** The Thread's last committed Message (anchor or reply) at or before the requested boundary; absent when it had none. */
  readonly latestMessage?: { readonly messageRef: AgentTeamMessageRef; readonly sequence: number; readonly occurredAt: string }
  /** The Thread's current Main card; built only while the Thread is visible. */
  readonly card?: AgentTeamMainThreadCard
  /** Whether the Thread is visible to the caller now; candidacy is bounded by the snapshot boundary, visibility is not. */
  readonly visible: boolean
}

/** Intent to start one discussion or Task Thread; Project owners only. */
export interface AgentTeamStartThreadRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly kind: 'discussion' | 'task'
  readonly body: string
  /** Task goal and gates, committed with the Task; an Agent must carry both, and the Human carries neither. */
  readonly goal?: string | undefined
  readonly gates?: readonly string[] | undefined
  readonly sourceThreadRefs?: readonly AgentTeamThreadRef[]
  /** Task accountable; absent means the Agent owner creator, or Human for a Human creator. */
  readonly accountable?: AgentTeamMemberId
  readonly attachments?: readonly AgentTeamAttachmentId[] | undefined
  readonly attachmentPaths?: readonly string[] | undefined
}


export interface AgentTeamReplyCommittedResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly message: AgentTeamMessage
  readonly task?: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly attention: readonly AgentTeamThreadAttention[]
  readonly directMarkers: readonly AgentTeamDirectMarker[]
  readonly undeliveredMentions?: readonly AgentTeamMemberId[]
}

export type AgentTeamReplyResult =
  | AgentTeamReplyCommittedResult
  | AgentTeamUnreadRequired
  | AgentTeamStaleRevision
  | AgentTeamMemberNotFollowing

/** Human or accountable Task resolution intent. */
export interface AgentTeamTaskRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly action: 'accept' | 'close' | 'reopen'
  readonly baseRevision: number
}

export interface AgentTeamTaskCommittedResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly activity: AgentTeamTaskActivity
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly claims: readonly AgentTeamClaim[]
}

export type AgentTeamTaskResult =
  | AgentTeamTaskCommittedResult
  | AgentTeamUnreadRequired
  | AgentTeamStaleRevision

export interface AgentTeamWriteTaskWhiteboardRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly baseRevision: number
  readonly write: AgentTeamWhiteboardWrite
}

export interface AgentTeamAppendTaskAttemptRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly baseRevision: number
  readonly text: string
}

export type AgentTeamWhiteboardRejection = 'whiteboard-writer' | 'whiteboard-timing' | 'whiteboard-shape' | 'whiteboard-version'

export type AgentTeamWriteTaskWhiteboardResult =
  | {
      readonly kind: 'committed'
      readonly receipt: AgentTeamOperationReceipt
      readonly whiteboard: AgentTeamTaskWhiteboard
      readonly thread: AgentTeamThread
    }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamWhiteboardRejection }
  | AgentTeamUnreadRequired
  | AgentTeamStaleRevision

/** Human or current-accountable Task responsibility transfer. */
export interface AgentTeamTransferTaskRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly target: AgentTeamMemberId
  readonly baseRevision: number
}

export interface AgentTeamTransferTaskCommittedResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly activity: AgentTeamTaskActivity
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
}

export type AgentTeamTransferTaskResult = AgentTeamTransferTaskCommittedResult | AgentTeamUnreadRequired | AgentTeamStaleRevision

/** Human intent to attach a real Task overlay to a taskless Thread. */
export interface AgentTeamPromoteThreadRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef: AgentTeamThreadRef
  readonly baseRevision: number
  readonly goal?: string | undefined
  readonly gates?: readonly string[] | undefined
  /** Task accountable; absent means the Agent owner promoter, or Human for a Human promoter. */
  readonly accountable?: AgentTeamMemberId
}

export interface AgentTeamPromoteThreadCommittedResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly activity: AgentTeamTaskActivity
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly whiteboard?: AgentTeamTaskWhiteboard
}

export type AgentTeamPromoteThreadResult =
  | AgentTeamPromoteThreadCommittedResult
  | AgentTeamUnreadRequired
  | AgentTeamStaleRevision

/** Human intent to permanently remove one Agent Member. */
export interface AgentTeamRemoveMemberRequest {
  readonly requestId: AgentTeamRequestId
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamRemoveMemberResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly member: AgentTeamAgentMember
  readonly releasedClaims: readonly AgentTeamClaim[]
  readonly removedAttention: readonly AgentTeamThreadAttentionKey[]
}

/** Personal Thread Attention mutation; it is exempt from public mutation fences. */
export interface AgentTeamThreadAttentionRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  /** Addresses one Project's Main stream instead of a Thread: give this or threadRef, never both. */
  readonly projectRef?: AgentTeamProjectRef
  readonly action: 'follow' | 'unfollow'
}

/** Agent-only direct message to one enabled Agent Member in the same Workspace. Pure injection: the ledger records the send and the recipient's live session receives the body as a relay-form user message. */
export interface AgentTeamDmRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly recipientMemberId: AgentTeamMemberId
  readonly body: string
}

export interface AgentTeamDmResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly recipient: AgentTeamAgentMember
}

export interface AgentTeamThreadAttentionResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly task?: AgentTeamTask
  readonly thread: AgentTeamThread
  /** Present after follow, absent after unfollow. */
  readonly attention?: AgentTeamThreadAttention
}

export interface AgentTeamThreadAttentionStatus {
  readonly task?: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly attention?: AgentTeamThreadAttention
}

/** Following or unfollowing one Project's Main stream answers with the Project and the row now standing. */
export interface AgentTeamMainAttentionResult {
  readonly receipt: AgentTeamOperationReceipt
  readonly project: AgentTeamProject
  /** Present after follow, absent after unfollow. */
  readonly attention?: AgentTeamMainAttention
}

/** One Member's Main stream Attention standing on one Project, as a status query answers it. */
export interface AgentTeamMainAttentionStatus {
  readonly project: AgentTeamProject
  readonly attention?: AgentTeamMainAttention
}

/** Direction Claim mutation. `baseRevision` fences every non-list public mutation. */
export interface AgentTeamClaimRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly taskRef: AgentTeamTaskRef
  readonly action: 'claim' | 'done' | 'release'
  readonly baseRevision: number
  readonly direction?: string
  readonly claimRef?: AgentTeamClaimRef
}

export interface AgentTeamClaimCommittedResult {
  readonly kind: 'committed'
  readonly receipt: AgentTeamOperationReceipt
  readonly activity: AgentTeamClaimActivity
  readonly claim: AgentTeamClaim
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly attention?: AgentTeamThreadAttention
}

export type AgentTeamClaimResult =
  | AgentTeamClaimCommittedResult
  | AgentTeamUnreadRequired
  | AgentTeamStaleRevision

export interface AgentTeamClaimList {
  readonly task: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly claims: readonly AgentTeamClaim[]
}

/** Read-only, personal Workspace Inbox projection. */
export interface AgentTeamInboxRequest {
  readonly workspaceId: WorkspaceId
  /** Unread Threads to return: an integer from 1 to 100, default 50. */
  readonly limit?: number
}

/** One person as an Inbox row draws them: the Member id carries the identity hue, the handle the initial; a row names who moved a Thread without a per-row Member view. */
export interface AgentTeamInboxActor {
  readonly memberId: AgentTeamMemberId
  /** Public handle, or the raw Member id when the roster no longer names them. */
  readonly name: string
  /** Agent lifecycle for accountable-owner display; absent for the Human and ordinary message actors. */
  readonly state?: AgentTeamAgentMember['state']
}

/** One unread private Task reminder; never part of the public Thread history. */
export interface AgentTeamInboxReminder {
  readonly taskRef: AgentTeamTaskRef
  readonly kind: 'review-backlog' | 'stalled'
  readonly recipient: AgentTeamMemberId
  readonly baselineSequence: number
  readonly sequence: number
  readonly occurredAt: string
}

/** One Thread summary containing no Message bodies. */
export interface AgentTeamInboxItem {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  /** The owning Project's display name, so a row renders without a per-row Project view. */
  readonly projectName?: string
  readonly task?: AgentTeamTask
  /** The Task's ordinal inside its home Project; absent on taskless Threads. */
  readonly taskNumber?: number
  readonly thread: AgentTeamThread
  readonly unreadCount: number
  /** How many of them name this reader; always zero on the 「最近活跃」 slice. */
  readonly directCount: number
  readonly previewText?: string
  readonly newestSequence: number
  /** Instant of the newest unread fact — on the 「最近活跃」 slice, of the newest fact. */
  readonly newestOccurredAt: string
  readonly newestActor: AgentTeamInboxActor
  /** Owners of the Task's live Claims, in claim order, deduped. */
  readonly liveClaimOwners: readonly AgentTeamInboxActor[]
  readonly reminders: readonly AgentTeamInboxReminder[]
  readonly attention?: AgentTeamThreadAttention
}

/** One Project's Main stream while it holds unread for the reader: owners count ordinary unread, every reader counts their Main stream markers. */
export interface AgentTeamMainInboxItem {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly projectName: string
  readonly unreadCount: number
  /** How many of them carry one of the reader's Main stream markers (a mention, a reply to the reader, an ownership change). */
  readonly directCount: number
  readonly previewText?: string
  readonly newestSequence: number
  readonly newestOccurredAt: string
  readonly newestActor: AgentTeamInboxActor
}

/**
 * One row of a Member's isolated control listing: the smallest address a reader
 * needs to route a receipt back to its source, plus whether that source is
 * reachable right now. It carries no discussion content — only the fact.
 */
export interface AgentTeamControlItem {
  /** The original Activity when the fact has one; otherwise the operation that committed it. */
  readonly activityRef?: AgentTeamActivityRef
  readonly operationId: AgentTeamOperationId
  readonly sequence: number
  readonly occurredAt: string
  readonly kind: AgentTeamControlKind
  readonly role: AgentTeamControlRole
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  readonly claimRefs: readonly AgentTeamClaimRef[]
  /** Whether the source can still be opened through an ordinary read; a fact that cannot is discoverable here and only here. */
  readonly reachable: boolean
}

/**
 * The isolated control listing: a Member's receipts, independent of the ordinary
 * Inbox page. It answers with its own bounded rows, its own whole count and its
 * own continuation entry, so a full ordinary page never hides a control fact and
 * a source the reader has lost access to is still discoverable.
 */
export interface AgentTeamControlInbox {
  /** Every live receipt this reader holds in the matched sources. */
  readonly controlCount: number
  /** The newest rows, at most the requested limit. */
  readonly items: readonly AgentTeamControlItem[]
  readonly hasMore: boolean
  /** Sequence and original fact identity of the last row, for continuing past this page. */
  readonly continueAfter?: {
    readonly sequence: number
    readonly activityRef?: AgentTeamActivityRef
    readonly operationId: AgentTeamOperationId
  }
}

export interface AgentTeamControlInboxRequest {
  /** Receipts to return: an integer from 1 to 100, default 50. */
  readonly limit?: number
  /**
   * Match one exact Workspace id, or a unique prefix of at least six hex
   * characters, against this reader's own receipts only. Absent means every
   * source this reader holds a receipt in, including archived and departed ones.
   */
  readonly controlSourceWorkspace?: string
}

/**
 * Address of one narrow control read. Exactly one of the two identity forms is
 * given: an Activity names one event, an operation names this reader's own
 * atomic group of facts from that operation. Neither is a Workspace
 * authorization scope.
 */
export interface AgentTeamControlReadRequest {
  readonly requestId: AgentTeamRequestId
  readonly activityRef?: AgentTeamActivityRef | undefined
  readonly operationId?: AgentTeamOperationId | undefined
  /**
   * One of this reader's own receipt sources, as an exact Workspace id or a
   * unique prefix of at least six hex characters. It only disambiguates which of
   * the reader's own sources is meant — never an authorization scope — so a
   * source the reader has lost access to stays addressable.
   */
  readonly controlSourceWorkspace?: string
}

/**
 * What one narrow control read answers with: this reader's own minimal
 * immutable events, the source address that routes them back, and today's
 * access statement. It carries no discussion, no other Member's history, no
 * attachment, no internal path and no write token, and confirming it restores
 * no access.
 */
export interface AgentTeamControlReadResult {
  /** Receipt of the durable read this response committed; absent when nothing was confirmed. */
  readonly receipt?: AgentTeamOperationReceipt
  /** This reader's own events, in the operation's original order. */
  readonly facts: readonly AgentTeamControlFact[]
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  /** Absent for a fact that lives in the Project's Main stream rather than in a Thread. */
  readonly threadRef?: AgentTeamThreadRef | undefined
  readonly taskRef?: AgentTeamTaskRef | undefined
  /** Whether the source can still be opened through an ordinary read, derived now and never stored. */
  readonly reachable: boolean
  /** Today's access statement for the source, in the words the read renders. */
  readonly access: string
}

export interface AgentTeamInbox {
  readonly humanMemberId: AgentTeamMemberId
  readonly items: readonly AgentTeamInboxItem[]
  readonly hasMore: boolean
  /** Every live control receipt this reader holds in the requested Workspaces. A receipt is counted once however many roles named the reader, and it is never a second unread fact when its Activity is already in the ordinary queue. */
  readonly controlCount: number
  /** Every Project whose Main stream holds unread for the reader, direct first, then newest first; never paged. */
  readonly main: readonly AgentTeamMainInboxItem[]
  /** Human readers only: the 「最近活跃」 slice, Threads this reader took part in, newest activity first, at most ten, excluding Threads the unread queue carries. Agent readers get an empty slice, so the model-facing Inbox stays exactly the unread queue. */
  readonly recent: readonly AgentTeamInboxItem[]
  /** Thread and Main stream unread together. */
  readonly totalUnreadCount: number
  readonly totalDirectCount: number
}

/** Request to atomically receive and acknowledge one contiguous Thread batch. */
export interface AgentTeamThreadReadRequest {
  readonly requestId: AgentTeamRequestId
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
}

export interface AgentTeamThreadReadResult {
  /** Receipt of the durable read this response committed; absent when the read made no progress (watermark did not move), since no operation was appended. */
  readonly receipt?: AgentTeamOperationReceipt
  readonly task?: AgentTeamTask
  readonly whiteboard?: AgentTeamTaskWhiteboard
  readonly thread: AgentTeamThread
  readonly claims: readonly AgentTeamClaim[]
  /** The same Message, with what it answers attached when it is a reply. */
  readonly anchor: AgentTeamMessage & { readonly replyTo?: AgentTeamMessageReplyContext | undefined }
  readonly anchorMentions: readonly AgentTeamMemberId[]
  readonly facts: readonly AgentTeamThreadReadFact[]
  readonly readThroughSequence: number
  /** Number of unread facts left after this bounded read. */
  readonly remainingUnreadCount: number
  readonly earlierFactCount?: number
  readonly attention?: AgentTeamThreadAttention
  readonly consumedDirectMarkers: readonly AgentTeamDirectMarker[]
  readonly reminders: readonly AgentTeamInboxReminder[]
}

/** Non-mutating Thread history request. */
export interface AgentTeamThreadHistoryRequest {
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  readonly beforeSequence?: number
  readonly limit?: number
}

/**
 * A Task derived from this discussion, projected as a card at its creation point. Not a fact: it changes as the
 * Task does and never counts as unread.
 *
 * The card carries the Main stream's own `AgentTeamMainThreadCard` for the Task's Thread, so a discussion face and the
 * Main stream that would have shown this Task hold the same projection: status, live Claim owners, reply count and
 * newest instant cannot disagree between them.
 */
export interface AgentTeamThreadTaskCard {
  /** At whose sequence the card sits in the source discussion: the Task's own anchor Message. */
  readonly sequence: number
  /** A derived card exists only for a Task, so the Main stream card's `task` facet is always present here. */
  readonly card: AgentTeamMainThreadCard & { readonly task: NonNullable<AgentTeamMainThreadCard['task']> }
}

export interface AgentTeamThreadHistory {
  readonly task?: AgentTeamTask
  readonly thread: AgentTeamThread
  /** The same Message, with what it answers attached when it is a reply. */
  readonly anchor: AgentTeamMessage & { readonly replyTo?: AgentTeamMessageReplyContext | undefined }
  /** Structured Member refs of the anchor Message, from its originating send operation. */
  readonly anchorMentions: readonly AgentTeamMemberId[]
  readonly claims: readonly AgentTeamClaim[]
  readonly facts: readonly AgentTeamThreadFact[]
  /** Tasks whose immutable `sourceThreadRefs` name this discussion; absent for a Task Thread, which has no cards of its own. */
  readonly taskCards?: readonly AgentTeamThreadTaskCard[]
  readonly cursor: number
  readonly hasMore: boolean
}

/** Human-only observation of a durable personal Attention change. */
export interface AgentTeamThreadAttentionObservation {
  readonly sequence: number
  readonly threadRef: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  readonly memberId: AgentTeamMemberId
  readonly action: 'follow' | 'unfollow'
}

export interface AgentTeamThreadObservationsRequest {
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef
  readonly taskRef?: AgentTeamTaskRef
  readonly limit?: number
}

export interface AgentTeamThreadObservations {
  /** The newest observations up to `limit` (default 50, at most 100); `hasMore` says whether older ones exist. */
  readonly items: readonly AgentTeamThreadAttentionObservation[]
  /** Members whose Attention currently follows the Thread — the state the replayed observations lead to. */
  readonly followers: readonly AgentTeamMemberId[]
  /** Older observations than `items` exist. The follower set is always complete. */
  readonly hasMore: boolean
}

/** One bounded Workspace view item. */
export interface AgentTeamViewItem {
  readonly message: AgentTeamMessage
  /** Structured Member refs of this Message, from its originating send operation. */
  readonly mentions: readonly AgentTeamMemberId[]
  readonly task?: AgentTeamTask
  readonly thread: AgentTeamThread
  readonly taskNumber?: number
  /** Owners of this item's Task's live Claims, in claim order, deduped (the Inbox row's rule), resolved here because a feed entry draws handles and has no Member view. Empty on a taskless, done, or closed item. */
  readonly liveClaimOwners: readonly AgentTeamInboxActor[]
  readonly messageCount: number
  /** Instant of the latest fact on this Thread (message or activity), projected from its committing operation. */
  readonly lastActivityAt: string
}

/** How the reader stands to one Task on the board. */
export type AgentTeamTaskRelation = 'accountable' | 'executor' | 'project-owner' | 'none'

/** One Task on the board: its current state, never a fact, so it is never unread. */
export interface AgentTeamTaskBoardItem {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly projectName: string
  readonly task: AgentTeamTask
  readonly taskNumber: number
  readonly threadRef: AgentTeamThreadRef
  /** The Thread's bounded opening line. */
  readonly subject: string
  /** Owners of the Task's live Claims, in claim order, deduped (the Inbox row's rule); empty once done or closed. */
  readonly liveClaimOwners: readonly AgentTeamInboxActor[]
  readonly lastActivitySequence: number
  readonly lastActivityAt: string
  /** The accountable owner resolved for display; the Human entry carries the configured handle. */
  readonly accountableOwner: AgentTeamInboxActor
  /** `executor` while the reader holds a live Claim, else `project-owner` for an owner of the Project. */
  readonly relation: AgentTeamTaskRelation
  /** The reader may accept this in_review Task and has not executed it. */
  readonly needsAcceptance: boolean
}

export interface AgentTeamTaskBoardRequest {
  readonly workspaceId: WorkspaceId
  readonly projectRef?: AgentTeamProjectRef
  /** Only Tasks the reader is accountable for or actively executes. */
  readonly mine?: boolean
  /** Per Project, how many finished (done or closed) Tasks to keep: 1–100, default `TASK_BOARD_FINISHED_PER_PROJECT`. */
  readonly finishedLimit?: number
}

/** The Task board of the Projects a reader can see; the Human Client and `team_task board` render this same projection. */
export interface AgentTeamTaskBoard {
  /** The reader the projection is relative to, so a card can say 「你负责」 the way the Inbox names its rows. */
  readonly humanMemberId: AgentTeamMemberId
  /** Every open Task (todo, in_progress, in_review), newest activity first. */
  readonly open: readonly AgentTeamTaskBoardItem[]
  /** Per Project, the newest finished (done or closed) Tasks, at most `finishedLimit` each (default `TASK_BOARD_FINISHED_PER_PROJECT`), newest activity first. */
  readonly finished: readonly AgentTeamTaskBoardItem[]
  /**
   * The Host cut at least one Project's finished column at `finishedLimit`, so older resolved Tasks exist beyond `finished`.
   * A page that merely happens to be full is not truncated; the reader can raise `finishedLimit` and ask again.
   */
  readonly finishedTruncated: boolean
}

export interface AgentTeamViewRequest {
  readonly workspaceId: WorkspaceId
  readonly projectRef?: AgentTeamProjectRef
  readonly threadRef?: AgentTeamThreadRef
  readonly limit?: number
  readonly cursor?: number
  /** Read facts after the cursor (Agent default) or the latest facts before it (Client history). */
  readonly direction?: 'after' | 'before'
  readonly topLevelOnly?: boolean
  /** Include public Claim and Task activities in the bounded stream (default true). */
  readonly includeActivities?: boolean
  readonly includeCatalog?: boolean
}

/** Bounded public collaboration facts plus a continuation sequence. */
export interface AgentTeamView {
  readonly humanMemberId: AgentTeamMemberId
  /** Every Workspace the viewing Member participates in — the address book for the optional `workspace` selector; `default` marks the Workspace its Session roots in. */
  readonly workspaces: readonly AgentTeamWorkspaceParticipation[]
  readonly projects: readonly AgentTeamProject[]
  readonly members: readonly AgentTeamProjectMembership[]
  /** Agent owners of the listed Projects. The Human owns every Project and is not listed. */
  readonly owners: readonly AgentTeamProjectMembership[]
  /** Validation rules version the ledger has adopted; Project owners exist from version 2. */
  readonly rulesVersion: number
  /** Catalog of the response's scope: visible Tasks, their Threads, ordinals, and Claims. With `includeCatalog` this is the whole request scope; otherwise only the Tasks and Threads the fact page and named Thread carry. */
  readonly tasks: readonly AgentTeamTask[]
  readonly threads: readonly AgentTeamThread[]
  readonly taskNumbers: readonly { readonly taskRef: AgentTeamTaskRef; readonly taskNumber: number }[]
  readonly items: readonly AgentTeamViewItem[]
  readonly claims: readonly AgentTeamClaim[]
  readonly activities: readonly AgentTeamActivity[]
  readonly cursor: number
  readonly hasMore: boolean
}

/** One Workspace a Member participates in, as exposed to the Member-facing view. */
export interface AgentTeamWorkspaceParticipation {
  readonly workspaceId: WorkspaceId
  /** Registry display title; absent when the Workspace is already gone from the registry (a dangling participation pending cleanup). */
  readonly title?: string | undefined
  readonly default: boolean
}

/** One projection slice a Client can wait on; events wake only matching waiters. */
export type AgentTeamChangeScope =
  | { readonly kind: 'workspace'; readonly workspaceId: WorkspaceId }
  | { readonly kind: 'project'; readonly projectRef: AgentTeamProjectRef }
  | { readonly kind: 'thread'; readonly threadRef: AgentTeamThreadRef }
  /** Presence-only lifecycle wake (Agent running/idle/failure) with no ledger commit: members/presence subscribers refresh, while workspace catalog and scope-less Inbox subscribers stay parked. */
  | { readonly kind: 'presence'; readonly workspaceId: WorkspaceId }
  | AgentTeamToolCatalogChangeScope

/** Subscribe to lightweight invalidations; each connection starts with a current baseline. */
export interface AgentTeamChangesRequest {
  /** Omit to observe every shared projection change. */
  readonly scope?: AgentTeamChangeScope
}

/** Invalidation, not a history record: intermediate versions may be coalesced. */
export interface AgentTeamChangesResult {
  /** Presence uses a process-local epoch; other scopes use the shared projection's ledger position. */
  readonly version: number
}

/** Human-facing summary of the current Team projection. */
export interface AgentTeamStatus {
  readonly initialized: true
  readonly sequence: number
  readonly operationCount: number
  readonly projectCount: number
  readonly agentMemberCount: number
  readonly humanMemberId: AgentTeamMemberId
  /** Validation rules version the ledger has adopted; Project owners exist from version 2. */
  readonly rulesVersion: number
}

export type AgentTeamAgentProfilesRequest = Record<string, never>

export interface AgentTeamAgentProfilesResult {
  readonly profiles: readonly AgentTeamAgentProfile[]
}

export interface AgentTeamAgentProfileRevisionsRequest {
  readonly profileId: AgentTeamProfileId
}

export type AgentTeamAgentProfileRevisionsResult =
  | { readonly kind: 'found'; readonly profile: AgentTeamAgentProfile; readonly revisions: readonly AgentTeamProfileRevision[] }
  | { readonly kind: 'rejected'; readonly reason: 'profile-unavailable' | 'invalid-request' }

export type AgentTeamMemberDesiredProfileSource = 'durable' | 'legacy-synthesis'

export interface AgentTeamMemberDesiredProfileRequest {
  readonly memberId: AgentTeamMemberId
}

export interface AgentTeamMemberDesiredProfileResult {
  readonly source: AgentTeamMemberDesiredProfileSource
  readonly revisionId: AgentTeamProfileRevisionId
  readonly version?: number
  readonly updatedAt?: string
}

export interface AgentTeamMemberAdoptedPersonaRequest {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
}

export type AgentTeamMemberAdoptedPersonaResult =
  | {
    readonly kind: 'found'
    readonly profileId: AgentTeamProfileId
    readonly profileName: string
    readonly revisionId: AgentTeamProfileRevisionId
    readonly version?: number
    readonly persona: string
  }
  | { readonly kind: 'unavailable' }

export interface AgentTeamMemberMemoryFileRequest {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly path: string
}

export type AgentTeamMemberMemoryFileRejection =
  | 'path'
  | 'directory'
  | 'symlink'
  | 'hard-link'
  | 'credential'
  | 'encoding'
  | 'missing'
  | 'unreadable'

export type AgentTeamMemberMemoryFileResult =
  | { readonly kind: 'found'; readonly text: string; readonly truncated: boolean; readonly byteSize: number }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberMemoryFileRejection }

export type AgentTeamSubmitMemberProfileWireResult =
  | { readonly kind: 'accepted'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly profile: AgentTeamAgentProfile; readonly revision: AgentTeamProfileRevision }
  | { readonly kind: 'conflict'; readonly profile: AgentTeamAgentProfile | null; readonly headVersion: number }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberProfileRejection }

export type AgentTeamSetMemberDesiredProfileWireResult =
  | { readonly kind: 'accepted'; readonly desired: AgentTeamMemberDesiredProfile; readonly receipt: AgentTeamOperationReceipt }
  | { readonly kind: 'unchanged'; readonly desired: AgentTeamMemberDesiredProfile }
  | { readonly kind: 'conflict'; readonly desired: AgentTeamMemberDesiredProfile | null }
  | { readonly kind: 'rejected'; readonly reason: AgentTeamMemberDesiredProfileRejection }

export interface AgentTeamMemberProfileActualRequest {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

/** Read one Member's private memory as a tree of names, kinds and sizes; content never leaves the Host. */
export interface AgentTeamMemberMemoryRequest {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
}

/**
 * One node of a Member's private memory. The variant carries the card's security reading in its shape:
 * `children` belongs to directories alone, a symlink publishes its recorded `target` and can hold no children,
 * and every `path` stays relative to the Member's own root.
 */
export type AgentTeamMemberMemoryNode =
  | {
    readonly name: string
    readonly path: string
    readonly kind: 'dir'
    readonly size: number
    readonly mtime: string
    readonly children: readonly AgentTeamMemberMemoryNode[]
  }
  | {
    readonly name: string
    readonly path: string
    readonly kind: 'file'
    readonly size: number
    readonly mtime: string
  }
  | {
    readonly name: string
    readonly path: string
    readonly kind: 'symlink'
    readonly size: number
    readonly mtime: string
    /** The recorded link target, unresolved: a link outside the Member's root is named, never followed. */
    readonly target: string
  }

/** One snapshot of a Member's private-memory tree; `truncated` says the node ceiling cut the listing short. */
export type AgentTeamMemberMemoryUnreadableKind = 'dir' | 'file' | 'symlink'

export type AgentTeamMemberMemoryUnreadableReason = 'permission' | 'not-found' | 'not-directory' | 'other'

export interface AgentTeamMemberMemoryUnreadable {
  /** Absolute-free path from the member root; `.` is the root itself. */
  readonly path: string
  readonly kind: AgentTeamMemberMemoryUnreadableKind
  readonly reason: AgentTeamMemberMemoryUnreadableReason
  /** The raw errno when the platform gave one; technical detail only, never the user-facing sentence. */
  readonly code?: string | undefined
}

export interface AgentTeamMemberMemoryTree {
  readonly memberId: AgentTeamMemberId
  readonly entries: readonly AgentTeamMemberMemoryNode[]
  readonly truncated: boolean
  /** What could not be read while listing: an absence here is never a way to say a folder is empty. */
  readonly unreadable: readonly AgentTeamMemberMemoryUnreadable[]
}

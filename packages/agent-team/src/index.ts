/**
 * Durable Agent Team Host capability.
 *
 * The Host owns the append-only collaboration ledger and all Member lifecycle
 * effects. Session history and browser state are projections, never Team facts.
 * @module @contexera/dsh-agent-team
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context, Service } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { installModelSelection, type Agent, type AgentHandle, type ModelSelectionRef } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ReasoningEffortId, type UserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { CompactionEngine } from '@deepseek-ai/dsh-compaction'
import type {} from '@deepseek-ai/dsh-app-boot'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import { buildForkSeed, Session, SessionId, SessionLogOffset, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-token-meter'
import type {} from '@deepseek-ai/dsh-tools'
import { MemberOptionalTools, type MemberToolExecutionOwner } from './member-optional-tools.ts'
import { synthesizeProfile } from './profile/profile-synthesis.ts'
import type {
  AgentTeamAgentProfileRevisionsRequest, AgentTeamAgentProfileRevisionsResult,
  AgentTeamAgentProfilesRequest, AgentTeamAgentProfilesResult,
  AgentTeamMemberAdoptedPersonaRequest, AgentTeamMemberAdoptedPersonaResult, AgentTeamMemberMemoryFileRequest,
  AgentTeamMemberMemoryFileResult, AgentTeamMemberDesiredProfileRequest, AgentTeamMemberDesiredProfileResult,
  AgentTeamSetMemberDesiredProfileWireResult, AgentTeamSubmitMemberProfileWireResult,
} from './types/requests-results.ts'
import type {
  AgentTeamSetMemberDesiredProfileRequest,
  AgentTeamSubmitAgentProfileRequest,
  AgentTeamSubmitAgentProfileResult,
  AgentTeamMemberProfileSubmission,
  AgentTeamSetMemberDesiredProfileResult,
  AgentTeamSubmitMemberProfileResult,
} from './types/profile.ts'
import { ExecutionModels, type ExecutionModelRefs } from './execution-models.ts'
import { inheritedPrefixOfSession } from './inherited-prefix.ts'
import type { AgentTeamInclusionManifest, AgentTeamInheritedPrefix, AgentTeamTaskContextResult } from './types/task-context.ts'
import { ProfileApplications, captureFrom, profileInstallerFrom, type AgentTeamProfileInstaller } from './profile/profile-application.ts'
import type { AgentTeamProfileExecutionCapture } from './types/profile-application.ts'
import { resolveEffectiveProfile } from './profile/effective-profile.ts'
import { installProfileApplication, installProfileDispatchCeiling, profileCeilingFacts } from './profile/profile-execution-wiring.ts'
import { AgentTeamLegacyProjector } from './binding/binding-ledger.ts'
import type { AgentTeamLedgerCall } from './ledger.ts'
import { observerFor } from './tool-source-observation.ts'
import { resolveAdoption, type AgentTeamAdoptionResolution } from './tool-adoption-resolver.ts'
import { PresetBaselineFacts, type AgentTeamPresetBaselineFacts } from './preset-baseline-facts.ts'
import { WorkspaceExecutionOwners, type WorkspaceExecutionKey } from './workspace-execution-owners.ts'
import { ExecutionDiagnostics, type ExecutionDiagnosticSlots } from './execution-diagnostics.ts'
import { projectWorkspaceExecution } from './workspace-execution-status.ts'
import { currentWorkspaceBindingFor as qualifyWorkspaceBinding } from './workspace-execution-qualification.ts'
import { HostMemoryDelegation, createHostMemoryQualification } from './memory-host/delegation.ts'
import { readMemberMemoryTree } from './member-memory-tree.ts'
import { readMemberMemoryFile } from './member-memory-file.ts'
import TeamMemoryPlugin from './memory/plugin/index.ts'
import type { TeamMemoryRequest, TeamMemoryResult } from './memory/plugin/interface.ts'
import type { SettingsPathOp } from '@deepseek-ai/dsh-settings'
import { DomainFacility, type Domain } from '@deepseek-ai/dsh-storage-domain'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { ATTACHMENT_MAX_BYTES, attachmentPayloadPath, attachmentsRoot, copyPathAttachment, pathAttachmentId, readAttachment, removeAttachment, sanitizeMediaType, sweepAttachmentCache, validatePathAttachment, writeRequestScopedAttachment } from './attachments.ts'
import { reportEnvironment } from './environment-check.ts'
import { HUMAN_PROFILE_DEFAULT_NAME, HUMAN_PROFILE_REPO_URL, HUMAN_PROFILE_VERSION, assertValidHumanName, normalizeHumanName, parseLegacyHumanProfile, parseRowHumanProfile, type LegacyHumanProfileFields } from './human-profile.ts'
import { TEAM_HOST_ROW_SETTINGS_SCHEMA, planHostRowWrite, type Config, type HostRowWrite } from './host-row-settings.ts'
import { HUMAN_PROFILE_SETTINGS_NAMESPACE, LEGACY_HUMAN_PROFILE_SETTINGS_NAMESPACE } from './human-settings.ts'
import { humanAvatarsRoot, readHumanAvatar, removeHumanAvatar, writeHumanAvatar } from './human-avatar.ts'
import { createHumanUpdateChecker } from './human-update-check.ts'
import { AgentTeamInvariantError } from './invariant.ts'
import { createCheckpointContinuationMessage } from './context-codec.ts'
import { TeamContextManagement, type TeamTransitionPlan } from './team-context-management.ts'
import { decideWakeRecycle, type WakeRecycleConfig, type WakeRecyclePlan } from './wake-recycle.ts'
import { createAcceptanceReminder, planAcceptanceContext } from './acceptance-context.ts'
import { installMemberCompaction, type MemberCompactionConfig, type MemberPruneOutcome } from './member-compaction.ts'
import {
  activationLeaseHeld,
  derivePausedFact,
  routePauseCode,
  pauseSuperseded,
  newestPausedAttempt,
  zeroEffectProven,
  type MemberRoutePause,
  deriveUnresolvedMigration,
  installRouteAdmission,
  MemberRouteAdmissionStop,
  type MemberRouteAdmissionState,
  type MemberRouteAttemptRecords,
  type RouteMigrationEngine,
} from './member-route-admission.ts'
import { AGENT_TEAM_PLUGIN_ID, isAgentTeamContextSource, isAgentTeamSource } from './context-source.ts'
import { surfaceVisibilityProbe, teamMessageSurface, visibleTeamSurface, isFactOnSurface, isMainEntryOnSurface, noticeSourceOf, renderedBodyKey, bodyDigestOf, renderedBodyIdentitiesOf, EMPTY_BODY_KEYS, NOTIFICATION_BODY_MAX_CHARACTERS, NOTIFICATION_TRUNCATION_MARKER, type RenderedTeamMessage, type NoticeLane, type NoticeSourceBinding, type VisibleTeamSurfaceEntry } from './surface-visibility.ts'
import { splitInboxLanes, planTwoLaneInboxDelivery, deliveryBatchId, type LaneMaterial, type LaneThreadMaterial, type NotificationLane } from './notification-lanes.ts'
import { OrdinaryScheduler, type OrdinaryReleaseVia } from './ordinary-schedule.ts'
export { teamMessageSurface, visibleTeamSurface, missingMessageRange } from './surface-visibility.ts'
import { activityFact, activityText, type ActivityFact } from './activity-facts.ts'
export { activityFact, activityText, type ActivityFact } from './activity-facts.ts'
import { CONTEXT_CONTINUITY_PROJECTION_KEY, carriedInputOf, createTeamContextProjectionDefinition, foldTeamContextProjection, isAcceptanceNotice, TEAM_INBOX_NOTICE_SUMMARY, TEAM_RECOVERY_NOTICE_SUMMARY } from './context-projection.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID, AgentTeamLedger, AgentTeamProfileRevisionUnavailableError, agentTeamHostActor, agentTeamHumanActor, modelTargetOperationOf } from './ledger.ts'
export { agentTaskWhiteboard } from './ledger.ts'
import { ProjectLatestThreads } from './project-latest-threads.ts'
import type { AgentTeamLedgerResult, RouteAttemptFoldState } from './ledger.ts'
import { AGENT_TEAM_TOOL_NAMES, deepCopyCapabilities, memberMemoryDirectoryName, MemberRuntime, type TurnBoundary } from './member-runtime.ts'
import { DECLARED_DEFAULT_TOOLS } from './default-tool-manifest.ts'
import { classifyRecoverableError, failureDetail, RecoveryCoordinator, type RecoveryFact } from './recovery.ts'
import { StoredSessionReadError, StoredSessionReader, sessionFailureOf, type StoredSessionInspection } from './stored-session-reader.ts'
import { agentTeamDomainSpec } from './spec.ts'
import { SqliteStorageBackend } from './vendor/storage-sqlite/index.ts'
import {
  installSessionModelSubmissionAdapter,
  type SessionModelSubmission,
  type SessionModelSubmissionAdapter,
  type SessionModelSubmissionVerdict,
} from './session-model-submission.ts'
import { MemberConcurrencyAdmission, type MemberConcurrencyBudget, type MemberConcurrencyOutcome } from './member-concurrency-admission.ts'
import {
  installSessionPromptAdmissionAdapter,
  type SessionPromptAdmissionAdapter,
  type SessionPromptAdmissionVerdict,
} from './session-prompt-admission.ts'
import { formatTeamTimestamp } from './time-format.ts'
import { planInboxDelivery, type InboxDeliveryPlan } from './inbox-delivery.ts'
import { ExecutionNotifications, ordinaryNoticeSummary } from './execution-notifications.ts'
import type {
  InboxNoticeDelivery, NotificationExecutionOwner, NotificationRecoveryRead, NotificationRecoveryReadBlocked,
  NotificationRecoveryReadConfirmed, NotificationStop, NotificationStopStage, NotificationStopStageDetail,
  NotificationVerification, OwnedNotificationRead, TwoLaneMaterial,
} from './execution-notifications.ts'
export { ordinaryNoticeSummary } from './execution-notifications.ts'
import { foldNotificationRecovery, noticeBindingOf, type PersistedNotice, type RecoveryFold } from './notification-recovery.ts'
import { MemberIdleTracker } from './member-idle.ts'
import type {
  AgentTeamAddMemberFromProfileRequest,
  AgentTeamAgentProfileConfig,
  AgentTeamMemberCapabilities,
  AgentTeamAddMemberFromProfileResult,
  AgentTeamAddMemberRequest,
  AgentTeamCheckpointSpawnRequest,
  AgentTeamAddMemberResult,
  AgentTeamAgentMember,
  AgentTeamAgentMemberStatus,
  AgentTeamMemberExecutionView,
  AgentTeamArchiveProjectRequest,
  AgentTeamArchiveProjectResult,
  AgentTeamArchiveMemberRequest,
  AgentTeamArchiveMemberResult,
  AgentTeamChangeScope,
  AgentTeamChangesRequest,
  AgentTeamChangesResult,
  AgentTeamActivity,
  AgentTeamActivityRef,
  AgentTeamClaimList,
  AgentTeamClaimRequest,
  AgentTeamControlInbox,
  AgentTeamControlInboxRequest,
  AgentTeamControlReadRequest,
  AgentTeamControlReadResult,
  AgentTeamClaimResult,
  AgentTeamClientMemberSession,
  AgentTeamClientExecutionStatus,
  AgentTeamClientMemberStatus,
  AgentTeamAttachmentId,
  AgentTeamModelSelection,
  AgentTeamCreateProjectRequest,
  AgentTeamCreateProjectResult,
  AgentTeamEnvironmentRequest,
  AgentTeamEnvironmentResult,
  AgentTeamGetAttachmentRequest,
  AgentTeamGetAttachmentResult,
  AgentTeamGetHumanAvatarRequest,
  AgentTeamGetHumanAvatarResult,
  AgentTeamHumanProfileRequest,
  AgentTeamHumanProfileResult,
  AgentTeamPutHumanAvatarRequest,
  AgentTeamPutHumanAvatarResult,
  AgentTeamRemoveHumanAvatarRequest,
  AgentTeamRemoveHumanAvatarResult,
  AgentTeamInbox,
  AgentTeamInboxRequest,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamJoinWorkspaceResult,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamLeaveWorkspaceResult,
  AgentTeamHumanActor,
  AgentTeamMemberActor,
  AgentTeamMessageAttachment,
  AgentTeamMemberEffect,
  AgentTeamMemberId,
  AgentTeamMemberResult,
  AgentTeamMembersRequest,
  AgentTeamRouteAttempt,
  AgentTeamMessageRef,
  AgentTeamResolveMessageRefsRequest,
  AgentTeamResolveMessageRefsResult,
  AgentTeamResolveTaskRefsRequest,
  AgentTeamResolveTaskRefsResult,
  AgentTeamResolveThreadRefsRequest,
  AgentTeamResolveThreadRefsResult,
  AgentTeamTaskRef,
  AgentTeamThreadRef,
  AgentTeamOperation,
  AgentTeamOperationReceipt,
  AgentTeamPromoteThreadRequest,
  AgentTeamPromoteThreadResult,
  AgentTeamPutAttachmentRequest,
  AgentTeamPutAttachmentResult,
  AgentTeamRecordTaskArtifactRequest,
  AgentTeamRecordTaskAttemptRequest,
  AgentTeamRecordTaskCheckpointRequest,
  AgentTeamRecordTaskRejectionRequest,
  AgentTeamReadTaskArtifactsRequest,
  AgentTeamRecoverMemberRequest,
  AgentTeamRecoverMemberResult,
  AgentTeamDiscardExecutionRequest,
  AgentTeamDiscardExecutionResult,
  AgentTeamDiscardExecutionRejection,
  AgentTeamAbandonMemberSessionRequest,
  AgentTeamAbandonMemberSessionResult,
  AgentTeamAbandonMemberSessionRejection,
  AgentTeamDmRequest,
  AgentTeamDmResult,
  AgentTeamOperationId,
  AgentTeamRequestId,
  AgentTeamRemoveMemberRequest,
  AgentTeamRemoveMemberResult,
  AgentTeamReplyRequest,
  AgentTeamMessage,
  AgentTeamMessageReplyContext,
  AgentTeamThreadFact,
  AgentTeamReadMessageRequest,
  AgentTeamReadMessageResult,
  AgentTeamReplyResult,
  AgentTeamMainStreamHistory,
  AgentTeamMainStreamHistoryRequest,
  AgentTeamMainStreamReadRequest,
  AgentTeamMainStreamReadResult,
  AgentTeamMainTimelineEntry,
  AgentTeamPostMainMessageRequest,
  AgentTeamPostMainMessageResult,
  AgentTeamProjectLatestThreadsRequest,
  AgentTeamProjectLatestThreadsResult,
  AgentTeamProjectLatestThreadsStateRequest,
  AgentTeamProjectLatestThreadsStateResult,
  AgentTeamStartThreadRequest,
  AgentTeamStartThreadResult,
  AgentTeamSetHumanProfileRequest,
  AgentTeamSetHumanProfileResult,
  AgentTeamSetMemberStateRequest,
  AgentTeamSetWorkspaceExecutionStateRequest,
  AgentTeamStatus,
  AgentTeamTask,
  AgentTeamTaskBoard,
  AgentTeamTaskBoardRequest,
  AgentTeamTaskRequest,
  AgentTeamTaskResult,
  AgentTeamAppendTaskAttemptRequest,
  AgentTeamWriteTaskWhiteboardRequest,
  AgentTeamWriteTaskWhiteboardResult,
  AgentTeamTransferTaskRequest,
  AgentTeamTransferTaskResult,
  AgentTeamThreadAttentionRequest,
  AgentTeamThreadAttentionResult,
  AgentTeamMainAttentionResult,
  AgentTeamThreadAttentionStatus,
  AgentTeamMainAttentionStatus,
  AgentTeamProjectRef,
  AgentTeamThreadHistory,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadReadRequest,
  AgentTeamThreadReadResult,
  AgentTeamMemberDiagnostic,
  AgentTeamMemberDiagnosticClass,
  AgentTeamMemberBlocker,
  AgentTeamThreadObservations,
  AgentTeamThreadObservationsRequest,
  AgentTeamUpdateProjectRequest,
  AgentTeamProject,
  AgentTeamProjectOwnerRequest,
  AgentTeamProjectOwnerResult,
  AgentTeamUpdateProjectResult,
  AgentTeamUpdateMemberRequest,
  AgentTeamUpdateMemberResult,
  AgentTeamMemberModelEchoState,
  AgentTeamMemberModelApplicationState,
  AgentTeamMemberModelIntent,
  AgentTeamCheckMemberModelRouteRequest,
  AgentTeamCheckMemberModelRouteResult,
  AgentTeamMemberModelSubmitRejection,
  AgentTeamMemberMemoryRequest,
  AgentTeamMemberMemoryTree,
  AgentTeamMemberModelTargetRequest,
  AgentTeamMemberModelTargetResult,
  AgentTeamSubmitMemberModelTargetRequest,
  AgentTeamSubmitMemberModelTargetResult,
  AgentTeamManagedMemberUpdateRejection,
  AgentTeamManagedMemberUpdateRequest,
  AgentTeamManagedMemberUpdateResult,
  AgentTeamManageInspectRequest,
  AgentTeamManageInspectResult,
  AgentTeamManagementGrantsRequest,
  AgentTeamManagementGrantsResult,
  AgentTeamGrantMemberManagementRequest,
  AgentTeamGrantMemberManagementResult,
  AgentTeamRevokeMemberManagementRequest,
  AgentTeamRevokeMemberManagementResult,
  AgentTeamTargetVersion,
  AgentTeamMemberToolOptionsRequest,
  AgentTeamMemberToolOptionsContract,
  AgentTeamSubmitMemberToolSelectionRequest,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamUnifiedToolSelectionOutcome,
  AgentTeamSavedToolSelection,
  AgentTeamBaselineResolution,
  AgentTeamToolSelectionVersion,
  AgentTeamToolGrant,
  AgentTeamView,
  AgentTeamViewRequest,
  AgentTeamInboxReminder,
  AgentTeamWorkspaceExecutionBinding,
  AgentTeamExecutionTransition,
  AgentTeamOriginBootstrapIntent,
  AgentTeamProfileRevision,
  AgentTeamProfileRevisionId,
  AgentTeamProfileActual,
  AgentTeamMemberProfileActualRequest,
} from './types.ts'

export { agentTeamDomainSpec, agentTeamOperationSchema } from './spec.ts'
export type * from './types.ts'
export { AGENT_TEAM_HUMAN_HANDLE, AGENT_TEAM_HUMAN_MEMBER_ID, AGENT_TEAM_INITIALIZE_REQUEST_ID } from './ledger.ts'
export { HUMAN_PROFILE_DEFAULT_NAME, HUMAN_PROFILE_REPO_URL, HUMAN_PROFILE_SETTINGS_SCHEMA, HUMAN_PROFILE_VERSION, assertValidHumanName, normalizeHumanName } from './human-profile.ts'
export { HOST_ROW_FIELDS, MEMBER_COMPACTION_SETTINGS_SCHEMA, ORDINARY_DELIVERY_SETTINGS_SCHEMA, TEAM_HOST_ROW_SETTINGS_SCHEMA, WAKE_RECYCLE_SETTINGS_SCHEMA, planHostRowWrite, type Config, type HostRowField, type HostRowWrite } from './host-row-settings.ts'
export { HUMAN_PROFILE_SETTINGS_NAMESPACE, LEGACY_HUMAN_PROFILE_SETTINGS_NAMESPACE } from './human-settings.ts'
export { humanAvatarsRoot } from './human-avatar.ts'
export { AGENT_TEAM_TOOL_NAMES } from './member-runtime.ts'

/** Process-stable marker carried by the final Team message tool definition. */
export const AGENT_TEAM_PRESET_MARKER = Symbol.for('@contexera/dsh-agent-team.preset')

const ORPHANED_MEMBER_DIAGNOSTIC = 'Member preset composition was lost after a reload; its tools are unavailable. Resume rebuilds the member in place.'
const NOTIFICATION_QUEUE_THRESHOLD = 8

/** Read one profile or settings document, or `undefined` when it is absent or unreadable; both are steady states on a first boot. */
async function readProfileDocument(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return undefined
  }
}

/**
 * A preset mount/validation failure during activation, carrying its own class
 * so the activation diagnostic can route preset-composition failures (the
 * install/runtime split failure mode) without matching message text.
 */
class PresetCompositionError extends Error {
  constructor(message: string, options: ErrorOptions) {
    super(message, options)
    this.name = 'PresetCompositionError'
  }
}

/**
 * The one error an activation raises when its lease withdraws while setup or
 * the activation commit is still running (§18.11). The Harness publishes an
 * Agent whose setup returned normally and rolls one back only when setup or
 * commit throws, so a revoked lease cannot be answered with a `return`: that
 * would publish an Agent for a Member that no longer runs it. Raising it is
 * what makes the withdrawal a rollback, and the Host's activation catch reads
 * the class to tell a withdrawn owner — which owns no diagnostic — from a real
 * failure the operator must see.
 */
class MemberActivationRevoked extends Error {
  constructor(detail: string) {
    super(detail)
    this.name = 'MemberActivationRevoked'
  }
}

type MemberActivationSource =
  | { readonly kind: 'binding'; readonly binding: AgentTeamWorkspaceExecutionBinding }
  | { readonly kind: 'intent'; readonly intent: AgentTeamOriginBootstrapIntent }

type MemberActivationResolution =
  | { readonly kind: 'ready'; readonly source: MemberActivationSource }
  | { readonly kind: 'unavailable'; readonly detail: string }

type LiveRecoveryOwner = {
  readonly agent: Agent
  readonly binding: AgentTeamWorkspaceExecutionBinding
}

/** One live invalidation subscription, restricted to its declared scope. */
interface ChangeWaiter {
  readonly scope: AgentTeamChangeScope | undefined
  wake(version: number): void
}

/**
 * Why one Inbox wake ran: the committed operation (with its request id), the lifecycle step rederiving the same durable facts,
 * or the bounded ordinary release an armed batch earned. A retry after a failed wake is a new attempt over the same facts, never a new request.
 */
const REQUIRED_TOOL_NAMES: ReadonlySet<string> = new Set<string>([...AGENT_TEAM_TOOL_NAMES, 'working_directory', 'run_code'])
const TEAM_MEMBER_PRESET_ID = 'team-member'
const declaredDefaultsFor = (member: AgentTeamAgentMember): ReadonlySet<string> | undefined =>
  member.presetId === TEAM_MEMBER_PRESET_ID
    ? new Set<string>([...REQUIRED_TOOL_NAMES, ...DECLARED_DEFAULT_TOOLS])
    : undefined

type NotificationCause =
  | { readonly kind: 'commit'; readonly receipt: AgentTeamOperationReceipt; readonly operationKind: AgentTeamOperation['kind'] }
  | { readonly kind: 'transition'; readonly requestId: AgentTeamRequestId; readonly previousSessionId: SessionId }
  | { readonly kind: 'activation'; readonly previousSessionId?: SessionId }
  // A failure-recovery reissue: the Member failed, now runs again, and its durable Inbox rederives as it enters recovery — so it re-arms the stopped retry and passes the stop gate. The operator recovery's continuation is bounded to one notice exactly like one, but never bypasses a stop the same recovery just proved, so a failed flush costs no new hint.
  | { readonly kind: 'running'; readonly recoveryReissue?: true; readonly operatorRecovery?: true }
  | { readonly kind: 'release'; readonly via: OrdinaryReleaseVia }
  | { readonly kind: 'deferred'; readonly via: 'admission' | 'turn-end' }

/**
 * The commit kinds that are the reader's own read of already-presented facts.
 * Their edge never arms the ordinary window — the presented cutoff keeps its
 * self-read route — while a new external fact still arms the next batch.
 */
const ORDINARY_READ_OPERATION_KINDS: ReadonlySet<AgentTeamOperation['kind']> = new Set<AgentTeamOperation['kind']>([
  'team/thread-read', 'team/main-stream-read', 'team/control-read',
])

type RecoveryStrategy = 'resume' | 'new-session' | undefined

/** The failures a retry heals in place; a pause is listed for strategy A alone and judged before this set, never through it. */
const RESUMABLE_FAILURES: ReadonlySet<AgentTeamMemberDiagnosticClass> = new Set<AgentTeamMemberDiagnosticClass>([
  'activation', 'preset-composition', 'runtime', 'notification-stopped', 'route-admission-paused',
])

/** Both collections of one saved selection flattened to the Client's grant names under one version. */
function flattenSaved(saved: AgentTeamSavedToolSelection): readonly AgentTeamToolGrant[] {
  return [...saved.grants, ...(saved.authority === 'unified' ? saved.legacyGrants : [])].map(grant => ({
    grantRef: grant.grantRef, name: grant.name, declarationDigest: grant.declarationDigest }))
}

/** Whether two delivery contracts are the same one: every field equal, arrays equal in order. */
function sameNoticeBinding(left: NoticeSourceBinding, right: NoticeSourceBinding): boolean {
  return left.lane === right.lane
    && left.batch === right.batch
    && left.hintCutoff === right.hintCutoff
    && left.factRefs.length === right.factRefs.length
    && left.factRefs.every((ref, index) => ref === right.factRefs[index])
    && left.omissions.length === right.omissions.length
    && left.omissions.every((ref, index) => ref === right.omissions[index])
}

/** The fact identity one Main stream entry presents, or undefined for an entry that carries none (a card). */
function creationSessionOf(requestId: AgentTeamRequestId): SessionId {
  const hex = createHash('sha256').update(`agent-team:add-member:${requestId}`).digest('hex')
  return SessionId(`agent-team-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`)
}

const mainEntryRef = (entry: AgentTeamMainTimelineEntry): string | undefined =>
  entry.kind === 'message' ? entry.message.messageRef : entry.kind === 'activity' ? entry.activity.activityRef : undefined

function sameChangeScope(left: AgentTeamChangeScope, right: AgentTeamChangeScope): boolean {
  if (left.kind === 'workspace' && right.kind === 'workspace') return left.workspaceId === right.workspaceId
  if (left.kind === 'project' && right.kind === 'project') return left.projectRef === right.projectRef
  if (left.kind === 'thread' && right.kind === 'thread') return left.threadRef === right.threadRef
  if (left.kind === 'presence' && right.kind === 'presence') return left.workspaceId === right.workspaceId
  if (left.kind === 'tool-catalog' && right.kind === 'tool-catalog') return true
  return false
}

export function markAgentTeamPreset<T extends object>(definition: T): T {
  Object.defineProperty(definition, AGENT_TEAM_PRESET_MARKER, { value: true })
  return definition
}

/**
 * Whether the running dsh loads workspace packages from source via tsx.
 * tsx honors the Harness tsconfig path map onto `src/`, while a profile-installed bundle resolves compiled `lib/`: two module instances with independent scope keys.
 */
export function isTsxDevMode(): boolean {
  const flags = [...process.execArgv]
  const nodeOptions = process.env.NODE_OPTIONS
  if (nodeOptions !== undefined) flags.push(...nodeOptions.split(/\s+/))
  return flags.some(flag => flag.includes('tsx'))
}

/**
 * Activation diagnostic for a dsh-scope module-instance mismatch: the harness sees a scope key this bundle does not,
 * so the two sides loaded different physical copies of `@deepseek-ai/dsh-scope`.
 */
export function teamPresetScopeMismatchMessage(tsxDevMode: boolean): string {
  if (tsxDevMode) {
    return 'selected preset is not team-enabled: the dsh CLI is running from source via tsx (tsconfig paths resolve @deepseek-ai/dsh-scope to src/), so the harness and this bundle load different module instances; start dsh with the compiled CLI instead (pnpm dsh, node apps/cli/lib/bin.js, or npx @deepseek-ai/dsh)'
  }
  return 'selected preset is not team-enabled: this bundle and the harness resolved different physical copies of @deepseek-ai/dsh-scope; run pnpm install in the profile directory so node_modules matches the lockfile, then restart'
}

export interface AgentTeamCommitted {
  readonly receipt: AgentTeamOperationReceipt
}

/**
 * A DM was durably recorded but its session injection could not run (no live
 * handle, or the wake itself failed). The recorded DM stays durable; the
 * sender should not blindly retry — the recipient recovers it through its DM
 * history once its session is live again.
 */
export class AgentTeamDmDeliveryError extends Error {
  constructor(readonly recipientMemberId: AgentTeamMemberId, readonly recipientHandle: string, message: string) {
    super(message)
    this.name = 'AgentTeamDmDeliveryError'
  }
}

/**
 * Read the provider/model pair a model-selection request carries.
 *
 * @param request - an untyped submission payload from the adapted entry point.
 * @returns the pair, or undefined when the payload is not a selection request.
 */
function modelSelectionOf(request: unknown): { readonly provider: string; readonly model: string; readonly reasoningEffort?: ReasoningEffortId } | undefined {
  if (request === null || typeof request !== 'object') return undefined
  const candidate = request as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  if (typeof candidate.provider !== 'string' || candidate.provider === '') return undefined
  if (typeof candidate.model !== 'string' || candidate.model === '') return undefined
  return {
    provider: candidate.provider,
    model: candidate.model,
    ...(typeof candidate.reasoningEffort === 'string' ? { reasoningEffort: candidate.reasoningEffort as ReasoningEffortId } : {}),
  }
}

const projectedCapabilityAxis = (axis: AgentTeamAgentProfileConfig['tools']): { readonly allow?: readonly string[] } | undefined =>
  axis.kind === 'limited' ? { allow: [...axis.allow] } : undefined

const capabilitiesFromConfig = (config: AgentTeamAgentProfileConfig): AgentTeamMemberCapabilities | undefined => {
  const tools = projectedCapabilityAxis(config.tools)
  const skills = projectedCapabilityAxis(config.skills)
  if (tools === undefined && skills === undefined) return undefined
  return { ...(tools === undefined ? {} : { tools }), ...(skills === undefined ? {} : { skills }) }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentTeam: AgentTeam
  }

  interface Events {
    'agent-team/committed'(event: AgentTeamCommitted): void
  }
}

const unqualifiedExecution = 'Agent no longer holds the current execution Binding of its Member'

interface TeamMessageCall {
  readonly actor: AgentTeamMemberActor
  readonly assertCurrent: () => void
  readonly call: AgentTeamLedgerCall
}

export default class AgentTeam extends TypertRemoteService {
  static Config = TEAM_HOST_ROW_SETTINGS_SCHEMA
  static inject = [
    'storageDomain',
    'tokenMeter',
    'workspaceRegistry',
    'agents',
    'agentDefaultModel',
    'agentPresets',
    'loader',
    'tools',
    'sessionPersistence',
    'sessionProjections',
  ]

  private backend?: SqliteStorageBackend
  private domain?: Domain<typeof agentTeamDomainSpec>
  private ledger?: AgentTeamLedger
  private readonly executionOwners = new WorkspaceExecutionOwners()
  private readonly memoryHost: HostMemoryDelegation
  /** The model refs each live execution owns, by address; see execution-models.ts. */
  private readonly executionModels = new ExecutionModels()
  private readonly profileApplications = new ProfileApplications(
    { desiredFor: key => this.desiredProfileForAddress(key) },
    this.profileInstallerForAddress(),
  )
  /**
   * The in-flight route-writer chains: an admission's settle → flush → ledger
   * association, tracked so a dispose waits for them instead of racing a late
   * association (ar §15.2 item 4). A listener's return value never stands in.
   */
  private readonly routeWriters = new Set<Promise<unknown>>()
  /** Agent ids with a turn in flight; restarts must wait for the boundary. */
  private readonly runningAgents = new Set<SessionId>()
  /** This Host instance's participation in the model-selection seam; a reload gap fails closed. */
  private sessionModelSubmission: SessionModelSubmissionAdapter | undefined
  private sessionPromptAdmission: SessionPromptAdmissionAdapter | undefined
  private readonly memberAdmission = new MemberConcurrencyAdmission()
  private readonly presetBaselines = new PresetBaselineFacts({
    ctx: this.ctx,
    requiredNames: REQUIRED_TOOL_NAMES,
  })
  private readonly memberRuntime: MemberRuntime = new MemberRuntime({
    ctx: this.ctx,
    runningAgents: this.runningAgents,
    optionalDefinitions: (memberId, agent) => this.optionalTools.definitions(memberId, agent),
    selectionInstalled: (memberId, agent) => this.optionalTools.selectionInstalled(memberId, agent),
    savedGrants: memberId => {
      const selection = this.requireLedger().getMember(memberId)?.toolSelection
      return selection?.authority === 'unified' ? selection.grants : []
    },
  })
  private readonly memberSelectionReceipts = new Map<AgentTeamMemberId, { readonly requestId: string; readonly operationId: string }>()
  private readonly optionalForbidden = new Map<AgentTeamMemberId, ReadonlySet<string>>()
  private readonly toolSelectionWrites = new Set<Promise<AgentTeamSubmitMemberToolSelectionResult>>()
  private readonly optionalTools: MemberOptionalTools = new MemberOptionalTools({
    ctx: this.ctx,
    member: memberId => this.ledger?.getMember(memberId),
    agent: key => this.executionOwners.lookup(key)?.handle.agent,
    executionOwner: key => this.optionalToolExecutionOwner(key),
    accepting: () => this.accepting,
    forbidden: memberId => this.optionalToolConflicts(memberId),
    declaredDefaults: declaredDefaultsFor,
    baseline: member => this.currentBaselineFacts(member),
    baselineAtScope: (member, scope) => this.baselineFactsAt(member, scope),
    changed: memberId => {
      const member = this.ledger?.getMember(memberId)
      if (member !== undefined) this.emitMemberPresenceChanged(member)
    },
  })
  /**
   * The single seam for every per-Session stored read: handle lifecycle and failure normalization live here,
   * and consumers choose policy by failure category instead of matching error text.
   */
  private readonly sessionReader = new StoredSessionReader(this.ctx)
  /** The Latest Threads query protocol: signed snapshots and pages over the ledger's read-only material. */
  private readonly latestThreads = new ProjectLatestThreads({ ledger: () => this.requireLedger() })
  private readonly diagnostics = new ExecutionDiagnostics()
  /** Team notice ids waiting for a turn boundary, keyed by the live Agent message id. `lane` names the Inbox notice's lane; recovery and acceptance notices carry none. */
  private readonly pendingTeamWakes = new Map<string, { readonly memberId: AgentTeamMemberId; readonly sessionId: SessionId; readonly lane?: NotificationLane }>()
  /** Agents that already spent their one acceptance boundary; cleared when the Agent settles. */
  private readonly acceptanceBoundaries = new WeakSet<Agent>()
  /** Notice removals initiated by Team itself, which are normal replacement/disposal operations. */
  private readonly expectedInboxDiscards = new Set<string>()
  /**
   * Every notification fact one execution address owns: its lanes' coverage and
   * attempts, the trusted read a startup staged, the read epoch a result answers
   * to, and the stage failures that stop this address. Two Workspaces of one
   * Member are two addresses, and the one without an Agent borrows nothing.
   */
  private readonly notifications = new ExecutionNotifications()
  /**
   * Team notices claimed from the durable queue per live Session, not yet
   * admitted by a `user/message`. Cleared at every turn end; a turn that ends
   * without completing reports the claimed-never-admitted window once.
   */
  private readonly claimedTeamNotices = new Map<SessionId, Array<{ readonly id: string; readonly lane?: NotificationLane; readonly pairs: ReadonlySet<string> }>>()
  /** One deferred lane per (execution address, lane) while its earlier same-lane notice is claimed in flight. */
  private readonly deferredLaneDeliveries = new Map<string, { readonly sessionId: SessionId; readonly lane: NotificationLane; readonly noticeId: string }>()
  /**
   * Every recovery verification the Host has started, until it settles. The
   * set is the ownership registry the shutdown drain awaits: a newer
   * verification supersedes an older one through the per-Member token, but
   * the older effect stays owned here until it settles, so unload never
   * strands an in-flight confirmation. Entries remove themselves on settle.
   */
  private readonly recoveryEffects = new Set<Promise<unknown>>()

  /** Start one tracked verification: the Host owns the promise until it settles, whatever supersedes it. */
  private trackRecoveryEffect(memberId: AgentTeamMemberId, effect: Promise<unknown>): void {
    const tracked = effect.finally(() => { this.recoveryEffects.delete(tracked) })
    this.recoveryEffects.add(tracked)
    void tracked.catch(() => {}) // the effect handles its own outcome; the tracked copy must never reject unhandled
  }
  /**
   * The ordinary lane's delivery clock: per-Member armed batch, first-fact
   * window, cooldown anchor and the one owned deadline timer. Delivery-period
   * state like `covered` — never ledger state; a release rederives through
   * `planInboxDelivery`, which stays the only coverage authority, so armed is
   * never mistaken for presented.
   */
  private readonly ordinaryScheduler = new OrdinaryScheduler({
    config: () => this.config.ordinaryDelivery.get(),
    now: () => Date.now(),
    isRunning: key => this.executionHandleAt(key)?.agent.status !== 'idle',
    // The stop belongs to the address that failed, read through that address's
    // exact Agent: a Member id alone cannot say which execution is stopped.
    isStopped: key => this.notifications.read(key, this.executionOwners.lookup(key)?.handle.agent)?.stop !== undefined,
    release: (key, via) => this.attemptOrdinaryRelease(key, via),
    debug: message => { this.ctx.logger.debug(message) },
  })
  private attachmentGcTimer?: ReturnType<typeof setInterval> | undefined
  /**
   * New-release check behind the settings footnote. Memory-only and background-refreshed,
   * so the profile read path never waits on the network and every failure settles as "no update known".
   */
  private readonly humanUpdateCheck = createHumanUpdateChecker({ currentVersion: HUMAN_PROFILE_VERSION })

  private readonly memberIdle = new MemberIdleTracker()
  private reminderEvaluationTail: Promise<void> = Promise.resolve()
  private reminderEvaluationRequested = false

  private readonly recovery = new RecoveryCoordinator({
    wake: key => { this.injectRecoveryForKey(key) },
    report: fact => { this.reportRecovery(fact) },
  })
  private readonly contextManagement = new TeamContextManagement({
    memberForAgent: agent => this.executionMemberForAgent(agent),
    projectionForKey: (key, sessionId) => {
      const handle = this.executionHandleAt(key)
      if (handle === undefined || handle.agent.session.id !== sessionId) return undefined
      return this.ctx.sessionProjections.stateOf(handle.agent.session, CONTEXT_CONTINUITY_PROJECTION_KEY)
    },
    executeTransition: (key, plan) => this.executeMemberTransition(key.memberId, plan),
    messages: {
      continuation: checkpointRef => createCheckpointContinuationMessage(checkpointRef),
    },
    log: message => { this.ctx.logger.warn(`agent-team: ${message}`) },
  })
  /**
   * Per-Member lifecycle chains: one Member's long waits (turn boundary, idle) hold only that Member's later operations.
   * Order within a chain is submission order; cross-Member commits stay ordered by the ledger's single writer queue.
   */
  private readonly memberLifecycleTails = new Map<AgentTeamMemberId, Promise<void>>()
  private readonly retiringAgents = new WeakSet<Agent>()
  private readonly enteredMemberChains = new AsyncLocalStorage<ReadonlySet<AgentTeamMemberId>>()
  private readonly enteredAdditionChains = new AsyncLocalStorage<ReadonlySet<AgentTeamRequestId>>()
  /**
   * addMember chains by request id: the Member id does not exist until the
   * commit answers, and concurrent duplicates of one request must serialize
   * so exactly one of them activates the replayed id.
   */
  private readonly additionLifecycleTails = new Map<AgentTeamRequestId, Promise<void>>()
  /** Deferred notification effects leave durable writes and Client invalidation on the caller's path; each Member keeps its own effect chain. */
  private readonly notificationEffectTails = new Map<AgentTeamMemberId, Promise<void>>()
  /** Resolves when Host teardown starts: in-chain idle waits release on it instead of outliving the Host. */
  private readonly shutdown = (() => {
    let resolve!: () => void
    const promise = new Promise<void>(finish => { resolve = finish })
    return Object.freeze({ promise, resolve })
  })()
  /** Aborts every Host-owned background operation that would otherwise outlive teardown. */
  private readonly shutdownController = new AbortController()
  private accepting = true
  /** One adoption attempt per boot: the two readiness edges fire once each, and this keeps their attempt single. */
  private legacyAdoptionStarted = false
  /**
   * Presence wake epoch: Agent running/idle/failure has no durable fact behind it, so the presence scope counts those edge wakes in process.
   * It never takes part in a projection waiter's comparison.
   */
  private presenceEpoch = 0
  private readonly changeWaiters = new Set<ChangeWaiter>()
  private toolCatalogEpoch = 0
  private readonly toolCatalogDefinitionIds = new WeakMap<object, number>()
  private nextToolCatalogDefinitionId = 0
  private toolRegistryFingerprint = ''

  constructor(ctx: Context, public config: Config) {
    super(ctx, 'agentTeam')
    this.memoryHost = new HostMemoryDelegation(ctx)
    void this.mountMemoryPlugin()
    this.ctx.inject(['settings'], settingsCtx => {
      settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, this.ctx.fiber))
      this.migrateLegacyHostRow()
    })
    this.ctx.on('loader/volatile-update', () => {
      this.syncHumanHandle()
    })
    this.ctx.on('tools/change', () => {
      const fingerprint = this.toolCatalogFingerprint()
      if (fingerprint === this.toolRegistryFingerprint) return
      this.toolRegistryFingerprint = fingerprint
      this.invalidateToolCatalog()
    })
  }

  private openTeamStorage(): DomainFacility {
    if (this.ctx.fiber.entry === undefined) return this.ctx.storageDomain
    // Bundle toggling must not replace the Host's global DomainFacility.
    const storageCtx = this.ctx.isolate('storage')
    const storage = new Storage(storageCtx)
    this.backend = new SqliteStorageBackend({ path: dshHomePath('storages', 'agent_team.sqlite'), journalMode: 'wal' })
    storage.backend.register('sqlite', this.backend)
    const facility = new DomainFacility(storageCtx, { backend: 'sqlite', routes: {} })
    storage.mount('domain', facility)
    return facility
  }

  private printableSender(memberId: AgentTeamMemberId): string {
    return memberId === AGENT_TEAM_HUMAN_MEMBER_ID
      ? 'human'
      : this.requireLedger().getMember(memberId)?.handle ?? memberId
  }

  /** What every reply in this window answers, resolved in one pass: a read is a bounded batch and the resolution is a pure ledger lookup. */
  private replyContextsFor(facts: readonly AgentTeamThreadFact[], workspaceId: WorkspaceId): ReadonlyMap<AgentTeamMessageRef, AgentTeamMessageReplyContext> {
    const contexts = new Map<AgentTeamMessageRef, AgentTeamMessageReplyContext>()
    const refs = facts.flatMap(fact => fact.kind === 'message' && fact.message.replyToMessageRef !== undefined
      ? [fact.message.replyToMessageRef]
      : [])
    if (refs.length === 0) return contexts
    for (const parent of this.requireLedger().resolveMessageRefs(workspaceId, refs)) {
      contexts.set(parent.messageRef, Object.freeze({ sender: this.printableSender(parent.sender), excerpt: parent.excerpt }))
    }
    return contexts
  }

  /**
   * The same fact with its reply target attached, as a new object: writing a read-time projection into a durable read's payload
   * would freeze-throw or leave a stored record carrying a field its schema does not know.
   */
  private withReplyTo(fact: AgentTeamThreadFact, contexts: ReadonlyMap<AgentTeamMessageRef, AgentTeamMessageReplyContext>): AgentTeamThreadFact {
    if (fact.kind !== 'message') return fact
    const ref = fact.message.replyToMessageRef
    const replyTo = ref === undefined ? undefined : contexts.get(ref)
    return replyTo === undefined ? fact : Object.freeze({ ...fact, replyTo })
  }

  /**
   * The `Replies to:` line for one notice, or nothing when it answers nothing.
   * An unresolvable target (e.g. an archived Project) falls back to the bare ref.
   */
  private repliesToLine(message: AgentTeamMessage, workspaceId: WorkspaceId): string | undefined {
    const ref = message.replyToMessageRef
    if (ref === undefined) return undefined
    const parent = this.requireLedger().resolveMessageRefs(workspaceId, [ref])[0]
    return parent === undefined
      ? `Replies to: ${ref}`
      : `Replies to: @${this.printableSender(parent.sender)} — "${parent.excerpt}" [${ref}]`
  }

  private wakeRecycleConfig(): WakeRecycleConfig {
    return this.config.wakeRecycle.get()
  }

  private memberCompactionConfig(): MemberCompactionConfig {
    return this.config.memberCompaction.get()
  }

  /**
   * Whether this generation should be replaced before the next message reaches it. Cheap gates decide from the log's newest event time;
   * only a generation that passed them is priced, because pricing rebuilds a cold Session (a whole-log replay).
   */
  private async planWakeForMember(member: AgentTeamAgentMember, agent: Agent | undefined): Promise<WakeRecyclePlan> {
    const unavailable: WakeRecyclePlan = { action: 'resume', reason: 'facts_unavailable' }
    const bound = this.executionBinding(member.memberId, member.workspaceId)
    if (bound === undefined || bound.state !== 'active') return unavailable
    if (agent !== undefined && agent.id !== bound.currentSessionId) return unavailable
    const sessionId = bound.currentSessionId
    const stored = agent === undefined ? await this.sessionReader.read(sessionId) : undefined
    const settled = this.executionBinding(member.memberId, member.workspaceId)
    if (settled === undefined || settled.state !== 'active'
      || settled.currentSessionId !== sessionId || settled.generation !== bound.generation) return unavailable
    const events = agent !== undefined ? agent.session.ownEvents() : stored?.ok === true ? stored.inspection.events : undefined
    const plan = this.cheapWakePlan(events)
    if (plan.action !== 'measure-context') return plan
    const contextTokens = agent !== undefined
      ? this.measureLiveContext(agent)
      : stored?.ok === true ? this.measureStoredContext(sessionId, stored.inspection) : null
    return decideWakeRecycle({ config: this.wakeRecycleConfig(), facts: { hasPriorGeneration: true, lastActivityAtMs: lastActivityTime(events ?? []), contextTokens }, nowMs: Date.now() })
  }

  private cheapWakePlan(events: readonly SessionEvent[] | undefined): WakeRecyclePlan {
    if (events === undefined || events.length === 0) return { action: 'resume', reason: 'no_prior_generation' }
    return decideWakeRecycle({
      config: this.wakeRecycleConfig(),
      facts: { hasPriorGeneration: true, lastActivityAtMs: lastActivityTime(events), contextTokens: null },
      nowMs: Date.now(),
    })
  }

  private measureLiveContext(agent: Agent): number | null {
    try {
      return this.ctx.tokenMeter.measure(agent.session).totalTokens
    } catch (error) {
      this.ctx.logger.warn(`agent-team: could not price Session '${agent.id}' for the wake swap: ${failureDetail(error)}; the generation is kept`)
      return null
    }
  }

  private measureStoredContext(sessionId: SessionId, inspection: StoredSessionInspection): number | null {
    try {
      const session = Session.create(sessionId, inspection.events, inspection.header, inspection.inheritedEventCount)
      const inbox = this.ctx.sessionProjections.stateOf(session, 'inbox')
      if (inbox === undefined || [...inbox['next-turn'], ...inbox['next-step']].some(message => this.isOrdinaryInput(message))) return null
      return this.ctx.tokenMeter.measure(session).totalTokens
    } catch (error) {
      this.ctx.logger.warn(`agent-team: could not price Session '${sessionId}' for the wake swap: ${failureDetail(error)}; the generation is kept`)
      return null
    }
  }

  private async recycleColdGeneration(member: AgentTeamAgentMember, agent: Agent): Promise<Error | undefined> {
    const queued = this.queuedInputOf(agent)
    if (queued.length > 0) {
      this.ctx.logger.info(`agent-team: ${this.memberScope(member.memberId, agent.id)} keeps its generation: ${queued.length} queued message(s) are still waiting for a turn`)
      return undefined
    }
    // Fixed before the plan and the recycle request await: the completion check below
    // answers for this address, not for wherever the Member moved meanwhile.
    const memberKey = { memberId: member.memberId, workspaceId: member.workspaceId }
    const plan = await this.planWakeForMember(member, agent)
    if (plan.action !== 'recycle') return undefined
    this.ctx.logger.info(`agent-team: waking ${this.memberScope(member.memberId, agent.id)} swaps its cold generation: idle ${plan.idleMs}ms over ${plan.thresholds.idleMs}ms, context ${plan.contextTokens} over ${plan.thresholds.minContextTokens}`)
    await this.contextManagement.requestRecycle(memberKey, { ...member, sessionId: agent.session.id })
    if (this.executionHandleFor(memberKey) !== undefined) return undefined
    return new Error('the generation swap did not finish; the recorded Session transition is finished by the next wake or by Member recovery')
  }

  private async wakeGateFor(agent: Agent): Promise<Error | undefined> {
    const member = this.memberForAgent(agent)
    if (member === undefined || agent.status !== 'idle') return undefined
    // The address this Agent executes in, not the Member's durable row (which
    // always names the origin): a second address must not wait on a lock it never took.
    const key = this.executionOwners.forAgent(agent)?.key ?? { memberId: member.memberId, workspaceId: member.workspaceId }
    if (this.contextManagement.isTransitioning(key)) {
      await this.contextManagement.whenSettled(key)
      return this.executionHandleAt(key) !== undefined ? undefined : new Error('the Member is changing generation and the swap has not finished; the message stays durable in its Inbox')
    }
    return this.recycleColdGeneration(member, agent)
  }
  /** Current human display name; the single source for team_view and @ matching. */
  humanHandle(): string {
    const name = normalizeHumanName(this.config.name.get())
    return name === '' ? HUMAN_PROFILE_DEFAULT_NAME : name
  }

  /** Current human profile reference from this Host row's Config. `avatarRef` is present only when configured, never explicit `undefined` (exactOptionalPropertyTypes). */
  humanProfile(): { readonly name: string; readonly avatarRef?: string } {
    const avatarRef = this.config.avatarRef.get()
    return Object.freeze({ name: this.humanHandle(), ...(avatarRef === undefined ? {} : { avatarRef }) })
  }

  /** Push the current Config name into the ledger's runtime @ handle; the ledger may not be open yet, and the post-open sync covers that. */
  private syncHumanHandle(): void {
    this.ledger?.setHumanDisplayHandle(this.humanHandle())
  }

  /**
   * The judgements the Config schema cannot make about a Human name: the same non-empty floor as Member handles,
   * plus global uniqueness against live Members. Runs before the write so a colliding rename rejects instead of persisting.
   */
  private validateHumanProfile(value: { readonly name: string }): void {
    const name = assertValidHumanName(value.name)
    const ledger = this.ledger
    if (ledger === undefined) return
    const normalized = name.normalize('NFKC').trim().toLowerCase()
    for (const member of ledger.listMembers()) {
      if (member.state === 'inactive' || member.state === 'archived') continue
      if (member.handle.normalize('NFKC').trim().toLowerCase() === normalized) {
        throw new Error(`human name '${name}' collides with an existing Member handle`)
      }
    }
  }

  /**
   * One-time migration of Host row values that predate the current stored
   * shape. Two sources, in upgrade order: the pre-rename settings namespace
   * (see {@link migrateRenamedHostRowNow}), then the retired
   * `agent-team-human` settings section (see `LEGACY_HUMAN_PROFILE_SECTION`).
   * Whichever readiness edge fires second (settings service, ledger open)
   * starts the attempt; both write only fields the current namespace stores
   * nothing for, once per boot.
   */
  private migrateLegacyHostRow(): void {
    if (this.legacyAdoptionStarted) return
    if (this.ctx.get('settings') === undefined || this.ledger === undefined) return
    this.legacyAdoptionStarted = true
    void this.migrateLegacyHostRowNow().catch((error: unknown) => {
      this.ctx.logger.warn('agent-team: legacy host row migration failed: %s', String(error))
    })
  }

  private async migrateLegacyHostRowNow(): Promise<void> {
    await this.migrateRenamedHostRowNow()
    await this.adoptRetiredHumanSectionNow()
  }

  /**
   * The Host row's own USER layer in the current namespace: exactly the fields
   * the Human wrote there. The resolved config is the wrong signal — it carries
   * schema defaults, so a Human who explicitly stored a value equal to the
   * default would read as "nothing stored" and be overwritten.
   */
  private storedHostRowFields(): Readonly<Record<string, unknown>> {
    const descriptor = this.ctx.get('settings')?.describe().find(row => row.ns === HUMAN_PROFILE_SETTINGS_NAMESPACE)
    return (descriptor?.user ?? {}) as Readonly<Record<string, unknown>>
  }

  /**
   * Write one migration decision into the current namespace and report whether
   * anything went out; every field of the row is volatile, so this settings
   * write is what makes the value live. The name still passes the Remote's own
   * judgement — adopting a display name a live Member handle claims would make
   * the Human unaddressable — and that drops only the name, never the
   * operational settings in the same plan.
   */
  private async writeHostRowValues(plan: HostRowWrite): Promise<boolean> {
    const settings = this.ctx.get('settings')
    if (settings === undefined) return false
    const ops: SettingsPathOp[] = []
    let name = plan.name
    if (name !== undefined) {
      try {
        this.validateHumanProfile({ name })
      } catch (error) {
        this.ctx.logger.warn('agent-team: kept the Host row display name unset: %s', String(error))
        name = undefined
      }
    }
    if (name !== undefined) ops.push({ op: 'set', path: ['name'], value: name })
    // The reference is carried only while its bytes still draw: the avatar
    // store, not the document, is the authority for whether it exists at all.
    if (plan.avatarRef !== undefined && await readHumanAvatar(humanAvatarsRoot(), plan.avatarRef) !== undefined) {
      ops.push({ op: 'set', path: ['avatarRef'], value: plan.avatarRef })
    }
    if (plan.wakeRecycle !== undefined) ops.push({ op: 'set', path: ['wakeRecycle'], value: plan.wakeRecycle })
    if (plan.memberCompaction !== undefined) ops.push({ op: 'set', path: ['memberCompaction'], value: plan.memberCompaction })
    if (ops.length === 0) return false
    await settings.mutate(HUMAN_PROFILE_SETTINGS_NAMESPACE, ops)
    return true
  }

  /**
   * Carry the whole Host row across the `@wowyuarm` → `@contexera` row rename.
   * The settings namespace IS the row id, so the rename stranded every stored
   * value under an id no loader entry answers: the patch is skipped and the row
   * silently restarts from schema defaults (e.g. Member compaction switched
   * back on). The values survive in the profile's patch document, so they are
   * read there and written for every field the current namespace stores nothing
   * for. Fields holding a Cordis expression are not carried: the loader would
   * evaluate them in the row's own context, which this runs outside of.
   */
  private async migrateRenamedHostRowNow(): Promise<void> {
    const profile = this.ctx.get('profileContext')
    if (profile === undefined) return
    const document = await readProfileDocument(profile.patchPath)
    if (document === undefined) return
    const carried = parseRowHumanProfile(document, LEGACY_HUMAN_PROFILE_SETTINGS_NAMESPACE)
    if (carried === undefined) return
    const plan = planHostRowWrite(this.storedHostRowFields(), carried)
    if (plan === undefined) return
    if (!await this.writeHostRowValues(plan)) return
    this.ctx.logger.info('agent-team: migrated the host row off the pre-rename settings namespace in %s', profile.patchPath)
  }

  private async adoptRetiredHumanSectionNow(): Promise<void> {
    // A profile-launched Host always carries the profile context; a Host booted
    // without one still adopts from the DSH home, which is where the
    // document may still live. Read through `get`: cordis refuses a direct
    // `ctx.profileContext` for a service this plugin does not declare, and
    // adoption may not gate the Host on app-boot.
    const profileHome: string | undefined = this.ctx.get('profileContext')?.home
    const homes = profileHome === undefined ? [dshHomePath()] : [dshHomePath(), profileHome]
    const candidates = new Set(homes.flatMap(home => [join(home, 'settings.yaml'), join(home, 'settings.yaml.imported')]))
    let legacy: LegacyHumanProfileFields | undefined
    let source: string | undefined
    for (const candidate of candidates) {
      let text: string
      try {
        text = readFileSync(candidate, 'utf8')
      } catch {
        // Absent candidates are the steady state; the live document is one only because the first boot after the upgrade can race the importer that renames it.
        continue
      }
      const parsed = parseLegacyHumanProfile(text)
      if (parsed !== undefined) {
        legacy = parsed
        source = candidate
        break
      }
    }
    if (legacy === undefined || source === undefined) return
    // The same rule as the rename above, on the same signal: a value the Human
    // stored in the current namespace outranks this older document too, so the
    // two migrations cannot disagree about which source wins.
    const plan = planHostRowWrite(this.storedHostRowFields(), { ...legacy })
    if (plan === undefined) return
    if (!await this.writeHostRowValues(plan)) return
    this.ctx.logger.info('agent-team: adopted the retired human settings section from %s', source)
  }

  protected async [Service.init](): Promise<void> {
    // Registered once per Host: the framework keeps one unit per projection key and drives it for every Session, so the fold is session-agnostic.
    // The registration rides this plugin's fiber, so unloading Team removes the key and its cached cells.
    this.ctx.effect(() => this.ctx.root.sessionProjections.register(
      createTeamContextProjectionDefinition(),
    ), 'agentTeam.contextProjection')
    this.ctx.on('agent/error', ({ agent, error }) => {
      const member = this.memberForAgent(agent)
      if (member === undefined) return
      // A stopped route admission is not a runtime failure: the gate paused the
      // Session or left the input pending by contract, and its diagnostic names
      // the reason — except a retired Member's stop, a lifecycle fact that leaves
      // none by design. Recording it again would double-report the same refusal.
      if (error instanceof MemberRouteAdmissionStop) {
        this.ctx.logger.info(`agent-team: route admission stopped for ${this.memberScope(member.memberId, agent.id)} (${error.stop.kind}); the input stays ${error.stop.kind === 'migration-unsafe' ? 'paused with its diagnostic' : 'pending for the next preparation'}`)
        return
      }
      // An error from an execution that no longer holds this Member's current address is not its
      // runtime failure: recording it would let a stale generation report on a healthy origin.
      const source = this.recoveryExecutionForAgent(agent)
      if (source === undefined) return
      const message = error instanceof Error ? error.message : String(error)
      this.diagnostics.set(source, 'runtime', message)
      // Every occurrence is classified here, including verdicts the coordinator reports no state change for;
      // those are logged at diagnostic level to explain why no automatic recovery was scheduled.
      const kind = classifyRecoverableError(error)
      this.ctx.logger.debug(`agent-team: ${this.memberScope(source.memberId, agent.id)} reported an error classified as ${kind === undefined ? 'not automatically recoverable' : `recoverable ${kind}`}: ${message}`)
      this.recovery.onError(source, error)
      this.emitMemberPresenceChanged(member)
    })
    this.ctx.on('agent/status', ({ agent, status }) => {
      // The Harness-wide running set covers every Agent, Team or not, so it is maintained before any Team read.
      if (status === 'running') this.runningAgents.add(agent.id)
      else this.runningAgents.delete(agent.id)
      // Only a current address may change this Member's failures, idle record, or episode; another
      // address's edges would otherwise clear a failure it never proved.
      const source = this.recoveryExecutionForAgent(agent)
      if (source === undefined) return
      const member = this.memberForAgent(agent)
      if (member === undefined) return
      this.memberIdle.status(member.memberId, status, Date.now())
      if (status === 'running') {
        const recovered = this.diagnostics.clear(source, 'runtime')
        const preTurnRecovered = this.diagnostics.clear(source, 'preTurnCancellation')
        if (recovered || preTurnRecovered) this.invalidateMemberCoverage(member.memberId)
        this.emitMemberPresenceChanged(member)
        // A transition in flight delivers its own sequenced rederived Inbox
        // after any carried input; a status-driven steer would leapfrog it.
        // A Member that failed and now starts work again rederives its durable
        // Inbox as it enters recovery — N08's zero-push governs ordinary
        // running edges, not this failure-recovery reissue.
        if (!this.contextManagement.isTransitioning(source)) {
          this.notifyMember(agent, { kind: 'running', ...(recovered || preTurnRecovered ? { recoveryReissue: true as const } : {}) })
        }
      }
      // A turn that ends without an error closes any automatic recovery episode.
      // The idle transition is presence-affecting (working → available), so it wakes presence watchers like the running transition; otherwise cached Client rows keep showing the Member as working.
      if (status === 'idle') {
        this.acceptanceBoundaries.delete(agent)
        if (this.diagnostics.read(source)?.runtime === undefined) {
          this.recovery.onCleanTurnEnd(source)
        }
        this.emitMemberPresenceChanged(member)
      }
    })
    // A Team notice can be removed before the Agent opens `turn/start`.
    // `agent/inbox/spliced` deliberately carries no cancellation owner, so a
    // claimed notice is a normal consumed wake, while a discarded one the Host
    // did not itself retire is the narrowest Team-owned signal of a drop.
    this.ctx.on('agent/inbox/claimed', ({ agent, message }) => {
      this.pendingTeamWakes.delete(message.id)
      // A claim is the middle of the three-stage journey: the notice left the
      // durable queue but no `user/message` proves request input yet. Track it
      // so the turn's outcome names the exact stage — a completed turn
      // settles it, a blocked turn reports the claimed-never-admitted window.
      if (this.isTeamWake(message)) {
        const claimed = this.claimedTeamNotices.get(agent.id) ?? []
        const lane = noticeBindingOf(message)?.lane
        const carried = (message.source as { teamFacts?: Record<string, unknown> }).teamFacts
        const pairs = new Set<string>((carried === undefined ? [] : renderedBodyIdentitiesOf(carried) ?? [])
          .map(body => renderedBodyKey(body.messageRef, body.bodyDigest)))
        claimed.push(lane === undefined ? { id: message.id, pairs } : { id: message.id, lane, pairs })
        this.claimedTeamNotices.set(agent.id, claimed)
      }
    })
    this.ctx.on('agent/inbox/discarded', ({ agent, message }) => {
      // A discard this Host itself initiated is expected whatever tracked it: the
      // acceptance reminder is not in `pendingTeamWakes`, so this check must not
      // sit behind that lookup or the id would be retained forever.
      if (this.expectedInboxDiscards.delete(message.id)) return
      const pending = this.pendingTeamWakes.get(message.id)
      if (pending === undefined) return
      this.pendingTeamWakes.delete(message.id)
      const member = this.memberForAgent(agent)
      if (member === undefined || member.state !== 'enabled' || agent.id !== pending.sessionId) return
      // A superseded generation stays in the index while its Session is already refused,
      // and filing its cancellation would report a dead source on the healthy origin.
      const source = this.recoveryExecutionForAgent(agent)
      if (source === undefined || source.memberId !== pending.memberId) return
      this.diagnostics.set(source, 'preTurnCancellation', {
        class: 'runtime' as const,
        detail: 'Team wake was canceled before the Member started a turn; the Harness did not report a cancellation reason.',
        sessionId: pending.sessionId,
        source: 'agent/inbox/discarded',
        occurredAt: new Date().toISOString(),
      })
      this.emitMemberPresenceChanged(member)
    })
    // One actual completed turn is the only ordinary release candidate. Every
    // other end reason — step boundaries, tool returns, error, blocked,
    // aborted, max-tokens — neither releases nor arms. The attempt runs from a
    // fresh stack so the observer never blocks or awaits the Agent loop.
    this.ctx.on('session/event', (session, event) => {
      // A real admission — the claimed notice's `user/message` reaching the
      // log — closes the claim stage: only turns that end without one report
      // claimed-never-admitted.
      if (event.type === 'user/message') {
        const claimed = this.claimedTeamNotices.get(session.id)
        const id = (event.data as { id?: unknown }).id
        let admittedLane: NotificationLane | undefined
        if (claimed !== undefined && typeof id === 'string') {
          const index = claimed.findIndex(entry => entry.id === id)
          if (index >= 0) admittedLane = claimed.splice(index, 1)[0]?.lane
        }
        if (admittedLane !== undefined) this.releaseDeferredLane(session.id, admittedLane, 'admission')
        return
      }
      if (event.type !== 'turn/end') return
      for (const entry of this.executionOwners.entries()) {
        if (entry.handle.agent.session !== session) continue
        this.memberAdmission.releaseTurn(entry.handle.agent)
        // A turn that ends without admitting its claimed Team notices is the
        // claimed-never-admitted window: the notices left the durable queue,
        // no `user/message` exists, and the facts stay owed and unread. The
        // precise stage is named once per turn, never silently dropped.
        const claimed = this.claimedTeamNotices.get(session.id)
        this.claimedTeamNotices.delete(session.id)
        this.releaseDeferredLane(session.id, undefined, 'turn-end')
        if (claimed !== undefined && claimed.length > 0 && event.data.reason.kind !== 'completed') {
          this.ctx.logger.warn(`agent-team: ${claimed.length} claimed Team notice(s) (${claimed.map(entry => entry.id).join(', ')}) never reached request input: the turn ended '${event.data.reason.kind}' after the claim, so the notices are not admitted; the durable facts stay owed and unread, and the next rederivation presents them at most once per recovery`)
        }
        if (event.data.reason.kind === 'completed') this.ordinaryScheduler.onCompletedTurn(entry.key)
        return
      }
    })
    const storageDomain = this.openTeamStorage()
    const domain = await storageDomain.open(agentTeamDomainSpec)
    this.ctx.effect(() => async () => {
      let faulted = false
      try {
        this.accepting = false
        this.optionalTools.close()
        // Host shutdown must not depend on a turn that may never end: release
        // every wait (in-chain idle waits through the gate, boundary waits
        // through the runtime), so the chains below can drain to zero first.
        this.shutdown.resolve()
        this.shutdownController.abort({ kind: 'disposed' })
        this.memberRuntime.releaseTurnWaits()
        this.recovery.dispose()
        this.ordinaryScheduler.disposeAll()
        this.contextManagement.dispose()
        if (this.attachmentGcTimer !== undefined) clearInterval(this.attachmentGcTimer)
        this.attachmentGcTimer = undefined
        this.emitChanged()
        // Every lifecycle operation enqueued before `accepting` flipped is in
        // one of the two maps (new ones reject at enqueue), so this snapshot
        // drains them all.
        await Promise.all([...this.memberLifecycleTails.values(), ...this.additionLifecycleTails.values()])
        await Promise.allSettled([...this.toolSelectionWrites])
        await this.reminderEvaluationTail
        // The recovery verifications are Host-owned: the drain waits for every
        // in-flight confirmation so no result is left unowned at unload. Their
        // own guards decide what a settled result may still write.
        await Promise.all([...this.recoveryEffects].map(promise => promise.catch(() => {})))
        const owned = this.executionOwners.entries()
        await Promise.all(owned.map(entry => this.disposeWithWakeGuard(entry.handle)))
        for (const entry of owned) this.executionOwners.removeExact(entry.key, entry.handle)
        await this.optionalTools.dispose()
        this.optionalForbidden.clear()
        this.executionModels.disposeAll()
        this.notifications.disposeAll()
        this.memberRuntime.disposeAll()
        this.diagnostics.clearAll()
        this.runningAgents.clear()
        this.memberAdmission.dispose()
        await this.drainRouteWriters()
        this.claimedTeamNotices.clear()
        this.deferredLaneDeliveries.clear()
        await domain.close()
        await this.backend?.close()
      } catch (error) {
        faulted = true
        throw error
      } finally {
        this.sessionModelSubmission?.settleHostDisposal(faulted ? 'faulted' : 'released')
        this.sessionPromptAdmission?.settleHostDisposal(faulted ? 'faulted' : 'released')
      }
    }, 'agentTeam.dispose')
    this.domain = domain
    const ledger = new AgentTeamLedger(domain.table('operations'), {
      areFactsVisible: surfaceVisibilityProbe(memberId => this.executionHandleOfMember(memberId)?.agent),
      areMainEntriesVisible: (memberId, entries, projectRef) => {
        const agent = this.executionHandleOfMember(memberId)?.agent
        if (agent === undefined) return false
        const surface = visibleTeamSurface(agent)
        return entries.every(entry => isMainEntryOnSurface(surface, entry, projectRef))
      },
    })
    this.ledger = ledger
    for (const repeat of ledger.repeatedEntityRefs()) {
      this.ctx.logger.error(`agent-team: ledger repeats entity ref '${repeat.ref}' at operation '${repeat.operationId}' (sequence ${repeat.sequence}); loading from the recorded history`)
    }
    // Install the model-selection protection before any Team Session operation
    // can be admitted, and only open it once the ledger can answer a binding
    // query. The seam is registered on the Context that loads this Host (its
    // parent), so a Host reload keeps one accessor in place while this instance's
    // adapter detaches on dispose: a submission in the reload gap is refused, not
    // delegated to the original method.
    this.sessionModelSubmission = installSessionModelSubmissionAdapter(this.ctx, {
      classifier: () => ({
        classify: submission => this.classifyModelSubmission(submission),
      }),
      delegateTeamMember: async (request, memberId) => this.delegateMemberModelSubmission(request, memberId),
      log: message => this.ctx.logger.warn(`agent-team: ${message}`),
    })
    this.sessionModelSubmission.open()
    this.ctx.effect(() => () => this.sessionModelSubmission?.markDisposed(), 'agentTeam.sessionModelSubmission')
    this.sessionPromptAdmission = installSessionPromptAdmissionAdapter(this.ctx, {
      classifier: () => ({
        classify: submission => this.classifyPromptSubmission(submission.sessionId),
      }),
      admission: () => this.memberAdmission,
      budgetFor: target => this.concurrencyBudgetFor(target.memberId),
      log: message => this.ctx.logger.warn(`agent-team: ${message}`),
    })
    this.sessionPromptAdmission.open()
    this.ctx.effect(() => () => this.sessionPromptAdmission?.markDisposed(), 'agentTeam.sessionPromptAdmission')
    // A live Config edit in the constructor's window may have arrived before
    // the ledger existed; sync once here so @ matching starts from the stored
    // name.
    this.syncHumanHandle()
    this.migrateLegacyHostRow()
    const initialization = await ledger.initialize()
    if (initialization.committed) this.emitCommitted(initialization.value)
    this.startAttachmentGc(ledger)
    // One metadata listing serves every Member restore; per-member list calls
    // would repeat the same I/O linearly during startup.
    const persistedSessions = new Set((await this.persistedSessionHeaders()).map(snapshot => snapshot.header.id))
    await this.sweepWorkspaceParticipations(ledger)
    this.toolRegistryFingerprint = this.toolCatalogFingerprint()
    // Pre-unified adoption runs before any activation: the unified authority
    // must exist before the unified Remote editing opens for that Member, so
    // one deterministic request id per Member settles this boot's attempt (a
    // replay answers its stored record and appends nothing).
    await this.adoptPreUnifiedMembers(ledger)
    for (const member of ledger.listMembers()) {
      if (member.state === 'enabled') {
        // A swap that committed but never finished leaves no live handle to reveal it: startup derives the outstanding effects from the ledger and the registry's archive set.
        // A Workspace fault must not keep the Member from running, so activation still runs when the retire half cannot be finished.
        try {
          await this.finishMemberTransition(member.memberId, { knownSessions: persistedSessions })
        } catch (error) {
          this.ctx.logger.warn(`agent-team: could not finish the recorded Session transition for member '${member.handle}': ${error instanceof Error ? error.message : String(error)}`)
        }
        // Activation reads the binding as it stands NOW: finishing the
        // transition above may have moved the Member onto its successor, and
        // activating the row this loop was entered with would resume the
        // generation the ledger already retired.
        const current = ledger.getMember(member.memberId)
        if (current !== undefined && this.executionHandleOfMember(current.memberId) === undefined) {
          await this.activateMember(current, undefined, persistedSessions)
        }
      } else {
        // Every other durable state converges through the effect table its operation runs after commit, finishing a crash or failed call between commit and effect.
        // One Member's fault must not fail the boot: it is logged and retried at the next startup.
        try {
          await this.convergeMemberEffects(member)
        } catch (error) {
          this.ctx.logger.warn(`agent-team: could not converge member '${member.handle}' to its '${member.state}' state: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  /**
   * Lazy Workspace-deletion handling: deletion is detectable only through the registry (no event).
   * A dead non-default participation is withdrawn through the normal leave path; a dead default Workspace is left alone and the Member surfaces as unavailable.
   */
  private async sweepWorkspaceParticipations(ledger: AgentTeamLedger): Promise<void> {
    for (const member of ledger.listMembers()) {
      if (member.state === 'inactive' || member.state === 'archived') continue
      for (const workspaceId of ledger.workspacesOf(member.memberId)) {
        if (workspaceId === member.workspaceId || this.ctx.workspaceRegistry.get(workspaceId) !== undefined) continue
        this.ctx.logger.warn(`agent-team: workspace '${workspaceId}' is gone; withdrawing member '${member.handle}' from it`)
        try {
          await ledger.leaveWorkspace({ requestId: randomUUID() as AgentTeamRequestId, workspaceId, memberId: member.memberId, actor: agentTeamHumanActor() })
          await this.convergeAddressExecution(member.memberId, workspaceId)
        } catch (error) {
          this.ctx.logger.warn(`agent-team: failed to withdraw member '${member.handle}' from deleted workspace '${workspaceId}': ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  private async convergeAddressExecution(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): Promise<void> {
    // Stop the Agent before retiring the Binding: a stop that fails then leaves the durable row
    // active, which a retry can still act on, while the reverse order would record the address as
    // retired while it was still running.
    const key: WorkspaceExecutionKey = { memberId, workspaceId }
    const live = this.executionHandleAt(key)
    if (live !== undefined) await this.retireMemberGeneration(key, live, live.agent.id)
    const binding = this.requireLedger().executionBindingOf(memberId, workspaceId)
    if (binding === undefined || binding.state !== 'active') return
    await this.requireLedger().retireExecutionBinding({
      requestId: randomUUID() as AgentTeamRequestId, actor: agentTeamHostActor(), memberId, workspaceId,
      expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
    })
  }

  private optionalToolConflicts(memberId: AgentTeamMemberId): ReadonlySet<string> {
    const member = this.ledger?.getMember(memberId)
    if (member?.toolSelection?.authority === 'unified') {
      return REQUIRED_TOOL_NAMES
    }
    const key = member === undefined ? undefined : { memberId, workspaceId: member.workspaceId }
    const baseline = key === undefined
      ? REQUIRED_TOOL_NAMES
      : this.memberRuntime.baselineNames(key)
    return new Set([...baseline, ...this.optionalForbidden.get(memberId) ?? []])
  }

  private currentBaselineFacts(member: AgentTeamAgentMember) {
    const handle = this.executionHandleOfMember(member.memberId)
    const scope = handle === undefined ? undefined : scopeOf(handle.agent.ctx)
    if (scope === undefined) return undefined
    const presetScope = scopeParentOf(scope)
    if (presetScope === undefined) return undefined
    return this.baselineFactsAt(member, presetScope)
  }

  /** Baseline facts at a scope the caller already holds: the preset lease outlives the Member's Agent. */
  private baselineFactsAt(member: AgentTeamAgentMember, scope: ScopeKey) {
    const baseline = this.presetBaselines.atScope(member, scope)
    return baseline.outcome === 'complete' ? baseline.facts : undefined
  }

  /**
   * Adopt every still-pre-unified Member once per boot, before any of them
   * activates. The request id is deterministic per Member (`memberId` is the
   * durable identity), so the ledger's `byRequest` replay answers a restart's
   * second attempt with its stored record and appends nothing. A refused
   * baseline or a Host shutdown leaves the Member pre-unified: the old allow
   * and optional paths keep serving and nothing claims a lossless migration.
   */
  private async adoptPreUnifiedMembers(ledger: AgentTeamLedger): Promise<void> {
    for (const member of ledger.listMembers()) {
      if (member.state !== 'enabled') continue
      // A unified statement carries no proof: re-resolve the rows by name, digest and identity before activation.
      if (member.toolSelection?.authority === 'unified') {
        try {
          await this.enqueueLifecycle(member.memberId, () => this.readoptUnifiedToolProofs(member))
        } catch (error) {
          this.ctx.logger.warn(`agent-team: optional tool re-adoption for member '${member.handle}' did not complete: ${error instanceof Error ? error.message : String(error)}`)
        }
        continue
      }
      try {
        await this.enqueueLifecycle(member.memberId, () => this.adoptPreUnifiedMember(ledger, member))
      } catch (error) {
        // One Member's fault must not fail the boot: the Member stays
        // pre-unified and the old paths keep serving; the next startup retries.
        this.ctx.logger.warn(`agent-team: tool adoption for member '${member.handle}' did not complete: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  /** One startup adoption owned by the Member lifecycle chain and shutdown drain. */
  private async adoptPreUnifiedMember(ledger: AgentTeamLedger, member: AgentTeamAgentMember): Promise<void> {
    const requestId = `agent-team:tool-adoption:v1:${member.memberId}` as AgentTeamRequestId
    const resolved = await this.resolveStartupAdoption(member)
    if (!this.accepting) return
    const current = ledger.getMember(member.memberId)
    // A generation move between the listing and this re-read aborts the adoption.
    if (current === undefined || current.state !== 'enabled'
      || ledger.durableMemberSessionOf(current) !== ledger.durableMemberSessionOf(member)
      || current.toolSelection?.authority === 'unified') return
    const result = await ledger.adoptMemberToolSelection({
      requestId, actor: agentTeamHumanActor(), memberId: member.memberId,
      expectedSelectionVersion: member.toolSelection?.version ?? 0 as AgentTeamToolSelectionVersion,
      allowSnapshot: [...member.capabilities?.tools?.allow ?? []],
      baseline: resolved.resolution.baseline, grants: resolved.resolution.grants,
      legacyGrants: resolved.resolution.legacyGrants,
    })
    if (result.committed && result.value.kind === 'adopted') {
      this.emitCommitted(result.value.receipt)
      this.invalidateToolCatalog()
      this.optionalTools.adoptBaselineFacts(member.memberId, resolved.facts)
    }
    if (result.value.kind === 'adopted' || result.value.kind === 'unchanged') {
      // The unified authority took over before this Member's Agent exists:
      // scheduling here is a no-op until activation mounts one, and the
      // activation's own `schedule` covers the mounted generation.
      this.scheduleOptionalTools(member.memberId)
    }
  }

  private async readoptUnifiedToolProofs(member: AgentTeamAgentMember): Promise<void> {
    if ((member.toolSelection?.grants.length ?? 0) === 0) return
    await using lease = await this.presetBaselines.acquire(member)
    if (!this.accepting) return
    this.optionalTools.adoptSavedGrants(member, lease.baseline)
  }

  /**
   * Resolve one pre-unified Member's adoption facts at startup: the preset
   * scope's real baseline rows plus the Member's saved grants with their
   * exact runtime proofs (the optional tools' own proof table, from the same
   * process that decoded them).
   */
  private async resolveStartupAdoption(member: AgentTeamAgentMember): Promise<{
    readonly resolution: AgentTeamAdoptionResolution
    readonly facts: AgentTeamPresetBaselineFacts
  }> {
    await using lease = await this.presetBaselines.acquire(member)
    const facts = lease.baseline
    if (facts.outcome === 'refused') {
      return { resolution: { baseline: { outcome: 'refused', reason: facts.reason }, grants: [], legacyGrants: [] }, facts }
    }
    const resolution = resolveAdoption({
      capabilities: member.capabilities,
      savedSelection: member.toolSelection,
      baseline: () => facts.facts,
      requiredNames: REQUIRED_TOOL_NAMES,
      expectedPresetId: member.presetId,
      legacyProofs: this.optionalTools.proofTable(member.memberId),
      globalDefinition: name => this.ctx.tools.get(name),
      observer: observerFor(),
    })
    return { resolution, facts }
  }

  /**
   * Whether one Member Session has durable persisted content, decided through {@link SessionPersistence.stat}:
   * it reports a still-draining session via its pending header, so a resume racing a suspend's final flush cannot fork a fresh generation over it.
   */
  private async sessionPersisted(sessionId: SessionId): Promise<boolean> {
    return this.sessionReader.exists(sessionId)
  }

  /**
   * Decide whether one Session model-selection submission belongs to a current
   * Team Member: a live Agent on exactly that Session counts only while the
   * Member is enabled and its origin Binding is active on that same Session; a
   * Session no handle claims refuses when any Binding or stored snapshot records it.
   *
   * @param submission - the Session and the carrier-reported principal.
   * @returns the verdict; `refused` rather than a guess when nothing is proven.
   */
  private classifyModelSubmission(submission: SessionModelSubmission): SessionModelSubmissionVerdict {
    const ledger = this.ledger
    if (ledger === undefined) return { kind: 'refused', reason: 'the Team ledger is not open yet' }
    // The live handle is the authority: a stored row alone cannot prove the
    // Session currently bound to it is this Member's running generation.
    for (const entry of this.executionOwners.entries()) {
      const memberId = entry.key.memberId
      if (entry.handle.agent.session.id !== submission.sessionId) continue
      const member = ledger.getMember(memberId)
      if (member === undefined) return { kind: 'refused', reason: 'the live binding has no durable Member' }
      if (member.state !== 'enabled') {
        return { kind: 'refused', reason: `the Member is ${member.state}` }
      }
      if (this.currentOriginBindingFor(memberId, submission.sessionId) === undefined) {
        return { kind: 'refused', reason: 'the live Session is not the Member\'s current origin execution' }
      }
      return { kind: 'team-member', memberId }
    }
    // A stored snapshot or origin Binding names it: a Member's without a live generation.
    const recorded = ledger.listMembers().find(member =>
      ledger.storedSessionOf(member.memberId) === submission.sessionId
      || ledger.executionBindingOf(member.memberId, member.workspaceId)?.currentSessionId === submission.sessionId)
    if (recorded !== undefined) {
      return { kind: 'refused', reason: `the Session belongs to Member '${recorded.handle}' but no live Agent holds it` }
    }
    return { kind: 'ordinary' }
  }

  private classifyPromptSubmission(sessionId: SessionId): SessionPromptAdmissionVerdict {
    const ledger = this.ledger
    if (ledger === undefined) return { kind: 'refused', reason: 'the Team ledger is not open yet' }
    for (const entry of this.executionOwners.entries()) {
      if (entry.handle.agent.session.id !== sessionId) continue
      const { memberId, workspaceId } = entry.key
      const member = ledger.getMember(memberId)
      if (member === undefined) return { kind: 'refused', reason: 'the live binding has no durable Member' }
      if (member.state !== 'enabled') return { kind: 'refused', reason: `the Member is ${member.state}` }
      if (!ledger.participatesIn(memberId, workspaceId)) {
        return { kind: 'refused', reason: 'the live Session runs at a Workspace the Member no longer participates in' }
      }
      if (this.currentWorkspaceBindingFor(memberId, workspaceId, sessionId) === undefined) {
        return { kind: 'refused', reason: 'the live Session is not its address\'s current execution' }
      }
      return { kind: 'team-member', memberId, key: entry.key, agent: entry.handle.agent }
    }
    const recorded = ledger.listMembers().find(member =>
      ledger.storedSessionOf(member.memberId) === sessionId
      || ledger.executionBindingOf(member.memberId, member.workspaceId)?.currentSessionId === sessionId)
    if (recorded !== undefined) {
      return { kind: 'refused', reason: `the Session belongs to Member '${recorded.handle}' but no live Agent holds it` }
    }
    return { kind: 'ordinary' }
  }

  private concurrencyBudgetFor(memberId: AgentTeamMemberId): MemberConcurrencyBudget | undefined {
    const ledger = this.ledger
    if (ledger === undefined) return undefined
    const desired = ledger.desiredProfileOf(memberId)
    if (desired === undefined) return { kind: 'unlimited' }
    const revision = ledger.profileRevisionOf(desired.revisionId)
    if (revision === undefined) return undefined
    const effective = resolveEffectiveProfile({
      revision: { revisionId: revision.revisionId, config: revision.config },
      policies: { host: {} },
    })
    if (effective.kind === 'rejected') return undefined
    const policy = effective.config.concurrency.maxParallelAttempts
    if (policy.kind === 'unset') return { kind: 'unlimited' }
    return { kind: 'limited', maxParallelAttempts: policy.value }
  }

  private admitNewTurn(agent: Agent, start: () => void, site: string): MemberConcurrencyOutcome {
    const key = this.executionOwners.forAgent(agent)?.key
    if (key === undefined) {
      const detail = 'no live execution address holds this Agent, so its Member budget cannot be charged'
      this.ctx.logger.warn(`agent-team: ${site} did not start a new turn for session '${agent.id}': budget-unavailable — ${detail}; the committed fact stands and stays owed`)
      return { kind: 'refused', reason: 'budget-unavailable', detail }
    }
    const outcome = this.memberAdmission.startNewTurn({
      key,
      agent,
      budget: this.concurrencyBudgetFor(key.memberId),
      start,
    })
    if (outcome.kind === 'refused') {
      this.ctx.logger.warn(`agent-team: ${site} did not start a new turn for ${this.memberScope(key.memberId, agent.id)}: ${outcome.reason} — ${outcome.detail}; the committed fact stands, the failure belongs to this address, and no other address is asked to carry it`)
    }
    return outcome
  }

  private admitDelivery(agent: Agent, start: () => void, site: string): MemberConcurrencyOutcome {
    return agent.status === 'running'
      ? this.memberAdmission.startExistingTurn(start)
      : this.admitNewTurn(agent, start, site)
  }

  /**
   * Route one Member's model submission to its durable target, using the same
   * submission logic as the edit entry. A legacy entry carries no requestId or
   * expected version, so none is invented: the Host mints the record's identity
   * and submits without a fence, and same-value suppression keeps repeats from
   * moving the version. `applied` stays false — no real ordinary request has
   * proven the route.
   *
   * @param request - the original submission request, carried through unchanged.
   * @param memberId - the Member the binding proved.
   * @returns the Team-side result for this submission.
   */
  private async delegateMemberModelSubmission(request: unknown, memberId: string): Promise<unknown> {
    const member = this.requireLedger().getMember(memberId as AgentTeamMemberId)
    if (member === undefined) throw new Error(`Agent Member '${memberId}' no longer exists`)
    const selection = modelSelectionOf(request)
    if (selection === undefined) throw new Error('the model selection request carries no provider/model pair')
    await this.assertModelRoute(selection)
    const outcome = await this.enqueueLifecycle(member.memberId, async () => {
      // The fence input reads inside the serialized chain, so a concurrent
      // edit-entry acceptance cannot turn a fresh legacy submission into a
      // conflict; legacy entries do not fence.
      const { targetVersion } = this.requireLedger().modelTargetOf(member.memberId)
      const result = await this.requireLedger().submitMemberModelTarget({
        requestId: `agent-team:model-target:${randomUUID()}` as AgentTeamRequestId,
        memberId: member.memberId,
        model: selection,
        expectedTargetVersion: targetVersion,
        actor: agentTeamHumanActor(),
      })
      if (result.committed && (result.value.kind === 'accepted' || result.value.kind === 'unchanged')) {
        const current = this.requireLedger().getMember(member.memberId)
        const key = current === undefined ? undefined : { memberId: current.memberId, workspaceId: current.workspaceId }
        const actualAgent = key === undefined ? undefined : this.executionHandleFor(key)?.agent
        if (key !== undefined) this.writeModelEcho(key, actualAgent, selection)
      }
      if (result.committed && result.value.kind === 'accepted') this.emitCommitted(result.value.operationReceipt)
      return result.value
    })
    if (outcome.kind === 'rejected') throw new Error(`the model selection submission was rejected: ${outcome.reason}`)
    return Object.freeze({
      memberId: member.memberId,
      accepted: Object.freeze({ ...selection }),
      applied: false,
    })
  }

  private executionMemberForAgent(agent: Agent): AgentTeamMemberExecutionView | undefined {
    const member = this.memberForAgent(agent)
    if (member === undefined) return undefined
    const key = this.executionOwners.forAgent(agent)?.key ?? { memberId: member.memberId, workspaceId: member.workspaceId }
    const resolved = this.resolveActivationSource(member.memberId, key)
    if (resolved.kind !== 'ready') return undefined
    const sessionId = this.activationSourceSession(member.memberId, resolved.source, key)
    return sessionId === undefined ? undefined : Object.freeze({ ...member, sessionId })
  }

  /** Resolve one exact live Agent to its durable Team Member; forks do not inherit identity. */
  memoryForAgent(agent: Agent, request: TeamMemoryRequest, signal: AbortSignal): Promise<TeamMemoryResult> {
    return this.memoryHost.execute(agent, request, signal)
  }

  private memoryPluginMount: Promise<void> | undefined

  private mountMemoryPlugin(): Promise<void> {
    this.memoryPluginMount ??= Promise.resolve(this.ctx.plugin(TeamMemoryPlugin, {
      port: createHostMemoryQualification(this.ctx, 'team_memory'),
    })).then(() => undefined, error => {
      this.ctx.logger.warn(`agent-team: the private memory sub-plugin did not mount: ${(error as Error).message}`)
    })
    return this.memoryPluginMount
  }

  memberForAgent(agent: Agent): AgentTeamAgentMember | undefined {
    const entry = this.executionOwners.forAgent(agent)
    return entry === undefined ? undefined : this.requireLedger().getMember(entry.key.memberId)
  }

  members(addressWorkspaceId?: WorkspaceId): readonly AgentTeamAgentMemberStatus[] {
    return this.requireLedger().listMembers().map(member => this.memberStatus(member, addressWorkspaceId))
  }

  /** Read-only navigation lookup for branded Task refs found in message bodies. */
  @Remote('resolveTaskRefs')
  resolveTaskRefs(request: AgentTeamResolveTaskRefsRequest): AgentTeamResolveTaskRefsResult {
    this.requireWorkspace(request.workspaceId)
    const seen = new Set<AgentTeamTaskRef>()
    const taskRefs = request.taskRefs.filter(taskRef => {
      if (seen.has(taskRef)) return false
      seen.add(taskRef)
      return true
    })
    return Object.freeze({ resolved: Object.freeze(this.requireLedger().resolveTaskRefs(request.workspaceId, taskRefs)) })
  }

  /** Read-only navigation lookup for branded Thread refs found in message bodies. */
  @Remote('resolveThreadRefs')
  resolveThreadRefs(request: AgentTeamResolveThreadRefsRequest): AgentTeamResolveThreadRefsResult {
    this.requireWorkspace(request.workspaceId)
    const seen = new Set<AgentTeamThreadRef>()
    const threadRefs = request.threadRefs.filter(threadRef => {
      if (seen.has(threadRef)) return false
      seen.add(threadRef)
      return true
    })
    return Object.freeze({ resolved: Object.freeze(this.requireLedger().resolveThreadRefs(request.workspaceId, threadRefs)) })
  }

  /** Read-only lookup resolving each reply's parent into its author and excerpt. */
  @Remote('resolveMessageRefs')
  resolveMessageRefs(request: AgentTeamResolveMessageRefsRequest): AgentTeamResolveMessageRefsResult {
    this.requireWorkspace(request.workspaceId)
    const seen = new Set<AgentTeamMessageRef>()
    const messageRefs = request.messageRefs.filter(messageRef => {
      if (seen.has(messageRef)) return false
      seen.add(messageRef)
      return true
    })
    return Object.freeze({ resolved: Object.freeze(this.requireLedger().resolveMessageRefs(request.workspaceId, messageRefs)) })
  }

  @Remote('members')
  membersForClient(request: AgentTeamMembersRequest): readonly AgentTeamClientMemberStatus[] {
    if (request.workspaceId !== undefined) this.requireWorkspace(request.workspaceId)
    const ledger = this.requireLedger()
    return this.members(request.workspaceId)
      .filter(status => request.workspaceId === undefined || ledger.participatesIn(status.member.memberId, request.workspaceId))
      .map(({ member: { privateMemoryPath: _privateMemoryPath, ...member }, ...status }) => {
        const workspaceIds = ledger.workspacesOf(member.memberId)
        const execution = request.workspaceId === undefined ? undefined : this.executionStatusFor(member.memberId, request.workspaceId)
        return Object.freeze({
          ...status,
          member: Object.freeze(member),
          workspaceIds,
          sessions: this.memberSessionsOf(member.memberId, workspaceIds),
          ...(execution === undefined ? {} : { execution }),
        })
      })
  }

  private recoveryStrategyAt(address: WorkspaceExecutionKey, status: AgentTeamClientExecutionStatus, memberState: 'enabled' | 'suspended' | 'inactive' | 'archived', stranded: boolean): RecoveryStrategy {
    const ledger = this.requireLedger()
    const binding = ledger.executionBindingOf(address.memberId, address.workspaceId)
    if (binding === undefined) return memberState === 'enabled' && status.presence === 'error' ? 'resume' : undefined
    if (binding.state === 'suspended' || binding.state === 'retired') return undefined
    if (binding.state === 'discarded') return 'new-session'
    if (status.diagnostic?.class === 'route-admission-paused') return 'new-session'
    if (this.openRouteAttemptOf(address) !== undefined) return 'new-session'
    const failure = status.diagnostic?.class
    if (failure === undefined) return stranded ? 'resume' : undefined
    return RESUMABLE_FAILURES.has(failure) ? 'resume' : 'new-session'
  }

  private needsFreshSessionAt(address: WorkspaceExecutionKey): boolean {
    return this.executionStatusFor(address.memberId, address.workspaceId).strategy === 'new-session'
  }

  private compositionFailureOf(agent: Agent | undefined): AgentTeamMemberDiagnostic | undefined {
    return agent !== undefined && this.ctx.agentPresets.composedPreset(agent.ctx) === undefined
      ? Object.freeze({ class: 'preset-composition' as const, detail: ORPHANED_MEMBER_DIAGNOSTIC })
      : undefined
  }

  private executionStatusFor(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamClientExecutionStatus {
    const key: WorkspaceExecutionKey = { memberId, workspaceId }
    const ledger = this.requireLedger()
    const binding = ledger.executionBindingOf(memberId, workspaceId)
    const actual = this.actualExecutionAgentAt(key)
    const held = this.executionOwners.lookup(key)?.handle
    const reset = ledger.memberSessionResetOf(memberId, workspaceId)
    const composition = actual === undefined ? undefined : this.compositionFailureOf(actual)
    const memberState = ledger.getMember(memberId)?.state ?? 'inactive'
    const rollover = binding?.state === 'active' && actual === undefined && held !== undefined && held.agent.session.id !== binding.currentSessionId
    const projected = projectWorkspaceExecution({
      workspaceId,
      memberState,
      binding,
      actualStatus: actual?.status,
      rollover,
      diagnostics: this.diagnostics.read(key),
      noticeStop: this.noticeStopTextOf(key),
      ...(composition === undefined ? {} : { compositionFailure: composition }),
      ...(reset === undefined ? {} : { lastReset: reset }),
    })
    // Every reason this address names carries the retry that heals it, and an address holding a binding with no running agent keeps that retry too.
    const stranded = memberState === 'enabled' && binding?.state === 'active' && actual === undefined && !rollover
    const strategy = this.recoveryStrategyAt(key, projected, memberState, stranded)
    return strategy === undefined ? projected : Object.freeze({ ...projected, strategy })
  }

  private noticeStopTextOf(key: WorkspaceExecutionKey): string | undefined {
    const stop = this.notifications.read(key, this.executionOwners.lookup(key)?.handle.agent)?.stop
    if (stop === undefined) return undefined
    const text = (Object.entries(stop.stages) as Array<[NotificationStopStage, NotificationStopStageDetail | undefined]>)
      .filter(([, detail]) => detail !== undefined)
      .map(([stage, detail]) => `${stage}: ${detail!.detail}`).join(' | ')
    return text === '' ? undefined : text
  }

  private memberSessionsOf(memberId: AgentTeamMemberId, workspaceIds: readonly WorkspaceId[]): readonly AgentTeamClientMemberSession[] {
    const ledger = this.requireLedger()
    const sessions: AgentTeamClientMemberSession[] = []
    for (const workspaceId of workspaceIds) {
      const binding = ledger.executionBindingOf(memberId, workspaceId)
      if (binding === undefined) continue
      sessions.push(Object.freeze({ workspaceId, sessionId: binding.currentSessionId, state: binding.state, started: true }))
    }
    return Object.freeze(sessions)
  }

  /** Emit a current baseline, then coalesced invalidations until canceled. */
  @Remote({ mode: 'stream' })
  async * changes(request: AgentTeamChangesRequest, signal?: AbortSignal): AsyncIterable<AgentTeamChangesResult> {
    const scope = this.validateChangeScope(request.scope)
    let pending: number | undefined
    let resume: (() => void) | undefined
    const waiter: ChangeWaiter = {
      scope,
      wake: version => {
        pending = version
        resume?.()
      },
    }
    const onAbort = (): void => { resume?.() }
    if (signal?.aborted || !this.accepting) return
    this.changeWaiters.add(waiter)
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      // Listen before yielding so a commit during the consumer's read is kept.
      yield { version: this.changeVersionOf(scope) }
      while (!signal?.aborted && this.accepting) {
        if (pending === undefined) await new Promise<void>(resolve => { resume = resolve })
        resume = undefined
        if (signal?.aborted || !this.accepting) return
        if (pending !== undefined) {
          const version = pending
          pending = undefined
          yield { version }
        }
      }
    } finally {
      this.changeWaiters.delete(waiter)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  /** Return durable Team status without issuing a model request or a storage write. */
  status(): AgentTeamStatus {
    return this.requireLedger().status()
  }

  @Remote('createProject')
  async createProject(request: AgentTeamCreateProjectRequest): Promise<AgentTeamCreateProjectResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const ledger = this.requireLedger()
    if (!ledger.hasCommitted(request.requestId)) this.assertProjectMembersAvailable(request.memberIds)
    const result = await ledger.createProject({ ...request, actor: agentTeamHumanActor() })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /** Human rename of one Project's display facts; identity refs are immutable. */
  @Remote('updateProject')
  async updateProject(request: AgentTeamUpdateProjectRequest): Promise<AgentTeamUpdateProjectResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().updateProject({ ...request, actor: agentTeamHumanActor() })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /**
   * Archive one Project: hidden from every surface with all facts kept. Member sessions stay live,
   * active Claims on its Threads release, and affected Members' Attention clears.
   */
  @Remote('archiveProject')
  async archiveProject(request: AgentTeamArchiveProjectRequest): Promise<AgentTeamArchiveProjectResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().archiveProject({ ...request, actor: agentTeamHumanActor() })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /** Human grant of Project ownership to one Agent Member of the Project's Workspace. */
  @Remote('addProjectOwner')
  async addProjectOwner(request: AgentTeamProjectOwnerRequest): Promise<AgentTeamProjectOwnerResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().addProjectOwner({ ...request, actor: agentTeamHumanActor() })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /** Human withdrawal of one Agent Member's Project ownership; the Human owner cannot be removed. */
  @Remote('removeProjectOwner')
  async removeProjectOwner(request: AgentTeamProjectOwnerRequest): Promise<AgentTeamProjectOwnerResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().removeProjectOwner({ ...request, actor: agentTeamHumanActor() })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  private async assertForkedPrefix(created: AgentHandle, throughSeq: number, memberId: AgentTeamMemberId): Promise<AgentTeamInheritedPrefix> {
    const read = await this.sessionReader.read(created.agent.session.id)
    if (!read.ok) throw new Error(`Agent Member '${memberId}' forked but its new Session cannot be read back: ${read.failure.kind}: ${read.failure.detail}`)
    const inherited = inheritedPrefixOfSession(read.inspection.inheritedEventCount)
    const marker = read.inspection.events[throughSeq + 1]
    const marked = marker?.type === 'session/end-seed' && (marker.data as { inherited?: unknown }).inherited === true
    if (Number(inherited.throughSeq) !== throughSeq || !marked) {
      throw new Error(`Agent Member '${memberId}' forked to ${throughSeq} but its stored Session inherited ${inherited.throughSeq} with ${marker?.type ?? 'no event'} at ${throughSeq + 1}`)
    }
    return inherited
  }

  private assertForkSourceHolder(ledger: AgentTeamLedger, request: AgentTeamAddMemberRequest): void {
    const fork = request.fork!
    const taskRef = request.attempt!.taskRef
    const source = ledger.listMembers().find(member =>
      ledger.storedSessionOf(member.memberId) === fork.sourceSessionId
      || ledger.executionBindingOf(member.memberId, member.workspaceId)?.currentSessionId === fork.sourceSessionId
      || ledger.wasRecycledOriginSessionOf(member.memberId, fork.sourceSessionId))
    if (source === undefined) return
    if (ledger.taskContext(taskRef)?.attempts.some(entry => entry.memberId === source.memberId) !== true) return
    throw new Error(`Member creation cannot fork Session '${fork.sourceSessionId}' of Member '${source.memberId}': that Member already holds an Attempt on Task '${taskRef}'`)
  }

  private async forkSeedOf(fork: { readonly sourceSessionId: SessionId; readonly throughSeq: number }): Promise<{ readonly seed: readonly SessionEvent[]; readonly throughSeq: number }> {
    const read = await this.sessionReader.read(fork.sourceSessionId)
    if (!read.ok) throw new Error(`the fork source Session '${fork.sourceSessionId}' cannot be read: ${read.failure.kind}: ${read.failure.detail}`)
    const events = read.inspection.events
    if (events.length === 0) throw new Error(`the fork source Session '${fork.sourceSessionId}' holds no events, so it has no prefix to inherit`)
    if (!Number.isSafeInteger(fork.throughSeq) || fork.throughSeq < 0 || fork.throughSeq >= events.length) {
      throw new Error(`the fork boundary ${fork.throughSeq} is outside the ${events.length} events of Session '${fork.sourceSessionId}'`)
    }
    return { seed: buildForkSeed(events, SessionSeq(fork.throughSeq)), throughSeq: fork.throughSeq }
  }

  /** Create a durable Member and atomically grant its declared initial Projects. */
  @Remote('addMember')
  async addMember(request: AgentTeamAddMemberRequest): Promise<AgentTeamAddMemberResult> {
    return this.enqueueAddition(request.requestId, () => this.createMember(request))
  }

  @Remote('addMemberFromProfile')
  async addMemberFromProfile(request: AgentTeamAddMemberFromProfileRequest): Promise<AgentTeamAddMemberFromProfileResult> {
    if (!this.isToolSelectionHuman()) return { kind: 'rejected', reason: 'unauthorized' }
    if (!this.accepting || this.ledger === undefined) return { kind: 'rejected', reason: 'host-not-ready' }
    if (request.handle.trim() === '') return { kind: 'rejected', reason: 'invalid-request' }
    const source = this.requireLedger().profileRevisionOf(request.profileRevisionId)
    if (source === undefined) return { kind: 'rejected', reason: 'revision-unavailable' }
    if (source.profileId.startsWith('profile:member:')) return { kind: 'rejected', reason: 'revision-unavailable' }
    if (!await this.presetAvailable(source.config.preset)) return { kind: 'rejected', reason: 'preset-unavailable' }
    try {
      const value = await this.enqueueAddition(request.requestId, () => this.createMemberFromProfile(request, source))
      return { kind: 'accepted', value }
    } catch (error) {
      if (error instanceof AgentTeamProfileRevisionUnavailableError) return { kind: 'rejected', reason: 'revision-unavailable' }
      throw error
    }
  }

  private async createMemberFromProfile(request: AgentTeamAddMemberFromProfileRequest,
    source: { readonly config: AgentTeamAgentProfileConfig }): Promise<AgentTeamAddMemberResult> {
    const config = source.config
    const chosen = request.model ?? config.model
    const model = chosen.kind === 'pinned'
      ? { provider: chosen.provider, model: chosen.model,
          ...(chosen.reasoningEffort === undefined ? {} : { reasoningEffort: chosen.reasoningEffort as ReasoningEffortId }) }
      : undefined
    const capabilities = capabilitiesFromConfig(config)
    const description = request.description.trim() === '' && config.persona.trim() !== ''
      ? config.persona.trim()
      : request.description
    const derived: AgentTeamAddMemberRequest = {
      requestId: request.requestId, workspaceId: request.workspaceId, handle: request.handle,
      description, projectRefs: request.projectRefs, presetId: config.preset,
      ...(model === undefined ? {} : { model }),
      ...(capabilities === undefined ? {} : { capabilities }),
    }
    return this.createMember(derived, undefined, {
      sourceRevisionId: request.profileRevisionId,
      ...(request.model === undefined ? {} : { modelOverride: request.model }),
    })
  }

  /**
   * The second way a Member is born: from a recorded Checkpoint and the manifest of what it actually received, with no
   * inherited transcript. It shares the one creation path with `addMember` — same `agents.create` call, same `setup` —
   * and differs only in what `setup` registers: a bounded context snapshot, never a seed.
   */
  @Remote('checkpointSpawn')
  async checkpointSpawn(request: AgentTeamCheckpointSpawnRequest): Promise<AgentTeamAddMemberResult> {
    return this.enqueueAddition(request.requestId, async () => {
      const recorded = await this.requireLedger().recordTaskManifest({
        requestId: `${request.requestId}:manifest` as AgentTeamRequestId,
        workspaceId: request.workspaceId,
        taskRef: request.taskRef,
        actor: agentTeamHostActor(),
        manifest: request.manifest,
      })
      if (!recorded.committed) throw new Error(`Inclusion Manifest '${request.manifest.manifestId}' was refused`)
      return this.createMember(request, request.manifest)
    })
  }

  private async createMember(request: AgentTeamAddMemberRequest, spawn?: AgentTeamInclusionManifest, initialProfile?: { readonly sourceRevisionId: AgentTeamProfileRevisionId }): Promise<AgentTeamAddMemberResult> {
    return (async () => {
      const workspace = this.requireWorkspace(request.workspaceId)
      await this.assertModelRoute(request.model)
      // The pre-check is not a token: creation re-resolves the real route itself.
      const creationRoute = request.model ?? this.ctx.agentDefaultModel.currentSelection()
      const resolvedCreation = await this.probeModelRoute(creationRoute)
      // A Host that mounts no LLM service has nothing to resolve against.
      if (!resolvedCreation.ok && this.ctx.get('llm') !== undefined) {
        throw new Error(`the model route '${creationRoute.provider}/${creationRoute.model}' cannot be resolved: ${resolvedCreation.detail}`)
      }
      const fork = request.fork === undefined ? undefined : await this.forkSeedOf(request.fork)
      const memberId = `member:${randomUUID()}` as AgentTeamMemberId
      const creationSessionId = creationSessionOf(request.requestId)
      const member: AgentTeamAgentMember = Object.freeze({
        memberId,
        workspaceId: request.workspaceId,
        handle: request.handle,
        description: request.description,
        presetId: request.presetId,
        ...(request.model === undefined ? {} : { model: Object.freeze({ ...request.model }) }),
        ...(request.capabilities === undefined ? {} : { capabilities: Object.freeze(deepCopyCapabilities(request.capabilities)) }),
        privateMemoryPath: dshHomePath('agent-team', 'members', memberMemoryDirectoryName(memberId)),
        state: 'enabled',
      })
      const ledger = this.requireLedger()
      if (request.fork !== undefined && request.attempt !== undefined) this.assertForkSourceHolder(ledger, request)
      // Creation carries the Host's full baseline resolution in the same
      // operation: the preset scope's real facts resolve once here, a refused
      // baseline creates nothing (the ledger refuses the whole operation), and
      // a complete one mints the identity-proven grants at version 1.
      const baseline = await this.resolveCreationBaseline(member)
      const result = await ledger.addMember({ ...request, actor: agentTeamHumanActor(), member, sessionId: creationSessionId, baseline: baseline.resolution, ...(initialProfile === undefined ? {} : { initialProfile }) })
      if (result.committed) {
        this.emitCommitted(result.value.receipt)
        this.optionalTools.adoptBaselineFacts(member.memberId, baseline.facts)
      }
      const stored = result.value.member
      if (this.executionHandleOfMember(stored.memberId) === undefined) {
        const spawnOption = spawn === undefined ? undefined : { spawn: { manifest: spawn } }
        await this.activateMember(stored, workspace.path, undefined, undefined, spawnOption ?? (fork === undefined
          ? undefined
          : { forkSeed: { seed: fork.seed, inheritedEventCount: SessionLogOffset(fork.throughSeq + 1) } }))
      }
      // Creation seeds exactly the creation Workspace participation; attach it
      // here (like membersForClient) so the Client never synthesizes it.
      const workspaceIds = ledger.workspacesOf(stored.memberId)
      const forkedSession = fork === undefined ? undefined : this.executionHandleOfMember(stored.memberId)
      const inheritedPrefix = forkedSession === undefined ? undefined : await this.assertForkedPrefix(forkedSession, fork!.throughSeq, stored.memberId)
      if (inheritedPrefix !== undefined && request.attempt !== undefined) {
        const recorded = await ledger.recordTaskAttempt({
          requestId: `${request.requestId}:attempt` as typeof request.requestId,
          workspaceId: request.workspaceId,
          taskRef: request.attempt.taskRef,
          actor: agentTeamHostActor(),
          attempt: {
            attemptId: `attempt:${randomUUID()}`,
            checkpointId: request.attempt.checkpointId,
            profileRevisionId: request.attempt.profileRevisionId,
            memberId: stored.memberId,
            kind: request.attempt.kind,
            candidateRevision: request.attempt.candidateRevision,
            inheritedPrefix,
            status: 'running',
          },
        })
      }
      return Object.freeze({
        receipt: result.value.receipt, status: this.memberStatus(stored), workspaceIds,
        sessions: this.memberSessionsOf(stored.memberId, workspaceIds),
        ...(inheritedPrefix === undefined ? {} : { inheritedPrefix }),
      })
    })()
  }

  /**
   * Resolve the creation-time baseline for one Member about to be created: the per-row
   * facts carry each row's own Loader entry id and digest, verified by the same
   * derivation the runtime mounts. A birth has no history, so the `team-member` preset
   * is born into its declared defaults — never the adoption path, which keeps a saved
   * selection. Any row that cannot prove its stable identity refuses (zero creation).
   */
  private async resolveCreationBaseline(member: AgentTeamAgentMember): Promise<{
    readonly resolution: AgentTeamBaselineResolution
    readonly facts: AgentTeamPresetBaselineFacts
  }> {
    await using lease = await this.presetBaselines.acquire(member)
    const facts = lease.baseline
    if (facts.outcome === 'refused') {
      return { resolution: { outcome: 'refused', reason: facts.reason }, facts }
    }
    const declared = declaredDefaultsFor(member)
    const resolved = resolveAdoption({
      capabilities: member.capabilities,
      savedSelection: undefined,
      baseline: () => {
        if (member.capabilities?.tools?.allow !== undefined) return facts.facts
        return declared === undefined ? facts.facts : facts.facts.filter(fact => declared.has(fact.name))
      },
      requiredNames: REQUIRED_TOOL_NAMES,
      expectedPresetId: member.presetId,
      globalDefinition: name => this.ctx.tools.get(name),
      observer: observerFor(),
    })
    return { resolution: resolved.baseline, facts }
  }

  /** Commit suspended intent, then dispose the owned AgentHandle; the Session stays. */
  async suspendMember(request: AgentTeamSetMemberStateRequest): Promise<AgentTeamMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      const result = await this.requireLedger().suspendMember({ ...request, actor: agentTeamHumanActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      await this.convergeMemberEffects(result.value.member)
      return Object.freeze({ receipt: result.value.receipt, status: this.memberStatus(result.value.member) })
    })
  }

  async suspendMemberAt(request: AgentTeamSetWorkspaceExecutionStateRequest): Promise<AgentTeamMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      const key = { memberId: request.memberId, workspaceId: request.workspaceId }
      const result = await this.requireLedger().suspendExecutionBinding({ ...request, actor: agentTeamHostActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      const handle = this.executionHandleAt(key)
      if (handle !== undefined) {
        await this.disposeWithWakeGuard(handle)
        this.removeExecutionHandleExact(key, handle)
      }
      return this.executionAddressResult(request.memberId, result.value.receipt)
    })
  }

  async resumeMemberAt(request: AgentTeamSetWorkspaceExecutionStateRequest): Promise<AgentTeamMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      const result = await this.requireLedger().resumeExecutionBinding({ ...request, actor: agentTeamHostActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      this.invalidateMemberCoverage(request.memberId)
      const member = this.requireLedger().getMember(request.memberId)
      if (member !== undefined && member.workspaceId === request.workspaceId) {
        await this.activateMember(member, undefined, new Set([result.value.binding.currentSessionId]))
      }
      return this.executionAddressResult(request.memberId, result.value.receipt)
    })
  }

  private executionAddressResult(memberId: AgentTeamMemberId, receipt: AgentTeamOperationReceipt): AgentTeamMemberResult {
    const member = this.requireLedger().getMember(memberId)
    if (member === undefined) throw new Error(`Agent Member '${memberId}' disappeared during its address lifecycle change`)
    return Object.freeze({ receipt, status: this.memberStatus(member) })
  }

  async resumeMember(request: AgentTeamSetMemberStateRequest): Promise<AgentTeamMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      const result = await this.requireLedger().resumeMember({ ...request, actor: agentTeamHumanActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      this.invalidateMemberCoverage(result.value.member.memberId)
      // The suspended Session's log is durable once its retirement completes: pass the known session
      // rather than re-listing the tree, which races the retirement on Windows.
      await this.activateMember(result.value.member, undefined, new Set([this.requireLedger().durableMemberSessionOf(result.value.member)]))
      return Object.freeze({ receipt: result.value.receipt, status: this.memberStatus(result.value.member) })
    })
  }

  /**
   * Operator nudge for a Member that stopped making progress, at the Workspace the request names: steer a
   * continuation prompt into that address's live session, rebuild it after an orphaned preset composition, or
   * activate it, which creates a Binding when that address has none and keeps an existing one's identity. It also
   * cancels a pending automatic recovery episode, and finishes the cleanup an interrupted suspend/archive/remove left.
   */
  @Remote('recoverMember')
  async recoverMember(request: AgentTeamRecoverMemberRequest): Promise<AgentTeamRecoverMemberResult> {
    this.requireAccepting()
    const member = this.requireLedger().getMember(request.memberId)
    if (member === undefined || !this.requireLedger().participatesIn(request.memberId, request.workspaceId)) throw new Error(`unknown Member '${request.memberId}' in workspace '${request.workspaceId}'`)
    // The address this request names is the one the whole recovery acts on — a
    // request naming another Workspace must never steer, stop or rederive the
    // Member's origin execution. `member` below is the durable row, which names
    // only that origin address.
    const address = Object.freeze({ memberId: request.memberId, workspaceId: request.workspaceId })
    // A discarded address is terminal: a recovery there could only write a diagnostic nothing can clear.
    if (this.requireLedger().executionBindingOf(request.memberId, request.workspaceId)?.state === 'discarded') {
      this.ctx.logger.info(`agent-team: operator recovery for ${this.memberScope(request.memberId)} is a no-op: the execution at that address was discarded`)
      return Object.freeze({ status: this.memberStatus(member) })
    }
    // The manual stop ends the address this request resolves to; `member` is the durable row read above.
    this.recovery.stopTracking(address, 'manual')
    const handle = this.executionOwners.lookup(address)?.handle
    // A committed renewal or rollover whose retire or activation never finished leaves no live generation (or the retired one still live):
    // recovery finishes that recorded transition rather than restarting a Session the ledger has moved off.
    const strandedTarget = this.executionBinding(request.memberId, request.workspaceId)?.currentSessionId
    const stranded = handle === undefined || (strandedTarget !== undefined && handle.agent.id !== strandedTarget)
    const recordedTransition = this.activationStepOf(request.memberId, address)
    if (stranded && member.state === 'enabled') {
      if (recordedTransition !== undefined) {
        this.ctx.logger.info(`agent-team: finishing the recorded Session transition for ${this.memberScope(request.memberId, recordedTransition.targetSessionId)} previousSession '${recordedTransition.previousSessionId}'`)
      } else if (handle !== undefined && strandedTarget !== undefined) {
        this.ctx.logger.info(`agent-team: retiring the live handle of ${this.memberScope(request.memberId, handle.agent.id)}: it runs no Session the origin Binding names (target '${String(strandedTarget)}')`)
      }
      const settled = await this.enqueueLifecycle(request.memberId, async () => {
        if (recordedTransition !== undefined) await this.finishMemberTransition(request.memberId, { address })
        else await this.activateSelectedTarget(request.memberId, address)
        return this.requireLedger().getMember(request.memberId) ?? member
      })
      return Object.freeze({ status: this.memberStatus(settled) })
    }
    // A live handle on a non-enabled Member is residue of a suspend, archive, or removal whose disposal failed after commit:
    // recovery re-runs that state's effects instead of resuming or rebuilding the stray generation.
    if (member.state !== 'enabled' && handle !== undefined) {
      this.ctx.logger.info(`agent-team: finishing the interrupted ${member.state} cleanup for ${this.memberScope(request.memberId)}`)
      const settled = await this.enqueueLifecycle(request.memberId, async () => {
        await this.convergeMemberEffects(member)
        return this.requireLedger().getMember(request.memberId) ?? member
      })
      return Object.freeze({ status: this.memberStatus(settled) })
    }
    // An orphaned composition cannot be steered: its tools are gone, so a
    // continuation prompt reaches an inert Member. Rebuild the Agent in place.
    if (handle !== undefined && this.ctx.agentPresets.composedPreset(handle.agent.ctx) === undefined) {
      this.ctx.logger.info(`agent-team: rebuilding ${this.memberScope(request.memberId)} after its preset composition was orphaned by a reload`)
      await this.reactivateMember(request.memberId)
      return Object.freeze({ status: this.memberStatus(member) })
    }
    // A failed activation also leaves nothing to steer; re-running it is the
    // only way back. A renewed failure stays non-throwing: the refreshed
    // status carries the activation diagnostic for the sidebar.
    if (handle === undefined) {
      if (member.state !== 'enabled') throw new Error(`Agent Member '${member.handle}' is ${member.state}; only enabled Members can be restarted`)
      this.ctx.logger.info(`agent-team: restarting ${this.memberScope(request.memberId)} after a failed activation`)
      // A refusal stays a deterministic failure the retry reports again; the
      // restart does not heal it.
      await this.reactivateMember(request.memberId)
      return Object.freeze({ status: this.memberStatus(member) })
    }
    // The operator recovery re-verifies what a stop names before anything
    // re-arms: the stored-prefix read and the durability confirmation must both
    // succeed AND apply — a superseded outcome (unload, suspend, newer
    // verification, moved generation) ends the recovery here. The journey,
    // including the final guard and the steer, runs inside the Member's
    // lifecycle chain, so an unload starting mid-way serializes behind it.
    // The route face answers first: only a pause this admission no longer owes is recoverable.
    const routeAdmission = (() => {
      const live = this.executionOwners.lookup(address)?.handle
      return live === undefined ? undefined : this.executionModels.read(address, live.agent)?.admission
    })()
    if (routeAdmission !== undefined) await routeAdmission.refreshPause()
    const routeStillPaused = routeAdmission === undefined
      ? this.routeAttemptViews(address).some(view => view.status === 'paused')
      : routeAdmission.paused() !== undefined
    let steered = false
    // The one owner every await returns through: the actual Agent still runs the
    // Session its full origin Binding names, the Member is enabled, the Host
    // still accepts, and nothing is retiring. Instructions and any application
    // pass it AFTER the await that precedes them, never before — a revoked
    // scope or a moved generation must not gain a new effect.
    await this.enqueueLifecycle(request.memberId, async () => {
      // Resolved inside the callback that really runs: a handle read while this round queued is not current eligibility.
      const owner = this.liveRecoveryOwnerForKey(address)
      if (owner === undefined) return
      const row = this.requireLedger().getMember(request.memberId)
      if (row === undefined) return
      const resume = (): void => { steered = this.steerResume(owner, this.manualResumeText(), 'operator recovery') }
      // This call's read, held locally: the operator recovery applies its own
      // result, so nothing it proved is staged where an ordinary wake could
      // consume what this round never confirmed.
      const read = await this.recoverNotificationBookkeeping(row, owner.agent, 'operator')
      if (read === 'superseded' || !this.liveRecoveryOwnerHeld(owner)) return
      // The coordinates captured BEFORE the flush barrier: the exact Agent and
      // its Session, the live next-sequence, the live header's inherited cut,
      // and the persistence backend the medium capability resolves to. Anything
      // appended after the barrier is not what this recovery proves, and a
      // capability or Session that moved on is a different lineage.
      if (!this.liveRecoveryOwnerHeld(owner)) return
      const liveInherited = owner.agent.session.inheritedEventCount
      const liveHeader = owner.agent.session.header
      // The persistence capability's identity, captured as a VALUE: an instance
      // property cannot prove the current provider is still this one, because a
      // Cordis proxy hands back ordinary properties of whatever object it wraps.
      const persistedOnBarrier = this.currentPersistenceIdentity()
      const flush = await this.verifyRecoveryDurability(row, owner.agent, { scope: this.memberScope(request.memberId, owner.agent.id), causeText: 'operator recovery' })
      if (flush === 'superseded' || !this.liveRecoveryOwnerHeld(owner)) return
      // The read and the flush each have to have CONFIRMED, and a stop still
      // standing is a confirmation that failed: a rejected listener, a flush
      // with no durability participant, a composition with no durability
      // capability, or an unreadable stored prefix. The precise stop and its
      // debt keep standing, nothing is applied, and the continuation steers
      // without a reissue that could ride a new Inbox hint past that stop.
      const noteOwner = this.notificationOwnerOf(owner)
      const stages = noteOwner === undefined ? undefined : this.notifications.read(noteOwner.key, noteOwner.agent)?.stop?.stages
      const failed = read.kind === 'blocked' || flush === 'stopped'
        || stages?.flush !== undefined || stages?.['recovery-read'] !== undefined
      // The same owner, rechecked after every await and BEFORE either
      // instruction: a continuation that lost it steers nothing at all —
      // success and failure alike.
      if (failed) {
        this.ctx.logger.info(`agent-team: operator recovery for member '${this.memberLabel(request.memberId)}' steers its continuation without an Inbox notice: the re-verification did not confirm (${[read.kind === 'blocked' ? 'recovery-read: the stored Session could not be read' : undefined, flush === 'stopped' ? `flush: ${stages?.flush?.detail ?? 'the durability confirmation failed'}` : undefined].filter(line => line !== undefined).join(' | ')}); the recovery instruction still steers, no result of this round is applied, and the durable unread facts stay owed`)
        resume()
        return
      }
      // The evidence that may replace standing coverage is a FRESH snapshot
      // through the same public read interface AFTER the flush barrier: the
      // freshness contract makes a read started after a resolved flush observe
      // at least the flushed prefix, so this is the medium as this round left
      // it. Its lineage (Session identity, inherited cut) must be this one's.
      const confirmed = await this.recoverNotificationBookkeeping(row, owner.agent, 'operator')
      // This new await has its own exit: the owner is rechecked again, and a
      // superseded read ends the recovery here without any continuation.
      if (!this.liveRecoveryOwnerHeld(owner)) return
      if (confirmed === 'superseded') return
      // This read is this round's evidence only when its stored header names
      // the live Session identity, parent and inherited cut, and the backend it
      // went through is the live capability's; another Session, lineage or
      // backend is not this round's answer.
      // The capability is re-resolved after every await and compared with the
      // value captured at the barrier and the backend this read reports: an old
      // object proves nothing, because a proxy follows whatever service it
      // currently wraps.
      const currentIdentity = (): symbol | undefined => {
        try {
          return this.ctx.sessionPersistence.identity
        } catch {
          // A capability that can no longer be resolved at all is not the one
          // this round started on: an absent or replaced service reads as no
          // identity, never as the captured one.
          return undefined
        }
      }
      const capabilityStillCurrent = currentIdentity() === persistedOnBarrier
        && confirmed.persistedOn === persistedOnBarrier
      const sameLineage = confirmed.storedSessionId === String(owner.agent.id)
        && confirmed.storedParentSession === liveHeader.parentSession
        && confirmed.inheritedEventCount === liveInherited
        && capabilityStillCurrent
      // The read's own prefix count stays part of its evidence, but no lane
      // consults it to keep old coverage: a prefix says nothing about what this
      // context still presents, so both lanes rebuild from the surface alone.
      // A read that went through a persistence capability which no longer
      // resolves to the one this round started on is not this round's answer at
      // all: nothing is applied and no continuation rides it. A revoked
      // capability must not be turned into an instruction or a hint, so the
      // recovery ends here without steering either.
      if (!capabilityStillCurrent) {
        this.ctx.logger.info(`agent-team: operator recovery for member '${this.memberLabel(request.memberId)}' ended without a continuation: the persistence capability changed while the recovery was in flight; the successor's own activation rederives the durable facts`)
        return
      }
      if (confirmed.kind === 'blocked') {
        // The fresh read failed on the SAME capability while the recovery was
        // still eligible: the precise stop stands, nothing is applied, and the
        // instruction rides alone — no Inbox hint beside it.
        this.ctx.logger.info(`agent-team: operator recovery for member '${this.memberLabel(request.memberId)}' steers its continuation without an Inbox notice: the post-flush read could not be confirmed; the durable unread facts stay owed and no result of this round is applied`)
        resume()
        return
      }
      // A read that names another Session or lineage is not this round's
      // answer either: nothing is applied and no continuation rides it.
      if (!sameLineage) {
        this.ctx.logger.info(`agent-team: operator recovery for member '${this.memberLabel(request.memberId)}' ended without a continuation: the post-flush read is not this round's evidence (a different Session or lineage); the successor's own activation rederives the durable facts`)
        return
      }
      // This round's read is the authoritative two-lane evidence and the flush
      // confirmed the medium, so the standing coverage is replaced ONCE, here,
      // before the steer: a lane whose digest verifies keeps the covered record
      // this read proved while the current surface still answers it, and a lane
      // the read verified nothing for is rebuilt from that surface alone — a
      // trusted empty or the unknown window never borrows the old standing.
      // The replacement lands in the standing
      // bookkeeping, so every later plan reads it, and the read is spent, so no
      // second application repeats it.
      if (!this.liveRecoveryOwnerHeld(owner)) return
      const applyOwner = this.notificationOwnerOf(owner)
      if (applyOwner === undefined) return
      // A read a newer one superseded, or a record this owner no longer holds,
      // is not this round's evidence: nothing is applied and nothing steers.
      if (!this.notifications.restore(applyOwner, confirmed, 'operator', splitInboxLanes(this.notificationMaterialFor(applyOwner.key)))) return
      if (!routeStillPaused) {
        const paused = this.routeAttemptViews(address).find(view => view.status === 'paused' && view.pausedSequence !== undefined)
        if (paused !== undefined && paused.pausedSequence !== undefined) {
          await this.requireLedger().recordRouteAdmissionRecovered({ actor: agentTeamHostActor(), attemptId: paused.attempt.attemptId,
            pausedSequence: paused.pausedSequence, detail: 'operator recovery found no standing route pause and closed it' })
          this.executionModels.read(address, owner.agent)?.admission?.released()
        }
      }
      resume()
    })
    if (!steered) {
      this.ctx.logger.info(`agent-team: operator recovery for member '${this.memberLabel(request.memberId)}' ended without a continuation: the re-verification did not apply (superseded by unload, suspension, a newer verification, or a generation that moved on); the successor's own activation rederives the durable facts`)
    }
    return Object.freeze({ status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? member) })
  }

  /** End the execution one address holds: that address alone, so archive and leave stay the larger, separate intents. */
  @Remote('discardExecution')
  async discardExecution(request: AgentTeamDiscardExecutionRequest): Promise<AgentTeamDiscardExecutionResult> {
    this.requireAccepting()
    const rejected = (reason: AgentTeamDiscardExecutionRejection): AgentTeamDiscardExecutionResult => Object.freeze({ kind: 'rejected' as const, reason })
    const ledger = this.requireLedger()
    const member = ledger.getMember(request.memberId)
    if (member === undefined || !ledger.participatesIn(request.memberId, request.workspaceId)) throw new Error(`unknown Member '${request.memberId}' in workspace '${request.workspaceId}'`)
    const address = Object.freeze({ memberId: request.memberId, workspaceId: request.workspaceId })
    // "Still running" is the address's own live owner's answer, never the projection:
    // presence reports an error beside an Agent that is working.
    const fresh = ledger.operationCommittedBy(request.requestId) === undefined
    if (fresh) {
      if (member.state !== 'enabled') return rejected('member-not-enabled')
      if (this.executionRunningAt(address)) return rejected('running')
    }
    return this.enqueueLifecycle(request.memberId, async (): Promise<AgentTeamDiscardExecutionResult> => {
      // Read inside the chain that really runs: a handle that moved while this round queued is not this round's.
      const current = this.requireLedger().getMember(request.memberId)
      if (current === undefined) throw new Error(`unknown Member '${request.memberId}'`)
      const handle = this.executionHandleAt(address)
      if (this.requireLedger().operationCommittedBy(request.requestId) === undefined && this.executionRunningAt(address)) return rejected('running')
      const discarded = await this.requireLedger().discardExecutionBinding({
        requestId: request.requestId, actor: agentTeamHostActor(), memberId: request.memberId, workspaceId: request.workspaceId,
      })
      if ('refused' in discarded) return rejected(discarded.refused)
      if (discarded.committed) this.emitCommitted(discarded.value.receipt)
      // Disposal runs even on a replay: it is the effect that keeps the fact from hiding a live execution.
      if (handle !== undefined) await this.disposeDiscardedExecution(address, handle)
      return Object.freeze({
        kind: 'discarded' as const,
        receipt: discarded.value.receipt,
        status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? current),
      })
    })
  }

  /** Whether this exact address owns an Agent with a turn in flight; the live status is read too, because a status edge can be missed. */
  private executionRunningAt(address: WorkspaceExecutionKey): boolean {
    const agent = this.executionHandleAt(address)?.agent
    return agent !== undefined && (this.runningAgents.has(agent.id) || agent.status === 'running')
  }

  /** The newest attempt this address still holds open — `prepared` or `paused` — as the fold derives it; a known outcome is never named here. */


  private routeAttemptsOf(address: WorkspaceExecutionKey): readonly RouteAttemptFoldState[] {
    const held: RouteAttemptFoldState[] = []
    for (const view of this.requireLedger().routeAttemptStates().values()) {
      if (view.attempt.memberId !== address.memberId || view.workspaceId !== address.workspaceId) continue
      held.push(view)
    }
    return held
  }

  private openRouteAttemptOf(address: WorkspaceExecutionKey): RouteAttemptFoldState | undefined {
    let open: RouteAttemptFoldState | undefined
    for (const view of this.requireLedger().routeAttemptStates().values()) {
      if (view.attempt.memberId !== address.memberId || view.workspaceId !== address.workspaceId) continue
      if (view.status !== 'prepared' && view.status !== 'paused') continue
      open = view
    }
    return open
  }

  /** The durable detail every abandonment records, written once verbatim: the attempt's consequences can never be proven, and the user said so. */
  private static readonly ABANDON_DETAIL = 'the user abandoned this route admission attempt; its external effect can never be proven'

  /**
   * Give one address a fresh Session over an attempt whose outcome can never be proven. Order is
   * the whole safety: the successor is established first — the fold aggregates attempts by Member
   * and Workspace, so it still reads the pause — and the attempt is abandoned only after that.
   */
  @Remote('abandonMemberSession')
  async abandonMemberSession(request: AgentTeamAbandonMemberSessionRequest): Promise<AgentTeamAbandonMemberSessionResult> {
    this.requireAccepting()
    const ledger = this.requireLedger()
    const member = ledger.getMember(request.memberId)
    if (member === undefined || !ledger.participatesIn(request.memberId, request.workspaceId)) throw new Error(`unknown Member '${request.memberId}' in workspace '${request.workspaceId}'`)
    const rejected = (reason: AgentTeamAbandonMemberSessionRejection): AgentTeamAbandonMemberSessionResult => Object.freeze({ kind: 'rejected' as const, reason })
    if (member.state !== 'enabled') return rejected('member-not-enabled')
    const address = Object.freeze({ memberId: request.memberId, workspaceId: request.workspaceId })
    const held = ledger.executionBindingOf(request.memberId, request.workspaceId)
    if (held === undefined) return rejected('no-binding')
    if (held.state === 'suspended' || held.state === 'retired') return rejected('binding-unavailable')
    if (this.executionRunningAt(address)) return rejected('running')
    // A request that already committed its transition never re-meets the fresh preconditions.
    const replayed = this.requireLedger().operationCommittedBy(request.requestId) !== undefined
    const open = replayed ? undefined : this.openRouteAttemptOf(address)
    // A healthy address has nothing to reset, and a second click on one must not switch its Session again.
    if (!replayed && open === undefined && !this.needsFreshSessionAt(address)) return rejected('no-open-attempt')
    // The caller's own request id is this action's identity: two callers never merge on one attempt, a
    // replay answers the result its request already produced, and an interrupted one only re-does the
    // Host effects it had not finished. The ledger's own records keep their attempt-keyed identities.
    const requestId = request.requestId
    return this.enqueueLifecycle(request.memberId, async (): Promise<AgentTeamAbandonMemberSessionResult> => {
      const settled = this.requireLedger().getMember(request.memberId)
      if (settled === undefined || settled.state !== 'enabled') return rejected('member-not-enabled')
      const bound = this.requireLedger().executionBindingOf(request.memberId, request.workspaceId)
      if (bound === undefined) return rejected('no-binding')
      if (bound.state === 'suspended' || bound.state === 'retired') return rejected('binding-unavailable')
      const handle = this.executionHandleAt(address)
      if (this.executionRunningAt(address)) return rejected('running')
      // A retry after an unresolved address re-enters with the successor already bound: the transition
      // this request committed answers for itself, and only the abandonment is left to land.
      const stored = this.requireLedger().operationCommittedBy(requestId)
      const storedIntent = this.requireLedger().sessionResetIntentOf(requestId)
      if (storedIntent !== undefined && (storedIntent.memberId !== address.memberId || storedIntent.workspaceId !== address.workspaceId)) {
        throw new Error(`agent-team: request id '${String(requestId)}' was reused with a different operation or payload`)
      }
      const transitioned = stored !== undefined
      // Ownership, not existence: a stored record answers for this request only when it is this address's own
      // rebind onto the Binding it holds; any other committed operation under this id is a caller violation the ledger answers as a collision.
      const rebound = stored !== undefined && stored.kind === 'team/member-binding-replaced'
        && stored.data.binding.memberId === address.memberId && stored.data.binding.workspaceId === address.workspaceId
        && bound.generation === stored.data.binding.generation && bound.currentSessionId === stored.data.binding.currentSessionId
        ? stored.data
        : undefined
      if (stored !== undefined && rebound === undefined) {
        throw new Error(`agent-team: request id '${String(requestId)}' was reused with a different operation or payload`)
      }
      // A replay resolves the newest still-open attempt the moved-out Session left (same Session; prepared,
      // paused, or abandoned): a closed attempt is history no abandonment may name, and an older open one strands this retry.
      const attempt = rebound !== undefined
        ? this.routeAttemptsOf(address)
          .filter(view => view.attempt.sessionId === rebound.previousSessionId
            && (view.status === 'prepared' || view.status === 'paused' || view.status === 'abandoned'))
          .at(-1)
        : this.openRouteAttemptOf(address)
      // The binding record names the successor, but the Host effects — retiring the old generation
      // before the successor can take over, then activating it — are proven only by the live state,
      // so a retry re-enters here and completes whichever of them is missing before the address recovers.
      const previousSessionId = rebound?.previousSessionId ?? bound.currentSessionId
      let successorSessionId = rebound?.binding.currentSessionId ?? bound.currentSessionId
      if (rebound !== undefined) {
        const liveNow = this.executionHandleFor(address)
        if (liveNow === undefined || liveNow.agent.id !== successorSessionId) {
          try {
            const oldHandle = this.executionHandleAt(address)
            if (oldHandle !== undefined && oldHandle.agent.id !== successorSessionId) await this.retireMemberGeneration(address, oldHandle, previousSessionId)
            const enabled = this.requireLedger().getMember(request.memberId)
            if (enabled === undefined || enabled.state !== 'enabled') throw new Error(`Agent Member '${member.handle}' lost its enabled row before its successor activated`)
            await this.activateMember(enabled, undefined, undefined, previousSessionId, { deferNotify: true })
            const live = this.executionHandleFor(address)
            if (live === undefined || live.agent.id !== successorSessionId) throw new Error(`Agent Member '${member.handle}' has no live successor on its rebound Session`)
          } catch {
            return Object.freeze({ kind: 'unresolved' as const, status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? member) })
          }
        }
      }
      const alreadyDropped = this.requireLedger().droppedInputIdsOf(request.memberId, request.workspaceId)
      const frozenInputIds = storedIntent?.droppedInputIds
        ?? [...new Set([...(attempt?.pendingMessageIds ?? []), ...(handle === undefined ? [] : this.queuedInputOf(handle.agent).map(message => message.id))])]
          .filter(id => !alreadyDropped.has(id))
      if (!transitioned) {
        const successor = storedIntent?.successorSessionId ?? this.newAddressSessionId()
        try {
          await this.requireLedger().recordMemberSessionResetIntent({
            requestId, actor: agentTeamHostActor(), memberId: request.memberId, workspaceId: request.workspaceId,
            expectedSessionId: bound.currentSessionId, expectedGeneration: bound.generation,
            successorSessionId: successor, droppedInputIds: frozenInputIds, liveBefore: storedIntent?.liveBefore ?? handle !== undefined,
            dropped: false,
          })
        } catch {
          return rejected('restart-refused')
        }
        // The old generation's pending input leaves here message by message: the default cancel discards
        // each with a logged splice, and one it cannot discard refuses the switch — no successor inherits it.
        if (handle !== undefined) {
          let cleared: boolean
          try {
            cleared = await handle.agent.runMaintenance(async () => {
              handle.agent.cancel({ kind: 'user' })
              return [...handle.agent.inbox.nextTurn, ...handle.agent.inbox.nextStep].every(message => !this.isOrdinaryInput(message))
            })
          } catch {
            // The discard itself failed: the switch does not start, and the pause stays exactly as it was.
            return rejected('pending-input-uncanceled')
          }
          if (!cleared) return rejected('pending-input-uncanceled')
        }
        // The discard is proven from here on: a switch that then refuses still owes the reader this number.
        try {
          await this.requireLedger().recordMemberSessionResetIntent({
            requestId, actor: agentTeamHostActor(), memberId: request.memberId, workspaceId: request.workspaceId,
            expectedSessionId: bound.currentSessionId, expectedGeneration: bound.generation,
            successorSessionId: successor, droppedInputIds: frozenInputIds, liveBefore: storedIntent?.liveBefore ?? handle !== undefined,
            dropped: true,
          })
        } catch {
          return Object.freeze({ kind: 'unresolved' as const, status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? member) })
        }
        let recycled: Awaited<ReturnType<AgentTeamLedger['replaceExecutionBinding']>>
        try {
          recycled = await this.requireLedger().replaceExecutionBinding({
            requestId, actor: agentTeamHostActor(), memberId: request.memberId, workspaceId: request.workspaceId,
            expectedSessionId: bound.currentSessionId, expectedGeneration: bound.generation, sessionId: successor,
          })
        } catch {
          // The successor never came to be: the pause this address owes stands exactly as it did, and nothing was abandoned.
          return rejected('restart-refused')
        }
        if ('refused' in recycled) return rejected('restart-refused')
        this.emitCommitted(recycled.value.receipt)
        // The successor Binding is committed from here on, so everything that follows belongs to the same
        // failure window: a refusal would claim the address never moved, which the ledger contradicts.
        try {
          // Retiring the old generation keeps its Session log as the record of what ended; nothing replays from it.
          if (handle !== undefined) await this.retireMemberGeneration(address, handle, bound.currentSessionId)
          const enabled = this.requireLedger().getMember(request.memberId)
          if (enabled === undefined || enabled.state !== 'enabled') throw new Error(`Agent Member '${member.handle}' lost its enabled row before its successor activated`)
          await this.activateMember(enabled, undefined, undefined, bound.currentSessionId, { deferNotify: true })
          const live = this.executionHandleFor(address)
          if (live === undefined) throw new Error(`Agent Member '${member.handle}' failed to activate its next context: ${this.diagnostics.read(address)?.activation ?? 'unknown error'}`)
        } catch {
          // The successor is bound but not live: the pause this address owes is still owed, and the same
          // request retries into its resolution rather than leaving an unclassified half-state.
          return Object.freeze({ kind: 'unresolved' as const, status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? member) })
        }
        successorSessionId = successor
      } else {
        successorSessionId = this.requireLedger().executionBindingOf(request.memberId, request.workspaceId)?.currentSessionId ?? bound.currentSessionId
      }
      // Only now, with the successor alive and still reading the pause, does the attempt's abandonment
      // land: the block the successor saw was the honest one.
      const committed = (): AgentTeamOperationReceipt => {
        const receipt = this.requireLedger().committedReceiptOf(requestId)
        if (receipt === undefined) throw new Error(`agent-team: the Session switch of '${member.handle}' left no committed record to answer for it`)
        return receipt
      }
      let receipt: AgentTeamOperationReceipt
      if (attempt === undefined) {
        receipt = committed()
      } else try {
        receipt = await this.routeAttemptRecords(request.memberId, request.workspaceId).abandoned(attempt.attempt, AgentTeam.ABANDON_DETAIL)
      } catch {
        // The successor is bound but the pause is still owed: the address reports unresolved, and the same request retries into a resolution.
        return Object.freeze({ kind: 'unresolved' as const, status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? member) })
      }
      // The fold holds no paused attempt any more, so the pause diagnostic this address reported is resolved; any other diagnostic stays.
      this.diagnostics.clear(address, 'routePause')
      const liveAfter = this.executionHandleFor(address)
      if (liveAfter !== undefined) this.executionModels.read(address, liveAfter.agent)?.admission?.released()
      return Object.freeze({
        kind: 'restarted' as const,
        receipt,
        status: this.memberStatus(this.requireLedger().getMember(request.memberId) ?? member),
        droppedInputCount: frozenInputIds.length,
      })
    })
  }

  /** Release one discarded address's live Agent and its bookkeeping slots; the Session log stays as the record of what ended. */
  private async disposeDiscardedExecution(address: WorkspaceExecutionKey, handle: AgentHandle): Promise<void> {
    const installedPolicyScope = scopeOf(handle.agent.ctx)
    this.recovery.stopTracking(address, 'session-disposed')
    await this.waitLogged('wait-external', { label: this.memberLabel(address.memberId), sessionId: handle.agent.id },
      'for the discarded Agent to release its Session write path',
      () => this.disposeWithWakeGuard(handle))
    this.removeExecutionHandleExact(address, handle)
    this.executionModels.forgetExact(address, handle.agent)
    this.notifications.releaseExact(address, handle.agent)
    const profileCapture = this.profileCaptureFor(address, handle.agent)
    if (profileCapture !== undefined) this.profileApplications.releaseExact(profileCapture)
    await this.optionalTools.releaseExact(this.optionalToolOwnerOf(address, handle.agent))
    this.memberRuntime.forgetToolPolicyInstalledIn(address, installedPolicyScope)
    this.diagnostics.clear(address, 'activation')
    this.invalidateMemberCoverage(address.memberId)
    this.ordinaryScheduler.forget(address)
  }

  /**
   * The durability half of an explicit recovery: confirm the Session medium
   * can actually take a notice. A successful flush clears the flush-stage
   * stops; a rejection, a no-listener flush, or a composition without any
   * durability capability keeps or re-establishes the stop with its precise
   * reason. Awaited on the operator-recovery path so the outcome is known
   * before the recovery reports; the activation-path check runs from the
   * delivery with exact-generation guards instead.
   */
  private async verifyRecoveryDurability(member: AgentTeamAgentMember, agent: Agent, context: {
    readonly scope: string
    readonly causeText: string
    readonly attempt?: number
    readonly lane?: NotificationLane
    readonly facts?: string
  }): Promise<'confirmed' | 'stopped' | 'superseded'> {
    // An explicit whole-stage review (no lane) re-runs the shared stage itself,
    // so it is the only verification that may cover another lane's failure.
    // Each verification supersedes the previous one on this address: a late
    // result of an older attempt must never rewrite what a newer one settled.
    // The address this review answers for, taken from the exact Agent: a
    // Member's durable row names only its origin, so deriving the key from it
    // would confirm another address's medium under this one's name.
    const memberKey = this.executionOwners.forAgent(agent)?.key // captured once, here: no review below derives one
    const owner = memberKey === undefined ? undefined : this.notificationOwnerFor(memberKey, agent)
    if (owner === undefined) return 'superseded'
    // The boundary this review covers is captured by the record before anything
    // is awaited: a failure raised after it stands on its own.
    const verification = this.notifications.beginVerification(owner, 'flush', context.lane)
    if (verification === undefined) return 'superseded'
    // The owner this flush is answerable against, checked as a judgment rather
    // than assumed from an Agent object in hand: the exact Agent is still the
    // live handle, its scope still runs, the Member is enabled with its durable
    // binding still on this Session, the Host still accepts, nothing is
    // retiring, and the persistence capability still resolves to an identity.
    const scopeOwns = (): boolean => {
      const live = memberKey === undefined ? undefined : this.executionHandleAt(memberKey)?.agent
      if (live !== agent) return false
      // A disposed fiber has its uid cleared and rejects every effect: reading
      // it is the liveness question, so a throw means the scope is gone.
      try {
        agent.ctx.fiber.assertActive()
      } catch {
        return false
      }
      return true
    }
    const ownerQualified = (expectedBinding?: AgentTeamWorkspaceExecutionBinding): boolean => {
      if (!scopeOwns()) return false
      const liveMember = this.memberForAgent(agent)
      if (liveMember === undefined || !this.accepting || this.retiringAgents.has(agent)) return false
      return memberKey !== undefined
        && this.currentWorkspaceBindingFor(memberKey.memberId, memberKey.workspaceId, agent.session.id, expectedBinding) !== undefined
    }
    const superseded = (): boolean => {
      if (!verification.current()) return true
      if (!ownerQualified(boundOnFlush)) return true
      // The capability that backed this review must still be the one the flush
      // ran on: a persistence service that moved on makes this flush's result
      // someone else's fact, so it neither confirms nor fails a stop.
      if (this.currentPersistenceIdentity() !== persistedOnFlush) return true
      return false
    }
    // The check itself runs here, BEFORE the flush is issued: nothing above
    // substitutes for it. A failure returns without calling the capability, so
    // there is no effect to drain, and the caller sees `superseded`.
    const boundOnFlush = memberKey === undefined ? undefined : this.currentWorkspaceBindingFor(memberKey.memberId, memberKey.workspaceId, agent.session.id)
    if (boundOnFlush === undefined || !ownerQualified(boundOnFlush) || this.currentPersistenceIdentity() === undefined) {
      verification.end()
      return 'superseded'
    }
    const persistedOnFlush = this.currentPersistenceIdentity()
    const sessions = this.ctx.get('sessions') as { flush: (session: Agent['session']) => Promise<boolean> } | undefined
    const laneOf = (): { readonly lane?: NotificationLane } => context.lane === undefined ? {} : { lane: context.lane }
    try {
      if (sessions === undefined) {
        if (superseded()) return 'superseded'
        // The composed absence is this review's own failure: it keeps every
        // failure its boundary named, and records its own reason beside them.
        verification.fail({ detail: 'no durability capability is composed to confirm queued notices against', ...laneOf(), occurredAt: new Date().toISOString() })
        this.emitMemberPresenceChanged(member)
        return 'stopped'
      }
      const participated = await sessions.flush(agent.session)
      if (superseded()) return 'superseded'
      if (participated) {
        // A lane's own success clears only its own domain. An explicit
        // whole-stage review that really flushed covers its captured boundary
        // and freezes those units, so their late results write nothing more.
        verification.confirm()
        return 'confirmed'
      }
      verification.fail({ detail: 'flush confirmed no durability listener: queued notices are not durable', ...laneOf(), occurredAt: new Date().toISOString() })
      this.ctx.logger.warn(`agent-team: Team Inbox notice flush found no durability listener for ${context.scope} cause ${context.causeText} stage 'flush'${context.facts === undefined ? '' : ` (${context.facts})`}: the queued notice is not durable, the durable unread facts and control markers stand, and the automatic notification retry is stopped until explicit recovery`)
      this.emitMemberPresenceChanged(member)
      return 'stopped'
    } catch (error) {
      if (superseded()) return 'superseded'
      verification.fail({ detail: `flush rejected: ${failureDetail(error)}`, ...laneOf(), occurredAt: new Date().toISOString() })
      this.ctx.logger.warn(`agent-team: Team Inbox notice flush failed for ${context.scope} cause ${context.causeText} stage 'flush'${context.facts === undefined ? '' : ` (${context.facts})`}: ${failureDetail(error)}; the queued notice stays for this generation, the durable unread facts and control markers stand, the automatic notification retry is stopped until explicit recovery`)
      this.emitMemberPresenceChanged(member)
      return 'stopped'
    } finally {
      verification.end()
    }
  }

  /**
   * Finish one Member's committed Session transition, whichever half a failure interrupted. Each external effect is derived fresh:
   * retire a generation still live on the old Session, archive the retired Session unless the registry already reports it archived,
   * and activate the target when no live generation runs it. A live handle alone never decides completion; the registry's archive set is the evidence for the archive step.
   *
   * `forkedFrom` marks a planned in-process activation (the caller just retired that Session): its absence tells `activateMember` the Session may never have materialized, so it runs the carried-input replay.
   * Callers must hold the lifecycle queue (or run before other lifecycle work); this method does not re-enter it.
   */
  private async finishMemberTransition(memberId: AgentTeamMemberId, options?: {
    readonly knownSessions?: ReadonlySet<SessionId>
    readonly forkedFrom?: SessionId
    readonly address?: WorkspaceExecutionKey
  }): Promise<void> {
    const member = this.requireLedger().getMember(memberId)
    if (member === undefined || member.state !== 'enabled') return
    const key = options?.address ?? { memberId, workspaceId: member.workspaceId }
    const transition = this.activationStepOf(memberId, key)
    if (transition === undefined) return
    const live = this.executionHandleAt(key)
    if (live !== undefined && live.agent.id !== transition.targetSessionId) {
      await this.retireMemberGeneration(key, live, live.agent.id)
    }
    await this.archiveRetiredSession(transition.previousSessionId)
    if (this.executionHandleAt(key) === undefined) {
      await this.activateMember(member, undefined, options?.knownSessions, options?.forkedFrom, { address: key })
    }
  }

  /**
   * Converge one Member's external effects onto its durable lifecycle state:
   * `suspended` keeps the Session and private memory; `archived` hides the
   * Session from grouping surfaces and keeps the log and memory; `inactive`
   * archives it and deletes private memory. `enabled` has no entry — its
   * effects belong to the Session transition and activation. Every step is
   * idempotent and callers hold the lifecycle queue.
   */
  private async convergeMemberEffects(member: AgentTeamAgentMember): Promise<void> {
    if (member.state === 'enabled') return
    await this.disposeMemberSession(member.memberId, member)
    this.memberAdmission.releaseMember(member.memberId)
    // Unreachable unless the ledger is corrupt; the exit still completes, leaving a trace.
    let sessionId: SessionId | undefined
    try {
      sessionId = this.requireLedger().durableMemberSessionOf(member)
    } catch (error) {
      this.ctx.logger.warn(`agent-team: Member '${member.memberId}' has no recorded Session (${error instanceof Error ? error.message : String(error)}); its ${member.state} exit continues without archiving`)
    }
    if (member.state === 'archived') {
      if (sessionId !== undefined && !this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) {
        await this.ctx.workspaceRegistry.archiveSession(sessionId)
      }
    } else if (member.state === 'inactive') {
      this.memberSelectionReceipts.delete(member.memberId)
      await this.memberRuntime.cleanupRemovedMember(member, sessionId)
    }
  }

  /**
   * Retire one Member's previous generation after its durable binding moved
   * onto a new Session id: drop the old handle's transient state, dispose the
   * Agent, and archive the old Session log.
   */
  /** The explicit address of one Member's origin execution entry, derived from the durable row alone: a request's Workspace or an Agent's Session says nothing about it. */
  private originExecutionKeyFor(memberId: AgentTeamMemberId): WorkspaceExecutionKey | undefined {
    const workspaceId = this.ledger?.getMember(memberId)?.workspaceId
    return workspaceId === undefined ? undefined : { memberId, workspaceId }
  }

  /** The origin handle of a Member through the address its durable row names: a read of the one live store that grants nothing (no enabled check, no Binding, no scope) and answers nothing for another Workspace. */
  private executionHandleOfMember(memberId: AgentTeamMemberId): AgentHandle | undefined {
    const key = this.originExecutionKeyFor(memberId)
    return key === undefined ? undefined : this.executionHandleFor(key)
  }

  private executionHandleFor(key: WorkspaceExecutionKey): AgentHandle | undefined {
    const origin = this.originExecutionKeyFor(key.memberId)
    return origin !== undefined && origin.workspaceId === key.workspaceId ? this.executionOwners.lookup(key)?.handle : undefined
  }

  /** The live handle filed under this exact address, whatever Workspace it names: a swap runs for the address its caller holds, while `executionHandleFor` answers only the origin one. */
  private executionHandleAt(key: WorkspaceExecutionKey): AgentHandle | undefined {
    return this.executionOwners.lookup(key)?.handle
  }

  /**
   * Drop the entry only while it still holds this exact handle, and report whether it did.
   *
   * A successor filed under the same key must survive a retire that captured the previous
   * object, so deleting by Member would release the wrong Agent.
   */
  private removeExecutionHandleExact(key: WorkspaceExecutionKey, handle: AgentHandle): boolean {
    if (this.executionHandleAt(key) !== handle) return false
    return this.executionOwners.removeExact(key, handle)
  }

  /**
   * The Agent one address may report as its actual execution: its live handle whose
   * own Session is still that address's current active Binding. A handle the Binding
   * has already moved off is not an actual execution, however present in the index.
   */
  private actualExecutionAgentAt(key: WorkspaceExecutionKey): Agent | undefined {
    const handle = this.executionOwners.lookup(key)?.handle
    if (handle === undefined || this.retiringAgents.has(handle.agent)) return undefined
    if (this.requireLedger().getMember(key.memberId)?.state !== 'enabled') return undefined
    try {
      handle.agent.ctx.fiber.assertActive()
    } catch {
      return undefined
    }
    return this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, handle.agent.session.id) === undefined
      ? undefined
      : handle.agent
  }

  private async retireMemberGeneration(key: WorkspaceExecutionKey, active: AgentHandle, previousSessionId: SessionId): Promise<void> {
    const memberId = key.memberId
    // Captured before the wait: a successor installing its own policy under this key must not be released with it.
    const retiredPolicyScope = scopeOf(active.agent.ctx)
    this.recovery.stopTracking(key, 'session-disposed')
    await this.waitLogged('wait-external', { label: this.memberLabel(memberId), sessionId: previousSessionId },
      'for the retired Agent to release its Session write path',
      () => this.disposeWithWakeGuard(active))
    // The wait above can outlive a generation swap: the same key may already hold a
    // successor, and removing "whatever this Member holds now" would release the object
    // that just replaced the one this call retired.
    this.removeExecutionHandleExact(key, active)
    this.executionModels.forgetExact(key, active.agent)
    this.notifications.releaseExact(key, active.agent)
    const profileCapture = this.profileCaptureFor(key, active.agent)
    if (profileCapture !== undefined) this.profileApplications.releaseExact(profileCapture)
    await this.optionalTools.releaseExact(this.optionalToolOwnerOf(key, active.agent))
    this.memberRuntime.forgetToolPolicyInstalledIn(key, retiredPolicyScope)
    this.diagnostics.clear(key, 'activation')
    this.invalidateMemberCoverage(memberId)
    // The successor rederives the same durable facts through its own explicit
    // recovery delivery; nothing armed is inherited across the generation.
    this.ordinaryScheduler.forget(key)
    // The previous log survives on disk; archiving hides it from every
    // grouping surface so one Member keeps exactly one visible Session.
    await this.waitLogged('wait-external', { label: this.memberLabel(memberId), sessionId: previousSessionId },
      'for the Workspace registry to archive the retired Session',
      () => this.ctx.workspaceRegistry.archiveSession(previousSessionId))
  }

  private isOrdinaryInput(message: UserMessage): boolean {
    return !this.isTeamWake(message) && !isAgentTeamContextSource(message)
  }

  private queuedInputOf(agent: Agent): readonly UserMessage[] {
    return [...agent.inbox.nextTurn, ...agent.inbox.nextStep].filter(message => this.isOrdinaryInput(message))
  }

  private async openExecutionBindingFor(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): Promise<void> {
    const ledger = this.requireLedger()
    if (ledger.executionBindingOf(memberId, workspaceId) !== undefined) return
    if (!ledger.participatesIn(memberId, workspaceId)) return
    const member = ledger.getMember(memberId)
    if (member === undefined || member.state !== 'enabled') return
    const sessionId = this.newAddressSessionId()
    const bootstrap = await this.ctx.agents.create({ sessionId, meta: { cwd: this.requireWorkspace(workspaceId).path } })
    await this.disposeWithWakeGuard(bootstrap)
    const created = await ledger.createExecutionBinding({
      requestId: `agent-team:address-binding:${JSON.stringify([memberId, workspaceId, sessionId])}` as AgentTeamRequestId,
      actor: agentTeamHostActor(), memberId, workspaceId, sessionId,
    })
    if (created.committed) this.emitCommitted(created.value.receipt)
  }

  private newAddressSessionId(): SessionId {
    return `session:${randomUUID()}` as SessionId
  }

  private async activateSelectedTarget(memberId: AgentTeamMemberId, address?: WorkspaceExecutionKey): Promise<void> {
    if (address !== undefined && address.workspaceId !== this.requireLedger().getMember(memberId)?.workspaceId) {
      await this.openExecutionBindingFor(memberId, address.workspaceId)
    }
    const resolved = this.resolveActivationSource(memberId, address)
    if (resolved.kind !== 'ready') {
      this.ctx.logger.warn(`agent-team: ${this.memberScope(memberId)} cannot activate: ${resolved.detail}`)
      // Recorded under the address asked to activate: a row reads its own key, so an origin key would report this failure on the wrong row.
      const unavailable = address ?? this.originExecutionKeyFor(memberId)
      if (unavailable !== undefined) this.diagnostics.set(unavailable, 'activation', { class: 'activation', detail: `activation is unavailable: ${resolved.detail}` })
      return
    }
    const member = this.requireLedger().getMember(memberId)
    if (member === undefined || member.state !== 'enabled') return
    const key = address ?? { memberId, workspaceId: member.workspaceId }
    const live = this.executionHandleAt(key)
    if (live !== undefined) await this.retireMemberGeneration(key, live, live.agent.id)
    await this.activateMember(member, undefined, undefined, undefined, { address: key })
  }

  private async archiveRetiredSession(sessionId: SessionId): Promise<void> {
    if (!this.ctx.workspaceRegistry.archivedSessionIds.includes(sessionId)) await this.ctx.workspaceRegistry.archiveSession(sessionId)
  }

  /**
   * Execute one prepared generation swap at a true idle boundary: commit the idempotent Host-actor operation, retire the previous generation, activate the fresh Session.
   * The Team Inbox is rederived, never copied; there is no handoff envelope, because a successor told it received one performs the handoff instead of reading its memory.
   */
  private async executeMemberTransition(memberId: AgentTeamMemberId, plan: TeamTransitionPlan): Promise<void> {
    // The address the plan was prepared for: a swap callback never infers it from
    // the Member's origin row.
    const key = { memberId, workspaceId: plan.workspaceId }
    await this.enqueueLifecycle(memberId, async () => {
      this.requireAccepting()
      const stored = this.requireLedger().getMember(memberId)
      if (stored === undefined || stored.state !== 'enabled') throw new Error(`Agent Member '${memberId}' cannot recycle: not enabled`)
      const bound = this.requireLedger().executionBindingOf(memberId, key.workspaceId)
      if (bound === undefined || bound.state !== 'active') throw new Error(`Agent Member '${stored.handle}' holds no active Binding to recycle in Workspace '${key.workspaceId}'`)
      if (bound.currentSessionId !== plan.previousSessionId) throw new Error(`Agent Member '${stored.handle}' is no longer bound to the recycled Session`)
      const active = this.executionHandleAt(key)
      if (active !== undefined) {
        // Public idle status also includes maintenance; whenIdle waits for both.
        await this.waitLogged('wait-turn', { label: stored.handle, sessionId: bound.currentSessionId },
          'for the turn to converge before the Session transition',
          () => Promise.race([active.agent.whenIdle(), this.shutdown.promise]))
        if (this.runningAgents.has(active.agent.id)) throw new Error(`Agent Member '${stored.handle}' is still running; the recycle must wait for idle`)
        const queued = this.queuedInputOf(active.agent)
        if (queued.length > 0) {
          throw new Error(`the context recycle is deferred: this generation has ${queued.length} queued message(s) that would not survive the switch`)
        }
        // Disposal cancels the Agent's jobs, so a case that would silently
        // discard unfinished or unreported output keeps the old generation.
        const blockingJobs = this.ownedJobsBlockingRecycle(active.agent)
        if (blockingJobs.length > 0) {
          throw new Error(`the context recycle is refused: this Member now owns jobs that would not survive the switch (${blockingJobs.join(', ')})`)
        }
        if (!isDeepStrictEqual(this.requireLedger().executionBindingOf(memberId, key.workspaceId), bound)) {
          throw new Error(`Agent Member '${stored.handle}' lost the Binding it waited on before the recycle committed`)
        }
      }
      const commit = (inputFromSeq?: SessionLogOffset) => this.requireLedger().recycleExecutionBinding({
        requestId: plan.requestId,
        workspaceId: key.workspaceId,
        memberId,
        expectedSessionId: bound.currentSessionId,
        expectedGeneration: bound.generation,
        sessionId: plan.newSessionId,
        actor: agentTeamHostActor(),
        ...(inputFromSeq === undefined ? {} : { inputFromSeq }),
      })
      const recycled = active === undefined ? await commit() : await active.agent.runMaintenance(async () => {
        // Maintenance holds later waking input in the durable inbox until the
        // ledger has recorded where its successor must start replaying.
        const result = await commit(active.agent.session.seq)
        this.retiringAgents.add(active.agent)
        active.agent.cancel({ kind: 'disposed' }, { keepInbox: true })
        return result
      })
      this.emitCommitted(recycled.value.receipt)
      const committed = this.requireLedger().executionBindingOf(memberId, key.workspaceId)
      if (committed === undefined || committed.state !== 'active' || committed.currentSessionId !== plan.newSessionId) {
        throw new Error(`Agent Member '${stored.handle}' committed a Binding whose active target is not its successor`)
      }
      if (active === undefined) await this.archiveRetiredSession(plan.previousSessionId)
      else await this.retireMemberGeneration({ memberId, workspaceId: key.workspaceId }, active, plan.previousSessionId)
      if (!isDeepStrictEqual(this.requireLedger().executionBindingOf(memberId, key.workspaceId), committed)) {
        throw new Error(`Agent Member '${stored.handle}' lost the Binding its retire completed for`)
      }
      // Linear succession: the new Session's lineage parent is the one it
      // replaces. Activation defers the Inbox wake until input replay completes.
      const successor = this.requireLedger().getMember(memberId)
      if (successor === undefined || successor.state !== 'enabled') {
        throw new Error(`Agent Member '${stored.handle}' lost its enabled row before its successor activated`)
      }
      await this.activateMember(successor, undefined, undefined, plan.previousSessionId, { deferNotify: true })
      const reactivated = this.executionHandleFor(key)
      if (reactivated === undefined) {
        throw new Error(`Agent Member '${stored.handle}' failed to activate its next context: ${this.diagnostics.read(key)?.activation ?? 'unknown error'}`)
      }
      const notifications = this.requireLedger().notificationFacts(memberId)
      if (notifications.length > 0 || this.requireLedger().mainNotificationFacts(memberId).length > 0) {
        this.notifyMember(reactivated.agent, {
          kind: 'transition',
          requestId: plan.requestId,
          previousSessionId: plan.previousSessionId,
        })
      }
    })
  }

  private memberLabel(memberId: AgentTeamMemberId): string {
    return this.ledger?.getMember(memberId)?.handle ?? memberId
  }

  /**
   * Run one lifecycle wait and log its class, subject, and duration, so an operator can tell a Member parked on its own turn (`wait-turn`)
   * from one parked on an external service (`wait-external`).
   */
  private async waitLogged<T>(
    stage: 'wait-turn' | 'wait-external',
    subject: { readonly label: string; readonly sessionId: SessionId },
    detail: string,
    wait: () => Promise<T>,
  ): Promise<T> {
    const started = Date.now()
    try {
      return await wait()
    } finally {
      this.ctx.logger.info(`agent-team: member '${subject.label}' session '${subject.sessionId}' stage '${stage}' waited ${Date.now() - started}ms ${detail}`)
    }
  }

  /**
   * Cache GC: uploads referenced by a Message survive 72h from upload; orphans (never sent) go after 24h.
   * Runs at startup and then daily, in-process only because the cache is transient.
   */
  private startAttachmentGc(ledger: AgentTeamLedger): void {
    const sweep = async (): Promise<void> => {
      await sweepAttachmentCache(attachmentsRoot(), ledger.referencedAttachmentIds(), Date.now())
    }
    void sweep()
    this.attachmentGcTimer = setInterval(() => { void sweep() }, 24 * 60 * 60 * 1000)
    this.attachmentGcTimer.unref?.()
  }

  private automaticResumeText(): string {
    return 'Your previous turn ended early due to a temporary service error. Please continue the work you were doing before the error.'
  }

  private manualResumeText(): string {
    return 'The operator asked you to resume after the previous turn ended early. Please continue the work you were doing before the error.'
  }

  /**
   * Steer one continuation message into the Session this round's owner captured, and log the delivery. Answers false — with none of its four effects — when that owner is no longer the live one; the caller never re-finds a later handle to hand this intent to.
   * Appends the inbox snapshot when there is anything new; a steered continuation is queued for the next step, not read.
   */
  private steerResume(owner: LiveRecoveryOwner, text: string, trigger: 'automatic recovery' | 'operator recovery'): boolean {
    if (!this.liveRecoveryOwnerHeld(owner)) return false
    const memberId = owner.binding.memberId
    // The continuation carries the recovery instruction alone — never a
    // merged whole-Inbox dump. The durable facts rederive through the bounded
    // per-lane delivery right after, so each lane's notice stays scoped to
    // its own facts and the unknown-window bound holds per activation.
    const hint = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_RECOVERY_NOTICE_SUMMARY,
        teamFacts: teamMessageSurface(text, [], []) },
    })
    const delivered = this.admitDelivery(owner.agent, () => {
      this.trackTeamWake(owner.agent, hint)
      owner.agent.steer(hint)
    }, 'recovery continuation')
    if (delivered.kind === 'refused') return false
    // An armed ordinary batch is presented by the per-lane rederivation this
    // reissue triggers: consume the batch, and leave the cooldown alone —
    // another's wake is not an ordinary automatic wake.
    this.ordinaryScheduler.consume(owner.binding)
    // The continuation's own reissue is bounded to one notice but is not a
    // recovery re-arm: it passes the ordinary stop gate like any other edge,
    // so a flush the same recovery just failed cannot be ridden around for a
    // new Inbox hint. The automatic recovery's own reissue keeps the re-arm
    // shape — it is a different journey with a different cause.
    this.notifyMember(owner.agent, trigger === 'operator recovery'
      ? { kind: 'running', operatorRecovery: true }
      : { kind: 'running', recoveryReissue: true })
    this.ctx.logger.info(`agent-team: ${trigger} continuation steered for ${this.memberScope(memberId, owner.agent.session.id)}: the recovery instruction is queued for the Member's next step and the durable Inbox rederives through the bounded per-lane delivery, not yet read by the model`)
    return true
  }

  /** Automatic-recovery wakeup by the exact address the episode was opened for; throwing tells the coordinator that address cannot run. */
  private injectRecoveryForKey(key: WorkspaceExecutionKey): void {
    // Resolved when the wake really runs: a legal fork target is this wake's owner, while a retired, missing, out-of-scope or stale generation throws the wake-failed outcome the coordinator ends on.
    const owner = this.liveRecoveryOwnerForKey(key)
    if (owner === undefined || !this.steerResume(owner, this.automaticResumeText(), 'automatic recovery')) {
      throw new Error(`member '${key.memberId}' cannot be recovered automatically`)
    }
  }

  private injectRecovery(memberId: AgentTeamMemberId): void {
    const origin = this.originExecutionKeyFor(memberId)
    if (origin === undefined) throw new Error(`member '${memberId}' cannot be recovered automatically`)
    this.injectRecoveryForKey(origin)
  }

  /**
   * Human edit of one Member's mutable facts. A live model selection is updated in place: disposing an Agent emits session/disposed,
   * which makes the Web Client permanently mark the same Session id unavailable even if Team recreates it.
   */
  @Remote('updateMember')
  async updateMember(request: AgentTeamUpdateMemberRequest): Promise<AgentTeamUpdateMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      await this.assertModelRoute(request.model)
      const previous = this.requireLedger().getMember(request.memberId)
      const result = await this.requireLedger().updateMember({ ...request, actor: agentTeamHumanActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      // A replayed request resolves to the member as it was at its own commit; driving the runtime from that history would let a late retry roll back a newer configuration.
      // Apply and report the currently accepted member instead (lifecycle calls serialize).
      const current = this.requireLedger().getMember(request.memberId)
      if (current === undefined) throw new Error(`Agent Member '${request.memberId}' no longer exists`)
      // Candidates are the addresses this Member participates in; one without a live handle (or whose Binding no longer names its Session) is skipped without a write, so a converging address never fails the edit — and one whose leave committed while this loop was waiting is skipped inside the apply, since only a fresh participation read can still see the withdrawal.
      let liveAddresses = 0
      let appliedSomewhere = false
      let generationChanged = false
      for (const workspaceId of this.requireLedger().workspacesOf(current.memberId)) {
        const key = { memberId: current.memberId, workspaceId }
        const active = this.executionHandleAt(key)
        if (active === undefined) continue
        if (this.currentWorkspaceBindingFor(current.memberId, workspaceId, active.agent.session.id) === undefined) continue
        liveAddresses += 1
        let applied: AgentTeamMemberEffect = 'already-applied'
        if (!isDeepStrictEqual(previous?.model ?? undefined, current.model ?? undefined)) {
          const selection = this.executionModels.read(key, active.agent)?.selection
          if (selection === undefined) throw new Error(`Agent Member '${current.handle}' has no live model selection`)
          selection.current = current.model ?? this.ctx.agentDefaultModel.currentSelection()
          applied = 'applied'
        }
        if (!this.memberRuntime.appliedCapabilitiesMatch(key, current.capabilities)) {
          try {
            const outcome = await this.applyCapabilityEdit(active, key, current)
            if (outcome === 'skipped:participation-withdrawn') { liveAddresses -= 1; continue }
            applied = outcome
          } catch (error) {
            // The rejection stays loud for the caller; the failure is also kept as a routable, member-visible diagnostic and logged before it escapes.
            const message = error instanceof Error ? error.message : String(error)
            this.diagnostics.set(key, 'capabilityApply', {
              class: 'capability-apply' as const,
              sessionId: active.agent.session.id,
              detail: `requestId=${request.requestId} operationId=${result.value.receipt.operationId} stage=apply error=${message}`,
            })
            this.ctx.logger.warn(`agent-team: capability apply failed for member '${this.memberLabel(current.memberId)}' session '${active.agent.session.id}' requestId '${request.requestId}' operationId '${result.value.receipt.operationId}' stage 'apply': ${message}`)
            throw error
          }
        }
        // The failure slot exists to bridge the gap until the stored intent is
        // actually in force; an already-applied row retires a stale one too.
        if (this.memberRuntime.appliedCapabilitiesMatch(key, current.capabilities)) {
          this.diagnostics.clear(key, 'capabilityApply')
        }
        if (applied === 'applied') appliedSomewhere = true
        if (applied === 'deferred:generation-changed') generationChanged = true
      }
      const effect: AgentTeamMemberEffect = liveAddresses === 0 ? 'deferred:no-live-handle'
        : generationChanged ? 'deferred:generation-changed' : appliedSomewhere ? 'applied' : 'already-applied'
      return Object.freeze({ receipt: result.value.receipt, status: this.memberStatus(current), effect })
    })
  }

  private isToolSelectionHuman(): boolean {
    return this.ctx.invocation?.peer.principal.kind === 'owner'
      && this.ctx.get('agents')?.currentInitiator() === undefined
  }

  executionBinding(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): AgentTeamWorkspaceExecutionBinding | undefined {
    return this.ledger?.executionBindingOf(memberId, workspaceId)
  }

  profileRevisionOf(memberId: AgentTeamMemberId): AgentTeamProfileRevision | undefined {
    const member = this.ledger?.getMember(memberId)
    if (member === undefined) return undefined
    return synthesizeProfile({
      memberId: member.memberId, presetId: member.presetId,
      ...(member.model === undefined ? {} : { model: member.model }),
      ...(member.capabilities === undefined ? {} : { capabilities: member.capabilities }),
    })
  }

  private memberProfileWire(result: AgentTeamSubmitMemberProfileResult): AgentTeamSubmitMemberProfileWireResult {
    if (result.kind !== 'conflict') return result
    return Object.freeze({ kind: 'conflict' as const, profile: result.profile ?? null, headVersion: result.headVersion })
  }

  private desiredWire(result: AgentTeamSetMemberDesiredProfileResult): AgentTeamSetMemberDesiredProfileWireResult {
    if (result.kind !== 'conflict') return result
    return Object.freeze({ kind: 'conflict' as const, desired: result.desired ?? null })
  }

  private requireProfileHuman(): void {
    if (!this.isToolSelectionHuman()) throw new Error('Only the owning Human may author Agent Profiles')
  }

  private async presetAvailable(preset: string): Promise<boolean> {
    if (preset.trim() === '') return false
    try {
      await using scope = await this.ctx.agentPresets.acquireScope(preset)
      return scope !== undefined
    } catch {
      return false
    }
  }

  @Remote('agentProfiles')
  agentProfilesForClient(_request: AgentTeamAgentProfilesRequest): AgentTeamAgentProfilesResult {
    this.requireProfileHuman()
    return Object.freeze({ profiles: this.requireLedger().agentProfiles() })
  }

  @Remote('agentProfileRevisions')
  agentProfileRevisionsForClient(request: AgentTeamAgentProfileRevisionsRequest): AgentTeamAgentProfileRevisionsResult {
    this.requireProfileHuman()
    const ledger = this.requireLedger()
    const profile = ledger.profileOf(request.profileId)
    if (profile === undefined) return Object.freeze({ kind: 'rejected', reason: 'profile-unavailable' })
    return Object.freeze({ kind: 'found', profile, revisions: ledger.agentProfileRevisionsOf(request.profileId) })
  }

  @Remote('memberProfileActual')
  memberProfileActualForClient(request: AgentTeamMemberProfileActualRequest): AgentTeamProfileActual {
    this.requireWorkspace(request.workspaceId)
    const key = { memberId: request.memberId, workspaceId: request.workspaceId }
    const actualAgent = this.executionOwners.lookup(key)?.handle.agent
    return this.profileApplications.read(key, actualAgent)
  }

  private desiredProfileForAddress(key: WorkspaceExecutionKey): { readonly revisionId: AgentTeamProfileRevisionId; readonly source: 'durable' | 'legacy-synthesis' } {
    const desired = this.requireLedger().desiredProfileOf(key.memberId)
    if (desired !== undefined) return Object.freeze({ revisionId: desired.revisionId, source: 'durable' })
    const synthesized = this.profileRevisionOf(key.memberId)
    if (synthesized === undefined) throw new Error('Member has no Profile fact at all')
    return Object.freeze({ revisionId: synthesized.revisionId, source: 'legacy-synthesis' })
  }

  private profileInstallerForAddress(): AgentTeamProfileInstaller {
    return profileInstallerFrom({
      modelSelection: context => this.executionModels.read(context.key, context.agent)?.selection,
      visibleToolNames: context => this.ctx.tools.schemas(context.agent).map(schema => schema.name),
      memberPresetId: memberId => this.requireLedger().getMember(memberId)?.presetId,
      skillSelection: context => this.memberRuntime.skillSelectionOf(context.key, context.agent),
    }, {
      install: (context, model) => {
        const selection = this.executionModels.read(context.key, context.agent)?.selection
        if (selection === undefined) {
          throw new Error('the address lost its live model selection between the read and the install')
        }
        selection.current = {
          provider: model.provider,
          model: model.model,
          ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort as ReasoningEffortId }),
        }
      },
    })
  }

  @Remote('memberDesiredProfile')
  memberDesiredProfileForClient(request: AgentTeamMemberDesiredProfileRequest): AgentTeamMemberDesiredProfileResult {
    this.requireProfileHuman()
    const ledger = this.requireLedger()
    const desired = ledger.desiredProfileOf(request.memberId)
    if (desired !== undefined) {
      return Object.freeze({ source: 'durable', revisionId: desired.revisionId, version: desired.version, updatedAt: desired.updatedAt })
    }
    const synthesized = this.profileRevisionOf(request.memberId)
    if (synthesized === undefined) throw new Error('Member has no Profile fact at all')
    return Object.freeze({ source: 'legacy-synthesis', revisionId: synthesized.revisionId })
  }

  @Remote('memberAdoptedPersona')
  memberAdoptedPersona(request: AgentTeamMemberAdoptedPersonaRequest): AgentTeamMemberAdoptedPersonaResult {
    this.requireWorkspace(request.workspaceId)
    const ledger = this.requireLedger()
    const member = ledger.getMember(request.memberId)
    if (member === undefined || member.state === 'archived') return Object.freeze({ kind: 'unavailable' as const })
    if (!ledger.participatesIn(member.memberId, request.workspaceId)) return Object.freeze({ kind: 'unavailable' as const })
    const desired = ledger.desiredProfileOf(request.memberId)
    const revisionId = desired?.revisionId ?? this.profileRevisionOf(request.memberId)?.revisionId
    const revision = revisionId === undefined ? undefined : ledger.profileRevisionOf(revisionId)
    if (revision === undefined) return Object.freeze({ kind: 'unavailable' as const })
    const profile = ledger.profileOf(revision.profileId)
    return Object.freeze({
      kind: 'found' as const,
      profileId: revision.profileId,
      profileName: profile?.name ?? revision.name,
      revisionId: revision.revisionId,
      ...(desired === undefined ? {} : { version: desired.version }),
      persona: revision.config.persona,
    })
  }

  @Remote('memberMemoryFile')
  async memberMemoryFile(request: AgentTeamMemberMemoryFileRequest): Promise<AgentTeamMemberMemoryFileResult> {
    this.requireWorkspace(request.workspaceId)
    const ledger = this.requireLedger()
    const member = ledger.getMember(request.memberId)
    if (member === undefined || member.state === 'archived' || !ledger.participatesIn(member.memberId, request.workspaceId)) {
      return Object.freeze({ kind: 'rejected' as const, reason: 'missing' as const })
    }
    return Object.freeze(await readMemberMemoryFile(member.privateMemoryPath, request.path))
  }

  @Remote('submitAgentProfile')
  async submitAgentProfile(request: AgentTeamSubmitAgentProfileRequest): Promise<AgentTeamSubmitAgentProfileResult> {
    if (!this.isToolSelectionHuman()) return { kind: 'rejected', reason: 'unauthorized' }
    if (!this.accepting || this.ledger === undefined) return { kind: 'rejected', reason: 'host-not-ready' }
    if (!await this.presetAvailable(request.config.preset)) return { kind: 'rejected', reason: 'preset-unavailable' }
    return (await this.ledger.submitAgentProfile({ ...request, actor: agentTeamHumanActor() })).value
  }

  @Remote('submitMemberProfile')
  async submitMemberProfile(request: AgentTeamMemberProfileSubmission): Promise<AgentTeamSubmitMemberProfileWireResult> {
    if (!this.isToolSelectionHuman()) return { kind: 'rejected', reason: 'unauthorized' }
    if (!this.accepting || this.ledger === undefined) return { kind: 'rejected', reason: 'host-not-ready' }
    return this.enqueueLifecycle(request.memberId, async () =>
      this.memberProfileWire((await this.requireLedger().submitMemberProfile({ requestId: request.requestId,
        memberId: request.memberId, expectedVersion: request.expectedVersion,
        sourceRevisionId: request.sourceRevisionId,
        ...(request.name === '' ? {} : { name: request.name }),
        diff: { persona: request.persona }, actor: agentTeamHumanActor() })).value))
  }

  @Remote('setMemberDesiredProfile')
  async setMemberDesiredProfile(request: AgentTeamSetMemberDesiredProfileRequest): Promise<AgentTeamSetMemberDesiredProfileWireResult> {
    if (!this.isToolSelectionHuman()) return { kind: 'rejected', reason: 'unauthorized' }
    if (!this.accepting || this.ledger === undefined) return { kind: 'rejected', reason: 'host-not-ready' }
    return this.enqueueLifecycle(request.memberId, async () =>
      this.desiredWire((await this.requireLedger().setMemberDesiredProfile({ ...request, actor: agentTeamHumanActor() })).value))
  }

  /** Read one Member's unified tool catalog: one frozen contract read from real source facts. */
  @Remote('memberToolOptions')
  async memberToolOptions(request: AgentTeamMemberToolOptionsRequest): Promise<AgentTeamMemberToolOptionsContract> {
    if (!this.isToolSelectionHuman()) throw new Error('Only the owning Human may read Member tool options')
    this.requireAccepting()
    const member = this.requireLedger().getMember(request.memberId)
    if (member === undefined || member.state === 'inactive' || member.state === 'archived') throw new Error('Member is not editable')
    await using lease = await this.presetBaselines.acquire(member)
    this.requireAccepting()
    const latest = this.requireLedger().getMember(request.memberId)
    if (latest === undefined || latest.state === 'inactive' || latest.state === 'archived') throw new Error('Member is not editable')
    this.requireAccepting()
    const current = this.requireLedger().getMember(request.memberId)
    if (current === undefined || current.state === 'inactive' || current.state === 'archived') throw new Error('Member is not editable')
    const forbidden = this.optionalToolConflicts(member.memberId)
    this.optionalForbidden.set(member.memberId, forbidden)
    return this.optionalTools.catalog(current, forbidden, subject => this.baselineFactsAt(subject, lease.key), lease.key)
  }

  /** Save only optional-tool intent; application never wakes the Member. */
  @Remote('submitMemberToolSelection')
  async submitMemberToolSelection(request: AgentTeamMemberToolSelectionSubmission): Promise<AgentTeamSubmitMemberToolSelectionResult> {
    if (!this.isToolSelectionHuman()) return { kind: 'rejected', reason: 'unauthorized' }
    if (!this.accepting || this.ledger === undefined) return { kind: 'rejected', reason: 'host-not-ready' }
    const member = this.ledger.getMember(request.memberId)
    if (member === undefined || member.state === 'inactive' || member.state === 'archived') {
      return { kind: 'rejected', reason: 'member-unavailable' }
    }
    // Pre-unified Members keep unified editing closed until adoption (M3b.3) opens it.
    if (member.toolSelection?.authority !== 'unified') return { kind: 'rejected', reason: 'invalid-request' }
    const write = this.commitToolSelection(request)
    this.toolSelectionWrites.add(write)
    try { return await write }
    finally { this.toolSelectionWrites.delete(write) }
  }

  private async commitToolSelection(request: AgentTeamMemberToolSelectionSubmission): Promise<AgentTeamSubmitMemberToolSelectionResult> {
    const ledger = this.requireLedger()
    const acceptance = Symbol('optional tool acceptance')
    try {
      const outcome = await ledger.replaceUnifiedToolSelection({ ...request, actor: agentTeamHumanActor(),
        resolve: prior => this.accepting ? this.optionalTools.resolveSubmission(acceptance, prior, request)
          : { kind: 'rejected', reason: 'host-not-ready' } })
      this.optionalTools.settleAcceptance(acceptance, request.memberId)
      if (outcome.committed && outcome.value.kind === 'accepted') {
        this.memberSelectionReceipts.set(request.memberId, {
          requestId: outcome.value.receipt.requestId, operationId: outcome.value.receipt.operationId,
        })
        this.emitCommitted(outcome.value.receipt)
        this.invalidateToolCatalog()
      }
      if (outcome.value.kind === 'accepted' || outcome.value.kind === 'unchanged') this.scheduleOptionalTools(request.memberId)
      return this.mapUnifiedOutcome(outcome.value)
    } finally { this.optionalTools.settleAcceptance(acceptance, request.memberId) }
  }

  /** Flatten the unified outcome for the current Client surface: conflict shows both collections' names under one version. */
  private mapUnifiedOutcome(outcome: AgentTeamUnifiedToolSelectionOutcome): AgentTeamSubmitMemberToolSelectionResult {
    if (outcome.kind === 'conflict') {
      return { kind: 'conflict', saved: flattenSaved(outcome.saved), selectionVersion: outcome.selectionVersion }
    }
    if (outcome.kind === 'accepted') {
      return { kind: 'accepted', saved: flattenSaved(outcome.saved), selectionVersion: outcome.saved.version,
        receipt: outcome.receipt }
    }
    if (outcome.kind === 'unchanged') {
      return { kind: 'unchanged', saved: flattenSaved(outcome.saved), selectionVersion: outcome.saved.version }
    }
    return outcome
  }

  /**
   * Read one Member's model target projection for the Workspace the request names:
   * target and version stay Member-wide, the actuals come from that address alone.
   */
  @Remote('memberModelTarget')
  memberModelTarget(request: AgentTeamMemberModelTargetRequest): AgentTeamMemberModelTargetResult {
    this.requireWorkspace(request.workspaceId)
    const ledger = this.requireLedger()
    if (ledger.getMember(request.memberId) === undefined) throw new Error(`unknown Agent Member '${request.memberId}'`)
    const { target, targetVersion } = ledger.modelTargetOf(request.memberId)
    const key = { memberId: request.memberId, workspaceId: request.workspaceId }
    const binding = ledger.executionBindingOf(request.memberId, request.workspaceId)
    return this.executionModels.project(key, {
      target,
      targetVersion,
      targetAcceptedSequence: this.targetAcceptedSequenceOf(request.memberId),
      // The Host qualifies the actual Agent; the Module only checks the exact object.
      actualAgent: this.actualExecutionAgentAt(key),
      // This address's own active Binding.
      currentSessionId: binding?.state === 'active' ? binding.currentSessionId : undefined,
      attempts: this.routeAttemptViews(key),
    })
  }

  /** Read-only pre-check of a new Member's route; a registered provider is not a resolvable model. */
  @Remote('checkMemberModelRoute')
  async checkMemberModelRoute(request: AgentTeamCheckMemberModelRouteRequest): Promise<AgentTeamCheckMemberModelRouteResult> {
    try {
      this.requireAccepting()
      this.requireWorkspace(request.workspaceId)
    } catch (error) {
      this.ctx.logger.warn(`agent-team: model route check refused: ${error instanceof Error ? error.message : String(error)}`)
      return Object.freeze({ kind: 'unavailable', route: null, detail: 'the Host refused this check' })
    }
    const route = request.model ?? this.ctx.agentDefaultModel.currentSelection()
    const resolved = await this.probeModelRoute(route)
    return resolved.ok
      ? Object.freeze({ kind: 'available', route })
      : Object.freeze({ kind: 'unavailable', route, detail: resolved.detail })
  }

  /**
   * Human-only narrow submission of one Member's persistent model target: the
   * edit entry, and every legacy entry the Host delegates, land here. Business
   * rejections ride the result variant; a thrown branded error means a
   * transport-level failure only.
   */
  @Remote('submitMemberModelTarget')
  async submitMemberModelTarget(request: AgentTeamSubmitMemberModelTargetRequest): Promise<AgentTeamSubmitMemberModelTargetResult> {
    const refused = (reason: AgentTeamMemberModelSubmitRejection): AgentTeamSubmitMemberModelTargetResult =>
      Object.freeze({ kind: 'rejected', reason })
    try {
      this.requireAccepting()
      // Authorization rides the Member's durable workspace binding, not a
      // client-supplied workspace claim: the request shape carries none.
      const member = this.requireLedger().getMember(request.memberId)
      if (member !== undefined) this.requireWorkspace(member.workspaceId)
    } catch (error) {
      this.ctx.logger.warn(`agent-team: model target submission refused '${request.requestId}': ${error instanceof Error ? error.message : String(error)}`)
      return refused(this.accepting ? 'unauthorized' : 'host-not-ready')
    }
    if (request.model !== null) {
      if (request.model.provider.trim() === '' || request.model.model.trim() === '') return refused('invalid-request')
      try {
        await this.assertModelRoute(request.model)
      } catch (error) {
        this.ctx.logger.warn(`agent-team: model target submission '${request.requestId}' failed its route check: ${error instanceof Error ? error.message : String(error)}`)
        return refused('invalid-request')
      }
    }
    const result = await this.enqueueLifecycle(request.memberId, async () => {
      const outcome = await this.requireLedger().submitMemberModelTarget({ ...request, actor: agentTeamHumanActor() })
      if (outcome.committed && (outcome.value.kind === 'accepted' || outcome.value.kind === 'unchanged')) {
        // The echo write follows the durable answer inside the serialized
        // lifecycle and before the invalidation, so no read can observe the
        // commit without also observing the echo it produced. An unchanged
        // answer writes the same value: an explicit resubmission heals a
        // missed echo without moving the version.
        // One capture for the echo and the pause refresh: re-resolving after the
        // await would follow a Member that moved generation in the meantime.
        const current = this.requireLedger().getMember(request.memberId)
        const key = current === undefined ? undefined : { memberId: current.memberId, workspaceId: current.workspaceId }
        const actualAgent = key === undefined ? undefined : this.executionHandleFor(key)?.agent
        if (key !== undefined) this.writeModelEcho(key, actualAgent, request.model)
        // The accepted target can supersede a pause: the gate re-decides from the medium.
        const admission = key === undefined ? undefined : this.executionModels.read(key, actualAgent)?.admission
        if (admission !== undefined) {
          await admission.refreshPause()
          // A released pause must leave the mirror too, and the client hears it once.
          if (admission.paused() === undefined
            && key !== undefined
            && this.diagnostics.clear(key, 'routePause')
            && current !== undefined) {
            this.emitMemberPresenceChanged(current)
          }
        }
      }
      if (outcome.committed && outcome.value.kind === 'accepted') {
        this.emitCommitted(outcome.value.operationReceipt)
      }
      return outcome.value
    })
    if (result.kind === 'accepted') {
      const { kind, target, targetVersion, receipt } = result
      return Object.freeze({ kind, target, targetVersion, receipt })
    }
    return result
  }

  @Remote('managementGrants')
  managementGrants(request: AgentTeamManagementGrantsRequest): AgentTeamManagementGrantsResult {
    this.requireAccepting()
    return this.requireLedger().managementGrants(request)
  }

  @Remote('grantMemberManagement')
  async grantMemberManagement(request: AgentTeamGrantMemberManagementRequest): Promise<AgentTeamGrantMemberManagementResult> {
    if (!this.accepting || this.ledger === undefined) return Object.freeze({ kind: 'rejected', reason: 'host-not-ready' })
    const outcome = await this.requireLedger().grantMemberManagement({ ...request, actor: agentTeamHumanActor() })
    if (outcome.committed && outcome.value.kind === 'accepted') this.emitCommitted(outcome.value.operationReceipt)
    if (outcome.value.kind === 'accepted') {
      return Object.freeze({ kind: 'accepted', grant: outcome.value.grant, receipt: outcome.value.operationReceipt })
    }
    return outcome.value
  }

  @Remote('revokeMemberManagement')
  async revokeMemberManagement(request: AgentTeamRevokeMemberManagementRequest): Promise<AgentTeamRevokeMemberManagementResult> {
    if (!this.accepting || this.ledger === undefined) return Object.freeze({ kind: 'rejected', reason: 'host-not-ready' })
    const outcome = await this.requireLedger().revokeMemberManagement({ ...request, actor: agentTeamHumanActor() })
    if (outcome.committed && outcome.value.kind === 'accepted') this.emitCommitted(outcome.value.operationReceipt)
    if (outcome.value.kind === 'accepted') return Object.freeze({ kind: 'accepted', receipt: outcome.value.operationReceipt })
    return outcome.value
  }

  manageMemberForAgent(agent: Agent, request: AgentTeamManageInspectRequest): AgentTeamManageInspectResult {
    this.requireAccepting()
    return this.requireLedger().managedMemberInspect(this.memberActor(agent), request)
  }

  async submitManagedMemberUpdate(agent: Agent, request: AgentTeamManagedMemberUpdateRequest): Promise<AgentTeamManagedMemberUpdateResult> {
    const refused = (reason: AgentTeamManagedMemberUpdateRejection, detail?: string): AgentTeamManagedMemberUpdateResult =>
      Object.freeze(detail === undefined ? { kind: 'rejected', reason } : { kind: 'rejected', reason, detail })
    if (!this.accepting || this.ledger === undefined) return refused('host-not-ready')
    let actor
    try {
      actor = this.memberActor(agent)
    } catch (error) {
      this.ctx.logger.warn(`agent-team: managed update refused: ${error instanceof Error ? error.message : String(error)}`)
      return refused('unauthorized')
    }
    const patch = request.modelPatch
    if (patch.kind === 'patch' && patch.provider !== undefined && patch.model !== undefined) {
      if (patch.provider.trim() === '' || patch.model.trim() === '') return refused('invalid-request')
      const selection = patch.reasoningEffort === undefined
        ? { provider: patch.provider, model: patch.model }
        : { provider: patch.provider, model: patch.model, reasoningEffort: patch.reasoningEffort }
      try {
        await this.assertModelRoute(selection)
      } catch (error) {
        this.ctx.logger.warn(`agent-team: managed update '${request.requestId}' failed its route check: ${error instanceof Error ? error.message : String(error)}`)
        return refused('invalid-request')
      }
    }
    const defaultRoute = this.ctx.agentDefaultModel.currentSelection()
    const outcome = await this.enqueueLifecycle(request.targetMemberId, async () => {
      const result = await this.requireLedger().submitManagedMemberUpdate({ ...request, actor, defaultRoute })
      if (result.committed && (result.value.kind === 'accepted' || result.value.kind === 'unchanged')) {
        const current = this.requireLedger().getMember(request.targetMemberId)
        const key = current === undefined ? undefined : { memberId: current.memberId, workspaceId: current.workspaceId }
        const actualAgent = key === undefined ? undefined : this.executionHandleFor(key)?.agent
        if (key !== undefined) this.writeModelEcho(key, actualAgent, result.value.target)
        const admission = key === undefined ? undefined : this.executionModels.read(key, actualAgent)?.admission
        if (admission !== undefined) {
          await admission.refreshPause()
          if (admission.paused() === undefined
            && key !== undefined
            && this.diagnostics.clear(key, 'routePause')
            && current !== undefined) {
            this.emitMemberPresenceChanged(current)
          }
        }
      }
      if (result.committed && result.value.kind === 'accepted') this.emitCommitted(result.value.operationReceipt)
      return result.value
    })
    if (outcome.kind === 'accepted') {
      const { kind, target, targetVersion, receipt } = outcome
      return Object.freeze({ kind, target, targetVersion, receipt })
    }
    return outcome
  }

  /**
   * Write the echo onto this address's live selection — the same live apply a
   * config-path edit performs, with no model request. No execution here skips it
   * and the echo stays pending; the write cannot fail.
   */
  private writeModelEcho(key: WorkspaceExecutionKey, actualAgent: Agent | undefined, target: AgentTeamMemberModelIntent): void {
    const selection = this.executionModels.read(key, actualAgent)?.selection
    if (selection === undefined) return
    selection.current = target ?? this.ctx.agentDefaultModel.currentSelection()
  }

  /**
   * Live-apply a capability edit at a turn boundary: the current turn keeps its schemas and catalog; once idle, the next step recomputes them
   * from the new restriction and selection, with the same Session and history. Suspend/remove during the wait cancels the swap; a leave that committed meanwhile withdraws the address instead of taking the edit.
   */
  private async applyCapabilityEdit(active: AgentHandle, key: WorkspaceExecutionKey, stored: AgentTeamAgentMember): Promise<'applied' | 'deferred:generation-changed' | 'skipped:participation-withdrawn'> {
    // The address rides with the handle from its caller, so this is about the generation the edit was written for.
    const started = Date.now()
    const boundary = await this.memberRuntime.awaitTurnBoundary(active)
    if (boundary === 'waited') {
      // Only real waits are logged: an edit applied to an already-idle Member
      // spends no time here and would only add noise.
      this.ctx.logger.info(`agent-team: member '${stored.handle}' session '${this.requireLedger().durableMemberSessionOf(stored)}' stage 'wait-turn' waited ${Date.now() - started}ms for its turn boundary before applying the stored configuration`)
    }
    if (this.generationSwappedDuringWait(key, active, boundary)) return 'deferred:generation-changed'
    if (!this.requireLedger().participatesIn(key.memberId, key.workspaceId)) return 'skipped:participation-withdrawn'
    this.memberRuntime.reapplyMemberToolPolicy(stored, key, active.agent.ctx)
    this.memberRuntime.swapSkillSelection(key, stored.capabilities?.skills?.allow)
    this.memberRuntime.recordAppliedCapabilities(key, stored.capabilities)
    return 'applied'
  }

  /**
   * Whether this Member's live handle was replaced while `applyCapabilityEdit` waited for the turn boundary (suspend, removal, restart),
   * so the queued edit must not apply to the generation it originally targeted.
   */
  private generationSwappedDuringWait(key: WorkspaceExecutionKey, waitedOn: AgentHandle, boundary: TurnBoundary): boolean {
    return boundary === 'waited' && this.executionHandleAt(key) !== waitedOn
  }

  /** Irreversibly remove one Member, archive its Session, and delete its private namespace. */
  async removeMember(request: AgentTeamRemoveMemberRequest): Promise<AgentTeamRemoveMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      const result = await this.requireLedger().removeMember({ ...request, actor: agentTeamHumanActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      await this.convergeMemberEffects(result.value.member)
      return result.value
    })
  }

  /**
   * Archive one Member: commit the archival, dispose its live session (private memory and the Session log stay on disk),
   * and archive the Session from every grouping surface. All active Claims release and the Member's Attention clears.
   */
  @Remote('archiveMember')
  async archiveMember(request: AgentTeamArchiveMemberRequest): Promise<AgentTeamArchiveMemberResult> {
    return this.enqueueLifecycle(request.memberId, async () => {
      const result = await this.requireLedger().archiveMember({ ...request, actor: agentTeamHumanActor() })
      if (result.committed) this.emitCommitted(result.value.receipt)
      await this.convergeMemberEffects(result.value.member)
      return result.value
    })
  }

  /** Human-only Task resolution. Business fences are returned as typed outcomes. */
  @Remote('changeTask')
  async changeTask(request: AgentTeamTaskRequest): Promise<AgentTeamTaskResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().changeTask({ ...request, actor: agentTeamHumanActor() })
    this.emitCommittedOutcome(result)
    return result.value
  }

  @Remote('writeTaskWhiteboard')
  async writeTaskWhiteboard(request: AgentTeamWriteTaskWhiteboardRequest): Promise<AgentTeamWriteTaskWhiteboardResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().writeTaskWhiteboard({ ...request, actor: agentTeamHumanActor() })
    this.emitCommittedOutcome(result)
    return result.value
  }

  async appendTaskAttemptForAgent(agent: Agent, request: AgentTeamAppendTaskAttemptRequest): Promise<AgentTeamWriteTaskWhiteboardResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().writeTaskWhiteboard({ ...request, write: { kind: 'appendAttempt', text: request.text }, actor, call })
    this.emitCommittedOutcome(result)
    return result.value
  }

  /** Human-only promotion of a taskless Thread into a real Task plus public Message. */
  @Remote('promoteThread')
  async promoteThread(request: AgentTeamPromoteThreadRequest): Promise<AgentTeamPromoteThreadResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().promoteThread({ ...request, actor: agentTeamHumanActor() })
    this.emitCommittedOutcome(result)
    return result.value
  }

  /**
   * Human-only Task responsibility transfer. It shares the ledger path, the request/result contract, and the
   * authority rules with `transferTaskForAgent`: the Host decides whether the actor may move this Task and whether
   * the target is a legal accountable, so the Client offers targets without re-implementing either judgement.
   */
  @Remote('transferTask')
  async transferTask(request: AgentTeamTransferTaskRequest): Promise<AgentTeamTransferTaskResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().transferTask({ ...request, actor: agentTeamHumanActor() })
    this.emitCommittedOutcome(result)
    return result.value
  }

  @Remote('recordTaskCheckpoint')
  async recordTaskCheckpoint(request: AgentTeamRecordTaskCheckpointRequest): Promise<AgentTeamTaskContextResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().recordTaskCheckpoint({
      requestId: `${request.requestId}:checkpoint` as AgentTeamRequestId,
      workspaceId: request.workspaceId,
      taskRef: request.taskRef,
      actor: agentTeamHostActor(),
      checkpoint: request.checkpoint,
    })
    return result.value
  }

  @Remote('recordTaskArtifact')
  async recordTaskArtifact(request: AgentTeamRecordTaskArtifactRequest): Promise<AgentTeamTaskContextResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().recordTaskArtifact({
      requestId: `${request.requestId}:artifact` as AgentTeamRequestId,
      workspaceId: request.workspaceId,
      taskRef: request.taskRef,
      actor: agentTeamHostActor(),
      artifact: request.artifact,
    })
    return result.value
  }

  @Remote('readTaskArtifacts')
  readTaskArtifacts(request: AgentTeamReadTaskArtifactsRequest): AgentTeamTaskContextResult {
    this.requireWorkspace(request.workspaceId)
    return this.requireLedger().taskContextFor(request.workspaceId, request.taskRef)
  }

  @Remote('recordTaskAttempt')
  async recordTaskAttempt(request: AgentTeamRecordTaskAttemptRequest): Promise<AgentTeamTaskContextResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().recordTaskAttempt({
      requestId: `${request.requestId}:attempt` as AgentTeamRequestId,
      workspaceId: request.workspaceId,
      taskRef: request.taskRef,
      actor: agentTeamHostActor(),
      attempt: request.attempt,
    })
    return result.value
  }

  @Remote('recordTaskRejection')
  async recordTaskRejection(request: AgentTeamRecordTaskRejectionRequest): Promise<AgentTeamTaskContextResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const result = await this.requireLedger().recordTaskRejection({
      requestId: `${request.requestId}:rejection` as AgentTeamRequestId,
      workspaceId: request.workspaceId,
      taskRef: request.taskRef,
      actor: agentTeamHostActor(),
      rejection: request.rejection,
    })
    return result.value
  }

  /** Human-only Workspace participation grant; a pure relation — no Session moves. */
  @Remote('joinWorkspace')
  async joinWorkspace(request: AgentTeamJoinWorkspaceRequest): Promise<AgentTeamJoinWorkspaceResult> {
    const actor = this.humanCall(request.workspaceId)
    const result = await this.requireLedger().joinWorkspace({ ...request, actor })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /** Human-only Workspace participation withdrawal and Workspace-scoped cleanup. */
  @Remote('leaveWorkspace')
  async leaveWorkspace(request: AgentTeamLeaveWorkspaceRequest): Promise<AgentTeamLeaveWorkspaceResult> {
    const actor = this.humanCall(request.workspaceId)
    const result = await this.requireLedger().leaveWorkspace({ ...request, actor })
    if (result.committed) this.emitCommitted(result.value.receipt)
    await this.convergeAddressExecution(request.memberId, request.workspaceId)
    return result.value
  }

  /** Human top-level start of a discussion or Task Thread. */
  @Remote('startThread')
  async startThread(request: AgentTeamStartThreadRequest): Promise<AgentTeamStartThreadResult> {
    return this.startThreadAs(this.humanCall(request.workspaceId), request)
  }

  /** Human Main stream Message. Unread Main stream entries come back as a typed outcome. */
  @Remote('postMainMessage')
  async postMainMessage(request: AgentTeamPostMainMessageRequest): Promise<AgentTeamPostMainMessageResult> {
    return this.postMainMessageAs(this.humanCall(request.workspaceId), request)
  }

  /** Human's durable, atomically acknowledged Main stream read. */
  @Remote('readMainStream')
  async readMainStream(request: AgentTeamMainStreamReadRequest): Promise<AgentTeamMainStreamReadResult> {
    return this.readMainStreamAs(this.humanCall(request.workspaceId), request)
  }

  /** Human's non-mutating Main stream page with the Human's own unread standing. */
  @Remote('mainStreamHistory')
  mainStreamHistory(request: AgentTeamMainStreamHistoryRequest): AgentTeamMainStreamHistory {
    this.requireWorkspace(request.workspaceId)
    return this.requireLedger().mainStreamHistory(agentTeamHumanActor(), request)
  }

  /**
   * Human's Latest Threads navigation page for one Project: a fixed-order snapshot over every currently visible Thread,
   * ordered by each Thread's last committed Message. Opening a page writes nothing and confirms no unread.
   */
  @Remote('projectLatestThreads')
  projectLatestThreads(request: AgentTeamProjectLatestThreadsRequest): AgentTeamProjectLatestThreadsResult {
    this.requireAccepting()
    this.assertLatestProjectAccess(request.workspaceId, request.projectRef)
    return this.latestThreads.page(agentTeamHumanActor(), request)
  }

  /**
   * Human's Latest Threads snapshot re-check: which known Threads remain visible, which dropped out, and how many
   * distinct visible Threads gained a Message since the snapshot. Also read-only.
   */
  @Remote('projectLatestThreadsState')
  projectLatestThreadsState(request: AgentTeamProjectLatestThreadsStateRequest): AgentTeamProjectLatestThreadsStateResult {
    this.requireAccepting()
    this.assertLatestProjectAccess(request.workspaceId, request.projectRef)
    return this.latestThreads.recheck(agentTeamHumanActor(), request)
  }

  /**
   * The two Latest queries refuse outside their scope with their own codes instead of a generic error, so the Client
   * can tell a lost snapshot from a lost access right; both checks read state only and never authorize a token.
   */
  private assertLatestProjectAccess(workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef): void {
    if (this.ctx.workspaceRegistry.get(workspaceId) === undefined) {
      throw new RemoteError('team/latest-access-denied', `the caller no longer holds access to Workspace '${workspaceId}'`, { projectRef })
    }
    const project = this.requireLedger().getProject(projectRef)
    if (project === undefined || project.workspaceId !== workspaceId || project.state === 'archived') {
      throw new RemoteError('team/latest-project-unavailable', `Project '${projectRef}' is not readable`, { projectRef })
    }
  }

  /**
   * Resolve uploaded ids and agent-supplied absolute paths into one attachment metadata list. All paths are validated before anything is copied,
   * so one rejection leaves the cache untouched; each copy takes a request-derived id, so a retry converges instead of writing an orphan.
   */
  private async resolveMessageAttachments(request: { readonly requestId: AgentTeamRequestId; readonly attachments?: readonly AgentTeamAttachmentId[] | undefined; readonly attachmentPaths?: readonly string[] | undefined }): Promise<readonly AgentTeamMessageAttachment[]> {
    const fromPaths: AgentTeamMessageAttachment[] = []
    if (request.attachmentPaths !== undefined && request.attachmentPaths.length > 0) {
      for (const absolutePath of request.attachmentPaths) await validatePathAttachment(absolutePath)
      for (const [index, absolutePath] of request.attachmentPaths.entries()) {
        fromPaths.push(Object.freeze(await copyPathAttachment(attachmentsRoot(), absolutePath, pathAttachmentId(request.requestId, index), request.requestId)))
      }
    }
    return [...fromPaths, ...await this.prepareAttachments(request.attachments)]
  }

  private async prepareAttachments(requested?: readonly AgentTeamAttachmentId[]): Promise<readonly AgentTeamMessageAttachment[]> {
    if (requested === undefined || requested.length === 0) return []
    const metadata: AgentTeamMessageAttachment[] = []
    for (const attachmentId of requested) {
      const stored = await readAttachment(attachmentsRoot(), attachmentId)
      if (stored === undefined) throw new Error(`attachment '${attachmentId}' is not in the upload cache`)
      metadata.push(Object.freeze({ attachmentId, name: stored.name, byteSize: stored.byteSize, mediaType: stored.mediaType }))
    }
    return metadata
  }

  /**
   * Derive the stored body: one machine-facing `[attachment] <absolute path>`
   * line per attachment appended to the member-facing text.
   */
  private appendAttachmentLines(body: string, metadata: readonly AgentTeamMessageAttachment[]): string {
    const trimmed = body.trim()
    if (metadata.length === 0) return trimmed
    const lines = metadata.map(attachment => `[attachment] ${attachmentPayloadPath(attachment.attachmentId, attachment.name)}`)
    return `${trimmed}\n${lines.join('\n')}`
  }

  /**
   * Upload one composer attachment into the cache; bytes are immutable once
   * written. The requestId is the idempotency key: a retried upload derives
   * the same cache id and replays the original result, while reusing that key
   * for a different payload is refused as a request collision.
   */
  @Remote('putAttachment')
  async putAttachment(request: AgentTeamPutAttachmentRequest): Promise<AgentTeamPutAttachmentResult> {
    this.requireAccepting()
    this.requireWorkspace(request.workspaceId)
    const bytes = Buffer.from(request.bytesBase64, 'base64')
    if (bytes.byteLength === 0) throw new Error('attachment must not be empty')
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) throw new Error(`attachment exceeds the ${ATTACHMENT_MAX_BYTES} byte limit`)
    const mediaType = sanitizeMediaType(request.mediaType)
    return Object.freeze(await writeRequestScopedAttachment(attachmentsRoot(), request.requestId, request.name, mediaType, bytes))
  }

  /**
   * Read one cached attachment back for client display. A gone entry is the
   * one expected failure on this path, so it carries the stable
   * `team/attachment-not-found` code the Client branches on; anything else
   * (unreadable metadata, filesystem trouble) stays an unknown Host error.
   */
  @Remote('getAttachment')
  async getAttachment(request: AgentTeamGetAttachmentRequest): Promise<AgentTeamGetAttachmentResult> {
    const stored = await readAttachment(attachmentsRoot(), request.attachmentId)
    if (stored === undefined) throw new RemoteError('team/attachment-not-found', `attachment '${request.attachmentId}' is no longer cached`, { attachmentId: request.attachmentId })
    return Object.freeze({ name: stored.name, mediaType: stored.mediaType, byteSize: stored.byteSize, bytesBase64: stored.bytes.toString('base64') })
  }

  /**
   * Local environment check for the settings page: which DSH line this Host runs against and whether it is inside this bundle's declared range.
   * Human-scoped and read-only; the verdict comes from the Harness's own compatibility evaluator.
   *
   * The wire type and `EnvironmentReport` keep separate field lists on purpose: the contract states every fact as optional because a Transport may withhold any,
   * while the report is stricter. This assignment is where the compiler holds them together.
   */
  @Remote('environment')
  environmentForClient(_request: AgentTeamEnvironmentRequest): AgentTeamEnvironmentResult {
    return Object.freeze(reportEnvironment())
  }

  /**
   * Human profile read for the settings page and footnote: name and avatar reference from the live Config plus version facts.
   * `latestVersion` is absent until a background refresh observes a newer published release.
   */
  @Remote('humanProfile')
  humanProfileForClient(_request: AgentTeamHumanProfileRequest): AgentTeamHumanProfileResult {
    const profile = this.humanProfile()
    const update = this.humanUpdateCheck.snapshot()
    return Object.freeze({
      name: profile.name,
      ...(profile.avatarRef === undefined ? {} : { avatarRef: profile.avatarRef }),
      version: HUMAN_PROFILE_VERSION,
      repoUrl: HUMAN_PROFILE_REPO_URL,
      ...(update.latestVersion === undefined ? {} : { latestVersion: update.latestVersion }),
    })
  }

  /**
   * Upload one human avatar image into the persistent store; the caller stores the returned ref in settings.
   * Bytes never enter the TTL-bound attachment cache.
   */
  @Remote('putHumanAvatar')
  async putHumanAvatar(request: AgentTeamPutHumanAvatarRequest): Promise<AgentTeamPutHumanAvatarResult> {
    this.requireAccepting()
    const bytes = Buffer.from(request.bytesBase64, 'base64')
    return Object.freeze(await writeHumanAvatar(humanAvatarsRoot(), request.name, request.mediaType ?? 'application/octet-stream', bytes))
  }

  /** Read one human avatar back; removed entries throw and the UI falls back to hue/initial. */
  @Remote('getHumanAvatar')
  async getHumanAvatar(request: AgentTeamGetHumanAvatarRequest): Promise<AgentTeamGetHumanAvatarResult> {
    const stored = await readHumanAvatar(humanAvatarsRoot(), request.avatarRef)
    if (stored === undefined) throw new Error(`human avatar '${request.avatarRef}' is no longer stored`)
    return Object.freeze({ name: stored.name, mediaType: stored.mediaType, byteSize: stored.byteSize, bytesBase64: stored.bytes.toString('base64') })
  }

  /** Remove one human avatar entry; the UI falls back to hue/initial afterwards. */
  @Remote('removeHumanAvatar')
  async removeHumanAvatar(request: AgentTeamRemoveHumanAvatarRequest): Promise<AgentTeamRemoveHumanAvatarResult> {
    this.requireAccepting()
    await removeHumanAvatar(humanAvatarsRoot(), request.avatarRef)
    return Object.freeze({ removed: true })
  }

  /**
   * Overwrite the Human profile fields the caller supplies. The schema supplies the shape; this method adds the two judgements it cannot make
   * (a non-empty name, a name no live Member answers to); the settings service persists the result and applies it live.
   * No expected revision: the last write wins. The stored document can also change outside this method (settings document opener, text editor).
   */
  @Remote('setHumanProfile')
  async setHumanProfile(request: AgentTeamSetHumanProfileRequest): Promise<AgentTeamSetHumanProfileResult> {
    this.requireAccepting()
    const settings = this.ctx.get('settings')
    if (settings === undefined) throw new Error('the settings service is unavailable')
    const name = request.name === undefined ? undefined : assertValidHumanName(request.name)
    if (name !== undefined) this.validateHumanProfile({ name })
    const ops: SettingsPathOp[] = []
    if (name !== undefined) ops.push({ op: 'set', path: ['name'], value: name })
    if (request.avatarRef === null) ops.push({ op: 'unset', path: ['avatarRef'] })
    else if (request.avatarRef !== undefined) ops.push({ op: 'set', path: ['avatarRef'], value: request.avatarRef })
    if (ops.length !== 0) {
      // The settings namespace is this Host row's id, addressed by name rather than `ctx.fiber.entry`: a Remote call runs under its caller's context,
      // whose fiber entry is the RPC gateway's row (`typert-gateway`). shipping.spec.ts pins the constant to the row `cordis.patch.yml` declares.
      await settings.mutate(HUMAN_PROFILE_SETTINGS_NAMESPACE, ops)
    }
    return Object.freeze({ ...this.humanProfile() })
  }

  /** Human existing-Thread reply; unread and revision conflicts are business outcomes. */
  @Remote('reply')
  async reply(request: AgentTeamReplyRequest): Promise<AgentTeamReplyResult> {
    return this.replyAs(this.humanCall(request.workspaceId), request)
  }

  @Remote('readMessage')
  readMessage(request: AgentTeamReadMessageRequest): AgentTeamReadMessageResult {
    return this.readMessageAs(this.humanCall(request.workspaceId), request)
  }

  /** Human's personal Attention operation. */
  @Remote('changeAttention')
  async changeAttention(request: AgentTeamThreadAttentionRequest): Promise<AgentTeamThreadAttentionResult | AgentTeamMainAttentionResult> {
    const actor = this.humanCall(request.workspaceId)
    const result = await this.requireLedger().changeAttention({ ...request, actor })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /** Human Inbox projection; the Web Client consumes the direct-only slice as its mention queue. */
  @Remote('inbox')
  inbox(request: AgentTeamInboxRequest): AgentTeamInbox {
    this.requireWorkspace(request.workspaceId)
    this.scheduleTaskReminderEvaluation()
    return this.requireLedger().inbox(agentTeamHumanActor(), request)
  }

  @Remote('taskBoard')
  taskBoard(request: AgentTeamTaskBoardRequest): AgentTeamTaskBoard {
    this.requireWorkspace(request.workspaceId)
    return this.requireLedger().taskBoard(agentTeamHumanActor(), request)
  }

  /** Human's durable, atomically acknowledged Thread read. */
  @Remote('readThread')
  async readThread(request: AgentTeamThreadReadRequest): Promise<AgentTeamThreadReadResult> {
    const actor = this.humanCall(request.workspaceId)
    const result = await this.requireLedger().readThread({ ...request, actor })
    // A read that made no progress commits no operation and carries no receipt.
    const receipt = result.committed ? result.value.receipt : undefined
    if (receipt !== undefined) this.emitCommitted(receipt)
    return result.value
  }

  /** Human-only durable Attention observations for one Thread. */
  @Remote('threadObservations')
  threadObservations(request: AgentTeamThreadObservationsRequest): AgentTeamThreadObservations {
    this.requireWorkspace(request.workspaceId)
    return this.requireLedger().threadObservations(agentTeamHumanActor(), request)
  }

  /** Human's non-mutating bounded Thread history. */
  @Remote('threadHistory')
  threadHistory(request: AgentTeamThreadHistoryRequest): AgentTeamThreadHistory {
    this.requireWorkspace(request.workspaceId)
    return this.requireLedger().threadHistory(agentTeamHumanActor(), request)
  }

  /** Return the existing bounded public Workspace discovery projection. */
  @Remote('view')
  view(request: AgentTeamViewRequest): AgentTeamView {
    this.requireWorkspace(request.workspaceId)
    return this.requireLedger().view(request)
  }

  /** Read-only snapshot of one Member's private memory: the three published categories, names, kinds, sizes and symlink targets, never content. */
  @Remote('memberMemory')
  async memberMemory(request: AgentTeamMemberMemoryRequest): Promise<AgentTeamMemberMemoryTree> {
    this.requireWorkspace(request.workspaceId)
    const ledger = this.requireLedger()
    const member = ledger.getMember(request.memberId)
    if (member === undefined) throw new Error(`unknown Agent Member '${request.memberId}'`)
    if (member.state === 'archived') throw new Error(`Agent Member '${member.memberId}' is archived and no longer readable`)
    if (!ledger.participatesIn(member.memberId, request.workspaceId)) {
      throw new Error(`Agent Member '${member.handle}' does not participate in Workspace '${request.workspaceId}'`)
    }
    const tree = await readMemberMemoryTree(member.privateMemoryPath)
    return Object.freeze({ memberId: member.memberId, entries: tree.entries, truncated: tree.truncated, unreadable: tree.unreadable })
  }

  /** Agent-only start of a discussion or Task Thread; Project owners only. */
  async startThreadForAgent(agent: Agent, request: AgentTeamStartThreadRequest): Promise<AgentTeamStartThreadResult> {
    const call = this.messageCall(agent, request.workspaceId)
    return this.startThreadAs(call.actor, request, call.call)
  }

  /** Agent-only Main stream Message. */
  async postMainMessageForAgent(agent: Agent, request: AgentTeamPostMainMessageRequest): Promise<AgentTeamPostMainMessageResult> {
    const call = this.messageCall(agent, request.workspaceId)
    return this.postMainMessageAs(call.actor, request, call.call)
  }

  /** Agent-only Main stream read; a read with nothing to acknowledge commits nothing. */
  async readMainStreamForAgent(agent: Agent, request: AgentTeamMainStreamReadRequest,
    select?: (read: AgentTeamMainStreamReadResult & { readonly visibleMessageRefs: readonly AgentTeamMessageRef[]; readonly visibleActivityRefs: readonly AgentTeamActivityRef[] }) => number,
  ): Promise<AgentTeamMainStreamReadResult & { readonly visibleMessageRefs: readonly AgentTeamMessageRef[]; readonly visibleActivityRefs: readonly AgentTeamActivityRef[] }> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().readMainStream({ ...request, actor, call }, select === undefined ? undefined
      : preview => select(this.mainReadContext(agent, actor, request, preview)))
    if (result.committed && result.value.receipt !== undefined) this.emitCommitted(result.value.receipt)
    return this.mainReadContext(agent, actor, request, result.value)
  }

  private mainReadContext(agent: Agent, actor: AgentTeamMemberActor, request: AgentTeamMainStreamReadRequest, read: AgentTeamMainStreamReadResult) {
    const surface = visibleTeamSurface(agent)
    const unread = read.entries.filter(entry => entry.unread)
    const history = this.requireLedger().mainStreamHistory(actor, { ...request,
      beforeSequence: unread[0]?.sequence ?? read.standing.head + 1, limit: 4 })
    const background = history.entries.filter(entry => entry.kind === 'message'
      && !unread.some(fact => fact.sequence === entry.sequence)
      && !isMainEntryOnSurface(surface, entry, read.projectRef))
      .map(entry => ({ ...entry, unread: false, direct: false }))
    const visibleMessageRefs = unread.flatMap(entry => entry.kind === 'message'
      && isMainEntryOnSurface(surface, entry, read.projectRef) ? [entry.message.messageRef] : [])
    const visibleActivityRefs = unread.flatMap(entry => entry.kind === 'activity'
      && isMainEntryOnSurface(surface, entry, read.projectRef) ? [entry.activity.activityRef] : [])
    // The ledger's page keeps its already-read Thread cards: a card is current
    // state, not unread work, and dropping it hid every Thread the reader had
    // already acknowledged once a newer entry arrived.
    const page = read.entries.filter(entry => entry.kind === 'thread-card')
    const merged = [...page, ...background, ...unread]
      .filter((entry, index, entries) => entries.findIndex(item => item.sequence === entry.sequence) === index)
      .sort((left, right) => left.sequence - right.sequence)
    return { ...read, entries: merged, visibleMessageRefs, visibleActivityRefs }
  }

  mainStreamHistoryForAgent(agent: Agent, request: AgentTeamMainStreamHistoryRequest): AgentTeamMainStreamHistory {
    this.requireCurrentExecution(agent)
    const actor = this.memberActor(agent)
    this.requireAgentWorkspace(actor, request.workspaceId)
    return this.requireLedger().mainStreamHistory(actor, request)
  }

  /** Agent-only existing-Thread reply. */
  async replyForAgent(agent: Agent, request: AgentTeamReplyRequest): Promise<AgentTeamReplyResult> {
    const call = this.messageCall(agent, request.workspaceId)
    return this.replyAs(call.actor, request, call.call)
  }

  /** Read one Message back verbatim, for the reader that has to answer it. */
  readMessageForAgent(agent: Agent, request: AgentTeamReadMessageRequest): AgentTeamReadMessageResult {
    return this.readMessageAs(this.memberCall(agent, request.workspaceId), request)
  }

  /** Agent-only personal Attention change. */
  async changeAttentionForAgent(agent: Agent, request: AgentTeamThreadAttentionRequest): Promise<AgentTeamThreadAttentionResult | AgentTeamMainAttentionResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().changeAttention({ ...request, actor, call })
    if (result.committed) this.emitCommitted(result.value.receipt)
    return result.value
  }

  attentionStatusForAgent(agent: Agent, request: { workspaceId: AgentTeamViewRequest['workspaceId']; threadRef?: AgentTeamThreadAttentionRequest['threadRef'] | undefined; taskRef?: AgentTeamTask['taskRef'] | undefined }): AgentTeamThreadAttentionStatus {
    this.requireCurrentExecution(agent)
    const actor = this.memberActor(agent)
    this.requireAgentWorkspace(actor, request.workspaceId)
    return this.requireLedger().attentionStatus(actor, request)
  }

  /** The Agent's own Main stream Attention on one Project, answered without writing. */
  mainAttentionStatusForAgent(agent: Agent, request: { workspaceId: AgentTeamViewRequest['workspaceId']; projectRef: AgentTeamProjectRef }): AgentTeamMainAttentionStatus {
    this.requireCurrentExecution(agent)
    const actor = this.memberActor(agent)
    this.requireAgentWorkspace(actor, request.workspaceId)
    return this.requireLedger().mainAttentionStatus(actor, request)
  }

  /** Agent-only Claim mutation. */
  async changeClaimForAgent(agent: Agent, request: AgentTeamClaimRequest): Promise<AgentTeamClaimResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().changeClaim({ ...request, actor, call })
    this.emitCommittedOutcome(result)
    return result.value
  }

  listClaimsForAgent(agent: Agent, request: { workspaceId: AgentTeamViewRequest['workspaceId']; taskRef: AgentTeamTask['taskRef'] }): AgentTeamClaimList {
    this.requireCurrentExecution(agent)
    const actor = this.memberActor(agent)
    this.requireAgentWorkspace(actor, request.workspaceId)
    return this.requireLedger().listClaims(actor, request)
  }

  async promoteThreadForAgent(agent: Agent, request: AgentTeamPromoteThreadRequest): Promise<AgentTeamPromoteThreadResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().promoteThread({ ...request, actor, call })
    this.emitCommittedOutcome(result)
    return result.value
  }

  /** Agent-only Task resolution: accept (in_review, never self-executed), close, reopen. */
  async changeTaskForAgent(agent: Agent, request: AgentTeamTaskRequest): Promise<AgentTeamTaskResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().changeTask({ ...request, actor, call })
    this.emitCommittedOutcome(result)
    return result.value
  }

  /** Agent-only accountability transfer to another Project owner or the Human. */
  async transferTaskForAgent(agent: Agent, request: AgentTeamTransferTaskRequest): Promise<AgentTeamTransferTaskResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().transferTask({ ...request, actor, call })
    this.emitCommittedOutcome(result)
    return result.value
  }

  taskBoardForAgent(agent: Agent, request: Omit<AgentTeamTaskBoardRequest, 'workspaceId'> & { readonly workspaceId?: WorkspaceId }): AgentTeamTaskBoard {
    this.requireCurrentExecution(agent)
    const actor = this.memberActor(agent)
    if (request.workspaceId === undefined) return this.requireLedger().memberTaskBoard(actor, request)
    this.requireAgentWorkspace(actor, request.workspaceId)
    return this.requireLedger().taskBoard(actor, { ...request, workspaceId: request.workspaceId })
  }

  inboxForAgent(agent: Agent, request: { readonly workspaceId?: WorkspaceId; readonly limit?: number }): AgentTeamInbox {
    this.requireCurrentExecution(agent)
    this.scheduleTaskReminderEvaluation()
    const actor = this.memberActor(agent)
    if (request.workspaceId === undefined) return this.requireLedger().memberInbox(actor, request)
    this.requireAgentWorkspace(actor, request.workspaceId)
    return this.requireLedger().inbox(actor, { ...request, workspaceId: request.workspaceId })
  }

  /**
   * The reader's own control receipts, on their own page. It is answered without
   * writing: a receipt is confirmed by the ordinary read that presents its fact,
   * never by looking at this listing.
   */
  controlInboxForAgent(agent: Agent, request: AgentTeamControlInboxRequest = {}): AgentTeamControlInbox {
    this.requireCurrentExecution(agent)
    return this.requireLedger().memberControlInbox(this.memberActor(agent), request)
  }

  /**
   * One narrow control read. `select` runs inside the ledger's queue, against
   * the state the write will see, and decides whether the result fits the
   * reading budget: a refusal leaves every marker unread, so a capacity failure
   * consumes nothing. The Human never reads a receipt, and no Agent reads
   * another's.
   */
  async readControlFactForAgent(agent: Agent, request: AgentTeamControlReadRequest,
    select?: (preview: AgentTeamControlReadResult) => boolean): Promise<AgentTeamLedgerResult<AgentTeamControlReadResult>> {
    const { actor, call } = this.controlReadCall(agent)
    const result = await this.requireLedger().readControlFact({ ...request, actor, call }, select)
    if (result.committed) this.emitCommitted(result.value.receipt!)
    return result
  }

  async readThreadForAgent(agent: Agent, request: AgentTeamThreadReadRequest,
    select?: (read: AgentTeamThreadReadResult & { readonly visibleMessageRefs: readonly AgentTeamMessageRef[]; readonly visibleActivityRefs: readonly AgentTeamActivityRef[] }) => number,
  ): Promise<AgentTeamThreadReadResult & { readonly visibleMessageRefs: readonly AgentTeamMessageRef[]; readonly visibleActivityRefs: readonly AgentTeamActivityRef[] }> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().readThread({ ...request, actor, call }, select === undefined ? undefined
      : preview => select(this.threadReadContext(agent, actor, request, preview)))
    const receipt = result.committed ? result.value.receipt : undefined
    if (receipt !== undefined) this.emitCommitted(receipt)
    const read = this.threadReadContext(agent, actor, request, result.committed ? result.value : { ...result.value, reminders: [] })
    if (receipt !== undefined) this.afterAcceptanceRead(agent, actor.memberId, read)
    return read
  }

  private threadReadContext(agent: Agent, actor: AgentTeamMemberActor, request: AgentTeamThreadReadRequest, snapshot: AgentTeamThreadReadResult) {
    const surface = visibleTeamSurface(agent)
    const unread = snapshot.facts.filter(entry => entry.unread)
    const history = this.requireLedger().threadHistory(actor, { ...request,
      beforeSequence: unread[0]?.fact.sequence ?? snapshot.thread.revision + 1, limit: 4 })
    const anchor = { fact: { kind: 'message' as const, sequence: snapshot.anchor.sequence, message: snapshot.anchor,
      mentions: snapshot.anchorMentions, occurredAt: snapshot.anchor.occurredAt }, unread: false, direct: false }
    const background = [anchor, ...history.facts.filter(fact => fact.kind === 'message')
      .map(fact => ({ fact, unread: false, direct: false }))]
      .filter((entry, index, entries) => !unread.some(item => item.fact.sequence === entry.fact.sequence)
        && entries.findIndex(item => item.fact.sequence === entry.fact.sequence) === index
        && !isFactOnSurface(surface, entry, snapshot.thread.threadRef))
    const facts = [...background, ...unread].sort((left, right) => left.fact.sequence - right.fact.sequence)
    const read = this.withReplyContexts({ ...snapshot, facts }, request.workspaceId)
    const visibleMessageRefs = unread.flatMap(entry => entry.fact.kind === 'message'
      && isFactOnSurface(surface, entry, read.thread.threadRef) ? [entry.fact.message.messageRef] : [])
    const visibleActivityRefs = unread.flatMap(entry => entry.fact.kind === 'activity'
      && isFactOnSurface(surface, entry, read.thread.threadRef) ? [entry.fact.activity.activityRef] : [])
    return { ...read, visibleMessageRefs, visibleActivityRefs }
  }

  /**
   * A read that acknowledged the acceptance of work this Member contributed to hands the reader one reminder to write down what is durable,
   * and, above the acceptance budget, one compaction once the Agent settles. Priced from the committed read, never persisted, never reverses it.
   */
  private afterAcceptanceRead(agent: Agent, memberId: AgentTeamMemberId, read: AgentTeamThreadReadResult): void {
    // A retiring Agent is about to be disposed; a reminder injected into its
    // Session would be discarded unread.
    if (this.retiringAgents.has(agent)) return
    const task = read.task
    if (task === undefined || task.resolution !== 'accepted' || task.status !== 'done') return
    if (!this.acceptedOwnWork(read, memberId)) return
    // One boundary per turn: several accepted reads in one turn must not queue
    // several identical reminders or race two compactions.
    if (this.acceptanceBoundaries.has(agent)) return
    this.acceptanceBoundaries.add(agent)
    const engine = this.compactionEngineFor(agent)
    const plan = planAcceptanceContext({ usageTokens: this.measureContext(agent), canCompact: engine !== undefined })
    try {
      const reminder = createAcceptanceReminder(plan.action)
      if (this.admitNewTurn(agent, () => agent.followup(reminder), 'acceptance reminder').kind === 'refused') return
    } catch (error) {
      this.ctx.logger.warn(`agent-team: could not deliver the acceptance reminder to ${this.memberScope(memberId, agent.id)}: ${failureDetail(error)}`)
      return
    }
    if (plan.action === 'compact' && engine !== undefined) this.scheduleAcceptanceCompaction(agent, memberId, engine)
  }

  /**
   * Whether this read acknowledged an acceptance that concluded the reader's own
   * work. An observer following the Thread sees the same accept as unread, and a
   * boundary that told it to close its books would be describing someone else's
   * finished Task.
   */
  private acceptedOwnWork(read: AgentTeamThreadReadResult, memberId: AgentTeamMemberId): boolean {
    const ledger = this.requireLedger()
    return read.facts.some(entry => {
      if (!entry.unread || entry.fact.kind !== 'activity') return false
      const activity = entry.fact.activity
      if (activity.kind !== 'accept') return false
      const own = [...activity.acceptedClaimRefs ?? [], ...activity.completedClaimRefs ?? []]
      return own.some(claimRef => ledger.getClaim(claimRef)?.owner === memberId)
    })
  }

  /** Measured context, or undefined when the meter cannot price this Session. */
  private measureContext(agent: Agent): number | undefined {
    try {
      return this.ctx.tokenMeter.measure(agent.session).totalTokens
    } catch (error) {
      this.ctx.logger.warn(`agent-team: could not price Session '${agent.id}' for the acceptance boundary: ${failureDetail(error)}`)
      return undefined
    }
  }

  /** The compaction engine in one Member Agent's preset scope, or undefined when it mounts none. */
  private compactionEngineFor(agent: Agent): CompactionEngine | undefined {
    return this.ctx.agentPresets.serviceFor(agent, 'compaction')
  }

  /**
   * Compact once the Agent settles. Acceptance usually lands mid-turn, so the
   * work is deferred to the boundary the engine requires: `compactNow` opens its
   * own maintenance phase, which the loop refuses while a turn is running, and
   * it is the only public entry that compacts without an open turn.
   */
  private scheduleAcceptanceCompaction(agent: Agent, memberId: AgentTeamMemberId, engine: CompactionEngine): void {
    void this.runAcceptanceCompaction(agent, memberId, engine).catch(error => {
      this.ctx.logger.warn(`agent-team: acceptance compaction failed for ${this.memberScope(memberId, agent.id)}: ${failureDetail(error)}`)
    })
  }

  private async runAcceptanceCompaction(agent: Agent, memberId: AgentTeamMemberId, engine: CompactionEngine): Promise<void> {
    const memberKey = this.originExecutionKeyFor(memberId)
    await Promise.race([agent.whenIdle(), this.shutdown.promise])
    if (this.shutdownController.signal.aborted || !this.accepting) return
    // Re-read after every wait: a swap or a dispose may have replaced the Agent,
    // and compacting a retiring Session would append a `compaction/start` to a
    // log whose writer is being released.
    if (this.retiringAgents.has(agent) || memberKey === undefined || this.executionHandleFor(memberKey)?.agent !== agent) return
    const result = await engine.compactNow(agent, this.shutdownController.signal)
    if (result === null) {
      this.ctx.logger.info(`agent-team: ${this.memberScope(memberId, agent.id)} had no compactable range at its acceptance boundary`)
      return
    }
    this.ctx.logger.info(`agent-team: compacted ${this.memberScope(memberId, agent.id)} at its acceptance boundary: ${result.shadowedSeqs.length} history item(s), ~${result.shadowedTokenCount} tokens`)
  }

  /**
   * Agent-only direct message: append the audit-only dm-sent operation, then inject the body into the recipient's live session.
   * The commit is the durable fact; a missing handle or failed wake returns a structured delivery error while the DM stays durable for recovery.
   */
  async dmForAgent(agent: Agent, request: AgentTeamDmRequest): Promise<AgentTeamDmResult> {
    const { actor, call } = this.memberCallWith(agent, request.workspaceId)
    const result = await this.requireLedger().sendDm({ ...request, actor, call })
    if (!result.committed) return result.value
    this.emitCommitted(result.value.receipt)
    const recipient = result.value.recipient
    const recipientKey: WorkspaceExecutionKey = { memberId: recipient.memberId, workspaceId: request.workspaceId }
    const handle = this.executionHandleAt(recipientKey)
    if (handle === undefined) {
      throw new AgentTeamDmDeliveryError(recipient.memberId, recipient.handle, `DM recorded but not delivered: Agent Member '${recipient.handle}' has no live session; it will find the message in its DM history after recovery`)
    }
    const message = createUserMessage({
      content: [{ type: 'text', text: this.dmRelayText(agent, recipient, request.body.trim(), result.value.receipt.occurredAt, result.value.receipt.operationId, request.workspaceId) }],
      source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'relay' },
    })
    // A cold generation is swapped before the relay lands, and an in-flight swap holds the relay until the successor exists,
    // since delivering into a Session about to be disposed would lose the DM. The handle is re-read afterwards because a swap replaces the Agent.
    const gate = await this.wakeGateFor(handle.agent)
    const recipientAgent = this.executionHandleAt(recipientKey)?.agent
    if (gate !== undefined || recipientAgent === undefined) {
      throw new AgentTeamDmDeliveryError(recipient.memberId, recipient.handle, `DM recorded but not delivered: ${gate?.message ?? 'the Member has no live session after changing generation'}`)
    }
    try {
      // An idle recipient gets one ordinary turn; a busy one is steered into
      // its current turn — the same wake split subagent continuations use.
      const delivery = recipientAgent.status === 'idle'
        ? this.admitNewTurn(recipientAgent, () => recipientAgent.followup(message), 'DM relay')
        : this.admitDelivery(recipientAgent, () => recipientAgent.steer(message), 'DM relay')
      if (delivery.kind === 'refused') {
        throw new AgentTeamDmDeliveryError(recipient.memberId, recipient.handle, `DM recorded but not delivered: the Member's concurrency budget refused a new turn at this address (${delivery.reason}); the DM stays in its durable history and this address is not replaced by another`)
      }
    } catch (error) {
      if (error instanceof AgentTeamDmDeliveryError) throw error
      throw new AgentTeamDmDeliveryError(recipient.memberId, recipient.handle, `DM recorded but not delivered: ${error instanceof Error ? error.message : String(error)}`)
    }
    return result.value
  }

  /** Relay body: the DM itself plus one bounded line of adjacent context. */
  private dmRelayText(senderAgent: Agent, recipient: AgentTeamAgentMember, body: string, occurredAt: string, excluding: AgentTeamOperationId, workspaceId: WorkspaceId): string {
    const sender = this.memberForAgent(senderAgent)
    const prior = this.requireLedger().dmHistoryBetween(senderAgent.id, recipient.memberId, excluding)
    const header = `Direct message from @${sender?.handle ?? 'a Team Member'} at ${formatTeamTimestamp(occurredAt)}:`
    const context = prior === undefined ? '' : `\n\n[most recent prior DM between you: ${prior}]`
    return `${header}\nWorkspace: ${workspaceId}\n\n${body}${context}`
  }

  threadHistoryForAgent(agent: Agent, request: AgentTeamThreadHistoryRequest): AgentTeamThreadHistory {
    this.requireCurrentExecution(agent)
    const actor = this.memberActor(agent)
    this.requireAgentWorkspace(actor, request.workspaceId)
    const history = this.requireLedger().threadHistory(actor, request)
    // Paging back to answer something is exactly when the target may sit
    // outside the window, so a history page carries the same context a read does.
    const contexts = this.replyContextsFor(history.facts, request.workspaceId)
    if (contexts.size === 0) return history
    const anchorRef = history.anchor.replyToMessageRef
    const anchorReplyTo = anchorRef === undefined ? undefined : contexts.get(anchorRef)
    return Object.freeze({
      ...history,
      ...(anchorReplyTo === undefined ? {} : { anchor: Object.freeze({ ...history.anchor, replyTo: anchorReplyTo }) }),
      facts: Object.freeze(history.facts.map(fact => this.withReplyTo(fact, contexts))),
    })
  }

  private withReplyContexts(value: AgentTeamThreadReadResult, workspaceId: WorkspaceId): AgentTeamThreadReadResult {
    const contexts = this.replyContextsFor(value.facts.map(entry => entry.fact), workspaceId)
    if (contexts.size === 0) return value
    // The anchor is read out of the same window and may itself be a reply, so
    // it is decorated from the same resolution rather than left out.
    const anchorRef = value.anchor.replyToMessageRef
    const anchorReplyTo = anchorRef === undefined ? undefined : contexts.get(anchorRef)
    return Object.freeze({
      ...value,
      ...(anchorReplyTo === undefined ? {} : { anchor: Object.freeze({ ...value.anchor, replyTo: anchorReplyTo }) }),
      facts: Object.freeze(value.facts.map(entry => {
        const fact = this.withReplyTo(entry.fact, contexts)
        return fact === entry.fact ? entry : Object.freeze({ ...entry, fact })
      })),
    })
  }

  /** Live participation addresses; paths remain owned by the Harness registry. */
  /** Active Projects the Agent's Member owns, for the per-step Member context; undefined while the ledger predates Project owners. */
  ownedProjectsForAgent(agent: Agent): readonly AgentTeamProject[] | undefined {
    const member = this.memberForAgent(agent)
    const ledger = this.requireLedger()
    if (member === undefined || ledger.status().rulesVersion < 2) return undefined
    return ledger.ownedProjects(member.memberId)
  }

  workspacesForAgent(agent: Agent): readonly { readonly workspaceId: WorkspaceId; readonly path: string | undefined; readonly default: boolean }[] {
    const actor = this.memberActor(agent)
    const member = this.requireLedger().getMember(actor.memberId)!
    return Object.freeze(this.requireLedger().workspacesOf(actor.memberId).map(workspaceId => Object.freeze({
      workspaceId, path: this.ctx.workspaceRegistry.get(workspaceId)?.path, default: workspaceId === member.workspaceId,
    })))
  }

  /** Agent-only bounded discovery projection; participation list carries registry titles when known. */
  viewForAgent(agent: Agent, request: AgentTeamViewRequest): AgentTeamView {
    this.requireCurrentExecution(agent)
    const member = this.memberForAgent(agent)
    if (member === undefined) throw new Error('Agent is not an active Team Member')
    if (!this.requireLedger().participatesIn(member.memberId, request.workspaceId)) throw new Error('Member cannot view another Workspace')
    const view = this.requireLedger().view(request, member.memberId)
    return Object.freeze({ ...view, workspaces: Object.freeze(view.workspaces.map(participation => {
      const title = this.ctx.workspaceRegistry.get(participation.workspaceId)?.title
      return title === undefined ? participation : Object.freeze({ ...participation, title })
    })) })
  }

  validateLedger(): void {
    this.requireLedger().validate()
  }

  /**
   * Validate the durable ledger for the invariant's mount check. The
   * constructor already re-derived every durable record against its own
   * scratch projection, so this adopts that conclusion once while nothing has
   * committed since; every other call, and every commit-driven validation,
   * replays the whole table again.
   */
  validateLedgerAtMount(): void {
    this.requireLedger().validateAtMount()
  }

  /**
   * Why a carried-input replay did not run. Each reason is a state the Host
   * accepts and continues from, never an error: a blocked replay would turn a
   * problem in a Session the Member no longer runs in into permanent
   * unavailability.
   */
  private skipCarriedInput(memberId: AgentTeamMemberId, previousSessionId: SessionId, reason: 'started-generation' | 'corrupt' | 'refused', detail?: string): 0 {
    const member = this.memberLabel(memberId)
    if (reason === 'started-generation') {
      // Nothing is lost: the carried input was delivered after activation (or
      // superseded) before the generation's first own turn could run.
      this.ctx.logger.info(`agent-team: skipping carried-input replay for member '${member}': the current Session '${previousSessionId}' already started a generation`)
      return 0
    }
    const fault = reason === 'corrupt'
      ? 'is corrupt'
      : 'is refused by the session-format migration'
    this.ctx.logger.warn(`agent-team: previous Session '${previousSessionId}' holding carried input for member '${member}' ${fault}: ${detail}; skipping the replay`)
    return 0
  }

  /**
   * Replay the carried input a generation swap left on the previous Session
   * (§18.11). The replay awaits a stored read and then delivers, so the lease
   * is rechecked after the read settles and again before every delivery: a
   * Member suspended, disabled or re-bound meanwhile receives none of its
   * input, which the outer postcheck would be far too late to prevent.
   */
  private async replayCarriedInput(memberId: AgentTeamMemberId, transition: AgentTeamExecutionTransition | undefined, agent: Agent, generationStarted: boolean, leaseHeld?: () => boolean): Promise<number> {
    if (transition === undefined || transition.targetSessionId !== agent.session.id) return 0
    if (generationStarted && transition.inputFromSeq === undefined) return this.skipCarriedInput(memberId, agent.session.id, 'started-generation')
    let inspectionEvents: readonly SessionEvent[]
    let inspectionInherited: SessionLogOffset
    const previousRead = await this.sessionReader.read(transition.previousSessionId)
    // The read awaited: the lease is rechecked before the fold reads this
    // Agent's own events and before anything is delivered to it.
    if (leaseHeld !== undefined && !leaseHeld()) return 0
    if (!previousRead.ok) {
      const failure = previousRead.failure
      if (failure.kind === 'corrupt') return this.skipCarriedInput(memberId, transition.previousSessionId, 'corrupt', failure.detail)
      if (failure.kind === 'refused') return this.skipCarriedInput(memberId, transition.previousSessionId, 'refused', failure.detail)
      throw new StoredSessionReadError(`the previous Session '${transition.previousSessionId}' holding the Member's carried input is unreadable (${failure.kind}): ${failure.detail}`, failure)
    }
    inspectionEvents = previousRead.inspection.events
    inspectionInherited = previousRead.inspection.inheritedEventCount
    const state = foldTeamContextProjection(
      inspectionEvents,
      { sessionId: transition.previousSessionId, inheritedEventCount: inspectionInherited,
        ...(transition.inputFromSeq === undefined ? {} : { inputFromSeq: transition.inputFromSeq }) },
    )
    const carried = carriedInputOf(state, inspectionEvents)
    if (carried.length === 0) return 0
    const known = new Set<string>()
    for (const event of agent.session.ownEvents()) {
      if (event.type !== 'user/message') continue
      const id = (event.data as { id?: string }).id
      if (id !== undefined) known.add(id)
    }
    for (const pending of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
      known.add(pending.id)
    }
    let redelivered = 0
    for (const message of carried) {
      if (known.has(message.id)) continue
      // Each delivery is its own successor of the read: the lease decides again
      // before it, so a revocation that lands mid-replay stops the replay rather
      // than handing the rest to a scope that no longer owns it.
      if (leaseHeld !== undefined && !leaseHeld()) return redelivered
      if (this.admitNewTurn(agent, () => agent.followup(message), 'carried input replay').kind === 'refused') return redelivered
      redelivered += 1
    }
    if (redelivered > 0) this.ctx.logger.info(`agent-team: redelivered ${redelivered} carried input message(s) for member '${this.memberLabel(memberId)}' after the generation crash recovery`)
    return redelivered
  }

  /** The persistence capability's identity right now, or undefined when it can no longer be resolved: an absent or replaced service is never the captured one. */
  private currentPersistenceIdentity(): symbol | undefined {
    try {
      return this.ctx.sessionPersistence.identity
    } catch {
      return undefined
    }
  }

  private currentWorkspaceBindingFor(memberId: AgentTeamMemberId, workspaceId: WorkspaceId, actualSessionId: SessionId, expectedBinding?: AgentTeamWorkspaceExecutionBinding): AgentTeamWorkspaceExecutionBinding | undefined {
    const ledger = this.requireLedger()
    const member = ledger.getMember(memberId)
    return qualifyWorkspaceBinding({
      memberId,
      workspaceId,
      actualSessionId,
      enabled: member !== undefined && member.state === 'enabled',
      binding: ledger.executionBindingOf(memberId, workspaceId),
      ...(expectedBinding === undefined ? {} : { expectedBinding }),
    })
  }

  /** The address one Agent's events belong to, or nothing when it is no longer this Member's current execution: exact entry, the live handle under that entry's own key, live accepting scope, enabled participating Member, and an active Binding on its own Session. Missing facts answer `undefined`; a passive event must not throw. */
  private recoveryExecutionForAgent(agent: Agent): WorkspaceExecutionKey | undefined {
    const entry = this.executionOwners.forAgent(agent)
    if (entry === undefined || this.executionHandleAt(entry.key) !== entry.handle) return undefined
    if (!this.accepting || this.retiringAgents.has(agent)) return undefined
    try {
      agent.ctx.fiber.assertActive()
    } catch {
      return undefined
    }
    const ledger = this.ledger
    const member = ledger?.getMember(entry.key.memberId)
    if (ledger === undefined || member === undefined || member.state !== 'enabled') return undefined
    if (!ledger.participatesIn(entry.key.memberId, entry.key.workspaceId)) return undefined
    return this.currentWorkspaceBindingFor(entry.key.memberId, entry.key.workspaceId, agent.session.id) === undefined
      ? undefined
      : entry.key
  }

  private currentOriginBindingFor(memberId: AgentTeamMemberId, actualSessionId: SessionId, expectedBinding?: AgentTeamWorkspaceExecutionBinding): AgentTeamWorkspaceExecutionBinding | undefined {
    const workspaceId = this.requireLedger().getMember(memberId)?.workspaceId
    return workspaceId === undefined
      ? undefined
      : this.currentWorkspaceBindingFor(memberId, workspaceId, actualSessionId, expectedBinding)
  }

  /** The owner of one execution address, read from the live handle store by that exact key: the origin-gated accessors answer nothing for another Workspace. */
  private optionalToolExecutionOwner(key: WorkspaceExecutionKey): MemberToolExecutionOwner | undefined {
    const handle = this.executionOwners.lookup(key)?.handle
    if (handle === undefined) return undefined
    const agent = handle.agent
    const binding = this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id)
    if (binding === undefined) return undefined
    if (!this.accepting || this.retiringAgents.has(agent)) return undefined
    try {
      agent.ctx.fiber.assertActive()
    } catch {
      return undefined
    }
    return Object.freeze({ key, agent, current: () => this.optionalToolExecutionOwnerHeld(key, agent, binding) })
  }

  /** Hand a Member-level intent change to every address that executes it: a per-Member save is not a per-address one. */
  private scheduleOptionalTools(memberId: AgentTeamMemberId): void {
    for (const entry of this.executionOwners.entries(memberId)) {
      const owner = this.optionalToolExecutionOwner(entry.key)
      if (owner !== undefined) this.optionalTools.schedule(owner)
    }
  }

  /** The owner of one exact generation, for a release that must name the Agent it retires. */
  private optionalToolOwnerOf(key: WorkspaceExecutionKey, agent: Agent): MemberToolExecutionOwner {
    const binding = this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id)
    return Object.freeze({ key, agent, current: () => binding !== undefined && this.optionalToolExecutionOwnerHeld(key, agent, binding) })
  }

  private optionalToolExecutionOwnerHeld(key: WorkspaceExecutionKey, agent: Agent, binding: AgentTeamWorkspaceExecutionBinding): boolean {
    const handle = this.executionOwners.lookup(key)?.handle
    if (handle === undefined || handle.agent !== agent) return false
    if (!this.accepting || this.retiringAgents.has(agent)) return false
    try {
      agent.ctx.fiber.assertActive()
    } catch {
      return false
    }
    return this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id, binding) !== undefined
  }

  /**
   * The owner of one notification address, read from the live handle store by
   * that exact key. A notification belongs to the execution that owns the
   * address, not to whichever Workspace the Member happens to call origin: the
   * origin-gated accessors answer nothing for another Workspace, so they are
   * not what this gate may ask.
   */
  private notificationOwnerFor(key: WorkspaceExecutionKey, actualAgent?: Agent): NotificationExecutionOwner | undefined {
    const handle = this.executionOwners.lookup(key)?.handle
    if (handle === undefined) return undefined
    const agent = handle.agent
    if (actualAgent !== undefined && agent !== actualAgent) return undefined
    const member = this.ledger?.getMember(key.memberId)
    if (member === undefined || member.state !== 'enabled') return undefined
    if (this.ledger?.participatesIn(key.memberId, key.workspaceId) !== true) return undefined
    const binding = this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id)
    if (binding === undefined) return undefined
    if (!this.accepting || this.retiringAgents.has(agent)) return undefined
    try {
      agent.ctx.fiber.assertActive()
    } catch {
      return undefined
    }
    const frozen = Object.freeze({ memberId: key.memberId, workspaceId: key.workspaceId })
    return Object.freeze({ key: frozen, agent, binding, current: () => this.notificationOwnerHeld(frozen, agent, binding) })
  }

  /** Whether the owner captured for one notification still holds: the same exact Agent, scope and full Binding. */
  private notificationOwnerHeld(key: WorkspaceExecutionKey, agent: Agent, binding: AgentTeamWorkspaceExecutionBinding): boolean {
    const handle = this.executionOwners.lookup(key)?.handle
    if (handle === undefined || handle.agent !== agent) return false
    if (!this.accepting || this.retiringAgents.has(agent)) return false
    try {
      agent.ctx.fiber.assertActive()
    } catch {
      return false
    }
    if (this.ledger?.participatesIn(key.memberId, key.workspaceId) !== true) return false
    return this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id, binding) !== undefined
  }

  /** The notification owner of one live recovery owner: the same exact Agent, addressed by the key it executes under. */
  private notificationOwnerOf(owner: LiveRecoveryOwner): NotificationExecutionOwner | undefined {
    const key = this.executionOwners.forAgent(owner.agent)?.key
    return key === undefined ? undefined : this.notificationOwnerFor(key, owner.agent)
  }

  /** Drop every address's lane coverage for one Member; attempt counts and omissions stay for the log. */
  private invalidateMemberCoverage(memberId: AgentTeamMemberId): void {
    for (const entry of this.executionOwners.entries(memberId)) {
      const owner = this.notificationOwnerFor(entry.key)
      if (owner !== undefined) this.notifications.invalidate(owner)
    }
  }

  /** The address one qualified notification owner names, frozen as a key. */
  private notificationKeyOf(owner: NotificationExecutionOwner): WorkspaceExecutionKey {
    return Object.freeze({ memberId: owner.binding.memberId, workspaceId: owner.binding.workspaceId })
  }

  private liveRecoveryOwner(memberId: AgentTeamMemberId): LiveRecoveryOwner | undefined {
    const origin = this.originExecutionKeyFor(memberId)
    return origin === undefined ? undefined : this.liveRecoveryOwnerForKey(origin)
  }

  private liveRecoveryOwnerForKey(key: WorkspaceExecutionKey): LiveRecoveryOwner | undefined {
    const handle = this.executionHandleAt(key)
    if (handle === undefined) return undefined
    const binding = this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, handle.agent.session.id)
    if (binding === undefined) return undefined
    if (!this.accepting || this.retiringAgents.has(handle.agent)) return undefined
    try {
      handle.agent.ctx.fiber.assertActive()
    } catch {
      return undefined
    }
    return Object.freeze({ agent: handle.agent, binding })
  }

  private liveRecoveryOwnerHeld(owner: LiveRecoveryOwner): boolean {
    const handle = this.executionHandleAt({ memberId: owner.binding.memberId, workspaceId: owner.binding.workspaceId })
    if (handle === undefined || handle.agent !== owner.agent) return false
    if (!this.accepting || this.retiringAgents.has(owner.agent)) return false
    try {
      owner.agent.ctx.fiber.assertActive()
    } catch {
      return false
    }
    return this.currentWorkspaceBindingFor(owner.binding.memberId, owner.binding.workspaceId, owner.agent.session.id, owner.binding) !== undefined
  }

  /** What this address may activate from: its own Binding, and a legacy bootstrap intent only at the origin, which is the only address that record names. */
  private resolveActivationSource(memberId: AgentTeamMemberId, address?: WorkspaceExecutionKey): MemberActivationResolution {
    const ledger = this.requireLedger()
    const member = ledger.getMember(memberId)
    if (member === undefined) return { kind: 'unavailable', detail: `unknown Agent Member '${memberId}'` }
    if (member.state !== 'enabled') return { kind: 'unavailable', detail: `the Member is ${member.state}` }
    const key = address ?? { memberId, workspaceId: member.workspaceId }
    const bound = ledger.executionBindingOf(memberId, key.workspaceId)
    if (bound !== undefined) {
      return bound.state === 'active'
        ? { kind: 'ready', source: { kind: 'binding', binding: bound } }
        : { kind: 'unavailable', detail: `the Binding of Workspace '${key.workspaceId}' is ${bound.state}, so no Session is executable` }
    }
    if (key.workspaceId !== member.workspaceId) {
      return { kind: 'unavailable', detail: `Workspace '${key.workspaceId}' holds no Binding and carries no bootstrap intent` }
    }
    const intent = ledger.originBootstrapIntentOf(memberId)
    return intent === undefined
      ? { kind: 'unavailable', detail: 'it holds neither an origin Binding nor a durable bootstrap intent' }
      : { kind: 'ready', source: { kind: 'intent', intent } }
  }

  private activationSourceSession(memberId: AgentTeamMemberId, source: MemberActivationSource, address?: WorkspaceExecutionKey): SessionId | undefined {
    const key = address ?? this.originExecutionKeyFor(memberId)
    if (key === undefined) return undefined
    if (source.kind === 'binding') {
      return this.currentWorkspaceBindingFor(memberId, key.workspaceId, source.binding.currentSessionId, source.binding) === undefined
        ? undefined
        : source.binding.currentSessionId
    }
    const ledger = this.requireLedger()
    const member = ledger.getMember(memberId)
    if (member === undefined || member.state !== 'enabled') return undefined
    if (ledger.executionBindingOf(memberId, key.workspaceId) !== undefined) return undefined
    return isDeepStrictEqual(ledger.originBootstrapIntentOf(memberId), source.intent) ? source.intent.sessionId : undefined
  }

  private originTransitionOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId, source: MemberActivationSource): AgentTeamExecutionTransition | undefined {
    if (this.activationSourceSession(memberId, source, { memberId, workspaceId }) === undefined) return undefined
    const stepped = this.requireLedger().executionTransitionOf(memberId, workspaceId)
    if (source.kind === 'binding' || source.intent.kind !== 'legacy-transition') return stepped
    return Object.freeze({
      previousSessionId: source.intent.previousSessionId,
      targetSessionId: source.intent.sessionId,
      ...(source.intent.inputFromSeq === undefined ? {} : { inputFromSeq: source.intent.inputFromSeq }),
    })
  }

  private activationStepOf(memberId: AgentTeamMemberId, address?: WorkspaceExecutionKey): AgentTeamExecutionTransition | undefined {
    const member = this.requireLedger().getMember(memberId)
    if (member === undefined) return undefined
    const key = address ?? { memberId, workspaceId: member.workspaceId }
    const resolved = this.resolveActivationSource(memberId, key)
    return resolved.kind === 'ready' ? this.originTransitionOf(memberId, key.workspaceId, resolved.source) : undefined
  }

  private async adoptOriginIntent(workspaceId: WorkspaceId, intent: AgentTeamOriginBootstrapIntent): Promise<AgentTeamWorkspaceExecutionBinding> {
    const adopted = await new AgentTeamLegacyProjector(workspaceId).adopt(this.requireLedger(), intent.memberId)
    if (!adopted.committed || adopted.binding.state !== 'active' || adopted.binding.generation !== 1
      || adopted.binding.currentSessionId !== intent.sessionId) {
      throw new MemberActivationRevoked(this.memberScope(intent.memberId, intent.sessionId) + ' lost its bootstrap intent to another origin Binding')
    }
    return adopted.binding
  }

  /**
   * Rederive both lanes' bookkeeping from the trusted Session prefix. A covered
   * record is never copied from a dead process; claimed-never-admitted notices
   * leave one diagnostic. A startup stages its result for a later wake; the
   * operator applies this call's result locally under its epoch and Session.
   */
  private async recoverNotificationBookkeeping(member: AgentTeamAgentMember, agent: Agent, audience: 'startup' | 'operator'): Promise<OwnedNotificationRead | NotificationRecoveryReadBlocked | 'superseded'> {
    // The coordinates this read is answerable against, captured before the
    // await: the address, its exact Agent, and the persistence capability's
    // identity as a VALUE. A capability that moved on — or a scope that no
    // longer runs — makes this read's result someone else's fact.
    // The address this read answers for, taken from the exact Agent: the
    // durable row names only the origin, and a read of one address may never
    // stand as the other's evidence.
    const memberKey = this.executionOwners.forAgent(agent)?.key // captured once, here
    const owner = memberKey === undefined ? undefined : this.notificationOwnerFor(memberKey, agent)
    if (owner === undefined) return 'superseded'
    // A read epoch the application guards check: a newer re-verification on the
    // same address supersedes an older one, so a late failure cannot rebuild a
    // stop that a newer success already cleared.
    const verification = this.notifications.beginVerification(owner, 'recovery-read')
    if (verification === undefined) return 'superseded'
    const epoch = verification.sequence
    try {
      const scopeOwns = (): boolean => {
        const live = memberKey === undefined ? undefined : this.executionOwners.lookup(memberKey)?.handle.agent
        if (live !== agent) return false
        // A disposed fiber has its uid cleared and rejects every effect: reading
        // it is the liveness question, so a throw means the scope is gone.
        try {
          agent.ctx.fiber.assertActive()
        } catch {
          return false
        }
        return true
      }
      // The eligibility this read needs BEFORE it starts, judged here rather than
      // assumed from the caller or from an Agent object in hand.
      const eligibleToRead = (): AgentTeamWorkspaceExecutionBinding | undefined => {
        if (!scopeOwns()) return undefined
        const liveMember = this.memberForAgent(agent)
        if (liveMember === undefined || !this.accepting || this.retiringAgents.has(agent)) return undefined
        if (this.currentPersistenceIdentity() === undefined) return undefined
        return memberKey === undefined ? undefined : this.currentWorkspaceBindingFor(memberKey.memberId, memberKey.workspaceId, agent.session.id)
      }
      // The check itself runs here, before the reader is called: nothing above
      // substitutes for this call, and a failure returns without touching the
      // storage interface at all — no open, no read, no close to drain.
      const boundOnRead = eligibleToRead()
      if (boundOnRead === undefined) return 'superseded'
      // Only a read that starts qualified captures the identity its result will
      // be checked against.
      const persistedOnRead = this.currentPersistenceIdentity()
      const read = await this.sessionReader.read(agent.session.id)
      // The stored read is an await: everything applied below returns through
      // the lifecycle guards, so a generation that moved on during the read
      // inherits neither stops nor rederived coverage. A read that lost its
      // scope, its capability or its owner writes nothing at all and the caller
      // sees `superseded`, never a trusted empty.
      const superseded = (): boolean => {
        if (!verification.current()) return true
        if (!scopeOwns()) return true
        if (this.currentPersistenceIdentity() !== persistedOnRead) return true
        if (read.persistedOn !== persistedOnRead) return true
        const liveMember = this.memberForAgent(agent)
        if (liveMember === undefined || !this.accepting || this.retiringAgents.has(agent)) return true
        if (memberKey === undefined || this.currentWorkspaceBindingFor(memberKey.memberId, memberKey.workspaceId, agent.session.id, boundOnRead) === undefined) return true
        return false
      }
      // A failure that carries no identity at all is not this Member's read
      // failure: the capability could not even be resolved, so nothing here
      // proves anything about a medium, a stop, or a batch.
      if (read.persistedOn === undefined) return 'superseded'
      const persistedOn = read.persistedOn
      if (!read.ok) {
        if (superseded()) return 'superseded'
        // The trusted evidence rederivation is blocked: not a fallback to the
        // old blind delivery. The stop names the read stage, the generic
        // activation never clears it, and the next successful read releases it.
        verification.fail({ detail: `the stored Session could not be read (${read.failure.kind}): ${read.failure.detail}`, occurredAt: new Date().toISOString() })
        this.ctx.logger.warn(`agent-team: notification recovery could not read the stored Session '${String(agent.session.id)}' for member '${this.memberLabel(member.memberId)}' stage 'recovery-read' (${read.failure.kind}): ${read.failure.detail}; delivery bookkeeping starts empty, every durable unread fact stays owed, and the automatic notification retry is stopped until a successful re-verification`)
        return { kind: 'blocked', epoch, sessionId: agent.session.id, prefixEventCount: 0, inheritedEventCount: 0, storedSessionId: '', storedParentSession: undefined, persistedOn, batches: {}, sources: {} }
      }
      if (superseded()) return 'superseded'
      // A readable prefix re-arms the recovery path — and only that path: a
      // delivery or flush stop from a failed attempt stands until its own
      // re-verification.
      verification.confirm()
      const fold = foldNotificationRecovery(read.inspection.events as never)
      const batches: { timely?: string; ordinary?: string } = {}
      const sources: { timely?: NoticeSourceBinding; ordinary?: NoticeSourceBinding } = {}
      // Only a settled outcome may stand a lane down: a queued notice still
      // rides toward presentation, and an admitted one counts when a completed
      // turn consumed it. An admitted notice whose turn failed, was blocked, or
      // never ended is the unknown window — no coverage, so the activation
      // delivers its one bounded hint instead.
      if (fold.timely.batch !== undefined && fold.timely.settled) { batches.timely = fold.timely.batch; if (fold.timely.source !== undefined) sources.timely = fold.timely.source }
      if (fold.ordinary.batch !== undefined && fold.ordinary.settled) { batches.ordinary = fold.ordinary.batch; if (fold.ordinary.source !== undefined) sources.ordinary = fold.ordinary.source }
      if (fold.ordinary.lastWakeMs !== undefined && memberKey !== undefined) this.ordinaryScheduler.noteWake(memberKey, fold.ordinary.lastWakeMs)
      const lost = fold.timely.claimed.length + fold.ordinary.claimed.length
      if (lost > 0) {
        this.ctx.logger.warn(`agent-team: notification recovery found ${lost} claimed-never-admitted Team notice(s) in the trusted Session prefix for member '${this.memberLabel(member.memberId)}' (timely ${fold.timely.claimed.length}, ordinary ${fold.ordinary.claimed.length}); their facts stay owed in the ledger — queue evidence is not presentation, and this activation rederives them at most once`)
      }
      const admitted = fold.timely.admitted.length + fold.ordinary.admitted.length
      if (admitted > 0 || fold.ordinary.lastWakeMs !== undefined) {
        this.ctx.logger.info(`agent-team: notification recovery rederived ${admitted} admitted notice(s) from the trusted Session prefix for member '${this.memberLabel(member.memberId)}' (timely ${fold.timely.admitted.length}, ordinary ${fold.ordinary.admitted.length}${fold.ordinary.lastWakeMs === undefined ? '' : `, wake anchored ${new Date(fold.ordinary.lastWakeMs).toISOString()}`}); admitted-unread facts inside their batch keep their covered standing and do not re-present`)
      }
      const header = read.inspection.header
      const confirmed: NotificationRecoveryReadConfirmed = { kind: 'confirmed', epoch, sessionId: agent.session.id, prefixEventCount: read.inspection.events.length,
        inheritedEventCount: read.inspection.inheritedEventCount, storedSessionId: header.id,
        storedParentSession: header.parentSession, persistedOn, batches, sources, fold }
      // The read is minted by this record's own read ticket: only that lifetime
      // may apply it later, so a caller cannot hand over someone else's numbers.
      const owned = verification.readResult(confirmed)
      if (owned === undefined) return 'superseded'
      // A startup stages its trusted batches for the first later plan to consume
      // once; the operator holds this round's result in the call itself.
      if (audience === 'startup') this.notifications.restore(owner, owned, 'startup')
      return owned
    } finally {
      verification.end()
    }
  }

  /**
   * The two-lane verdicts a trusted read produces over live material. Kept as a
   * Host seam for the recovery instruments that address a Member rather than an
   * address; the address is resolved to its exact Agent first, so an address
   * without one answers `unproved` instead of borrowing another's material.
   */
  private verifyRecoveredCoverage(memberId: AgentTeamMemberId, batches: { readonly timely?: string; readonly ordinary?: string },
    sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding } | undefined,
    lanes: { timely: LaneMaterial; ordinary: LaneMaterial }): { readonly timely: { readonly kind: string }; readonly ordinary: { readonly kind: string } } {
    const key = this.originExecutionKeyFor(memberId)
    const agent = key === undefined ? undefined : this.executionOwners.lookup(key)?.handle.agent
    // A caller that names no resolvable address still gets the material graded:
    // the verdict compares a digest and applies nothing.
    return this.notifications.verify(key, agent, batches, sources, lanes)
  }

  /**
   * Apply one trusted read over live material through the record's own
   * `restore`, never around it: the read must be the one this address's read
   * ticket issued, and the owner must still hold.
   */
  private applyRecoveredCoverage(memberId: AgentTeamMemberId, read: OwnedNotificationRead,
    lanes: { timely: LaneMaterial; ordinary: LaneMaterial }, agent: Agent): InboxNoticeDelivery | undefined {
    const key = this.originExecutionKeyFor(memberId)
    if (key === undefined) return undefined
    const owner = this.notificationOwnerFor(key, agent)
    if (owner === undefined) return undefined
    if (!this.notifications.restore(owner, read, 'operator', lanes)) return undefined
    return this.notifications.read(key, agent)?.delivery
  }

  /**
   * Match durable pending notices against the Agent's REAL queue as one
   * synchronous snapshot: a candidate matches only while an Inbox notice with
   * the same message id and immutable contract (lane, batch, hintCutoff,
   * factRefs, omissions, arrays in order) sits in this Agent's
   * `nextStep`/`nextTurn` now. That proves only the queued identity — never
   * admission, its completed turn, bodies on the surface, an explicit read or a
   * whole answered lane — so the caller re-asks after its last eligibility
   * check. A poisoned fold's diagnostics never restore credibility; a notice
   * queued newer than this read's prefix is left untouched.
   */
  private matchDurablePending(read: NotificationRecoveryReadConfirmed, agent: Agent, lane: NotificationLane): readonly PersistedNotice[] {
    // The read and the queue must describe the SAME Session: this read's Session
    // id and the stored header it read through have to be this exact Agent's.
    // Two parameters' types state no such equation, so a read of one Session can
    // never attest a notice queued on another — the caller's live-owner check
    // stays the caller's, and this matcher refuses rather than assuming.
    if (read.sessionId !== agent.session.id || read.storedSessionId !== agent.session.header.id) return []
    const recovered = read.fold[lane]
    // A fold that withdrew its batch and settled flags is not evidence of
    // anything: its arrays stay for the diagnostic, never to re-qualify a lane.
    if (recovered.batch === undefined || !recovered.settled) return []
    const queued: PersistedNotice[] = []
    for (const message of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
      const binding = noticeBindingOf(message)
      if (binding === undefined) continue
      for (const candidate of recovered.pending) {
        if (message.id !== candidate.messageId) continue
        if (!sameNoticeBinding(binding, candidate.binding)) continue
        queued.push(candidate)
        break
      }
    }
    return Object.freeze(queued)
  }



  /**
   * Jobs this Agent owns that cannot survive a generation swap: any
   * running/stopping job, and any settled job whose terminal output was
   * never reported (disposal would silently discard it). In-place hard
   * compaction is exempt — it never cancels the owner.
   */
  private ownedJobsBlockingRecycle(agent: Agent): readonly string[] {
    const jobs = agent.ctx.get('jobs')
    if (jobs === undefined) return []
    return jobs.list(agent)
      .filter((job: { status: string; reported: boolean }) => job.status === 'running' || job.status === 'stopping' || ((job.status === 'completed' || job.status === 'killed' || job.status === 'failed') && !job.reported))
      .map((job: { id: string; label: string }) => `${job.label} (${job.id})`)
  }

  private emitCommittedOutcome<T extends { readonly kind: string; readonly receipt?: AgentTeamOperationReceipt }>(
    result: { readonly committed: boolean; readonly value: T },
  ): void {
    if (result.committed && result.value.kind === 'committed' && result.value.receipt !== undefined) this.emitCommitted(result.value.receipt)
  }

  private assertProjectMembersAvailable(memberIds: readonly AgentTeamMemberId[] | undefined): void {
    for (const memberId of memberIds ?? []) {
      const member = this.requireLedger().getMember(memberId)
      if (member === undefined) throw new Error(`unknown Agent Member '${memberId}'`)
      if (this.memberStatus(member).availability !== 'active') throw new Error(`Agent Member '${memberId}' is not available for Project membership`)
    }
  }

  /**
   * Shared append envelope for both message commits: resolve uploads, re-check the Member call's own captured execution, append through the chosen ledger method, emit the committed receipt, and on failure drop the cache entries this attempt prepared. Keeping the order here once stops send and reply from drifting.
   */
  private async commitMessageAs<
    Req extends { readonly requestId: AgentTeamRequestId; readonly body: string; readonly attachmentPaths?: readonly string[] | undefined },
    Res extends { readonly kind: string; readonly receipt?: AgentTeamOperationReceipt },
  >(
    actor: AgentTeamHumanActor | AgentTeamMemberActor,
    request: Req,
    commit: (authorized: Req & { readonly actor: AgentTeamHumanActor | AgentTeamMemberActor; readonly body: string; readonly resolvedAttachments?: readonly AgentTeamMessageAttachment[]; readonly call?: AgentTeamLedgerCall | undefined }) => Promise<{ readonly committed: boolean; readonly value: Res }>,
    call?: AgentTeamLedgerCall | undefined,
  ): Promise<Res> {
    try {
      const metadata = await this.resolveMessageAttachments(request)
      call?.assertCurrent()
      const result = await commit({
        ...request, body: this.appendAttachmentLines(request.body, metadata),
        ...(metadata.length === 0 ? {} : { resolvedAttachments: metadata }),
        actor,
        ...(call === undefined ? {} : { call }),
      })
      this.emitCommittedOutcome(result)
      return result.value
    } catch (error) {
      await this.dropUnreferencedPrepared(request, error)
      throw error
    }
  }

  private startThreadAs(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamStartThreadRequest, call?: AgentTeamLedgerCall | undefined): Promise<AgentTeamStartThreadResult> {
    return this.commitMessageAs(actor, request, authorized => this.requireLedger().startThread(authorized), call)
  }

  private postMainMessageAs(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamPostMainMessageRequest, call?: AgentTeamLedgerCall | undefined): Promise<AgentTeamPostMainMessageResult> {
    return this.commitMessageAs(actor, request, authorized => this.requireLedger().postMainMessage(authorized), call)
  }

  private async readMainStreamAs(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamMainStreamReadRequest): Promise<AgentTeamMainStreamReadResult> {
    const result = await this.requireLedger().readMainStream({ ...request, actor })
    // A read that made no progress commits no operation and carries no receipt.
    if (result.committed && result.value.receipt !== undefined) this.emitCommitted(result.value.receipt)
    return result.value
  }

  /** Read one Message back verbatim, whoever is asking. */
  private readMessageAs(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamReadMessageRequest): AgentTeamReadMessageResult {
    return this.requireLedger().readMessage(actor, request)
  }

  private replyAs(actor: AgentTeamHumanActor | AgentTeamMemberActor, request: AgentTeamReplyRequest, call?: AgentTeamLedgerCall | undefined): Promise<AgentTeamReplyResult> {
    return this.commitMessageAs(actor, request, authorized => this.requireLedger().reply(authorized), call)
  }

  /**
   * After a failed message or reply attempt, remove the request-stable cache copies it could have prepared unless a committed Message references them. The ledger's
   * reference set is the guard; uploads are untouched (the GC owns unreferenced ones). Cleanup failures are logged and never mask the original error.
   */
  private async dropUnreferencedPrepared(request: { readonly requestId: AgentTeamRequestId; readonly attachmentPaths?: readonly string[] | undefined }, cause: unknown): Promise<void> {
    const prepared = (request.attachmentPaths ?? []).map((_, index) => pathAttachmentId(request.requestId, index))
    if (prepared.length === 0) return
    let referenced: ReadonlySet<AgentTeamAttachmentId>
    try {
      referenced = this.requireLedger().referencedAttachmentIds()
    } catch (failure) {
      this.ctx.logger.warn(`agent-team: could not consult the attachment reference set after a failed message attempt (${String(cause)}): ${String(failure)}`)
      return
    }
    for (const attachmentId of prepared) {
      if (referenced.has(attachmentId)) continue
      try {
        await removeAttachment(attachmentsRoot(), attachmentId)
      } catch (failure) {
        this.ctx.logger.warn(`agent-team: could not drop unreferenced prepared attachment '${attachmentId}' after a failed message attempt: ${String(failure)}`)
      }
    }
  }

  /** Fence one Human Remote call: accepting Host, known Workspace, Human actor. */
  private humanCall(workspaceId: AgentTeamViewRequest['workspaceId']): AgentTeamHumanActor {
    this.requireAccepting()
    this.requireWorkspace(workspaceId)
    return agentTeamHumanActor()
  }

  /** One Member message call: the entrance below, plus the exact entry and full Binding it saw, so a commit that starts after preparation is still this call's. */
  private messageCall(agent: Agent, workspaceId: AgentTeamViewRequest['workspaceId']): TeamMessageCall {
    const actor = this.memberCall(agent, workspaceId)
    const entry = this.executionOwners.forAgent(agent)
    if (entry === undefined) throw new Error('Agent is not an active Team Member')
    const expected = this.currentWorkspaceBindingFor(entry.key.memberId, entry.key.workspaceId, agent.session.id)
    if (expected === undefined) throw new Error(unqualifiedExecution)
    const { key, handle } = entry
    const surface = (): ReturnType<typeof visibleTeamSurface> => visibleTeamSurface(agent)
    const assertCurrent = (): void => {
      this.requireAccepting()
      this.requireWorkspace(workspaceId)
      const current = this.executionOwners.forAgent(agent)
      if (current === undefined) throw new Error('Agent is not an active Team Member')
      if (current.key.memberId !== key.memberId || current.key.workspaceId !== key.workspaceId || current.handle !== handle) {
        throw new Error(unqualifiedExecution)
      }
      this.requireCurrentExecution(agent)
      if (this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id, expected) === undefined) {
        throw new Error(unqualifiedExecution)
      }
      this.requireAgentWorkspace(actor, workspaceId)
    }
    return {
      actor,
      assertCurrent,
      call: {
        assertCurrent,
        factsVisible: (facts, thread) => {
          const entries = surface()
          return facts.every(fact => isFactOnSurface(entries, fact, thread))
        },
        mainEntriesVisible: (entries, projectRef) => {
          const visible = surface()
          return entries.every(entry => isMainEntryOnSurface(visible, entry, projectRef))
        },
      },
    }
  }

  private memberCallWith(agent: Agent, workspaceId: AgentTeamViewRequest['workspaceId']): { readonly actor: AgentTeamMemberActor; readonly call: AgentTeamLedgerCall } {
    const actor = this.memberCall(agent, workspaceId)
    const entry = this.executionOwners.forAgent(agent)
    if (entry === undefined) throw new Error('Agent is not an active Team Member')
    const { key, handle } = entry
    const expected = this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id)
    if (expected === undefined) throw new Error(unqualifiedExecution)
    return { actor, call: this.capturedCall(agent, workspaceId, actor, () => {
      const current = this.executionOwners.forAgent(agent)
      if (current === undefined) throw new Error('Agent is not an active Team Member')
      if (current.key.memberId !== key.memberId || current.key.workspaceId !== key.workspaceId || current.handle !== handle) {
        throw new Error(unqualifiedExecution)
      }
      this.requireCurrentExecution(agent)
      if (this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id, expected) === undefined) {
        throw new Error(unqualifiedExecution)
      }
      this.requireAgentWorkspace(actor, workspaceId)
    }) }
  }

  private capturedCall(agent: Agent, workspaceId: AgentTeamViewRequest['workspaceId'] | undefined, actor: AgentTeamMemberActor, assertCurrent: () => void): AgentTeamLedgerCall {
    const surface = (): ReturnType<typeof visibleTeamSurface> => visibleTeamSurface(agent)
    return {
      assertCurrent: () => {
        this.requireAccepting()
        if (workspaceId !== undefined) this.requireWorkspace(workspaceId)
        assertCurrent()
      },
      factsVisible: (facts, thread) => {
        const entries = surface()
        return facts.every(fact => isFactOnSurface(entries, fact, thread))
      },
      mainEntriesVisible: (entries, projectRef) => {
        const visible = surface()
        return entries.every(entry => isMainEntryOnSurface(visible, entry, projectRef))
      },
    }
  }

  private controlReadCall(agent: Agent): { readonly actor: AgentTeamMemberActor; readonly call: AgentTeamLedgerCall } {
    const actor = this.memberActor(agent)
    this.requireCurrentExecution(agent)
    const entry = this.executionOwners.forAgent(agent)
    if (entry === undefined) throw new Error('Agent is not an active Team Member')
    const { key, handle } = entry
    const expected = this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id)
    if (expected === undefined) throw new Error(unqualifiedExecution)
    return { actor, call: this.capturedCall(agent, undefined, actor, () => {
      const current = this.executionOwners.forAgent(agent)
      if (current === undefined) throw new Error('Agent is not an active Team Member')
      if (current.key.memberId !== key.memberId || current.key.workspaceId !== key.workspaceId || current.handle !== handle) {
        throw new Error(unqualifiedExecution)
      }
      this.requireCurrentExecution(agent)
      if (this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id, expected) === undefined) {
        throw new Error(unqualifiedExecution)
      }
    }) }
  }

  /** Fence one Member call: accepting Host, the current execution Binding of the entry holding this Agent, matching Workspace participation. */
  private memberCall(agent: Agent, workspaceId: AgentTeamViewRequest['workspaceId']): AgentTeamMemberActor {
    this.requireAccepting()
    this.requireWorkspace(workspaceId)
    const actor = this.memberActor(agent)
    this.requireCurrentExecution(agent)
    this.requireAgentWorkspace(actor, workspaceId)
    return actor
  }

  /** Refuse a call whose entry no longer holds a current Binding for this Session: qualification comes from that entry's own participation and Binding, at any address. */
  private requireCurrentExecution(agent: Agent): void {
    const entry = this.executionOwners.forAgent(agent)
    if (entry === undefined) throw new Error('Agent is not an active Team Member')
    const unqualified = unqualifiedExecution
    if (entry.handle.agent !== agent || this.retiringAgents.has(agent)) throw new Error(unqualified)
    try {
      agent.ctx.fiber.assertActive()
    } catch {
      throw new Error(unqualified)
    }
    if (!this.requireLedger().participatesIn(entry.key.memberId, entry.key.workspaceId)) throw new Error(unqualified)
    if (this.currentWorkspaceBindingFor(entry.key.memberId, entry.key.workspaceId, agent.session.id) === undefined) throw new Error(unqualified)
  }

  private memberActor(agent: Agent): AgentTeamMemberActor {
    const member = this.memberForAgent(agent)
    if (member === undefined) throw new Error('Agent is not an active Team Member')
    return Object.freeze({ kind: 'member', memberId: member.memberId, handle: member.handle })
  }

  private requireAgentWorkspace(actor: AgentTeamMemberActor, workspaceId: AgentTeamViewRequest['workspaceId']): void {
    if (!this.requireLedger().participatesIn(actor.memberId, workspaceId)) throw new Error('Member cannot mutate another Workspace')
  }

  /**
   * Reject a model route the Host cannot serve: an unregistered provider has no adapter, so the Member would be created and fail its first turn with an unrelated message. Checked here so the caller sees the real reason.
   */
  /** Resolve one route against the original LLM service: a registered provider is not a resolvable model. */
  private async probeModelRoute(route: AgentTeamModelSelection): Promise<{ readonly ok: true } | { readonly ok: false; readonly detail: string }> {
    const llm = this.ctx.get('llm')
    if (llm === undefined) return { ok: false, detail: 'the llm service is not mounted' }
    try {
      await llm.resolveModelInfo(route.provider, route.model)
      return { ok: true }
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : String(error) }
    }
  }

  private async assertModelRoute(model: AgentTeamModelSelection | null | undefined): Promise<void> {
    // No route to check: absent keeps the stored selection and null clears it.
    if (model === undefined || model === null) return
    // No LLM service means no adapter to check against. It is read through `get`, not `ctx.llm`: the Host does not hard-inject it,
    // and an undeclared property read throws instead of yielding `undefined`.
    const llm = this.ctx.get('llm')
    const providers = llm === undefined ? undefined : llm.listProviders()
    if (providers !== undefined && !providers.some(provider => provider.id === model.provider)) {
      throw new Error(`provider '${model.provider}' is not registered`)
    }
    // Validate a pinned route's reasoning effort against the adapter's own
    // metadata when the LLM service is reachable; unknown routes defer to the
    // LLM layer's runtime check at call time.
    if (model.reasoningEffort === undefined || llm === undefined) return
    try {
      const resolved = await llm.resolveModelInfo(model.provider, model.model)
      const efforts = resolved.reasoning?.efforts ?? []
      if (efforts.length > 0 && !efforts.some(effort => effort.id === model.reasoningEffort)) {
        throw new Error(`reasoning effort '${model.reasoningEffort}' is not supported by ${model.provider}/${model.model}`)
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('is not supported by')) throw error
    }
  }

  /**
   * Session headers currently durable in the persistence backend. A disposed Session's log is retired without awaiting,
   * so the JSONL backend's transient win32 staging directories (.dsh-mkdir-*) can surface as ENOENT; the idempotent read backs off briefly.
   */
  private async persistedSessionHeaders() {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.ctx.sessionPersistence.list()
      } catch (error) {
        if (attempt >= 3 || (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error
        await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 25))
      }
    }
  }

  /**
   * Hand one spawned Member the manifest of what it received, as a context snapshot rather than a prompt section: the
   * entries are material the Member was given, and a section would state them as instructions it must follow. It is
   * registered only on the spawn path — an unconditional registration here would make every Member's prompt depend on
   * a Task's manifest, which is the second global policy authority this card exists to refuse.
   */
  private installInclusionManifest(agentCtx: Context, manifest: AgentTeamInclusionManifest): void {
    agentCtx.systemPrompt.context({
      name: 'team:inclusion-manifest',
      order: agentCtx.systemPrompt.getContextOrder('TEAM_IDENTITY') + 1,
      text: manifest.entries.map((entry): string => entry.kind === 'artifact'
        ? `- artifact ${entry.artifactId} (${entry.ref})`
        : entry.kind === 'fact'
          ? `- fact from ${entry.checkpointId}: ${entry.statement}`
          : `- policy: ${entry.statement}`).join('\n'),
    })
  }

  private async activateMember(member: AgentTeamAgentMember, knownWorkspacePath?: string, knownSessions?: ReadonlySet<SessionId>, forkedFrom?: SessionId, options?: { readonly deferNotify?: boolean; readonly address?: WorkspaceExecutionKey; readonly forkSeed?: { readonly seed: readonly SessionEvent[]; readonly inheritedEventCount: SessionLogOffset }; readonly spawn?: { readonly manifest: AgentTeamInclusionManifest } }): Promise<void> {
    // Fixed once, at the entry: every lease review and every cleanup below must ask
    // about the same address even after an await let the Member move on.
    const key = options?.address ?? { memberId: member.memberId, workspaceId: member.workspaceId }
    if (this.executionHandleFor(key) !== undefined) return
    let created: AgentHandle | undefined
    // Declared beside `created` because the catch below owes each of them a
    // decision: what this activation captured, installed and mounted is exactly
    // what a failure or a withdrawn lease may clear (§18.11).
    let setupModels: ExecutionModelRefs | undefined
    // The scope this activation installed its tool policy into, once it had: the
    // identity the catch below owes a cleanup decision to. A boolean "capabilities
    // mounted" cannot tell whose registration is still standing, so the scope does.
    let toolPolicyScope: ScopeKey | undefined
    let activationTarget: SessionId | undefined
    let activationSource: MemberActivationSource | undefined
    try {
      const resolution = this.resolveActivationSource(member.memberId, key)
      if (resolution.kind === 'unavailable') {
        this.ctx.logger.warn(`agent-team: ${this.memberScope(member.memberId)} cannot activate: ${resolution.detail}`)
        this.diagnostics.set(key, 'activation', { class: 'activation', detail: `activation is unavailable: ${resolution.detail}` })
        return
      }
      let source = resolution.source
      const activationSessionId = source.kind === 'binding' ? source.binding.currentSessionId : source.intent.sessionId
      activationTarget = activationSessionId
      activationSource = source
      const workspace = this.requireWorkspace(key.workspaceId)
      const workspacePath = knownWorkspacePath ?? workspace.path
      // Existing Members carry the pre-sanitization ledger path; activation
      // migrates it onto the sanitized directory before provisioning.
      const sanitizedMemoryPath = dshHomePath('agent-team', 'members', memberMemoryDirectoryName(member.memberId))
      const sourceHeld = (): boolean => this.activationSourceSession(member.memberId, source, key) === activationSessionId
      await this.memberRuntime.initializePrivateMemory(sanitizedMemoryPath, member.privateMemoryPath)
      if (!sourceHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew while its private memory was provisioned')
      const execution = Object.freeze({ ...member, sessionId: activationSessionId })
      const adoptOrigin = async (intent: AgentTeamOriginBootstrapIntent): Promise<void> => {
        source = { kind: 'binding', binding: await this.adoptOriginIntent(member.workspaceId, intent) }
        activationSource = source
      }
      const persisted = knownSessions?.has(activationSessionId) === true || await this.sessionPersisted(activationSessionId)
      if (!sourceHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew while its stored generation was probed')
      // A restart or resume meets the same wake boundary a message does: a cold stored generation is replaced instead of resumed.
      // A planned activation of a successor (`forkedFrom`) never re-decides; the swap that built it already did.
      if (forkedFrom === undefined && persisted) {
        if (source.kind === 'intent') await adoptOrigin(source.intent)
        if (!sourceHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew before its wake precheck')
        const plan = await this.planWakeForMember(execution, undefined)
        if (!sourceHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew while its wake plan was priced')
        if (plan.action === 'recycle') {
          this.ctx.logger.info(`agent-team: activating ${this.memberScope(member.memberId, activationSessionId)} swaps its cold generation: idle ${plan.idleMs}ms over ${plan.thresholds.idleMs}ms, context ${plan.contextTokens} over ${plan.thresholds.minContextTokens}`)
          await this.contextManagement.requestRecycle(key, execution)
          return
        }
      }
      // AgentOptions declares only provider/model. Install the full selection
      // through the public Agent model-selection seam so reasoning effort is
      // applied to the next request and not lost during activation.
      const selection = member.model ?? this.ctx.agentDefaultModel.currentSelection()
      const agentOptions = { provider: selection.provider, model: selection.model }
      const selectionRef: ModelSelectionRef = { current: selection, assembled: undefined }
      // The activation lease this setup runs under (§18.11): revocable by the
      // durable facts this activation captured — the Host still accepting, the
      // Member still enabled, and the ledger binding still this exact Session.
      // A live handle is never substituted for them: before the first mount there
      // is no handle, and after a swap the handle belongs to a successor.
      // The Agent this activation owns, once the lifecycle has created one; the
      // lease reads its own scope's liveness, never the absence of a handle.
      let activationAgent: Agent | undefined
      const activationScopeAlive = (): boolean => {
        if (activationAgent === undefined) return true
        try {
          activationAgent.ctx.fiber.assertActive()
          return true
        } catch {
          return false
        }
      }
      // The one activation-lease predicate the gate's cold path runs too (§18.11):
      // the Host still accepts, the durable Member is still enabled and still
      // bound to exactly this Session, and the Agent this activation owns is
      // still alive — with a mounted handle, when there is one, being that Agent.
      const activationHeld = (): boolean => activationLeaseHeld({
        accepting: this.accepting,
        enabled: this.requireLedger().getMember(member.memberId)?.state === 'enabled',
        sessionBinding: sourceHeld() ? activationSessionId : undefined,
        capturedSessionId: activationSessionId,
        capturedAgent: activationAgent,
        capturedScopeAlive: activationScopeAlive(),
        liveAgent: this.executionHandleAt(key)?.agent,
      })
      const setup = async (agentCtx: Context, agent: Agent) => {
        activationAgent = agent
        // Entering setup is itself a successor: a Member suspended or re-bound
        // before this point never mounts anything. The withdrawal is raised,
        // not returned: the Harness publishes an Agent whose setup returned
        // normally, so only a throw keeps an unpublished Agent from belonging
        // to a Member that no longer runs it (§18.11).
        if (!activationHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew before its activation mounted anything')
        try {
          await this.ctx.agentPresets.mount(agentCtx, member.presetId)
          // The mount awaited: the lease is rechecked before anything is
          // installed into this scope.
          if (!activationHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew while its preset was mounting')
          toolPolicyScope = this.memberRuntime.applyMemberToolPolicy(agentCtx, member, key)
          this.validateMemberPreset(agentCtx)
          if (options?.spawn !== undefined) this.installInclusionManifest(agentCtx, options.spawn.manifest)
        } catch (error) {
          // Tag composition failures with their own class: the activation
          // diagnostic routes preset-composition (install/runtime split)
          // failures by type, not by matching message text.
          throw new PresetCompositionError(error instanceof Error ? error.message : String(error), { cause: error })
        }
        installModelSelection(agentCtx, selectionRef)
        installMemberCompaction(
          agentCtx, agent, () => this.memberCompactionConfig(),
          () => this.compactionEngineFor(agent), () => this.retiringAgents.has(agent),
          // The thin per-address delegation: the policy reports what the prune did,
          // and this address's own slot carries it to the roster.
          outcome => this.recordCompactionBudget(key, agent, outcome),
        )
        // The admission gate reads the ledger at request time, so a mid-turn
        // target change is seen by the version re-reads instead of a stale copy.
        const admission = installRouteAdmission(agentCtx, agent, selectionRef, {
          target: () => {
            const { target, targetVersion } = this.requireLedger().modelTargetOf(member.memberId)
            return { intent: target, version: targetVersion }
          },
          hostDefault: () => this.ctx.agentDefaultModel.currentSelection(),
          routeCapacity: async (route, signal) => {
            const llm = this.ctx.get('llm')
            if (llm === undefined) return { known: false, contextWindow: undefined }
            try {
              const info = await llm.resolveModelInfo(route.provider, route.model, signal)
              return { known: info?.context?.contextWindow !== undefined, contextWindow: info?.context?.contextWindow }
            } catch (error) {
              // A cancelled lookup is not "unknown capacity": the admission is
              // being torn down, and answering unknown would let a late pause
              // be written for a cancelled admission.
              if (signal?.aborted === true) throw error
              return { known: false, contextWindow: undefined }
            }
          },
          engineFor: () => this.compactionEngineFor(agent) as RouteMigrationEngine | undefined,
          memberId: member.memberId,
          // The lifecycle facts one admission-scoped guard checks in order
          // (§18.10): this Host still accepts admissions, the exact Agent this
          // gate was installed for is still the live binding, and the durable
          // Member is still enabled. The cold reconciliation reads the same
          // three instead of a live `retired()` judgment, so a fresh boot whose
          // handle is not mounted yet is never mistaken for a retirement.
          accepting: () => this.accepting,
          // The exact Agent this gate was installed for. A live handle that moved
          // to a successor is a different binding, and before the first mount the
          // captured Agent is the one this activation owns — the lease reads the
          // ledger's own session binding beside it (§18.11).
          // No captured-Agent fallback: a missing handle is not evidence that
          // the Agent this gate was installed for still lives, so the lease
          // reads the scope's own liveness beside it (§18.9/§18.11).
          liveAgent: () => this.executionHandleAt(key)?.agent as Agent | undefined,
          scopeAlive: (agent: Agent) => {
            try {
              // A disposed fiber has its uid cleared and rejects every effect;
              // reading it is the liveness question, so a throw means dead.
              agent.ctx.fiber.assertActive()
              return true
            } catch {
              return false
            }
          },
          memberState: () => this.requireLedger().getMember(member.memberId)?.state,
          sessionBinding: () => this.activationSourceSession(member.memberId, source, key),
          targetReceiptRef: () => this.requireLedger().modelTargetOf(member.memberId).receipt,
          targetAcceptedSequence: () => this.targetAcceptedSequenceOf(member.memberId),
          attempts: () => this.routeAttemptViews(key),
          records: this.routeAttemptRecords(member.memberId, key.workspaceId),
          // One seam for the original medium, so every proof the gate runs reads
          // the same stored bytes: the live commit, the cold claim and a reused
          // committed label never fold a live append buffer instead (§18.9).
          readStoredSession: sessionId => this.sessionReader.read(sessionId),
          // The Member Agent's own session scope: the detached cutoff replay
          // must see the message interpreters registered there, not a scope
          // that never carried them.
          messageProjections: () => agentCtx.sessions.messageProjections,
          trackWriter: chain => { this.trackRouteWriter(chain) },
          onPause: pause => {
            // A stale generation's gate can still fire while its successor is
            // activating, so only the live handle's pause reaches the projection,
            // and the same activation lease that let the write start decides
            // whether it lands (§18.11): exact Agent, mounted binding, Member
            // enabled on this Session, Host accepting. A handle check alone is
            // not a P check — otherwise the pause outlives its owner.
            const liveMember = this.requireLedger().getMember(member.memberId)
            if (!activationLeaseHeld({
              accepting: this.accepting,
              enabled: liveMember?.state === 'enabled',
              sessionBinding: this.activationSourceSession(member.memberId, source, key),
              capturedSessionId: agent.session.id,
              capturedAgent: agent,
              capturedScopeAlive: activationScopeAlive(),
              liveAgent: this.executionHandleAt(key)?.agent,
            })) return
            // The pause is a durable fact of the member's route attempt in the
            // Team ledger, and this RAM mirror is the projection's live view of
            // it. A restart or generation swap re-derives it from the fold
            // instead of resuming, and only explicit recovery (M06's surface)
            // clears it.
            this.diagnostics.set(key, 'routePause', { class: 'route-admission-paused', detail: pause.detail, code: pause.code })
            const live = this.executionHandleAt(key)
            // The live generation's own Session, stamped on this presence view.
            if (live !== undefined) this.emitMemberPresenceChanged(({ ...member, sessionId: live.agent.session.id }) as AgentTeamMemberExecutionView)
          },
          onResume: () => {
            if (!this.diagnostics.clear(key, 'routePause')) return
            this.emitMemberPresenceChanged(member)
          },
          retired: () => this.retiringAgents.has(agent) || this.executionHandleAt(key)?.agent !== agent,
        })
        // A fresh generation re-derives every admission fact from the session
        // log: a durable pause survives it (the fresh gate starts paused and
        // the projection mirrors the durable diagnostic), and a clean log
        // starts clean — no unverified resume, no inherited RAM state.
        // The record this activation owns: cleanup clears exactly this Agent's refs.
        setupModels = this.executionModels.install(key, agent, { admission })
        // Every writer a live predecessor started has settled before the cold
        // reconciliation reads the fold: a still-prepared attempt is then a
        // crash window, never a writer that has not landed yet.
        // Every step of this activation is rechecked against the lease when it
        // settles: the drain, the reconciliation, the diagnostic projection and
        // the handle that carries them all belong to a Member that may have been
        // suspended, disabled or re-bound while they ran. A revoked lease stops
        // here — nothing is published to a successor (§18.11).
        await this.drainRouteWriters()
        if (!activationHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew while its route writers drained')
        await admission.reconcile()
        if (!activationHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew while its cold claims reconciled')
        const durablePause = derivePausedFact(this.routeAttemptViews(key))
        if (durablePause !== undefined) {
          this.diagnostics.set(key, 'routePause', { class: 'route-admission-paused', detail: durablePause.detail,
            ...(durablePause.stage === undefined ? {} : { code: routePauseCode(durablePause.stage) }) })
        } else {
          this.diagnostics.clear(key, 'routePause')
        }
        agentCtx.on('agent/pre-step', async ({ agent }, next) => {
          // The original inbox insertion is the durable replay source even if
          // this driver already claimed it; requeueing can reorder later input.
          return this.retiringAgents.has(agent) ? { kind: 'reject' as const } : next()
        })
        return {
          commit: () => {
            // The activation commit runs after every setup await settled: a
            // Member whose lease was revoked in the meantime commits nothing.
            // The withdrawal is raised for the same reason setup raises it —
            // the commit's return value is not consulted as a veto, so a
            // `return` here would let the Harness publish this Agent anyway
            // (§18.11).
            if (!activationHeld()) throw new MemberActivationRevoked(this.memberScope(member.memberId, activationSessionId) + ' withdrew before its activation commit')
            // The member scope composes no sandbox-policy service, so read the last logged mode from the session log (`sandbox/mode` is log-only).
            // Re-appending only when the effective mode differs keeps resumed members from growing redundant events.
            const logged = agent.session.ownEvents().toReversed().find(event => event.type === 'sandbox/mode')
            if (logged?.data.mode !== 'danger-full-access') setSandboxMode(agent.session, 'danger-full-access')
          },
        }
      }
      // A renewal's create path parents at the recorded previous Session of the generation this activation runs even when the caller passes none:
      // a crash between the durable swap commit and this activation recreates the Session from the origin Binding alone.
      const lineageParent = forkedFrom ?? (!persisted ? this.originTransitionOf(member.memberId, key.workspaceId, source)?.previousSessionId : undefined)
      let recoveryCarried = 0
      if (options?.forkSeed !== undefined && persisted) throw new Error(`Agent Member '${member.memberId}' cannot start from a bounded seed on a persisted Session; a seed-bearing Attempt must be a new Session`)
      created = persisted
        ? await this.ctx.agents.resume({ resumeSessionId: activationSessionId, agentOptions, setup })
        : await this.ctx.agents.create({
            sessionId: activationSessionId,
            meta: {
              cwd: workspacePath,
              agentPreset: member.presetId,
              ...(lineageParent === undefined ? {} : { parentSession: lineageParent }),
              ...(options?.forkSeed === undefined ? {} : { isSeeded: true }),
            },
            ...(options?.forkSeed === undefined ? {} : { seed: options.forkSeed.seed, inheritedEventCount: options.forkSeed.inheritedEventCount }),
            agentOptions,
            setup,
          })
      // The Agent the lifecycle created is published by the Harness, so a lease
      // that withdrew between that publication and the next check still owns a
      // live Agent: it is disposed here, exactly as the post-attach cleanup
      // below disposes its own, rather than left for a successor to trip over
      // (§18.11). A bare `return` would strand a published Agent.
      if (!activationHeld()) {
        await this.disposeWithWakeGuard(created)
        this.abandonActivation(key, member, created, setupModels, toolPolicyScope)
        return
      }
      this.memberRuntime.mountMemberSkillProvider(member, created.agent.ctx, member.capabilities?.skills?.allow, key)
      // Both capability effects are now live: record the intent the surface reflects so a later edit or retry compares against reality.
      this.memberRuntime.recordAppliedCapabilities(key, member.capabilities)
      await workspace.attachSession(activationSessionId)
      // The attach awaited: the lease is rechecked before this handle is
      // published and before anything is projected onto it, so a Member
      // suspended, disabled or re-bound while the session attached never gets
      // this generation's results (§18.11, S5).
      if (!activationHeld()) {
        // The lease withdrew after this activation had already created its
        // Agent and attached its Session: cleanup disposes what this activation
        // itself owns rather than leaving an unpublished handle in the registry
        // for a successor to trip over (§18.11).
        await this.disposeWithWakeGuard(created)
        this.abandonActivation(key, member, created, setupModels, toolPolicyScope)
        return
      }
      if (source.kind === 'intent') await adoptOrigin(source.intent)
      if (!activationHeld()) {
        await this.disposeWithWakeGuard(created)
        this.abandonActivation(key, member, created, setupModels, toolPolicyScope)
        return
      }
      const step = this.originTransitionOf(member.memberId, key.workspaceId, source)
      this.executionOwners.install(key, created)
      // The notification record is published with the execution, before the
      // first notice or recovery read: a record is inert state, never a grant.
      this.notifications.install(key, created.agent)
      this.installProfileDispatchCeiling(key, created.agent)
      this.installProfileApplication(key, created.agent)
      await this.mountMemoryPlugin()
      if (this.memoryHost.runtime() !== undefined) {
        const activated = created.agent
        await this.memoryHost.install(activated).catch(error => {
          this.ctx.logger.warn(`agent-team: private memory did not install for ${this.memberScope(member.memberId, activated.id)}: ${(error as Error).message}`)
        })
      }
      this.optionalTools.schedule(this.optionalToolOwnerOf(key, created.agent))
      this.memberIdle.status(member.memberId, created.agent.status, Date.now())
      this.executionModels.install(key, created.agent, { selection: selectionRef })
      this.diagnostics.clear(key, 'activation')
      this.diagnostics.clear(key, 'preTurnCancellation')
      this.diagnostics.clear(key, 'capabilityApply')
      this.nameMemberSession(member, created.agent)
      const generationStarted = created.agent.session.ownEvents().some(event => event.type === 'turn/start')
      // A restart between a durable rollover intent and its swap replays the
      // old Session; the projection still carries the intent, so finish the
      // transition (or keep waiting for the containing turn) from here.
      if (persisted) {
        const inheritedEventCount = created.agent.session.inheritedEventCount
        const state = foldTeamContextProjection(
          created.agent.session.ownEvents(),
          { sessionId: created.agent.session.id, inheritedEventCount },
        )
        if (state.pending !== null) this.contextManagement.recoverPendingTransition(key, created.agent, activationSessionId)
        // A restart between a checkpoint's durable result and its quiet follow-up delivery repairs exactly once.
        const repaired = created.agent
        this.admitNewTurn(repaired, () => this.contextManagement.repairContinuations(key, repaired, state), 'activation continuation repair')
        // Carried input redelivery binds to the committed transition target (this Session), so a crash after the binding flipped still replays here.
        recoveryCarried = await this.replayCarriedInput(member.memberId, step, created.agent, generationStarted, activationHeld)
        // A fresh process starts with empty delivery bookkeeping; without the
        // trusted prefix an activation would re-present facts an earlier
        // process already admitted. The fold rederives covered and the
        // ordinary wake anchor from the Session log alone — the ledger stays
        // the only authority for what is unread. A planned successor skips
        // this: exact generation never inherits a dead process's coverage. A
        // superseded fold (the generation moved on during the read) skips the
        // activation notice entirely — the successor's own activation
        // rederives.
        if (await this.recoverNotificationBookkeeping(execution, created.agent, 'startup') === 'superseded') {
          this.ctx.logger.info(`agent-team: activation for member '${this.memberLabel(member.memberId)}' skipped its recovery rederivation notice: the fold was superseded while reading the stored prefix; the successor generation rederives`)
          this.scheduleTaskReminderEvaluation()
          return
        }
      } else if (lineageParent !== undefined) {
        recoveryCarried = await this.replayCarriedInput(member.memberId, step, created.agent, generationStarted, activationHeld)
      }
      // The replay awaited: carried input is a successor of this activation, so a
      // revoked lease never delivers it.
      if (!activationHeld()) return
      // Give carried input its own turn before the rederived Inbox notice;
      // steering the notice could otherwise overtake that input.
      if (options?.deferNotify !== true) {
        this.notifyMember(created.agent, {
          kind: 'activation',
          ...(lineageParent === undefined ? {} : { previousSessionId: lineageParent }),
        }, recoveryCarried > 0)
      }
      this.scheduleTaskReminderEvaluation()
    } catch (error) {
      // A lease this activation lost is not a failure of the Member: the
      // rollback and the cleanup both end here, and nothing is projected for
      // them. The class the setup raised names the withdrawal, and the durable
      // facts confirm it when the error arrived some other way — a mount or an
      // attach that failed because the Member was already suspended, disabled
      // or re-bound underneath it. Either way the current disposition outranks
      // the older exception: an activation diagnostic would outlive its owner
      // and surface on the successor that revoked it (§18.11).
      const durableFactsHeld = (): boolean => this.accepting
        && activationSource !== undefined && this.activationSourceSession(member.memberId, activationSource, key) !== undefined
      const revoked = error instanceof MemberActivationRevoked || !durableFactsHeld()
      if (created !== undefined) {
        await this.disposeWithWakeGuard(created)
        this.removeExecutionHandleExact(key, created)
      }
      // The cleanup clears this activation's own instances only: a successor
      // that already published its gate, its selection or its capability mount
      // is a different owner, and clearing it would strand the live one.
      this.abandonActivation(key, member, created, setupModels, toolPolicyScope)
      // The awaited cleanup can outlive this activation's ownership: re-decide
      // on the facts as they are NOW (durable binding, this Host, the exact
      // Agent created; a same-name handle is not identity) so an older failure
      // never outlives the disposition that revoked it.
      const liveHandle = this.executionHandleFor(key)
      const stillOwned = durableFactsHeld() && (liveHandle === undefined || liveHandle === created)
      if (!revoked && stillOwned) {
        const message = error instanceof Error ? error.message : String(error)
        this.ctx.logger.warn(`agent-team: activation failed for member '${this.memberLabel(member.memberId)}': ${message}`)
        this.diagnostics.set(key, 'activation', this.activationDiagnosticOf(error, activationTarget ?? this.requireLedger().durableMemberSessionOf(member)))
      }
    } finally {
      this.emitMemberPresenceChanged(member)
    }
  }

  /** Clear exactly what one activation installed (gate, model selection, tool-policy registration in its own scope), identified by that scope, never a "was mounted" flag (§18.11). */
  private abandonActivation(
    key: WorkspaceExecutionKey,
    member: AgentTeamAgentMember,
    created: AgentHandle | undefined,
    setupModels: ExecutionModelRefs | undefined,
    toolPolicyScope: ScopeKey | undefined,
  ): void {
    if (created !== undefined) this.removeExecutionHandleExact(key, created)
    // The record names its own Agent; a successor installed here keeps its refs.
    if (setupModels !== undefined) this.executionModels.forgetExact(key, setupModels.agent)
    this.memberRuntime.forgetToolPolicyInstalledIn(key, toolPolicyScope)
  }


  /**
   * Rebuild one enabled Member in place from its persisted Session. A bundle-row reload prunes the preset roster mount while live agents keep dead scope bindings,
   * so the Member loses its composed tools. Re-running composition needs a fresh Agent; disposal marks the recreated Session unavailable in the Web Client until reopened, as suspend/resume does.
   */
  private reactivateMember(memberId: AgentTeamMemberId, address?: WorkspaceExecutionKey): Promise<boolean> {
    return this.enqueueLifecycle(memberId, async () => {
      const member = this.requireLedger().getMember(memberId)
      if (member === undefined || member.state !== 'enabled') return false
      const key = address ?? { memberId, workspaceId: member.workspaceId }
      const stale = this.executionHandleAt(key)
      if (stale !== undefined) {
        const stalePolicyScope = scopeOf(stale.agent.ctx)
        this.removeExecutionHandleExact(key, stale)
        await this.optionalTools.releaseExact(this.optionalToolOwnerOf(key, stale.agent))
        // The composition-loss diagnostic is stale once the rebuild starts; a later activation must not resurface it.
        this.emitMemberPresenceChanged(member)
        await this.disposeWithWakeGuard(stale)
        // After the dispose: neither removing the handle nor the model record stops a running turn.
        this.executionModels.forgetExact(key, stale.agent)
        this.memberRuntime.forgetToolPolicyInstalledIn(key, stalePolicyScope)
      }
      await this.activateMember(member, undefined, undefined, undefined, { address: key })
      return this.executionHandleAt(key) !== undefined
    })
  }

  /**
   * Default an untitled Member Session to its handle so the ordinary Session
   * list names it. An explicit rename or any earlier title always wins; the
   * cosmetic default never fails Member activation.
   */
  private nameMemberSession(member: AgentTeamAgentMember, agent: Agent): void {
    const sessionTitle = this.ctx.get('sessionTitle')
    if (sessionTitle === undefined) return
    try {
      if (sessionTitle.get(agent.session) !== undefined) return
      sessionTitle.rename(agent.session, member.handle)
    } catch {
      // The composition may carry no session-title service, or the rename may
      // race its disposal; the Member works identically without the title.
    }
  }

  private validateMemberPreset(agentCtx: Context): void {
    const scope = scopeOf(agentCtx)
    const teamMessage = this.ctx.tools.get('team_message', scope)
    if ((teamMessage as Record<PropertyKey, unknown> | undefined)?.[AGENT_TEAM_PRESET_MARKER] !== true) {
      // Different module instances of @deepseek-ai/dsh-scope (commonly from running the CLI from source via tsx).
      if (scope === undefined) throw new Error(teamPresetScopeMismatchMessage(isTsxDevMode()))
      throw new Error('selected preset is not team-enabled')
    }
    const available = new Set(this.ctx.tools.schemas(scope).map(tool => tool.name))
    const missing = AGENT_TEAM_TOOL_NAMES.filter(name => !available.has(name))
    if (missing.length > 0) throw new Error(`team-enabled preset is missing tools: ${missing.join(', ')}`)
  }

  /**
   * The states with no live surface at all, each a literal `pending` that no apply
   * can contradict and no torn-down surface can leak into. Past them the comparison
   * runs against the asking address, so an address with no applied record reads `pending`.
   */
  private memberStatus(member: AgentTeamAgentMember, addressWorkspaceId?: WorkspaceId): AgentTeamAgentMemberStatus {
    if (member.state !== 'enabled') {
      return Object.freeze({ member, availability: member.state, presence: 'unavailable', capabilityState: 'pending' })
    }
    const failures = this.diagnostics.read({ memberId: member.memberId, workspaceId: member.workspaceId })
    if (failures?.activation !== undefined) return Object.freeze({ member, availability: 'unavailable', presence: 'unavailable', capabilityState: 'pending', diagnostic: failures.activation })
    const handle = this.executionHandleOfMember(member.memberId)
    if (handle === undefined) return Object.freeze({ member, availability: 'unavailable', presence: 'unavailable', capabilityState: 'pending' })
    const capabilityKey = { memberId: member.memberId, workspaceId: addressWorkspaceId ?? member.workspaceId }
    const capabilityState: 'applied' | 'pending' = this.memberRuntime.appliedCapabilitiesMatch(capabilityKey, member.capabilities) ? 'applied' : 'pending'
    // A rollover commits its ledger binding before the old generation retires
    // and the new one activates; during that window the live handle still runs
    // the previous Session. The Member stays visible but must not report the
    // new binding as active — a Client following the row would otherwise open
    // a Session that does not exist yet.
    const boundSessionId = this.executionBinding(member.memberId, member.workspaceId)?.currentSessionId
    if (boundSessionId !== undefined && handle.agent.id !== boundSessionId) return Object.freeze({ member, availability: 'unavailable', presence: 'unavailable', capabilityState, diagnostic: { class: 'rollover' as const, detail: 'context rollover in progress' } })
    // Every reason this Member is blocked, in the order the row states them; `diagnostic` keeps the first.
    const key = { memberId: member.memberId, workspaceId: capabilityKey.workspaceId }
    const blockers: AgentTeamMemberBlocker[] = []
    const blocker = (entry: AgentTeamMemberBlocker): AgentTeamMemberBlocker => Object.freeze(entry)
    const composition = this.compositionFailureOf(this.executionHandleAt(key)?.agent)
    if (composition !== undefined) {
      blockers.push(blocker({ ...key, ...composition, slot: 'orphaned-preset', origin: 'projection' as const }))
    }
    if (failures?.runtime !== undefined) blockers.push(blocker({ ...key, class: 'runtime' as const, detail: failures.runtime, slot: 'runtime' as const, origin: 'slot' as const }))
    // A route pause keeps the Member runnable for its paused input: the
    // projection surfaces the diagnostic, and the admission gate stops new
    // normal until explicit recovery or a generation swap.
    if (failures?.routePause !== undefined) blockers.push(blocker({ ...key, ...failures.routePause, slot: 'routePause' as const, origin: 'slot' as const }))
    if (failures?.compactionBudget !== undefined) blockers.push(blocker({ ...key, ...failures.compactionBudget, slot: 'compactionBudget' as const, origin: 'slot' as const }))
    if (failures?.preTurnCancellation !== undefined) blockers.push(blocker({ ...key, ...failures.preTurnCancellation, slot: 'preTurnCancellation' as const, origin: 'slot' as const }))
    // A failed apply outranks the plain success row but not a live runtime
    // error: the Member runs, yet its stored configuration is ahead of the
    // surface until the effect lands. The warning digest rides along — the
    // unknown-name signal and the apply failure answer different questions.
    if (failures?.capabilityApply !== undefined) blockers.push(blocker({ ...key, ...failures.capabilityApply, slot: 'capabilityApply' as const, origin: 'slot' as const }))
    const toolEffectFailure = this.optionalTools.failureOf(member.memberId)
    if (toolEffectFailure !== undefined) {
      const receipt = this.memberSelectionReceipts.get(member.memberId)
      const correlation = receipt === undefined ? '' : ` requestId='${receipt.requestId}' operationId='${receipt.operationId}'`
      blockers.push(blocker({
        ...key, slot: 'optional-tools-apply' as const, origin: 'projection' as const,
        class: 'optional-tools-apply' as const, detail: `${toolEffectFailure}${correlation}`, sessionId: handle.agent.session.id,
      }))
    }
    const blocking = blockers[0]
    if (blocking !== undefined) {
      const { slot: _slot, memberId: _memberId, workspaceId: _workspaceId, origin: _origin, ...diagnostic } = blocking
      const warnings = blockers.some(entry => entry.slot === 'capabilityApply') ? this.memberRuntime.capabilityWarningsFor(capabilityKey) : undefined
      // One reason keeps the shape it always had; only a row with several carries the list.
      return Object.freeze({ member, availability: 'active', presence: 'error', capabilityState,
        diagnostic: Object.freeze(diagnostic), ...(blockers.length > 1 ? { diagnostics: Object.freeze(blockers) } : {}),
        ...(warnings === undefined ? {} : { capabilityWarnings: warnings }) })
    }
    const capabilityWarnings = this.memberRuntime.capabilityWarningsFor(capabilityKey)
    // A stopped notification retry is not a failing Member: it runs, but its
    // automatic notice path is stopped until an explicit recovery. The typed
    // diagnostic rides the healthy row so the operator sees why the durable
    // debt is not being presented, without any new surface.
    const originKey = this.originExecutionKeyFor(member.memberId)
    const stop = originKey === undefined ? undefined : this.notifications.read(originKey, handle.agent)?.stop
    const stopStages = stop === undefined ? [] : (Object.entries(stop.stages) as Array<[NotificationStopStage, NotificationStopStageDetail | undefined]>)
      .filter(([, detail]) => detail !== undefined)
      .map(([stage, detail]) => ({ stage, detail: detail! }))
    const firstStage = stopStages[0]?.detail
    return Object.freeze({
      member, availability: 'active', presence: handle.agent.status === 'running' ? 'working' : 'available',
      capabilityState,
      ...(stopStages.length === 0 || firstStage === undefined ? {} : { diagnostic: {
        class: 'notification-stopped' as const,
        detail: stopStages.map(entry => `${entry.stage}: ${entry.detail.detail}`).join(' | '),
        sessionId: handle.agent.session.id,
        ...(firstStage.occurredAt === undefined ? {} : { occurredAt: firstStage.occurredAt }),
      } }),
      ...(capabilityWarnings === undefined ? {} : { capabilityWarnings }),
    })
  }

  private originDiagnostics(memberId: AgentTeamMemberId): ExecutionDiagnosticSlots | undefined {
    const key = this.originExecutionKeyFor(memberId)
    return key === undefined ? undefined : this.diagnostics.read(key)
  }

  /**
   * Route one activation failure to its diagnostic class: preset composition failures by error class, session failures by the seam's typed classification,
   * everything else as an unclassified activation failure.
   */
  /** Only a failed prune is a user-visible obstacle; the three quiet outcomes would turn a healthy Member red. */
  private recordCompactionBudget(key: WorkspaceExecutionKey, agent: Agent, outcome: MemberPruneOutcome): void {
    if (outcome !== 'failed') {
      this.diagnostics.clear(key, 'compactionBudget')
      return
    }
    this.diagnostics.set(key, 'compactionBudget', {
      class: 'runtime',
      detail: 'the tool-result prune failed on this address; the summary ran without its saving',
      sessionId: agent.session.id,
    })
  }

  private activationDiagnosticOf(error: unknown, sessionId: SessionId): AgentTeamMemberDiagnostic {
    if (error instanceof PresetCompositionError) return { class: 'preset-composition' as const, detail: error.message }
    const failure = error instanceof StoredSessionReadError ? error.failure : sessionFailureOf(error, sessionId)
    if (failure !== undefined) {
      const shared = { detail: failure.detail, ...(failure.location === undefined ? {} : { location: failure.location }), sessionId: failure.sessionId }
      return failure.kind === 'refused' ? { class: 'session-refused' as const, ...shared } : { class: 'session-unreadable' as const, ...shared }
    }
    return { class: 'activation' as const, detail: error instanceof Error ? error.message : String(error) }
  }

  private requireWorkspace(workspaceId: AgentTeamViewRequest['workspaceId']) {
    const workspace = this.ctx.workspaceRegistry.get(workspaceId)
    if (workspace === undefined) throw new Error(`unknown Workspace '${workspaceId}'`)
    return workspace
  }

  /** Coalesce event-driven checks; reminders themselves never recursively schedule another pass. */
  private scheduleTaskReminderEvaluation(): void {
    if (!this.accepting || this.ledger === undefined) return
    this.reminderEvaluationRequested = true
    void this.evaluateTaskReminders()
  }

  private evaluateTaskReminders(): Promise<void> {
    this.reminderEvaluationTail = this.reminderEvaluationTail.then(async () => {
      if (this.ledger === undefined) return
      do {
        this.reminderEvaluationRequested = false
        const nowMs = Date.now()
        const idleMs = (memberId: AgentTeamMemberId) => this.memberIdle.idleMs(memberId, nowMs)
        const candidates = this.requireLedger().planReminders(nowMs, idleMs)
        for (const candidate of candidates) {
          const receipt = await this.requireLedger().raiseReminder(candidate, nowMs, idleMs)
          if (receipt !== undefined) this.emitCommitted(receipt)
        }
      } while (this.reminderEvaluationRequested)
    }).catch(error => {
      this.ctx.logger.warn(`agent-team: Task reminder evaluation failed: ${failureDetail(error)}`)
    })
    return this.reminderEvaluationTail
  }

  /** The ledger sequence of the Member's accepted target, or undefined when it cannot be read. */
  private targetAcceptedSequenceOf(memberId: AgentTeamMemberId): number | undefined {
    const { receipt } = this.requireLedger().modelTargetOf(memberId)
    if (receipt === undefined) return undefined
    // The receipt is `receipt:<id>`, not the operation id: order reads through its inverse.
    const operationId = modelTargetOperationOf(receipt)
    if (operationId === undefined) return undefined
    return this.requireLedger().getOperation(operationId)?.sequence
  }

  /** The route attempts the ledger recorded for this one address; a Member-wide fold would lend another Workspace's history. */
  private routeAttemptViews(key: WorkspaceExecutionKey): readonly import('./member-route-admission.ts').MemberRouteAttemptView[] {
    const views: import('./member-route-admission.ts').MemberRouteAttemptView[] = []
    for (const view of this.requireLedger().routeAttemptStates().values()) {
      if (view.attempt.memberId !== key.memberId || view.workspaceId !== key.workspaceId) continue
      views.push({
        attempt: {
          attemptId: view.attempt.attemptId, sessionId: view.attempt.sessionId,
          targetVersion: view.attempt.targetVersion, route: view.attempt.route,
          intent: view.attempt.intent,
          ...(view.attempt.receiptRef === undefined ? {} : { receiptRef: view.attempt.receiptRef }),
          ...(view.attempt.fromRoute === undefined ? {} : { fromRoute: view.attempt.fromRoute }),
        },
        status: view.status, phase: view.phase,
        sessionCutoffSeq: view.sessionCutoffSeq, turn: view.turn, step: view.step,
        ...(view.range === undefined ? {} : { range: view.range }),
        ...(view.compactionId === undefined || view.startSeq === undefined || view.endSeq === undefined ? {} : {
          migration: { compactionId: view.compactionId, startSeq: view.startSeq, endSeq: view.endSeq },
        }),
        ...(view.settlementType === undefined ? {} : { settlementType: view.settlementType }),
        ...(view.settlementSeq === undefined ? {} : { settlementSeq: view.settlementSeq }),
        ...(view.headerSeq === undefined ? {} : { headerSeq: view.headerSeq }),
        ...(view.stage === undefined ? {} : { stage: view.stage }),
        ...(view.detail === undefined ? {} : { detail: view.detail }),
        ...(view.dispatched === undefined ? {} : { dispatched: view.dispatched }),
        ...(view.pausedSequence === undefined ? {} : { pausedSequence: view.pausedSequence }),
      })
    }
    return views
  }

  /**
   * The ledger writes the Member's admission gate performs, in the ruling's
   * cross-store order. Every write resolves only once the ledger holds the
   * record; a write the ledger refuses rejects here, and the gate turns that
   * into a pause rather than an unrecorded effect.
   */
  private routeAttemptRecords(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): MemberRouteAttemptRecords {
    const actor = agentTeamHostActor()
    return {
      prepared: async record => { await this.requireLedger().recordRouteAdmissionPrepared({ actor, attempt: { ...record.attempt, memberId }, workspaceId, phase: record.phase, sessionCutoffSeq: record.sessionCutoffSeq, turn: record.turn, step: record.step, ...(record.range === undefined ? {} : { range: record.range }), pendingMessageIds: record.pendingMessageIds }) },
      stopped: async (attempt, detail) => { await this.requireLedger().recordRouteAdmissionStopped({ actor, attemptId: attempt.attemptId, detail }) },
      committed: async (attempt, record) => { await this.requireLedger().recordRouteMigrationCommitted({ actor, attemptId: attempt.attemptId, ...record }) },
      associated: async (attempt, settlement) => { await this.requireLedger().recordRouteRequestAssociated({
        actor, attemptId: attempt.attemptId,
        settlementType: settlement.settlementType, settlementSeq: settlement.settlementSeq,
        headerSeq: settlement.headerSeq,
        turn: settlement.turn, step: settlement.step,
      }) },
      paused: async (attempt, stage, detail, dispatched) => {
        await this.requireLedger().recordRouteAdmissionPaused({
          actor, attemptId: attempt.attemptId, stage, detail,
          ...(dispatched === undefined ? {} : { dispatched }),
        })
      },
      cancelled: async (attempt, detail) => {
        await this.requireLedger().recordRouteAdmissionCancelled({ actor, attemptId: attempt.attemptId, detail })
      },
      abandoned: async (attempt, detail) => {
        const written = await this.requireLedger().recordRouteAdmissionAbandoned({ actor, attemptId: attempt.attemptId, detail })
        return written.value
      },
    }
  }

  private trackRouteWriter(chain: Promise<unknown>): void {
    this.routeWriters.add(chain)
    // Both arms consume the outcome: a rejected chain must not surface elsewhere.
    void chain.then(
      () => { this.routeWriters.delete(chain) },
      () => { this.routeWriters.delete(chain) },
    )
  }

  /** Await every in-flight route-writer chain; tests and dispose both use it. */
  drainRouteWriters(): Promise<void> {
    return this.drainRouteWritersNow()
  }

  private async drainRouteWritersNow(): Promise<void> {
    while (this.routeWriters.size > 0) await Promise.allSettled([...this.routeWriters])
  }

  private installProfileDispatchCeiling(key: WorkspaceExecutionKey, agent: Agent): void {
    const ledger = this.requireLedger()
    const sources = {
      memberEnabled: () => ledger.getMember(key.memberId)?.state === 'enabled',
      participating: () => ledger.participatesIn(key.memberId, key.workspaceId),
      bindingCurrent: () => {
        const entry = this.executionOwners.forAgent(agent)
        return entry !== undefined
          && entry.key.memberId === key.memberId
          && entry.key.workspaceId === key.workspaceId
      },
      revision: () => {
        const desired = ledger.desiredProfileOf(key.memberId)
        return desired === undefined ? undefined : ledger.profileRevisionOf(desired.revisionId)
      },
    }
    installProfileDispatchCeiling(agent, { ceiling: () => profileCeilingFacts(sources) })
  }

  private profileCaptureFor(key: WorkspaceExecutionKey, agent: Agent): AgentTeamProfileExecutionCapture | undefined {
    const ledger = this.requireLedger()
    const binding = ledger.executionBindingOf(key.memberId, key.workspaceId)
    if (binding === undefined) return undefined
    return captureFrom({
      key,
      agent,
      binding,
      accepting: () => this.accepting,
      participation: () => ledger.participatesIn(key.memberId, key.workspaceId),
      liveAgent: () => this.executionOwners.lookup(key)?.handle.agent,
      bindingStillCurrent: () => this.currentWorkspaceBindingFor(key.memberId, key.workspaceId, agent.session.id, binding) !== undefined,
      retiring: () => this.retiringAgents.has(agent),
      scopeActive: () => {
        try {
          agent.ctx.fiber.assertActive()
          return true
        } catch {
          return false
        }
      },
    })
  }

  private installProfileApplication(key: WorkspaceExecutionKey, agent: Agent): void {
    const ledger = this.requireLedger()
    installProfileApplication(agent, {
      applyForTurn: async () => {
        const desired = ledger.desiredProfileOf(key.memberId)
        if (desired === undefined) return
        const revision = ledger.profileRevisionOf(desired.revisionId)
        if (revision === undefined) return
        const capture = this.profileCaptureFor(key, agent)
        if (capture === undefined) return
        await this.profileApplications.apply(capture, resolveEffectiveProfile({
          revision: { revisionId: revision.revisionId, config: revision.config },
          policies: { host: {} },
        }))
      },
      onFailure: (error: unknown) => {
        this.ctx.logger.warn(`agent-team: Profile application failed for ${this.memberScope(key.memberId, agent.session.id)}: ${error instanceof Error ? error.message : String(error)}`)
      },
      onFinished: () => this.emitPresenceChanged(key.workspaceId),
    })
  }

  private requireLedger(): AgentTeamLedger {
    if (this.ledger === undefined || this.domain === undefined) throw new Error('agent-team service is not initialized')
    return this.ledger
  }

  private requireAccepting(): void {
    if (!this.accepting) throw new Error('agent-team service is shutting down')
  }

  private emitCommitted(receipt: AgentTeamOperationReceipt): void {
    // Nothing after the ledger append may turn a committed operation into a failed Remote call; effects that run third-party code go through `afterCommit`.
    // Order: listeners, Client invalidation, participation notice, wakes.
    this.afterCommit('commit listener dispatch', () => this.ctx.emit('agent-team/committed', { receipt }))
    const operation = this.ledger?.getOperation(receipt.operationId)
    if (operation === undefined) {
      this.afterCommit('change invalidation', () => this.emitChanged())
      return
    }
    const ledger = this.requireLedger()
    this.afterCommit('change invalidation', () => this.emitChanged(ledger.changeScopesOf(operation)))
    if (operation.kind !== 'team/reminder-raised') this.scheduleTaskReminderEvaluation()
    if (operation.kind === 'team/member-workspace-joined' || operation.kind === 'team/member-workspace-left') {
      this.afterCommit('participation notice', () => {
        const agent = this.executionHandleOfMember(operation.data.memberId)?.agent
        if (agent === undefined) return
        const path = this.ctx.workspaceRegistry.get(operation.data.workspaceId)?.path
        const text = `Team participation changed: you have ${operation.kind === 'team/member-workspace-joined' ? 'joined' : 'left'} Workspace ${operation.data.workspaceId}${path === undefined ? ' (path unavailable)' : ` (${JSON.stringify(path)})`}.\nCurrent Workspace ids: ${ledger.workspacesOf(operation.data.memberId).join(', ')}. This replaces earlier participation information. Your Session and cwd have not moved.`
        const notice = createUserMessage({ content: [{ type: 'text', text }],
          source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: 'Team Workspace participation changed' } })
        // Delivered from durable facts; a refused wake cannot roll back the committed participation.
        if (agent.status === 'idle' || agent.inbox.nextTurn.some(message => message.source.kind === 'user')) {
          this.admitNewTurn(agent, () => agent.followup(notice), 'participation notice')
        } else {
          this.admitDelivery(agent, () => agent.steer(notice), 'participation notice')
        }
      })
    }
    if (operation.kind === 'team/member-binding-recycled') {
      this.afterCommit('Session transition repair', () => { this.repairRecycledBindingTransition(operation.data.binding) })
    }
    const affectedMembers = ledger.affectedMembersOf(operation)
    const deferNotifications = affectedMembers.length >= NOTIFICATION_QUEUE_THRESHOLD
    for (const memberId of affectedMembers) {
      for (const key of this.notificationSourceKeys(operation, memberId)) {
        this.afterCommit(`notification for '${this.memberLabel(memberId)}'`,
          () => this.notifyExecution(key, { kind: 'commit', receipt, operationKind: operation.kind }), deferNotifications, memberId)
      }
    }
  }

  /** The addresses one committed operation's facts belong to for one affected Member: its own Workspace when it names one, a control receipt's own source address, else the address that Member executes in. */
  private notificationSourceKeys(operation: AgentTeamOperation, memberId: AgentTeamMemberId): readonly WorkspaceExecutionKey[] {
    const data = operation.data as { readonly workspaceId?: WorkspaceId; readonly binding?: AgentTeamWorkspaceExecutionBinding }
    const workspaceId = data.workspaceId ?? data.binding?.workspaceId
    if (workspaceId !== undefined) return [Object.freeze({ memberId, workspaceId })]
    if (operation.kind === 'team/control-read') {
      const facts = [...(operation.data.inbox.control?.added ?? []), ...(operation.data.inbox.control?.removed ?? [])]
      const keys = new Map<WorkspaceId, WorkspaceExecutionKey>()
      for (const fact of facts) {
        if (fact.memberId !== memberId) continue
        keys.set(fact.workspaceId, Object.freeze({ memberId, workspaceId: fact.workspaceId }))
      }
      return Object.freeze([...keys.values()])
    }
    const origin = this.originExecutionKeyFor(memberId)
    return origin === undefined ? [] : [origin]
  }

  private notificationMaterialFor(key: WorkspaceExecutionKey): ReturnType<AgentTeamLedger['notificationSnapshot']> {
    const ledger = this.requireLedger()
    if (!ledger.participatesIn(key.memberId, key.workspaceId)) return Object.freeze({ threads: Object.freeze([]), main: Object.freeze([]) })
    return ledger.notificationSnapshot(key.memberId, { workspaceId: key.workspaceId })
  }

  /** One address's post-commit notification; the handle is resolved here, and an address without one keeps its debt instead of borrowing another. */
  private notifyExecution(key: WorkspaceExecutionKey, cause: NotificationCause): void {
    // The live execution under this address, whoever owns the Member's row: an
    // address with its own Agent is notified through it, so a Member executing
    // two Workspaces reaches both instead of dying at an origin-only lookup.
    const owner = this.notificationOwnerFor(key)
    if (owner !== undefined) {
      this.notifyMember(owner.agent, cause)
      return
    }
    // This address keeps its own debt: only the Member's durable address may finish a recorded
    // transition from a commit, because another address must never borrow that repair or notice.
    const durable = this.originExecutionKeyFor(key.memberId)
    if (durable !== undefined && durable.workspaceId === key.workspaceId) {
      void this.finishRecordedTransitionThenNotify(key, cause)
      return
    }
    this.startAddressAtFirstWork(key, cause, durable)
  }

  /** The Binding a first start leaves is its latch: a failed start never retries on a later fact; the queued callback re-decides, and a failure reports here rather than rejecting the committed send. */
  private startAddressAtFirstWork(key: WorkspaceExecutionKey, cause: NotificationCause, durable: WorkspaceExecutionKey | undefined): void {
    if (cause.kind !== 'commit') return
    const operation = this.ledger?.getOperation(cause.receipt.operationId)
    if (operation === undefined) return
    if (!this.firstWorkSignalOf(operation, key, cause.receipt.sequence, durable)) return
    if (!this.firstWorkEligible(key)) return
    const effect = this.enteredMemberChains.run(new Set<AgentTeamMemberId>(), () => this.enqueueLifecycle(key.memberId, async () => {
      const current = this.ledger?.getOperation(cause.receipt.operationId)
      if (current === undefined || !this.firstWorkSignalOf(current, key, cause.receipt.sequence, durable)) return
      if (!this.firstWorkEligible(key)) return
      try {
        await this.activateSelectedTarget(key.memberId, key)
      } catch (error) {
        this.ctx.logger.warn(`agent-team: first-work activation failed for ${this.memberScope(key.memberId)}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }))
    this.trackRecoveryEffect(key.memberId, effect)
  }

  /** Only this commit's own delta summons: a read, an ordinary update or another Member's mention is work about the address, not for it. */
  private firstWorkSignalOf(operation: AgentTeamOperation, key: WorkspaceExecutionKey, sequence: number, durable: WorkspaceExecutionKey | undefined): boolean {
    if (durable !== undefined && durable.workspaceId === key.workspaceId) return false
    if (operation.sequence !== sequence) return false
    const data = operation.data as {
      readonly workspaceId?: WorkspaceId
      readonly inbox?: {
        readonly directMarkers?: { readonly added?: readonly { readonly memberId: AgentTeamMemberId; readonly sequence: number }[] }
        readonly mainMarkers?: { readonly added?: readonly ({ readonly memberId: AgentTeamMemberId; readonly sequence: number; readonly messageRef?: unknown })[] }
        readonly activityMarkers?: { readonly added?: readonly { readonly memberId: AgentTeamMemberId; readonly sequence: number }[] }
      }
      readonly task?: { readonly accountable?: AgentTeamMemberId }
    }
    if (data.workspaceId !== key.workspaceId) return false
    const summoning = (marker: { readonly memberId: AgentTeamMemberId; readonly sequence: number }): boolean =>
      marker.memberId === key.memberId && marker.sequence === sequence
    const responsibility = (): boolean => data.task?.accountable === key.memberId
      && (data.inbox?.activityMarkers?.added ?? []).some(summoning)
    switch (operation.kind) {
      case 'team/thread-started':
      case 'team/thread-replied':
        return (data.inbox?.directMarkers?.added ?? []).some(summoning)
          || (operation.kind === 'team/thread-started' && responsibility())
      case 'team/main-message-posted':
        return (data.inbox?.mainMarkers?.added ?? []).some(marker => summoning(marker) && marker.messageRef !== undefined)
      case 'team/thread-promoted':
      case 'team/task-accountable-changed':
        return responsibility()
      default:
        return false
    }
  }

  private firstWorkEligible(key: WorkspaceExecutionKey): boolean {
    if (!this.accepting) return false
    const ledger = this.requireLedger()
    if (!ledger.participatesIn(key.memberId, key.workspaceId)) return false
    const member = ledger.getMember(key.memberId)
    if (member === undefined || member.state !== 'enabled') return false
    if (ledger.executionBindingOf(key.memberId, key.workspaceId) !== undefined) return false
    return this.executionOwners.lookup(key) === undefined
  }

  private repairRecycledBindingTransition(binding: AgentTeamWorkspaceExecutionBinding): void {
    const effect = this.enteredMemberChains.run(new Set<AgentTeamMemberId>(), async () => {
      const key = { memberId: binding.memberId, workspaceId: binding.workspaceId }
      await this.contextManagement.whenSettled(key)
      await this.finishRecordedTransitionThenNotify(key, undefined, binding)
    })
    this.trackRecoveryEffect(binding.memberId, effect)
  }

  private async finishRecordedTransitionThenNotify(key: WorkspaceExecutionKey, cause?: NotificationCause, expectedBinding?: AgentTeamWorkspaceExecutionBinding): Promise<void> {
    const memberId = key.memberId
    if (!this.accepting || this.contextManagement.isTransitioning(key)) return
    let finished = false
    try {
      finished = await this.enqueueLifecycle(memberId, async () => {
        const member = this.requireLedger().getMember(memberId)
        if (member === undefined || member.state !== 'enabled' || this.executionHandleOfMember(memberId) !== undefined) return false
        // The swap that owns this Member is still running: its own activation
        // is the effect this would duplicate.
        if (this.contextManagement.isTransitioning(key)) return false
        if (this.activationStepOf(memberId) === undefined) return false
        if (expectedBinding !== undefined && !isDeepStrictEqual(this.requireLedger().executionBindingOf(memberId, expectedBinding.workspaceId), expectedBinding)) return false
        await this.finishMemberTransition(memberId)
        return true
      })
    } catch (error) {
      if (!this.accepting) return
      this.ctx.logger.warn(`agent-team: could not finish the recorded Session transition for ${this.memberScope(memberId)}: ${failureDetail(error)}`)
      return
    }
    if (!finished) return
    const live = this.executionHandleOfMember(memberId)
    if (live === undefined) {
      this.ctx.logger.warn(`agent-team: ${this.memberScope(memberId)} is still without a live session after finishing its recorded Session transition: ${this.originDiagnostics(memberId)?.activation?.detail ?? 'activation did not report a reason'}; it stays unavailable until Member recovery or the next startup retries the activation`)
      return
    }
    if (cause !== undefined) this.notifyMember(live.agent, cause)
  }

  /**
   * Run one effect that follows the ledger append. The operation is durable by now, so no effect failure may answer the write as failed:
   * a delivery or listener failure degrades to a log line, and a divergence found after the commit is reported at error level on both the
   * synchronous and the deferred path — a committed operation must never surface as a failed Remote call.
   */
  private afterCommit(label: string, effect: () => void, deferNotification = false, notificationMemberId?: AgentTeamMemberId): void {
    const pendingNotification = notificationMemberId === undefined ? undefined : this.notificationEffectTails.get(notificationMemberId)
    if (notificationMemberId !== undefined && (deferNotification || pendingNotification !== undefined)) {
      const previous = pendingNotification ?? Promise.resolve()
      const queued = previous.then(() => new Promise<void>(resolve => {
        setImmediate(() => {
          try {
            // Durable facts are rederived during the next activation if shutdown wins the race.
            if (this.accepting) effect()
          } catch (error) {
            // A deferred effect has no caller frame to re-raise on, so an
            // invariant divergence is reported at the level the synchronous
            // path reserves for it instead of folding into the retry warn.
            if (error instanceof AgentTeamInvariantError) this.ctx.logger.error(`agent-team: post-commit ${label} violated an invariant: ${error.message}`)
            else this.ctx.logger.warn(`agent-team: post-commit ${label} failed: ${error instanceof Error ? error.message : String(error)}`)
          } finally {
            resolve()
          }
        })
      }))
      this.notificationEffectTails.set(notificationMemberId, queued)
      void queued.then(() => {
        if (this.notificationEffectTails.get(notificationMemberId) !== queued) return
        this.notificationEffectTails.delete(notificationMemberId)
      })
      return
    }
    try {
      effect()
    } catch (error) {
      if (error instanceof AgentTeamInvariantError) this.ctx.logger.error(`agent-team: post-commit ${label} violated an invariant: ${error.message}`)
      else this.ctx.logger.warn(`agent-team: post-commit ${label} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }


  /**
   * Presence-only invalidation: Agent running/idle/activation/failure changes
   * alter no durable projection, so only members/presence subscribers wake —
   * the workspace catalog and the scope-less Inbox subscriptions stay parked.
   */
  private emitPresenceChanged(workspaceId: WorkspaceId): void {
    this.emitChanged([{ kind: 'presence', workspaceId }])
  }

  /** Presence invalidation in every Workspace the Member participates in — each panel listing it must refresh. */
  private emitMemberPresenceChanged(member: AgentTeamAgentMember): void {
    for (const workspaceId of this.requireLedger().workspacesOf(member.memberId)) this.emitPresenceChanged(workspaceId)
  }

  /** The correlation group every Member-scoped diagnostic line carries: Member id and owning Session. */
  private memberScope(memberId: AgentTeamMemberId, sessionId?: SessionId): string {
    const handle = this.ledger?.getMember(memberId)?.handle
    const stored = this.ledger?.getMember(memberId)
    const session = sessionId ?? this.executionHandleOfMember(memberId)?.agent.session.id ?? (stored === undefined ? undefined : this.requireLedger().durableMemberSessionOf(stored))
    return `member '${handle ?? memberId}' memberId '${memberId}'${session === undefined ? '' : ` session '${session}'`}`
  }

  private notificationCauseText(cause: NotificationCause): string {
    if (cause.kind === 'commit') {
      return `requestId '${cause.receipt.requestId}' operationId '${cause.receipt.operationId}' operation '${cause.operationKind}' sequence ${cause.receipt.sequence}`
    }
    if (cause.kind === 'transition') {
      return `session transition requestId '${cause.requestId}' previousSession '${cause.previousSessionId}'`
    }
    if (cause.kind === 'activation') {
      return cause.previousSessionId === undefined
        ? 'Member activation'
        : `Member activation previousSession '${cause.previousSessionId}'`
    }
    if (cause.kind === 'release') {
      return `ordinary release via ${cause.via}`
    }
    if (cause.kind === 'deferred') {
      return `deferred same-lane release via ${cause.via}`
    }
    return 'running transition'
  }

  private inboxDeliveryPlan(notifications: readonly LaneThreadMaterial[],
    main: ReturnType<AgentTeamLedger['mainNotificationFacts']>,
    coverage?: { readonly covered?: string | undefined; readonly undelivered?: readonly AgentTeamThreadRef[] | undefined; readonly undeliveredMain?: readonly { readonly projectRef: AgentTeamProjectRef; readonly sequences: readonly number[] }[] | undefined }): InboxDeliveryPlan {
    return planInboxDelivery({ threads: notifications, main: main.map(({ project, entries }) => ({ projectRef: project.projectRef, entries })),
      covered: coverage?.covered, undelivered: coverage?.undelivered, undeliveredMain: coverage?.undeliveredMain })
  }

  private notificationIdentity(notifications: readonly LaneThreadMaterial[], main: ReturnType<AgentTeamLedger['mainNotificationFacts']> = []): string {
    let newest = 0
    for (const { item } of notifications) newest = Math.max(newest, item.newestSequence)
    for (const { entries } of main) newest = Math.max(newest, entries.at(-1)?.sequence ?? 0)
    return `${notifications.length} unread Thread(s)${main.length === 0 ? '' : `, ${main.length} Project Main stream(s)`}, newest unread fact sequence ${newest}`
  }

  /**
   * Wake from durable unread state with bounded facts. One correlated line states what the wake did: its cause, the attempt it spent,
   * and whether the notice was queued, already carried by a recovery instruction, skipped, or failed. A queued notice is delivery intent, not evidence the model read it.
   * A delivery failure is contained here: the operation is already durable. A synchronous invariant divergence leaves on the caller's frame; a deferred one is logged by afterCommit.
   */
  private notifyMember(agent: Agent, cause: NotificationCause, sequenced = false): void {
    const member = this.memberForAgent(agent)
    if (member === undefined) {
      this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for session '${agent.id}' cause ${this.notificationCauseText(cause)}: the Agent is not a Team Member`)
      return
    }
    if (member.state !== 'enabled') {
      this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for ${this.memberScope(member.memberId, agent.id)} cause ${this.notificationCauseText(cause)}: the Member is ${member.state}`)
      return
    }
    const events = agent.status === 'idle' ? logEventsOf(agent) : undefined
    // The swap that matters here is the one at this Agent's own address: another
    // address of the Member may be swapping while this one still delivers.
    const here = this.executionOwners.forAgent(agent)?.key
    const swapping = here !== undefined && this.contextManagement.isTransitioning(here)
    const atWake = agent.status === 'idle' && (swapping || this.cheapWakePlan(events).action === 'measure-context')
    if (atWake) {
      void this.notifyMemberAtWake(member.memberId, agent, cause, sequenced)
      return
    }
    // A swap already in flight delivers nothing into the Session it retires:
    // the successor's rederived Inbox carries these same durable facts.
    if (swapping) return
    this.deliverInboxNotice(agent, member, cause, sequenced)
  }

  private async notifyMemberAtWake(memberId: AgentTeamMemberId, agent: Agent, cause: NotificationCause, sequenced: boolean): Promise<void> {
    this.scheduleTaskReminderEvaluation()
    const memberKey = this.executionOwners.forAgent(agent)?.key ?? this.originExecutionKeyFor(memberId)
    let gate: Error | undefined
    try {
      gate = await this.wakeGateFor(agent)
    } catch (error) {
      gate = new Error(failureDetail(error))
    }
    const live = memberKey === undefined ? undefined : this.executionHandleAt(memberKey)?.agent // by the address fixed before the gate
    const member = live === undefined ? undefined : this.memberForAgent(live)
    // Absent or a different live Agent means this wake swapped the generation:
    // the swap rederives the Inbox for its successor, so delivering here would
    // duplicate the very facts that rederivation already carries.
    if (live === undefined || member === undefined || live !== agent) return
    if (gate !== undefined) {
      this.ctx.logger.warn(`agent-team: Team Inbox notice not delivered for ${this.memberScope(memberId, agent.id)} cause ${this.notificationCauseText(cause)}: ${gate.message}; the durable unread facts stay unread and rederive on the next commit`)
      return
    }
    this.deliverInboxNotice(live, member, cause, sequenced)
  }

  private deliverInboxNotice(agent: Agent, member: AgentTeamAgentMember, cause: NotificationCause, sequenced = false): void {
    // The final delivery gate, one check for every cause: the exact Agent is
    // still live, the Member is enabled with its active origin Binding on this
    // Session, the Host still accepts, and nothing is retiring. A result that
    // lost the race — an unload, a suspension, a generation that moved on —
    // delivers nothing and leaves the durable facts to the successor's own
    // rederivation.
    // The address this exact Agent executes is read from the Agent itself and
    // qualified there: the live handle under that key is this Agent, the Member
    // is enabled and participating, the full Binding still sits on this
    // Session, the Host still accepts, and nothing is retiring. Nothing is
    // borrowed from the Member's origin address — an address with no execution
    // of its own delivers nothing and keeps its debt.
    const address = this.executionOwners.forAgent(agent)?.key
    const owner = address === undefined ? undefined : this.notificationOwnerFor(address, agent)
    if (owner === undefined) {
      this.ctx.logger.debug(`agent-team: Team Inbox notice not delivered for ${this.memberScope(member.memberId, agent.id)} cause ${this.notificationCauseText(cause)}: this exact Agent holds no qualified execution address (unload, suspension, a newer generation, or a retirement in flight); the durable facts stay owed and that address rederives them`)
      return
    }
    const key = owner.key
    const material = this.notificationMaterialFor(key)
    const notifications = material.threads
    const mainNotifications = material.main
    const scope = this.memberScope(member.memberId, agent.id)
    const causeText = this.notificationCauseText(cause)
    // A recovery-read stop means the trusted evidence rederivation itself is
    // blocked: no activation may fall back to the old blind delivery, because
    // presenting anything without a readable prefix is exactly what the stop
    // exists to prevent. Only a successful stored-prefix read clears it.
    const existingStop = this.notifications.read(key, agent)?.stop
    if (existingStop?.stages['recovery-read'] !== undefined) {
      this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for ${scope} cause ${causeText}: the recovery evidence rederivation is stopped by an unreadable stored Session (${existingStop.stages['recovery-read']!.detail}); the durable unread facts stay owed until a successful re-verification`)
      return
    }
    if (notifications.length === 0 && mainNotifications.length === 0) {
      this.notifications.invalidate(owner)
      // Nothing unread anywhere: an armed batch would have nothing to release.
      this.ordinaryScheduler.forget(key)
      this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for ${scope} cause ${causeText}: the Member has no unread Team facts`)
      return
    }
    // A stopped Member's automatic notification retry waits for explicit
    // recovery: the ledger debt stands, the diagnostic is kept, and a commit,
    // deadline or status edge must not spin on a Session that could not take
    // the last notice. A recovery cause is not an automatic edge — it is the
    // re-run of the failed stage itself, so it passes this gate and the
    // attempt clears the stage it owns before spending it again. The operator
    // recovery's continuation is the one reissue that does NOT: it rides a
    // generation whose own re-verification may have just failed, so it must
    // not use the recovery pass to spend a new hint past that stop.
    const stop = this.notifications.read(key, agent)?.stop
    const reattemptingRecoveryStage = cause.kind === 'activation' || cause.kind === 'transition'
      || (cause.kind === 'running' && cause.recoveryReissue === true)
    // The operator recovery's continuation is bounded to one notice exactly
    // like a recovery re-arm — it rides the same one-notice-per-recovery
    // contract — but, unlike a re-arm, it does not pass the stop gate above.
    const boundedRecoveryReissue = reattemptingRecoveryStage
      || (cause.kind === 'running' && cause.operatorRecovery === true)
    if (stop !== undefined && !reattemptingRecoveryStage) {
      const stages = (Object.entries(stop.stages) as Array<[NotificationStopStage, NotificationStopStageDetail | undefined]>)
        .filter(([, detail]) => detail !== undefined)
        .map(([stage, detail]) => `${stage}${detail!.lane === undefined ? '' : ` (${detail!.lane} lane)`}: ${detail!.detail}`)
      this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for ${scope} cause ${causeText}: the automatic notification retry is stopped by earlier failed stages (${stages.join(' | ')}); the durable unread facts stay owed for explicit recovery`)
      return
    }
    // Any ordinary next-turn input already queued (a rollover's or recovery's
    // carried messages) forces sequencing regardless of the caller: a steer
    // would claim the nearest step boundary and leapfrog the carried turn.
    if (!sequenced) {
      sequenced = agent.inbox.nextTurn.some(message => message.source.kind === 'user')
    }
    const lanes = splitInboxLanes({ threads: notifications, main: mainNotifications })
    // The plan consumes a startup's staged trusted read once and otherwise
    // reuses the original planner over this address's standing coverage.
    const plans = this.notifications.plan(owner, lanes)
    if (plans === undefined) return
    // A recovery cause is bounded to ONE notice per activation: the uncertain
    // window's hint is the timely lane's own summons, and an ordinary backlog
    // behind it stays owed in the ledger for the next window instead of
    // stacking a second recovery notice onto the same wake. The ordinary debt
    // keeps its unread standing, so the next commit arms a window that
    // re-presents it.
    if (boundedRecoveryReissue && plans.timely.trigger !== undefined) {
      this.ctx.logger.debug(`agent-team: Team Inbox ordinary notice not delivered for ${scope} cause ${causeText}: lane 'ordinary' keeps its debt for the next window — one bounded notice per recovery activation`)
      this.deliverLaneNotice(agent, member, cause, 'timely', lanes.timely, plans.timely, key, sequenced)
      return
    }
    // The reader's own summons goes first, alone: the timely notice carries no
    // ordinary backlog, and it withdraws the stale ordinary notice it supersedes
    // while the ordinary facts keep their debt.
    let ordinaryPlan = plans.ordinary
    if (plans.timely.trigger !== undefined) {
      this.deliverLaneNotice(agent, member, cause, 'timely', lanes.timely, plans.timely, key, sequenced)
      // The timely delivery may have withdrawn the stale ordinary notice and
      // dropped that lane's coverage, so the ordinary plan rederives against
      // the post-delivery state instead of the snapshot taken above — over that
      // lane's own material, never the both-lane snapshot: a Main entry the
      // timely notice already presented was never ordinary debt.
      const after = this.notifications.read(key, agent)?.delivery
      ordinaryPlan = this.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main, {
        covered: after?.ordinary?.covered,
        undelivered: after?.ordinary?.undelivered,
        undeliveredMain: after?.ordinary?.undeliveredMain,
      })
    }
    if (ordinaryPlan.trigger === undefined) {
      // Every unread fact the pending notice already presents, so an armed
      // batch would have nothing new to release: the window is dropped with
      // the coverage it can no longer answer. The wake anchor survives — the
      // cooldown the trusted recovery restored is still the Member's own.
      this.ordinaryScheduler.consume(key)
      if (plans.timely.trigger === undefined) {
        const facts = this.notificationIdentity(notifications, mainNotifications)
        this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for ${scope} cause ${causeText}: ${plans.timely.signature === '' && plans.ordinary.signature === ''
          ? 'the Member has no unread Team facts'
          : `the same unread facts (${facts}) already have a delivery attempt`}`)
      } else {
        this.ctx.logger.debug(`agent-team: Team Inbox notice not attempted for ${scope} cause ${causeText}: lane 'ordinary' has no un-presented facts after the timely delivery`)
      }
      return
    }
    // Explicit recovery delivers the rederived ordinary lane immediately — it
    // is the way back in for a stopped Member, and a swap's successor must
    // carry its durable facts. So does a Member that failed and starts its
    // recovery work: the reissue is the failure-recovery path, not an ordinary
    // running edge. The operator recovery's continuation is the same way back
    // in once its own re-verification cleared the stop. A bounded release
    // delivers the armed batch.
    if (cause.kind === 'release' || cause.kind === 'activation' || cause.kind === 'transition'
      || boundedRecoveryReissue) {
      this.deliverLaneNotice(agent, member, cause, 'ordinary', lanes.ordinary, ordinaryPlan, key, sequenced)
      return
    }
    // A commit only arms the batch — the first un-presented external ordinary
    // fact starts the window; later arrivals join it without extending the
    // deadline. The reader's own read edges and the running status edge
    // neither deliver nor arm, so a presented cutoff keeps its self-read
    // route and an executing Member is never interrupted by ordinary work.
    if (cause.kind === 'commit' && !ORDINARY_READ_OPERATION_KINDS.has(cause.operationKind)) {
      this.ordinaryScheduler.arm(key)
    }
  }

  /**
   * One bounded release attempt for the armed ordinary batch, always invoked
   * from a fresh stack. It re-verifies the Member synchronously (exact handle,
   * enabled, accepting Host, no transition, no queued non-Team work); a
   * qualified attempt consumes the batch — facts present or stay owed behind
   * the stop — while an unqualified one waits for the next completed turn.
   */
  private attemptOrdinaryRelease(key: WorkspaceExecutionKey, via: OrdinaryReleaseVia): void {
    const memberId = key.memberId
    const handle = this.executionHandleAt(key)
    const agent = handle?.agent
    const member = agent === undefined ? undefined : this.memberForAgent(agent)
    if (agent === undefined || member === undefined) {
      this.ctx.logger.debug(`agent-team: ordinary release skipped for member '${memberId}' via ${via}: this execution address has no live Agent`)
      return
    }
    const scope = this.memberScope(memberId, agent.id)
    if (member.state !== 'enabled') {
      this.ctx.logger.debug(`agent-team: ordinary release skipped for ${scope} via ${via}: the Member is ${member.state}`)
      return
    }
    if (!this.accepting || this.contextManagement.isTransitioning(key)) {
      this.ctx.logger.debug(`agent-team: ordinary release skipped for ${scope} via ${via}: ${this.accepting ? 'a session transition is in flight' : 'the Host is shutting down'}; the armed batch waits for the next qualified boundary`)
      return
    }
    if (this.notifications.read(key, agent)?.stop !== undefined) {
      // The stopped Member's automatic retry never returns on its own: the
      // debt and the diagnostic stand, and explicit recovery is the way back.
      this.ordinaryScheduler.consume(key)
      this.ctx.logger.debug(`agent-team: ordinary release skipped for ${scope} via ${via}: the automatic notification retry is stopped by an earlier failed delivery; the durable unread facts stay owed for explicit recovery`)
      return
    }
    if ([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => this.isOrdinaryInput(message))) {
      this.ctx.logger.debug(`agent-team: ordinary release skipped for ${scope} via ${via}: new non-Team work is queued and wins; the armed batch waits for the next qualified completion`)
      return
    }
    this.deliverInboxNotice(agent, member, { kind: 'release', via }, false)
    this.ordinaryScheduler.consume(key)
  }

  /**
   * Deliver one lane's plan as its own notice. The two lanes share neither
   * coverage nor pending notice: a timely delivery withdraws only the ordinary
   * notice it supersedes (resetting that lane's coverage, because the facts it
   * answered are no longer presented), and an ordinary delivery never touches a
   * pending timely one — the reader's summons keeps its place in the queue.
   */
  private claimedSameLaneNotice(agent: Agent, lane: NotificationLane, pairs: ReadonlySet<string>): string | undefined {
    if (pairs.size === 0) return undefined
    return this.claimedTeamNotices.get(agent.id)
      ?.find(entry => entry.lane === lane && [...entry.pairs].some(pair => pairs.has(pair)))?.id
  }

  private carriedPairs(key: WorkspaceExecutionKey, agent: Agent, material: LaneMaterial): ReadonlySet<string> {
    const pairs = new Set<string>()
    const surface = visibleTeamSurface(agent)
    const presented = this.notifications.presentedBodies(key, agent)
    for (const laneThread of material.threads) {
      for (const fact of laneThread.facts) {
        if (fact.fact.kind !== 'message') continue
        const pair = renderedBodyKey(fact.fact.message.messageRef, bodyDigestOf(fact.fact.message.body))
        if (presented.has(pair) || isFactOnSurface(surface, fact, laneThread.item.thread.threadRef)) continue
        pairs.add(pair)
      }
    }
    return pairs
  }

  private releaseDeferredLane(sessionId: SessionId, lane: NotificationLane | undefined, via: 'admission' | 'turn-end'): void {
    let released = false
    for (const [slot, deferred] of [...this.deferredLaneDeliveries]) {
      if (deferred.sessionId !== sessionId || (lane !== undefined && deferred.lane !== lane)) continue
      this.deferredLaneDeliveries.delete(slot)
      released = true
    }
    if (!released) return
    // Release fires inside the Session's own publish, so the replan waits for it.
    const agent = [...this.executionOwners.entries()]
      .find(entry => entry.handle.agent.session.id === sessionId)?.handle.agent
    if (agent === undefined) return
    queueMicrotask(() => { this.notifyMember(agent, { kind: 'deferred', via }) })
  }

  private deliverLaneNotice(agent: Agent, member: AgentTeamAgentMember, cause: NotificationCause, lane: NotificationLane,
    material: LaneMaterial, plan: InboxDeliveryPlan, key: WorkspaceExecutionKey, sequenced = false): void {
    const owner = this.notificationOwnerFor(key, agent)
    if (owner === undefined) return
    const scope = this.memberScope(member.memberId, agent.id)
    const causeText = this.notificationCauseText(cause)
    const facts = this.notificationIdentity(material.threads, material.main)
    const inFlight = this.claimedSameLaneNotice(agent, lane, this.carriedPairs(key, agent, material))
    if (inFlight !== undefined) {
      this.deferredLaneDeliveries.set(`${key.memberId}\u0000${key.workspaceId}\u0000${lane}`,
        { sessionId: agent.id, lane, noticeId: inFlight })
      return
    }
    const pending = [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
    if (lane === 'timely') {
      for (const message of pending) {
        if (this.isInboxNotice(message) && this.pendingLaneOf(message) === 'ordinary'
          && this.removeExpectedTeamWake(agent, message)) {
          // The withdrawn notice's facts are no longer presented anywhere, so
          // they are owed again: the next ordinary window re-derives them.
          this.notifications.invalidate(owner, 'ordinary')
        }
      }
    }
    const existingLaneHint = pending.find(message => this.isInboxNotice(message) && this.pendingLaneOf(message) === lane)
    if (existingLaneHint !== undefined) this.removeExpectedTeamWake(agent, existingLaneHint)
    const notice = this.notificationText(agent, material.threads, member.memberId, material.main, plan, '', lane,
      this.notifications.presentedBodies(key, agent))
    const source: NoticeSourceBinding = { lane, batch: deliveryBatchId(plan.delivered), hintCutoff: notice.hintCutoff,
      factRefs: notice.factRefs, omissions: notice.omissions }
    const hint = createUserMessage({
      content: [{ type: 'text', text: notice.text }],
      source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY, teamFacts: teamMessageSurface(notice.text, notice.messages, notice.activities, source) },
    })
    this.trackTeamWake(agent, hint, lane)
    // The queue write is this attempt's stage to spend: a new delivery
    // supersedes the previous failure, and a new failure re-establishes it
    // with its own reason.
    const spent = this.notifications.beginDelivery(owner, lane, plan, notice.undelivered)
    if (spent === undefined) return
    const attempt = spent.attempt
    try {
      // Steer normally claims the nearest step boundary — which would
      // preempt carried input that a swap or crash recovery queued as
      // ordinary next-turn messages. The sequenced mode enqueues the
      // rederived Inbox as its own follow-up turn instead, so the delivery
      // order stays carried input → rederived Inbox.
      const delivery = sequenced
        ? this.admitNewTurn(agent, () => agent.followup(hint), 'Team Inbox notice')
        : this.admitDelivery(agent, () => agent.steer(hint), 'Team Inbox notice')
      if (delivery.kind === 'refused') {
        this.pendingTeamWakes.delete(hint.id)
        spent.fail({ detail: `${delivery.reason}: ${delivery.detail}`, lane, occurredAt: new Date().toISOString() })
        this.ctx.logger.warn(`agent-team: Team Inbox notice delivery refused for ${scope} cause ${causeText} attempt ${attempt} lane '${lane}' (${facts}): ${delivery.reason} — ${delivery.detail}; the operation is committed and stands, and the durable unread facts stay owed for explicit recovery`)
        return
      }
    } catch (error) {
      // A failed delivery drops this lane's coverage through the ticket that
      // spent the attempt, and stops this address's automatic retry: the facts
      // stay owed, the diagnostic stands, and only an explicit recovery —
      // activation, a session transition, or a new generation — re-arms it.
      spent.fail({ detail: failureDetail(error), lane, occurredAt: new Date().toISOString() })
      if (error instanceof AgentTeamInvariantError) throw error
      this.ctx.logger.warn(`agent-team: Team Inbox notice delivery failed for ${scope} cause ${causeText} attempt ${attempt} lane '${lane}' (${facts}): ${failureDetail(error)}; the operation is committed and stands, the failed delivery is not retried automatically, and the durable unread facts stay owed for explicit recovery`)
      return
    }
    this.ctx.logger.info(`agent-team: Team Inbox notice queued for ${scope} cause ${causeText} attempt ${attempt} delivery ${plan.trigger} lane '${lane}' queue '${sequenced ? 'follow-up turn' : 'next step'}' (${facts}): queued for the Member's next step, not yet read by the model`)
    if (lane === 'ordinary') {
      // This wake is the ordinary lane's own: the 60-second cooldown restarts
      // from it, and the armed batch it presented is consumed — the next
      // batch arms from the next first fact.
      this.ordinaryScheduler.noteWake(key, Date.now())
      this.ordinaryScheduler.consume(key)
    }
    // A queued notice is delivery intent, not durability: confirm the Session
    // medium took it on activation and session-transition rederivations. Any
    // outcome that leaves it non-durable — a rejected listener, a flush with no
    // durability participant, or no durability capability at all — stops this
    // Member's automatic retry at the flush stage, because a crash would lose
    // the notice; only an explicit recovery re-arms the path. The verification
    // is a Host-tracked promise: the drain awaits it, its result carries the
    // generation and lifecycle guards, and a newer verification supersedes it.
    // The in-process commit, release and recovery-reissue deliveries keep
    // N07's shape — a failed steer there already stops the retry.
    if (cause.kind !== 'activation' && cause.kind !== 'transition') return
    this.trackRecoveryEffect(member.memberId, this.verifyRecoveryDurability(member, agent, { scope, causeText, attempt, lane, facts }))
  }

  /** Which lane a queued Inbox notice belongs to, from the wake tracked when it was queued. */
  private pendingLaneOf(message: UserMessage): NotificationLane | undefined {
    return this.pendingTeamWakes.get(message.id)?.lane
  }

  /**
   * One line per automatic-recovery state change (classified family, counted occurrence, armed wait, fired wakeup, stand-down, end of tracking),
   * so no stop is silent and the automatic path is explainable without debug output.
   */
  private recoveryScope(key: WorkspaceExecutionKey): string {
    const handle = this.ledger?.getMember(key.memberId)?.handle
    const session = this.executionHandleAt(key)?.agent.session.id
    return `member '${handle ?? key.memberId}' memberId '${key.memberId}' workspace '${key.workspaceId}'${session === undefined ? '' : ` session '${session}'`}`
  }

  private reportRecovery(fact: RecoveryFact): void {
    const scope = this.recoveryScope(fact.key)
    if (fact.kind === 'scheduled') {
      this.ctx.logger.info(`agent-team: automatic recovery scheduled for ${scope} errorKind '${fact.errorKind}' occurrence ${fact.consecutiveFailures}/${fact.maxConsecutiveErrors} wait ${fact.delayMs}ms`)
      return
    }
    if (fact.kind === 'woke') {
      this.ctx.logger.debug(`agent-team: automatic recovery wait elapsed for ${scope} after ${fact.consecutiveFailures} consecutive recoverable error(s): attempting the automatic continuation`)
      return
    }
    if (fact.kind === 'stood-down') {
      this.ctx.logger.warn(`agent-team: automatic recovery stood down for ${scope} after ${fact.consecutiveFailures}/${fact.maxConsecutiveErrors} consecutive '${fact.errorKind}' errors: leaving the Member in error for the operator, with no further automatic wakeup until a clean turn or a manual recovery`)
      return
    }
    this.ctx.logger.info(`agent-team: automatic recovery cleared for ${scope} reason '${fact.reason}' after ${fact.consecutiveFailures} consecutive recoverable error(s) with ${fact.pendingWakes} pending wakeup(s)${fact.stoodDown ? ', stood down' : ''}${fact.detail === undefined ? '' : `: ${fact.detail}`}`)
  }

  private isInboxNotice(message: UserMessage): boolean {
    const source = message.source
    return isAgentTeamSource(source)
      && source.form === 'notice' && source.summary === TEAM_INBOX_NOTICE_SUMMARY
  }

  /** Every Team-authored notice, including the acceptance reminder: a queued one is Host context, not the Member's own unfinished input, so it must not pin the current generation. */
  private isTeamWake(message: UserMessage): boolean {
    return this.isInboxNotice(message) || this.isRecoveryNotice(message) || isAcceptanceNotice(message)
  }

  private trackTeamWake(agent: Agent, message: UserMessage, lane?: NotificationLane): void {
    const member = this.memberForAgent(agent)
    if (member === undefined) return
    this.pendingTeamWakes.set(message.id, { memberId: member.memberId, sessionId: agent.id, ...(lane === undefined ? {} : { lane }) })
  }

  /** Remove a Team notice that Host code is replacing or disposing on purpose; false when it had already been claimed. */
  private removeExpectedTeamWake(agent: Agent, message: UserMessage): boolean {
    this.expectedInboxDiscards.add(message.id)
    if (!agent.inbox.remove(message.id)) {
      this.expectedInboxDiscards.delete(message.id)
      this.pendingTeamWakes.delete(message.id)
      return false
    }
    return true
  }

  private expectPendingTeamWakes(agent: Agent): void {
    for (const pending of [...agent.inbox.nextStep, ...agent.inbox.nextTurn]) {
      if (this.isTeamWake(pending)) this.removeExpectedTeamWake(agent, pending)
    }
  }

  /**
   * Dispose a Member handle after pre-declaring its queued Team wakes: tearing
   * a Session down discards whatever it had queued, which must not be read as a
   * pre-turn cancellation of work the Member never refused.
   */
  private async disposeWithWakeGuard(handle: AgentHandle): Promise<void> {
    const owned = this.executionOwners.forAgent(handle.agent)
    if (owned !== undefined) this.memberAdmission.releaseKey(owned.key)
    this.expectPendingTeamWakes(handle.agent)
    await this.mountMemoryPlugin()
    if (this.memoryHost.runtime() !== undefined) {
      const retiring = handle.agent
      await this.memoryHost.release(retiring).catch(error => {
        this.ctx.logger.warn(`agent-team: private memory did not drain for ${retiring.id}: ${(error as Error).message}`)
      })
    }
    return handle.dispose()
  }

  private isRecoveryNotice(message: UserMessage): boolean {
    const source = message.source
    return isAgentTeamSource(source)
      && source.form === 'notice' && source.summary === TEAM_RECOVERY_NOTICE_SUMMARY
  }

  private notificationText(agent: Agent, notifications: readonly LaneThreadMaterial[], readerId?: AgentTeamMemberId, main: ReturnType<AgentTeamLedger['mainNotificationFacts']> = [], deliveryPlan?: InboxDeliveryPlan, prefix = '', lane?: NotificationLane, alreadyPresented: ReadonlySet<string> = EMPTY_BODY_KEYS): { readonly text: string; readonly messages: readonly RenderedTeamMessage[]; readonly activities: readonly ActivityFact[]; readonly renderedThreads: ReadonlySet<AgentTeamThreadRef>; readonly undelivered: readonly AgentTeamThreadRef[]; readonly factRefs: readonly string[]; readonly omissions: readonly string[]; readonly hintCutoff: number } {
    const maxCharacters = 32 * 1024
    // The recovery instruction shares this budget, and footers state what was
    // omitted; hold both back so a full notice still fits 32K of UTF-16.
    const budget = prefix === '' ? maxCharacters : maxCharacters - prefix.length - 2
    const footerReserve = 2 * 1024
    const contentBudget = budget - footerReserve
    const sections: string[] = [TEAM_INBOX_NOTICE_SUMMARY]
    const messages: RenderedTeamMessage[] = []
    const activities: ActivityFact[] = []
    let characterCount = sections[0]!.length
    let detailedFactCount = 0
    let omitted = notifications.length > 8
    const append = (section: string, limit = contentBudget): boolean => {
      if (characterCount + section.length + 2 > limit) {
        omitted = true
        return false
      }
      sections.push(section)
      characterCount += section.length + 2
      return true
    }
    const plan = deliveryPlan ?? (readerId === undefined ? undefined : this.inboxDeliveryPlan(notifications, main))
    const rendered = new Set<AgentTeamThreadRef>()
    // The notice that is being built is delivery intent, not Session output:
    // only facts already on the live surface may be collapsed to an identity.
    const surface = visibleTeamSurface(agent)
    const roleText = { follower: 'follower of this Thread', member: 'Project member named here' } as const
    type NoticeScope = { readonly key: string; readonly header: string; readonly threadRef?: AgentTeamThreadRef }
    type NoticeCandidate = {
      readonly scope: NoticeScope
      readonly priority: number
      readonly order: number
      readonly sequence: number
      readonly detail: boolean
      readonly direct: boolean
      /** The immutable identities this candidate speaks for: one per fact, the whole counted set for an ordinary count line, none for a card. */
      readonly refs: readonly string[]
      readonly text: () => string
      readonly message?: RenderedTeamMessage
      readonly activity?: ActivityFact
    }
    const candidates: NoticeCandidate[] = []
    let order = 0
    let omittedDirectCount = 0
    const omittedDirectRoutes = new Set<string>()
    const scopeRoute = (scope: NoticeScope): string => scope.threadRef === undefined ? `Main stream ${scope.key}` : `Thread ${scope.threadRef}`
    for (const { item, facts, reminders } of notifications) {
      const scoped = plan?.threads.find(thread => thread.threadRef === item.thread.threadRef)
      const scopeText = item.task === undefined ? `Thread ${item.thread.threadRef}` : `Task ${item.task.taskRef} (Thread ${item.thread.threadRef})`
      // The role states why this Thread is in scope at all; with one delivery
      // class it no longer says anything about how fast the notice arrived.
      const deliveryText = scoped === undefined ? [] : [`Your role: ${roleText[scoped.role]}`]
      const scope: NoticeScope = { key: item.thread.threadRef, threadRef: item.thread.threadRef,
        header: [`Workspace: ${item.workspaceId}`, `Project: ${item.projectRef}`, `Scope: ${scopeText}`, ...deliveryText,
          `Read: team_thread read with workspace ${item.workspaceId} and threadRef ${item.thread.threadRef}`].join('\n') }
      for (const reminder of reminders) {
        const detail = reminder.kind === 'review-backlog'
          ? 'Team Task reminder\nThis Task has been waiting for acceptance for at least 30 minutes. Review the work and accept it, or record what still needs to change.'
          : 'Team Task reminder\nThis Task has stalled: its public Thread has had no progress for 24 hours, or an active Claim owner has been idle for more than 24 hours. Check the current state and move it forward.'
        candidates.push({ scope, priority: 2, order: order++, sequence: reminder.sequence, detail: true, direct: true,
          refs: [`reminder:${reminder.taskRef}:${reminder.kind}:${reminder.baselineSequence}`],
          text: () => `${detail}\nOccurred at: ${formatTeamTimestamp(reminder.occurredAt)}\nTask: ${reminder.taskRef}\nThread: ${item.thread.threadRef}` })
      }
      for (const entry of facts) {
        const { fact, direct } = entry
        if (direct && fact.kind === 'message') {
          // Surface or trusted fold: either way identity only, debt untouched.
          const onSurface = isFactOnSurface(surface, entry, item.thread.threadRef)
          const alreadyShown = alreadyPresented.has(renderedBodyKey(fact.message.messageRef, bodyDigestOf(fact.message.body)))
          const collapsed = onSurface || alreadyShown
          candidates.push({ scope, priority: collapsed ? 1 : 0, order: order++, sequence: fact.sequence, detail: true, direct: true,
            refs: [fact.message.messageRef],
            text: () => {
              const sender = fact.message.sender === AGENT_TEAM_HUMAN_MEMBER_ID
                ? 'human' : this.requireLedger().getMember(fact.message.sender)?.handle ?? fact.message.sender
              const repliesTo = this.repliesToLine(fact.message, item.workspaceId)
              if (collapsed) {
                return ['Direct Team mention — already in current context; still unread', `From: ${sender}`, `Project: ${item.projectRef}`,
                  ...(item.task === undefined ? [] : [`Task: ${item.task.taskRef}`]), `Thread: ${item.thread.threadRef}`,
                  `Message ref: ${fact.message.messageRef}`,
                  ...(repliesTo === undefined ? [] : [repliesTo])].join('\n')
              }
              return ['Direct Team mention', `Occurred at: ${formatTeamTimestamp(fact.occurredAt)}`, `From: ${sender}`, `Project: ${item.projectRef}`,
                ...(item.task === undefined ? [] : [`Task: ${item.task.taskRef}`]),
                `Thread: ${item.thread.threadRef}`, `Message ref: ${fact.message.messageRef}`,
                ...(repliesTo === undefined ? [] : [repliesTo]),
                `Message: ${this.boundedNotificationBody(fact.message.body)}`].join('\n')
            },
            ...(collapsed || fact.message.body.length > NOTIFICATION_BODY_MAX_CHARACTERS ? {} : { message: {
              threadRef: item.thread.threadRef, messageRef: fact.message.messageRef, body: fact.message.body } }) })
        } else if (fact.kind === 'activity') {
          const activity = activityFact(fact.activity)
          const onSurface = isFactOnSurface(surface, entry, item.thread.threadRef)
          candidates.push({ scope, priority: onSurface ? 1 : 0, order: order++, sequence: fact.sequence, detail: true, direct: true,
            refs: [fact.activity.activityRef],
            text: () => {
              if (onSurface) {
                return ['Team Task update', `${activity.activityRef} (Task ${activity.taskRef}, Thread ${activity.threadRef}) — already in current context; still unread`].join('\n')
              }
              const acceptance = this.acceptanceNotification(fact.activity, readerId)
              return ['Team Task update', activityText(activity), `Occurred at: ${formatTeamTimestamp(fact.occurredAt)}`,
                ...(acceptance === undefined ? [] : [acceptance])].join('\n')
            },
            ...(onSurface ? {} : { activity }) })
        }
      }
      const ordinary = facts.filter(entry => entry.fact.kind === 'message' && !entry.direct)
      if (ordinary.length > 0) {
        const count = ordinary.length
        const newestAt = formatTeamTimestamp(ordinary.at(-1)!.fact.occurredAt)
        const route = item.task === undefined
          ? { kind: 'thread' as const, threadRef: item.thread.threadRef }
          : { kind: 'task' as const, taskRef: item.task.taskRef }
        const summary = ordinaryNoticeSummary(route, count, newestAt, route)
        candidates.push({ scope, priority: 3, order: order++, sequence: ordinary.at(-1)!.fact.sequence, detail: false, direct: false,
          refs: ordinary.flatMap(entry => entry.fact.kind === 'message' ? [entry.fact.message.messageRef] : []),
          text: () => summary })
      }
    }
    for (const { project, entries } of main) {
      const owner = readerId !== undefined && this.requireLedger().projectOwnerIds(project.projectRef).includes(readerId)
      const scope: NoticeScope = { key: project.projectRef,
        header: [`Workspace: ${project.workspaceId}`, `Project: ${project.projectRef} — Main stream`, 'Scope: Main stream',
          ...(readerId === undefined ? [] : [`Your role: ${owner ? 'owner of this Project' : 'Project member named here'}`]),
          `Read: team_thread read with workspace ${project.workspaceId} and projectRef ${project.projectRef}`].join('\n') }
      for (const entry of entries) {
        if (entry.kind === 'message' && entry.direct) {
          // The same two proofs as a Thread mention: the pair is address-neutral.
          const alreadyShown = alreadyPresented.has(renderedBodyKey(entry.message.messageRef, bodyDigestOf(entry.message.body)))
          const collapsed = isMainEntryOnSurface(surface, entry, project.projectRef) || alreadyShown
          candidates.push({ scope, priority: collapsed ? 1 : 0, order: order++, sequence: entry.sequence, detail: true, direct: true,
            refs: [entry.message.messageRef],
            text: () => this.mainNotificationDetail(entry, project, collapsed),
            ...(collapsed || entry.message.body.length > NOTIFICATION_BODY_MAX_CHARACTERS ? {} : { message: {
              projectRef: project.projectRef, messageRef: entry.message.messageRef, body: entry.message.body } }) })
        } else if (entry.kind === 'activity' && entry.direct) {
          const onSurface = isMainEntryOnSurface(surface, entry, project.projectRef)
          candidates.push({ scope, priority: onSurface ? 1 : 0, order: order++, sequence: entry.sequence, detail: true, direct: true,
            refs: [entry.activity.activityRef],
            text: () => this.mainNotificationDetail(entry, project, onSurface), ...(onSurface ? {} : { activity: activityFact(entry.activity) }) })
        } else if (entry.kind === 'thread-card') {
          candidates.push({ scope, priority: 3, order: order++, sequence: entry.sequence, detail: true, direct: false,
            refs: [],
            text: () => this.mainNotificationDetail(entry, project) })
        }
      }
      // Ownership changes for another Member are ordinary unread for a follower
      // that does not hold the marker; count them with ordinary Messages so the
      // fact keeps an entry without claiming the reader is the new owner.
      const ordinary = entries.filter(entry => !entry.direct && (entry.kind === 'message' || entry.kind === 'activity'))
      if (ordinary.length > 0) {
        const count = ordinary.length
        const newest = ordinary.at(-1)!
        const newestAt = formatTeamTimestamp(newest.occurredAt)
        const summary = ordinaryNoticeSummary({ kind: 'main' }, count, newestAt, { projectRef: project.projectRef })
        candidates.push({ scope, priority: 3, order: order++, sequence: newest.sequence, detail: false, direct: false,
          refs: ordinary.map(entry => mainEntryRef(entry)).filter(ref => ref !== undefined),
          text: () => summary })
      }
    }
    // Missing direct mentions, replies, and responsibility changes come first
    // across every scope, newest first; facts already on the surface follow as
    // short identities. Ordinary counts and cards wait behind them.
    candidates.sort((left, right) => left.priority - right.priority
      || (left.priority <= 1 ? right.sequence - left.sequence : left.order - right.order))
    const emittedScopes = new Set<string>()
    const factRefs: string[] = []
    const omissions: string[] = []
    let hintCutoff = 0
    for (const candidate of candidates) {
      const scopeFull = candidate.scope.threadRef !== undefined && !rendered.has(candidate.scope.threadRef) && rendered.size >= 8
      if (scopeFull || (candidate.detail && detailedFactCount >= 20)) {
        omitted = true
        for (const ref of candidate.refs) omissions.push(ref)
        if (candidate.direct) {
          omittedDirectCount += 1
          omittedDirectRoutes.add(scopeRoute(candidate.scope))
        }
        continue
      }
      if (!emittedScopes.has(candidate.scope.key)) {
        if (!append(candidate.scope.header)) {
          for (const ref of candidate.refs) omissions.push(ref)
          if (candidate.direct) {
            omittedDirectCount += 1
            omittedDirectRoutes.add(scopeRoute(candidate.scope))
          }
          continue
        }
        emittedScopes.add(candidate.scope.key)
        if (candidate.scope.threadRef !== undefined) rendered.add(candidate.scope.threadRef)
      }
      if (!append(candidate.text())) {
        for (const ref of candidate.refs) omissions.push(ref)
        if (candidate.direct) {
          omittedDirectCount += 1
          omittedDirectRoutes.add(scopeRoute(candidate.scope))
        }
        continue
      }
      if (candidate.detail) detailedFactCount += 1
      for (const ref of candidate.refs) factRefs.push(ref)
      if (candidate.sequence > hintCutoff) hintCutoff = candidate.sequence
      if (candidate.message !== undefined) messages.push(candidate.message)
      if (candidate.activity !== undefined) activities.push(candidate.activity)
    }
    if (omittedDirectCount > 0) {
      const routes = [...omittedDirectRoutes]
      const location = routes.slice(0, 4).join(', ') + (routes.length > 4 ? ` and ${routes.length - 4} other scopes` : '')
      append(`Direct Team signal${omittedDirectCount === 1 ? '' : 's'} not expanded: ${omittedDirectCount} in ${location}. Use team_inbox to find their workspace and Thread/Main address, then team_thread read for the full facts.`, budget)
    }
    if (omitted) append('More unread work remains in team_inbox; the automatic context is bounded.', budget)
    if (notifications.length > 0) append('Use team_thread read with workspace and threadRef for missing context and to acknowledge unread updates. Complete Message facts shown here need not be fetched again just to reconsider a write; complete Activity facts shown here are equally sufficient. Use team_inbox to triage remaining Threads.', budget)
    if (main.length > 0) append('Use team_thread read with the relevant workspace and projectRef for missing Main stream context and to acknowledge updates. Complete facts shown here can support a post, but do not mark them read.', budget)
    // The Threads this notice named nothing of, because the section cap or the
    // character budget dropped them. Their facts were never delivered, so the
    // next plan must keep them out of `covered`.
    const undelivered = notifications.map(({ item }) => item.thread.threadRef).filter(threadRef => !rendered.has(threadRef))
    return { text: sections.join('\n\n'), messages, activities, renderedThreads: rendered, undelivered,
      factRefs: Object.freeze(factRefs), omissions: Object.freeze(omissions), hintCutoff }
  }

  private mainNotificationDetail(entry: AgentTeamMainTimelineEntry, project: AgentTeamProject, onSurface = false): string {
    if (entry.kind === 'activity') {
      const { activity } = entry
      if (onSurface) {
        return ['Team Project ownership changed', `${activity.activityRef} (Project ${project.projectRef}) — already in current context; still unread`].join('\n')
      }
      const text = activity.kind === 'owner-added'
        ? `@human made you an owner of Project ${project.name} (${project.projectRef}). Owners answer for the Project: start its discussions and Tasks and keep its work moving.`
        : `@human removed you as an owner of Project ${project.name} (${project.projectRef}). You can still take part in it.`
      return ['Team Project ownership changed', `Occurred at: ${formatTeamTimestamp(entry.occurredAt)}`, activityText(activityFact(activity)), text].join('\n')
    }
    if (entry.kind === 'thread-card') {
      const { card } = entry
      return ['New discussion Thread in the Main stream', `Occurred at: ${formatTeamTimestamp(entry.occurredAt)}`, `From: ${this.printableSender(card.anchor.sender)}`,
        `Project: ${project.projectRef}`, `Thread: ${card.threadRef}`, `Opening: ${card.anchor.preview}`].join('\n')
    }
    const { message } = entry
    const repliesTo = entry.replyTo === undefined
      ? (message.replyToMessageRef === undefined ? undefined : `Replies to: ${message.replyToMessageRef}`)
      : `Replies to: @${entry.replyTo.sender} — "${entry.replyTo.excerpt}" [${message.replyToMessageRef}]`
    if (onSurface) {
      return ['Direct Main stream mention — already in current context; still unread', `From: ${this.printableSender(message.sender)}`,
        `Project: ${project.projectRef}`, `Message ref: ${message.messageRef}`,
        ...(repliesTo === undefined ? [] : [repliesTo])].join('\n')
    }
    return ['Direct Main stream mention', `Occurred at: ${formatTeamTimestamp(entry.occurredAt)}`, `From: ${this.printableSender(message.sender)}`,
      `Project: ${project.projectRef}`, `Message ref: ${message.messageRef}`, ...(repliesTo === undefined ? [] : [repliesTo]),
      `Message: ${this.boundedNotificationBody(message.body)}`].join('\n')
  }

  private boundedNotificationBody(body: string): string {
    const limit = NOTIFICATION_BODY_MAX_CHARACTERS
    return body.length <= limit ? body : `${body.slice(0, limit)}\n${NOTIFICATION_TRUNCATION_MARKER}`
  }

  private acceptanceNotification(activity: AgentTeamActivity, readerId?: AgentTeamMemberId): string | undefined {
    const actor = activity.actor === AGENT_TEAM_HUMAN_MEMBER_ID
      ? 'human' : this.requireLedger().getMember(activity.actor)?.handle ?? activity.actor
    // An acceptance concludes the reader's own Claims two ways: already finished before the accept (work stands), or still open and completed atomically by it.
    // Both must be said, or the owner keeps working on a done Task or never learns its contribution was accepted.
    if (activity.kind === 'accept' && activity.actor === AGENT_TEAM_HUMAN_MEMBER_ID && readerId !== undefined) {
      const acceptedOwn = (activity.acceptedClaimRefs ?? []).filter(claimRef => this.requireLedger().getClaim(claimRef)?.owner === readerId)
      const completedOwn = (activity.completedClaimRefs ?? []).filter(claimRef => this.requireLedger().getClaim(claimRef)?.owner === readerId)
      // An early-accept-only reader holds no finished Claim; render the completed semantics alone rather than a dangling empty list.
      const finishedOwn = acceptedOwn.filter(claimRef => !completedOwn.includes(claimRef))
      if (completedOwn.length > 0 && finishedOwn.length > 0) {
        return `${actor} accepted Task ${activity.taskRef}. Your Claim ${completedOwn.join(', ')} was completed with the acceptance, and your finished Claim ${finishedOwn.join(', ')} was accepted. No further work is needed.`
      }
      if (completedOwn.length > 0) {
        return `${actor} accepted Task ${activity.taskRef} and your open Claim ${completedOwn.join(', ')} was completed with it. No further work is needed.`
      }
      if (acceptedOwn.length > 0) {
        return `${actor} accepted Task ${activity.taskRef}; your finished Claim ${acceptedOwn.join(', ')} was accepted. No further work is needed.`
      }
    }
    return undefined
  }

  private async disposeMemberSession(memberId: AgentTeamMemberId, member: AgentTeamAgentMember): Promise<void> {
    this.clearMemberRecoveryState(memberId)
    // Every address this Member owns leaves here, not only the origin one: an exit
    // that released a single address would strand the other entry with its Agent live.
    for (const entry of this.executionOwners.entries(memberId)) {
      // Disposal cancels the Member's turn and then waits for the Agent to
      // quiesce, session write path included: that is external execution, not
      // the Member's own turn, so it logs under its own stage.
      await this.waitLogged('wait-external', { label: this.memberLabel(memberId), sessionId: entry.handle.agent.session.id },
        'for the Agent to release its Session write path',
        () => this.disposeWithWakeGuard(entry.handle))
      this.executionOwners.removeExact(entry.key, entry.handle)
    }
    this.executionModels.forgetMember(memberId)
    this.notifications.releaseMember(memberId)
    await this.optionalTools.releaseMember(memberId)
    this.memberRuntime.forgetMember(memberId)
    this.memberIdle.forget(memberId)
  }

  private clearMemberRecoveryState(memberId: AgentTeamMemberId): void {
    this.recovery.stopMember(memberId, 'session-disposed')
    this.diagnostics.clearMember(memberId)
    this.notifications.releaseMember(memberId)
    // The ordinary clock is this Member's delivery-period state too: a
    // Member-global exit clears every address's armed batch with its record.
    this.ordinaryScheduler.forgetMember(memberId)
  }

  /**
   * Wake waiters for one committed or lifecycle change. Undefined broadcasts to everyone; an empty scope list invalidates nobody;
   * otherwise global and matching scoped waiters wake. Presence-only scopes wake only matching presence waiters.
   * Each waiter receives the version of its own scope's domain; nothing here advances the projection version.
   */
  private emitChanged(scopes?: readonly AgentTeamChangeScope[]): void {
    const touchesProjection = scopes === undefined || scopes.some(scope => scope.kind !== 'presence' && scope.kind !== 'tool-catalog')
    const touchesPresence = scopes !== undefined && scopes.some(scope => scope.kind === 'presence')
    const touchesToolCatalog = scopes !== undefined && scopes.some(scope => scope.kind === 'tool-catalog')
    if (!touchesProjection && !touchesPresence && !touchesToolCatalog) return
    if (touchesPresence) this.presenceEpoch += 1
    for (const waiter of this.changeWaiters) {
      const waiterScope = waiter.scope
      if (scopes !== undefined && (waiterScope === undefined ? !touchesProjection : !scopes.some(scope => sameChangeScope(scope, waiterScope)))) continue
      waiter.wake(this.changeVersionOf(waiterScope))
    }
  }

  /**
   * The cursor domain of one scope: presence scopes count process-local edge wakes, every other scope compares against the ledger position of the newest shared-projection commit.
   * Keeping them separate stops a presence edge from invalidating a projection subscriber.
   */
  private changeVersionOf(scope: AgentTeamChangeScope | undefined): number {
    if (scope?.kind === 'presence') return this.presenceEpoch
    if (scope?.kind === 'tool-catalog') return this.toolCatalogEpoch
    return this.ledger?.projectionSequence() ?? 0
  }

  private validateChangeScope(scope: AgentTeamChangeScope | undefined): AgentTeamChangeScope | undefined {
    if (scope === undefined) return undefined
    if (scope.kind === 'tool-catalog') {
      if (Object.keys(scope).length !== 1) throw new Error("change scope of kind 'tool-catalog' accepts no ref or payload")
      return scope
    }
    const ref = scope.kind === 'workspace' || scope.kind === 'presence' ? scope.workspaceId : scope.kind === 'project' ? scope.projectRef : scope.threadRef
    if (typeof ref !== 'string' || ref.length === 0) throw new Error(`change scope of kind '${scope.kind}' requires a non-empty ref`)
    return scope
  }

  private invalidateToolCatalog(): void {
    if (!this.accepting) return
    this.toolCatalogEpoch += 1
    this.emitChanged([{ kind: 'tool-catalog' }])
  }

  private toolCatalogFingerprint(): string {
    const rows: string[] = []
    for (const { name } of this.ctx.tools.schemas()) {
      const definition = this.ctx.tools.get(name)
      if (definition === undefined) continue
      let id = this.toolCatalogDefinitionIds.get(definition)
      if (id === undefined) {
        id = ++this.nextToolCatalogDefinitionId
        this.toolCatalogDefinitionIds.set(definition, id)
      }
      rows.push(`${name}:${id}`)
    }
    return rows.sort().join('|')
  }

  /** Serialize one Member's lifecycle operations in submission order; a long wait inside one holds only this chain. */
  private enqueueLifecycle<T>(memberId: AgentTeamMemberId, operation: () => Promise<T>): Promise<T> {
    return this.chainLifecycle(this.memberLifecycleTails, this.enteredMemberChains, memberId, operation)
  }

  /** Serialize lifecycle operations against a Member id that does not exist until the commit answers: concurrent duplicates of one add request. */
  private enqueueAddition<T>(requestId: AgentTeamRequestId, operation: () => Promise<T>): Promise<T> {
    return this.chainLifecycle(this.additionLifecycleTails, this.enteredAdditionChains, requestId, operation)
  }

  private chainLifecycle<K extends string, T>(tails: Map<K, Promise<void>>, entered: AsyncLocalStorage<ReadonlySet<K>>, key: K, operation: () => Promise<T>): Promise<T> {
    this.requireAccepting()
    if (entered.getStore()?.has(key) === true) return operation()
    const previous = tails.get(key) ?? Promise.resolve()
    const result = previous.then(() => entered.run(new Set([...entered.getStore() ?? [], key]), operation))
    const tail = result.then(() => {}, () => {})
    tails.set(key, tail)
    // Prune settled chains so a removed Member leaves nothing behind; a newer
    // chain on the same key keeps its own entry.
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })
    return result
  }
}

export function lastActivityTime(events: readonly SessionEvent[]): number | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const time = events[index]?.time
    if (typeof time === 'number' && Number.isFinite(time)) return time
  }
  return null
}

export function logEventsOf(agent: Agent): readonly SessionEvent[] | undefined {
  try {
    return agent.session.ownEvents()
  } catch {
    return undefined
  }
}

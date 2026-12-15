import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { Branded, BrandedNumber } from '@deepseek-ai/dsh-brand'
import type { AgentTeamSavedToolSelection } from './tool-catalog-contract.ts'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'

/** Stable identifier of one Agent Team operation. */
export type AgentTeamOperationId = Branded<'AgentTeamOperationId'>

/** Caller-supplied idempotency identifier for one business operation. */
export type AgentTeamRequestId = Branded<'AgentTeamRequestId'>

/** Monotonic per-Member version of the durable model target; 0 means no target has been accepted yet. */
export type AgentTeamTargetVersion = BrandedNumber<'AgentTeamTargetVersion'>

/** Stable durable reference to one accepted Member model target; replaying the ledger re-derives the same ref. */
export type AgentTeamReceiptRef = Branded<'AgentTeamReceiptRef'>

/** Version of one Member's saved optional-tool selection. */
export type AgentTeamToolSelectionVersion = BrandedNumber<'AgentTeamToolSelectionVersion'>

/** Durable reference to one explicitly accepted optional-tool grant. */
export type AgentTeamToolGrantRef = Branded<'AgentTeamToolGrantRef'>

/** Process-local selection credential for an exact current global definition. */
export type AgentTeamToolSelectionToken = Branded<'AgentTeamToolSelectionToken'>

/** Human-accepted tool identity; availability and runtime bindings are derived separately. */
export interface AgentTeamToolGrant {
  readonly grantRef: AgentTeamToolGrantRef
  readonly name: string
  readonly declarationDigest: string
}

/** Saved optional-tool grants, independent of the baseline capability allow-list. */
export interface AgentTeamToolSelection {
  readonly version: AgentTeamToolSelectionVersion
  readonly grants: readonly AgentTeamToolGrant[]
}

export type AgentTeamManagementGrantRef = Branded<'AgentTeamManagementGrantRef'>

export type AgentTeamManagementField = 'model' | 'reasoningEffort'

export interface AgentTeamManagementGrant {
  readonly grantRef: AgentTeamManagementGrantRef
  readonly managerId: AgentTeamMemberId
  readonly updateTargets: readonly AgentTeamMemberId[]
  readonly updateFields: readonly AgentTeamManagementField[]
}

export type AgentTeamManagedModelPatch =
  | { readonly kind: 'clear' }
  | {
      readonly kind: 'patch'
      readonly provider?: string | undefined
      readonly model?: string | undefined
      readonly reasoningEffort?: ReasoningEffortId | undefined
    }

export interface AgentTeamManagedModelUpdateIntent {
  readonly expectedTargetVersion: AgentTeamTargetVersion
  readonly patch: AgentTeamManagedModelPatch
}

/** Stable identifier of one uploaded composer attachment (cache, not archive). */
export type AgentTeamAttachmentId = Branded<'AgentTeamAttachmentId'>

/** Stable identifier of one Team member. */
export type AgentTeamMemberId = Branded<'AgentTeamMemberId'>

/** Stable identifier of one Workspace-scoped Project. */
export type AgentTeamProjectRef = Branded<'AgentTeamProjectRef'>

/** Stable identifier of one immutable Message. */
export type AgentTeamMessageRef = Branded<'AgentTeamMessageRef'>

/** Stable identifier of one Task. */
export type AgentTeamTaskRef = Branded<'AgentTeamTaskRef'>

/** Stable identifier of one Thread. */
export type AgentTeamThreadRef = Branded<'AgentTeamThreadRef'>

/** Stable identifier of one Claim. */
export type AgentTeamClaimRef = Branded<'AgentTeamClaimRef'>

/** Stable identifier of one public Thread Activity. */
export type AgentTeamActivityRef = Branded<'AgentTeamActivityRef'>

/** Opaque, restorable reference to one completed-turn context checkpoint in a Member's private Session lineage. The ref is the selection authority; the name is display only. */
export type AgentTeamContextCheckpointRef = Branded<'AgentTeamContextCheckpointRef'>

/** Snapshot of the Human authority authorized for an operation. */
export interface AgentTeamHumanActor {
  readonly kind: 'human'
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

/** Snapshot of the exact Agent Member authorized by its live Agent binding. */
export interface AgentTeamMemberActor {
  readonly kind: 'member'
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

/** Host-owned effects, never a business actor: Session recycling, rules adoption and private Task reminders. A model cannot choose this authority. */
export interface AgentTeamHostActor {
  readonly kind: 'host'
  readonly handle: 'agent-team'
}

export type AgentTeamActor = AgentTeamHumanActor | AgentTeamMemberActor | AgentTeamHostActor

/** Provider route plus provider-owned model id one Member can be pinned to. */
export interface AgentTeamModelSelection {
  readonly provider: string
  readonly model: string
  /** Adapter-owned reasoning effort, or the model's provider/default behavior when absent. */
  readonly reasoningEffort?: ReasoningEffortId
}

/** The Member model intent a submission carries: a selection, or `null` to clear the dedicated target and inherit the Host default. */
export type AgentTeamMemberModelIntent = AgentTeamModelSelection | null

/** The concrete route a real ordinary request actually used; the shape `lastActual` carries. */
export type AgentTeamMemberModelRoute = AgentTeamModelSelection

/** Durable capability intent of one Member, carried on the Member entity through every lifecycle operation. Names are not validated against known tools at commit time, so a Harness upgrade renaming tools cannot make an old ledger unreplayable; divergence surfaces at activation as runtime-derived warnings, never persisted. */
export interface AgentTeamMemberCapabilities {
  /** Absent = the Member sees all standard tools; present = the activation allow-list (unknown names drop with a warning; the Host always unions the Team tools and `working_directory` over it). */
  readonly tools?: { readonly allow?: readonly string[] } | undefined
  /** Absent = auto-load every skill in the Member's private skills directory; present = only the listed names. */
  readonly skills?: { readonly allow?: readonly string[] } | undefined
}

/** Durable identity and lifecycle intent of one team-managed Agent. Carries no Session field: a Member's Session lives in its execution bindings. */
export interface AgentTeamAgentMember {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly handle: string
  readonly description: string
  readonly presetId: string
  /** Absent inherits the Host default model selection at every activation. */
  readonly model?: AgentTeamModelSelection | undefined
  /** Durable capability intent; see AgentTeamMemberCapabilities. */
  readonly capabilities?: AgentTeamMemberCapabilities | undefined
  /** Explicitly saved optional-tool grants; omission authorizes none. */
  readonly toolSelection?: AgentTeamSavedToolSelection | undefined
  /** Host-internal namespace; never exposed through Client projections. */
  readonly privateMemoryPath: string
  /** Durable lifecycle state. `enabled`/`suspended` are the reversible working pair; `archived` hides the Member everywhere while keeping its Session log and private memory recoverable (no restore entry point yet); `inactive` is irreversible removal with data cleanup. */
  readonly state: 'enabled' | 'suspended' | 'inactive' | 'archived'
}

/** The brand makes a stored snapshot unforgeable by spread: only `storedMember` can mint it. */
declare const storedMemberBrand: unique symbol

/** Storage snapshot: the runtime shape plus the Session field every existing ledger's schema requires. */
export interface StoredAgentTeamMember extends AgentTeamAgentMember {
  readonly sessionId: SessionId
  readonly [storedMemberBrand]: true
}

/** The one write-side boundary: stamp the runtime shape into a storage snapshot. */
export function storedMember(member: AgentTeamAgentMember, sessionId: SessionId): StoredAgentTeamMember {
  // The Session comes from beside the runtime shape, never from inside it; the schema requires a non-empty one.
  // The brand is a phantom type member: the value keeps no symbol key, so stored shapes still round-trip through the schema.
  if (typeof sessionId !== 'string' || sessionId === '') throw new Error('a stored Member snapshot requires its Session')
  return Object.freeze({ ...member, sessionId } as StoredAgentTeamMember)
}

/** The one projection boundary: strip the snapshot to the runtime shape (key removed, not `undefined`). */
export function projectMember(stored: StoredAgentTeamMember): AgentTeamAgentMember {
  const { sessionId: _sessionId, ...member } = stored
  return Object.freeze(member)
}

/** Runtime-derived divergence between a Member's persisted capability intent and the names known at activation. Never persisted; recomputed at every activation. */
export interface AgentTeamCapabilityWarning {
  /** The persisted allow-list entry that resolved to no known capability. */
  readonly name: string
  /** Digest of the names that were known when the entry was dropped. */
  readonly knownNames: readonly string[]
}

/** One Member paired with the Session its live execution runs on, resolved at the activation boundary. Same shape as the storage snapshot minus the brand: a read-side pairing may be built by spreading a runtime Member, which the brand forbids by design. */
export type AgentTeamMemberExecutionView = Omit<StoredAgentTeamMember, typeof storedMemberBrand>

/** Host projection combining durable intent with process-local availability. The optional diagnostic is structured: `class` routes which action helps, `detail` is the human-readable reason, and a refused session carries its artifact location. */
export interface AgentTeamAgentMemberStatus {
  readonly member: AgentTeamAgentMember
  readonly availability: 'active' | 'suspended' | 'inactive' | 'archived' | 'unavailable'
  readonly presence: 'available' | 'working' | 'error' | 'unavailable'
  readonly diagnostic?: AgentTeamMemberDiagnostic
  /** Every blocking reason this Member holds, in the order `diagnostic` names the first of them. */
  readonly diagnostics?: readonly AgentTeamMemberBlocker[]
  /** Activation-scoped capability warnings; empty while capabilities resolve cleanly. */
  readonly capabilityWarnings?: readonly AgentTeamCapabilityWarning[] | undefined
  /** Whether the live runtime reflects the stored configuration: 'applied' after a successful apply, 'pending' while there is no proof (no live handle, deferred edit, failed apply, or no applied record for the address being read). Always present so absence is never mistaken for applied. */
  readonly capabilityState: 'applied' | 'pending'
}

/** Which action actually helps an unavailable or erroring Member; the diagnostic's policy axis. */
export type AgentTeamMemberDiagnosticClass =
  | 'session-refused' // deterministic format refusal of a Session the activation needed
  | 'session-unreadable' // missing, corrupt, io, or unknown Session read failure
  | 'preset-composition' // preset mount/validation failure (often an install/runtime split)
  | 'rollover' // transient context-rollover window
  | 'runtime' // live runtime or compaction failure
  | 'activation' // unclassified activation failure
  | 'capability-apply' // post-commit configuration apply failed at the runtime
  | 'optional-tools-apply' // a saved selection's tool effect failed to converge; the roster projects it with the accepted write's receipt so an operator can retry
  | 'notification-stopped' // the Member's automatic notification retry is stopped pending explicit recovery
  | 'route-admission-paused' // route migration paused this Session's new normal; input stays pending (M05)

/** One Member failure's structured reason; rendered, never persisted. */
export interface AgentTeamMemberDiagnostic {
  readonly class: AgentTeamMemberDiagnosticClass
  readonly detail: string
  /** The stable token this failure reports, when its class has one: the Client maps it to a sentence, never to a phrase. */
  readonly code?: string
  /** The refused artifact's location, when a format refusal reported one. */
  readonly location?: { readonly kind: string; readonly path: string }
  /** The Session the failure is about, when it is about one. */
  readonly sessionId?: SessionId
  /** The bounded source that observed the failure, when one is available. */
  readonly source?: string
  /** When the Host observed the failure, as an ISO timestamp. */
  readonly occurredAt?: string
}

/** One blocking reason on a Member's row; `slot` is the join key the projection and the Client share. */
export interface AgentTeamMemberBlocker extends AgentTeamMemberDiagnostic {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  /** The join key the projection and the Client share: two blockers of one Member never merge into one row. */
  readonly slot: AgentTeamMemberDiagnosticSlot
  /** Whether this reason is a stored diagnostic slot or a fact the projection derived from live state. */
  readonly origin: 'slot' | 'projection'
}


export type AgentTeamMemberDiagnosticSlot =
  | 'activation'
  | 'runtime'
  | 'preTurnCancellation'
  | 'capabilityApply'
  | 'routePause'
  | 'compactionBudget'
  | 'orphaned-preset'
  | 'optional-tools-apply'
  | 'notification-stopped'

export interface AgentTeamClientSessionReset {
  readonly sessionId: SessionId
  readonly droppedInputCount: number
  readonly liveBefore: boolean
  readonly switched: boolean
}

/** Browser-safe Member identity with Host-only paths removed. */
export type AgentTeamClientMember = Omit<AgentTeamAgentMember, 'privateMemoryPath'>

export interface AgentTeamClientMemberSession {
  readonly workspaceId: WorkspaceId
  readonly sessionId?: SessionId
  readonly state: 'active' | 'suspended' | 'retired' | 'discarded'
  readonly started: boolean
}

/** Browser-safe lifecycle projection. */
export interface AgentTeamClientExecutionStatus {
  readonly workspaceId: WorkspaceId
  readonly started: boolean
  readonly availability: 'not-started' | 'active' | 'suspended' | 'retired' | 'discarded' | 'unavailable'
  readonly presence: 'available' | 'working' | 'error' | 'unavailable'
  readonly diagnostic?: AgentTeamMemberDiagnostic
  readonly diagnostics?: readonly AgentTeamMemberBlocker[]
  readonly lastReset?: AgentTeamClientSessionReset
  readonly strategy?: 'resume' | 'new-session'
}

export interface AgentTeamClientMemberStatus extends Omit<AgentTeamAgentMemberStatus, 'member'> {
  readonly member: AgentTeamClientMember
  readonly workspaceIds: readonly WorkspaceId[]
  readonly sessions: readonly AgentTeamClientMemberSession[]
  readonly execution?: AgentTeamClientExecutionStatus
}

/** Human roster: omit Workspace to select from the global Member catalog. */
export interface AgentTeamMembersRequest {
  readonly workspaceId?: WorkspaceId
}

/** Look up navigation facts for branded Task refs found in message bodies. */
export interface AgentTeamResolveTaskRefsRequest {
  readonly workspaceId: WorkspaceId
  readonly taskRefs: readonly AgentTeamTaskRef[]
}

/** One resolved Task; refs that do not exist in the workspace are omitted. */
export interface AgentTeamResolvedTaskRef {
  readonly taskRef: AgentTeamTaskRef
  readonly projectRef: AgentTeamProjectRef
  readonly threadRef: AgentTeamThreadRef
  readonly taskNumber: number
}

export interface AgentTeamResolveTaskRefsResult {
  readonly resolved: readonly AgentTeamResolvedTaskRef[]
}

/** Look up navigation facts for branded Thread refs found in message bodies. */
export interface AgentTeamResolveThreadRefsRequest {
  readonly workspaceId: WorkspaceId
  readonly threadRefs: readonly AgentTeamThreadRef[]
}

/** One resolved Thread; refs that do not exist in the workspace are omitted. */
export interface AgentTeamResolvedThreadRef {
  readonly threadRef: AgentTeamThreadRef
  readonly projectRef: AgentTeamProjectRef
  readonly taskRef?: AgentTeamTaskRef
  readonly taskNumber?: number
  /** Opening-line gist distinguishing one Thread chip from another: the first non-empty line, trimmed, bounded as a wire guard — the Client projects it to plain text and caps its own display width. */
  readonly title: string
}

export interface AgentTeamResolveThreadRefsResult {
  readonly resolved: readonly AgentTeamResolvedThreadRef[]
}

/** One Message's answer target, as a reader sees it. */
export interface AgentTeamMessageReplyContext {
  /** Printable author handle of the Message being answered; `human` for the Human. */
  readonly sender: string
  /** Bounded first line of that Message; display only, never the body. */
  readonly excerpt: string
}

/** Read one Message back verbatim, inside the Thread that carries it, or (with `projectRef`) from the Project's Main stream. Exactly one of `threadRef` and `projectRef`. */
export interface AgentTeamReadMessageRequest {
  readonly workspaceId: WorkspaceId
  readonly threadRef?: AgentTeamThreadRef
  readonly projectRef?: AgentTeamProjectRef
  readonly messageRef: AgentTeamMessageRef
}

/** One Message read back in full, body verbatim; the quote a Message renders is not this (see `AgentTeamResolvedMessageRef`). */
export interface AgentTeamReadMessageResult {
  readonly messageRef: AgentTeamMessageRef
  /** Absent for a Main stream Message. */
  readonly threadRef?: AgentTeamThreadRef
  readonly projectRef: AgentTeamProjectRef
  readonly sender: AgentTeamMemberId
  readonly sequence: number
  readonly occurredAt?: string | undefined
  readonly body: string
}

/** Looks up the context of Messages cited by `replyToMessageRef`. A reply stores only its parent's identity; author and excerpt resolve here from the ledger, so the quote cannot disagree with its Message and a parent outside the loaded history window still resolves. */
export interface AgentTeamResolveMessageRefsRequest {
  readonly workspaceId: WorkspaceId
  readonly messageRefs: readonly AgentTeamMessageRef[]
}

/** One resolved Message; refs the workspace cannot resolve are omitted. */
export interface AgentTeamResolvedMessageRef {
  readonly messageRef: AgentTeamMessageRef
  /** Absent for a Main stream Message, which belongs to no Thread. */
  readonly threadRef?: AgentTeamThreadRef
  readonly sender: AgentTeamMemberId
  /** Body gist for the quote block: the first non-empty line, trimmed, bounded as a wire guard — the Client projects it to plain text and caps its own display width. */
  readonly excerpt: string
}

export interface AgentTeamResolveMessageRefsResult {
  readonly resolved: readonly AgentTeamResolvedMessageRef[]
}

export interface AgentTeamOperationBase {
  readonly sequence: number
  readonly operationId: AgentTeamOperationId
  readonly requestId: AgentTeamRequestId
  readonly occurredAt: string
  readonly actor: AgentTeamActor
  readonly previousOperationId: AgentTeamOperationId | null
}

/** One Workspace-scoped collaboration Project. */
export interface AgentTeamProject {
  readonly projectRef: AgentTeamProjectRef
  readonly workspaceId: WorkspaceId
  readonly name: string
  readonly description: string
  readonly createdAtSequence: number
  /** Durable lifecycle state. `archived` hides the Project and its Threads everywhere while keeping all facts recoverable (no restore entry point yet). Older records omit the field; the schema normalizes it to `active` on load. */
  readonly state: 'active' | 'archived'
}

/** One durable Project membership fact derived from the operation ledger. */
export interface AgentTeamProjectMembership {
  readonly projectRef: AgentTeamProjectRef
  readonly memberId: AgentTeamMemberId
}

/** One immutable top-level or reply Message. */
export interface AgentTeamMessageAttachment {
  readonly attachmentId: AgentTeamAttachmentId
  readonly name: string
  readonly byteSize: number
  readonly mediaType: string
}

export interface AgentTeamMessage {
  readonly messageRef: AgentTeamMessageRef
  readonly projectRef: AgentTeamProjectRef
  readonly threadRef: AgentTeamThreadRef
  /** Absent on Messages committed while the Thread had no Task; promotion does not rewrite prior Messages. */
  readonly taskRef?: AgentTeamTaskRef
  readonly sender: AgentTeamMemberId
  readonly body: string
  readonly attachments?: readonly AgentTeamMessageAttachment[] | undefined
  /** The Message this one answers, when written as a reply; absent otherwise (including Messages recorded before replies existed). Only the parent's identity is stored; author and excerpt resolve at read time from the ledger's ref index. */
  readonly replyToMessageRef?: AgentTeamMessageRef
  readonly topLevel: boolean
  readonly sequence: number
  /** Instant of the wrapping ledger operation. */
  readonly occurredAt: string
}

/** Task overlay created by an atomic start or owner promotion. */
export interface AgentTeamTask {
  readonly taskRef: AgentTeamTaskRef
  readonly projectRef: AgentTeamProjectRef
  readonly threadRef: AgentTeamThreadRef
  readonly status: AgentTeamTaskStatus
  readonly resolution: 'open' | 'accepted' | 'closed'
  /** The current Project owner or Human responsible for progress; defaults to Human on records written before accountability. */
  readonly accountable: AgentTeamMemberId
  /** Immutable discussion Threads from which this Task was derived. In-place promotion has none. */
  readonly sourceThreadRefs: readonly AgentTeamThreadRef[]
}

export type AgentTeamTaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done' | 'closed'

export interface AgentTeamTaskGate {
  readonly gateId: string
  readonly label: string
  readonly signedBy?: AgentTeamMemberId | undefined
  readonly signedAt?: string | undefined
  /** A signature the current goal no longer covers: kept for display, never counted as a current signature. */
  readonly recheckOf?: AgentTeamTaskGateRecheck | undefined
}

export interface AgentTeamTaskGateRecheck {
  readonly signedBy: AgentTeamMemberId
  readonly signedAt: string
  readonly version: number
}

export interface AgentTeamTaskAttempt {
  readonly text: string
  readonly author: AgentTeamMemberId
  readonly at: string
}

export interface AgentTeamTaskWhiteboard {
  readonly goal?: { readonly text: string; readonly author: AgentTeamMemberId; readonly at: string } | undefined
  readonly gates: readonly AgentTeamTaskGate[]
  readonly attempts?: readonly AgentTeamTaskAttempt[] | undefined
  /** Whole-board revision: rewriting the goal and gates increments it and turns every signature into `recheckOf`. Absent on boards recorded before versions existed, which read as version 1. */
  readonly version?: number | undefined
}

export type AgentTeamWhiteboardWrite =
  | { readonly kind: 'define'; readonly goal: string; readonly gates: readonly string[] }
  | { readonly kind: 'tick'; readonly gateId: string; readonly checked: boolean; readonly version?: number | undefined }
  | { readonly kind: 'appendAttempt'; readonly text: string }

/** Current projection of one collaboration Thread. */
export interface AgentTeamThread {
  readonly threadRef: AgentTeamThreadRef
  /** Present after atomic Task creation or Human promotion; absent on taskless Threads. */
  readonly taskRef?: AgentTeamTaskRef
  /** Last public Message, Claim, or Task-resolution sequence. */
  readonly revision: number
}

/** A Member's current attention period for one Thread. Absence means not following. Read state is compact: all follower-visible facts from `startSequence` through `readThroughSequence` are acknowledged, except sparse direct markers kept separately. */
export interface AgentTeamThreadAttention {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly startSequence: number
  readonly readThroughSequence: number
  /** What established this period, so a result can say why the reader follows it instead of guessing. */
  readonly source: AgentTeamAttentionSource
}

/** Identity of one Member × Thread attention period. */
export interface AgentTeamThreadAttentionKey {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
}

/**
 * Why one Attention period exists. Four are identity actions that establish a
 * default, one is a version-1 rule that no longer applies, and one is the
 * Member's own choice: the difference matters, because only the last is a
 * subscription the Member picked rather than a responsibility it holds. A
 * reopened Task re-establishes its accountable's Attention, so it is the same
 * source as being named accountable rather than a sixth kind.
 */
export type AgentTeamAttentionSource = 'thread-author' | 'claim' | 'accountable' | 'project-owner' | 'mention' | 'self'

/**
 * A Member's current attention period for one Project's Main stream. It is the
 * Main stream's own row, keyed by Member × Project rather than a Thread ref:
 * the Main stream is a conversation of its own outside every Thread, so giving
 * it a synthetic Thread ref would put it in the Thread indexes. Absence means
 * the Main stream's ordinary updates never reach this Member, whoever it is.
 */
export interface AgentTeamMainAttention {
  readonly memberId: AgentTeamMemberId
  readonly projectRef: AgentTeamProjectRef
  readonly startSequence: number
  readonly readThroughSequence: number
  /** What established this period; the Main stream is only ever granted or chosen. */
  readonly source: AgentTeamAttentionSource
}

/** Identity of one Member × Project Main stream attention period. */
export interface AgentTeamMainAttentionKey {
  readonly memberId: AgentTeamMemberId
  readonly projectRef: AgentTeamProjectRef
}

/** Sparse direct-priority marker for one structured Message mention. */
export interface AgentTeamDirectMarker {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly messageRef: AgentTeamMessageRef
  readonly sequence: number
}

/** Sparse marker retaining a relevant Task or Claim Activity after Attention ends. */
export interface AgentTeamActivityMarker {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly activityRef: AgentTeamActivityRef
  readonly sequence: number
}

/** One immutable Main stream Message: a Project-level conversation entry that belongs to no Thread. Rules version 2 and later only. */
export interface AgentTeamMainMessage {
  readonly messageRef: AgentTeamMessageRef
  readonly projectRef: AgentTeamProjectRef
  readonly scope: 'main'
  readonly sender: AgentTeamMemberId
  readonly body: string
  readonly attachments?: readonly AgentTeamMessageAttachment[] | undefined
  /** The Main stream Message this one answers; a Thread Message is never a valid target. */
  readonly replyToMessageRef?: AgentTeamMessageRef
  readonly sequence: number
  readonly occurredAt: string
}

/** Project-level change shown in the Main stream: a Human grant or withdrawal of Project ownership. Rules version 2 and later only. */
export interface AgentTeamMainActivity {
  readonly activityRef: AgentTeamActivityRef
  readonly projectRef: AgentTeamProjectRef
  readonly kind: 'owner-added' | 'owner-removed'
  /** The Agent Member whose ownership changed. */
  readonly memberId: AgentTeamMemberId
  readonly actor: AgentTeamMemberId
  readonly sequence: number
  readonly occurredAt: string
}

/** Sparse direct marker for one Main stream Message that mentions or answers a Member. Its own shape: the Thread marker requires a `threadRef`. */
export interface AgentTeamMainMessageMarker {
  readonly memberId: AgentTeamMemberId
  readonly projectRef: AgentTeamProjectRef
  readonly messageRef: AgentTeamMessageRef
  readonly sequence: number
}

/** Sparse marker for one Main stream Activity that concerns a Member. */
export interface AgentTeamMainActivityMarker {
  readonly memberId: AgentTeamMemberId
  readonly projectRef: AgentTeamProjectRef
  readonly activityRef: AgentTeamActivityRef
  readonly sequence: number
}

/** Main stream marker: what a non-owner's Main stream unread consists of, and what an owner keeps on top of the ordinary unread. */
export type AgentTeamMainMarker = AgentTeamMainMessageMarker | AgentTeamMainActivityMarker

/** A Host reminder aimed at one Member. It is not a public Thread fact: reading its Task consumes only the recipient's marker. */
export interface AgentTeamReminderMarker {
  readonly memberId: AgentTeamMemberId
  readonly threadRef: AgentTeamThreadRef
  readonly taskRef: AgentTeamTaskRef
  readonly kind: 'review-backlog' | 'stalled'
  readonly baselineSequence: number
  readonly sequence: number
}

/**
 * One recipient-private receipt: the minimal immutable record that a Member was
 * the legitimate subject of a control fact at the moment its operation
 * committed. It is written inside the same operation as the business change and
 * is never reconstructed from later state, so replay re-derives it from the
 * facts that operation itself committed.
 */
export interface AgentTeamControlFact {
  /** The one Member this receipt belongs to. */
  readonly memberId: AgentTeamMemberId
  /** Original Activity identity when the fact has one; otherwise identity is `operationId` alone. */
  readonly activityRef?: AgentTeamActivityRef | undefined
  /** Identity of the operation that committed this fact. */
  readonly operationId: AgentTeamOperationId
  /** Ledger sequence of that operation. */
  readonly sequence: number
  /** Position inside the operation, so one operation's several facts keep their original order. */
  readonly order: number
  readonly occurredAt: string
  /** What changed for this Member. */
  readonly kind: AgentTeamControlKind
  /** Source address a reader needs to route the fact back to its Thread. */
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  /** The Thread this fact belongs to; absent for a fact that lives in the Project's Main stream. */
  readonly threadRef?: AgentTeamThreadRef | undefined
  /** The Task this fact belongs to; absent for a fact that is not about one Task. */
  readonly taskRef?: AgentTeamTaskRef | undefined
  /** This Member's own role in the fact. */
  readonly role: AgentTeamControlRole
  /** Only this Member's affected Claims. */
  readonly claimRefs: readonly AgentTeamClaimRef[]
  /** Transfer endpoints, present on a transfer fact. */
  readonly from?: AgentTeamMemberId | undefined
  readonly to?: AgentTeamMemberId | undefined
}

/** What a control fact records. */
export type AgentTeamControlKind =
  | 'transfer' | 'close' | 'accept' | 'reopen'
  | 'project-archived' | 'workspace-left'
  | 'owner-added' | 'owner-removed'
  | 'member-suspended' | 'member-archived' | 'member-removed'

/** This Member's role in a control fact. */
export type AgentTeamControlRole = 'accountable' | 'previous-accountable' | 'claim-owner' | 'owner' | 'member'

/** Durable changes to private Member inbox state carried by one operation. */
export interface AgentTeamInboxDelta {
  readonly attention: {
    /** New or replacement current Attention records. */
    readonly set: readonly AgentTeamThreadAttention[]
    /** Attention periods ended by this operation. */
    readonly removed: readonly AgentTeamThreadAttentionKey[]
  }
  readonly directMarkers: {
    readonly added: readonly AgentTeamDirectMarker[]
    readonly removed: readonly AgentTeamDirectMarker[]
  }
  readonly activityMarkers: {
    readonly added: readonly AgentTeamActivityMarker[]
    readonly removed: readonly AgentTeamActivityMarker[]
  }
  /** Present only when it changes something, so existing deltas keep their stored shape. */
  readonly reminderMarkers?: {
    readonly added: readonly AgentTeamReminderMarker[]
    readonly removed: readonly AgentTeamReminderMarker[]
  }
  /** Present only when it changes something, so every rules-version-1 delta keeps its stored bytes. */
  readonly mainMarkers?: {
    readonly added: readonly AgentTeamMainMarker[]
    readonly removed: readonly AgentTeamMainMarker[]
  }
  /** Present only when it changes something, so every delta written before Main stream Attention existed keeps its stored bytes. */
  readonly mainAttention?: {
    /** New or replacement current Main stream Attention records. */
    readonly set: readonly AgentTeamMainAttention[]
    /** Main stream Attention periods ended by this operation. */
    readonly removed: readonly AgentTeamMainAttentionKey[]
  }
  /** Present only when it changes something, so every delta written before control receipts existed keeps its stored bytes. */
  readonly control?: {
    readonly added: readonly AgentTeamControlFact[]
    readonly removed: readonly AgentTeamControlFact[]
  }
}

/** One Direction Claim retained as Task progress history. */
export interface AgentTeamClaim {
  readonly claimRef: AgentTeamClaimRef
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly owner: AgentTeamMemberId
  readonly direction: string
  readonly normalizedDirection: string
  readonly state: 'active' | 'done' | 'released'
}

interface AgentTeamActivityBase {
  readonly activityRef: AgentTeamActivityRef
  readonly taskRef: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly actor: AgentTeamMemberId
  readonly sequence: number
}

export interface AgentTeamClaimActivity extends AgentTeamActivityBase {
  readonly kind: 'claim' | 'done' | 'release'
  readonly claimRef: AgentTeamClaimRef
}

export interface AgentTeamTaskActivity extends AgentTeamActivityBase {
  readonly kind: 'promote' | 'accept' | 'close' | 'reopen' | 'transfer'
  readonly from?: AgentTeamMemberId
  readonly to?: AgentTeamMemberId
  /** Claims atomically released by close; absent for other Task transitions. */
  readonly releasedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
  /** Active claims the Human acceptance completed alongside the Task; absent when none were active. */
  readonly completedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
  /** Every done Claim at acceptance time, including pre-finished ones: the durable discriminator accept markers deliver from. Always present on new accepts (possibly empty); older records keep completed-only wake semantics. */
  readonly acceptedClaimRefs?: readonly AgentTeamClaimRef[] | undefined
  /** Members whose Task Attention reopened. Always present on new reopens (possibly empty); older records keep their marker-only semantics. */
  readonly refollowedMembers?: readonly AgentTeamMemberId[] | undefined
}

/** One automatic, public release summary caused by a membership lifecycle action. */
export interface AgentTeamClaimsReleasedActivity extends AgentTeamActivityBase {
  readonly kind: 'claims_released'
  readonly claimRefs: readonly AgentTeamClaimRef[]
}

export interface AgentTeamWhiteboardActivity extends AgentTeamActivityBase {
  readonly kind: 'whiteboard'
  readonly version: number
  readonly previousVersion: number
  readonly goalChanged: boolean
  readonly gatesChanged: boolean
}

/** One ordered public Thread Activity. */
export type AgentTeamActivity = AgentTeamClaimActivity | AgentTeamTaskActivity | AgentTeamClaimsReleasedActivity | AgentTeamWhiteboardActivity

/** One public, revisioned fact in a Thread timeline. */
export type AgentTeamThreadFact =
  | {
    readonly kind: 'message'
    readonly sequence: number
    readonly message: AgentTeamMessage
    /** Structured Member refs from the originating send operation; empty when the Message mentions nobody. */
    readonly mentions: readonly AgentTeamMemberId[]
    readonly replyTo?: AgentTeamMessageReplyContext | undefined
    readonly occurredAt: string
  }
  | { readonly kind: 'activity'; readonly sequence: number; readonly activity: AgentTeamActivity
    readonly occurredAt: string }

/** One fact returned by a durable Thread read. */
export interface AgentTeamThreadReadFact {
  readonly fact: AgentTeamThreadFact
  /** This fact was part of the unread batch advanced by this read. */
  readonly unread: boolean
  /** This fact carries one of the recipient's structured direct mentions. */
  readonly direct: boolean
}

/** Stored form of a Message inside durable operations; pre-occurredAt ledgers omit it and normalize on load. */
export type AgentTeamStoredMessage = Omit<AgentTeamMessage, 'occurredAt'> & { readonly occurredAt?: string | undefined }

/** Stored form of one Thread timeline fact; mirrors AgentTeamThreadFact with stored messages. */
export type AgentTeamStoredThreadFact =
  | { readonly kind: 'message'; readonly sequence: number; readonly message: AgentTeamStoredMessage;
    readonly mentions: readonly AgentTeamMemberId[]
    /** Ledger-operation instant; pre-envelope ledgers omit it and normalize on load. */
    readonly occurredAt?: string | undefined }
  | { readonly kind: 'activity'; readonly sequence: number; readonly activity: AgentTeamActivity
    /** Ledger-operation instant; pre-envelope ledgers omit it and normalize on load. */
    readonly occurredAt?: string | undefined }

/** Stored form of one durable Thread read fact. */
export interface AgentTeamStoredThreadReadFact {
  readonly fact: AgentTeamStoredThreadFact
  readonly unread: boolean
  readonly direct: boolean
}


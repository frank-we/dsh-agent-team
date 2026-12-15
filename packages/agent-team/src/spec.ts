import { z } from 'zod'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { AgentTeamManagementGrantRef, AgentTeamMemberCapabilities, AgentTeamModelSelection, AgentTeamRouteAdmissionPauseStage } from './types.ts'
import type { AgentTeamProfileId, AgentTeamProfileRevisionId } from './types/profile.ts'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import type { SessionId, SessionLogOffset, SessionSeq } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type {
  AgentTeamActivityRef,
  AgentTeamAttachmentId,
  AgentTeamProjectRef,
  AgentTeamClaimRef,
  AgentTeamContextCheckpointRef,
  AgentTeamMemberId,
  AgentTeamMessageRef,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamReceiptRef,
  AgentTeamRequestId,
  AgentTeamRouteAttempt,
  AgentTeamTargetVersion,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
  AgentTeamTaskRef,
  AgentTeamThreadRef,
} from './types.ts'

const operationIdSchema = z.string().regex(/^operation:[^:]+$/).transform(value => value as AgentTeamOperationId)
const requestIdSchema = z.string().min(1).transform(value => value as AgentTeamRequestId)
const receiptRefSchema = z.string().regex(/^receipt:[^:]+$/).transform(value => value as AgentTeamReceiptRef)
const targetVersionSchema = z.number().int().nonnegative().transform(value => value as AgentTeamTargetVersion)
const memberIdSchema = z.string().regex(/^member:[^:]+$/).transform(value => value as AgentTeamMemberId)
const workspaceIdSchema = z.string().min(1).transform(value => value as WorkspaceId)
const sessionIdSchema = z.string().min(1).transform(value => value as SessionId)
const sessionSeqSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(value => value as SessionSeq)
const sessionLogOffsetSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(value => value as SessionLogOffset)
const contextCheckpointRefSchema = z.string().regex(/^(context-checkpoint-[0-9a-f]{64}|team-boundary-[0-9a-f]{64})$/).transform(value => value as AgentTeamContextCheckpointRef)
const projectRefSchema = z.string().regex(/^(project|channel):[^:]+$/).transform(value => value.replace(/^channel:/, 'project:') as AgentTeamProjectRef)
const messageRefSchema = z.string().regex(/^message:[^:]+$/).transform(value => value as AgentTeamMessageRef)
const taskRefSchema = z.string().regex(/^task:[^:]+$/).transform(value => value as AgentTeamTaskRef)
const threadRefSchema = z.string().regex(/^thread:[^:]+$/).transform(value => value as AgentTeamThreadRef)
const claimRefSchema = z.string().regex(/^claim:[^:]+$/).transform(value => value as AgentTeamClaimRef)
const activityRefSchema = z.string().regex(/^activity:[^:]+$/).transform(value => value as AgentTeamActivityRef)
const attachmentIdSchema = z.string().min(1).transform(value => value as AgentTeamAttachmentId)

const actorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('human'), memberId: memberIdSchema, handle: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('member'), memberId: memberIdSchema, handle: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('host'), handle: z.literal('agent-team') }).strict(),
])

const operationBase = {
  sequence: z.number().int().positive(),
  operationId: operationIdSchema,
  requestId: requestIdSchema,
  occurredAt: z.string().datetime(),
  actor: actorSchema,
}

const modelSelectionSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  reasoningEffort: z.string().min(1).transform(value => value as ReasoningEffortId).optional(),
}).strict().transform(({ provider, model, reasoningEffort }): AgentTeamModelSelection => ({
  provider,
  model,
  ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
}))

const routeAdmissionPhaseSchema = z.enum(['first', 'same', 'effort-only', 'migration'])

const routePauseStageSchema = z.enum(['capacity-unknown', 'summary-failed', 'commit-unknown', 'normal-capacity', 'target-changed', 'retired'] satisfies readonly AgentTeamRouteAdmissionPauseStage[])

const routeAttemptSchema = z.object({
  attemptId: z.string().min(1),
  memberId: memberIdSchema,
  sessionId: sessionIdSchema,
  targetVersion: z.number().int().nonnegative(),
  receiptRef: receiptRefSchema.optional(),
  intent: z.union([modelSelectionSchema, z.null()]),
  route: modelSelectionSchema,
  fromRoute: modelSelectionSchema.optional(),
}).strict().transform(({ attemptId, memberId, sessionId, targetVersion, receiptRef, intent, route, fromRoute }): AgentTeamRouteAttempt => ({
  attemptId,
  memberId,
  sessionId,
  targetVersion,
  ...(receiptRef === undefined ? {} : { receiptRef }),
  intent,
  route,
  ...(fromRoute === undefined ? {} : { fromRoute }),
}))

// Allow-list entries are plain strings, never validated against known names here: committing must survive Harness upgrades that rename or remove tools, so divergence is derived at activation (see AgentTeamCapabilityWarning).
const memberCapabilitiesSchema = z.object({
  tools: z.object({ allow: z.array(z.string().min(1)) }).strict().transform(omitUndefined).optional(),
  skills: z.object({ allow: z.array(z.string().min(1)) }).strict().transform(omitUndefined).optional(),
}).strict().transform(({ tools, skills }): AgentTeamMemberCapabilities => ({
  ...(tools === undefined ? {} : { tools }),
  ...(skills === undefined ? {} : { skills }),
}))

// Stable technical identity of one tool source: what a grant can be re-bound
// to across restarts. The `global` entry id may only be minted by the
// registration observer; an unverifiable source stays identity-less legacy.
const toolSourceIdentitySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('baseline'), presetId: z.string().min(1), pluginEntryId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('global'), pluginEntryId: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('pool'), rowId: z.string().min(1) }).strict(),
])
// Display facts a running source proves: at least one present, or the field is
// omitted (renders unknown; never identity or a sufficient recovery proof).
const toolSourceEvidenceSchema = z.union([
  z.object({ pluginName: z.string().min(1), pluginVersion: z.string().min(1).optional() }).strict(),
  z.object({ pluginName: z.string().min(1).optional(), pluginVersion: z.string().min(1) }).strict(),
])

const toolGrantRefSchema = z.string().regex(/^tool-grant:[^:]+$/).transform(value => value as AgentTeamToolGrantRef)
const toolSelectionVersionSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).transform(value => value as AgentTeamToolSelectionVersion)
const managementGrantRefSchema = z.string().min(1).transform(value => value as AgentTeamManagementGrantRef)

const managementGrantSchema = z.object({
  grantRef: managementGrantRefSchema,
  managerId: memberIdSchema,
  updateTargets: z.array(memberIdSchema).min(1),
  updateFields: z.array(z.enum(['model', 'reasoningEffort'])).min(1),
}).strict()

const managedModelPatchSchema = z.union([
  z.object({ kind: z.literal('clear') }).strict(),
  z.object({
    kind: z.literal('patch'),
    provider: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    reasoningEffort: z.string().min(1).transform(value => value as ReasoningEffortId).optional(),
  }).strict(),
])

const toolGrantSchema = z.object({
  grantRef: toolGrantRefSchema,
  name: z.string().min(1),
  declarationDigest: z.string().regex(/^[a-f0-9]{64}$/),
  // Grants decoded from pre-unified ledgers carry no source identity; unified
  // authority grants (below) always require one.
  sourceIdentity: toolSourceIdentitySchema.optional(),
  sourceEvidence: toolSourceEvidenceSchema.optional(),
}).strict()
const unifiedToolGrantSchema = toolGrantSchema.extend({ sourceIdentity: toolSourceIdentitySchema })
const toolSelectionSchema = z.union([
  z.object({
    authority: z.literal('unified'),
    version: toolSelectionVersionSchema,
    grants: z.array(unifiedToolGrantSchema),
    // Adopted pre-unified intent whose source could not be proven: removable,
    // never callable, and never minted after adoption.
    legacyGrants: z.array(toolGrantSchema),
  }).strict(),
  // The pre-unified shape, unchanged: no `authority` key at all.
  z.object({
    version: toolSelectionVersionSchema,
    grants: z.array(toolGrantSchema),
  }).strict(),
])
const toolSubmissionSchema = z.object({
  requestId: requestIdSchema,
  memberId: memberIdSchema,
  expectedSelectionVersion: toolSelectionVersionSchema,
  selected: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('retain'), grantRef: toolGrantRefSchema }).strict(),
    z.object({ kind: z.literal('grant'), token: z.string().min(1).transform(value => value as AgentTeamToolSelectionToken) }).strict(),
  ])),
}).strict()

// The unified submission: one discriminated intent (a plain replace carries no
// catalog revision; only restore-default proves the complete baseline set).
const unifiedToolSubmissionSchema = z.object({
  requestId: requestIdSchema,
  memberId: memberIdSchema,
  expectedSelectionVersion: toolSelectionVersionSchema,
  intent: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('replace'),
      selected: z.array(z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('retain'), grantRef: toolGrantRefSchema }).strict(),
        z.object({ kind: z.literal('grant'), token: z.string().min(1).transform(value => value as AgentTeamToolSelectionToken) }).strict(),
      ])),
    }).strict(),
    z.object({
      kind: z.literal('restore-baseline-defaults'),
      catalogRevision: z.string().min(1).transform(value => value as import('./types/tool-catalog-contract.ts').AgentTeamToolCatalogRevision),
      baselineTokens: z.array(z.string().min(1).transform(value => value as AgentTeamToolSelectionToken)),
    }).strict(),
  ]),
}).strict()

const memberSchema = z.object({
  memberId: memberIdSchema,
  sessionId: sessionIdSchema,
  workspaceId: workspaceIdSchema,
  handle: z.string().min(1),
  description: z.string(),
  presetId: z.string().min(1),
  // Ledgers written before per-Member model selection existed omit the field.
  model: modelSelectionSchema.optional(),
  // Ledgers written before member capabilities existed omit the field.
  capabilities: memberCapabilitiesSchema.optional(),
  toolSelection: toolSelectionSchema.optional(),
  privateMemoryPath: z.string().min(1),
  state: z.union([z.literal('enabled'), z.literal('suspended'), z.literal('inactive'), z.literal('archived')]),
}).strict()

const projectSchema = z.object({
  projectRef: projectRefSchema,
  workspaceId: workspaceIdSchema,
  name: z.string().min(1),
  description: z.string(),
  createdAtSequence: z.number().int().positive(),
  // Ledgers written before Project archival existed omit the field.
  state: z.enum(['active', 'archived']).default('active'),
}).strict()

// Ledgers written before message occurredAt or attachments existed store bare
// messages; the union schema below stamps occurredAt on load and leaves absent
// attachment metadata undefined, so old ledgers replay unchanged.
const attachmentSchema = z.object({
  attachmentId: attachmentIdSchema,
  name: z.string().min(1),
  byteSize: z.number().int().nonnegative(),
  mediaType: z.string().min(1),
}).strict()
function omitUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as T
}

const messageSchema = z.object({
  messageRef: messageRefSchema,
  projectRef: projectRefSchema,
  threadRef: threadRefSchema,
  taskRef: taskRefSchema.optional(),
  sender: memberIdSchema,
  body: z.string().min(1),
  attachments: z.array(attachmentSchema).optional(),
  /**
   * The Message this one answers, when it is a reply.
   *
   * Records are parsed strictly at every open, so a durable field the write path stores but this schema omits makes the whole domain fail to reopen; add durable fields here in the same change.
   */
  replyToMessageRef: messageRefSchema.optional(),
  topLevel: z.boolean(),
  sequence: z.number().int().positive(),
  occurredAt: z.string().datetime().optional(),
}).strict().transform(omitUndefined)

type StoredMessage = z.output<typeof messageSchema>

/** Stamp one bare stored message with the wrapping operation's occurrence instant; complete messages pass through unchanged. */
function stampMessage(occurredAt: string, message: StoredMessage): Omit<StoredMessage, 'occurredAt'> & { occurredAt: string } {
  const { occurredAt: stored } = message
  return stored === undefined ? { ...message, occurredAt } : { ...message, occurredAt: stored }
}

/** Stamp every bare stored message that carries its instant inside the same operation; Thread reads resolve cross-operation instants in the ledger. */
function stampOperationMessages(operation: z.output<typeof storedAgentTeamOperationSchema>): AgentTeamOperation {
  if (operation.kind === 'team/message-sent') {
    return { ...operation, data: { ...operation.data, message: stampMessage(operation.occurredAt, operation.data.message) } } as AgentTeamOperation
  }
  if (operation.kind === 'team/thread-replied') {
    return { ...operation, data: { ...operation.data, message: stampMessage(operation.occurredAt, operation.data.message) } } as AgentTeamOperation
  }
  if (operation.kind === 'team/thread-started') {
    return { ...operation, data: { ...operation.data, anchor: stampMessage(operation.occurredAt, operation.data.anchor) } } as AgentTeamOperation
  }
  return operation as AgentTeamOperation
}

const taskSchema = z.object({
  taskRef: taskRefSchema,
  projectRef: projectRefSchema,
  threadRef: threadRefSchema,
  status: z.union([z.literal('todo'), z.literal('in_progress'), z.literal('in_review'), z.literal('done'), z.literal('closed')]),
  resolution: z.union([z.literal('open'), z.literal('accepted'), z.literal('closed')]),
  // Records written before accountability default to the Human and no source.
  accountable: memberIdSchema.default('member:human' as AgentTeamMemberId),
  sourceThreadRefs: z.array(threadRefSchema).default([]),
}).strict()

const threadSchema = z.object({
  threadRef: threadRefSchema,
  taskRef: taskRefSchema.optional(),
  revision: z.number().int().positive(),
}).strict().transform(omitUndefined)

const gateRecheckSchema = z.object({
  signedBy: memberIdSchema,
  signedAt: z.string(),
  version: z.number().int().positive(),
}).strict()

const taskGateSchema = z.object({
  gateId: z.string().min(1),
  label: z.string().min(1),
  signedBy: memberIdSchema.optional(),
  signedAt: z.string().optional(),
  recheckOf: gateRecheckSchema.optional(),
}).strict().transform(omitUndefined)

const whiteboardAttemptSchema = z.object({
  text: z.string().min(1),
  author: memberIdSchema,
  at: z.string(),
}).strict()

const taskWhiteboardSchema = z.object({
  goal: z.object({ text: z.string().min(1), author: memberIdSchema, at: z.string() }).strict().optional(),
  gates: z.array(taskGateSchema),
  attempts: z.array(whiteboardAttemptSchema).optional(),
  version: z.number().int().positive().optional(),
}).strict().transform(omitUndefined)

const whiteboardWriteSchema = z.union([
  z.object({ kind: z.literal('define'), goal: z.string().min(1), gates: z.array(z.string().min(1)) }).strict(),
  z.object({ kind: z.literal('tick'), gateId: z.string().min(1), checked: z.boolean(), version: z.number().int().positive().optional() }).strict(),
  z.object({ kind: z.literal('appendAttempt'), text: z.string().min(1) }).strict(),
])

const attentionSourceSchema = z.enum(['thread-author', 'claim', 'accountable', 'project-owner', 'mention', 'self'])

const attentionSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  startSequence: z.number().int().positive(),
  readThroughSequence: z.number().int().nonnegative(),
  // Absent on every row written before Attention recorded its source, so those
  // ledgers keep their stored bytes; the ledger supplies the source on load.
  source: attentionSourceSchema.optional(),
}).strict()

const attentionKeySchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
}).strict()

const directMarkerSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  messageRef: messageRefSchema,
  sequence: z.number().int().positive(),
}).strict()

const activityMarkerSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  activityRef: activityRefSchema,
  sequence: z.number().int().positive(),
}).strict()

const reminderMarkerSchema = z.object({
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  taskRef: taskRefSchema,
  kind: z.enum(['review-backlog', 'stalled']),
  baselineSequence: z.number().int().positive(),
  sequence: z.number().int().positive(),
}).strict()

const mainMessageSchema = z.object({
  messageRef: messageRefSchema,
  projectRef: projectRefSchema,
  scope: z.literal('main'),
  sender: memberIdSchema,
  body: z.string().min(1),
  attachments: z.array(attachmentSchema).optional(),
  replyToMessageRef: messageRefSchema.optional(),
  sequence: z.number().int().positive(),
  occurredAt: z.string().datetime(),
}).strict().transform(omitUndefined)

const mainActivitySchema = z.object({
  activityRef: activityRefSchema,
  projectRef: projectRefSchema,
  kind: z.union([z.literal('owner-added'), z.literal('owner-removed')]),
  memberId: memberIdSchema,
  actor: memberIdSchema,
  sequence: z.number().int().positive(),
  occurredAt: z.string().datetime(),
}).strict()

const mainMarkerSchema = z.union([
  z.object({ memberId: memberIdSchema, projectRef: projectRefSchema, messageRef: messageRefSchema, sequence: z.number().int().positive() }).strict(),
  z.object({ memberId: memberIdSchema, projectRef: projectRefSchema, activityRef: activityRefSchema, sequence: z.number().int().positive() }).strict(),
])

const mainAttentionSchema = z.object({
  memberId: memberIdSchema,
  projectRef: projectRefSchema,
  startSequence: z.number().int().positive(),
  readThroughSequence: z.number().int().nonnegative(),
  source: attentionSourceSchema.optional(),
}).strict()

const mainAttentionKeySchema = z.object({
  memberId: memberIdSchema,
  projectRef: projectRefSchema,
}).strict()

const controlFactSchema = z.object({
  memberId: memberIdSchema,
  activityRef: activityRefSchema.optional(),
  operationId: operationIdSchema,
  sequence: z.number().int().positive(),
  order: z.number().int().nonnegative(),
  occurredAt: z.string().datetime(),
  kind: z.enum(['transfer', 'close', 'accept', 'reopen', 'project-archived', 'workspace-left',
    'owner-added', 'owner-removed', 'member-suspended', 'member-archived', 'member-removed']),
  workspaceId: workspaceIdSchema,
  projectRef: projectRefSchema,
  threadRef: threadRefSchema.optional(),
  taskRef: taskRefSchema.optional(),
  role: z.enum(['accountable', 'previous-accountable', 'claim-owner', 'owner', 'member']),
  claimRefs: z.array(claimRefSchema),
  from: memberIdSchema.optional(),
  to: memberIdSchema.optional(),
}).strict()

const inboxDeltaSchema = z.object({
  attention: z.object({
    set: z.array(attentionSchema),
    removed: z.array(attentionKeySchema),
  }).strict(),
  directMarkers: z.object({
    added: z.array(directMarkerSchema),
    removed: z.array(directMarkerSchema),
  }).strict(),
  activityMarkers: z.object({
    added: z.array(activityMarkerSchema),
    removed: z.array(activityMarkerSchema),
  }).strict(),
  reminderMarkers: z.object({
    added: z.array(reminderMarkerSchema),
    removed: z.array(reminderMarkerSchema),
  }).strict().optional(),
  mainMarkers: z.object({
    added: z.array(mainMarkerSchema),
    removed: z.array(mainMarkerSchema),
  }).strict().optional(),
  mainAttention: z.object({
    set: z.array(mainAttentionSchema),
    removed: z.array(mainAttentionKeySchema),
  }).strict().optional(),
  control: z.object({
    added: z.array(controlFactSchema),
    removed: z.array(controlFactSchema),
  }).strict().optional(),
}).strict()

const claimSchema = z.object({
  claimRef: claimRefSchema,
  taskRef: taskRefSchema,
  threadRef: threadRefSchema,
  owner: memberIdSchema,
  direction: z.string().min(1),
  normalizedDirection: z.string().min(1),
  state: z.union([z.literal('active'), z.literal('done'), z.literal('released')]),
}).strict()

const activityBase = {
  activityRef: activityRefSchema,
  taskRef: taskRefSchema,
  threadRef: threadRefSchema,
  actor: memberIdSchema,
  sequence: z.number().int().positive(),
}

const claimActivitySchema = z.object({
  ...activityBase,
  kind: z.union([z.literal('claim'), z.literal('done'), z.literal('release')]),
  claimRef: claimRefSchema,
}).strict()

const taskActivitySchema = z.object({
  ...activityBase,
  kind: z.union([z.literal('promote'), z.literal('accept'), z.literal('close'), z.literal('reopen'), z.literal('transfer')]),
  from: memberIdSchema.optional(),
  to: memberIdSchema.optional(),
  releasedClaimRefs: z.array(claimRefSchema).min(1).optional(),
  completedClaimRefs: z.array(claimRefSchema).min(1).optional(),
  acceptedClaimRefs: z.array(claimRefSchema).optional(),
  refollowedMembers: z.array(memberIdSchema).optional(),
}).strict()

const claimsReleasedActivitySchema = z.object({
  ...activityBase,
  kind: z.literal('claims_released'),
  claimRefs: z.array(claimRefSchema).min(1),
}).strict()

const whiteboardActivitySchema = z.object({
  ...activityBase,
  kind: z.literal('whiteboard'),
  version: z.number().int().positive(),
  previousVersion: z.number().int().nonnegative(),
  goalChanged: z.boolean(),
  gatesChanged: z.boolean(),
}).strict()

const activitySchema = z.discriminatedUnion('kind', [claimActivitySchema, taskActivitySchema, claimsReleasedActivitySchema, whiteboardActivitySchema])

const threadFactSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), sequence: z.number().int().positive(), message: messageSchema,
    mentions: z.array(memberIdSchema), occurredAt: z.string().datetime().optional() }).strict(),
  z.object({ kind: z.literal('activity'), sequence: z.number().int().positive(), activity: activitySchema,
    occurredAt: z.string().datetime().optional() }).strict(),
])

const readFactSchema = z.object({
  fact: threadFactSchema,
  unread: z.boolean(),
  direct: z.boolean(),
}).strict()

const claimOperation = (kind: 'team/claim-created' | 'team/claim-done' | 'team/claim-released') => z.object({
  ...operationBase,
  previousOperationId: operationIdSchema.nullable(),
  kind: z.literal(kind),
  data: z.object({
    workspaceId: workspaceIdSchema,
    baseRevision: z.number().int().positive(),
    activity: claimActivitySchema,
    claim: claimSchema,
    task: taskSchema,
    thread: threadSchema,
    inbox: inboxDeltaSchema,
  }).strict(),
}).strict()

/** Departure facts a releasing operation persists. Every release kind carries this snapshot once here, so a new kind cannot drop or invent a field. */
const releaseSnapshotSchema = {
  claims: z.array(claimSchema),
  activities: z.array(claimsReleasedActivitySchema),
  transfers: z.array(taskActivitySchema).default([]),
  tasks: z.array(taskSchema),
  threads: z.array(threadSchema),
  inbox: inboxDeltaSchema,
}

/** The receipt form every new read writes: the progress it made and the Inbox delta it consumed. */
const threadReadReceiptDataSchema = z.object({
  workspaceId: workspaceIdSchema,
  memberId: memberIdSchema,
  threadRef: threadRefSchema,
  taskRef: taskRefSchema.optional(),
  readThroughSequence: z.number().int().nonnegative(),
  selectedThroughSequence: z.number().int().nonnegative().optional(),
  inbox: inboxDeltaSchema,
}).strict().transform(omitUndefined)

/** Pre-receipt Thread-read snapshot, still accepted so older ledgers open; both shapes are strict, so a record parses as exactly one. */
const threadReadSnapshotDataSchema = z.object({
  workspaceId: workspaceIdSchema,
  memberId: memberIdSchema,
  task: taskSchema.optional(),
  thread: threadSchema,
  claims: z.array(claimSchema),
  anchor: messageSchema,
  anchorMentions: z.array(memberIdSchema),
  facts: z.array(readFactSchema),
  readThroughSequence: z.number().int().nonnegative(),
  remainingUnreadCount: z.number().int().nonnegative(),
  earlierFactCount: z.number().int().nonnegative().optional(),
  attention: attentionSchema.optional(),
  inbox: inboxDeltaSchema,
}).strict().transform(omitUndefined)

const createdBindingSchema = z.object({
  memberId: memberIdSchema,
  workspaceId: workspaceIdSchema,
  currentSessionId: sessionIdSchema,
  generation: z.literal(1),
  state: z.literal('active'),
}).strict()

const bindingGenerationSchema = z.number().int().positive().refine(value => Number.isSafeInteger(value), 'generation must be a safe integer')

const replacedBindingSchema = z.object({
  memberId: memberIdSchema,
  workspaceId: workspaceIdSchema,
  currentSessionId: sessionIdSchema,
  generation: bindingGenerationSchema,
  state: z.literal('active'),
}).strict()

const retiredBindingSchema = replacedBindingSchema.extend({ state: z.literal('retired') })

const replacedBindingDataSchema = z.object({
  binding: replacedBindingSchema,
  previousSessionId: sessionIdSchema,
  previousGeneration: bindingGenerationSchema,
}).strict().refine(data => data.binding.generation === data.previousGeneration + 1, 'replacement must advance the generation by exactly one')

const suspendedBindingDataSchema = z.object({
  binding: replacedBindingSchema.extend({ state: z.literal('suspended') }),
  previousSessionId: sessionIdSchema,
  previousGeneration: bindingGenerationSchema,
}).strict().refine(data => data.binding.currentSessionId === data.previousSessionId && data.binding.generation === data.previousGeneration, 'suspension must keep the Session and generation of the previous Binding')

const resumedBindingDataSchema = z.object({
  binding: replacedBindingSchema.extend({ state: z.literal('active') }),
  previousSessionId: sessionIdSchema,
  previousGeneration: bindingGenerationSchema,
}).strict().refine(data => data.binding.currentSessionId === data.previousSessionId && data.binding.generation === data.previousGeneration, 'resume must keep the Session and generation of the suspended Binding')

const retiredBindingDataSchema = z.object({
  binding: retiredBindingSchema,
  previousSessionId: sessionIdSchema,
  previousGeneration: bindingGenerationSchema,
}).strict().refine(data => data.binding.currentSessionId === data.previousSessionId && data.binding.generation === data.previousGeneration, 'retirement must keep the Session and generation of the previous Binding')

const discardedBindingDataSchema = z.object({
  binding: retiredBindingSchema.extend({ state: z.literal('discarded') }),
  previousSessionId: sessionIdSchema,
  previousGeneration: bindingGenerationSchema,
}).strict().refine(data => data.binding.currentSessionId === data.previousSessionId && data.binding.generation === data.previousGeneration, 'discard must keep the Session and generation of the previous Binding')

const recycledBindingDataSchema = z.object({
  binding: replacedBindingSchema,
  member: memberSchema,
  previousSessionId: sessionIdSchema,
  previousGeneration: bindingGenerationSchema,
  inputFromSeq: sessionLogOffsetSchema.optional(),
}).strict().refine(data => data.binding.generation === data.previousGeneration + 1, 'recycling must advance the generation by exactly one')
  .refine(data => data.binding.currentSessionId !== data.previousSessionId, 'recycling must move the Binding onto a different Session')

const profilePolicyValueSchema = <T extends z.ZodTypeAny>(value: T) => z.union([
  z.object({ kind: z.literal('unset') }).strict(),
  z.object({ kind: z.literal('set'), value }).strict(),
])
const profilePermissionValueSchema = profilePolicyValueSchema(z.enum(['granted', 'revoked']))
const profileModelSchema = z.union([
  z.object({ kind: z.literal('inherit-host-default') }).strict(),
  z.object({ kind: z.literal('pinned'), provider: z.string(), model: z.string(), reasoningEffort: z.string().optional() }).strict(),
])
const profileAllowListSchema = z.union([
  z.object({ kind: z.literal('unrestricted') }).strict(),
  z.object({ kind: z.literal('limited'), allow: z.array(z.string()) }).strict(),
])
const agentProfileConfigSchema = z.object({
  persona: z.string(),
  preset: z.string(),
  model: profileModelSchema,
  skills: profileAllowListSchema,
  tools: profileAllowListSchema,
  permissions: z.object({
    shell: profilePermissionValueSchema,
    fileWrite: profilePermissionValueSchema,
    network: profilePermissionValueSchema,
  }).strict(),
  delegation: profilePolicyValueSchema(z.string()),
  concurrency: z.object({ maxParallelAttempts: profilePolicyValueSchema(z.number()) }).strict(),
  budget: z.object({
    maxTokensPerAttempt: profilePolicyValueSchema(z.number()),
    maxAttemptsPerTask: profilePolicyValueSchema(z.number()),
  }).strict(),
  memoryPolicy: z.object({
    autoPublish: profilePolicyValueSchema(z.boolean()),
    requireConfirmation: profilePolicyValueSchema(z.boolean()),
  }).strict(),
}).strict()
const agentProfileDiffSchema = z.object({
  persona: z.string().optional(),
  preset: z.string().optional(),
  model: profileModelSchema.optional(),
  skills: profileAllowListSchema.optional(),
  tools: profileAllowListSchema.optional(),
  permissions: z.object({
    shell: profilePermissionValueSchema.optional(),
    fileWrite: profilePermissionValueSchema.optional(),
    network: profilePermissionValueSchema.optional(),
  }).strict().optional(),
  delegation: profilePolicyValueSchema(z.string()).optional(),
  concurrency: z.object({ maxParallelAttempts: profilePolicyValueSchema(z.number()).optional() }).strict().optional(),
  budget: z.object({
    maxTokensPerAttempt: profilePolicyValueSchema(z.number()).optional(),
    maxAttemptsPerTask: profilePolicyValueSchema(z.number()).optional(),
  }).strict().optional(),
  memoryPolicy: z.object({
    autoPublish: profilePolicyValueSchema(z.boolean()).optional(),
    requireConfirmation: profilePolicyValueSchema(z.boolean()).optional(),
  }).strict().optional(),
}).strict()
const profileIdSchema = z.string().regex(/^profile:(member:)?[0-9a-f-]{36}$/).transform(value => value as AgentTeamProfileId)
const profileRevisionIdSchema = z.string().regex(/^profile-revision:[^:]+$/).transform(value => value as AgentTeamProfileRevisionId)
const profileOriginSchema = z.union([
  z.object({ kind: z.literal('authored') }).strict(),
  z.object({ kind: z.literal('adopted-legacy'), legacyRevisionId: z.string() }).strict(),
  z.object({
    kind: z.literal('member-local'),
    memberId: memberIdSchema,
    sourceRevisionId: profileRevisionIdSchema,
    diff: agentProfileDiffSchema,
  }).strict(),
])
const agentProfileSchema = z.object({
  profileId: profileIdSchema,
  name: z.string(),
  headRevisionId: profileRevisionIdSchema,
  headVersion: z.number().int().min(1),
  createdAt: z.string(),
  createdBy: z.literal('human'),
}).strict()
const profileRevisionSchema = z.object({
  revisionId: profileRevisionIdSchema,
  profileId: profileIdSchema,
  version: z.number().int().min(1),
  name: z.string(),
  config: agentProfileConfigSchema,
  origin: profileOriginSchema,
  createdAt: z.string(),
  createdBy: z.literal('human'),
}).strict()
const desiredProfileSchema = z.object({
  memberId: memberIdSchema,
  revisionId: profileRevisionIdSchema,
  version: z.number().int().min(1),
  updatedAt: z.string(),
}).strict()
const profileAdoptionSchema = z.object({
  profile: agentProfileSchema,
  revision: profileRevisionSchema,
}).strict()
const initialProfileSchema = z.object({
  profile: agentProfileSchema,
  revision: profileRevisionSchema,
  desired: desiredProfileSchema,
}).strict()
const desiredProfileProjectionSchema = z.object({
  model: z.union([modelSelectionSchema, z.null()]),
  capabilities: memberCapabilitiesSchema.optional(),
  targetVersion: targetVersionSchema,
  receipt: receiptRefSchema.optional(),
  tools: z.union([z.literal('unchanged'), z.literal('held-by-tool-selection')]),
}).strict()

/** Closed Agent Team operation union before occurrence stamping. */
export const checkpointSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('operation'), operationId: operationIdSchema }).strict(),
  z.object({ kind: z.literal('message'), messageRef: z.string().regex(/^message:[^:]+$/) }).strict(),
  z.object({ kind: z.literal('thread'), threadRef: z.string().regex(/^thread:[^:]+$/) }).strict(),
  z.object({ kind: z.literal('file'), path: z.string().min(1) }).strict(),
])

/** The serialized-size ceiling one manifest may reach; a larger one is refused by name, not truncated. */
export const INCLUSION_MANIFEST_MAX_ENTRIES = 32

/** The serialized-size ceiling one manifest's entries may reach; over it the record is refused by name. */
export const INCLUSION_MANIFEST_MAX_CHARS = 16384

export const inclusionEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fact'), checkpointId: z.string().min(1), statement: z.string().trim().min(1) }).strict(),
  z.object({ kind: z.literal('artifact'), artifactId: z.string().min(1), ref: z.string().min(1) }).strict(),
  z.object({ kind: z.literal('policy'), statement: z.string().trim().min(1) }).strict(),
])

export const inclusionManifestSchema = z.object({
  manifestId: z.string().min(1),
  entries: z.array(inclusionEntrySchema).min(1).max(INCLUSION_MANIFEST_MAX_ENTRIES),
}).strict()

export const taskCheckpointSchema = z.object({
  checkpointId: z.string().min(1),
  revision: z.number().int().positive(),
  goal: z.string().min(1),
  acceptanceContract: z.string().min(1),
  facts: z.array(z.object({ statement: z.string().trim().min(1), source: checkpointSourceSchema }).strict()),
  value: z.string().min(1).optional(),
  explicitUnknowns: z.array(z.string().trim().min(1)).optional(),
  nonGoals: z.array(z.string().trim().min(1)).optional(),
}).strict()

export const taskAttemptSchema = z.object({
  attemptId: z.string().min(1),
  checkpointId: z.string().min(1),
  profileRevisionId: z.string().min(1),
  memberId: memberIdSchema,
  kind: z.enum(['implementation', 'repair', 'verification']),
  candidateRevision: z.number().int().positive(),
  inheritedPrefix: z.object({
    fromSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    throughSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  }).strict(),
  status: z.enum(['running', 'completed', 'failed', 'invalidated']),
}).strict()

export const taskArtifactSchema = z.object({
  artifactId: z.string().min(1),
  attemptId: z.string().min(1),
  candidateRevision: z.number().int().positive(),
  kind: z.enum(['code', 'report', 'data', 'diff']),
  ref: z.string().min(1),
}).strict()

export const taskRejectionSchema = z.object({
  candidateRevision: z.number().int().positive(),
  verifierAttemptId: z.string().min(1),
  findings: z.array(z.object({
    findingId: z.string().min(1),
    judgement: z.string().min(1),
    observation: z.string().min(1),
  }).strict()),
}).strict()

const storedAgentTeamOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/agent-profile-created'),
    data: z.object({ profile: agentProfileSchema, revision: profileRevisionSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/agent-profile-revised'),
    data: z.object({ profile: agentProfileSchema, revision: profileRevisionSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-desired-profile-set'),
    data: z.object({
      desired: desiredProfileSchema,
      adoption: profileAdoptionSchema.optional(),
      projection: desiredProfileProjectionSchema.optional(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-profile-adopted'),
    data: z.object({
      profile: agentProfileSchema,
      revision: profileRevisionSchema,
      desired: desiredProfileSchema,
      adoption: profileAdoptionSchema.optional(),
    }).strict(),
  }).strict(),

  z.object({
    ...operationBase,
    previousOperationId: z.null(),
    kind: z.literal('team/initialized'),
    data: z.object({ humanMemberId: memberIdSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-created'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      project: projectSchema,
      memberIds: z.array(memberIdSchema),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-added'),
    data: z.object({
      member: memberSchema,
      projectRefs: z.array(projectRefSchema),
      fork: z.object({ sourceSessionId: sessionIdSchema, throughSeq: z.number().int().nonnegative() }).strict().optional(),
      initialProfile: initialProfileSchema.optional(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-binding-created'),
    data: z.object({ binding: createdBindingSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-binding-replaced'),
    data: replacedBindingDataSchema,
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-reset-intent'),
    data: z.object({
      memberId: memberIdSchema,
      workspaceId: workspaceIdSchema,
      previousSessionId: sessionIdSchema,
      previousGeneration: bindingGenerationSchema,
      successorSessionId: sessionIdSchema,
      droppedInputIds: z.array(z.string().min(1)),
      liveBefore: z.boolean(),
      dropped: z.boolean(),
    }).strict().refine(data => data.successorSessionId !== data.previousSessionId, 'a reset intent names a successor Session other than the one it replaces'),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-binding-retired'),
    data: retiredBindingDataSchema,
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-execution-discarded'),
    data: discardedBindingDataSchema,
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-binding-suspended'),
    data: suspendedBindingDataSchema,
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-binding-resumed'),
    data: resumedBindingDataSchema,
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-binding-recycled'),
    data: recycledBindingDataSchema,
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-suspended'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-resumed'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-archived'),
    data: z.object({
      member: memberSchema,
      ...releaseSnapshotSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-restarted'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-context-cleared'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-renewed'),
    data: z.object({ member: memberSchema, previousSessionId: sessionIdSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-rolled-over'),
    data: z.object({
      member: memberSchema,
      previousSessionId: sessionIdSchema,
      newSessionId: sessionIdSchema,
      sourceSessionId: sessionIdSchema.optional(),
      sourceThroughSeq: sessionSeqSchema.optional(),
      handoffEventSeq: sessionSeqSchema,
      checkpointRef: contextCheckpointRefSchema.optional(),
      trigger: z.enum(['model', 'pressure']),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-session-recycled'),
    data: z.object({
      member: memberSchema,
      previousSessionId: sessionIdSchema,
      newSessionId: sessionIdSchema,
      inputFromSeq: sessionLogOffsetSchema.optional(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/rules-version-adopted'),
    data: z.object({ version: z.number().int().min(2) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-owner-added'),
    data: z.object({ workspaceId: workspaceIdSchema, projectRef: projectRefSchema, memberId: memberIdSchema,
      activity: mainActivitySchema, inbox: inboxDeltaSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-owner-removed'),
    data: z.object({ workspaceId: workspaceIdSchema, projectRef: projectRefSchema, memberId: memberIdSchema,
      activity: mainActivitySchema, inbox: inboxDeltaSchema,
      transfers: z.array(taskActivitySchema).default([]), tasks: z.array(taskSchema).default([]), threads: z.array(threadSchema).default([]) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-updated'),
    data: z.object({ workspaceId: workspaceIdSchema, project: projectSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-updated'),
    data: z.object({ member: memberSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-tool-selection-submitted'),
    data: z.object({ member: memberSchema, submission: toolSubmissionSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-tool-selection-replaced'),
    data: z.object({ member: memberSchema, submission: unifiedToolSubmissionSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-tool-adopted'),
    data: z.object({
      member: memberSchema,
      // The old allow-list the adoption resolved its baseline from: the fence a late old writer fails against.
      allowSnapshot: z.array(z.string().min(1)),
      adoption: z.object({
        requestId: requestIdSchema,
        memberId: memberIdSchema,
        expectedSelectionVersion: toolSelectionVersionSchema,
        allowSnapshot: z.array(z.string().min(1)).optional(),
        baseline: z.union([
          z.object({ outcome: z.literal('complete'), grants: z.array(toolGrantSchema.extend({ sourceIdentity: toolSourceIdentitySchema })) }).strict(),
          z.object({ outcome: z.literal('refused'), reason: z.literal('baseline-unresolved') }).strict(),
        ]),
        grants: z.array(unifiedToolGrantSchema),
        legacyGrants: z.array(toolGrantSchema),
      }).strict(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-model-target-submitted'),
    data: z.object({
      member: memberSchema,
      model: z.union([modelSelectionSchema, z.null()]),
      targetVersion: targetVersionSchema,
      receipt: receiptRefSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-management-granted'),
    data: z.object({ grant: managementGrantSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-management-revoked'),
    data: z.object({ grantRef: managementGrantRefSchema, managerId: memberIdSchema, updateTargets: z.array(memberIdSchema).min(1) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-managed-model-updated'),
    data: z.object({
      member: memberSchema,
      managerId: memberIdSchema,
      grantRefs: z.array(managementGrantRefSchema).min(1),
      intent: z.object({
        expectedTargetVersion: targetVersionSchema,
        patch: managedModelPatchSchema,
      }).strict(),
      targetVersion: targetVersionSchema,
      receipt: receiptRefSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-admission-prepared'),
    data: z.object({
      attempt: routeAttemptSchema,
      workspaceId: workspaceIdSchema,
      phase: routeAdmissionPhaseSchema,
      sessionCutoffSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      turn: z.number().int().nonnegative(),
      step: z.number().int().nonnegative(),
      range: z.object({ startSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), endSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict().optional(),
      pendingMessageIds: z.array(z.string().min(1)),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-admission-stopped'),
    data: z.object({ attempt: routeAttemptSchema, detail: z.string().min(1) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-migration-committed'),
    data: z.object({
      attempt: routeAttemptSchema,
      compactionId: z.string().min(1),
      startSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      endSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      flushParticipated: z.boolean(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-request-associated'),
    data: z.object({
      attempt: routeAttemptSchema,
      settlementType: z.enum(['assistant/message', 'assistant/attempt']),
      settlementSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      headerSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      turn: z.number().int().nonnegative(),
      step: z.number().int().nonnegative(),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-admission-paused'),
    data: z.object({ attempt: routeAttemptSchema, stage: routePauseStageSchema, detail: z.string().min(1), dispatched: z.boolean().optional() }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-admission-cancelled'),
    data: z.object({ attempt: routeAttemptSchema, detail: z.string().min(1) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-admission-recovered'),
    data: z.object({ attempt: routeAttemptSchema, pausedSequence: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), detail: z.string().min(1) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/route-admission-abandoned'),
    data: z.object({ attempt: routeAttemptSchema, detail: z.string().min(1) }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-member-added'),
    data: z.object({ workspaceId: workspaceIdSchema, projectRef: projectRefSchema, memberId: memberIdSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-member-removed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      projectRef: projectRefSchema,
      memberId: memberIdSchema,
      ...releaseSnapshotSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-workspace-joined'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-workspace-left'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      memberId: memberIdSchema,
      ...releaseSnapshotSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/project-archived'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      project: projectSchema,
      ...releaseSnapshotSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/message-sent'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      mentions: z.array(memberIdSchema),
      message: messageSchema,
      task: taskSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-replied'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      mentions: z.array(memberIdSchema),
      message: messageSchema,
      task: taskSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/main-message-posted'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      mentions: z.array(memberIdSchema),
      message: mainMessageSchema,
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/main-stream-read'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      projectRef: projectRefSchema,
      memberId: memberIdSchema,
      readThroughSequence: z.number().int().nonnegative(),
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-started'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      projectRef: projectRefSchema,
      kind: z.union([z.literal('discussion'), z.literal('task')]),
      mentions: z.array(memberIdSchema),
      anchor: messageSchema,
      task: taskSchema.optional(),
      activity: taskActivitySchema.optional(),
      whiteboard: taskWhiteboardSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-promoted'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      activity: taskActivitySchema,
      task: taskSchema,
      whiteboard: taskWhiteboardSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  claimOperation('team/claim-created'),
  claimOperation('team/claim-done'),
  claimOperation('team/claim-released'),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      activity: taskActivitySchema,
      task: taskSchema,
      thread: threadSchema,
      claims: z.array(claimSchema),
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-whiteboard-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      command: whiteboardWriteSchema,
      taskRef: taskRefSchema,
      thread: threadSchema,
      whiteboard: taskWhiteboardSchema,
      activity: whiteboardActivitySchema.optional(),
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-accountable-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      baseRevision: z.number().int().positive(),
      activity: taskActivitySchema,
      task: taskSchema,
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/reminder-raised'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      taskRef: taskRefSchema,
      kind: z.enum(['review-backlog', 'stalled']),
      recipient: memberIdSchema,
      baselineSequence: z.number().int().positive(),
      inbox: inboxDeltaSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-attention-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      action: z.union([z.literal('follow'), z.literal('unfollow')]),
      memberId: memberIdSchema,
      task: taskSchema.optional(),
      thread: threadSchema,
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/main-attention-changed'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      action: z.union([z.literal('follow'), z.literal('unfollow')]),
      memberId: memberIdSchema,
      project: projectSchema,
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/thread-read'),
    data: z.union([threadReadReceiptDataSchema, threadReadSnapshotDataSchema]),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/control-read'),
    data: z.object({
      memberId: memberIdSchema,
      activityRef: activityRefSchema.optional(),
      operationId: operationIdSchema.optional(),
      inbox: inboxDeltaSchema,
    }).strict().transform(omitUndefined),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/member-removed'),
    data: z.object({
      member: memberSchema,
      ...releaseSnapshotSchema,
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/dm-sent'),
    data: z.object({
      workspaceId: workspaceIdSchema,
      senderMemberId: memberIdSchema,
      recipientMemberId: memberIdSchema,
      body: z.string().min(1),
    }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-checkpoint-recorded'),
    data: z.object({ taskRef: taskRefSchema, checkpoint: taskCheckpointSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-attempt-recorded'),
    data: z.object({ taskRef: taskRefSchema, attempt: taskAttemptSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-artifact-recorded'),
    data: z.object({ taskRef: taskRefSchema, artifact: taskArtifactSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-rejection-recorded'),
    data: z.object({ taskRef: taskRefSchema, rejection: taskRejectionSchema }).strict(),
  }).strict(),
  z.object({
    ...operationBase,
    previousOperationId: operationIdSchema.nullable(),
    kind: z.literal('team/task-manifest-recorded'),
    data: z.object({ taskRef: taskRefSchema, manifest: inclusionManifestSchema }).strict(),
  }).strict(),
])

/**
 * Project was called Channel before, and stored bytes are never rewritten, so a record may carry either spelling.
 * Both decode to the Project form. Only the top-level kind and the renamed keys change here (refs normalize in
 * `projectRefSchema`); message bodies pass through, and the Channel refs they cite still resolve.
 */
const channelSpellingKinds: ReadonlyMap<string, string> = new Map([
  ['team/channel-created', 'team/project-created'],
  ['team/channel-updated', 'team/project-updated'],
  ['team/channel-archived', 'team/project-archived'],
  ['team/channel-member-added', 'team/project-member-added'],
  ['team/channel-member-removed', 'team/project-member-removed'],
])
const channelSpellingKeys: ReadonlyMap<string, string> = new Map([
  ['channel', 'project'],
  ['channelRef', 'projectRef'],
  ['channelRefs', 'projectRefs'],
])

function projectSpellingKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(projectSpellingKeys)
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(Object.entries(record).map(([key, entry]) => {
    const renamed = channelSpellingKeys.get(key)
    // An object holding both spellings keeps the Channel key, which the strict schema then rejects.
    return [renamed === undefined || Object.hasOwn(record, renamed) ? key : renamed, projectSpellingKeys(entry)]
  }))
}

function projectSpelling(stored: unknown): unknown {
  const renamed = projectSpellingKeys(stored)
  if (renamed === null || typeof renamed !== 'object' || Array.isArray(renamed)) return renamed
  const { kind } = renamed as { kind?: unknown }
  const projectKind = typeof kind === 'string' ? channelSpellingKinds.get(kind) : undefined
  return projectKind === undefined ? renamed : { ...renamed, kind: projectKind }
}

/** Durable validator for the closed Agent Team operation union; ledgers written before message occurredAt existed normalize on load. */
export const agentTeamOperationSchema: z.ZodType<AgentTeamOperation> = z.preprocess(projectSpelling, storedAgentTeamOperationSchema).transform(stampOperationMessages)

/** Versioned durable declaration. The version moves only when a stored record would mean something different: there is no migration, so a bump breaks every existing ledger. Additive operation kinds stay at v1. */
export const agentTeamDomainSpec = defineDomain({
  name: 'agent_team',
  version: 1,
  tables: {
    operations: domainTable<AgentTeamOperationId, AgentTeamOperation>(agentTeamOperationSchema),
  },
})

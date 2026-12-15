/**
 * Operation protocol coverage — a test contract, never a runtime authority.
 *
 * One row per `AgentTeamOperation['kind']`, closed at compile time by the
 * `Record<...>` annotation below: adding or dropping a kind in the union fails
 * typecheck until this table declares its row. Each row pins the five surfaces
 * that express that kind's protocol:
 *
 * - `stored` round-trips through the durable Zod schema, and is typed against
 *   the union member, so a required field added to the type breaks its fixture;
 * - `retry` drives the kind's real public request path twice: the same request
 *   id must resolve the stored record (running the request comparator and the
 *   committed-result mapper exactly as production does), and a mutated payload
 *   under that id must collide;
 * - `legacy` declares which load stage may rewrite the record (`normalize`
 *   vs prior-projection `repair`), verified behaviorally as rewrite/identity;
 * - `intent` declares the change-scope and Inbox effect, so an intentional
 *   no-op is a stated row rather than an empty-looking omission.
 *
 * Deliberately not covered here: projection apply, change-scope derivation,
 * thread-ref indexing and replay validation keep their own suites. These
 * fixtures are durable *shapes*, never a replayable history — which is why
 * retry coverage injects the stored record under its request id instead of
 * committing it: the idempotent branch reads `byRequest` before any
 * authorization or projection work, so comparator and mapper run against the
 * protocol shape without fabricating a valid ledger history around it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHumanActor, threadReadTargetOf } from '../src/ledger.ts'
import { AGENT_TEAM_HUMAN_MEMBER_ID } from '../src/index.ts'
import type { AgentTeamLedgerResult } from '../src/ledger.ts'
import { agentTeamDomainSpec, agentTeamOperationSchema } from '../src/spec.ts'
import type { StoredAgentTeamMember,
  AgentTeamActivityRef,
  AgentTeamActor,
  AgentTeamAgentMember,
  AgentTeamControlFact,
  AgentTeamProject,
  AgentTeamProjectRef,
  AgentTeamChangeScope,
  AgentTeamClaim,
  AgentTeamHostActor,
  AgentTeamHumanActor,
  AgentTeamInboxDelta,
  AgentTeamMainActivity,
  AgentTeamMemberActor,
  AgentTeamManagementGrantRef,
  AgentTeamMemberId,
  AgentTeamMessageRef,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamOperationReceipt,
  AgentTeamReceiptRef,
  AgentTeamRequestId,
  AgentTeamRouteAttempt,
  AgentTeamTargetVersion,
  AgentTeamTask,
  AgentTeamTaskRef,
  AgentTeamThread,
  AgentTeamThreadReadReceipt,
  AgentTeamThreadRef,
} from '../src/types.ts'
import { storedMember } from '../src/types/entities.ts'
import type {
  AgentTeamAgentProfile,
  AgentTeamAgentProfileConfig,
  AgentTeamMemberDesiredProfile,
  AgentTeamProfileId,
  AgentTeamProfileRevision,
  AgentTeamProfileRevisionId,
} from '../src/types/profile.ts'

type Op<K extends AgentTeamOperation['kind']> = Extract<AgentTeamOperation, { readonly kind: K }>

const alpha = WorkspaceId('workspace:alpha')
const beta = WorkspaceId('workspace:beta')
const gamma = WorkspaceId('workspace:gamma')
const instant = '2026-01-01T00:00:00.000Z'
const human = agentTeamHumanActor()
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const previousOperationId = 'operation:protocol-seed' as AgentTeamOperationId
const memberId = 'member:protocol' as AgentTeamMemberId
const memberHandle = 'protocol-agent'
const memberActor: AgentTeamMemberActor = { kind: 'member', memberId, handle: memberHandle }
const hostActor: AgentTeamHostActor = { kind: 'host', handle: 'agent-team' }
const otherMemberId = 'member:protocol-other' as AgentTeamMemberId

/**
 * Deterministic seed refs: the seeded ledger counts one ref per kind, so the
 * first Project and the first two Threads in the seed take exactly these
 * values, and every fixture below can pin them without knowing random ids.
 * `seedLedger` asserts each one so a seed-order change fails loudly.
 */
const projectRef = 'project:protocol-1' as AgentTeamProjectRef
const humanThread = 'thread:protocol-1' as AgentTeamThreadRef
const memberThread = 'thread:protocol-2' as AgentTeamThreadRef

const emptyInbox: AgentTeamInboxDelta = {
  attention: { set: [], removed: [] },
  directMarkers: { added: [], removed: [] },
  activityMarkers: { added: [], removed: [] },
}
const fixtureMember: StoredAgentTeamMember = storedMember({
  memberId,
  workspaceId: alpha,
  handle: memberHandle,
  description: 'Protocol fixture Agent',
  presetId: 'team-member',
  privateMemoryPath: '/tmp/protocol-member',
  state: 'enabled',
}, SessionId('session:protocol'))
const fixtureProject: AgentTeamProject = {
  projectRef,
  workspaceId: alpha,
  name: 'protocol',
  description: 'Protocol seed Project',
  createdAtSequence: 2,
  state: 'active',
}
const fixtureTask: AgentTeamTask = {
  taskRef: 'task:protocol-fixture' as AgentTeamTaskRef,
  projectRef,
  threadRef: humanThread,
  status: 'in_progress',
  resolution: 'open',
  accountable: AGENT_TEAM_HUMAN_MEMBER_ID,
  sourceThreadRefs: [],
}
const taskfulThread: AgentTeamThread = { threadRef: humanThread, taskRef: fixtureTask.taskRef, revision: 6 }
const plainThread: AgentTeamThread = { threadRef: humanThread, revision: 6 }
const fixtureClaimRef = 'claim:protocol-fixture' as AgentTeamClaim['claimRef']

function opBase<A extends AgentTeamActor>(operationId: string, value: string, sequence: number, actor: A = human as A) {
  return {
    sequence,
    operationId: operationId as AgentTeamOperationId,
    requestId: requestId(value),
    occurredAt: instant,
    actor,
  }
}

const initialized: Op<'team/initialized'> = {
  ...opBase('operation:protocol-01', 'request:protocol-initialized', 1),
  previousOperationId: null,
  kind: 'team/initialized',
  data: { humanMemberId: human.memberId },
}

const projectCreated: Op<'team/project-created'> = {
  ...opBase('operation:protocol-02', 'request:protocol-project-created', 2),
  previousOperationId,
  kind: 'team/project-created',
  data: { workspaceId: alpha, project: fixtureProject, memberIds: [memberId] },
}

const memberAdded: Op<'team/member-added'> = {
  ...opBase('operation:protocol-03', 'request:protocol-member-added', 3),
  previousOperationId,
  kind: 'team/member-added',
  data: { member: fixtureMember, projectRefs: [] },
}

const memberSuspended: Op<'team/member-suspended'> = {
  ...opBase('operation:protocol-04', 'request:protocol-member-suspended', 4),
  previousOperationId,
  kind: 'team/member-suspended',
  data: { member: { ...fixtureMember, state: 'suspended' } },
}

const memberResumed: Op<'team/member-resumed'> = {
  ...opBase('operation:protocol-05', 'request:protocol-member-resumed', 5),
  previousOperationId,
  kind: 'team/member-resumed',
  data: { member: fixtureMember },
}

const memberArchived: Op<'team/member-archived'> = {
  ...opBase('operation:protocol-06', 'request:protocol-member-archived', 6),
  previousOperationId,
  kind: 'team/member-archived',
  data: {
    member: { ...fixtureMember, state: 'archived' },
    claims: [],
    activities: [],
    transfers: [],
    tasks: [],
    threads: [],
    inbox: emptyInbox,
  },
}

const memberSessionRestarted: Op<'team/member-session-restarted'> = {
  ...opBase('operation:protocol-07', 'request:protocol-member-session-restarted', 7),
  previousOperationId,
  kind: 'team/member-session-restarted',
  data: { member: fixtureMember },
}

const memberContextCleared: Op<'team/member-context-cleared'> = {
  ...opBase('operation:protocol-08', 'request:protocol-member-context-cleared', 8),
  previousOperationId,
  kind: 'team/member-context-cleared',
  data: { member: fixtureMember },
}

const memberSessionRenewed: Op<'team/member-session-renewed'> = {
  ...opBase('operation:protocol-09', 'request:protocol-member-session-renewed', 9),
  previousOperationId,
  kind: 'team/member-session-renewed',
  data: { member: { ...fixtureMember, sessionId: SessionId('session:protocol-next') }, previousSessionId: SessionId('session:protocol') },
}

const memberSessionRolledOver: Op<'team/member-session-rolled-over'> = {
  ...opBase('operation:protocol-10', 'request:protocol-member-session-rolled-over', 10, memberActor),
  previousOperationId,
  kind: 'team/member-session-rolled-over',
  data: {
    member: { ...fixtureMember, sessionId: SessionId('session:protocol-next') },
    previousSessionId: SessionId('session:protocol'),
    newSessionId: SessionId('session:protocol-next'),
    handoffEventSeq: SessionSeq(7),
    trigger: 'model',
  },
}

const memberSessionRecycled: Op<'team/member-session-recycled'> = {
  ...opBase('operation:protocol-28', 'request:protocol-member-session-recycled', 28, hostActor),
  previousOperationId,
  kind: 'team/member-session-recycled',
  data: {
    member: { ...fixtureMember, sessionId: SessionId('session:protocol-fresh') },
    previousSessionId: SessionId('session:protocol'),
    newSessionId: SessionId('session:protocol-fresh'),
  },
}

const projectUpdated: Op<'team/project-updated'> = {
  ...opBase('operation:protocol-11', 'request:protocol-project-updated', 11),
  previousOperationId,
  kind: 'team/project-updated',
  data: { workspaceId: alpha, project: fixtureProject },
}

const memberUpdated: Op<'team/member-updated'> = {
  ...opBase('operation:protocol-12', 'request:protocol-member-updated', 12),
  previousOperationId,
  kind: 'team/member-updated',
  data: { member: fixtureMember },
}

const projectMemberAdded: Op<'team/project-member-added'> = {
  ...opBase('operation:protocol-13', 'request:protocol-project-member-added', 13),
  previousOperationId,
  kind: 'team/project-member-added',
  data: { workspaceId: alpha, projectRef, memberId },
}

const projectMemberRemoved: Op<'team/project-member-removed'> = {
  ...opBase('operation:protocol-14', 'request:protocol-project-member-removed', 14),
  previousOperationId,
  kind: 'team/project-member-removed',
  data: {
    workspaceId: alpha,
    projectRef,
    memberId,
    claims: [],
    activities: [],
    transfers: [],
    tasks: [],
    threads: [],
    inbox: emptyInbox,
  },
}

const memberWorkspaceJoined: Op<'team/member-workspace-joined'> = {
  ...opBase('operation:protocol-15', 'request:protocol-member-workspace-joined', 15),
  previousOperationId,
  kind: 'team/member-workspace-joined',
  data: { workspaceId: beta, memberId },
}

const memberBindingCreated: Op<'team/member-binding-created'> = {
  ...opBase('operation:protocol-binding', 'request:protocol-member-binding-created', 46, hostActor),
  previousOperationId,
  kind: 'team/member-binding-created',
  data: { binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding' as SessionId, generation: 1, state: 'active' } },
}

const memberBindingReplaced: Op<'team/member-binding-replaced'> = {
  ...opBase('operation:protocol-binding-replaced', 'request:protocol-member-binding-replaced', 47, hostActor),
  previousOperationId,
  kind: 'team/member-binding-replaced',
  data: {
    binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding-next' as SessionId, generation: 2, state: 'active' },
    previousSessionId: 'session:protocol-binding' as SessionId,
    previousGeneration: 1,
  },
}

const memberSessionResetIntent: Op<'team/member-session-reset-intent'> = {
  ...opBase('operation:protocol-reset-intent', 'agent-team:session-reset-dropped:request:protocol-member-session-reset-intent', 47, hostActor),
  previousOperationId,
  kind: 'team/member-session-reset-intent',
  data: {
    memberId, workspaceId: alpha,
    previousSessionId: 'session:protocol-binding' as SessionId,
    previousGeneration: 1,
    successorSessionId: 'session:protocol-binding-next' as SessionId,
    droppedInputIds: ['message:protocol-reset-input'],
    liveBefore: true,
    dropped: true,
  },
}

const memberBindingRetired: Op<'team/member-binding-retired'> = {
  ...opBase('operation:protocol-binding-retired', 'request:protocol-member-binding-retired', 48, hostActor),
  previousOperationId,
  kind: 'team/member-binding-retired',
  data: {
    binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding-next' as SessionId, generation: 2, state: 'retired' },
    previousSessionId: 'session:protocol-binding-next' as SessionId,
    previousGeneration: 2,
  },
}

const memberExecutionDiscarded: Op<'team/member-execution-discarded'> = {
  ...opBase('operation:protocol-execution-discarded', 'request:protocol-execution-discarded', 52, hostActor),
  previousOperationId,
  kind: 'team/member-execution-discarded',
  data: {
    binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding-next' as SessionId, generation: 2, state: 'discarded' },
    previousSessionId: 'session:protocol-binding-next' as SessionId,
    previousGeneration: 2,
  },
}

const memberBindingSuspended: Op<'team/member-binding-suspended'> = {
  ...opBase('operation:protocol-binding-suspended', 'request:protocol-member-binding-suspended', 50, hostActor),
  previousOperationId,
  kind: 'team/member-binding-suspended',
  data: {
    binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding-next' as SessionId, generation: 2, state: 'suspended' },
    previousSessionId: 'session:protocol-binding-next' as SessionId,
    previousGeneration: 2,
  },
}

const memberBindingResumed: Op<'team/member-binding-resumed'> = {
  ...opBase('operation:protocol-binding-resumed', 'request:protocol-member-binding-resumed', 51, hostActor),
  previousOperationId,
  kind: 'team/member-binding-resumed',
  data: {
    binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding-next' as SessionId, generation: 2, state: 'active' },
    previousSessionId: 'session:protocol-binding-next' as SessionId,
    previousGeneration: 2,
  },
}

const memberBindingRecycled: Op<'team/member-binding-recycled'> = {
  ...opBase('operation:protocol-binding-recycled', 'request:protocol-member-binding-recycled', 49, hostActor),
  previousOperationId,
  kind: 'team/member-binding-recycled',
  data: {
    binding: { memberId, workspaceId: alpha, currentSessionId: 'session:protocol-binding-successor' as SessionId, generation: 2, state: 'active' },
    member: { ...fixtureMember, sessionId: 'session:protocol-binding-successor' as SessionId },
    previousSessionId: 'session:protocol-binding' as SessionId,
    previousGeneration: 1,
    inputFromSeq: 0 as SessionLogOffset,
  },
}

const taskCheckpointRecorded: Op<'team/task-checkpoint-recorded'> = {
  ...opBase('operation:protocol-checkpoint', 'request:protocol-checkpoint', 90),
  previousOperationId,
  kind: 'team/task-checkpoint-recorded',
  data: {
    taskRef: 'task:protocol-1' as AgentTeamTaskRef,
    checkpoint: {
      checkpointId: 'checkpoint:protocol-1',
      revision: 1,
      goal: 'ship the slice',
      acceptanceContract: 'every fact names its source',
      facts: [{ statement: 'the gate counts whole comment lines only', source: { kind: 'file', path: 'scripts/check-comments.mjs' } }],
    },
  },
}

const taskAttemptRecorded: Op<'team/task-attempt-recorded'> = {
  ...opBase('operation:protocol-attempt', 'request:protocol-attempt', 91),
  previousOperationId,
  kind: 'team/task-attempt-recorded',
  data: {
    taskRef: 'task:protocol-1' as AgentTeamTaskRef,
    attempt: {
      attemptId: 'attempt:protocol-1',
      checkpointId: 'checkpoint:protocol-1',
      profileRevisionId: 'profile-revision:protocol-1',
      memberId,
      kind: 'implementation',
      candidateRevision: 1,
      inheritedPrefix: { fromSeq: 0 as SessionSeq, throughSeq: 4 as SessionSeq },
      status: 'completed',
    },
  },
}

const taskArtifactRecorded: Op<'team/task-artifact-recorded'> = {
  ...opBase('operation:protocol-artifact', 'request:protocol-artifact', 92),
  previousOperationId,
  kind: 'team/task-artifact-recorded',
  data: {
    taskRef: 'task:protocol-1' as AgentTeamTaskRef,
    artifact: { artifactId: 'artifact:protocol-1', attemptId: 'attempt:protocol-1', candidateRevision: 1, kind: 'diff', ref: 'diff:protocol-1' },
  },
}

const taskManifestRecorded: Op<'team/task-manifest-recorded'> = {
  ...opBase('operation:protocol-manifest', 'request:protocol-manifest', 94),
  previousOperationId,
  kind: 'team/task-manifest-recorded',
  data: {
    taskRef: 'task:protocol-1' as AgentTeamTaskRef,
    manifest: {
      manifestId: 'manifest:protocol-1',
      entries: [
        { kind: 'fact', checkpointId: 'checkpoint:protocol-1', statement: 'the Task started from a Thread' },
        { kind: 'artifact', artifactId: 'artifact:protocol-1', ref: 'diff:protocol-1' },
        { kind: 'policy', statement: 'a spawned Member receives material, never instructions' },
      ],
    },
  },
}

const taskRejectionRecorded: Op<'team/task-rejection-recorded'> = {
  ...opBase('operation:protocol-rejection', 'request:protocol-rejection', 93),
  previousOperationId,
  kind: 'team/task-rejection-recorded',
  data: {
    taskRef: 'task:protocol-1' as AgentTeamTaskRef,
    rejection: {
      candidateRevision: 1,
      verifierAttemptId: 'attempt:protocol-verifier',
      findings: [{ findingId: 'finding:protocol-1', judgement: 'facts carry sources', observation: 'the second fact has no source' }],
    },
  },
}

const memberWorkspaceLeft: Op<'team/member-workspace-left'> = {
  ...opBase('operation:protocol-16', 'request:protocol-member-workspace-left', 16),
  previousOperationId,
  kind: 'team/member-workspace-left',
  data: {
    workspaceId: beta,
    memberId,
    claims: [],
    activities: [],
    transfers: [],
    tasks: [],
    threads: [],
    inbox: emptyInbox,
  },
}

const projectArchived: Op<'team/project-archived'> = {
  ...opBase('operation:protocol-17', 'request:protocol-project-archived', 17),
  previousOperationId,
  kind: 'team/project-archived',
  data: {
    workspaceId: alpha,
    project: { ...fixtureProject, state: 'archived' },
    claims: [],
    activities: [],
    transfers: [],
    tasks: [],
    threads: [],
    inbox: emptyInbox,
  },
}

const messageSent: Op<'team/message-sent'> = {
  ...opBase('operation:protocol-18', 'request:protocol-message-sent', 18),
  previousOperationId,
  kind: 'team/message-sent',
  data: {
    workspaceId: alpha,
    mentions: [],
    message: {
      messageRef: 'message:protocol-fixture-1' as AgentTeamMessageRef,
      projectRef,
      threadRef: humanThread,
      sender: human.memberId,
      body: 'protocol fixture message',
      topLevel: true,
      sequence: 4,
      occurredAt: instant,
    },
    thread: plainThread,
    inbox: emptyInbox,
  },
}

const threadReplied: Op<'team/thread-replied'> = {
  ...opBase('operation:protocol-19', 'request:protocol-thread-replied', 19),
  previousOperationId,
  kind: 'team/thread-replied',
  data: {
    workspaceId: alpha,
    baseRevision: 4,
    mentions: [],
    message: {
      messageRef: 'message:protocol-fixture-2' as AgentTeamMessageRef,
      projectRef,
      threadRef: humanThread,
      sender: human.memberId,
      body: 'protocol fixture reply',
      topLevel: false,
      sequence: 5,
      occurredAt: instant,
    },
    thread: { threadRef: humanThread, revision: 5 },
    inbox: emptyInbox,
  },
}

const threadPromoted: Op<'team/thread-promoted'> = {
  ...opBase('operation:protocol-20', 'request:protocol-thread-promoted', 20),
  previousOperationId,
  kind: 'team/thread-promoted',
  data: {
    workspaceId: alpha,
    baseRevision: 4,
    activity: {
      activityRef: 'activity:protocol-promote' as AgentTeamActivityRef,
      kind: 'promote',
      taskRef: fixtureTask.taskRef,
      threadRef: humanThread,
      actor: human.memberId,
      sequence: 20,
    },
    task: fixtureTask,
    thread: taskfulThread,
    inbox: emptyInbox,
  },
}

function claimOperation(
  kind: 'team/claim-created' | 'team/claim-done' | 'team/claim-released',
  operationId: string,
  value: string,
  sequence: number,
  activityKind: 'claim' | 'done' | 'release',
  state: 'active' | 'done' | 'released',
): Op<typeof kind> {
  return {
    ...opBase(operationId, value, sequence, memberActor),
    previousOperationId,
    kind,
    data: {
      workspaceId: alpha,
      baseRevision: 4,
      activity: {
        activityRef: `activity:protocol-claim-${activityKind}` as AgentTeamActivityRef,
        kind: activityKind,
        taskRef: fixtureTask.taskRef,
        threadRef: humanThread,
        actor: memberId,
        sequence,
        claimRef: fixtureClaimRef,
      },
      claim: {
        claimRef: fixtureClaimRef,
        taskRef: fixtureTask.taskRef,
        threadRef: humanThread,
        owner: memberId,
        direction: 'finish the protocol guard',
        normalizedDirection: 'finish the protocol guard',
        state,
      },
      task: fixtureTask,
      thread: taskfulThread,
      inbox: emptyInbox,
    },
  }
}

const claimCreated = claimOperation('team/claim-created', 'operation:protocol-21', 'request:protocol-claim-created', 21, 'claim', 'active')
const claimDone = claimOperation('team/claim-done', 'operation:protocol-22', 'request:protocol-claim-done', 22, 'done', 'done')
const claimReleased = claimOperation('team/claim-released', 'operation:protocol-23', 'request:protocol-claim-released', 23, 'release', 'released')

const taskChanged: Op<'team/task-changed'> = {
  ...opBase('operation:protocol-24', 'request:protocol-task-changed', 24),
  previousOperationId,
  kind: 'team/task-changed',
  data: {
    workspaceId: alpha,
    baseRevision: 4,
    activity: {
      activityRef: 'activity:protocol-task-accept' as AgentTeamActivityRef,
      kind: 'accept',
      taskRef: fixtureTask.taskRef,
      threadRef: humanThread,
      actor: human.memberId,
      sequence: 24,
    },
    task: fixtureTask,
    thread: taskfulThread,
    claims: [],
    inbox: emptyInbox,
  },
}

const taskAccountableChanged: Op<'team/task-accountable-changed'> = {
  ...opBase('operation:protocol-35', 'request:protocol-task-accountable-changed', 35),
  previousOperationId,
  kind: 'team/task-accountable-changed',
  data: {
    workspaceId: alpha,
    baseRevision: 4,
    activity: {
      activityRef: 'activity:protocol-task-transfer' as AgentTeamActivityRef,
      kind: 'transfer', taskRef: fixtureTask.taskRef, threadRef: humanThread, actor: human.memberId,
      from: memberId, to: AGENT_TEAM_HUMAN_MEMBER_ID, sequence: 35,
    },
    task: fixtureTask,
    thread: taskfulThread,
    inbox: emptyInbox,
  },
}

const taskWhiteboardChanged: Op<'team/task-whiteboard-changed'> = {
  ...opBase('operation:protocol-whiteboard', 'request:protocol-whiteboard', 52),
  previousOperationId,
  kind: 'team/task-whiteboard-changed',
  data: {
    workspaceId: alpha,
    baseRevision: taskfulThread.revision,
    command: { kind: 'define', goal: 'Ship the whiteboard', gates: ['the rail shows the goal', 'the acceptor can tick a row'] },
    taskRef: fixtureTask.taskRef,
    thread: { ...taskfulThread, revision: 52 },
    whiteboard: {
      goal: { text: 'Ship the whiteboard', author: AGENT_TEAM_HUMAN_MEMBER_ID, at: instant },
      gates: [{ gateId: 'gate-1', label: 'the rail shows the goal' }, { gateId: 'gate-2', label: 'the acceptor can tick a row' }],
    },
    inbox: emptyInbox,
  },
}

const threadAttentionChanged: Op<'team/thread-attention-changed'> = {
  ...opBase('operation:protocol-25', 'request:protocol-thread-attention-changed', 25),
  previousOperationId,
  kind: 'team/thread-attention-changed',
  data: { workspaceId: alpha, action: 'follow', memberId: human.memberId, thread: plainThread, inbox: emptyInbox },
}

const mainAttentionChanged: Op<'team/main-attention-changed'> = {
  ...opBase('operation:protocol-26', 'request:protocol-main-attention-changed', 26),
  previousOperationId,
  kind: 'team/main-attention-changed',
  data: { workspaceId: alpha, action: 'follow', memberId: human.memberId, project: fixtureProject,
    inbox: { ...emptyInbox, mainAttention: { set: [], removed: [] } } },
}

/** The receipt form every current read writes: the record's current shape. */
const threadReadReceipt: AgentTeamThreadReadReceipt = {
  workspaceId: alpha,
  memberId: human.memberId,
  threadRef: humanThread,
  readThroughSequence: 3,
  inbox: emptyInbox,
}

const threadRead: Op<'team/thread-read'> = {
  ...opBase('operation:protocol-26', 'request:protocol-thread-read', 26),
  previousOperationId,
  kind: 'team/thread-read',
  data: threadReadReceipt,
}

/**
 * The pre-receipt snapshot: the same protocol kind in its legacy stored shape,
 * with a bare anchor Message (no `occurredAt`) exactly as ledgers written
 * before the envelope stored it, so load-time stamping stays observable.
 */
const threadReadSnapshot: Op<'team/thread-read'> = {
  ...opBase('operation:protocol-26-legacy', 'request:protocol-thread-read-snapshot', 26),
  previousOperationId,
  kind: 'team/thread-read',
  data: {
    workspaceId: alpha,
    memberId: human.memberId,
    thread: plainThread,
    claims: [],
    anchor: {
      messageRef: 'message:protocol-legacy-anchor' as AgentTeamMessageRef,
      projectRef,
      threadRef: humanThread,
      sender: human.memberId,
      body: 'legacy anchor without an envelope instant',
      topLevel: true,
      sequence: 3,
    },
    anchorMentions: [],
    facts: [],
    readThroughSequence: 3,
    remainingUnreadCount: 0,
    inbox: emptyInbox,
  },
}

/**
 * One narrow control read: the reader's own receipt, confirmed through the
 * original Activity that named it. The delta carries the receipt it consumed, so
 * a retry of the same request answers with the same facts instead of consuming
 * a second time — which is what makes the record's own delta the answer.
 */
const controlReceipt: AgentTeamControlFact = {
  memberId,
  activityRef: 'activity:protocol-control' as AgentTeamActivityRef,
  operationId: 'operation:protocol-control' as AgentTeamOperationId,
  sequence: 26,
  order: 0,
  occurredAt: instant,
  kind: 'transfer',
  workspaceId: alpha,
  projectRef,
  threadRef: humanThread,
  taskRef: fixtureTask.taskRef,
  role: 'previous-accountable',
  claimRefs: [],
  from: human.memberId,
  to: memberId,
}

const controlRead: Op<'team/control-read'> = {
  ...opBase('operation:protocol-control-read', 'request:protocol-control-read', 26, memberActor),
  previousOperationId,
  kind: 'team/control-read',
  data: {
    memberId,
    activityRef: controlReceipt.activityRef,
    inbox: { ...emptyInbox, control: { added: [], removed: [controlReceipt] } },
  },
}

const memberRemoved: Op<'team/member-removed'> = {
  ...opBase('operation:protocol-27', 'request:protocol-member-removed', 27),
  previousOperationId,
  kind: 'team/member-removed',
  data: {
    member: { ...fixtureMember, state: 'inactive' },
    claims: [],
    activities: [],
    transfers: [],
    tasks: [],
    threads: [],
    inbox: emptyInbox,
  },
}

const rulesVersionAdopted: Op<'team/rules-version-adopted'> = {
  ...opBase('operation:protocol-29', 'agent-team:rules-version-2', 29, hostActor),
  previousOperationId,
  kind: 'team/rules-version-adopted',
  data: { version: 2 },
}

const ownerActivity = (kind: 'owner-added' | 'owner-removed', sequence: number): AgentTeamMainActivity => ({
  activityRef: `activity:protocol-${kind}` as AgentTeamActivityRef, projectRef, kind, memberId, actor: human.memberId, sequence, occurredAt: instant,
})
const ownerInbox = (activity: AgentTeamMainActivity): AgentTeamInboxDelta => ({
  ...emptyInbox,
  mainMarkers: { added: [{ memberId, projectRef, activityRef: activity.activityRef, sequence: activity.sequence }], removed: [] },
})

const projectOwnerAdded: Op<'team/project-owner-added'> = {
  ...opBase('operation:protocol-30', 'request:protocol-project-owner-added', 30),
  previousOperationId,
  kind: 'team/project-owner-added',
  data: { workspaceId: alpha, projectRef, memberId, activity: ownerActivity('owner-added', 30), inbox: ownerInbox(ownerActivity('owner-added', 30)) },
}

const projectOwnerRemoved: Op<'team/project-owner-removed'> = {
  ...opBase('operation:protocol-31', 'request:protocol-project-owner-removed', 31),
  previousOperationId,
  kind: 'team/project-owner-removed',
  data: { workspaceId: alpha, projectRef, memberId, activity: ownerActivity('owner-removed', 31), inbox: ownerInbox(ownerActivity('owner-removed', 31)),
    transfers: [], tasks: [], threads: [] },
}

const mainMessagePosted: Op<'team/main-message-posted'> = {
  ...opBase('operation:protocol-32', 'request:protocol-main-message-posted', 32),
  previousOperationId,
  kind: 'team/main-message-posted',
  data: {
    workspaceId: alpha,
    mentions: [memberId],
    message: { messageRef: 'message:protocol-main-1' as AgentTeamMessageRef, projectRef, scope: 'main', sender: human.memberId,
      body: `@${memberHandle} protocol fixture main message`, sequence: 32, occurredAt: instant },
    inbox: { ...emptyInbox, mainMarkers: { added: [{ memberId, projectRef, messageRef: 'message:protocol-main-1' as AgentTeamMessageRef, sequence: 32 }], removed: [] } },
  },
}

const mainStreamRead: Op<'team/main-stream-read'> = {
  ...opBase('operation:protocol-33', 'request:protocol-main-stream-read', 33),
  previousOperationId,
  kind: 'team/main-stream-read',
  data: { workspaceId: alpha, projectRef, memberId: human.memberId, readThroughSequence: 3, inbox: emptyInbox },
}

const threadStarted: Op<'team/thread-started'> = {
  ...opBase('operation:protocol-34', 'request:protocol-thread-started', 34),
  previousOperationId,
  kind: 'team/thread-started',
  data: {
    workspaceId: alpha,
    projectRef,
    kind: 'discussion',
    mentions: [],
    anchor: { messageRef: 'message:protocol-started-1' as AgentTeamMessageRef, projectRef, threadRef: 'thread:protocol-started' as AgentTeamThreadRef,
      sender: human.memberId, body: 'protocol fixture started thread', topLevel: true, sequence: 34, occurredAt: instant },
    thread: { threadRef: 'thread:protocol-started' as AgentTeamThreadRef, revision: 34 },
    inbox: emptyInbox,
  },
}

const dmSent: Op<'team/dm-sent'> = {
  ...opBase('operation:protocol-28', 'request:protocol-dm-sent', 28, memberActor),
  previousOperationId,
  kind: 'team/dm-sent',
  data: { workspaceId: alpha, senderMemberId: memberId, recipientMemberId: memberId, body: 'protocol fixture dm' },
}

/** What one same-request retry must produce: resolved, never a second commit. */
interface RetryOutcome {
  readonly committed: boolean
  readonly value: unknown
}

interface RetryCoverage {
  /** The exact retry that must resolve the stored record through comparator and mapper. */
  readonly same: () => Promise<RetryOutcome>
  /** The same request id with one payload field changed: must collide, not resolve. */
  readonly changed: () => Promise<unknown>
  /**
   * What the changed payload must do. `collision` (the default protocol) throws
   * the request-id collision; `resolved-conflict` declares a kind whose durable
   * identity answers a documented outcome value instead — the mutation must
   * then RESOLVE, and the value is verified.
   */
  readonly changedOutcome?: 'collision' | 'resolved-conflict'
}

interface ProtocolRow {
  /** The current durable stored shape; must round-trip the schema and typecheck against its union member. */
  readonly stored: AgentTeamOperation
  /** Other stored shapes of the same kind the loader still accepts; none for current-only kinds. */
  readonly legacyShapes: readonly AgentTeamOperation[]
  /** Same-request comparison plus committed-result mapping, or an explicit replay-only absence. */
  readonly retry: RetryCoverage | { readonly replayOnly: string }
  /** Which load stage may rewrite this kind: `normalize` on decode, `repair` from a prior projection. */
  readonly legacy: { readonly normalize: 'none' | 'pre-receipt-stamp'; readonly repair: 'none' | 'project-inbox-legacy-scope' }
  /** Declared scope and Inbox effect; `no-op` and `wake-all` are statements, not omissions. */
  readonly intent: { readonly scopes: 'wake-all' | 'no-op' | 'derived'; readonly inbox: 'delta' | 'none' }
}

const mappedCommitted = <T extends { readonly kind: string }>(value: T): Extract<T, { readonly kind: 'committed' }> => {
  if (value.kind !== 'committed') throw new Error(`expected the committed-result mapping, received '${value.kind}'`)
  return value as Extract<T, { readonly kind: 'committed' }>
}

const receiptOf = (value: unknown): AgentTeamOperationReceipt => {
  const carrier = value as { readonly receipt?: unknown; readonly operationId?: unknown }
  if (carrier.receipt !== undefined) return carrier.receipt as AgentTeamOperationReceipt
  if (carrier.operationId !== undefined) return value as AgentTeamOperationReceipt
  throw new Error('committed-result mapping answered without a receipt')
}

const collision = /was reused with a different operation or payload/

interface LedgerInternals {
  readonly state: { readonly byRequest: Map<AgentTeamRequestId, AgentTeamOperation> }
  normalizeOperation(operation: AgentTeamOperation, occurrences: Map<AgentTeamMessageRef, string>, instants: Map<number, string>): AgentTeamOperation
  repairLegacyProjectCleanup(operation: AgentTeamOperation, projection: unknown): AgentTeamOperation
}

const internals = (target: AgentTeamLedger): LedgerInternals => target as unknown as LedgerInternals

let ledger: AgentTeamLedger

/**
 * Closed coverage table. The annotation is the contract: a kind added to (or
 * dropped from) `AgentTeamOperation` fails typecheck here until its row is
 * declared, and every declared surface below is asserted behaviorally.
 */
const reminderRaised: Op<'team/reminder-raised'> = {
  ...opBase('operation:protocol-reminder', 'request:protocol-reminder', 40, hostActor),
  previousOperationId,
  kind: 'team/reminder-raised',
  data: {
    workspaceId: alpha, taskRef: fixtureTask.taskRef, kind: 'stalled', recipient: human.memberId, baselineSequence: 6,
    inbox: { ...emptyInbox, reminderMarkers: { added: [{ memberId: human.memberId, threadRef: humanThread,
      taskRef: fixtureTask.taskRef, kind: 'stalled', baselineSequence: 6, sequence: 40 }], removed: [] } },
  },
}

const memberModelTargetSubmitted: Op<'team/member-model-target-submitted'> = {
  ...opBase('operation:protocol-model-target', 'request:protocol-model-target', 41),
  previousOperationId,
  kind: 'team/member-model-target-submitted',
  data: {
    member: { ...fixtureMember, model: { provider: 'protocol', model: 'protocol-large' } },
    model: { provider: 'protocol', model: 'protocol-large' },
    targetVersion: 1 as AgentTeamTargetVersion,
    receipt: 'receipt:protocol-model-target' as AgentTeamReceiptRef,
  },
}

/** A manager distinct from the fixture Member: a real grant can never cover its own manager. */
const protocolManagerId = 'member:agent-protocol-manager' as AgentTeamMemberId

const memberManagementGranted: Op<'team/member-management-granted'> = {
  ...opBase('operation:protocol-management-grant', 'request:protocol-management-grant', 47),
  previousOperationId,
  kind: 'team/member-management-granted',
  data: {
    grant: {
      grantRef: 'grant:protocol-management' as AgentTeamManagementGrantRef,
      managerId: protocolManagerId,
      updateTargets: [memberId],
      updateFields: ['model', 'reasoningEffort'],
    },
  },
}

const memberManagementRevoked: Op<'team/member-management-revoked'> = {
  ...opBase('operation:protocol-management-revoke', 'request:protocol-management-revoke', 48),
  previousOperationId,
  kind: 'team/member-management-revoked',
  data: { grantRef: 'grant:protocol-management' as AgentTeamManagementGrantRef, managerId: protocolManagerId, updateTargets: [memberId] },
}

const memberManagedModelUpdated: Op<'team/member-managed-model-updated'> = {
  ...opBase('operation:protocol-managed-update', 'request:protocol-managed-update', 49, memberActor),
  previousOperationId,
  kind: 'team/member-managed-model-updated',
  data: {
    member: { ...fixtureMember, model: { provider: 'protocol', model: 'protocol-large' } },
    managerId: protocolManagerId,
    grantRefs: ['grant:protocol-management' as AgentTeamManagementGrantRef],
    intent: { expectedTargetVersion: 0 as AgentTeamTargetVersion, patch: { kind: 'patch', provider: 'protocol', model: 'protocol-large' } },
    targetVersion: 1,
    receipt: 'receipt:protocol-managed-update' as AgentTeamReceiptRef,
  },
}

const memberToolAdopted: Op<'team/member-tool-adopted'> = {
  ...opBase('operation:protocol-tool-adopted', 'request:protocol-tool-adopted', 46),
  previousOperationId,
  kind: 'team/member-tool-adopted',
  data: {
    member: {
      ...fixtureMember,
      toolSelection: {
        authority: 'unified',
        version: 1 as import('../src/types.ts').AgentTeamToolSelectionVersion,
        grants: [{
          grantRef: 'tool-grant:protocol-baseline' as import('../src/types.ts').AgentTeamToolGrantRef,
          name: 'bash', declarationDigest: 'c'.repeat(64),
          sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' },
        }],
        legacyGrants: [],
      },
    },
    allowSnapshot: ['bash'],
    adoption: {
      requestId: requestId('request:protocol-tool-adopted'),
      memberId,
      expectedSelectionVersion: 0 as import('../src/types.ts').AgentTeamToolSelectionVersion,
      allowSnapshot: ['bash'],
      baseline: { outcome: 'complete', grants: [] },
      grants: [{
        grantRef: 'tool-grant:protocol-baseline' as import('../src/types.ts').AgentTeamToolGrantRef,
        name: 'bash', declarationDigest: 'c'.repeat(64),
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' },
      }],
      legacyGrants: [],
    },
  },
}

const unifiedGrantRef = 'tool-grant:protocol-unified' as import('../src/types.ts').AgentTeamToolGrantRef
const unifiedGrant: import('../src/types.ts').AgentTeamUnifiedToolGrant = {
  grantRef: unifiedGrantRef, name: 'bash', declarationDigest: 'a'.repeat(64),
  sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' },
}
const memberToolSelectionReplaced: Op<'team/member-tool-selection-replaced'> = {
  ...opBase('operation:protocol-tool-selection-replaced', 'request:protocol-tool-selection-replaced', 46),
  previousOperationId,
  kind: 'team/member-tool-selection-replaced',
  data: {
    member: {
      ...fixtureMember,
      toolSelection: { authority: 'unified', version: 2 as import('../src/types.ts').AgentTeamToolSelectionVersion, grants: [unifiedGrant], legacyGrants: [] },
    },
    submission: {
      requestId: requestId('request:protocol-tool-selection-replaced'), memberId,
      expectedSelectionVersion: 1 as import('../src/types.ts').AgentTeamToolSelectionVersion,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: 'token:protocol' as import('../src/types.ts').AgentTeamToolSelectionToken }] },
    },
  },
}

const memberToolSelectionSubmitted: Op<'team/member-tool-selection-submitted'> = {
  ...opBase('operation:protocol-tool-selection', 'request:protocol-tool-selection', 46),
  previousOperationId,
  kind: 'team/member-tool-selection-submitted',
  data: {
    member: { ...fixtureMember, toolSelection: { version: 1 as import('../src/types.ts').AgentTeamToolSelectionVersion, grants: [] } },
    submission: { requestId: requestId('request:protocol-tool-selection'), memberId,
      expectedSelectionVersion: 0 as import('../src/types.ts').AgentTeamToolSelectionVersion, selected: [] },
  },
}

/**
 * Route admission fixtures. Their request ids are the derived identities the
 * Host write path itself computes from the attempt, so the retry harness that
 * injects a stored record under its request id exercises the real comparator
 * instead of a fabricated one.
 */
const routeAttempt: AgentTeamRouteAttempt = {
  attemptId: 'attempt:protocol-1',
  memberId,
  sessionId: SessionId('session:protocol'),
  targetVersion: 1,
  receiptRef: 'receipt:protocol-route' as AgentTeamReceiptRef,
  intent: { provider: 'protocol', model: 'protocol-large' },
  route: { provider: 'protocol', model: 'protocol-large' },
  fromRoute: { provider: 'protocol', model: 'protocol-small' },
}

const routePrepared: Op<'team/route-admission-prepared'> = {
  ...opBase('operation:protocol-route-prepared', 'agent-team:route-prepared:attempt:protocol-1', 42, hostActor),
  previousOperationId,
  kind: 'team/route-admission-prepared',
  data: {
    attempt: routeAttempt,
    workspaceId: alpha,
    phase: 'migration',
    sessionCutoffSeq: 7,
    turn: 3,
    step: 1,
    pendingMessageIds: ['message:protocol-pending'],
  },
}

const routeStopped: Op<'team/route-admission-stopped'> = {
  ...opBase('operation:protocol-route-stopped', 'agent-team:route-stopped:attempt:protocol-1', 43, hostActor),
  previousOperationId,
  kind: 'team/route-admission-stopped',
  data: { attempt: routeAttempt, detail: 'the admission stopped before any effect ran' },
}

const routeCommitted: Op<'team/route-migration-committed'> = {
  ...opBase('operation:protocol-route-committed', 'agent-team:route-committed:attempt:protocol-1', 44, hostActor),
  previousOperationId,
  kind: 'team/route-migration-committed',
  data: { attempt: routeAttempt, compactionId: 'compaction:protocol-1', startSeq: 8, endSeq: 12, flushParticipated: true },
}

const routeAssociated: Op<'team/route-request-associated'> = {
  ...opBase('operation:protocol-route-associated', 'agent-team:route-associated:attempt:protocol-1', 45, hostActor),
  previousOperationId,
  kind: 'team/route-request-associated',
  data: { attempt: routeAttempt, settlementType: 'assistant/message', settlementSeq: 13, headerSeq: 9, turn: 3, step: 1 },
}

const routeCancelled: Op<'team/route-admission-cancelled'> = {
  ...opBase('operation:protocol-route-cancelled', 'agent-team:route-cancelled:attempt:protocol-1', 46, hostActor),
  previousOperationId,
  kind: 'team/route-admission-cancelled',
  data: { attempt: routeAttempt, detail: 'the user cancelled this turn before its outcome was proven' },
}

const routeRecovered: Op<'team/route-admission-recovered'> = {
  ...opBase('operation:protocol-route-recovered', 'agent-team:route-recovered:46', 46, hostActor),
  previousOperationId,
  kind: 'team/route-admission-recovered',
  data: { attempt: routeAttempt, pausedSequence: 46, detail: 'operator recovery closed the pause' },
}

const routeAbandoned: Op<'team/route-admission-abandoned'> = {
  ...opBase('operation:protocol-route-abandoned', 'agent-team:route-abandoned:attempt:protocol-1', 47, hostActor),
  previousOperationId,
  kind: 'team/route-admission-abandoned',
  data: { attempt: routeAttempt, detail: 'the user abandoned this route admission attempt; its external effect can never be proven' },
}

const routePaused: Op<'team/route-admission-paused'> = {
  ...opBase('operation:protocol-route-paused', 'agent-team:route-paused:attempt:protocol-1', 46, hostActor),
  previousOperationId,
  kind: 'team/route-admission-paused',
  data: { attempt: routeAttempt, stage: 'summary-failed', detail: 'the summary did not shrink the shadowed content' },
}

const profileConfig: AgentTeamAgentProfileConfig = {
  persona: '', preset: 'team-member',
  model: { kind: 'inherit-host-default' },
  skills: { kind: 'unrestricted' }, tools: { kind: 'unrestricted' },
  permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
}

const profileConfigInput = {
  persona: '', preset: 'team-member',
  permissions: profileConfig.permissions,
  delegation: profileConfig.delegation,
  concurrency: profileConfig.concurrency,
  budget: profileConfig.budget,
  memoryPolicy: profileConfig.memoryPolicy,
}

const sharedProfileId = 'profile:00000000-0000-4000-8000-000000000001' as AgentTeamProfileId
const sharedRevisionId = 'profile-revision:00000000-0000-4000-8000-000000000001' as AgentTeamProfileRevisionId
const revisedRevisionId = 'profile-revision:00000000-0000-4000-8000-000000000002' as AgentTeamProfileRevisionId
const personalProfileId = 'profile:member:00000000-0000-4000-8000-000000000009' as AgentTeamProfileId
const personalRevisionId = 'profile-revision:00000000-0000-4000-8000-000000000003' as AgentTeamProfileRevisionId

const sharedRevision: AgentTeamProfileRevision = {
  revisionId: sharedRevisionId, profileId: sharedProfileId, version: 1, name: 'Reviewer',
  config: profileConfig, origin: { kind: 'authored' }, createdAt: instant, createdBy: 'human',
}
const sharedProfile: AgentTeamAgentProfile = {
  profileId: sharedProfileId, name: 'Reviewer', headRevisionId: sharedRevisionId, headVersion: 1,
  createdAt: instant, createdBy: 'human',
}

const profileCreated: Op<'team/agent-profile-created'> = {
  ...opBase('operation:protocol-profile-created', 'request:protocol-profile-created', 61),
  previousOperationId, kind: 'team/agent-profile-created',
  data: { profile: sharedProfile, revision: sharedRevision },
}

const profileRevised: Op<'team/agent-profile-revised'> = {
  ...opBase('operation:protocol-profile-revised', 'request:protocol-profile-revised', 62),
  previousOperationId, kind: 'team/agent-profile-revised',
  data: {
    profile: { ...sharedProfile, headRevisionId: revisedRevisionId, headVersion: 2 },
    revision: { ...sharedRevision, revisionId: revisedRevisionId, version: 2, name: 'Reviewer II' },
  },
}

const desiredSet: Op<'team/member-desired-profile-set'> = {
  ...opBase('operation:protocol-desired-set', 'request:protocol-desired-set', 63),
  previousOperationId, kind: 'team/member-desired-profile-set',
  data: { desired: { memberId, revisionId: sharedRevisionId, version: 1, updatedAt: instant } },
}

const personalAdopted: Op<'team/member-profile-adopted'> = {
  ...opBase('operation:protocol-personal-adopted', 'request:protocol-personal-adopted', 64),
  previousOperationId, kind: 'team/member-profile-adopted',
  data: {
    profile: { profileId: personalProfileId, name: 'Reviewer', headRevisionId: personalRevisionId, headVersion: 1, createdAt: instant, createdBy: 'human' },
    revision: {
      revisionId: personalRevisionId, profileId: personalProfileId, version: 1, name: 'Reviewer',
      config: profileConfig, createdAt: instant, createdBy: 'human',
      origin: { kind: 'member-local', memberId, sourceRevisionId: sharedRevisionId, diff: { persona: 'personal' } },
    },
    desired: { memberId, revisionId: personalRevisionId, version: 1, updatedAt: instant } as AgentTeamMemberDesiredProfile,
  },
}

const protocol: Record<AgentTeamOperation['kind'], ProtocolRow> = {
  'team/agent-profile-created': {
    stored: profileCreated,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.submitAgentProfile({
          requestId: profileCreated.requestId, actor: human, expectedVersion: 0, name: 'Reviewer', config: profileConfigInput,
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the stored acceptance, received '${out.value.kind}'`)
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.submitAgentProfile({
        requestId: profileCreated.requestId, actor: human, expectedVersion: 0, name: 'Someone Else', config: profileConfigInput,
      }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/agent-profile-revised': {
    stored: profileRevised,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.submitAgentProfile({
          requestId: profileRevised.requestId, actor: human, expectedVersion: 1, profileId: sharedProfileId,
          name: 'Reviewer II', config: profileConfigInput,
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the stored acceptance, received '${out.value.kind}'`)
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.submitAgentProfile({
        requestId: profileRevised.requestId, actor: human, expectedVersion: 1, profileId: sharedProfileId,
        name: 'Reviewer III', config: profileConfigInput,
      }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/member-desired-profile-set': {
    stored: desiredSet,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.setMemberDesiredProfile({
          requestId: desiredSet.requestId, actor: human, memberId, revisionId: sharedRevisionId, expectedDesiredVersion: 0,
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the stored acceptance, received '${out.value.kind}'`)
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.setMemberDesiredProfile({
        requestId: desiredSet.requestId, actor: human, memberId, revisionId: revisedRevisionId, expectedDesiredVersion: 0,
      }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/member-profile-adopted': {
    stored: personalAdopted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.submitMemberProfile({
          requestId: personalAdopted.requestId, actor: human, memberId, expectedVersion: 0,
          sourceRevisionId: sharedRevisionId, diff: { persona: 'personal' },
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the stored acceptance, received '${out.value.kind}'`)
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.submitMemberProfile({
        requestId: personalAdopted.requestId, actor: human, memberId, expectedVersion: 0,
        sourceRevisionId: revisedRevisionId, diff: { persona: 'personal' },
      }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },

  'team/initialized': {
    stored: initialized,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.initialize({ requestId: initialized.requestId, actor: human, humanMemberId: human.memberId })
        expect(out.value.operationId, 'the initialize mapping answers with the receipt itself').toBe(initialized.operationId)
        return out
      },
      changed: () => ledger.initialize({ requestId: initialized.requestId, actor: human, humanMemberId: otherMemberId }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'wake-all', inbox: 'none' },
  },
  'team/project-created': {
    stored: projectCreated,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.createProject({
          requestId: projectCreated.requestId,
          actor: human,
          workspaceId: projectCreated.data.workspaceId,
          name: projectCreated.data.project.name,
          description: projectCreated.data.project.description,
          memberIds: projectCreated.data.memberIds,
        })
        expect(out.value.project.projectRef, 'the create mapper answers with the stored Project identity').toBe(projectRef)
        return out
      },
      changed: () => ledger.createProject({
        requestId: projectCreated.requestId,
        actor: human,
        workspaceId: projectCreated.data.workspaceId,
        name: 'protocol-renamed',
        description: projectCreated.data.project.description,
        memberIds: projectCreated.data.memberIds,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-added': {
    stored: memberAdded,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.addMember({
          requestId: memberAdded.requestId,
          actor: human,
          workspaceId: memberAdded.data.member.workspaceId,
          handle: memberAdded.data.member.handle,
          description: memberAdded.data.member.description,
          presetId: memberAdded.data.member.presetId,
          projectRefs: memberAdded.data.projectRefs,
          member: memberAdded.data.member, sessionId: memberAdded.data.member.sessionId,
        })
        expect(out.value.member.memberId, 'the add mapper answers with the stored Member').toBe(memberId)
        return out
      },
      changed: () => ledger.addMember({
        requestId: memberAdded.requestId,
        actor: human,
        workspaceId: memberAdded.data.member.workspaceId,
        handle: memberAdded.data.member.handle,
        description: 'A different description',
        presetId: memberAdded.data.member.presetId,
        projectRefs: memberAdded.data.projectRefs,
        member: memberAdded.data.member, sessionId: memberAdded.data.member.sessionId,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-suspended': {
    stored: memberSuspended,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.suspendMember({ requestId: memberSuspended.requestId, actor: human, memberId })
        expect(out.value.member.state, 'the state mapper answers with the stored lifecycle state').toBe('suspended')
        return out
      },
      changed: () => ledger.suspendMember({ requestId: memberSuspended.requestId, actor: human, memberId: otherMemberId }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-resumed': {
    stored: memberResumed,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.resumeMember({ requestId: memberResumed.requestId, actor: human, memberId })
        expect(out.value.member.state, 'the state mapper answers with the stored lifecycle state').toBe('enabled')
        return out
      },
      changed: () => ledger.resumeMember({ requestId: memberResumed.requestId, actor: human, memberId: otherMemberId }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-archived': {
    stored: memberArchived,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.archiveMember({ requestId: memberArchived.requestId, actor: human, memberId })
        expect(out.value.member.memberId, 'the archive mapper answers with the stored Member').toBe(memberId)
        expect(out.value.removedAttention, 'the archive mapper answers with its release payload').toEqual([])
        return out
      },
      changed: () => ledger.archiveMember({ requestId: memberArchived.requestId, actor: human, memberId: otherMemberId }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/member-session-restarted': {
    stored: memberSessionRestarted,
    legacyShapes: [],
    retry: {
      replayOnly: 'legacy replay-only kind: no current request path writes it, so it has neither a request comparator nor a result mapper by design',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-context-cleared': {
    stored: memberContextCleared,
    legacyShapes: [],
    retry: {
      replayOnly: 'legacy replay-only kind: no current request path writes it, so it has neither a request comparator nor a result mapper by design',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-session-renewed': {
    stored: memberSessionRenewed,
    legacyShapes: [],
    retry: { replayOnly: 'legacy replay-only kind: the Human clear-context Remote and its renewal writer were removed, so only old-ledger replay reads it' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-session-rolled-over': {
    stored: memberSessionRolledOver,
    legacyShapes: [],
    retry: { replayOnly: 'legacy replay-only kind: the Member-authored rollover path is gone, so only old-ledger replay reads it' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-session-recycled': {
    stored: memberSessionRecycled,
    legacyShapes: [],
    retry: { replayOnly: 'legacy replay-only kind: origin Binding replacement owns the Session transition now, so the Host recycle writer is gone and only old-ledger replay reads this kind' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/rules-version-adopted': {
    stored: rulesVersionAdopted,
    legacyShapes: [],
    retry: { replayOnly: 'Host-internal: initialize appends it once per adopted version and skips it when the ledger already carries that version, so no caller request id can retry or collide' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/project-owner-added': {
    stored: projectOwnerAdded,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.addProjectOwner({ requestId: projectOwnerAdded.requestId, actor: human, ...projectOwnerAdded.data })
        expect(out.value.projectRef, 'the owner mapper answers with the stored Project').toBe(projectRef)
        return out
      },
      changed: () => ledger.addProjectOwner({ requestId: projectOwnerAdded.requestId, actor: human, ...projectOwnerAdded.data, memberId: AGENT_TEAM_HUMAN_MEMBER_ID }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/project-owner-removed': {
    stored: projectOwnerRemoved,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.removeProjectOwner({ requestId: projectOwnerRemoved.requestId, actor: human, ...projectOwnerRemoved.data })
        expect(out.value.projectRef, 'the owner mapper answers with the stored Project').toBe(projectRef)
        return out
      },
      changed: () => ledger.removeProjectOwner({ requestId: projectOwnerRemoved.requestId, actor: human, ...projectOwnerRemoved.data, memberId: AGENT_TEAM_HUMAN_MEMBER_ID }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/project-updated': {
    stored: projectUpdated,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.updateProject({
          requestId: projectUpdated.requestId,
          actor: human,
          workspaceId: projectUpdated.data.workspaceId,
          projectRef: projectUpdated.data.project.projectRef,
          name: projectUpdated.data.project.name,
          description: projectUpdated.data.project.description,
        })
        expect(out.value.project.projectRef, 'the update mapper answers with the stored Project identity').toBe(projectRef)
        return out
      },
      changed: () => ledger.updateProject({
        requestId: projectUpdated.requestId,
        actor: human,
        workspaceId: projectUpdated.data.workspaceId,
        projectRef: projectUpdated.data.project.projectRef,
        name: 'protocol-renamed',
        description: projectUpdated.data.project.description,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-updated': {
    stored: memberUpdated,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.updateMember({
          requestId: memberUpdated.requestId,
          actor: human,
          memberId,
          handle: memberUpdated.data.member.handle,
          description: memberUpdated.data.member.description,
        })
        expect(out.value.member.handle, 'the update mapper answers with the stored Member facts').toBe(memberUpdated.data.member.handle)
        return out
      },
      changed: () => ledger.updateMember({
        requestId: memberUpdated.requestId,
        actor: human,
        memberId,
        handle: 'protocol-agent-two',
        description: memberUpdated.data.member.description,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-management-granted': {
    stored: memberManagementGranted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.grantMemberManagement({
          requestId: memberManagementGranted.requestId,
          actor: human,
          managerId: protocolManagerId,
          updateTargets: [memberId],
          updateFields: ['reasoningEffort', 'model'],
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the accepted replay, received '${out.value.kind}'`)
        // The retry harness reads the committing operation's receipt off the value.
        return { ...out, value: out.value.operationReceipt }
      },
      changed: () => ledger.grantMemberManagement({
        requestId: memberManagementGranted.requestId,
        actor: human,
        managerId: protocolManagerId,
        updateTargets: [memberId],
        updateFields: ['model'],
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-management-revoked': {
    stored: memberManagementRevoked,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.revokeMemberManagement({
          requestId: memberManagementRevoked.requestId,
          actor: human,
          grantRef: memberManagementRevoked.data.grantRef,
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the accepted replay, received '${out.value.kind}'`)
        return { ...out, value: out.value.operationReceipt }
      },
      // Same request id, different grant: the durable identity must collide.
      changed: () => ledger.revokeMemberManagement({
        requestId: memberManagementRevoked.requestId,
        actor: human,
        grantRef: 'grant:protocol-other' as AgentTeamManagementGrantRef,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-managed-model-updated': {
    stored: memberManagedModelUpdated,
    legacyShapes: [],
    // A reused requestId with a different patch answers the current target as a
    // documented conflict instead of throwing, so the caller can re-read.
    retry: {
      changedOutcome: 'resolved-conflict',
      same: async () => {
        const out = await ledger.submitManagedMemberUpdate({
          requestId: memberManagedModelUpdated.requestId,
          actor: memberActor,
          targetMemberId: memberId,
          expectedTargetVersion: 0 as AgentTeamTargetVersion,
          modelPatch: { kind: 'patch', provider: 'protocol', model: 'protocol-large' },
          defaultRoute: null,
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the accepted replay, received '${out.value.kind}'`)
        return { ...out, value: out.value.operationReceipt }
      },
      changed: () => ledger.submitManagedMemberUpdate({
        requestId: memberManagedModelUpdated.requestId,
        actor: memberActor,
        targetMemberId: memberId,
        expectedTargetVersion: 0 as AgentTeamTargetVersion,
        modelPatch: { kind: 'patch', provider: 'protocol', model: 'protocol-other' },
        defaultRoute: null,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-tool-selection-submitted': {
    stored: memberToolSelectionSubmitted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.submitMemberToolSelection({ ...memberToolSelectionSubmitted.data.submission,
          actor: human, resolve: () => { throw new Error('replayed submission must not resolve expired credentials') } })
        if (out.value.kind !== 'accepted') throw new Error('expected accepted tool replay')
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.submitMemberToolSelection({ ...memberToolSelectionSubmitted.data.submission,
        memberId: otherMemberId, actor: human,
        resolve: () => { throw new Error('request collision must not resolve credentials') } }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-tool-adopted': {
    stored: memberToolAdopted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.adoptMemberToolSelection({ ...memberToolAdopted.data.adoption, actor: human })
        if (out.value.kind !== 'adopted') throw new Error('expected adopted tool replay')
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.adoptMemberToolSelection({ ...memberToolAdopted.data.adoption, memberId: otherMemberId, actor: human }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    // Tool selection commits leave the ledger's shared projection still; the
    // Host advances only its private tool-catalog epoch after a real commit.
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/member-tool-selection-replaced': {
    stored: memberToolSelectionReplaced,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.replaceUnifiedToolSelection({ ...memberToolSelectionReplaced.data.submission, actor: human,
          resolve: () => { throw new Error('a replayed unified submission must not resolve fresh sources') } })
        if (out.value.kind !== 'accepted') throw new Error('expected accepted unified replay')
        return { ...out, value: out.value.receipt }
      },
      changed: () => ledger.replaceUnifiedToolSelection({ ...memberToolSelectionReplaced.data.submission, memberId: otherMemberId, actor: human,
        resolve: () => ({ kind: 'resolved', grants: [], legacyGrants: [] }) }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/member-model-target-submitted': {
    stored: memberModelTargetSubmitted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.submitMemberModelTarget({
          requestId: memberModelTargetSubmitted.requestId,
          actor: human,
          memberId,
          model: memberModelTargetSubmitted.data.model,
          expectedTargetVersion: memberModelTargetSubmitted.data.targetVersion as AgentTeamTargetVersion,
        })
        if (out.value.kind !== 'accepted') throw new Error(`expected the accepted replay, received '${out.value.kind}'`)
        expect(out.value.receipt, 'the submit replay answers with the stored receipt ref').toBe(memberModelTargetSubmitted.data.receipt)
        // The retry harness reads the committing operation's receipt off the value.
        return { ...out, value: out.value.operationReceipt }
      },
      // A reused requestId with a different intent is this kind's documented
      // non-collision: the durable identity answers the current target as a
      // conflict instead of throwing (contract §2.1).
      changed: () => ledger.submitMemberModelTarget({
        requestId: memberModelTargetSubmitted.requestId,
        actor: human,
        memberId,
        model: null,
        expectedTargetVersion: memberModelTargetSubmitted.data.targetVersion as AgentTeamTargetVersion,
      }),
      changedOutcome: 'resolved-conflict',
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-admission-prepared': {
    stored: routePrepared,
    legacyShapes: [],
    retry: {
      same: async () => await ledger.recordRouteAdmissionPrepared({
        actor: hostActor,
        attempt: routePrepared.data.attempt,
        workspaceId: routePrepared.data.workspaceId,
        phase: routePrepared.data.phase,
        sessionCutoffSeq: routePrepared.data.sessionCutoffSeq,
        turn: routePrepared.data.turn,
        step: routePrepared.data.step,
        pendingMessageIds: routePrepared.data.pendingMessageIds,
      }),
      // A different admission branch under the same attempt identity is a
      // collision, not a second prepared attempt.
      changed: () => ledger.recordRouteAdmissionPrepared({
        actor: hostActor,
        attempt: routePrepared.data.attempt,
        workspaceId: routePrepared.data.workspaceId,
        phase: 'same',
        sessionCutoffSeq: routePrepared.data.sessionCutoffSeq,
        turn: routePrepared.data.turn,
        step: routePrepared.data.step,
        pendingMessageIds: routePrepared.data.pendingMessageIds,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-admission-stopped': {
    stored: routeStopped,
    legacyShapes: [],
    retry: {
      same: async () => await ledger.recordRouteAdmissionStopped({
        actor: hostActor, attemptId: routeStopped.data.attempt.attemptId, detail: routeStopped.data.detail,
      }),
      changed: () => ledger.recordRouteAdmissionStopped({
        actor: hostActor, attemptId: routeStopped.data.attempt.attemptId, detail: 'a different diagnostic for the same stop',
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-migration-committed': {
    stored: routeCommitted,
    legacyShapes: [],
    retry: {
      same: async () => await ledger.recordRouteMigrationCommitted({
        actor: hostActor,
        attemptId: routeCommitted.data.attempt.attemptId,
        compactionId: routeCommitted.data.compactionId,
        startSeq: routeCommitted.data.startSeq,
        endSeq: routeCommitted.data.endSeq,
        flushParticipated: routeCommitted.data.flushParticipated,
      }),
      changed: () => ledger.recordRouteMigrationCommitted({
        actor: hostActor,
        attemptId: routeCommitted.data.attempt.attemptId,
        compactionId: routeCommitted.data.compactionId,
        startSeq: routeCommitted.data.startSeq,
        endSeq: 11,
        flushParticipated: routeCommitted.data.flushParticipated,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-request-associated': {
    stored: routeAssociated,
    legacyShapes: [],
    retry: {
      same: async () => await ledger.recordRouteRequestAssociated({
        actor: hostActor, attemptId: routeAssociated.data.attempt.attemptId,
        settlementType: routeAssociated.data.settlementType, settlementSeq: routeAssociated.data.settlementSeq,
        headerSeq: routeAssociated.data.headerSeq, turn: routeAssociated.data.turn, step: routeAssociated.data.step,
      }),
      changed: () => ledger.recordRouteRequestAssociated({
        actor: hostActor, attemptId: routeAssociated.data.attempt.attemptId,
        settlementType: routeAssociated.data.settlementType, settlementSeq: routeAssociated.data.settlementSeq + 1,
        headerSeq: routeAssociated.data.headerSeq, turn: routeAssociated.data.turn, step: routeAssociated.data.step,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-admission-paused': {
    stored: routePaused,
    legacyShapes: [],
    retry: {
      same: async () => await ledger.recordRouteAdmissionPaused({
        actor: hostActor, attemptId: routePaused.data.attempt.attemptId, stage: routePaused.data.stage, detail: routePaused.data.detail,
      }),
      changed: () => ledger.recordRouteAdmissionPaused({
        actor: hostActor, attemptId: routePaused.data.attempt.attemptId, stage: 'capacity-unknown', detail: routePaused.data.detail,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-admission-cancelled': {
    stored: routeCancelled,
    legacyShapes: [],
    retry: { replayOnly: 'a cancelled attempt closes exactly one prepared admission; the cancellation spec drives it' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-admission-recovered': {
    stored: routeRecovered,
    legacyShapes: [],
    retry: { replayOnly: 'a recovery closes the pause it names; the cancellation spec drives it' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/route-admission-abandoned': {
    stored: routeAbandoned,
    legacyShapes: [],
    retry: { replayOnly: 'an abandonment resolves one open attempt under its own attempt keyed request; the abandonment spec drives it' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-binding-recycled': {
    stored: memberBindingRecycled,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.recycleExecutionBinding({
          requestId: memberBindingRecycled.requestId,
          actor: hostActor,
          memberId: memberBindingRecycled.data.binding.memberId,
          workspaceId: memberBindingRecycled.data.binding.workspaceId,
          expectedSessionId: memberBindingRecycled.data.previousSessionId,
          expectedGeneration: memberBindingRecycled.data.previousGeneration,
          sessionId: memberBindingRecycled.data.binding.currentSessionId,
          inputFromSeq: memberBindingRecycled.data.inputFromSeq,
        })
        expect(out.value.binding, 'the recycle mapper answers with the stored record').toEqual(memberBindingRecycled.data.binding)
        return out
      },
      changed: () => ledger.recycleExecutionBinding({
        requestId: memberBindingRecycled.requestId,
        actor: hostActor,
        memberId: memberBindingRecycled.data.binding.memberId,
        workspaceId: memberBindingRecycled.data.binding.workspaceId,
        expectedSessionId: memberBindingRecycled.data.previousSessionId,
        expectedGeneration: memberBindingRecycled.data.previousGeneration,
        sessionId: memberBindingRecycled.data.binding.currentSessionId,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/project-member-added': {
    stored: projectMemberAdded,
    legacyShapes: [],
    retry: { replayOnly: 'retired request path: Project membership is derived from participation now, so nothing writes it — the apply/validate branches stay for old-ledger replay' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/project-member-removed': {
    stored: projectMemberRemoved,
    legacyShapes: [],
    retry: { replayOnly: 'retired request path: Project membership is derived from participation now, so nothing writes it — the apply/validate branches stay for old-ledger replay' },
    legacy: { normalize: 'none', repair: 'project-inbox-legacy-scope' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/task-checkpoint-recorded': {
    stored: taskCheckpointRecorded,
    legacyShapes: [],
    retry: { replayOnly: 'this slice records Task Context facts through the ledger only; no Host request path yet' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/task-attempt-recorded': {
    stored: taskAttemptRecorded,
    legacyShapes: [],
    retry: { replayOnly: 'this slice records Task Context facts through the ledger only; no Host request path yet' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/task-artifact-recorded': {
    stored: taskArtifactRecorded,
    legacyShapes: [],
    retry: { replayOnly: 'this slice records Task Context facts through the ledger only; no Host request path yet' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/task-rejection-recorded': {
    stored: taskRejectionRecorded,
    legacyShapes: [],
    retry: { replayOnly: 'this slice records Task Context facts through the ledger only; no Host request path yet' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/task-manifest-recorded': {
    stored: taskManifestRecorded,
    legacyShapes: [],
    retry: { replayOnly: 'this slice records Task Context facts through the ledger only; no Host request path yet' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
  'team/member-workspace-joined': {
    stored: memberWorkspaceJoined,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.joinWorkspace({
          requestId: memberWorkspaceJoined.requestId,
          actor: human,
          workspaceId: memberWorkspaceJoined.data.workspaceId,
          memberId: memberWorkspaceJoined.data.memberId,
        })
        expect(out.value.workspaceId, 'the join mapper answers with the stored Workspace').toBe(beta)
        return out
      },
      changed: () => ledger.joinWorkspace({
        requestId: memberWorkspaceJoined.requestId,
        actor: human,
        workspaceId: gamma,
        memberId: memberWorkspaceJoined.data.memberId,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-binding-created': {
    stored: memberBindingCreated,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.createExecutionBinding({
          requestId: memberBindingCreated.requestId,
          actor: hostActor,
          memberId: memberBindingCreated.data.binding.memberId,
          workspaceId: memberBindingCreated.data.binding.workspaceId,
          sessionId: memberBindingCreated.data.binding.currentSessionId,
        })
        expect(out.value.binding, 'the Binding mapper answers with the stored record').toEqual(memberBindingCreated.data.binding)
        return out
      },
      changed: () => ledger.createExecutionBinding({
        requestId: memberBindingCreated.requestId,
        actor: hostActor,
        memberId: memberBindingCreated.data.binding.memberId,
        workspaceId: memberBindingCreated.data.binding.workspaceId,
        sessionId: 'session:protocol-binding-changed' as SessionId,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-binding-replaced': {
    stored: memberBindingReplaced,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.replaceExecutionBinding({
          requestId: memberBindingReplaced.requestId,
          actor: hostActor,
          memberId: memberBindingReplaced.data.binding.memberId,
          workspaceId: memberBindingReplaced.data.binding.workspaceId,
          expectedSessionId: memberBindingReplaced.data.previousSessionId,
          expectedGeneration: memberBindingReplaced.data.previousGeneration,
          sessionId: memberBindingReplaced.data.binding.currentSessionId,
        })
        expect(out.value.binding, 'the replacement mapper answers with the stored record').toEqual(memberBindingReplaced.data.binding)
        return out
      },
      changed: () => ledger.replaceExecutionBinding({
        requestId: memberBindingReplaced.requestId,
        actor: hostActor,
        memberId: memberBindingReplaced.data.binding.memberId,
        workspaceId: memberBindingReplaced.data.binding.workspaceId,
        expectedSessionId: memberBindingReplaced.data.previousSessionId,
        expectedGeneration: memberBindingReplaced.data.previousGeneration,
        sessionId: 'session:protocol-binding-other' as SessionId,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-session-reset-intent': {
    stored: memberSessionResetIntent,
    legacyShapes: [],
    retry: {
      same: async () => ledger.recordMemberSessionResetIntent({
        requestId: 'request:protocol-member-session-reset-intent' as AgentTeamRequestId, actor: hostActor,
        memberId: memberSessionResetIntent.data.memberId, workspaceId: memberSessionResetIntent.data.workspaceId,
        expectedSessionId: memberSessionResetIntent.data.previousSessionId,
        expectedGeneration: memberSessionResetIntent.data.previousGeneration,
        successorSessionId: memberSessionResetIntent.data.successorSessionId,
        droppedInputIds: memberSessionResetIntent.data.droppedInputIds,
        liveBefore: memberSessionResetIntent.data.liveBefore,
        dropped: memberSessionResetIntent.data.dropped,
      }),
      changed: () => ledger.recordMemberSessionResetIntent({
        requestId: 'request:protocol-member-session-reset-intent' as AgentTeamRequestId, actor: hostActor,
        memberId: memberSessionResetIntent.data.memberId, workspaceId: memberSessionResetIntent.data.workspaceId,
        expectedSessionId: memberSessionResetIntent.data.previousSessionId,
        expectedGeneration: memberSessionResetIntent.data.previousGeneration,
        successorSessionId: memberSessionResetIntent.data.successorSessionId,
        droppedInputIds: ['message:protocol-reset-other'],
        liveBefore: memberSessionResetIntent.data.liveBefore,
        dropped: memberSessionResetIntent.data.dropped,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-binding-retired': {
    stored: memberBindingRetired,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.retireExecutionBinding({
          requestId: memberBindingRetired.requestId,
          actor: hostActor,
          memberId: memberBindingRetired.data.binding.memberId,
          workspaceId: memberBindingRetired.data.binding.workspaceId,
          expectedSessionId: memberBindingRetired.data.binding.currentSessionId,
          expectedGeneration: memberBindingRetired.data.binding.generation,
        })
        expect(out.value.binding, 'the retirement mapper answers with the stored record').toEqual(memberBindingRetired.data.binding)
        return out
      },
      changed: () => ledger.retireExecutionBinding({
        requestId: memberBindingRetired.requestId,
        actor: hostActor,
        memberId: memberBindingRetired.data.binding.memberId,
        workspaceId: memberBindingRetired.data.binding.workspaceId,
        expectedSessionId: memberBindingRetired.data.binding.currentSessionId,
        expectedGeneration: memberBindingRetired.data.previousGeneration - 1,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-execution-discarded': {
    stored: memberExecutionDiscarded,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.discardExecutionBinding({
          requestId: memberExecutionDiscarded.requestId,
          actor: hostActor,
          memberId: memberExecutionDiscarded.data.binding.memberId,
          workspaceId: memberExecutionDiscarded.data.binding.workspaceId,
        })
        if ('refused' in out) throw new Error(`expected the stored record, received the refusal '${out.refused}'`)
        expect(out.value.binding, 'the discard mapper answers with the stored record').toEqual(memberExecutionDiscarded.data.binding)
        return out
      },
      changed: () => ledger.discardExecutionBinding({
        requestId: memberExecutionDiscarded.requestId,
        actor: hostActor,
        memberId: memberExecutionDiscarded.data.binding.memberId,
        workspaceId: beta,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-binding-suspended': {
    stored: memberBindingSuspended,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.suspendExecutionBinding({
          requestId: memberBindingSuspended.requestId,
          actor: hostActor,
          memberId: memberBindingSuspended.data.binding.memberId,
          workspaceId: memberBindingSuspended.data.binding.workspaceId,
          expectedSessionId: memberBindingSuspended.data.previousSessionId,
          expectedGeneration: memberBindingSuspended.data.previousGeneration,
        })
        expect(out.value.binding, 'the suspension mapper answers with the stored record').toEqual(memberBindingSuspended.data.binding)
        return out
      },
      changed: () => ledger.suspendExecutionBinding({
        requestId: memberBindingSuspended.requestId,
        actor: hostActor,
        memberId: memberBindingSuspended.data.binding.memberId,
        workspaceId: memberBindingSuspended.data.binding.workspaceId,
        expectedSessionId: memberBindingSuspended.data.previousSessionId,
        expectedGeneration: memberBindingSuspended.data.previousGeneration - 1,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-binding-resumed': {
    stored: memberBindingResumed,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.resumeExecutionBinding({
          requestId: memberBindingResumed.requestId,
          actor: hostActor,
          memberId: memberBindingResumed.data.binding.memberId,
          workspaceId: memberBindingResumed.data.binding.workspaceId,
          expectedSessionId: memberBindingResumed.data.previousSessionId,
          expectedGeneration: memberBindingResumed.data.previousGeneration,
        })
        expect(out.value.binding, 'the resume mapper answers with the stored record').toEqual(memberBindingResumed.data.binding)
        return out
      },
      changed: () => ledger.resumeExecutionBinding({
        requestId: memberBindingResumed.requestId,
        actor: hostActor,
        memberId: memberBindingResumed.data.binding.memberId,
        workspaceId: memberBindingResumed.data.binding.workspaceId,
        expectedSessionId: memberBindingResumed.data.previousSessionId,
        expectedGeneration: memberBindingResumed.data.previousGeneration - 1,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'none' },
  },
  'team/member-workspace-left': {
    stored: memberWorkspaceLeft,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.leaveWorkspace({
          requestId: memberWorkspaceLeft.requestId,
          actor: human,
          workspaceId: memberWorkspaceLeft.data.workspaceId,
          memberId: memberWorkspaceLeft.data.memberId,
        })
        expect(out.value.workspaceId, 'the leave mapper answers with the stored Workspace').toBe(beta)
        expect(out.value.removedAttention, 'the leave mapper answers with its release payload').toEqual([])
        return out
      },
      changed: () => ledger.leaveWorkspace({
        requestId: memberWorkspaceLeft.requestId,
        actor: human,
        workspaceId: gamma,
        memberId: memberWorkspaceLeft.data.memberId,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/project-archived': {
    stored: projectArchived,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.archiveProject({
          requestId: projectArchived.requestId,
          actor: human,
          workspaceId: projectArchived.data.workspaceId,
          projectRef: projectArchived.data.project.projectRef,
        })
        expect(out.value.project.projectRef, 'the archival mapper answers with the stored Project').toBe(projectRef)
        return out
      },
      changed: () => ledger.archiveProject({
        requestId: projectArchived.requestId,
        actor: human,
        workspaceId: gamma,
        projectRef: projectArchived.data.project.projectRef,
      }),
    },
    legacy: { normalize: 'none', repair: 'project-inbox-legacy-scope' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/main-message-posted': {
    stored: mainMessagePosted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.postMainMessage({
          requestId: mainMessagePosted.requestId,
          actor: human,
          workspaceId: alpha,
          projectRef,
          body: mainMessagePosted.data.message.body,
        })
        expect(mappedCommitted(out.value).message.messageRef, 'the post mapper answers with the stored Message').toBe(mainMessagePosted.data.message.messageRef)
        return out
      },
      changed: () => ledger.postMainMessage({
        requestId: mainMessagePosted.requestId,
        actor: human,
        workspaceId: alpha,
        projectRef,
        body: 'a different body under the same request id',
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/main-stream-read': {
    stored: mainStreamRead,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.readMainStream({
          requestId: mainStreamRead.requestId,
          actor: human,
          workspaceId: alpha,
          projectRef,
          readThroughSequence: mainStreamRead.data.readThroughSequence,
        })
        expect(out.value.projectRef, 'the read mapping answers with the Project it derived').toBe(projectRef)
        return out
      },
      changed: () => ledger.readMainStream({
        requestId: mainStreamRead.requestId,
        actor: human,
        workspaceId: alpha,
        projectRef,
        readThroughSequence: 4,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'delta' },
  },
  'team/thread-started': {
    stored: threadStarted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.startThread({
          requestId: threadStarted.requestId,
          actor: human,
          workspaceId: alpha,
          projectRef,
          kind: 'discussion',
          body: threadStarted.data.anchor.body,
        })
        expect(mappedCommitted(out.value).message.messageRef, 'the start mapper answers with the stored anchor').toBe(threadStarted.data.anchor.messageRef)
        return out
      },
      changed: () => ledger.startThread({
        requestId: threadStarted.requestId,
        actor: human,
        workspaceId: alpha,
        projectRef,
        kind: 'task',
        body: threadStarted.data.anchor.body,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/message-sent': {
    stored: messageSent,
    legacyShapes: [],
    retry: { replayOnly: 'retired request path: rules version 1 wrote top-level sends and startThread replaced them, so only old-ledger replay reads it' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/thread-replied': {
    stored: threadReplied,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.reply({
          requestId: threadReplied.requestId,
          actor: human,
          workspaceId: threadReplied.data.workspaceId,
          threadRef: threadReplied.data.thread.threadRef,
          body: threadReplied.data.message.body,
          baseRevision: threadReplied.data.baseRevision,
        })
        expect(mappedCommitted(out.value).message.messageRef, 'the reply mapper answers with the stored Message').toBe(threadReplied.data.message.messageRef)
        return out
      },
      changed: () => ledger.reply({
        requestId: threadReplied.requestId,
        actor: human,
        workspaceId: threadReplied.data.workspaceId,
        threadRef: threadReplied.data.thread.threadRef,
        body: threadReplied.data.message.body,
        baseRevision: threadReplied.data.baseRevision + 1,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/thread-promoted': {
    stored: threadPromoted,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.promoteThread({
          requestId: threadPromoted.requestId,
          actor: human,
          workspaceId: threadPromoted.data.workspaceId,
          threadRef: threadPromoted.data.thread.threadRef,
          baseRevision: threadPromoted.data.baseRevision,
        })
        expect(mappedCommitted(out.value).task.taskRef, 'the promotion mapper answers with the stored Task').toBe(fixtureTask.taskRef)
        return out
      },
      changed: () => ledger.promoteThread({
        requestId: threadPromoted.requestId,
        actor: human,
        workspaceId: threadPromoted.data.workspaceId,
        threadRef: threadPromoted.data.thread.threadRef,
        baseRevision: threadPromoted.data.baseRevision + 1,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/claim-created': {
    stored: claimCreated,
    legacyShapes: [],
    retry: claimRetry(claimCreated, 'claim'),
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/claim-done': {
    stored: claimDone,
    legacyShapes: [],
    retry: claimRetry(claimDone, 'done'),
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/claim-released': {
    stored: claimReleased,
    legacyShapes: [],
    retry: claimRetry(claimReleased, 'release'),
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/task-changed': {
    stored: taskChanged,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.changeTask({
          requestId: taskChanged.requestId,
          actor: human,
          workspaceId: taskChanged.data.workspaceId,
          taskRef: taskChanged.data.task.taskRef,
          action: taskChanged.data.activity.kind as 'accept' | 'close' | 'reopen',
          baseRevision: taskChanged.data.baseRevision,
        })
        expect(mappedCommitted(out.value).task.taskRef, 'the task mapper answers with the stored Task').toBe(fixtureTask.taskRef)
        return out
      },
      changed: () => ledger.changeTask({
        requestId: taskChanged.requestId,
        actor: human,
        workspaceId: taskChanged.data.workspaceId,
        taskRef: taskChanged.data.task.taskRef,
        action: taskChanged.data.activity.kind === 'close' ? 'accept' : 'close',
        baseRevision: taskChanged.data.baseRevision,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/task-accountable-changed': {
    stored: taskAccountableChanged,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.transferTask({
          requestId: taskAccountableChanged.requestId, actor: human, workspaceId: alpha,
          taskRef: fixtureTask.taskRef, target: AGENT_TEAM_HUMAN_MEMBER_ID, baseRevision: 4,
        })
        expect(mappedCommitted(out.value).activity.kind).toBe('transfer')
        return out
      },
      changed: () => ledger.transferTask({
        requestId: taskAccountableChanged.requestId, actor: human, workspaceId: alpha,
        taskRef: fixtureTask.taskRef, target: memberId, baseRevision: 4,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/task-whiteboard-changed': {
    stored: taskWhiteboardChanged,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.writeTaskWhiteboard({
          requestId: taskWhiteboardChanged.requestId, actor: human, workspaceId: alpha,
          taskRef: taskWhiteboardChanged.data.taskRef, baseRevision: taskWhiteboardChanged.data.baseRevision,
          write: taskWhiteboardChanged.data.command,
        })
        expect(mappedCommitted(out.value).whiteboard, 'the whiteboard mapper answers with the stored cells').toEqual(taskWhiteboardChanged.data.whiteboard)
        return out
      },
      changed: () => ledger.writeTaskWhiteboard({
        requestId: taskWhiteboardChanged.requestId, actor: human, workspaceId: alpha,
        taskRef: taskWhiteboardChanged.data.taskRef, baseRevision: taskWhiteboardChanged.data.baseRevision,
        write: { kind: 'define', goal: 'A different promise', gates: [] },
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/reminder-raised': {
    stored: reminderRaised,
    legacyShapes: [],
    retry: { replayOnly: 'Host-internal: event evaluation appends an episode once and deduplicates it by its durable key, so no caller request id can retry or collide' },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'delta' },
  },
  'team/thread-attention-changed': {
    stored: threadAttentionChanged,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.changeAttention({
          requestId: threadAttentionChanged.requestId,
          actor: human,
          workspaceId: threadAttentionChanged.data.workspaceId,
          threadRef: threadAttentionChanged.data.thread.threadRef,
          action: threadAttentionChanged.data.action,
        })
        if (!('thread' in out.value)) throw new Error('expected a Thread Attention result')
        expect(out.value.thread.threadRef, 'the attention mapper answers with the stored Thread').toBe(humanThread)
        return out
      },
      changed: () => ledger.changeAttention({
        requestId: threadAttentionChanged.requestId,
        actor: human,
        workspaceId: threadAttentionChanged.data.workspaceId,
        threadRef: threadAttentionChanged.data.thread.threadRef,
        action: 'unfollow',
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/main-attention-changed': {
    stored: mainAttentionChanged,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.changeAttention({
          requestId: mainAttentionChanged.requestId,
          actor: human,
          workspaceId: mainAttentionChanged.data.workspaceId,
          projectRef: mainAttentionChanged.data.project.projectRef,
          action: mainAttentionChanged.data.action,
        })
        if (!('project' in out.value)) throw new Error('expected a Main stream Attention result')
        expect(out.value.project.projectRef, 'the attention mapper answers with the stored Project').toBe(projectRef)
        return out
      },
      changed: () => ledger.changeAttention({
        requestId: mainAttentionChanged.requestId,
        actor: human,
        workspaceId: mainAttentionChanged.data.workspaceId,
        projectRef: mainAttentionChanged.data.project.projectRef,
        action: 'unfollow',
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/thread-read': {
    stored: threadRead,
    legacyShapes: [threadReadSnapshot],
    retry: {
      same: async () => {
        const out = await ledger.readThread({
          requestId: threadRead.requestId,
          actor: human,
          workspaceId: threadRead.data.workspaceId,
          threadRef: threadReadTargetOf(threadRead.data).threadRef,
        })
        expect(out.value.thread.threadRef, 'the read mapping answers with the picture it derived').toBe(humanThread)
        return out
      },
      changed: () => ledger.readThread({
        requestId: threadRead.requestId,
        actor: human,
        workspaceId: threadRead.data.workspaceId,
        threadRef: memberThread,
      }),
    },
    legacy: { normalize: 'pre-receipt-stamp', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'delta' },
  },
  'team/control-read': {
    stored: controlRead,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.readControlFact({
          requestId: controlRead.requestId,
          actor: memberActor,
          activityRef: controlRead.data.activityRef,
        })
        expect(out.value.facts, 'the read mapping answers with the facts the stored record consumed')
          .toEqual([controlReceipt])
        expect(out.value.access, 'the access statement is derived from today, never stored').toBeTypeOf('string')
        return out
      },
      changed: () => ledger.readControlFact({
        requestId: controlRead.requestId,
        actor: memberActor,
        activityRef: 'activity:protocol-other' as AgentTeamActivityRef,
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'delta' },
  },
  'team/member-removed': {
    stored: memberRemoved,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.removeMember({ requestId: memberRemoved.requestId, actor: human, memberId })
        expect(out.value.member.memberId, 'the removal mapper answers with the stored Member').toBe(memberId)
        expect(out.value.removedAttention, 'the removal mapper answers with its release payload').toEqual([])
        return out
      },
      changed: () => ledger.removeMember({ requestId: memberRemoved.requestId, actor: human, memberId: otherMemberId }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'derived', inbox: 'delta' },
  },
  'team/dm-sent': {
    stored: dmSent,
    legacyShapes: [],
    retry: {
      same: async () => {
        const out = await ledger.sendDm({
          requestId: dmSent.requestId,
          actor: memberActor,
          workspaceId: dmSent.data.workspaceId,
          recipientMemberId: dmSent.data.recipientMemberId,
          body: dmSent.data.body,
        })
        expect(out.value.recipient.memberId, 'the DM mapper answers with the resolved stored recipient').toBe(memberId)
        return out
      },
      changed: () => ledger.sendDm({
        requestId: dmSent.requestId,
        actor: memberActor,
        workspaceId: dmSent.data.workspaceId,
        recipientMemberId: dmSent.data.recipientMemberId,
        body: 'a different dm body',
      }),
    },
    legacy: { normalize: 'none', repair: 'none' },
    intent: { scopes: 'no-op', inbox: 'none' },
  },
}

function claimRetry(claim: Op<'team/claim-created' | 'team/claim-done' | 'team/claim-released'>, action: 'claim' | 'done' | 'release'): RetryCoverage {
  return {
    same: async () => {
      const out = await ledger.changeClaim({
        requestId: claim.requestId,
        actor: memberActor,
        workspaceId: claim.data.workspaceId,
        taskRef: claim.data.task.taskRef,
        action,
        baseRevision: claim.data.baseRevision,
        ...(action === 'claim' ? { direction: claim.data.claim.direction } : { claimRef: claim.data.claim.claimRef }),
      })
      expect(mappedCommitted(out.value).claim.claimRef, 'the claim mapper answers with the stored Claim').toBe(fixtureClaimRef)
      return out
    },
    changed: () => ledger.changeClaim({
      requestId: claim.requestId,
      actor: memberActor,
      workspaceId: claim.data.workspaceId,
      taskRef: claim.data.task.taskRef,
      action,
      baseRevision: claim.data.baseRevision + 1,
      ...(action === 'claim' ? { direction: claim.data.claim.direction } : { claimRef: claim.data.claim.claimRef }),
    }),
  }
}

/** One Project, one enabled Member, and two followed taskless Threads — the projection the fixtures point at. */
async function seedLedger(): Promise<void> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(new MemoryMediaPool()))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const table = domain.table('operations') as unknown as KvTable<AgentTeamOperationId, AgentTeamOperation>
  const refCounts = new Map<string, number>()
  ledger = new AgentTeamLedger(table, {
    ref: kind => {
      const next = (refCounts.get(kind) ?? 0) + 1
      refCounts.set(kind, next)
      return `${kind}:protocol-${next}`
    },
  })
  await ledger.initialize()
  await ledger.addMember({
    requestId: requestId('seed:add-member'),
    actor: human,
    workspaceId: alpha,
    handle: memberHandle,
    description: fixtureMember.description,
    presetId: fixtureMember.presetId,
    projectRefs: [],
    member: fixtureMember, sessionId: fixtureMember.sessionId,
  })
  const created = committedValue(await ledger.createProject({
    requestId: requestId('seed:create-project'),
    actor: human,
    workspaceId: alpha,
    name: fixtureProject.name,
    description: fixtureProject.description,
    memberIds: [memberId],
  }))
  expect(created.project.projectRef, 'seed Project must take the deterministic ref the fixtures pin').toBe(projectRef)
  const fromHuman = committedValue(await ledger.startThread({
    requestId: requestId('seed:human-message'), actor: human, workspaceId: alpha, projectRef, body: 'seed human thread', kind: 'discussion',
  }))
  if (fromHuman.kind !== 'committed') throw new Error(`seed message committed as '${fromHuman.kind}'`)
  expect(fromHuman.thread.threadRef, 'seed Thread must take the deterministic ref the fixtures pin').toBe(humanThread)
  const fromMember = committedValue(await ledger.startThread({
    requestId: requestId('seed:member-message'), actor: human, workspaceId: alpha, projectRef, body: 'seed member thread', kind: 'discussion',
  }))
  if (fromMember.kind !== 'committed') throw new Error(`seed message committed as '${fromMember.kind}'`)
  expect(fromMember.thread.threadRef, 'seed Thread must take the deterministic ref the fixtures pin').toBe(memberThread)
  await followThreadForLegacyRepair(human, humanThread, 'seed:follow-human')
  await followThreadForLegacyRepair(memberActor, memberThread, 'seed:follow-member')
}

async function followThreadForLegacyRepair(actor: AgentTeamHumanActor | AgentTeamMemberActor, threadRef: AgentTeamThreadRef, value: string): Promise<void> {
  if (ledger.attentionStatus(actor, { workspaceId: alpha, threadRef }).attention !== undefined) return
  await ledger.changeAttention({ requestId: requestId(value), actor, workspaceId: alpha, threadRef, action: 'follow' })
}

const cleanups: Array<() => Promise<void>> = []

function committedValue<T>(result: AgentTeamLedgerResult<T>): T {
  if (!result.committed) throw new Error(`seed operation did not commit: ${JSON.stringify(result.value)}`)
  return result.value
}

/** Kinds added after the rename: no record ever carried a Channel spelling of their name. */
const kindsBornAsProject: ReadonlySet<AgentTeamOperation['kind']> = new Set(['team/project-owner-added', 'team/project-owner-removed'])

describe('operation protocol coverage', () => {
  beforeAll(async () => { await seedLedger() })
  afterAll(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

  it.each(Object.entries(protocol))('durable schema round-trips the stored shapes of %s', (kind, row) => {
    for (const shape of [row.stored, ...row.legacyShapes]) {
      const parsed = agentTeamOperationSchema.parse(shape)
      expect(parsed, `${kind}: the durable schema must accept this stored shape unchanged`).toEqual(shape)
      expect(parsed.kind, `${kind}: the schema must map the shape back onto its own kind`).toBe(shape.kind)
    }
  })

  it.each(Object.entries(protocol))('the legacy Channel spelling of %s decodes to the same record', (kind, row) => {
    for (const shape of [row.stored, ...row.legacyShapes]) {
      const channelSpelled: unknown = JSON.parse(JSON.stringify(shape)
        .replace(/"team\/project-/g, kindsBornAsProject.has(shape.kind) ? '"team/project-' : '"team/channel-')
        .replace(/"project(Ref|Refs)?":/g, '"channel$1":')
        .replace(/"project:/g, '"channel:'))
      expect(agentTeamOperationSchema.parse(channelSpelled), `${kind}: both spellings must replay as one record`).toEqual(agentTeamOperationSchema.parse(shape))
    }
  })

  it('rejects a record that holds both spellings of one field', () => {
    const stored = row('team/project-member-added').stored as Extract<AgentTeamOperation, { kind: 'team/project-member-added' }>
    const ambiguous = { ...stored, data: { ...stored.data, channelRef: stored.data.projectRef } }
    expect(agentTeamOperationSchema.safeParse(ambiguous).success, 'two spellings of one field must not silently merge').toBe(false)
  })

  it.each(Object.entries(protocol))('same-request comparison and result mapping cover %s', async (kind, row) => {
    const coverage = row.retry
    if ('replayOnly' in coverage) {
      expect(coverage.replayOnly.trim().length, `${kind}: a replay-only row must state why no request path covers it`).toBeGreaterThan(0)
      return
    }
    internals(ledger).state.byRequest.set(row.stored.requestId, row.stored)
    const resolved = await coverage.same()
    expect(resolved.committed, `${kind}: a same-request retry must resolve the stored record, not commit again`).toBe(false)
    expect(receiptOf(resolved.value).operationId, `${kind}: the retry must answer with the stored record's receipt`).toBe(row.stored.operationId)
    if (coverage.changedOutcome === 'resolved-conflict') {
      const value = await coverage.changed()
      const carried = value as { readonly kind?: string; readonly value?: { readonly kind?: string } }
      expect(carried.value?.kind ?? carried.kind, `${kind}: a mutated payload under the same request id must resolve as the declared outcome`).toBe('conflict')
    } else {
      await expect(coverage.changed(), `${kind}: a mutated payload under the same request id must collide`).rejects.toThrow(collision)
    }
  })

  it.each(Object.entries(protocol))('declared legacy load policy holds for %s', (kind, row) => {
    const normalize = (shape: AgentTeamOperation): AgentTeamOperation => internals(ledger).normalizeOperation(shape, new Map(), new Map())
    const repair = (shape: AgentTeamOperation): AgentTeamOperation => internals(ledger).repairLegacyProjectCleanup(shape, internals(ledger).state)
    // The current stored shape is never rewritten on decode: normalization only
    // touches the pre-receipt shapes of an older format.
    expect(normalize(row.stored), `${kind}: normalize must leave the current stored shape untouched`).toEqual(row.stored)
    for (const shape of row.legacyShapes) {
      const decoded = normalize(shape)
      if (row.legacy.normalize === 'pre-receipt-stamp') {
        expect(decoded, `${kind}: the declared legacy shape must be stamped on load`).not.toEqual(shape)
      } else {
        expect(decoded, `${kind}: normalize must leave this legacy shape untouched`).toEqual(shape)
      }
    }
    if (row.legacy.normalize === 'pre-receipt-stamp') {
      expect(row.legacyShapes.length, `${kind}: a stamping policy must name the legacy shape it stamps`).toBeGreaterThan(0)
    }
    for (const shape of [row.stored, ...row.legacyShapes]) {
      const fixed = repair(shape)
      if (row.legacy.repair === 'project-inbox-legacy-scope') {
        expect(fixed, `${kind}: the legacy project-scoped inbox must be repaired to the current Thread scope`).not.toEqual(shape)
      } else {
        expect(fixed, `${kind}: prior-projection repair must leave this kind untouched`).toEqual(shape)
      }
    }
  })

  it.each(Object.entries(protocol))('declared scope and Inbox intent holds for %s', (kind, row) => {
    for (const shape of [row.stored, ...row.legacyShapes]) {
      const parsed = agentTeamOperationSchema.parse(shape)
      const scopes = ledger.changeScopesOf(parsed)
      if (row.intent.scopes === 'wake-all') {
        expect(scopes, `${kind}: declared wake-all must derive no scopes at all`).toBeUndefined()
      } else if (row.intent.scopes === 'no-op') {
        expect(scopes, `${kind}: a declared no-op must derive an explicit empty scope list`).toEqual([])
      } else {
        expect(scopes, `${kind}: derived scopes must stay scope objects`).not.toBeUndefined()
        const derived = scopes as readonly AgentTeamChangeScope[]
        expect(derived.length, `${kind}: a derived-scopes kind must wake at least one scope on this Team`).toBeGreaterThan(0)
        for (const scope of derived) expect(['workspace', 'project', 'thread'], `${kind}: scope kinds`).toContain(scope.kind)
      }
      expect('inbox' in parsed.data, `${kind}: declared Inbox intent`).toBe(row.intent.inbox === 'delta')
    }
  })

  it('rejects a stored kind no protocol row and no schema declare', () => {
    const alien = { ...row('team/dm-sent').stored, kind: 'team/protocol-uncovered' }
    expect(agentTeamOperationSchema.safeParse(alien).success, 'an unlisted kind must fail the durable schema').toBe(false)
  })

  it('rejects stored fields no protocol row declares', () => {
    const stored = row('team/initialized').stored
    expect(agentTeamOperationSchema.safeParse({ ...stored, protocolField: 'uncovered' }).success,
      'an unlisted top-level field must fail the durable schema').toBe(false)
    expect(agentTeamOperationSchema.safeParse({ ...stored, data: { ...stored.data, protocolField: 'uncovered' } }).success,
      'an unlisted data field must fail the durable schema').toBe(false)
  })
})

function row<K extends AgentTeamOperation['kind']>(kind: K): ProtocolRow {
  return protocol[kind]
}

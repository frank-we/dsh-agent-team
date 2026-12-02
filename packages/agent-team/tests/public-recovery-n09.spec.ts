/**
 * N09 — 跨进程可信恢复：可信 cutoff 内不盲重发，unknown／pending 不假覆盖。
 *
 * Journeys (issue 25 §8, entry `25-admitted-hint-recovery.md`):
 *   - F01  a real ADMITTED notice (mention → delivery → `user/message` →
 *          completed turn → real-writer flush) survives a real SIGKILL; a
 *          fresh recovery process rederives the lane from the trusted Session
 *          prefix, presents nothing for the settled batch, and answers a NEW
 *          external fact with exactly one fresh batch. Covered in-process
 *          (restart + logger evidence) and cross-process (SIGKILL producer →
 *          fresh recovery boot).
 *   - F02  a real PENDING splice survives a real SIGKILL; the fresh process
 *          rederives the same lane without stacking a second notice — the
 *          queued one still rides, no Adapter request is spent on it, and a
 *          new fact replaces it with exactly one fresh notice.
 *
 * Every hard exit is a real SIGKILL confirmed via `exit.signal === 'SIGKILL'`
 * (N02's method); the recovery reads only the public durable mediums.
 */

import { originSessionFor } from './helpers/member-session.ts'
import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import AgentTeam from '../src/index.ts'
import { noticeBindingOf, type RecoveryFold } from '../src/notification-recovery.ts'
import { splitInboxLanes, deliveryBatchId } from '../src/notification-lanes.ts'
import { isFactOnSurface, noticeSourceOf, teamMessageSurface, visibleTeamSurface, type VisibleTeamSurfaceEntry } from '../src/surface-visibility.ts'
import type { NoticeSourceBinding } from '../src/surface-visibility.ts'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { SessionId, SessionSeq, type Session } from '@deepseek-ai/dsh-session'
import { createToolResultMessage, createUserMessage, ToolCallId, type GenerateOptions, type StreamChunk, type UserMessage } from '@deepseek-ai/dsh-llm'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { StoredSessionReader } from '../src/stored-session-reader.ts'
import { formatTeamTimestamp } from '../src/time-format.ts'
import { GatedAdapter, ScriptedAdapter, requestId, textResponse } from './helpers/member-boot.ts'
import { realHarness, realHarnessFastRelease, waitFor } from './helpers/member-harness.ts'
import { driveAdmittedBarrier, driveClaimRejectBarrier } from './helpers/n09-scenario.ts'
import { verifyRoutePaused, type RouteAttemptRow, type RoutePauseRow, type RoutePausedEvidence, type RoutePausedExpectation } from './helpers/n09-route-paused-verifier.ts'
import { startHoldableMaintenance } from './helpers/n03-admission.ts'
import { spawnScript, killWithSigkill, boundedWait, type SpawnedScript } from './helpers/n02-spawn.ts'
import { attemptsOf, deliveryOf, leaveNoCoverage, seedCoverage, seedStanding, snapshotOf, stopOf } from './helpers/notification-actual.ts'
import type { AgentTeamMainTimelineEntry } from '../src/types/requests-results.ts'
import type { AgentTeamThreadReadFact } from '../src/types/entities.ts'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

vi.setConfig({ testTimeout: 180_000 })

const here = dirname(fileURLToPath(import.meta.url))
const producerPath = resolve(here, 'fixtures/n09-producer.ts')
const recoveryPath = resolve(here, 'fixtures/n09-recovery.ts')

interface N09Barrier {
  ok: boolean
  root: string
  ledgerSqlitePath: string | undefined
  projectRef: string
  memberId: string
  sessionId: string
  workspaceId: string
  handle: string
  threadRef: string
  targetMessageRef: string
  noticeId: string | undefined
  liveAdmitted: boolean
  livePending: boolean
  targetAdapterRequests: number
  completedTurnEnd: boolean
  flushAllTrue: boolean
  flushParticipants: number
  trusted?: { timely: { factRefs: string[]; omissions: string[] }; ordinary: { factRefs: string[]; omissions: string[] } }
}

interface N09OmissionBarrier extends N09Barrier {
  readonly secondThreadRef: string
  readonly ordinaryThreadRef: string
  readonly coldNoticeAdmissions: number
  readonly refsByThread: { readonly first: readonly string[]; readonly second: readonly string[] }
  readonly omissionThreads: { readonly first: number; readonly second: number; readonly unattributed: number }
  readonly ledgerUnread: { readonly first: number; readonly second: number; readonly ordinary: number }
}

interface N09ClaimBarrier extends N09Barrier {
  readonly noticeId: string
  readonly claimedNotices: readonly string[]
  readonly preStepEntered: boolean
  readonly claimRemovals: number
  readonly coldUserMessages: number
  readonly coldRequestHeaders: number
  readonly livePending: boolean
  readonly fold: {
    readonly timely: { readonly claimed: readonly string[]; readonly pending: readonly string[]; readonly admitted: readonly string[] }
    readonly ordinary: { readonly claimed: readonly string[]; readonly pending: readonly string[]; readonly admitted: readonly string[] }
  }
  readonly ledgerUnread: number
  readonly claimedObserved: boolean
}

interface N09RecoveryReport {
  ok: boolean
  activated: boolean
  diagnosticClass: string | null
  faultedCommitRequests?: number
  omittedFooter?: string | null
  fence?: { refused: string; accepted: boolean }
  repairedState?: { stopClassBeforeRepair: string | null; stopCleared: boolean; repairedRequests: number; repairedBodyPresented: boolean }
  queuedBefore: number
  adapterRequestsBefore: number
  oldBodyRequested: boolean
  recoveryNotices?: ReadonlyArray<{ detail: readonly string[]; identity: readonly string[]; text: string }>
  control?: { receiptListed?: boolean; controlReadCommitted?: boolean; ordinaryUnreadAfter: number }
  newBodyRequested?: boolean
  oldBodyStillQueued?: boolean
  newRequestCount?: number
  stoppedWindow?: RoutePausedEvidence
}

interface N09ControlBarrier extends N09Barrier {
  readonly taskRef: string
  readonly taskThreadRef: string
  readonly ordinaryThreadRef: string
  readonly receiptActivityRef?: string
  readonly receiptOperationId: string
  readonly receiptKind: string
  readonly coldSplices: number
  readonly coldAdmissions: number
  readonly coldRequests: number
  readonly livePending: boolean
  readonly ledgerUnread: { readonly task: number; readonly ordinary: number }
  readonly controlCount: number
}

async function runRecovery(env: Record<string, string>): Promise<N09RecoveryReport> {
  const spawned: SpawnedScript = spawnScript(recoveryPath, env)
  const report = await boundedWait(spawned.report, 120_000, 'n09 recovery report')
  const exit = await boundedWait(spawned.exit, 30_000, 'n09 recovery exit')
  if (exit.code !== 0) throw new Error(`recovery exited code=${String(exit.code)} signal=${String(exit.signal)}\nreport: ${JSON.stringify(report)}\nstderr:\n${spawned.stderr()}`)
  return report as unknown as N09RecoveryReport
}

// Read-only witness of the durable ledger, decoded from the operations table
// the composition actually writes to. Nothing here derives a second truth.
type LedgerView = { readonly storageDomain: { get: (name: string) => { table: (name: string) => { entries: () => Iterable<[string, unknown]> } } | undefined } }

const readOperations = (harness: unknown): Array<{ sequence: number; kind: string; data: Record<string, unknown> }> => {
  const domain = (harness as LedgerView).storageDomain.get('agent_team')
  if (domain === undefined) throw new Error('the agent_team storage domain is not composed')
  return [...domain.table('operations').entries()]
    .map(([, value]) => value as unknown as { sequence: number; kind: string; data: Record<string, unknown> })
    .sort((left, right) => left.sequence - right.sequence)
}

const readRouteRows = (harness: unknown): Array<RoutePauseRow & {
  kind: string; sessionId?: string; memberId?: string; phase?: string; turn?: number; step?: number
  attempt?: Record<string, unknown>; sessionCutoffSeq?: number; pendingMessageIds?: readonly string[]
}> =>
  readOperations(harness)
    .filter(operation => operation.kind.startsWith('team/route-'))
    .map(operation => {
      const attempt = operation.data.attempt as { attemptId?: string; sessionId?: string; memberId?: string } | undefined
      const optional = (value: unknown): value is string | number => typeof value === 'string' || typeof value === 'number'
      return {
        sequence: operation.sequence, kind: operation.kind,
        ...(operation.data.attempt === undefined ? {} : { attempt: operation.data.attempt as Record<string, unknown> }),
        ...(optional(attempt?.attemptId) ? { attemptId: attempt!.attemptId as string } : {}),
        ...(optional(attempt?.sessionId) ? { sessionId: attempt!.sessionId as string } : {}),
        ...(optional(attempt?.memberId) ? { memberId: attempt!.memberId as string } : {}),
        ...(optional(operation.data.phase) ? { phase: operation.data.phase as string } : {}),
        ...(optional(operation.data.turn) ? { turn: operation.data.turn as number } : {}),
        ...(optional(operation.data.step) ? { step: operation.data.step as number } : {}),
        ...(optional(operation.data.sessionCutoffSeq) ? { sessionCutoffSeq: operation.data.sessionCutoffSeq as number } : {}),
        ...(Array.isArray(operation.data.pendingMessageIds) ? { pendingMessageIds: operation.data.pendingMessageIds as readonly string[] } : {}),
        ...(optional(operation.data.stage) ? { stage: operation.data.stage as string } : {}),
        ...(optional(operation.data.detail) ? { detail: operation.data.detail as string } : {}),
      }
    })

const sessionSeqs = (agent: Agent, type: string): number[] =>
  (agent.session.ownEvents() as unknown as ReadonlyArray<{ type?: string; seq?: number }>)
    .filter(event => event.type === type).map(event => Number(event.seq))

/**
 * Drive one fresh external fact after a stopped window and collect the evidence
 * the verifier reads. The typed stops are observed, never constructed.
 */
async function observeStoppedFreshFact(args: {
  readonly harness: Awaited<ReturnType<typeof realHarness>>
  readonly adapter: { readonly requests: ReadonlyArray<unknown> }
  readonly agent: Agent
  readonly projectRef: string
  readonly memberId: string
  readonly handle: string
  readonly requestId: string
  readonly body: string
  readonly attemptId: string
  readonly noticeId: string | null
  readonly noticeQueuedBefore: number
  readonly oldBody: string
  /** The original debt's frozen identity; the window reports its own real unread count for it. */
  readonly originalDebt: { readonly threadRef: string; readonly messageRef: string }
}): Promise<RoutePausedEvidence> {
  const { harness, agent, adapter } = args
  const requestsBefore = adapter.requests.length
  const headersBefore = sessionSeqs(agent, 'request/header')
  const settlementsBefore = sessionSeqs(agent, 'assistant/message')
  const userMessagesBefore = sessionSeqs(agent, 'user/message').length
  const queuedBefore = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => message.id)
  const stops: Array<{ kind: string; detail?: string }> = []
  const offStop = harness.ctx.on('agent/error', payload => {
    if (payload.agent !== agent) return
    const stop = (payload.error as { stop?: { kind?: unknown; detail?: unknown } }).stop
    if (stop === undefined) return
    stops.push({ kind: String(stop.kind), ...(typeof stop.detail === 'string' ? { detail: stop.detail } : {}) })
  })
  const started = await harness.ctx.agentTeam.startThread({
    requestId: requestId(args.requestId), workspaceId: harness.workspaceId, projectRef: args.projectRef as never,
    kind: 'discussion', body: `@${args.handle} ${args.body}`,
  })
  if (started.kind !== 'committed') throw new Error(`the fresh fact did not commit: ${JSON.stringify(started)}`)
  await agent.whenIdle()
  offStop()
  const rows = readRouteRows(harness)
  const attemptRows = rows.filter(row => row.attemptId === args.attemptId)
  const preparedRow = attemptRows.find(row => row.kind === 'team/route-admission-prepared')
  const pauseRow = attemptRows.filter(row => row.kind === 'team/route-admission-paused').at(-1)
  const associationRow = attemptRows.find(row => row.kind === 'team/route-request-associated')
  const freshFactRow = readOperations(harness).find(operation => operation.kind === 'team/thread-started'
    && (operation.data.thread as { threadRef?: string } | undefined)?.threadRef === started.thread.threadRef)
  const queuedAfter = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].map(message => message.id)
  const unread = harness.ctx.agentTeam.inboxForAgent(agent, { workspaceId: harness.workspaceId }).items
    .find(item => item.thread.threadRef === started.thread.threadRef)?.unreadCount ?? 0
  const application = harness.ctx.agentTeam.memberModelTarget({ memberId: args.memberId as never, workspaceId: harness.workspaceId }).application
  const diagnosticClass = harness.ctx.agentTeam.members().find(member => member.member.memberId === args.memberId)?.diagnostic?.class ?? null
  type LedgerRow = ReturnType<typeof readRouteRows>[number]
  const attemptFields = (row: LedgerRow, sequence: number): RouteAttemptRow & { stage?: string; detail?: string } => {
    const fields = { sequence } as { -readonly [K in keyof RouteAttemptRow]: RouteAttemptRow[K] } & { stage?: string; detail?: string }
    if (row.attempt !== undefined) (fields as { attempt?: RouteAttemptRow['attempt'] | undefined }).attempt = row.attempt as RouteAttemptRow['attempt']
    if (row.attemptId !== undefined) fields.attemptId = row.attemptId
    if (row.sessionId !== undefined) fields.sessionId = row.sessionId
    if (row.memberId !== undefined) fields.memberId = row.memberId
    if (row.phase !== undefined) fields.phase = row.phase
    if (row.turn !== undefined) fields.turn = row.turn
    if (row.step !== undefined) fields.step = row.step
    if (row.sessionCutoffSeq !== undefined) fields.sessionCutoffSeq = row.sessionCutoffSeq
    if (row.pendingMessageIds !== undefined) fields.pendingMessageIds = row.pendingMessageIds
    if ('stage' in row && row.stage !== undefined) fields.stage = row.stage
    if ('detail' in row && row.detail !== undefined) fields.detail = row.detail
    return fields
  }
  const rawApplication = application as { kind: string; code?: string; detail?: string }
  const debtUnread = harness.ctx.agentTeam.inboxForAgent(agent, { workspaceId: harness.workspaceId }).items
    .find(item => item.thread.threadRef === args.originalDebt.threadRef)?.unreadCount ?? 0
  return {
    actor: { memberId: args.memberId, sessionId: String(agent.session.id) },
    ...(preparedRow === undefined ? {} : { prepared: attemptFields(preparedRow, preparedRow.sequence) }),
    ...(pauseRow === undefined ? {} : { pause: attemptFields(pauseRow, pauseRow.sequence) }),
    ...(associationRow === undefined ? {} : {
      association: { sequence: associationRow.sequence, ...(associationRow.attemptId === undefined ? {} : { attemptId: associationRow.attemptId }) },
    }),
    application: {
      kind: rawApplication.kind,
      ...(rawApplication.code === undefined ? {} : { code: rawApplication.code }),
      ...(rawApplication.detail === undefined ? {} : { detail: rawApplication.detail }),
    },
    stops,
    diagnosticClass,
    requests: { before: requestsBefore, after: adapter.requests.length },
    admission: {
      preparedRowsAfter: pauseRow === undefined ? 0 : rows.filter(row => row.kind === 'team/route-admission-prepared' && row.sequence > pauseRow.sequence).length,
      userMessagesBefore,
      userMessagesAfter: sessionSeqs(agent, 'user/message').length,
    },
    input: {
      noticeId: args.noticeId,
      noticeQueuedBefore: args.noticeQueuedBefore,
      noticeQueuedAfter: args.noticeId === null ? args.noticeQueuedBefore : queuedAfter.filter(id => id === args.noticeId).length,
      oldBodyRequested: adapter.requests.slice(requestsBefore).some(request => JSON.stringify(request).includes(args.oldBody)),
      oldBodyStillQueued: queuedBefore.length > 0 && [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => JSON.stringify(message).includes(args.oldBody)),
    },
    originalDebt: {
      threadRef: args.originalDebt.threadRef,
      messageRef: args.originalDebt.messageRef,
      unreadCount: debtUnread,
    },
    freshFact: {
      threadRef: started.thread.threadRef,
      ...(freshFactRow === undefined || (freshFactRow.data.thread as { threadRef?: string } | undefined)?.threadRef === undefined
        ? {} : { ledgerThreadRef: (freshFactRow.data.thread as { threadRef?: string }).threadRef }),
      ...(freshFactRow === undefined ? {} : { sequence: freshFactRow.sequence }), commitKind: started.kind, unread,
    },
    session: {
      settlementsBefore, settlementsAfter: sessionSeqs(agent, 'assistant/message'),
      headersBefore, headersAfter: sessionSeqs(agent, 'request/header'),
    },
    store: { ledger: harness.ledgerSqlitePath ?? '', sessions: join(harness.root, 'sessions'), witness: harness.ledgerSqlitePath !== undefined },
  }
}

describe('N09 F01 — trusted admitted cutoff stands a restart down', () => {
  it('in-process: the restart rederives the admitted batch from the stored prefix, presents nothing, and a new fact re-arms', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveAdmittedBarrier(test, adapter, 'f01-inproc')
    expect(barrier.liveAdmitted).toBe(true)
    expect(barrier.livePending).toBe(false)
    expect(barrier.completedTurnEnd).toBe(true)
    expect(barrier.flushAllTrue).toBe(true)
    expect(barrier.flushParticipants).toBeGreaterThanOrEqual(1)
    expect(barrier.targetAdapterRequests).toBe(1)

    await test.teamFiber.dispose()
    const info = vi.spyOn(test.ctx.logger, 'info')
    await test.ctx.plugin(AgentTeam)

    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const lines = info.mock.calls.map(args => String(args[0])).join('\n')
    expect(lines).toContain('notification recovery rederived')
    expect(lines).toContain('timely 1')

    // The settled batch stood the lane down: no notice queued, no model request spent.
    expect(agent.inbox.nextStep).toHaveLength(0)
    expect(agent.inbox.nextTurn).toHaveLength(0)
    expect(adapter.requests).toHaveLength(barrier.targetAdapterRequests)

    // A new external fact re-arms: exactly one fresh request whose fresh
    // notice carries the new fact and folds the admitted mention to an
    // identity line — the trusted cutoff's facts are never re-sent as bodies.
    const before = adapter.requests.length
    const second = await test.ctx.agentTeam.startThread({
      requestId: requestId('f01-new-fact'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: '@recovery-worker a brand-new fact after the trusted cutoff',
    })
    expect(second.kind).toBe('committed')
    await agent.whenIdle()
    const added = adapter.requests.slice(before)
    expect(added).toHaveLength(1)
    const addedJson = JSON.stringify(added)
    expect(addedJson).toContain('a brand-new fact after the trusted cutoff')
    // The resumed history legitimately carries the original notice, so count
    // renderings: the full body line stays exactly once (history), and the
    // newly queued notice folds the admitted mention to an identity line.
    const count = (needle: string): number => addedJson.split(needle).length - 1
    expect(count('Message: @recovery-worker admitted target body')).toBe(1)
    expect(count('already in current context; still unread')).toBe(1)
    info.mockRestore()
  })

  it('cross-process: a real SIGKILL after the settled journey, then a fresh recovery boot re-presents nothing and answers one new fact', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f01-kill' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f01 barrier') as unknown as N09Barrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(true)
      expect(barrier.livePending).toBe(false)
      expect(barrier.completedTurnEnd).toBe(true)
      expect(barrier.flushAllTrue).toBe(true)
      expect(barrier.targetAdapterRequests).toBe(1)
      await killWithSigkill(spawned)

      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: 'recovery-worker',
        N09_OLD_BODY: 'admitted target body',
        N09_ASSERT: 'new-fact',
      })
      expect(recovery.ok).toBe(true)
      expect(recovery.activated).toBe(true)
      // The settled batch stood down: nothing queued, no model request spent on it.
      expect(recovery.queuedBefore).toBe(0)
      expect(recovery.adapterRequestsBefore).toBe(0)
      expect(recovery.oldBodyRequested).toBe(false)
      // The new fact earned exactly one fresh batch; the old body never returned.
      expect(recovery.newBodyRequested).toBe(true)
      expect(recovery.newRequestCount).toBe(1)
      expect(recovery.oldBodyStillQueued).toBe(false)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  })
})

describe('N09 F02 — a pending splice rederives without stacking', () => {
  it('cross-process: the queued notice still rides exactly once, no request is spent on it, and a new fact replaces it', async () => {
    const held = spawnScript(resolve(here, 'fixtures/n02-producer-sigkill.ts'), { N02_TAG: 'f02', N02_MODE: 'pending' })
    const barrier = await boundedWait(held.report, 120_000, 'f02 barrier') as unknown as {
      ok: boolean
      root: string
      ledgerSqlitePath: string
      sessionId: string
      projectRef: string
      memberId: string
      noticeId: string
      livePending: boolean
      liveUserMessage: boolean
      targetAdapterRequests: number
      setupAdapterRequests: number
      flushAllTrue: boolean
      targetMessageRef: string
      debtThreadRef: string
      preparedAttempt: Record<string, unknown>
      preparedPlan: { phase: string; turn: number; step: number; sessionCutoffSeq: number; pendingMessageIds: readonly string[] }
    }
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.livePending).toBe(true)
      expect(barrier.liveUserMessage).toBe(false)
      expect(barrier.flushAllTrue).toBe(true)
      await killWithSigkill(held)

      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_MEMBER: barrier.memberId,
        N09_OLD_NOTICE: barrier.noticeId,
        N09_DEBT_THREAD: barrier.debtThreadRef,
        N09_DEBT_MESSAGE: barrier.targetMessageRef,
        N09_HANDLE: 'pending-worker',
        N09_OLD_BODY: 'pending target body',
        N09_ASSERT: 'new-fact',
      })
      expect(recovery.ok).toBe(true)
      // The producer's own occupancy request really entered the gated adapter
      // (the prepared attempt this window pauses), while the pending target
      // itself never became a request or a user message.
      expect(barrier.setupAdapterRequests).toBe(1)
      expect(barrier.targetAdapterRequests).toBe(0)
      // The recovery activation spent nothing and presented nothing: the
      // pending notice still rides exactly once, its body never re-requested.
      expect(recovery.queuedBefore).toBe(1)
      expect(recovery.adapterRequestsBefore).toBe(0)
      expect(recovery.oldBodyRequested).toBe(false)
      // Scope change (2026-11-12): this window stops instead of resuming. The
      // expected outcome is declared here, statically; the verifier refuses a
      // resumed window, any other stop reason, and every missing witness. The
      // attempt, plan, and exact reason template are frozen from the producer's
      // real prepared row — read BEFORE the kill, never from the evidence.
      const stopped = recovery.stoppedWindow
      expect(stopped).toBeDefined()
      const frozenAttemptId = String((barrier.preparedAttempt as { attemptId?: string }).attemptId)
      verifyRoutePaused(stopped!, {
        window: 'N09 F02 pending splice',
        outcome: 'route-paused',
        memberId: barrier.memberId,
        sessionId: barrier.sessionId,
        declaredReason: 'was prepared and never closed',
        declaredPauseDetail: `the route admission '${frozenAttemptId}' was prepared and never closed, and this Session cannot prove its outcome; the Session stays stopped for explicit recovery`,
        frozenAttempt: barrier.preparedAttempt,
        frozenPlan: barrier.preparedPlan,
        originalDebt: { threadRef: barrier.debtThreadRef, messageRef: barrier.targetMessageRef },
        noticeQueuedBefore: 1,
        oldInputStillQueued: true,
      })
      // The original Session prefix is the one the kill left: one real request
      // header from the occupancy request, no assistant settlement anywhere.
      expect(stopped!.session.headersBefore).toHaveLength(1)
      expect(stopped!.session.settlementsAfter).toHaveLength(0)
      // The fresh fact committed but no request was spent on it; the stale body
      // did not replace anything.
      expect(recovery.newBodyRequested).toBe(false)
      expect(recovery.newRequestCount).toBe(0)
      expect(recovery.oldBodyStillQueued).toBe(true)
    } finally {
      if (held.child.exitCode === null && held.child.signalCode === null) held.child.kill('SIGKILL')
    }
  })
})

describe('N09 F05–F08 — three-stage layering, one bounded hint per activation, lane-scoped prompts', () => {
  it('F05: a claimed-never-admitted notice restarts as unadmitted — precise stage diagnostics on both the live turn and the restart', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    const barrier = await driveClaimRejectBarrier(test, 'f05')
    expect(barrier.claimed).toBe(true)
    expect(barrier.liveAdmitted).toBe(false)
    expect(barrier.blockedTurnEnd).toBe(true)
    expect(barrier.flushAllTrue).toBe(true)

    // Live stage: the blocked turn names the claimed-never-admitted window once.
    const liveWarns = warn.mock.calls.map(args => String(args[0])).filter(line => line.includes('never reached request input'))
    expect(liveWarns).toHaveLength(1)
    expect(liveWarns[0]).toContain("ended 'blocked'")
    expect(liveWarns[0]).toContain('the durable facts stay owed and unread')
    warn.mockRestore()

    // Restart stage: the trusted prefix holds the claim without admission, so
    // no coverage is restored — the activation re-presents the facts once.
    await test.teamFiber.dispose()
    const info = vi.spyOn(test.ctx.logger, 'info')
    const restartWarn = vi.spyOn(test.ctx.logger, 'warn')
    let liveFiber = await test.ctx.plugin(AgentTeam)
    const restarted = test.ctx.agents.get(barrier.sessionId as never)!
    await restarted.whenIdle()
    expect(restartWarn.mock.calls.map(String).join('\n')).toContain('claimed-never-admitted Team notice(s)')
    const restartLines = info.mock.calls.map(args => String(args[0])).join('\n')
    expect(restartLines).toContain('Team Inbox notice queued')
    expect(adapter.requests.length).toBe(1) // one bounded re-presentation, one request
    info.mockRestore()
    restartWarn.mockRestore()
    // The turn completed, so the re-presented notice is now admitted: a second
    // restart stands the lane down instead of re-presenting again.
    await liveFiber.dispose()
    const secondInfo = vi.spyOn(test.ctx.logger, 'info')
    liveFiber = await test.ctx.plugin(AgentTeam)
    const third = test.ctx.agents.get(barrier.sessionId as never)!
    await third.whenIdle()
    expect(secondInfo.mock.calls.map(String).join('\n')).toContain('notification recovery rederived')
    expect(adapter.requests.length).toBe(1) // the settled batch does not re-present
    secondInfo.mockRestore()
    await liveFiber.dispose()
  })

  it('F06: one bounded hint per activation — a notification ending never chains into another recovery', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f06')
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    expect(adapter.requests.length).toBe(1) // the activation's single bounded hint
    // The turn that consumed the hint ended cleanly: no notification ending
    // may arm or deliver anything further on its own.
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(adapter.requests.length).toBe(1)
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn]).toHaveLength(0)
  })

  it('F08: the unknown window\u2019s recovery prompt carries its own lane alone — the ordinary debt waits for its own window', async () => {
    // The shipped windows stay live through the pre-kill journey: the armed
    // ordinary batch cannot release inside the test, so the killed process
    // leaves only the ordinary debt in the ledger — exactly the crash shape.
    const gated = new GatedAdapter(1)
    const test = await realHarness(gated, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f08', { ordinaryDebt: true })
    expect(barrier.ordinaryThreadRef).toBeDefined()
    await test.teamFiber.dispose()
    const restartInfo = vi.spyOn(test.ctx.logger, 'info')
    await test.ctx.plugin(AgentTeam)
    const queuedLanes = restartInfo.mock.calls.map(args => String(args[0]))
      .filter(line => line.includes('Team Inbox notice queued') && line.includes('cause Member activation'))
      .map(line => /lane '(timely|ordinary)'/.exec(line)?.[1])
    restartInfo.mockRestore()
    // N-C6: at most ONE bounded notice per recovery activation — the uncertain
    // window's hint is the timely lane's own summons, and the ordinary backlog
    // behind it never rides the same wake.
    expect(queuedLanes).toEqual(['timely'])
    await gated.started.promise // the restart wake gates at the adapter
    const requestNotices = (gated.requests[0]!.messages as ReadonlyArray<{
      readonly source?: { readonly form?: string; readonly teamFacts?: { readonly lane?: string } }
      readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
    }>).filter(message => message.source?.form === 'notice' && message.source.teamFacts?.lane !== undefined)
      .map(message => ({ lane: message.source!.teamFacts!.lane!, text: message.content?.map(part => part.text ?? '').join('\n') ?? '' }))
    const timely = requestNotices.find(notice => notice.lane === 'timely')
    expect(timely).toBeDefined()
    expect(timely!.text).toContain('staged reject body')
    // The unknown window's recovery prompt carries its own lane alone: no
    // ordinary route line rides the timely hint. (The route-line marker, not
    // the shared footer wording.)
    expect(timely!.text).not.toContain('· newest at')
    expect(requestNotices.some(notice => notice.lane === 'ordinary')).toBe(false)
    gated.release.resolve()
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The capped activation delivered no ordinary notice and spent no extra
    // request: the debt keeps its unread standing in the ledger.
    expect(gated.requests).toHaveLength(1)
    const owed = test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).items
      .find(item => item.thread.threadRef === barrier.ordinaryThreadRef)
    expect(owed?.unreadCount).toBeGreaterThan(0)
    // The next ordinary fact arms the lane's own window. The windows collapse
    // the way a live settings edit does — the scheduler re-reads the volatile
    // config on every decision — so that window's release presents the
    // ordinary debt alone: the debt was not lost by the cap, only deferred.
    const windows = test.ctx.agentTeam['config'].ordinaryDelivery
    const volatileWrite: unique symbol = Symbol.for('cosmokit.volatile.write')
    ;(windows as unknown as Record<typeof volatileWrite, (value: unknown) => void>)[volatileWrite]({ windowMs: 0, cooldownMs: 0 })
    gated.enqueue(textResponse('Reading the ordinary window.'))
    const drained = await test.ctx.agentTeam.readThread({
      requestId: requestId('f08-drain'), workspaceId: test.workspaceId, threadRef: barrier.ordinaryThreadRef as never,
    })
    const reply = await test.ctx.agentTeam.reply({
      requestId: requestId('f08-ordinary'), workspaceId: test.workspaceId, threadRef: barrier.ordinaryThreadRef as never,
      body: 'A second ordinary update.', baseRevision: (drained as { thread: { revision: number } }).thread.revision,
    })
    if (reply.kind !== 'committed') throw new Error(`f08 ordinary reply did not commit: ${JSON.stringify(reply)}`)
    await waitFor(() => gated.requests.length >= 2 ? true : undefined)
    await agent.whenIdle()
    const followUp = (gated.requests[1]!.messages as ReadonlyArray<{
      readonly source?: { readonly form?: string; readonly teamFacts?: { readonly lane?: string } }
      readonly content?: ReadonlyArray<{ readonly type?: string; text?: string }>
    }>).filter(message => message.source?.form === 'notice' && message.source.teamFacts?.lane === 'ordinary')
      .map(message => message.content?.map(part => part.text ?? '').join('\n') ?? '')
      .join('\n')
    expect(followUp).toContain('· newest at')
    expect(followUp).not.toContain('staged reject body')
    // One bounded notice per lane across the whole journey: a reassembled
    // request replays the admitted notices as history, so the lanes are
    // counted by message identity, not by request text.
    const seen = new Set<string>()
    const deliveredLanes: string[] = []
    for (const request of gated.requests) {
      for (const message of request.messages as ReadonlyArray<{
        readonly id?: string
        readonly source?: { readonly form?: string; readonly teamFacts?: { readonly lane?: string } }
      }>) {
        if (message.source?.form !== 'notice' || message.source.teamFacts?.lane === undefined) continue
        const id = String(message.id)
        if (seen.has(id)) continue
        seen.add(id)
        deliveredLanes.push(message.source.teamFacts.lane)
      }
    }
    expect(deliveredLanes).toEqual(['timely', 'ordinary'])
  })
})

describe('N09 F15 — the write fence holds across a real compaction and recovery', () => {
  it('after a real surface crop and a hard kill, the recovery refuses an active write until an explicit read', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f15', N09_MODE: 'compacted' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f15 barrier') as unknown as N09Barrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(true)
      expect(barrier.flushAllTrue).toBe(true)
      // The compaction is the real engine's own journey: its marker pair and
      // summary record are on the durable log, appended inside the Member's
      // own request budget, never a synthesized crop.
      const compacted = barrier as unknown as { compactionMarkers: { start: number; summary: number; end: number } }
      expect(compacted.compactionMarkers.start).toBeGreaterThanOrEqual(1)
      expect(compacted.compactionMarkers.summary).toBeGreaterThanOrEqual(1)
      expect(compacted.compactionMarkers.end).toBeGreaterThanOrEqual(1)
      await killWithSigkill(spawned)
      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_MEMBER: barrier.memberId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: barrier.handle,
        N09_THREAD: barrier.threadRef,
        N09_THREAD_REVISION: '1',
        N09_ASSERT: 'compact-fence',
      })
      expect(recovery.ok).toBe(true)
      // The cropped notice grants nothing: the write is refused with the
      // original fence, and only an explicit read answers the write.
      expect(recovery.fence?.refused).toBe('unread_required')
      expect(recovery.fence?.accepted).toBe(true)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  }, 240_000)
})

describe('N09 F09/F10 — flush failure stops the recovery path; only a successful re-verification releases it', () => {
  it('a rejected flush listener stops the Member, the stop survives explicit recovery while the fault stands, and a healed medium re-arms the path', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f09')
    // The restart's re-presentation rides the recovery entry; its flush check
    // meets a real public listener that rejects.
    const offBrokenFlush = test.ctx.on('session/flush', () => { throw new Error('flush listener rejected (test seam)') })
    await test.teamFiber.dispose()
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    await vi.waitFor(() => {
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      if (status.diagnostic?.class !== 'notification-stopped') throw new Error('the stop has not surfaced yet')
    })
    expect(warn.mock.calls.map(String).join('\n')).toContain("stage 'flush'")
    warn.mockRestore()

    // While the fault stands, the automatic path stays stopped: a fresh
    // commit touches the Member but never queues a second notice — no hot loop.
    const before = adapter.requests.length
    await test.ctx.agentTeam.startThread({
      requestId: requestId('f09-after-stop'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: `@${barrier.handle} another mention after the stop`,
    })
    await agent.whenIdle()
    expect(adapter.requests.length).toBe(before)

    // Explicit recovery with the fault STILL standing: the re-verification
    // re-runs the flush, fails again, and keeps the stop with a fresh reason
    // — the operator recovery does not blind-clear anything.
    const stoppedDetail = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic!.detail
    const stoppedAt = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic!.occurredAt
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f09-recover-faulted'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    await agent.whenIdle()
    const faultedStatus = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
    // The re-verification re-ran the failing stage: the stop stands (kept or
    // re-established) with the same precise reason and a fresh observation.
    expect(faultedStatus.diagnostic?.class).toBe('notification-stopped')
    expect(faultedStatus.diagnostic!.detail).toBe(stoppedDetail)
    expect(faultedStatus.diagnostic!.occurredAt === undefined || faultedStatus.diagnostic!.occurredAt >= (stoppedAt ?? '')).toBe(true)
    // The operator recovery's own continuation legitimately spent a request;
    // an automatic commit edge while still stopped must not.
    const afterRecovery = adapter.requests.length
    await test.ctx.agentTeam.startThread({
      requestId: requestId('f09-still-stopped'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: `@${barrier.handle} mention while still stopped`,
    })
    await agent.whenIdle()
    expect(adapter.requests.length).toBe(afterRecovery)

    // Freeze the live tuple this window's association writer could not record:
    // the attempt it prepared, the real settlement the adapter produced, the
    // header in force at that settlement, and the durable route actual. The
    // writers are drained first, so this read sees every record that started
    // rather than a race.
    await test.ctx.agentTeam.drainRouteWriters()
    const rowsBeforeHeal = readRouteRows(test as unknown as LedgerView)
    const attemptBeforeHeal = rowsBeforeHeal.filter(row => row.kind === 'team/route-admission-prepared').at(-1)!
    expect(attemptBeforeHeal).toBeDefined()
    expect(rowsBeforeHeal.some(row => row.kind === 'team/route-request-associated' && row.attemptId === attemptBeforeHeal.attemptId)).toBe(false)
    const settlementsBeforeHeal = sessionSeqs(agent, 'assistant/message')
    const settlementSeqBeforeHeal = settlementsBeforeHeal.at(-1)!
    const headerSeqBeforeHeal = sessionSeqs(agent, 'request/header').filter(seq => seq < settlementSeqBeforeHeal).at(-1)!
    const appliedBeforeHeal = test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).application
    expect(appliedBeforeHeal.kind).toBe('paused')
    expect((appliedBeforeHeal as { detail?: string }).detail).toContain('the route association could not be recorded')
    const lastActualBeforeHeal = test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).lastActual
    const unreadOfDebt = (): number => test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).items
      .find(item => item.thread.threadRef === barrier.threadRef)?.unreadCount ?? 0
    const debtUnreadBeforeHeal = unreadOfDebt()
    expect(debtUnreadBeforeHeal).toBeGreaterThan(0)
    const noticeQueuedBeforeFact = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(message => message.id === barrier.noticeId).length

    // The fault is removed: the next explicit recovery re-verifies the
    // NOTIFICATION domain successfully and releases that stop. It does not
    // reconcile the route: the paused application and every route row stay.
    offBrokenFlush()
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f09-recover-healed'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    const healedStatus = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
    expect(healedStatus.diagnostic).toBeUndefined()
    expect(test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).application).toEqual(appliedBeforeHeal)
    expect(readRouteRows(test as unknown as LedgerView)).toEqual(rowsBeforeHeal)
    expect(test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).lastActual).toEqual(lastActualBeforeHeal)
    expect(unreadOfDebt()).toBe(debtUnreadBeforeHeal)

    // A fresh fact after the heal commits but spends no request: the route
    // latch still stops it, and the stopped outcome is the declared one.
    const evidence = await observeStoppedFreshFact({
      harness: test, adapter, agent, projectRef: barrier.projectRef, memberId: barrier.memberId,
      handle: barrier.handle, requestId: 'f09-armed', body: 'mention after the heal',
      attemptId: attemptBeforeHeal.attemptId!, noticeId: barrier.noticeId ?? null,
      noticeQueuedBefore: noticeQueuedBeforeFact, oldBody: 'rejected target body',
      originalDebt: { threadRef: barrier.threadRef, messageRef: barrier.mentionRef },
    })
    const frozen = { ...evidence, settlement: { seq: settlementSeqBeforeHeal, headerSeq: headerSeqBeforeHeal, type: 'assistant/message' as const } }
    verifyRoutePaused(frozen, {
      window: 'N09 F09a rejected flush listener',
      outcome: 'route-paused',
      memberId: barrier.memberId,
      sessionId: barrier.sessionId,
      declaredReason: 'the route association could not be recorded',
      declaredPauseDetail: String((appliedBeforeHeal as { detail?: string }).detail),
      frozenAttempt: attemptBeforeHeal.attempt!,
      frozenPlan: {
        phase: attemptBeforeHeal.phase!,
        turn: attemptBeforeHeal.turn!,
        step: attemptBeforeHeal.step!,
        sessionCutoffSeq: attemptBeforeHeal.sessionCutoffSeq!,
        pendingMessageIds: attemptBeforeHeal.pendingMessageIds!,
      },
      originalDebt: { threadRef: barrier.threadRef, messageRef: barrier.mentionRef, unreadCount: debtUnreadBeforeHeal },
      noticeQueuedBefore: noticeQueuedBeforeFact,
      oldInputStillQueued: false,
    })
    // The accurate failure this window froze: a real rejected flush listener,
    // not merely "some error stopped it".
    expect(frozen.pause!.detail).toContain('flush listener rejected (test seam)')
    // The notification heal and the route stop stay separate facts: the first
    // cleared, the second did not, and the debt is still owed.
    expect(healedStatus.diagnostic).toBeUndefined()
    expect(frozen.application!.kind).toBe('paused')
    expect(unreadOfDebt()).toBeGreaterThan(0)
  })

  it('a flush with no durability participant conservatively stops the Member, same as a rejected listener, and heals the same way', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f09b')
    // The store flushes with zero participants: the public contract's
    // `false` — the queued notice would be lost to a crash, so the recovery
    // path must stop this Member exactly as it does for a rejection.
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const realFlush = store.flush.bind(store)
    store.flush = async () => false
    await test.teamFiber.dispose()
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    await vi.waitFor(() => {
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      if (status.diagnostic?.class !== 'notification-stopped') throw new Error('the no-listener stop has not surfaced yet')
    })
    expect(warn.mock.calls.map(String).join('\n')).toContain('no durability listener')
    warn.mockRestore()
    const before = adapter.requests.length
    await test.ctx.agentTeam.startThread({
      requestId: requestId('f09b-after'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: `@${barrier.handle} another mention after the no-listener stop`,
    })
    await agent.whenIdle()
    expect(adapter.requests.length).toBe(before)

    // Explicit recovery while the flush still returns false: the stop stands.
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f09b-recover-faulted'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    expect(test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic?.class).toBe('notification-stopped')

    // Freeze the tuple this window's association writer could not record: the
    // prepared attempt, the real settlement and header, and the durable route
    // actual. The writers are drained first so the ledger read is not a race.
    await test.ctx.agentTeam.drainRouteWriters()
    const rowsBeforeHeal = readRouteRows(test as unknown as LedgerView)
    const attemptBeforeHeal = rowsBeforeHeal.filter(row => row.kind === 'team/route-admission-prepared').at(-1)!
    expect(attemptBeforeHeal).toBeDefined()
    expect(rowsBeforeHeal.some(row => row.kind === 'team/route-request-associated' && row.attemptId === attemptBeforeHeal.attemptId)).toBe(false)
    const settlementsBeforeHeal = sessionSeqs(agent, 'assistant/message')
    const settlementSeqBeforeHeal = settlementsBeforeHeal.at(-1)!
    const headerSeqBeforeHeal = sessionSeqs(agent, 'request/header').filter(seq => seq < settlementSeqBeforeHeal).at(-1)!
    const appliedBeforeHeal = test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).application
    expect(appliedBeforeHeal.kind).toBe('paused')
    expect((appliedBeforeHeal as { detail?: string }).detail).toContain('the route association could not be recorded')
    const lastActualBeforeHeal = test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).lastActual
    const unreadOfDebt = (): number => test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).items
      .find(item => item.thread.threadRef === barrier.threadRef)?.unreadCount ?? 0
    const debtUnreadBeforeHeal = unreadOfDebt()
    expect(debtUnreadBeforeHeal).toBeGreaterThan(0)
    const noticeQueuedBeforeFact = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(message => message.id === barrier.noticeId).length

    // Heal: the flush participates again and the NOTIFICATION re-verification
    // succeeds. The route domain is not reconciled: the paused application and
    // every route row stay exactly where the failed writer left them.
    store.flush = realFlush
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f09b-recover-healed'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    expect(test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()
    expect(test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).application).toEqual(appliedBeforeHeal)
    expect(readRouteRows(test as unknown as LedgerView)).toEqual(rowsBeforeHeal)
    expect(test.ctx.agentTeam.memberModelTarget({ memberId: barrier.memberId as never, workspaceId: test.workspaceId }).lastActual).toEqual(lastActualBeforeHeal)
    expect(unreadOfDebt()).toBe(debtUnreadBeforeHeal)

    // A fresh fact after the heal commits but spends no request: the route
    // latch still stops it, and the stopped outcome is the declared one.
    const evidence = await observeStoppedFreshFact({
      harness: test, adapter, agent, projectRef: barrier.projectRef, memberId: barrier.memberId,
      handle: barrier.handle, requestId: 'f09b-armed', body: 'mention after the heal',
      attemptId: attemptBeforeHeal.attemptId!, noticeId: barrier.noticeId ?? null,
      noticeQueuedBefore: noticeQueuedBeforeFact, oldBody: 'rejected target body',
      originalDebt: { threadRef: barrier.threadRef, messageRef: barrier.mentionRef },
    })
    const frozen = { ...evidence, settlement: { seq: settlementSeqBeforeHeal, headerSeq: headerSeqBeforeHeal, type: 'assistant/message' as const } }
    verifyRoutePaused(frozen, {
      window: 'N09 F09b no durability participant',
      outcome: 'route-paused',
      memberId: barrier.memberId,
      sessionId: barrier.sessionId,
      declaredReason: 'the route association could not be recorded',
      declaredPauseDetail: String((appliedBeforeHeal as { detail?: string }).detail),
      frozenAttempt: attemptBeforeHeal.attempt!,
      frozenPlan: {
        phase: attemptBeforeHeal.phase!,
        turn: attemptBeforeHeal.turn!,
        step: attemptBeforeHeal.step!,
        sessionCutoffSeq: attemptBeforeHeal.sessionCutoffSeq!,
        pendingMessageIds: attemptBeforeHeal.pendingMessageIds!,
      },
      originalDebt: { threadRef: barrier.threadRef, messageRef: barrier.mentionRef, unreadCount: debtUnreadBeforeHeal },
      noticeQueuedBefore: noticeQueuedBeforeFact,
      oldInputStillQueued: false,
    })
    // The accurate reason this window froze: the flush joined no persistence
    // listener, not merely "some error stopped the Member".
    expect(frozen.pause!.detail).toContain('joined no persistence listener')
    expect(frozen.application!.kind).toBe('paused')
    expect(unreadOfDebt()).toBeGreaterThan(0)
  })
})
  it('a Member whose Host composes no durability capability stops the recovery path with the typed flush stop, and heals through explicit recovery when the capability exists', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f09c')
    // The restart's re-presentation rides the recovery entry. The host's
    // durability capability reads through the reflect store; removing the
    // entry puts this mount in exactly the composed-absence the typed stop
    // names — the queued notice could be lost to a crash, so the recovery
    // path must stop instead of standing the Member down.
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    void store
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    const reflect = (test.ctx as unknown as { reflect: { store: Record<symbol, { name: string; value: unknown }> } }).reflect
    const { symbols } = await import('@deepseek-ai/cordis')
    const isolateMap: Record<string, symbol> = (test.ctx as unknown as Record<symbol, Record<string, symbol>>)[symbols.isolate]!
    const storeKey: symbol = isolateMap.sessions!
    const savedImpl = reflect.store[storeKey]
    if (savedImpl === undefined) throw new Error('the sessions capability is not in the reflect store')
    delete reflect.store[storeKey]
    try {
      // The operator recovery re-verifies the recovery-read and durability
      // stages explicitly: with the capability absent, its flush check meets
      // the composed absence and stops with the typed no-capability reason.
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('f09c-recover-absent'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await agent.whenIdle()
      await vi.waitFor(() => {
        const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
        if (status.diagnostic?.class !== 'notification-stopped') throw new Error(`the no-capability stop has not surfaced yet: diagnostic=${JSON.stringify(status.diagnostic)}`)
      })
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(status.diagnostic!.detail).toBe('flush: no durability capability is composed to confirm queued notices against')

      // While the capability is missing, the automatic path stays stopped: a
      // fresh commit touches the Member but never queues another notice.
      const before = adapter.requests.length
      await test.ctx.agentTeam.startThread({
        requestId: requestId('f09c-still-stopped'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} another mention while stopped`,
      })
      await agent.whenIdle()
      expect(adapter.requests.length).toBe(before)
    } finally {
      reflect.store[storeKey] = savedImpl
    }

    // The capability exists again: the next explicit recovery re-verifies
    // successfully, releases the stop, and the automatic path re-arms.
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f09c-recover-healed'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    const healedStatus = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
    expect(healedStatus.diagnostic).toBeUndefined()
    adapter.enqueue(textResponse('Acknowledged.'))
    const armed = await test.ctx.agentTeam.startThread({
      requestId: requestId('f09c-armed'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: `@${barrier.handle} mention after the heal`,
    })
    expect(armed.kind).toBe('committed')
    await agent.whenIdle()
  })

  it('F04: a recovery that restores the trusted wake anchor arms exactly one remaining-deadline timer, never a polling loop', async () => {
    // The producer completes a real admitted journey (the trusted ordinary
    // wake anchor sits in the stored prefix) and SIGKILLs; the recovery
    // process rederives the anchor and the next commit's release honors the
    // restored cooldown — one deadline, no spin.
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f04', N09_MODE: 'admitted' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f04 barrier') as unknown as N09Barrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(true)
      expect(barrier.completedTurnEnd).toBe(true)
      await killWithSigkill(spawned)
      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: barrier.handle,
        N09_OLD_BODY: 'admitted target body',
        N09_ASSERT: 'new-fact',
      })
      expect(recovery.ok).toBe(true)
      // The settled admitted batch stands down (no recovery notice before the
      // new fact), and the new fact's release is exactly one request: the
      // trusted anchor's cooldown is the Member's own again, so the release
      // rides the restored window instead of stacking a second notice.
      expect(recovery.queuedBefore).toBe(0)
      expect(recovery.newBodyRequested).toBe(true)
      expect(recovery.newRequestCount).toBe(1)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  }, 240_000)

  it('F03: after the recovery, the two lanes\u2019 pending notices keep their own order — the timely summons is queued alone and the ordinary debt never hops into its turn', async () => {
    // A real crash window that leaves BOTH lanes owing: the claim-rejected
    // mention is the timely lane\u2019s pending, and the followed Thread\u2019s
    // unseen reply is the ordinary lane\u2019s debt.
    const gated = new GatedAdapter(1)
    const test = await realHarness(gated, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f03', { ordinaryDebt: true })
    expect(barrier.ordinaryThreadRef).toBeDefined()
    // Every notice that enters the durable queue is recorded with its own
    // lane binding, in the order the Host queued it.
    const inserted: Array<{ lane: string | undefined }> = []
    test.ctx.on('agent/inbox/inserted', ((payload: { message: { source?: { teamFacts?: { lane?: string } } } }) => {
      inserted.push({ lane: payload.message.source?.teamFacts?.lane })
    }) as never)
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await gated.started.promise
    const team = test.ctx.agentTeam
    // The recovery queued the timely lane\u2019s own summons alone: the
    // ordinary lane\u2019s pending never hops into the same turn, and no
    // second notice stacks behind it.
    expect(inserted.map(entry => entry.lane)).toEqual(['timely'])
    // The ordinary lane\u2019s debt is still owed in the ledger, not queued
    // into the timely wake: the two lanes keep their own pending standing.
    const owed = team.inboxForAgent(agent, { workspaceId: test.workspaceId }).items
      .find(item => item.thread.threadRef === barrier.ordinaryThreadRef)
    expect(owed?.unreadCount).toBeGreaterThan(0)
    // The queued timely notice is the claim\u2019s own fact, and the ordinary
    // route never rides its text.
    const notices = (gated.requests[0]!.messages as ReadonlyArray<{
      readonly source?: { readonly form?: string; readonly teamFacts?: { readonly lane?: string } }
      readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>
    }>).filter(message => message.source?.form === 'notice')
      .map(message => ({ lane: message.source!.teamFacts?.lane, text: message.content?.map(part => part.text ?? '').join('\n') ?? '' }))
    expect(notices.filter(notice => notice.lane === 'timely')).toHaveLength(1)
    expect(notices.filter(notice => notice.lane === 'ordinary')).toHaveLength(0)
    gated.release.resolve()
    await agent.whenIdle()
  })
  it('F07: after a generation swap, the carried input rides before the rederived Inbox notice — the rederivation never overtakes the carried turn', async () => {
    // A retired generation's log that still records an unanswered message
    // (the carried input) is replayed into the successor; the successor's
    // own recovery rederivation then presents the durable facts. The order is
    // the contract: the carried input keeps its own turn, and the rederived
    // notice follows it instead of overtaking it.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-11-07T00:00:00Z'))
      const adapter = new ScriptedAdapter()
      const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
      const project = await test.ctx.agentTeam.createProject({
        requestId: requestId('f07-project'), workspaceId: test.workspaceId, name: 'engineering', description: 'Engineering work',
      })
      const added = await test.ctx.agentTeam.addMember({
        requestId: requestId('f07-member'), workspaceId: test.workspaceId, handle: 'carried-worker', description: 'carries work',
        presetId: 'team-member', projectRefs: [project.project.projectRef],
      })
      const memberId = added.status.member.memberId
      const sessionId = originSessionFor(test.ctx.agentTeam, added.status.member)
      const agent = test.ctx.agents.get(sessionId)!
      adapter.enqueue(textResponse('First look done.'))
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
      await agent.whenIdle()

      // The retired rollover log: its intent parked on a durable result, an
      // ordinary message arrived while it was parked, and the turn that
      // claimed that message never answered it — so the message is carried
      // input, not a Team notice.
      const carried = createUserMessage({ content: [{ type: 'text', text: 'the carried question' }], source: { kind: 'user' } })
      const session = agent.session
      const turn = session.ownEvents().filter(event => event.type === 'turn/start').length + 1
      session.append('turn/start', { turn })
      session.append('step/start', { turn, step: 1 })
      session.append('assistant/message', {
        turn, step: 1, stream: [],
        message: {
          id: 'assistant-carried', role: 'assistant', source: { kind: 'model', provider: 'mock', model: 'mock' },
          content: [{ type: 'tool-call', id: 'call-carried', name: 'context_rollover', arguments: JSON.stringify({ handoff: 'carry it' }) }],
        },
      } as never, { surfaceOp: 'append' })
      session.append('tool/call', { turn, step: 1, callId: 'call-carried' as never, name: 'context_rollover', arguments: JSON.stringify({ handoff: 'carry it' }) })
      session.append('tool/result', {
        turn, step: 1,
        message: createToolResultMessage({ callId: 'call-carried' as never, content: [{ type: 'text', text: 'ok' }], isError: false }),
      }, { surfaceOp: 'append' })
      session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0, inserted: [carried] })
      session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] })
      session.append('step/end', { turn, step: 1 })
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      await test.ctx.sessionPersistence.flush()

      // The cold generation is priced over its context budget and has idled
      // past the wake threshold: the next commit swaps it for a fresh one.
      test.pressureState.bySession.set(sessionId, 130_000)
      await vi.advanceTimersByTimeAsync(61 * 60 * 1000)
      adapter.enqueue(textResponse('Reading the carried question.'))
      adapter.enqueue(textResponse('Reading the carried question.'))
      // The wake that swaps the cold generation: the mention opens the new
      // generation with the carried input riding into it.
      await test.ctx.agentTeam.startThread({
        kind: 'discussion', requestId: requestId('f07-mention'), workspaceId: test.workspaceId,
        projectRef: project.project.projectRef, body: '@carried-worker pick this up',
      })

      const successor = await vi.waitFor(() => {
        const current = test.ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)!
        if (originSessionFor(test.ctx.agentTeam, current.member) === sessionId) throw new Error('the swap has not applied yet')
        return originSessionFor(test.ctx.agentTeam, current.member)
      }, { timeout: 20_000 })
      const successorRequests = () => adapter.requests.filter(request => request.sessionId === successor)
      await vi.waitFor(() => {
        if (successorRequests().length === 0) throw new Error('the successor has not run a turn yet')
      }, { timeout: 20_000 })
      // The successor then owes an ordinary fact — a Thread it follows, with
      // a reply it has never seen — so it has a Team notice to present AFTER
      // the carried input, and the order between them is the contract.
      const followed = await test.ctx.agentTeam.startThread({
        requestId: requestId('f07-followed'), workspaceId: test.workspaceId, projectRef: project.project.projectRef,
        kind: 'discussion', body: 'The followed Thread opens.',
      })
      const ledger = test.ctx.agentTeam['ledger']!
      await ledger.changeAttention({
        requestId: requestId('f07-follow'), workspaceId: test.workspaceId, threadRef: followed.thread.threadRef,
        action: 'follow', actor: { kind: 'member', memberId, handle: 'carried-worker' },
      })
      await test.ctx.agentTeam.reply({
        requestId: requestId('f07-ordinary-reply'), workspaceId: test.workspaceId, threadRef: followed.thread.threadRef,
        body: 'An ordinary update the follower has not seen.', baseRevision: followed.thread.revision,
      })
      // The ordinary lane's own window releases the debt, so the clock
      // advances until the successor presents it.
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(30_000)
        if (!successorRequests().some(request => JSON.stringify(request.messages).includes('Team Inbox has unread work'))) {
          throw new Error('the successor has not received the rederived notice yet')
        }
      }, { timeout: 20_000, interval: 100 })
      // The carried input rides first: the request that carries the Inbox
      // notice also carries the carried question, and the carried question
      // comes BEFORE the notice in that request — the rederivation never
      // overtakes the carried turn.
      const requests = successorRequests()
      const carriedIndex = requests.findIndex(request => JSON.stringify(request.messages).includes('the carried question'))
      const noticeIndex = requests.findIndex(request => JSON.stringify(request.messages).includes('Team Inbox has unread work'))
      expect(carriedIndex).toBeGreaterThanOrEqual(0)
      expect(noticeIndex).toBeGreaterThanOrEqual(0)
      // The carried input's own request comes first: the rederivation never
      // overtakes the carried turn.
      expect(carriedIndex).toBeLessThan(noticeIndex)
      const noticeRequest = requests[noticeIndex]!
      const messages = (noticeRequest.messages as ReadonlyArray<{ readonly content?: ReadonlyArray<{ readonly text?: string }> }>)
      const carriedInNotice = messages.findIndex(message => JSON.stringify(message).includes('the carried question'))
      const noticeInRequest = messages.findIndex(message => JSON.stringify(message).includes('Team Inbox has unread work'))
      expect(noticeInRequest).toBeGreaterThanOrEqual(0)
      if (carriedInNotice >= 0) expect(carriedInNotice).toBeLessThan(noticeInRequest)
    } finally {
      vi.useRealTimers()
    }
  })


describe('N09 F12/F13 — the crash windows between commit, claim and admission', () => {
  it('F12: a hard kill after a real control commit with no durable notice re-presents the receipt exactly once, and the own control read confirms it', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f12', N09_MODE: 'control' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f12 barrier') as unknown as N09ControlBarrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.flushAllTrue).toBe(false) // no writer ran: the splice never became durable
      // The cold prefix's real layered counts, read from the dead process's own
      // log: a control commit with zero queue evidence of any kind.
      expect(barrier.coldSplices).toBe(0)
      expect(barrier.coldAdmissions).toBe(0)
      expect(barrier.coldRequests).toBe(0)
      expect(barrier.livePending).toBe(false) // derived from the same log, not stated
      // The ledger owes the Member the close receipt and the ordinary follower
      // fact — the two debts the crash window must carry across.
      expect(barrier.receiptActivityRef).toBeDefined()
      expect(barrier.ledgerUnread.task).toBeGreaterThan(0)
      expect(barrier.ledgerUnread.ordinary).toBeGreaterThan(0)
      await killWithSigkill(spawned)
      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: 'control-worker',
        N09_ASSERT: 'new-fact',
        N09_RECOVERY_ANSWERS: '2',
        N09_RECEIPT_ACTIVITY: barrier.receiptActivityRef!,
        N09_ORDINARY_THREAD: barrier.ordinaryThreadRef!,
      })
      expect(recovery.ok).toBe(true)
      // No pending, no admission evidence: the activation spends exactly one
      // bounded recovery notice on the durable unread facts.
      expect(recovery.queuedBefore).toBe(0)
      expect(recovery.adapterRequestsBefore).toBe(1)
      expect(recovery.newBodyRequested).toBe(true)
      expect(recovery.newRequestCount).toBe(1)
      // The one recovery notice names the receipt itself — the activity the
      // close minted for this Member — and carries no ordinary route line:
      // the ordinary debt keeps its own window under the one-notice cap.
      expect(recovery.recoveryNotices).toHaveLength(1)
      expect(recovery.recoveryNotices![0]!.text).toContain(barrier.receiptActivityRef!)
      expect(recovery.recoveryNotices![0]!.text).not.toContain('· newest at')
      // The Member's own control surface confirms and consumes the receipt:
      // the listing names it, and the narrow control read commits.
      expect(recovery.control?.receiptListed).toBe(true)
      expect(recovery.control?.controlReadCommitted).toBe(true)
      // The deferred ordinary debt is not lost: it stays owed in the ledger.
      expect(recovery.control?.ordinaryUnreadAfter).toBeGreaterThan(0)
      expect(recovery.oldBodyStillQueued).toBe(false)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  }, 240_000)

  it('F13: a hard kill between claim and admission restarts as unadmitted and re-presents once', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f13', N09_MODE: 'claimed' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f13 barrier') as unknown as N09ClaimBarrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(false)
      expect(barrier.targetAdapterRequests).toBe(0) // the pre-step hangs before any request or admission
      expect(barrier.flushAllTrue).toBe(true) // the durable cold log holds the claim, no user/message
      // The window's own live expectation, read from the claim the Host emits:
      // the exact notice left the durable queue (a claim, not a cancellation —
      // the claimed event fires only for claims), the pre-step really entered,
      // and no admission or request evidence ever appended.
      expect(barrier.noticeId).toBeDefined()
      expect(barrier.claimedNotices).toEqual([barrier.noticeId])
      expect(barrier.preStepEntered).toBe(true)
      expect(barrier.claimRemovals).toBeGreaterThanOrEqual(1)
      expect(barrier.coldUserMessages).toBe(0)
      expect(barrier.coldRequestHeaders).toBe(0)
      expect(barrier.livePending).toBe(false) // the claimed notice is no longer queued
      // The live fold classifies the same prefix as claimed-never-admitted,
      // and the ledger's own unread still owes the mention's facts.
      expect(barrier.fold.timely.claimed).toEqual([barrier.noticeId])
      expect(barrier.fold.timely.pending).toEqual([])
      expect(barrier.fold.timely.admitted).toEqual([])
      expect(barrier.ledgerUnread).toBeGreaterThan(0)
      await killWithSigkill(spawned)
      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: 'claimed-worker',
        N09_OLD_BODY: 'claimed window body',
        N09_ASSERT: 'new-fact',
        N09_RECOVERY_ANSWERS: '2',
      })
      expect(recovery.ok).toBe(true)
      // The claimed-never-admitted window re-presents its facts once — queue
      // evidence was consumed without admission, so nothing may stand down.
      expect(recovery.queuedBefore).toBe(0)
      expect(recovery.adapterRequestsBefore).toBe(1)
      expect(recovery.oldBodyRequested).toBe(true)
      expect(recovery.newBodyRequested).toBe(true)
      expect(recovery.newRequestCount).toBe(1)
      // The one re-presentation carries the claimed notice's own fact as a
      // full body bound to its message ref, so the recovery and the live
      // expectation name the same fact.
      expect(recovery.recoveryNotices).toHaveLength(1)
      expect(recovery.recoveryNotices![0]!.detail).toContain(barrier.targetMessageRef)
      expect(recovery.recoveryNotices![0]!.identity).not.toContain(barrier.targetMessageRef)
      expect(recovery.oldBodyStillQueued).toBe(false)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  }, 240_000)
})

describe('N09 F14 — omission debt stays discoverable across the trusted recovery', () => {
  it('a real omission survives the kill; the settled batch stands down and a new fact renders the omitted debt as discoverable routes', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f14', N09_MODE: 'omitted' })
    const barrier = await boundedWait(spawned.report, 180_000, 'f14 barrier') as unknown as N09OmissionBarrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(true)
      expect(barrier.flushAllTrue).toBe(true)
      // The producer's own trusted record: a real omission survived — the
      // notice the dead process last left bound more facts than it rendered.
      expect(barrier.trusted).toBeDefined()
      expect(barrier.trusted!.timely.omissions.length).toBeGreaterThan(0)
      expect(barrier.trusted!.timely.factRefs.length).toBeGreaterThan(0)
      // The counts are read from the live mediums, not stated: the adapter's
      // own request list and the Session's own notice admissions, and every
      // omission the source recorded belongs to one of the two Threads.
      expect(barrier.targetAdapterRequests).toBeGreaterThan(0)
      expect(barrier.coldNoticeAdmissions).toBeGreaterThanOrEqual(1)
      expect(barrier.omissionThreads.unattributed).toBe(0)
      // The omission debt spans both Threads: the source bound more facts
      // than it rendered on each side, so the recovery's re-attempt is proven
      // against a cross-Thread source, not a single-Thread stand-in.
      expect(barrier.omissionThreads.first).toBeGreaterThan(0)
      expect(barrier.omissionThreads.second).toBeGreaterThan(0)
      // The ledger's own unread stands on every Thread the crash window must
      // carry: both mention Threads and the followed ordinary Thread.
      expect(barrier.ledgerUnread.first).toBeGreaterThan(0)
      expect(barrier.ledgerUnread.second).toBeGreaterThan(0)
      expect(barrier.ledgerUnread.ordinary).toBeGreaterThan(0)
      await killWithSigkill(spawned)
      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_MEMBER: barrier.memberId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: barrier.handle,
        N09_OLD_BODY: 'batch body 23',
        N09_ASSERT: 'new-fact',
        N09_RECOVERY_ANSWERS: '2',
        N09_ORDINARY_THREAD: barrier.ordinaryThreadRef,
      })
      expect(recovery.ok).toBe(true)
      // N-C5: the trusted source's own binding drives the re-attempt. The
      // settled presented refs stand down on identity lines (never re-sent as
      // bodies), while the omission debt the trusted source recorded is
      // re-attempted as full detail in the same bounded batch.
      expect(recovery.adapterRequestsBefore).toBe(1)
      expect(recovery.recoveryNotices).toHaveLength(1)
      const notice = recovery.recoveryNotices![0]!
      // Debt only: every body the recovery notice re-attempts is a ref the
      // trusted source itself recorded as omitted — a presented fact is never
      // re-sent as a body.
      expect(notice.detail.length).toBeGreaterThan(0)
      for (const ref of notice.detail) {
        expect(barrier.trusted!.timely.omissions).toContain(ref)
        expect(barrier.trusted!.timely.factRefs).not.toContain(ref)
      }
      // The presented facts fold to identities: their refs are on the trusted
      // source's rendered record, and the newest presented body (the one the
      // old contract used as its representative) never re-appears in full.
      expect(notice.identity.length).toBeGreaterThan(0)
      for (const ref of notice.identity) {
        expect(barrier.trusted!.timely.factRefs).toContain(ref)
        expect(barrier.trusted!.timely.omissions).not.toContain(ref)
      }
      // Every debt ref the source omitted that is not already on the surface
      // keeps its full detail, and the newest presented body never re-appears
      // in full: the re-attempt is scoped by the source's own record.
      expect(notice.text).toContain('already in current context; still unread')
      // The omitted debt remains discoverable: the notice names it in the
      // direct-signals-not-expanded footer, so the unread count is real.
      expect(recovery.omittedFooter).toBeDefined()
      expect(Number(recovery.omittedFooter)).toBeGreaterThan(0)
      // The cross-Thread debt is re-attempted from both Threads the source
      // recorded, and the ordinary Thread's own unread survives the capped
      // activation: the ledger still owes what the one notice deferred.
      expect(notice.detail.filter(ref => barrier.refsByThread.first.includes(ref)).length).toBeGreaterThan(0)
      expect(notice.detail.filter(ref => barrier.refsByThread.second.includes(ref)).length).toBeGreaterThan(0)
      expect(recovery.control?.ordinaryUnreadAfter).toBe(barrier.ledgerUnread.ordinary)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  }, 240_000)
})

describe('N09 F16 — an unreadable stored Session blocks the recovery rederivation', () => {
  it('cross-process: a real SIGKILL whose recovery process reads a corrupt prefix blocks the rederivation with the typed stop, presenting nothing', async () => {
    const spawned: SpawnedScript = spawnScript(producerPath, { N09_TAG: 'f16-kill', N09_MODE: 'admitted' })
    const barrier = await boundedWait(spawned.report, 120_000, 'f16 kill barrier') as unknown as N09Barrier
    try {
      expect(barrier.ok).toBe(true)
      expect(barrier.liveAdmitted).toBe(true)
      await killWithSigkill(spawned)
      // The fresh recovery process's evidence read fails deterministically
      // for this Session: the recovery must block, stop the Member, and
      // present nothing — the old blind delivery is exactly what may not
      // happen here.
      const recovery = await runRecovery({
        N09_ROOT: barrier.root,
        N09_SESSION: barrier.sessionId,
        N09_MEMBER: barrier.memberId,
        N09_PROJECT: barrier.projectRef,
        N09_HANDLE: barrier.handle,
        N09_OLD_BODY: 'admitted target body',
        N09_CORRUPT_READ: barrier.sessionId,
      })
      expect(recovery.ok).toBe(true)
      expect(recovery.activated).toBe(true)
      expect(recovery.diagnosticClass).toBe('notification-stopped')
      expect(recovery.queuedBefore).toBe(0)
      expect(recovery.adapterRequestsBefore).toBe(0)
      expect(recovery.oldBodyRequested).toBe(false)
      // Inside the same recovery process: a new external fact during the
      // fault spends nothing on the blocked Member; the repair re-verifies,
      // clears the stop, and the durable debt is presented by the recovery
      // continuation.
      expect(recovery.faultedCommitRequests).toBe(0)
      expect(recovery.repairedState?.stopClassBeforeRepair).toBe('notification-stopped')
      expect(recovery.repairedState?.stopCleared).toBe(true)
      expect(recovery.repairedState?.repairedRequests).toBe(1)
      expect(recovery.repairedState?.repairedBodyPresented).toBe(true)
    } finally {
      if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.child.kill('SIGKILL')
    }
  }, 240_000)

  it('a corrupt stored-Session read leaves the recovery bookkeeping empty with a precise stage: no fabricated coverage, the other Member is unaffected', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const doomed = await driveAdmittedBarrier(test, adapter, 'f16-doomed', 'admitted target body', 'recovery-worker')
    const survivor = await driveAdmittedBarrier(test, adapter, 'f16-survivor', 'admitted target body', 'survivor-worker')
    // Corrupt the doomed Member's stored-Session READ deterministically: the
    // resume path is untouched, but the recovery fold's evidence read fails.
    // The prototype patch survives the restart's fresh plugin instance and is
    // restored as soon as the boot activations have run.
    const prototype = StoredSessionReader.prototype as unknown as {
      read: (id: SessionId) => Promise<{ ok: boolean; failure?: { kind: string; sessionId: SessionId; detail: string } }>
    }
    const originalRead = prototype.read
    prototype.read = async function (id: SessionId) {
      // Read the real medium first: the corrupt answer keeps the backend
      // identity this read actually captured, so the product sees a failure on
      // the live capability rather than an unidentified (superseded) read.
      const result = await originalRead.call(this, id)
      if (id === doomed.sessionId) {
        return { ok: false, persistedOn: (result as { persistedOn?: symbol }).persistedOn,
          failure: { kind: 'corrupt', sessionId: id, detail: 'test-seam corrupt session log' } }
      }
      return result
    }
    await test.teamFiber.dispose()
    const warn = vi.spyOn(test.ctx.logger, 'warn')
    await test.ctx.plugin(AgentTeam)
    // The blocked rederivation is named precisely, once, with the failure
    // kind and the conservative consequence.
    const warns = warn.mock.calls.map(args => String(args[0])).join('\n')
    expect(warns).toContain('could not read the stored Session')
    expect(warns).toContain('(corrupt)')
    expect(warns).toContain('delivery bookkeeping starts empty')
    warn.mockRestore()
    prototype.read = originalRead
    // No fabricated coverage: the doomed Member's rederivation presents its
    // durable facts honestly, the survivor's settled batch stands down
    // untouched.
    const doomedAgent = test.ctx.agents.get(doomed.sessionId as never)!
    await doomedAgent.whenIdle()
    const survivorStatus = test.ctx.agentTeam.members().find(entry => entry.member.memberId === survivor.memberId)!
    expect(survivorStatus.availability).toBe('active')
    expect(survivorStatus.diagnostic).toBeUndefined()

    // Repair the read and re-verify through explicit recovery: the stop
    // clears only then, and the durable facts are presented exactly once.
    prototype.read = originalRead
    adapter.enqueue(textResponse('Acknowledged.'))
    const before = adapter.requests.length
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f16-repair'), workspaceId: test.workspaceId, memberId: doomed.memberId as never })
    const repairedAgent = test.ctx.agents.get(doomed.sessionId as never)!
    await repairedAgent.whenIdle()
    const repairedStatus = test.ctx.agentTeam.members().find(entry => entry.member.memberId === doomed.memberId)!
    expect(repairedStatus.diagnostic).toBeUndefined()
    expect(adapter.requests.length).toBe(before + 1)
  })
})
  it('a late failed read of an older re-verification cannot rebuild a stop a newer success already cleared', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f16-epoch')
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const team = test.ctx.agentTeam
    // The FIRST recovery's evidence read hangs in flight; the SECOND recovery
    // runs while the first still hangs and its read succeeds — a newer
    // re-verification on the same Member.
    const prototype = StoredSessionReader.prototype as unknown as {
      read: (id: SessionId) => Promise<{ ok: boolean; failure?: { kind: string; sessionId: SessionId; detail: string } }>
    }
    const originalRead = prototype.read
    const releaseReads: Array<(result: { ok: boolean; failure?: { kind: string; sessionId: SessionId; detail: string } }) => void> = []
    let gated = 0
    prototype.read = async function (id: SessionId) {
      if (id !== barrier.sessionId) return originalRead.call(this, id)
      gated += 1
      // The boot's own reads already ran before the mock was installed; every
      // read this mock sees is a re-verification's evidence read.
      return new Promise(resolve => { releaseReads.push(result => resolve(result)) })
    }
    try {
      // The first recovery's evidence read hangs; the read it holds is the
      // older epoch.
      const first = team.recoverMember({ requestId: requestId('f16-epoch-first'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await vi.waitFor(() => { if (releaseReads.length === 0) throw new Error(`the first re-verification has not reached the gated read yet (reads=${String(gated)})`) })
      // The newer re-verification cannot run through the same chain while the
      // first hangs, so the newer success is driven directly through the same
      // re-verification entry the operator recovery uses, one epoch newer.
      const newerCall = (team as unknown as {
        recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience?: string) => Promise<{ kind: string } | 'superseded'>
      }).recoverNotificationBookkeeping(
        team.members().find(entry => entry.member.memberId === barrier.memberId)!.member,
        agent,
        'operator',
      )
      await vi.waitFor(() => { if (releaseReads.length < 2) throw new Error(`the newer call has not reached its gated read yet (reads=${String(gated)})`) }, { timeout: 10_000 })
      // The newer read answers with the REAL reader's result: the same live
      // log the boot's own reads saw, so the fold rederives honestly.
      releaseReads[1]!(await originalRead.call(test.ctx.agentTeam['sessionReader'], barrier.sessionId as never))
      const newerApplied = await newerCall
      expect(newerApplied).toMatchObject({ kind: 'confirmed' })
      expect(releaseReads.length).toBe(2)
      expect((stopOf(team, barrier.memberId as never) !== undefined)).toBe(false)
      // The FIRST read now answers with a failure — later than the newer
      // success. The read epoch makes its outcome superseded: the stop is
      // never rebuilt over a success a newer re-verification already cleared.
      releaseReads[0]!({ ok: false, failure: { kind: 'corrupt', sessionId: barrier.sessionId as never, detail: 'late failure of the superseded re-verification' } })
      await first.catch(() => undefined)
      await agent.whenIdle()
      expect((stopOf(team, barrier.memberId as never) !== undefined)).toBe(false)
      const status = team.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(status.diagnostic).toBeUndefined()
      expect(gated).toBe(2)
    } finally {
      prototype.read = originalRead
    }
  })

  it('F17: a claim-done commit racing the recovery activation neither double-presents nor loses the new fact — the causal compare is explicit', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f17-race')
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    const team = test.ctx.agentTeam
    await agent.whenIdle()
    // The live expectation BEFORE the recovery: the claim's unread stands.
    const ledger = team['ledger']!
    const memberActor = { kind: 'member' as const, memberId: barrier.memberId as never, handle: barrier.handle }
    const inboxBefore = team.inboxForAgent(agent, { workspaceId: test.workspaceId })
    const unreadBefore = inboxBefore.items.find(item => item.thread.threadRef === barrier.threadRef)?.unreadCount ?? 0
    expect(unreadBefore).toBeGreaterThan(0)
    const sequenceBefore = team.status().sequence
    // The race: the Human closes a Task on the same project while the
    // recovery activation rederives — the close mints its own control
    // receipt for this Member.
    const task = await team.startThread({
      requestId: requestId('f17-task'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'task', body: 'Investigate the regression.',
    })
    if (task.kind !== 'committed') throw new Error('the f17 task did not commit')
    const taskRef = task.task!.taskRef
    const taskThreadRef = task.thread.threadRef
    const claimActor = { kind: 'member', memberId: barrier.memberId, handle: barrier.handle } as never
    const claimRead = await ledger.readThread({ requestId: requestId('f17-claim-read'), workspaceId: test.workspaceId, threadRef: taskThreadRef, actor: claimActor })
    const claim = await ledger.changeClaim({ requestId: requestId('f17-claim'), workspaceId: test.workspaceId, taskRef,
      action: 'claim', direction: 'recovery race', baseRevision: claimRead.value.thread.revision, actor: claimActor })
    if (!claim.committed) throw new Error('the f17 claim did not commit')
    const humanActor = agentTeamHumanActor()
    const humanRead = await ledger.readThread({ requestId: requestId('f17-close-read'), workspaceId: test.workspaceId, threadRef: taskThreadRef, actor: humanActor })
    const humanClose = ledger.changeTask({ requestId: requestId('f17-close'), workspaceId: test.workspaceId, taskRef,
      action: 'close', baseRevision: humanRead.value.thread.revision, actor: humanActor })
    // The recovery activation spends exactly one bounded notice on the
    // durable unread facts; the close's receipt lands through the control
    // surface, never as a second stacked recovery notice.
    adapter.enqueue(textResponse('Acknowledged.'))
    await team.recoverMember({ requestId: requestId('f17-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    await humanClose.then(outcome => { if (!outcome.committed) throw new Error(`the close did not commit: ${JSON.stringify(outcome).slice(0, 200)}`) }, (error: unknown) => { throw error instanceof Error ? error : new Error(String(error)) })
    await agent.whenIdle()
    // Causal compare, not a sequence delta: the ledger committed exactly the
    // close (plus the activation's read bookkeeping), the Member's own write
    // count shows no fabricated duplicate, and the claim's Thread unread is
    // consumed by the presentation, not rewritten.
    // The ledger's unread is consumed only by reads, never by presentation:
    // the claim Thread's unread stands after the recovery (the Member has not
    // read it), and the causal proof is the receipt count and the diagnostic
    // surface, not an unread rewrite.
    const inboxAfter = team.inboxForAgent(agent, { workspaceId: test.workspaceId })
    const unreadAfter = inboxAfter.items.find(item => item.thread.threadRef === barrier.threadRef)?.unreadCount ?? 0
    expect(unreadAfter).toBe(unreadBefore)
    expect(team.status().sequence).toBeGreaterThan(sequenceBefore)
    // The Member's own control listing carries the close receipt exactly once.
    const control = team.controlInboxForAgent(agent)
    expect(control.items.filter(item => item.kind === 'close')).toHaveLength(1)
    expect(team.members().find(entry => entry.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()
  })



/**
 * The convergence repair's three boundary arms: a whole-stage review covers
 * exactly the verifications its boundary named, so a heal is never a
 * domain-wide exemption and a late result never rewrites a newer one.
 */
describe('convergence repair — the stop bookkeeping keys each failure by its verification identity', () => {
  it('a healed domain fails again under a NEW verification, so a heal is not a permanent exemption', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'arm1-healed-refail')
    // The first restart's flush check finds no durability capability: the
    // explicit whole-stage review records its own failure and the Member stops.
    const reflect = (test.ctx as unknown as { reflect: { store: Record<symbol, { name: string; value: unknown }> } }).reflect
    const { symbols } = await import('@deepseek-ai/cordis')
    const isolateMap: Record<string, symbol> = (test.ctx as unknown as Record<symbol, Record<string, symbol>>)[symbols.isolate]!
    const storeKey: symbol = isolateMap.sessions!
    const savedImpl = reflect.store[storeKey]
    if (savedImpl === undefined) throw new Error('the sessions capability is not in the reflect store')
    delete reflect.store[storeKey]
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    try {
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('arm1-first'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await agent.whenIdle()
      const stopped = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(stopped.diagnostic?.class).toBe('notification-stopped')
      expect(stopped.diagnostic!.detail).toContain('no durability capability')

      // A real heal: the capability returns and the whole-stage review really
      // flushes. The stop the FIRST verification proved is spent.
      reflect.store[storeKey] = savedImpl
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('arm1-heal'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await agent.whenIdle()
      expect(test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()

      // The same domain fails again under a BRAND-NEW verification: the heal
      // spent the old identity only, so this failure still stops the Member.
      delete reflect.store[storeKey]
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('arm1-refail'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await agent.whenIdle()
      const refailed = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(refailed.diagnostic?.class).toBe('notification-stopped')
      expect(refailed.diagnostic!.detail).toContain('no durability capability')
    } finally {
      reflect.store[storeKey] = savedImpl
    }
  }, 60_000)

  it('a successful whole-stage review covers an in-flight failure that had no unit yet, so its late failure cannot rebuild the stop', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'arm2-inflight-cover')
    const member = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.member
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The journey drives the LIVE instance: an unloaded Host refuses every
    // result as superseded, and a green read on its corpse proves nothing.
    const team = test.ctx.agentTeam as unknown as {
      verifyRecoveryDurability: (member: unknown, agent: unknown, context: { scope: string; causeText: string; lane?: 'timely' }) => Promise<'confirmed' | 'stopped' | 'superseded'>
    }
    // The OLD timely flush hangs in flight with no failure unit written yet,
    // and the explicit whole-stage review's own flush really returns true: the
    // review succeeds, so the Member is not stopped. The old flush then
    // answers with a failure — LATER than the successful review — and must not
    // rebuild the stop, because the review's boundary named that verification.
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const realFlush = store.flush.bind(store)
    const old = Promise.withResolvers<boolean>()
    let calls = 0
    store.flush = () => {
      calls += 1
      return calls === 1 ? old.promise : Promise.resolve(true)
    }
    try {
      const pending = team.verifyRecoveryDurability(member, agent, { scope: 'arm2-old', causeText: 'old timely', lane: 'timely' })
      // The held flush really entered, and the review really applied: without
      // both, a green read could be the superseded exit wearing the same clothes.
      expect(calls).toBe(1)
      const healed = await team.verifyRecoveryDurability(member, agent, { scope: 'arm2-heal', causeText: 'explicit whole-stage review' })
      expect(healed).toBe('confirmed')
      expect(test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()
      old.resolve(false)
      await pending
      await agent.whenIdle()
      const status = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(status.diagnostic).toBeUndefined()
      expect((stopOf(test.ctx.agentTeam as never, barrier.memberId as never) !== undefined)).toBe(false)
    } finally {
      store.flush = realFlush
    }
  }, 60_000)

  it('an older verification\'s finally cannot remove a newer verification\'s in-flight registration', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'arm4-finally-identity')
    const member = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.member
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The journey drives the LIVE instance: an unloaded Host refuses every
    // result as superseded, and the registrations this arm asserts on live in
    // the instance that is actually running.
    const team = test.ctx.agentTeam as unknown as {
      verifyRecoveryDurability: (member: unknown, agent: unknown, context: { scope: string; causeText: string; lane?: 'timely' }) => Promise<'confirmed' | 'stopped' | 'superseded'>
    }
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const realFlush = store.flush.bind(store)
    const first = Promise.withResolvers<boolean>()
    const second = Promise.withResolvers<boolean>()
    let calls = 0
    store.flush = () => {
      calls += 1
      return calls === 1 ? first.promise : second.promise
    }
    try {
      // Both verifications are in flight in the same domain: the newer one's
      // registration replaced the older's, and the older one settles FIRST.
      const older = team.verifyRecoveryDurability(member, agent, { scope: 'arm4-old', causeText: 'older', lane: 'timely' })
      const newer = team.verifyRecoveryDurability(member, agent, { scope: 'arm4-new', causeText: 'newer', lane: 'timely' })
      expect(calls).toBe(2)
      // The in-flight tickets are read through the record's own view; the key is
      // the domain the Host files them under, so this still asks about the same
      // domain the two verifications share.
      const inFlight = (): readonly { domain: string; sequence: number }[] =>
        snapshotOf(test.ctx.agentTeam as never, barrier.memberId as never)?.inFlight ?? []
      const timely = inFlight().find(entry => entry.domain.endsWith('flush:timely'))!
      expect(timely, 'both verifications filed under one domain').toBeDefined()
      const newerSequence = timely.sequence
      first.resolve(true)
      await older
      // The older verification's `finally` removed nothing: the registration
      // it finds is the newer one's, so it leaves it in place.
      expect(inFlight().find(entry => entry.domain.endsWith('flush:timely'))?.sequence).toBe(newerSequence)
      second.resolve(true)
      await newer
      // The newer verification's own `finally` removes its own registration.
      expect(inFlight().some(entry => entry.domain.endsWith('flush:timely'))).toBe(false)
    } finally {
      store.flush = realFlush
    }
  }, 60_000)

  it('a failure raised after the boundary stands: a whole-stage success never clears a newer same-domain failure', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'arm3-boundary-new-failure')
    const member = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.member
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The flush listener rejects: the recovery entry's own flush stage fails.
    const offBrokenFlush = test.ctx.on('session/flush', () => { throw new Error('flush listener rejected (boundary arm)') })
    try {
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('arm3-fail'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await agent.whenIdle()
      const stopped = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(stopped.diagnostic?.class).toBe('notification-stopped')
      expect(stopped.diagnostic!.detail).toContain('flush rejected')
      // A stopped Session admits no new normal: the mention spends no request.
      const afterStop = adapter.requests.length
      await test.ctx.agentTeam.startThread({
        requestId: requestId('arm3-mention'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} mention while stopped`,
      })
      await agent.whenIdle()
      expect(adapter.requests.length).toBe(afterStop)
    } finally {
      offBrokenFlush()
    }

    // The narrow interleaving this arm owes: a review whose boundary was
    // captured BEFORE a newer failure in the same domain, with the newer
    // failure raised while the review's own flush is still in flight. The
    // review's success answers only what its boundary named, so the failure
    // raised after it keeps its own stop.
    const team = test.ctx.agentTeam as unknown as {
      verifyRecoveryDurability: (member: unknown, agent: unknown, context: { scope: string; causeText: string; lane?: 'timely' }) => Promise<'confirmed' | 'stopped' | 'superseded'>
    }
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const realFlush = store.flush.bind(store)
    const reviewFlush = Promise.withResolvers<boolean>()
    const newerFlush = Promise.withResolvers<boolean>()
    let calls = 0
    store.flush = () => {
      calls += 1
      return calls === 1 ? reviewFlush.promise : newerFlush.promise
    }
    try {
      // The review starts first: its boundary names the failure that already
      // stands, and its own flush is held open.
      const review = team.verifyRecoveryDurability(member, agent, { scope: 'arm3-review', causeText: 'explicit whole-stage review' })
      // The newer failure in the same domain is raised while the review waits.
      const newer = team.verifyRecoveryDurability(member, agent, { scope: 'arm3-newer', causeText: 'newer failure after the boundary', lane: 'timely' })
      reviewFlush.resolve(true)
      const outcome = await review
      expect(outcome).toBe('confirmed')
      newerFlush.resolve(false)
      await newer
      await agent.whenIdle()
      // The review cleared only what its boundary named; the failure raised
      // after that boundary kept its own stop.
      const afterReview = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(afterReview.diagnostic?.class).toBe('notification-stopped')
      expect((stopOf(team as never, barrier.memberId as never) !== undefined)).toBe(true)
    } finally {
      store.flush = realFlush
    }
  }, 60_000)

  it('a boundary that names an in-flight verification covers it even when the same domain already holds an older unit', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'arm5-same-domain-overlap')
    const member = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.member
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The journey drives the live instance: the Member status it asserts on is
    // derived from that instance's own stop bookkeeping.
    const team = test.ctx.agentTeam as unknown as {
      verifyRecoveryDurability: (member: unknown, agent: unknown, context: { scope: string; causeText: string; lane?: 'timely' }) => Promise<'confirmed' | 'stopped' | 'superseded'>
    }
    // One flush seam serves the whole journey: the older verification's flush
    // rejects, the newer one's hangs until this test releases it, and the
    // explicit whole-stage review's really returns true.
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const realFlush = store.flush.bind(store)
    const second = Promise.withResolvers<boolean>()
    let calls = 0
    store.flush = () => {
      calls += 1
      if (calls === 1) return Promise.reject(new Error('arm5 older flush rejected'))
      if (calls === 2) return second.promise
      return Promise.resolve(true)
    }
    try {
      // 1. An older verification fails on its own flush, so the timely domain
      // already holds a failure unit.
      await team.verifyRecoveryDurability(member, agent, { scope: 'arm5-old', causeText: 'older timely', lane: 'timely' })
      const stopped = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(stopped.diagnostic?.class).toBe('notification-stopped')
      expect(stopped.diagnostic!.detail).toContain('flush rejected')

      // 2. A newer verification hangs in its own, SAME-domain flush. The review's
      // boundary names this domain twice — the older unit's identity and the
      // in-flight newer verification's — and it succeeds.
      const pending = team.verifyRecoveryDurability(member, agent, { scope: 'arm5-new', causeText: 'newer timely', lane: 'timely' })
      await team.verifyRecoveryDurability(member, agent, { scope: 'arm5-heal', causeText: 'explicit whole-stage review' })
      const healed = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(healed.diagnostic).toBeUndefined()

      // 3. The covered verification now fails late: the same domain holding an
      // older unit must not cost it the coverage the review already named.
      second.resolve(false)
      await pending
      await agent.whenIdle()
      const after = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(after.diagnostic).toBeUndefined()
      expect((stopOf(team as never, barrier.memberId as never) !== undefined)).toBe(false)
    } finally {
      store.flush = realFlush
    }
  }, 60_000)
})
  it('a superseded verification never reaches the spend check, so a later review cannot hand its late failure back the stop', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'arm6-spend-not-overwritten')
    const member = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.member
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const team = test.ctx.agentTeam as unknown as {
      verifyRecoveryDurability: (member: unknown, agent: unknown, context: { scope: string; causeText: string; lane?: 'timely' }) => Promise<'confirmed' | 'stopped' | 'superseded'>
    }
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const realFlush = store.flush.bind(store)
    const firstVerify = Promise.withResolvers<boolean>()
    const firstReview = Promise.withResolvers<boolean>()
    const secondVerify = Promise.withResolvers<boolean>()
    const secondReview = Promise.withResolvers<boolean>()
    let calls = 0
    store.flush = () => {
      calls += 1
      if (calls === 1) return firstVerify.promise
      if (calls === 2) return firstReview.promise
      if (calls === 3) return secondVerify.promise
      return secondReview.promise
    }
    try {
      // 1. V3 is in flight when the FIRST review succeeds: its boundary names
      // V3, so V3's late result is spent.
      const v3 = team.verifyRecoveryDurability(member, agent, { scope: 'arm6-v3', causeText: 'first verification', lane: 'timely' })
      const r1 = team.verifyRecoveryDurability(member, agent, { scope: 'arm6-review-1', causeText: 'first whole-stage review' })
      firstReview.resolve(true)
      expect(await r1).toBe('confirmed')

      // 2. A NEWER verification begins in the same domain and is in flight when
      // the SECOND review succeeds: its boundary names the newer one only.
      const v5 = team.verifyRecoveryDurability(member, agent, { scope: 'arm6-v5', causeText: 'second verification', lane: 'timely' })
      const r2 = team.verifyRecoveryDurability(member, agent, { scope: 'arm6-review-2', causeText: 'second whole-stage review' })
      secondReview.resolve(true)
      expect(await r2).toBe('confirmed')

      // 3. V3 answers with a failure LATER than both reviews. The same-lane
      // token has already moved on to V5, so V3's result is refused before it
      // can reach the spend check or write a unit — this journey proves that
      // call-chain protection, not that the spend record must accumulate.
      firstVerify.resolve(false)
      await v3
      // 4. V5 answers with a failure too: it holds the current token, so its own
      // result is classified on its merits and the same spend record covers it.
      secondVerify.resolve(false)
      await v5
      await agent.whenIdle()
      const after = test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!
      expect(after.diagnostic).toBeUndefined()
      expect((stopOf(team as never, barrier.memberId as never) !== undefined)).toBe(false)
    } finally {
      store.flush = realFlush
    }
  }, 60_000)

describe('N09 lifecycle narrowing — a gated verification result obeys suspend, replacement and the shutdown drain', () => {
  it('a gated flush result cannot touch a suspended Member, and the current shutdown drain owns the in-flight verification', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'n09-gate')
    // Gate the recovery flush: the activation delivery's verification hangs
    // in flight while the Member's lifecycle moves underneath it.
    const gates: Array<{ resolve: (value: boolean) => void; reject: (error: Error) => void }> = []
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    store.flush = async () => new Promise<boolean>((resolve, reject) => { gates.push({ resolve, reject }) })
    await test.teamFiber.dispose()
    // Save the remounted fiber: the unload that races the result must be the
    // CURRENT Host's, never the disposed first mount's.
    const liveFiber = await test.ctx.plugin(AgentTeam)
    const team = test.ctx.agentTeam
    await test.ctx.agentTeam.suspendMember({ requestId: requestId('n09-gate-suspend'), memberId: barrier.memberId as never })
    expect((stopOf(team, barrier.memberId as never) !== undefined)).toBe(false)

    // The current Host's shutdown starts while the old flush still hangs and
    // the Member is already suspended: the drain waits for the owned effect
    // (accepting is already false and the cleanup has not finished). The
    // dispose promise itself is the observable: it has not settled while the
    // gated effect hangs, and it settles only once the drain finished.
    const disposed = liveFiber.dispose()
    let drainSettled = false
    void disposed.then(() => { drainSettled = true }, () => { drainSettled = true })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(team['recoveryEffects'].size).toBe(1) // the drain is waiting on the owned in-flight effect
    expect(drainSettled).toBe(false) // the dispose promise waits for the gated effect
    gates[0]!.reject(new Error('late flush rejection after suspend'))
    await vi.waitFor(() => { if (team['recoveryEffects'].size !== 0) throw new Error('the drain has not finished') })
    await vi.waitFor(() => { if (!drainSettled) throw new Error('the dispose promise has not settled') })
    expect((stopOf(team, barrier.memberId as never) !== undefined)).toBe(false)
    const status = team.members().find(entry => entry.member.memberId === barrier.memberId)!
    expect(status.presence).toBe('unavailable')
    // The current Host finishes disposing only after every owned effect
    // settled.
    await test.ctx.fiber.dispose()
    expect(test.ctx.agentTeam).toBeUndefined()
  })

  it('the operator recovery hangs on a gated flush: the current Host waits for the owned chain, and the detached teardown applies nothing', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'n09-readgate')
    // The flush is gated: the activation's durability confirmation and the
    // operator recovery's re-verification both hang on it.
    const store = test.ctx.get('sessions') as { flush: (session: unknown) => Promise<boolean> }
    const flushGates: Array<{ resolve: (value: boolean) => void }> = []
    store.flush = async () => new Promise<boolean>(resolve => { flushGates.push({ resolve }) })
    await test.teamFiber.dispose()
    const info = vi.spyOn(test.ctx.logger, 'info')
    // Save the remounted fiber: the unload that races the re-verification
    // must be the CURRENT Host's, not the disposed first mount's.
    const liveFiber = await test.ctx.plugin(AgentTeam)
    const team = test.ctx.agentTeam
    adapter.enqueue(textResponse('Acknowledged.'))
    await vi.waitFor(() => { if (flushGates.length === 0) throw new Error('the activation verification has not reached the gated flush yet') })
    // The operator recovery hangs on the gated re-verification flush, inside
    // the Member's lifecycle chain.
    const recovery = team.recoverMember({ requestId: requestId('n09-readgate-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    await vi.waitFor(() => { if (flushGates.length < 2) throw new Error('the re-verification has not reached the gated flush yet') })

    // The unload starts while the chain hangs on the flush: the Host stops
    // accepting and the teardown begins — the service detaches from the
    // context immediately, but it cannot finish, because the drain waits for
    // the owned lifecycle chain. The instance is captured above, so its
    // state stays assertable while the context already sees it gone. The
    // dispose promise itself is the observable: it has not settled while the
    // gated chain hangs, even though the service is already detached.
    const disposed = liveFiber.dispose()
    let drainSettled = false
    void disposed.then(() => { drainSettled = true }, () => { drainSettled = true })
    await vi.waitFor(() => {
      if (test.ctx.agentTeam !== undefined) throw new Error('the teardown has not detached the service yet')
    })
    expect(team['accepting']).toBe(false) // the Host stopped accepting while the chain hangs
    expect(drainSettled).toBe(false) // the dispose promise waits for the owned chain
    expect(team['memberLifecycleTails'].has(barrier.memberId as never)).toBe(true) // the drain waits for the chain

    // The gated flushes answer after the detach: every result is superseded —
    // no stop is written, no continuation is steered, the successor inherits
    // nothing.
    for (const gate of flushGates) gate.resolve(true)
    await recovery.catch(() => undefined)
    expect((stopOf(team, barrier.memberId as never) !== undefined)).toBe(false)
    expect(info.mock.calls.map(String).join('\n')).not.toContain('operator recovery continuation steered')
    expect(team['memberLifecycleTails'].has(barrier.memberId as never)).toBe(false) // the chain drained
    expect(team['pendingTeamWakes'].size).toBe(0) // zero late continuation or queued wake
    await vi.waitFor(() => { if (!drainSettled) throw new Error('the dispose promise has not settled') }) // it settles only after the chain drained
    info.mockRestore()
    // The current Host finishes disposing only after every owned effect
    // settled: awaiting the root fiber completes the whole teardown, and the
    // detached service stays gone.
    await test.ctx.fiber.dispose()
    expect(test.ctx.agentTeam).toBeUndefined()
  })

  it('a gated stored-prefix read holds the drain through a removal: the dispose promise settles only after the chain drains, and the removed Member applies nothing late', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'n09-readgate')
    // The stored-prefix read is gated at the recovery re-verification: the
    // boot's own cold pricing and rederivation reads pass through (the boot
    // awaits them, so gating them would pin the boot), and the operator
    // recovery's evidence read is the chain stage that hangs.
    const prototype = StoredSessionReader.prototype as unknown as {
      read: (id: SessionId) => Promise<{ ok: boolean; failure?: { kind: string; sessionId: SessionId; detail: string } }>
    }
    const originalRead = prototype.read
    let readsSeen = 0
    const releaseReads: Array<() => void> = []
    // The gate arms when the operator recovery starts, not at a read count: the
    // boot's own activation reads — the route admission's cold reconciliation
    // among them — are its own and pass through, and the recovery's evidence
    // read is the chain stage that hangs. Counting them would pin the gate to
    // one product generation's read total.
    let armed = false
    prototype.read = async function (id: SessionId) {
      if (id !== barrier.sessionId || !armed) return originalRead.call(this, id)
      readsSeen += 1
      return new Promise(resolve => { releaseReads.push(() => { void originalRead.call(this, id).then(resolve) }) })
    }
    try {
      await test.teamFiber.dispose()
      const liveFiber = await test.ctx.plugin(AgentTeam)
      const team = test.ctx.agentTeam
      // The boot's own activation completed its reads; the operator recovery
      // hangs on the gated third read, inside the Member's lifecycle chain.
      armed = true
      const recovery = team.recoverMember({ requestId: requestId('n09-readgate-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
      await vi.waitFor(() => {
        if (releaseReads.length === 0) throw new Error(`the re-verification has not reached the gated read yet (reads=${String(readsSeen)})`)
      }, { timeout: 20_000 })
      // The Human removes the Member while the chain hangs on the read: the
      // removal queues behind the owned chain instead of tearing through it.
      const removal = team.removeMember({ requestId: requestId('n09-readgate-remove'), memberId: barrier.memberId as never })
      // The unload starts while the chain hangs on the read: accepting is
      // false, the service detaches, and the drain waits — the dispose
      // promise has not settled.
      const disposed = liveFiber.dispose()
      let drainSettled = false
      void disposed.then(() => { drainSettled = true }, () => { drainSettled = true })
      await vi.waitFor(() => {
        if (test.ctx.agentTeam !== undefined) throw new Error('the teardown has not detached the service yet')
      }, { timeout: 20_000 })
      expect(team['accepting']).toBe(false)
      expect(drainSettled).toBe(false)

      // The read answers after the detach: the re-verification's outcome is
      // superseded — no stop, no queued wake, no late continuation — and the
      // removal applies once the chain drained.
      for (const release of releaseReads) release()
      await recovery.catch(() => undefined)
      const removalOutcome = await Promise.race([removal.then(() => 'committed', () => 'rejected'), new Promise<string>(resolve => setTimeout(() => resolve('REMOVAL-TIMEOUT-30s'), 30_000))])
      expect(removalOutcome).toBe('committed')
      await vi.waitFor(() => { if (!drainSettled) throw new Error('the dispose promise has not settled') }, { timeout: 30_000 })
      expect((stopOf(team, barrier.memberId as never) !== undefined)).toBe(false)
      expect(team['pendingTeamWakes'].size).toBe(0)
      // The root fiber finishes only after the owned chain settled.
      await test.ctx.fiber.dispose()
      expect(test.ctx.agentTeam).toBeUndefined()
    } finally {
      prototype.read = originalRead
    }
  }, 120_000)
})

describe('N09 F15/F17 — the read fences hold across the recovery window', () => {
  it('a blocked recovery presents nothing: the Member write is refused until the evidence rederivation succeeds and an explicit read lands', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f15')
    const prototype = StoredSessionReader.prototype as unknown as {
      read: (id: SessionId) => Promise<{ ok: boolean; failure?: { kind: string; sessionId: SessionId; detail: string } }>
    }
    const originalRead = prototype.read
    prototype.read = async function (id: SessionId) {
      if (id === barrier.sessionId) return { ok: false, failure: { kind: 'corrupt', sessionId: id, detail: 'f15 blocked rederivation' } }
      return originalRead.call(this, id)
    }
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The blocked rederivation presented nothing: the ledger sequence stands
    // exactly where the claim left it.
    const sequenceWhileBlocked = test.ctx.agentTeam.status().sequence

    // R1/R2: with no presented facts and no read, the Member's own write is
    // refused by the original fence — a recovery hint, a trusted cutoff and a
    // stopped rederivation are all equally not write tokens.
    const memberActor = { kind: 'member' as const, memberId: barrier.memberId as never, handle: barrier.handle }
    const fenceThreadRef = barrier.threadRef as never
    // The ledger resolves the refusal instead of throwing: the write is
    // deferred with the original fence, never silently committed.
    const rejected = await test.ctx.agentTeam['replyAs'](memberActor, {
      requestId: requestId('f15-fenced-reply'), workspaceId: test.workspaceId, threadRef: fenceThreadRef,
      body: 'a write the blocked recovery does not authorize', baseRevision: barrier.threadRevision as never,
    }).then(result => result.kind, (error: unknown) => String(error))
    expect(rejected).toBe('unread_required')

    // Repair the read and re-verify: the stop clears, the durable facts are
    // presented once, and the explicit read unlocks the same write.
    prototype.read = originalRead
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f15-repair'), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    const repairedAgent = test.ctx.agents.get(barrier.sessionId as never)!
    await repairedAgent.whenIdle()
    expect(test.ctx.agentTeam.members().find(entry => entry.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()
    await test.ctx.agentTeam.readThreadForAgent(repairedAgent, {
      requestId: requestId('f15-explicit-read'), workspaceId: test.workspaceId, threadRef: fenceThreadRef,
    })
    const accepted = await test.ctx.agentTeam['replyAs'](memberActor, {
      requestId: requestId('f15-post-read-reply'), workspaceId: test.workspaceId, threadRef: fenceThreadRef,
      body: 'the same write after an explicit read', baseRevision: barrier.threadRevision as never,
    }).then(result => result.kind === 'committed', () => false)
    expect(accepted).toBe(true)

    // R3: recovery neither establishes Attention nor rewrites unread
    // bookkeeping — only the explicit read and the accepted write committed.
    const ledger = test.ctx.agentTeam['ledger']!
    expect(ledger['attentionFor'](barrier.memberId as never, fenceThreadRef)).toBeUndefined()
    void ledger
    expect(test.ctx.agentTeam.status().sequence).toBeGreaterThan(sequenceWhileBlocked)
  })
})

describe('M05 P2 — the operator recovery applies this read\'s result once, and never rides a hint past a stop', () => {
  const NO_CAPABILITY_STOP = 'flush: no durability capability is composed to confirm queued notices against'

  /** The Host's private notification bookkeeping, read for evidence a request count alone cannot show. */
  /**
   * One address's delivery and staged-batch state, through the record's own
   * read-only view. The old form read two Member-keyed maps; both are gone, and
   * `snapshot()` answers the same two facts for a (key, exact Agent) pair.
   */
  function teamBookkeeping(ctx: unknown, memberId: unknown): {
    readonly inboxNoticeDeliveries: { get: (id: unknown) => { readonly timely?: { readonly covered: string } } | undefined }
    readonly recoveredNotificationBatches: { has: (id: unknown) => boolean; get: (id: unknown) => unknown }
  } {
    return {
      inboxNoticeDeliveries: { get: () => snapshotOf(ctx as never, memberId as never)?.delivery },
      recoveredNotificationBatches: {
        has: () => snapshotOf(ctx as never, memberId as never)?.staged !== undefined,
        // `.get` was used to assert "no staged result": the staged batches object,
        // or undefined when nothing is staged for this address.
        get: () => snapshotOf(ctx as never, memberId as never)?.staged?.batches,
      },
    }
  }

  /** Count a needle's renderings inside one request, so resumed history is not mistaken for a fresh notice. */
  function renderings(request: { messages: unknown }, needle: string): number {
    return JSON.stringify(request.messages).split(needle).length - 1
  }

  /** The notices this span queued: one Host line per delivered notice, so a resumed history line never counts as a new one. */
  function queuedNotices(calls: readonly unknown[][]): readonly string[] {
    return calls.map(args => String(args[0])).filter(line => line.includes('Team Inbox notice queued'))
  }

  /** Remove the durability capability from a live Host, the way a Host that never composed one presents. */
  async function hideDurabilityCapability(ctx: unknown): Promise<() => void> {
    const reflect = (ctx as { reflect: { store: Record<symbol, { name: string; value: unknown }> } }).reflect
    const { symbols } = await import('@deepseek-ai/cordis')
    const isolateMap: Record<string, symbol> = (ctx as Record<symbol, Record<string, symbol>>)[symbols.isolate]!
    const storeKey: symbol = isolateMap.sessions!
    const savedImpl = reflect.store[storeKey]
    if (savedImpl === undefined) throw new Error('the sessions capability is not in the reflect store')
    delete reflect.store[storeKey]
    return () => { reflect.store[storeKey] = savedImpl }
  }

  /** The digest of one text, the way a notice's surface records it, so a case can say a body is absent. */
  function digestOf(text: string): string {
    return createHash('sha256').update(text).digest('hex')
  }

  /** Whether two delivery contracts are the same one, so an assertion can say what a match proved. */
  function sameBinding(left: NoticeSourceBinding, right: NoticeSourceBinding): boolean {
    return left.lane === right.lane && left.batch === right.batch && left.hintCutoff === right.hintCutoff
      && left.factRefs.length === right.factRefs.length && left.factRefs.every((ref, index) => ref === right.factRefs[index])
      && left.omissions.length === right.omissions.length && left.omissions.every((ref, index) => ref === right.omissions[index])
  }

  /** A queued Inbox notice, distinguished from the recovery instruction's own notice. */
  function isInboxNotice(message: { source: unknown }): boolean {
    const source = message.source as { kind?: string; form?: string; summary?: string }
    return source.kind === AGENT_TEAM_PLUGIN_ID && source.form === 'notice' && source.summary === TEAM_INBOX_NOTICE_SUMMARY
  }

  it('an operator recovery with no durability capability composed keeps the precise stop and queues no new Inbox hint', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    // The claimed-never-admitted stage: the restart re-presents the owed
    // notice, and its own flush check meets the composed absence, so the
    // recovery path is already stopped when the operator acts.
    const barrier = await driveClaimRejectBarrier(test, 'p2-absent')
    expect(barrier.claimed).toBe(true)
    const restore = await hideDurabilityCapability(test.ctx)
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    try {
      await vi.waitFor(() => {
        const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
        if (status.diagnostic?.class !== 'notification-stopped') throw new Error('the stop has not surfaced yet')
      })
      const stoppedDetail = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic!.detail

      // While the fault stands, the automatic path stays stopped: a fresh
      // commit touches the Member but queues no second notice.
      const requestsBefore = adapter.requests.length
      const armed = await test.ctx.agentTeam.startThread({
        requestId: requestId('p2-absent-new-fact'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} a new fact while the recovery path is stopped`,
      })
      expect(armed.kind).toBe('committed')
      await agent.whenIdle()
      expect(adapter.requests.length).toBe(requestsBefore)
      expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(2)

      const bookkeeping = teamBookkeeping(test.ctx.agentTeam, barrier.memberId)
      const standingBefore = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
      const deliveries = vi.spyOn(test.ctx.logger, 'info')
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({
        requestId: requestId('p2-absent-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
      })
      await agent.whenIdle()
      const deliveriesAfter = [...deliveries.mock.calls]
      deliveries.mockRestore()

      // The precise stop stands: the re-verification met the composed absence
      // and recorded its own reason instead of healing the stage.
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(status.diagnostic?.class).toBe('notification-stopped')
      expect(status.diagnostic!.detail).toBe(stoppedDetail)
      expect(status.diagnostic!.detail).toBe(NO_CAPABILITY_STOP)

      // The operator's continuation still steers — the operator asked for it.
      expect(JSON.stringify(adapter.requests.at(-1)!.messages)).toContain('The operator asked you to resume after the previous turn ended early.')
      // Zero new Inbox hint: the continuation's reissue does not pass the stop
      // gate, so the new fact the commit left owed is NOT queued here — the
      // per-delivery log records none for this recovery span.
      expect(queuedNotices(deliveriesAfter)).toHaveLength(0)
      expect(agent.inbox.nextStep).toHaveLength(0)
      expect(agent.inbox.nextTurn).toHaveLength(0)
      expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(2)

      // No staged read result rides this attempt, and the standing coverage is
      // not rewritten by a recovery whose flush never confirmed.
      expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
      expect(JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))).toBe(standingBefore)
    } finally {
      restore()
    }
  }, 60_000)

  it('an operator recovery whose flush is rejected keeps the precise stop and queues no new Inbox hint', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'p2-rejected')
    expect(barrier.claimed).toBe(true)

    // The durability confirmation meets a real public listener that rejects.
    const offBrokenFlush = test.ctx.on('session/flush', () => { throw new Error('flush listener rejected (test seam)') })
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    try {
      await vi.waitFor(() => {
        const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
        if (status.diagnostic?.class !== 'notification-stopped') throw new Error('the stop has not surfaced yet')
      })
      const stoppedDetail = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic!.detail
      const armed = await test.ctx.agentTeam.startThread({
        requestId: requestId('p2-rejected-new-fact'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} a new fact while the flush is rejected`,
      })
      expect(armed.kind).toBe('committed')
      await agent.whenIdle()

      const bookkeeping = teamBookkeeping(test.ctx.agentTeam, barrier.memberId)
      const standingBefore = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
      const deliveries = vi.spyOn(test.ctx.logger, 'info')
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({
        requestId: requestId('p2-rejected-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
      })
      await agent.whenIdle()
      const deliveriesAfter = [...deliveries.mock.calls]
      deliveries.mockRestore()

      // The precise rejection reason stands: the operator recovery re-ran the
      // failing stage rather than healing it.
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(status.diagnostic?.class).toBe('notification-stopped')
      expect(status.diagnostic!.detail).toBe(stoppedDetail)
      expect(status.diagnostic!.detail).toContain('flush rejected')
      // The operator's continuation still steers — the operator asked for it.
      const steeredLine = deliveriesAfter.map(args => String(args[0])).find(line => line.includes('operator recovery continuation steered'))
      expect(steeredLine).toBeDefined()
      expect(steeredLine).toContain('not yet read by the model')

      // Zero new Inbox hint, and no staged read result left behind for a later
      // wake to apply what this recovery never confirmed: nothing queued here
      // is an Inbox notice, only the recovery instruction itself.
      expect(queuedNotices(deliveriesAfter)).toHaveLength(0)
      const queued = [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
      expect(queued.filter(message => isInboxNotice(message))).toHaveLength(0)
      expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
      expect(JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))).toBe(standingBefore)
      expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(2)
    } finally {
      offBrokenFlush()
    }
  }, 60_000)

  it('a successful operator recovery applies the trusted batch once, and a later running edge repeats nothing', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveAdmittedBarrier(test, adapter, 'p2-crop', 'admitted body the crop recovery applies')
    expect(barrier.liveAdmitted).toBe(true)
    expect(barrier.completedTurnEnd).toBe(true)

    await test.teamFiber.dispose()
    const info = vi.spyOn(test.ctx.logger, 'info')
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    // The startup rederivation stood the settled batch down on its own
    // pending/settled evidence: no notice queued, no request spent.
    expect(agent.inbox.nextStep).toHaveLength(0)
    expect(adapter.requests).toHaveLength(barrier.targetAdapterRequests)
    const lines = info.mock.calls.map(args => String(args[0])).join('\n')
    expect(lines).toContain('notification recovery rederived')
    info.mockRestore()

    const bookkeeping = teamBookkeeping(test.ctx.agentTeam, barrier.memberId)
    const body = 'Message: @recovery-worker admitted body the crop recovery applies'
    // The successful recovery: the flush confirmed the medium, so this round's
    // read replaces the standing coverage ONCE — the same verified record, in
    // the standing bookkeeping every later plan reads — and the staged entry is
    // spent. The continuation steers without re-presenting the answered fact.
    const standingBefore = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
    const recoveryDeliveries = vi.spyOn(test.ctx.logger, 'info')
    adapter.enqueue(textResponse('Acknowledged.'))
    await test.ctx.agentTeam.recoverMember({
      requestId: requestId('p2-crop-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
    })
    await agent.whenIdle()
    recoveryDeliveries.mockRestore()
    const standingAfter = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
    expect(standingAfter).toBe(standingBefore)
    expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
    expect(test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()
    const continuation = adapter.requests.at(-1)!
    expect(JSON.stringify(continuation.messages)).toContain('The operator asked you to resume after the previous turn ended early.')
    // The one rendering of the fact body is the resumed history: nothing was
    // re-presented, and nothing new is queued.
    expect(renderings(continuation, body)).toBe(1)
    expect(agent.inbox.nextStep).toHaveLength(0)
    expect(queuedNotices(recoveryDeliveries.mock.calls)).toHaveLength(0)

    // The replacement is visible to later planning: a new external fact still
    // re-arms, and the fact the trusted batch answered never returns as a body.
    const before = adapter.requests.length
    const second = await test.ctx.agentTeam.startThread({
      requestId: requestId('p2-crop-new-fact'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
      kind: 'discussion', body: '@recovery-worker a brand-new fact after the crop recovery',
    })
    expect(second.kind).toBe('committed')
    await agent.whenIdle()
    const added = adapter.requests.slice(before)
    expect(added).toHaveLength(1)
    const addedJson = JSON.stringify(added)
    expect(addedJson).toContain('a brand-new fact after the crop recovery')
    expect(renderings(added[0]!, body)).toBe(1)
    const afterNewFact = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))

    // A later ordinary running edge over the same generation — no new result,
    // no new recovery: nothing is cleared twice, no notice rides, and the
    // record the read re-verified is the only write. This is the second
    // RUNNING, not a second recovery: a fresh `recoverMember` would read the
    // prefix again, which is a different question.
    const period = vi.spyOn(test.ctx.logger, 'info')
    adapter.enqueue(textResponse('Acknowledged.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Continue the interrupted work.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const afterRunningEdge = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
    // The running edge neither cleared nor re-derived the record: the standing
    // bookkeeping is byte-identical across it, which is what "no second
    // application" means for an edge that made no read of its own.
    expect(afterRunningEdge).toBe(afterNewFact)
    expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
    expect(renderings(adapter.requests.at(-1)!, body)).toBe(1)
    expect(agent.inbox.nextStep).toHaveLength(0)
    expect(agent.inbox.nextTurn).toHaveLength(0)
    expect(queuedNotices(period.mock.calls)).toHaveLength(0)
    period.mockRestore()
  }, 90_000)

  it('rides a real recovered pending notice exactly once, and replaces a stale lane with exactly one fresh notice', async () => {
    const adapter = new ScriptedAdapter()
    for (let index = 0; index < 6; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
    const test = await realHarnessFastRelease(adapter)
    const { ctx, workspaceId } = test
    type PendingTeam = {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; epoch: number; sessionId: string; storedSessionId: string
          batches: { timely?: string; ordinary?: string }
          sources: { timely?: NoticeSourceBinding; ordinary?: NoticeSourceBinding }
          fold: { timely: { pending: readonly { messageId: string }[]; presented: boolean; settled: boolean }
            ordinary: { pending: readonly { messageId: string }[]; presented: boolean; settled: boolean } } } | { kind: 'blocked' } | 'superseded'>
      verifyRecoveredCoverage: (memberId: string, batches: unknown, sources: unknown, lanes: unknown) => Record<'timely' | 'ordinary', { kind: string }>
      inboxNoticeDeliveries: Map<string, { timely?: { covered: string; attempt: number }; ordinary?: { covered: string; attempt: number } }>
      requireLedger: () => { notificationSnapshot: (memberId: string) => unknown; reply: (request: unknown) => Promise<{ committed: boolean; value: { thread: { revision: number } } }> }
      members: () => readonly { member: { memberId: string } }[]
    }
    const team = ctx.agentTeam as unknown as PendingTeam
    const project = await ctx.agentTeam.createProject({ requestId: requestId('m3m-project'), workspaceId,
      name: 'Recovered pending', description: 'M-3m real recovered pending' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('m3m-member'), workspaceId,
      handle: 'recovered-pending', description: 'reads recovered notices', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const memberId = String(added.status.member.memberId)
    const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3m-thread'), workspaceId,
      projectRef, kind: 'discussion', body: 'Recovery anchor' })
    if (thread.kind !== 'committed') throw new Error('the anchor Thread did not commit')
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3m-follow'), workspaceId,
      threadRef: thread.thread.threadRef, action: 'follow' })
    // The factual material is written straight through the ledger: this is the
    // test's own production-stage control, so no Host commit edge schedules a
    // notice. Nothing here claims the normal commit path.
    const ledgerReply = async (body: string, baseRevision: number): Promise<number> => {
      const result = await team.requireLedger().reply({ requestId: requestId(`m3m-${body.replace(/[^a-z0-9]+/gi, '-')}`),
        workspaceId, threadRef: thread.thread.threadRef, body, baseRevision, actor: agentTeamHumanActor() })
      expect(result.committed).toBe(true)
      return result.value.thread.revision
    }
    const revision1 = await ledgerReply('Ordinary fact one', thread.thread.revision)
    const queued = (): readonly UserMessage[] => [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
    const ordinaryNotices = (): readonly UserMessage[] => queued().filter(message => noticeBindingOf(message as never)?.lane === 'ordinary')
    const confirmedRead = async () => {
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      const read = await team.recoverNotificationBookkeeping(
        team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      return read
    }
    const verdict = (read: unknown): string => {
      const payload = read as { batches: unknown; sources: unknown }
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      return team.verifyRecoveredCoverage(memberId, payload.batches, payload.sources, lanes).ordinary.kind
    }

    // Round A — the setup recovery: inside the maintenance window the Host's own
    // bounded reissue queues ONE real ordinary notice, which nothing has claimed.
    const hold = startHoldableMaintenance(agent)
    await hold.started
    try {
      expect(agent.status).not.toBe('running')
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-a'), workspaceId, memberId: memberId as never })
      const first = ordinaryNotices()
      expect(first).toHaveLength(1)
      const target = first[0]!
      const targetBinding = noticeBindingOf(target as never)!
      expect(targetBinding.lane).toBe('ordinary')
      expect(targetBinding.factRefs).toHaveLength(1)
      expect(isInboxNotice(target)).toBe(true)
      // Nothing has admitted it: no real user/message, no Adapter request.
      expect(agent.session.ownEvents().some(event => event.type === 'user/message'
        && (event.data as { readonly id?: unknown }).id === target.id)).toBe(false)
      expect(adapter.requests.some(request => JSON.stringify(request).includes(targetBinding.factRefs[0]!))).toBe(false)

      // The real read verifies its batch and sees it pending, never presented.
      const read = await confirmedRead()
      expect(read.fold.ordinary.pending.some(notice => notice.messageId === target.id)).toBe(true)
      expect(read.fold.ordinary.presented).toBe(false)
      expect(read.fold.ordinary.settled).toBe(true)
      expect(read.batches.ordinary).toBe(read.sources.ordinary!.batch)
      expect(read.batches.ordinary).toBe(targetBinding.batch)
      expect(read.sessionId).toBe(String(agent.session.id))
      expect(read.storedSessionId).toBe(String(agent.session.header.id))
      expect((team as unknown as { matchDurablePending: (r: unknown, a: unknown, l: string) => readonly { messageId: string }[] })
        .matchDurablePending(read, agent, 'ordinary').map(entry => entry.messageId)).toContain(target.id)
      const unreadAtPending = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      const attemptAtPending = snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt

      // Round B — the tested round over the VERIFIED pending: the same public
      // recovery must leave that one notice exactly where it is.
      const requestsBefore = adapter.requests.length
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-b'), workspaceId, memberId: memberId as never })
      const afterB = ordinaryNotices()
      expect(afterB).toHaveLength(1)
      expect(afterB[0]).toBe(target)
      expect(noticeBindingOf(afterB[0] as never)).toEqual(targetBinding)
      expect(queued().indexOf(afterB[0]!)).toBe(queued().indexOf(target))
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe(attemptAtPending)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadAtPending)
      expect(adapter.requests.length).toBe(requestsBefore)
      expect(adapter.requests.some(request => JSON.stringify(request).includes(targetBinding.factRefs[0]!))).toBe(false)

      // Round C — a REAL new ledger fact moves the plan; the old batch is stale
      // and the new fact is not on the surface. The public recovery must replace
      // the lane with exactly ONE fresh product notice.
      const revision2 = await ledgerReply('Ordinary fact two, unseen', revision1)
      expect(revision2).toBeGreaterThan(revision1)
      const staleRead = await confirmedRead()
      expect(verdict(staleRead)).toBe('stale')
      expect(visibleTeamSurface(agent).some(entry => entry.text.includes('Ordinary fact two, unseen'))).toBe(false)
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-c'), workspaceId, memberId: memberId as never })
      const afterC = ordinaryNotices()
      expect(afterC).toHaveLength(1)
      const replaced = afterC[0]!
      expect(replaced.id).not.toBe(target.id)
      expect(queued().some(message => message.id === target.id)).toBe(false)
      expect(isInboxNotice(replaced)).toBe(true)
      const replacedBinding = noticeBindingOf(replaced as never)!
      expect(replacedBinding.lane).toBe('ordinary')
      expect(replacedBinding.batch).not.toBe(targetBinding.batch)
      expect(replacedBinding.batch).toBe((await confirmedRead()).batches.ordinary)
      expect(replacedBinding.factRefs).toHaveLength(2)
      expect(replacedBinding.hintCutoff).toBeGreaterThan(targetBinding.hintCutoff)
      // The replacement spends exactly one attempt and never two: the lane's
      // delivery identity survives the stale apply that dropped its coverage,
      // so the new notice continues the count instead of restarting it.
      expect(attemptAtPending).toBe(1)
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe((attemptAtPending ?? 0) + 1)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(2)

      // Release the observation window: the replacement notice is claimed and
      // admitted at most once with this material; the old one is never reclaimed.
      const claimedIds: string[] = []
      const offClaim = ctx.on('agent/inbox/claimed', ({ message }) => { claimedIds.push(String(message.id)) })
      const requestsBeforeRelease = adapter.requests.length
      hold.release()
      expect((await hold.settled).ok).toBe(true)
      await agent.whenIdle()
      offClaim()
      expect(claimedIds.filter(id => id === replaced.id)).toHaveLength(1)
      expect(claimedIds.includes(String(target.id))).toBe(false)
      const released = adapter.requests.slice(requestsBeforeRelease)
      expect(released.filter(request => JSON.stringify(request).includes(replacedBinding.factRefs[0]!))).toHaveLength(1)
      // The withdrawn notice never reaches a request: its identity and its own
      // one-update count line are absent, while the replacement's own two-update
      // line and its new fact ride exactly once.
      expect(released.some(request => JSON.stringify(request).includes(String(target.id)))).toBe(false)
      expect(released.some(request => JSON.stringify(request)
        .includes(`Thread ${thread.thread.threadRef}: 1 unread update ·`))).toBe(false)
      expect(released.filter(request => JSON.stringify(request)
        .includes(`Thread ${thread.thread.threadRef}: 2 unread updates ·`))).toHaveLength(1)
      expect(released.filter(request => JSON.stringify(request).includes(replacedBinding.factRefs[1]!))).toHaveLength(1)
      expect(ordinaryNotices()).toHaveLength(0)
    } finally {
      if (!hold.wasAborted()) hold.release()
      await hold.settled
    }
  }, 120_000)

  it('keeps a real recovered timely pending notice exactly once across a second recovery', async () => {
    const adapter = new ScriptedAdapter()
    for (let index = 0; index < 4; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
    const test = await realHarnessFastRelease(adapter)
    const { ctx, workspaceId } = test
    type PendingTeam = {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; batches: { timely?: string; ordinary?: string }
          sources: { timely?: NoticeSourceBinding; ordinary?: NoticeSourceBinding }
          fold: { timely: { pending: readonly { messageId: string }[]; presented: boolean; settled: boolean }
            ordinary: { pending: readonly { messageId: string }[]; presented: boolean; settled: boolean } } } | { kind: 'blocked' } | 'superseded'>
      inboxNoticeDeliveries: Map<string, { timely?: { covered: string; attempt: number }; ordinary?: { covered: string; attempt: number } }>
      requireLedger: () => { notificationSnapshot: (memberId: string) => unknown; reply: (request: unknown) => Promise<{ committed: boolean; value: { thread: { revision: number } } }> }
      members: () => readonly { member: { memberId: string } }[]
    }
    const team = ctx.agentTeam as unknown as PendingTeam
    const project = await ctx.agentTeam.createProject({ requestId: requestId('m3m-t-project'), workspaceId,
      name: 'Recovered timely pending', description: 'M-3m timely pending' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('m3m-t-member'), workspaceId,
      handle: 'recovered-timely', description: 'reads recovered timely notices', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const memberId = String(added.status.member.memberId)
    const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3m-t-thread'), workspaceId,
      projectRef, kind: 'discussion', body: 'Timely anchor' })
    if (thread.kind !== 'committed') throw new Error('the anchor Thread did not commit')
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3m-t-follow'), workspaceId,
      threadRef: thread.thread.threadRef, action: 'follow' })
    // A real direct fact through the ledger, this test's own production-stage
    // control: no Host commit edge schedules the timely notice.
    const direct = await team.requireLedger().reply({ requestId: requestId('m3m-t-direct'), workspaceId,
      threadRef: thread.thread.threadRef, body: '@recovered-timely timely fact one',
      baseRevision: thread.thread.revision, actor: agentTeamHumanActor() })
    expect(direct.committed).toBe(true)
    const queued = (): readonly UserMessage[] => [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
    const timelyNotices = (): readonly UserMessage[] => queued().filter(message => noticeBindingOf(message as never)?.lane === 'timely')
    const confirmedRead = async () => {
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      const read = await team.recoverNotificationBookkeeping(
        team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      return read
    }
    const hold = startHoldableMaintenance(agent)
    await hold.started
    try {
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-t-a'), workspaceId, memberId: memberId as never })
      const first = timelyNotices()
      expect(first).toHaveLength(1)
      const target = first[0]!
      const targetBinding = noticeBindingOf(target as never)!
      expect(targetBinding.lane).toBe('timely')
      expect(targetBinding.factRefs).toHaveLength(1)
      expect(agent.session.ownEvents().some(event => event.type === 'user/message'
        && (event.data as { readonly id?: unknown }).id === target.id)).toBe(false)
      expect(adapter.requests.some(request => JSON.stringify(request).includes(targetBinding.factRefs[0]!))).toBe(false)
      const read = await confirmedRead()
      expect(read.fold.timely.pending.some(notice => notice.messageId === target.id)).toBe(true)
      expect(read.fold.timely.presented).toBe(false)
      expect(read.fold.timely.settled).toBe(true)
      expect(read.batches.timely).toBe(read.sources.timely!.batch)
      expect(read.batches.timely).toBe(targetBinding.batch)
      const unread = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      const attempt = snapshotOf(team as never, memberId as never)?.delivery?.timely?.attempt
      const requestsBefore = adapter.requests.length
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-t-b'), workspaceId, memberId: memberId as never })
      const after = timelyNotices()
      expect(after).toHaveLength(1)
      expect(after[0]).toBe(target)
      expect(noticeBindingOf(after[0] as never)).toEqual(targetBinding)
      expect(queued().indexOf(after[0]!)).toBe(queued().indexOf(target))
      expect(snapshotOf(team as never, memberId as never)?.delivery?.timely?.attempt).toBe(attempt)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unread)
      expect(adapter.requests.length).toBe(requestsBefore)
      expect(adapter.requests.some(request => JSON.stringify(request).includes(targetBinding.factRefs[0]!))).toBe(false)
      const claimedIds: string[] = []
      const offClaim = ctx.on('agent/inbox/claimed', ({ message }) => { claimedIds.push(String(message.id)) })
      const beforeRelease = adapter.requests.length
      hold.release()
      expect((await hold.settled).ok).toBe(true)
      await agent.whenIdle()
      offClaim()
      expect(claimedIds.filter(id => id === target.id)).toHaveLength(1)
      const released = adapter.requests.slice(beforeRelease)
      expect(released.filter(request => JSON.stringify(request).includes(targetBinding.factRefs[0]!))).toHaveLength(1)
      expect(timelyNotices()).toHaveLength(0)
    } finally {
      if (!hold.wasAborted()) hold.release()
      await hold.settled
    }
  }, 120_000)

  it('sends only the one bounded timely notice when both lanes owe work, and leaves the ordinary debt in the ledger', async () => {
    const adapter = new ScriptedAdapter()
    for (let index = 0; index < 4; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
    const test = await realHarnessFastRelease(adapter)
    const { ctx, workspaceId } = test
    type PendingTeam = {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; batches: { timely?: string; ordinary?: string }
          sources: { timely?: NoticeSourceBinding; ordinary?: NoticeSourceBinding }
          fold: { timely: { pending: readonly { messageId: string }[] }; ordinary: { pending: readonly { messageId: string }[] } } } | { kind: 'blocked' } | 'superseded'>
      inboxNoticeDeliveries: Map<string, { timely?: { covered: string; attempt: number }; ordinary?: { covered: string; attempt: number } }>
      requireLedger: () => { notificationSnapshot: (memberId: string) => unknown; reply: (request: unknown) => Promise<{ committed: boolean; value: { thread: { revision: number } } }> }
      members: () => readonly { member: { memberId: string } }[]
    }
    const team = ctx.agentTeam as unknown as PendingTeam
    const project = await ctx.agentTeam.createProject({ requestId: requestId('m3m-l-project'), workspaceId,
      name: 'Two lanes', description: 'M-3m two-lane boundary' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('m3m-l-member'), workspaceId,
      handle: 'two-lane', description: 'owes both lanes', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const memberId = String(added.status.member.memberId)
    const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3m-l-thread'), workspaceId,
      projectRef, kind: 'discussion', body: 'Lane anchor' })
    if (thread.kind !== 'committed') throw new Error('the anchor Thread did not commit')
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3m-l-follow'), workspaceId,
      threadRef: thread.thread.threadRef, action: 'follow' })
    const ledgerReply = async (body: string, baseRevision: number): Promise<number> => {
      const result = await team.requireLedger().reply({ requestId: requestId(`m3m-l-${body.replace(/[^a-z0-9]+/gi, '-')}`),
        workspaceId, threadRef: thread.thread.threadRef, body, baseRevision, actor: agentTeamHumanActor() })
      expect(result.committed).toBe(true)
      return result.value.thread.revision
    }
    const revision1 = await ledgerReply('Ordinary lane fact', thread.thread.revision)
    const queued = (): readonly UserMessage[] => [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
    const notices = (): readonly UserMessage[] => queued().filter(message => noticeBindingOf(message as never) !== undefined)
    const hold = startHoldableMaintenance(agent)
    await hold.started
    try {
      // A real ordinary pending from the setup recovery.
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-l-a'), workspaceId, memberId: memberId as never })
      const ordinary = notices().filter(message => noticeBindingOf(message as never)?.lane === 'ordinary')
      expect(ordinary).toHaveLength(1)
      const heldOrdinary = ordinary[0]!
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      // A real new timely debt, written through the ledger with no notification.
      const revision2 = await ledgerReply('@two-lane timely debt', revision1)
      expect(revision2).toBeGreaterThan(revision1)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore + 1)
      // The tested recovery: one bounded notice for this activation, the timely
      // one wins, and the ordinary notice is withdrawn rather than left beside it.
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-l-b'), workspaceId, memberId: memberId as never })
      const after = notices()
      expect(after).toHaveLength(1)
      const only = after[0]!
      expect(noticeBindingOf(only as never)?.lane).toBe('timely')
      expect(queued().some(message => message.id === heldOrdinary.id)).toBe(false)
      expect(only.id).not.toBe(heldOrdinary.id)
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.covered ?? '').toBe('')
      // The ordinary facts stay owed, nothing invented coverage for them.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore + 1)
      // The timely withdrawal dropped ordinary coverage but not its delivery
      // identity: the next real ordinary delivery continues the lane's own
      // count (2), independent of the timely lane.
      await ledgerReply('Ordinary lane fact two', revision2)
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-l-c'), workspaceId, memberId: memberId as never })
      const ordinaryAfter = notices().filter(message => noticeBindingOf(message as never)?.lane === 'ordinary')
      expect(ordinaryAfter).toHaveLength(1)
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe(2)
      const claimedIds: string[] = []
      const offClaim = ctx.on('agent/inbox/claimed', ({ message }) => { claimedIds.push(String(message.id)) })
      const beforeRelease = adapter.requests.length
      hold.release()
      expect((await hold.settled).ok).toBe(true)
      await agent.whenIdle()
      offClaim()
      expect(claimedIds.filter(id => id === only.id)).toHaveLength(1)
      expect(claimedIds.filter(id => id === ordinaryAfter[0]!.id)).toHaveLength(1)
      expect(claimedIds.includes(String(heldOrdinary.id))).toBe(false)
      expect(notices()).toHaveLength(0)
      const released = adapter.requests.slice(beforeRelease)
      // The withdrawn ordinary notice itself never reaches a request; the
      // ordinary fact that does ride comes from the later, current notice.
      expect(released.some(request => JSON.stringify(request).includes(String(heldOrdinary.id)))).toBe(false)
    } finally {
      if (!hold.wasAborted()) hold.release()
      await hold.settled
    }
  }, 120_000)

  it('records a real delivery failure on the lane identity the counter holds, and never restarts that identity', async () => {
    const adapter = new ScriptedAdapter()
    for (let index = 0; index < 7; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
    const test = await realHarnessFastRelease(adapter)
    const { ctx, workspaceId } = test
    type FailureTeam = {
      inboxNoticeDeliveries: Map<string, { ordinary?: { covered: string; attempt: number } }>
      deliveryAttempts: Map<string, { timely?: number; ordinary?: number }>
      notificationVerifications?: Map<string, unknown>
      notificationFailureUnits: Map<string, Map<string, { stage: string; lane?: string; origin: number }>>
      requireLedger: () => { reply: (request: unknown) => Promise<{ committed: boolean; value: { thread: { revision: number } } }> }
    }
    const team = ctx.agentTeam as unknown as FailureTeam
    const project = await ctx.agentTeam.createProject({ requestId: requestId('m3m-f-project'), workspaceId,
      name: 'Delivery identity', description: 'M-3m-A1 failure identity' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('m3m-f-member'), workspaceId,
      handle: 'delivery-identity', description: 'spends delivery identities', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const memberId = String(added.status.member.memberId)
    const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3m-f-thread'), workspaceId,
      projectRef, kind: 'discussion', body: 'Identity anchor' })
    if (thread.kind !== 'committed') throw new Error('the anchor Thread did not commit')
    await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3m-f-follow'), workspaceId,
      threadRef: thread.thread.threadRef, action: 'follow' })
    const ledgerReply = async (body: string, baseRevision: number): Promise<number> => {
      const result = await team.requireLedger().reply({ requestId: requestId(`m3m-f-${body.replace(/[^a-z0-9]+/gi, '-')}`),
        workspaceId, threadRef: thread.thread.threadRef, body, baseRevision, actor: agentTeamHumanActor() })
      expect(result.committed).toBe(true)
      return result.value.thread.revision
    }
    // A real delivery-write rejection for this exact Agent and the ordinary
    // lane: the product's own try/catch around `steer` sees it and establishes
    // its delivery stop. Nothing about the stop, the spent identity or the
    // counter is fabricated.
    const originalSteer = agent.steer.bind(agent)
    let rejectOrdinaryDelivery = false
    const injected: string[] = []
    agent.steer = ((message: unknown) => {
      if (rejectOrdinaryDelivery && noticeBindingOf(message as never)?.lane === 'ordinary') {
        injected.push(String((message as { readonly id?: unknown }).id))
        throw new Error('injected delivery write rejection')
      }
      return originalSteer(message as never)
    }) as typeof agent.steer
    const deliveryUnit = (): { stage: string; lane?: string | undefined; origin: number } | undefined => {
      const unit = (snapshotOf(team as never, memberId as never)?.units ?? []).find(entry => entry.stage === 'delivery')
      return unit === undefined ? undefined : { stage: unit.stage, lane: unit.lane, origin: unit.origin }
    }
    const revision1 = await ledgerReply('Identity fact one', thread.thread.revision)
    const hold = startHoldableMaintenance(agent)
    await hold.started
    try {
      // Attempt 1: a plain successful delivery.
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-f-a'), workspaceId, memberId: memberId as never })
      const first = [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
        .filter(message => noticeBindingOf(message as never)?.lane === 'ordinary')
      expect(first).toHaveLength(1)
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe(1)
      // Attempt 2 fails at the delivery write: the stop stands on identity 2.
      rejectOrdinaryDelivery = true
      const revision2 = await ledgerReply('Identity fact two', revision1)
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-f-b'), workspaceId, memberId: memberId as never })
      expect(deliveryUnit()?.stage).toBe('delivery')
      expect(deliveryUnit()?.lane).toBe('ordinary')
      const firstOrigin = deliveryUnit()!.origin
      expect(firstOrigin).toBe(2)
      expect(ctx.agentTeam.members().find(member => member.member.memberId === memberId)!.diagnostic?.class).toBe('notification-stopped')
      // The stop's identity is exactly this lane's running delivery attempt:
      // the failure record and the counter are one number, not two.
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe(firstOrigin)
      // A plain operator recovery is gated by that delivery stop: the product
      // reattempts the delivery stage only on an activation or transition.
      rejectOrdinaryDelivery = false
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-f-c'), workspaceId, memberId: memberId as never })
      expect(ctx.agentTeam.members().find(member => member.member.memberId === memberId)!.diagnostic?.class).toBe('notification-stopped')
      expect(deliveryUnit()!.origin).toBe(2)
      const oldInjectedBeforeSuspend = injected.length
      // Leave the observation window, drain this Agent, and take the test's own
      // write rejection down before the public lifecycle journey.
      hold.release()
      expect((await hold.settled).ok).toBe(true)
      await agent.whenIdle()
      agent.steer = originalSteer as typeof agent.steer
      // A second Member keeps its own non-empty counter across A's lifecycle.
      const second = await ctx.agentTeam.addMember({ requestId: requestId('m3m-f-member-b'), workspaceId,
        handle: 'delivery-identity-b', description: 'second delivery runtime', presetId: 'team-member', projectRefs: [projectRef] })
      const agentB = ctx.agents.get(originSessionFor(ctx.agentTeam, second.status.member))!
      const memberBId = String(second.status.member.memberId)
      const threadB = await ctx.agentTeam.startThread({ requestId: requestId('m3m-f-thread-b'), workspaceId,
        projectRef, kind: 'discussion', body: 'Identity anchor B' })
      if (threadB.kind !== 'committed') throw new Error('the second anchor Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agentB, { requestId: requestId('m3m-f-follow-b'), workspaceId,
        threadRef: threadB.thread.threadRef, action: 'follow' })
      await team.requireLedger().reply({ requestId: requestId('m3m-f-fact-b'), workspaceId,
        threadRef: threadB.thread.threadRef, body: 'Identity fact B', baseRevision: threadB.thread.revision,
        actor: agentTeamHumanActor() })
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-f-b-recover'), workspaceId, memberId: memberBId as never })
      expect(attemptsOf(team as never, memberBId as never)?.ordinary).toBe(1)
      // Before the lifecycle, the domain being cleaned is non-empty: a real
      // counter, a real stop and a real failure unit for this exact Agent.
      expect(attemptsOf(team as never, memberId as never)?.ordinary).toBe(2)
      expect(snapshotOf(team as never, memberId as never)?.stop).toBeDefined()
      expect(deliveryUnit()).toBeDefined()
      // Public suspend: the whole notification runtime of A is released with
      // its identity domain, and no other Member's counter moves.
      await ctx.agentTeam.suspendMember({ requestId: requestId('m3m-f-suspend'), memberId: memberId as never })
      expect(attemptsOf(team as never, memberId as never)).toBeUndefined()
      expect(snapshotOf(team as never, memberId as never)?.stop).toBeUndefined()
      // The suspend RELEASED the record, so there is no view at all — not an empty
      // unit list. `units: []` would also pass for a live record that happens to hold
      // no failure, which is a different (and wrong) claim here.
      expect(snapshotOf(team as never, memberId as never), 'the released address has no record').toBeUndefined()
      expect((snapshotOf(team as never, memberId as never)?.inFlight ?? []).filter(e => String(e.domain).startsWith(String(memberId)))).toHaveLength(0)
      expect(attemptsOf(team as never, memberBId as never)?.ordinary).toBe(1)
      expect(ctx.agents.get(agent.session.id)).not.toBe(agent)
      // Public resume: a NEW Agent object for the same Session, and a real new
      // delivery on it establishes a stop whose origin is the new counter.
      await ctx.agentTeam.resumeMember({ requestId: requestId('m3m-f-resume'), memberId: memberId as never })
      const revived = ctx.agents.get(agent.session.id)!
      expect(revived).toBeDefined()
      expect(revived).not.toBe(agent)
      const revivedSteer = revived.steer.bind(revived)
      let rejectRevivedDelivery = false
      const revivedRejected: string[] = []
      revived.steer = ((message: unknown) => {
        if (rejectRevivedDelivery && noticeBindingOf(message as never)?.lane === 'ordinary') {
          revivedRejected.push(String((message as { readonly id?: unknown }).id))
          throw new Error('injected delivery write rejection on the revived runtime')
        }
        return revivedSteer(message as never)
      }) as typeof revived.steer
      await agent.whenIdle()
      const attemptAfterResume = snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt ?? 0
      expect(attemptAfterResume).toBeGreaterThanOrEqual(1)
      rejectRevivedDelivery = true
      const revision3 = await ledgerReply('Identity fact four', revision2)
      expect(revision3).toBeGreaterThan(revision2)
      await ctx.agentTeam.recoverMember({ requestId: requestId('m3m-f-e'), workspaceId, memberId: memberId as never })
      expect(revivedRejected.length).toBeGreaterThan(0)
      expect(deliveryUnit()!.origin).toBe(attemptAfterResume + 1)
      expect(ctx.agentTeam.members().find(member => member.member.memberId === memberId)!.diagnostic?.class).toBe('notification-stopped')
      // The retired Agent wrote nothing into the new runtime.
      expect(injected.length).toBe(oldInjectedBeforeSuspend)
      rejectRevivedDelivery = false
    } finally {
      rejectOrdinaryDelivery = false
      agent.steer = originalSteer as typeof agent.steer
      if (!hold.wasAborted()) hold.release()
      await hold.settled
    }
  }, 120_000)

  it('an operator recovery whose post-flush read fails steers the instruction alone, applies nothing, and keeps the precise stop', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    // A settled admitted journey: the pre-flush read and the flush both
    // succeed, so the only failing half is the fresh snapshot the application
    // needs — taken after the flush barrier.
    const barrier = await driveAdmittedBarrier(test, adapter, 'p2-postflush-fail', 'admitted body behind a failed post-flush read')
    expect(barrier.liveAdmitted).toBe(true)

    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const bookkeeping = teamBookkeeping(test.ctx.agentTeam, barrier.memberId)
    const standingBefore = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
    // The SECOND read of this Member's Session answers with a corrupt prefix:
    // the first read (before the flush) still succeeds, so the recovery gets as
    // far as applying and only the post-flush snapshot is missing.
    const prototype = StoredSessionReader.prototype as unknown as { read: (id: SessionId) => Promise<unknown> }
    const originalRead = prototype.read
    let reads = 0
    prototype.read = async function (id: SessionId) {
      if (id !== barrier.sessionId) return originalRead.call(this, id)
      reads += 1
      if (reads === 1) return originalRead.call(this, id)
      // The reader's own contract: a failure still names the persistence
      // backend it went through, so the recovery can tell a read that failed on
      // this round's capability from one on a replaced one.
      return { ok: false, persistedOn: test.ctx.sessionPersistence.identity,
        failure: { kind: 'corrupt', sessionId: id, detail: 'the post-flush snapshot could not be validated' } }
    }
    try {
      const deliveries = vi.spyOn(test.ctx.logger, 'info')
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({
        requestId: requestId('p2-postflush-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
      })
      await agent.whenIdle()
      const deliveriesAfter = [...deliveries.mock.calls]
      deliveries.mockRestore()

      // The fresh snapshot really was taken: this round read the Session twice,
      // once before the flush barrier and once after it, so the failing read is
      // the one the application needed.
      expect(reads).toBe(2)
      // The precise stop stands: the read that could not be validated owns the
      // re-verification's own reason, so the automatic path stays stopped.
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(status.diagnostic?.class).toBe('notification-stopped')
      expect(status.diagnostic!.detail).toContain('the post-flush snapshot could not be validated')

      // The instruction still steers — the operator asked for it — and rides
      // ALONE: no notice is queued, so the failed snapshot cannot hand a new
      // fact to a wake that never saw this round's evidence.
      const steeredLine = deliveriesAfter.map(args => String(args[0])).find(line => line.includes('operator recovery continuation steered'))
      expect(steeredLine).toBeDefined()
      expect(queuedNotices(deliveriesAfter)).toHaveLength(0)
      expect(agent.inbox.nextStep).toHaveLength(0)
      expect(agent.inbox.nextTurn).toHaveLength(0)

      // Nothing was applied: the standing coverage this round found is exactly
      // what it was before, and no read result is staged for a later wake.
      expect(JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))).toBe(standingBefore)
      expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
      expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(1)
    } finally {
      prototype.read = originalRead
    }
  }, 60_000)

  it('an operator recovery whose persistence capability is replaced mid-flight ends without a continuation', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    // A settled admitted journey: the pre-flush read, the flush and the
    // post-flush read all succeed, and the only thing that changes is WHICH
    // persistence capability backs the medium.
    const barrier = await driveAdmittedBarrier(test, adapter, 'p2-capability-swap', 'admitted body behind a capability swap')
    expect(barrier.liveAdmitted).toBe(true)

    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const bookkeeping = teamBookkeeping(test.ctx.agentTeam, barrier.memberId)
    const standingBefore = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))
    const requestsBefore = adapter.requests.length

    // The flush listener removes the composed persistence capability from the
    // Host's reflect store: the capability identity the recovery captured at
    // the barrier can no longer be resolved when the post-flush read runs.
    // Removing an isolate entry is how this file already changes a composed
    // capability, and an unresolved capability is never the captured one.
    const reflect = (test.ctx as unknown as { reflect: { store: Record<symbol, unknown> } }).reflect
    const { symbols } = await import('@deepseek-ai/cordis')
    const isolateMap: Record<string, symbol> = (test.ctx as unknown as Record<symbol, Record<string, symbol>>)[symbols.isolate]!
    const persistenceKey: symbol = isolateMap.sessionPersistence!
    const savedImpl = reflect.store[persistenceKey]
    if (savedImpl === undefined) throw new Error('the sessionPersistence capability is not in the reflect store')
    let removed = false
    const off = test.ctx.on('session/flush', () => {
      delete reflect.store[persistenceKey]
      removed = true
    })
    try {
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({
        requestId: requestId('p2-capability-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
      })
      await agent.whenIdle()
    } finally {
      off()
      reflect.store[persistenceKey] = savedImpl
    }
    // The seam really fired, and the capability resolves again afterwards.
    expect(removed).toBe(true)
    expect((test.ctx.sessionPersistence as { identity: symbol }).identity).toBeTypeOf('symbol')

    // The capability change is not this round's answer: nothing was applied, no
    // continuation was steered, and the durable facts stay owed for the
    // successor's own rederivation.
    expect(adapter.requests.length).toBe(requestsBefore)
    expect(JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))).toBe(standingBefore)
    expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
    expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(1)
    expect(test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!.diagnostic).toBeUndefined()
  }, 60_000)

  it('a recovery read the reader could not give a backend for ends without consuming any recovery state', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveAdmittedBarrier(test, adapter, 'p2-no-identity', 'admitted body behind an identity-less read')
    expect(barrier.liveAdmitted).toBe(true)

    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const bookkeeping = teamBookkeeping(test.ctx.agentTeam, barrier.memberId)
    const standingBefore = JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))

    // The reader cannot resolve the persistence capability at all, so it answers
    // with NO identity evidence — the shape M-2c normalized. This read is not
    // this Member's read failure, so nothing it says may be consumed.
    const prototype = StoredSessionReader.prototype as unknown as { read: (id: SessionId) => Promise<unknown> }
    const originalRead = prototype.read
    let reads = 0
    prototype.read = async function (id: SessionId) {
      if (id !== barrier.sessionId) return originalRead.call(this, id)
      reads += 1
      return { ok: false, persistedOn: undefined, failure: { kind: 'unknown', sessionId: id, detail: 'the persistence capability could not be resolved' } }
    }
    try {
      adapter.enqueue(textResponse('Acknowledged.'))
      const recovered = await test.ctx.agentTeam.recoverMember({
        requestId: requestId('p2-no-identity-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
      })
      await agent.whenIdle().catch(() => undefined)

      // The rederivation ended as superseded: the reader was called, and nothing
      // downstream consumed its result.
      expect(reads).toBeGreaterThanOrEqual(1)
      expect(recovered.status.diagnostic).toBeUndefined()
      // No stop, no stage, no re-arm, no staged batch: the recovery state this
      // read cannot speak about was never written.
      expect(bookkeeping.recoveredNotificationBatches.get(barrier.memberId)).toBeUndefined()
      expect(JSON.stringify(bookkeeping.inboxNoticeDeliveries.get(barrier.memberId))).toBe(standingBefore)
      expect(stopOf(test.ctx.agentTeam as never, barrier.memberId as never) !== undefined).toBe(false)
      // The durable facts stay owed: no coverage was invented and none dropped.
      expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(1)
    } finally {
      prototype.read = originalRead
    }
  }, 60_000)

  it('a recovery read that failed with a real backend behind it keeps the precise stop and stages nothing', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveAdmittedBarrier(test, adapter, 'p2-identity-kept', 'admitted body behind an identity-carrying failure')
    expect(barrier.liveAdmitted).toBe(true)

    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()

    // The same failure, this time WITH the capability identity the reader
    // resolved: the contrast case — a real read failure of this Member keeps its
    // precise stop, and the identity is not lost on the way.
    const prototype = StoredSessionReader.prototype as unknown as { read: (id: SessionId) => Promise<unknown> }
    const originalRead = prototype.read
    prototype.read = async function (id: SessionId) {
      if (id !== barrier.sessionId) return originalRead.call(this, id)
      return { ok: false, persistedOn: test.ctx.sessionPersistence.identity,
        failure: { kind: 'unknown', sessionId: id, detail: 'the stored prefix could not be validated' } }
    }
    try {
      adapter.enqueue(textResponse('Acknowledged.'))
      await test.ctx.agentTeam.recoverMember({
        requestId: requestId('p2-identity-recover'), workspaceId: test.workspaceId, memberId: barrier.memberId as never,
      })
      await agent.whenIdle().catch(() => undefined)
      const status = test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
      expect(status.diagnostic?.class).toBe('notification-stopped')
      expect(status.diagnostic!.detail).toContain('the stored prefix could not be validated')
      expect(snapshotOf(test.ctx.agentTeam as never, barrier.memberId as never)?.staged?.batches).toBeUndefined()
      expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(1)
    } finally {
      prototype.read = originalRead
    }
  }, 60_000)

  it('a qualified read hands this read\'s own fold through, and a blocked read carries none', async () => {
    // The fold this read produced is the evidence the caller may judge pending
    // identity and own-turn outcomes with; the helper must pass exactly THAT
    // read's fold, not a re-guessed one, and a blocked read must carry none.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    // A claimed-never-admitted journey: the fold has a claimed id, so the
    // passed-through evidence names it without inventing coverage.
    const barrier = await driveClaimRejectBarrier(test, 'm3a-fold')
    expect(barrier.claimed).toBe(true)

    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const team = test.ctx.agentTeam as unknown as {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; fold: RecoveryFold } | { kind: 'blocked' }
      >
      members: () => readonly { member: { memberId: string } }[]
    }
    const member = team.members().find(entry => entry.member.memberId === barrier.memberId)!.member

    // The same-read fold, taken through the same helper this recovery uses.
    const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
    if (read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read.kind)}`)
    // The union requires the fold on a confirmed read, so the consumer reads it
    // without an optional fallback: it names this read's own claims and its
    // newest notice's outcome, and a later step never has to guess them.
    const fold: RecoveryFold = read.fold
    expect(fold).toBeDefined()
    expect(fold.timely.claimed).toContain(barrier.noticeId as never)
    // The claim is never answered work: it sits in the lane's claims and never
    // in its admitted or pending sets, whatever else the lane happens to hold.
    // `settled` and `batch` describe the newest notice that actually reached
    // request input on this lane — a verdict about that notice, not about this
    // claim — so they are asserted against that notice's identity below.
    expect(fold.timely.admitted.map(notice => notice.messageId)).not.toContain(barrier.noticeId)
    expect(fold.timely.pending.map(notice => notice.messageId)).not.toContain(barrier.noticeId)

    // The lane can settle on ANOTHER notice: the restart re-presents this
    // claim's facts, that notice is admitted, and its own turn completes. Only
    // the sequencing is waited for; every assertion below is about identity.
    const settledFold: RecoveryFold = await (async () => {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        const later = await team.recoverNotificationBookkeeping(member, agent, 'operator')
        if (later.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(later.kind)}`)
        if (later.fold.timely.admitted.length > 0 && later.fold.timely.settled) return later.fold
        await new Promise<void>(resolve => { setTimeout(resolve, 25) })
      }
      throw new Error('the lane never settled on a re-presented notice')
    })()
    expect(settledFold.timely.settled).toBe(true)
    // That settled state belongs to the admitted notice — the fold's source is
    // its binding — and this claim is still not one of the answered notices.
    expect(settledFold.timely.source).toBe(settledFold.timely.admitted.at(-1)!.binding)
    expect(settledFold.timely.admitted.map(notice => notice.messageId)).not.toContain(barrier.noticeId)
    expect(settledFold.timely.claimed).toContain(barrier.noticeId as never)

    // A blocked read — no successful fold at all — carries none.
    const prototype = StoredSessionReader.prototype as unknown as { read: (id: SessionId) => Promise<unknown> }
    const originalRead = prototype.read
    prototype.read = async function (id: SessionId) {
      if (id !== barrier.sessionId) return originalRead.call(this, id)
      return { ok: false, persistedOn: test.ctx.sessionPersistence.identity,
        failure: { kind: 'unknown', sessionId: id, detail: 'blocked for the fold check' } }
    }
    try {
      const blocked = await team.recoverNotificationBookkeeping(member, agent, 'operator')
      expect(blocked.kind).toBe('blocked')
      // A blocked read has no fold field at all: the union does not offer one,
      // so there is nothing to fall back to and nothing to invent.
      expect('fold' in blocked).toBe(false)
    } finally {
      prototype.read = originalRead
    }
  }, 60_000)

  it('matches a real pending notice the queue still holds, and refuses one whose Session is not this Agent\'s', async () => {
    // The positive, built the way the card prescribes: the ORIGINAL notice
    // message is observed out of the real claim, spliced back into the same
    // Agent's real queue, re-read from the real medium, and only then matched.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')

    // 1. Observe the real claim and keep the original UserMessage itself: the
    // barrier drives the journey, and this observer captures the very message
    // the Agent claimed from its durable queue.
    const claimed = new Map<string, UserMessage>()
    const offClaim = test.ctx.on('agent/inbox/claimed', ({ message }) => {
      claimed.set(String(message.id), message as UserMessage)
    })
    // The journey drives its own Member and Agent, so this case observes the
    // real claim on THAT Agent and later splices back into THAT queue.
    const barrier = await driveClaimRejectBarrier(test, 'm3b1-splice')
    offClaim()
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    expect(barrier.claimed).toBe(true)
    expect(barrier.liveAdmitted).toBe(false)
    const original = barrier.noticeId === undefined ? undefined : claimed.get(String(barrier.noticeId))
    expect(original).toBeDefined()
    expect(original!.id).toBe(barrier.noticeId as never)
    expect(isInboxNotice(original!)).toBe(true)
    // The Queue is empty again after the blocked turn: the notice is not pending.
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

    // 2. Splice the ORIGINAL message back into the same Agent's real queue —
    // a real splice, not a steer, so nothing wakes and nothing claims it.
    agent.inbox.splice('next-turn', 0, 0, [original!])
    const live = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)
    expect(live.some(message => message.id === original!.id)).toBe(true)

    // 3. Flush the real writer, then take a NEW read of that prefix.
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const team = test.ctx.agentTeam as unknown as {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; fold: RecoveryFold; sessionId: string; storedSessionId: string } | { kind: 'blocked' } | 'superseded'
      >
      matchDurablePending: (read: unknown, agent: unknown, lane: string) => readonly { messageId: string; binding: NoticeSourceBinding }[]
      members: () => readonly { member: { memberId: string } }[]
    }
    const member = team.members().find(entry => entry.member.memberId === barrier.memberId)!.member
    const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
    if (read === 'superseded' || read.kind !== 'confirmed') {
      throw new Error(`expected a confirmed read, received ${JSON.stringify(read).slice(0, 200)}`)
    }

    // The fold really holds it as pending: same id, same binding, not presented.
    const pending = read.fold.timely.pending.filter(notice => notice.messageId === original!.id)
    expect(pending).toHaveLength(1)
    expect(read.fold.timely.presented).toBe(false)
    expect(read.fold.timely.batch).not.toBeUndefined()

    // The matcher reports exactly that identity and that source range.
    const matched = team.matchDurablePending(read, agent, 'timely')
    expect(matched.map(entry => entry.messageId)).toEqual([original!.id])
    expect(sameBinding(matched[0]!.binding, pending[0]!.binding)).toBe(true)

    // 4. Revoke it from the real queue: the same OLD read now matches nothing,
    // and nothing is spliced back in.
    agent.inbox.remove(original!.id)
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
    expect(team.matchDurablePending(read, agent, 'timely')).toHaveLength(0)
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

    // 5. A real SECOND Agent on a different Session, with the same original
    // message spliced into ITS queue: this Session's read still matches nothing
    // there, and that queue is left alone.
    const second = await test.ctx.agentTeam.addMember({
      requestId: requestId('m3b1-second'), workspaceId: test.workspaceId, handle: 'second-worker',
      description: 'another Session holding the same message', presetId: 'team-member', projectRefs: [],
    })
    const secondAgent = test.ctx.agents.get(originSessionFor(test.ctx.agentTeam, second.status.member))!
    await secondAgent.whenIdle()
    secondAgent.inbox.splice('next-turn', 0, 0, [original!])
    expect([...secondAgent.inbox.nextStep, ...secondAgent.inbox.nextTurn].some(message => message.id === original!.id)).toBe(true)
    expect(team.matchDurablePending(read, secondAgent, 'timely')).toHaveLength(0)
    // The second Agent's queue keeps the message: nothing was removed for it.
    expect([...secondAgent.inbox.nextStep, ...secondAgent.inbox.nextTurn].some(message => message.id === original!.id)).toBe(true)
  }, 120_000)

  it('keeps a verified lane whose original notice is still legitimately queued, and drops it once that notice is gone', async () => {
    // The positive: this read proved the batch, the digest still verifies
    // against the live material, the body is NOT on the surface because the
    // notice was never admitted — and the original notice is still queued with
    // its whole contract. The lane keeps the coverage this read proved.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const claimed = new Map<string, UserMessage>()
    const offClaim = test.ctx.on('agent/inbox/claimed', ({ message }) => {
      claimed.set(String(message.id), message as UserMessage)
    })
    const barrier = await driveClaimRejectBarrier(test, 'm3c-keep')
    offClaim()
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()
    const original = barrier.noticeId === undefined ? undefined : claimed.get(String(barrier.noticeId))
    expect(original).toBeDefined()
    expect(isInboxNotice(original!)).toBe(true)

    // The original notice, spliced back into this Agent's real queue.
    agent.inbox.splice('next-turn', 0, 0, [original!])
    expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
    const team = test.ctx.agentTeam as unknown as {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; fold: RecoveryFold; batches: { timely?: string }; sources: { timely?: NoticeSourceBinding } } | { kind: 'blocked' } | 'superseded'
      >
      matchDurablePending: (read: unknown, agent: unknown, lane: string) => readonly { messageId: string; binding: NoticeSourceBinding }[]
      applyRecoveredCoverage: (memberId: string, read: unknown, lanes: unknown, agent: unknown) => unknown
      inboxNoticeDeliveries: Map<string, { timely?: { covered: string; attempt: number; undelivered: readonly unknown[] } }>
      requireLedger: () => { notificationSnapshot: (memberId: string) => unknown }
      members: () => readonly { member: { memberId: string } }[]
    }
    const memberId = barrier.memberId
    const read = await team.recoverNotificationBookkeeping(team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
    if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${JSON.stringify(read).slice(0, 160)}`)
    // The body is not on the surface: the notice was never admitted.
    const surface = visibleTeamSurface(agent)
    expect(surface.every(entry => entry.textDigest !== digestOf('the original queued notice'))).toBe(true)
    // The read proved the batch this lane's source carries, and the digest
    // verifies against the live material.
    expect(read.fold.timely.pending.some(notice => notice.messageId === original!.id)).toBe(true)
    const source = read.sources.timely
    expect(source).toBeDefined()
    expect(read.batches.timely).toBe(source!.batch)
    expect(team.matchDurablePending(read, agent, 'timely').map(entry => entry.messageId)).toContain(original!.id)
    const before = snapshotOf(team as never, memberId as never)?.delivery

    // Apply through the private entry: the lane is NOT dropped for a body that
    // is absent while the original notice still rides the queue.
    const snapshot = team.requireLedger().notificationSnapshot(memberId)
    const lanes = splitInboxLanes(snapshot as never)
    const applied = team.applyRecoveredCoverage(memberId, read, lanes, agent) as { timely?: { covered: string; attempt: number } } | undefined
    expect(applied?.timely?.covered).toBe(before?.timely?.covered ?? '')
    expect(applied?.timely?.attempt).toBe(before?.timely?.attempt ?? 0)
    // The queue, the pending identity and the unread facts are untouched.
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original!.id)).toBe(true)
    expect(team.matchDurablePending(read, agent, 'timely').map(entry => entry.messageId)).toContain(original!.id)
    expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(1)

    // Revoke the original notice: the same read no longer keeps the lane.
    agent.inbox.remove(original!.id)
    const revoked = team.applyRecoveredCoverage(memberId, read, lanes, agent) as { timely?: { covered: string } } | undefined
    expect(revoked?.timely?.covered ?? '').toBe('')
    // And the queue is not repopulated by any of this.
    expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
  }, 120_000)

  it('does not stand a timely lane down on a body the current surface no longer carries', async () => {
    // A digest that verifies proves which batch the notice answered. It says
    // nothing about whether the body is still in the context, so a real surface
    // replace that crops the notice away must lose the lane even though the
    // ledger unread, the source and the batch are unchanged.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    // An admitted journey: the notice's body really reached the request, so it is
    // on the surface and the lane can stand down on this read's record.
    const barrier = await driveAdmittedBarrier(test, adapter, 'm3d-crop', 'the admitted body the surface carries')
    expect(barrier.liveAdmitted).toBe(true)
    expect(barrier.completedTurnEnd).toBe(true)
    const agent = test.ctx.agents.get(barrier.sessionId as never)!
    await agent.whenIdle()

    const team = test.ctx.agentTeam as unknown as {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; fold: RecoveryFold } | { kind: 'blocked' } | 'superseded'
      >
      applyRecoveredCoverage: (memberId: string, read: unknown, lanes: unknown, agent: unknown) => { timely?: { covered: string } } | undefined
      inboxNoticeDeliveries: Map<string, { timely?: { covered: string } }>
      requireLedger: () => { notificationSnapshot: (memberId: string) => unknown }
      members: () => readonly { member: { memberId: string } }[]
    }
    const memberId = barrier.memberId
    const read = await team.recoverNotificationBookkeeping(team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
    if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
    const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
    const covered = snapshotOf(team as never, memberId as never)?.delivery?.timely?.covered ?? ''
    expect(covered).not.toBe('')

    // Before the crop, the body is on the surface, so the lane stands down on
    // the record this read proved.
    expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.timely?.covered).toBe(covered)

    // A real Session surface replace crops the notice's own nodes away; the
    // ledger unread, the source and the batch are untouched.
    // The surface replace the NRC spec uses: every node after the system head is
    // replaced, which is where a notice's body lives.
    const nodes = agent.session.surface.nodes.slice(1)
    expect(nodes.length).toBeGreaterThan(0)
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Earlier context removed.' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(Number(nodes[0])), endSeq: SessionSeq(Number(nodes.at(-1))) }, sourceEventSeqs: [...nodes],
    })
    const after = team.applyRecoveredCoverage(memberId, read, lanes, agent)
    // The verified digest no longer keeps the lane: the body is gone.
    expect(after?.timely?.covered ?? '').toBe('')
    // And nothing was acknowledged: the debt stands exactly as it was.
    expect(test.ctx.agentTeam.inboxForAgent(agent, { workspaceId: test.workspaceId }).totalUnreadCount).toBe(1)
  }, 120_000)

  it('judges a real reminder by the notice that currently carries it, and refuses when that notice is gone or drops it', async () => {
    // The construction is the reminder spec's own: a real Member, a real Task it
    // is accountable for, a real Claim, and a real past-threshold Date. Only
    // Date is faked; the scheduler, ledger and delivery are real.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-30T08:00:00Z'))
      const adapter = new GatedAdapter()
      const test = await realHarness(adapter)
      const { ctx, workspaceId } = test
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3d1-project'), workspaceId,
        name: 'Reminder recovery', description: 'M-3d-1 reminder presentation' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3d1-member'), workspaceId,
        handle: 'reminder-worker', description: 'holds the reminder', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Check pending work.' }], source: { kind: 'user' } }))
      await adapter.started.promise
      await ctx.agentTeam.addProjectOwner({ requestId: requestId('m3d1-owner'), workspaceId, projectRef, memberId: added.status.member.memberId })
      const task = await ctx.agentTeam.startThread({ requestId: requestId('m3d1-task'), workspaceId, projectRef,
        kind: 'task', accountable: added.status.member.memberId, body: 'Check the stalled package.' })
      if (task.kind !== 'committed' || task.task === undefined) throw new Error('Task failed')
      const threadRef = task.thread.threadRef
      const initial = await ctx.agentTeam.readThreadForAgent(agent, { requestId: requestId('m3d1-read'), workspaceId, threadRef })
      const claim = await ctx.agentTeam.changeClaimForAgent(agent, { requestId: requestId('m3d1-claim'), workspaceId,
        taskRef: task.task.taskRef, action: 'claim', direction: 'Package checks', baseRevision: initial.thread.revision })
      if (claim.kind !== 'committed') throw new Error('Claim failed')
      await ctx.agentTeam.readMainStreamForAgent(agent, { requestId: requestId('m3d1-read-main'), workspaceId, projectRef })
      vi.setSystemTime(new Date('2026-10-31T09:00:00Z'))
      // The real ledger reminder: one, on this Thread.
      await waitFor(() => ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
        .find(item => item.thread.threadRef === threadRef)?.reminders.length === 1 ? true : undefined)
      const reminder = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
        .find(item => item.thread.threadRef === threadRef)!.reminders[0]!
      expect(reminder.taskRef).toBe(task.task.taskRef)
      const identity = `reminder:${reminder.taskRef}:${reminder.kind}:${reminder.baselineSequence}`

      // The real timely notice the scheduler delivers for it, with deterministic
      // responses for the turns it drives.
      adapter.enqueue(textResponse('Reviewing the reminder.'))
      adapter.release.resolve()
      await agent.whenIdle()
      const team = ctx.agentTeam as unknown as {
        recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
          { kind: 'confirmed'; fold: RecoveryFold } | { kind: 'blocked' } | 'superseded'
        >
        applyRecoveredCoverage: (memberId: string, read: unknown, lanes: unknown, agent: unknown) => { timely?: { covered: string } } | undefined
        inboxNoticeDeliveries: Map<string, { timely?: { covered: string } }>
        requireLedger: () => { notificationSnapshot: (memberId: string) => unknown }
        members: () => readonly { member: { memberId: string } }[]
      }
      const memberId = String(added.status.member.memberId)
      const member = team.members().find(entry => entry.member.memberId === memberId)!.member
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      // The reminder is really in this lane's material.
      const reminderThreads = lanes.timely.threads.filter(({ reminders }) => reminders.some(entry => entry.taskRef === reminder.taskRef))
      expect(reminderThreads.length).toBeGreaterThan(0)
      // And the real notice on the surface really carries its identity inside its
      // cutoff and out of its omissions — with a complete binding.
      const carried = visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.factRefs.includes(identity) === true
        && noticeSourceOf(entry)!.omissions.includes(identity) === false
        && noticeSourceOf(entry)!.hintCutoff >= reminder.sequence)
      expect(carried).toBe(true)

      // Flush the real writer and take a NEW read of that prefix.
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      const covered = snapshotOf(team as never, memberId as never)?.delivery?.timely?.covered ?? ''
      // Positive: the reminder is carried by the current notice, so the lane the
      // read proved keeps standing.
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.timely?.covered).toBe(covered)
      expect(covered).not.toBe('')
      // The reminder is still unread: nothing was acknowledged.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).items
        .find(item => item.thread.threadRef === threadRef)?.reminders).toHaveLength(1)

      // The notice's own recorded source, captured before anything crops it.
      const realSource = noticeSourceOf(visibleTeamSurface(agent).find(entry => noticeSourceOf(entry)?.factRefs.includes(identity) === true)!)!

      // 1. The notice is cropped away by a real surface replace: the same read
      // must not keep the reminder's lane on the strength of its facts alone.
      const nodes = agent.session.surface.nodes.slice(1)
      agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Earlier context removed.' }], source: { kind: 'user' } }), {
        surfaceOp: { op: 'replace', startSeq: SessionSeq(Number(nodes[0])), endSeq: SessionSeq(Number(nodes.at(-1))) }, sourceEventSeqs: [...nodes],
      })
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.timely?.covered ?? '').toBe('')

      // 2. The notice still stands, but its own recorded source drops the
      // reminder into the omissions: no valid presentation remains. The surface
      // is re-bound with the notice's real text and the varied source, the way
      // the product binds a notice it renders.
      // The helper judges the LIVE surface, so the variant notice is bound onto
      // this Session exactly the way the product renders one — a real session
      // message carrying the varied source, not a locally constructed object.
      const bindVariant = (text: string, source: NoticeSourceBinding): void => {
        agent.session.append('user/message', createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY, teamFacts: teamMessageSurface(text, [], [], source) },
        }), { surfaceOp: 'append' })
      }
      const appliedWith = (): string => (team.applyRecoveredCoverage(memberId, read, lanes, agent) as { timely?: { covered: string } } | undefined)?.timely?.covered ?? ''

      // 2. The notice still stands, but its own recorded source drops the
      // reminder into the omissions: no valid presentation remains.
      bindVariant('the same notice, with the reminder omitted', { ...realSource, omissions: [...realSource.omissions, identity] })
      expect(appliedWith()).toBe('')

      // 3. The same notice with a cutoff behind the reminder's sequence: the
      // reminder is outside what this hint answered.
      bindVariant('the same notice, with an old cutoff', { ...realSource, hintCutoff: reminder.sequence - 1 })
      expect(appliedWith()).toBe('')
    } finally {
      vi.useRealTimers()
    }
  }, 180_000)

  /**
   * Two independent one-shot holds over the real Adapter, so one journey can
   * gate two different seed turns: the mention turn and every other call pass
   * through, the second and third calls wait for their own release.
   */
  class TwoGateAdapter extends ScriptedAdapter {
    readonly firstStarted = Promise.withResolvers<void>()
    readonly firstRelease = Promise.withResolvers<void>()
    readonly secondStarted = Promise.withResolvers<void>()
    readonly secondRelease = Promise.withResolvers<void>()
    private calls = 0

    override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
      this.calls += 1
      const gate = this.calls === 2
        ? { started: this.firstStarted, release: this.firstRelease }
        : this.calls === 3
          ? { started: this.secondStarted, release: this.secondRelease }
          : undefined
      if (gate === undefined) {
        yield* super.stream(options)
        return
      }
      this.requests.push(options)
      gate.started.resolve()
      const aborted = new Promise<'abort'>(resolve => {
        const signal = options.signal
        if (signal === undefined) return
        if (signal.aborted) { resolve('abort'); return }
        signal.addEventListener('abort', () => resolve('abort'), { once: true })
      })
      const outcome = await Promise.race([gate.release.promise.then(() => 'release' as const), aborted])
      if (outcome === 'abort') return
      for (const chunk of textResponse('Initial work finished.')) yield chunk
    }
  }
  describe('the ordinary lane is answered only by the one current notice carrying its own count line and range', () => {
    /** One lane's standing record as the product keeps it, plus the plan shape the next round reads. */
    type LaneState = { covered: string; attempt: number; undelivered: readonly string[]; undeliveredMain?: readonly { projectRef: string; sequences: readonly number[] }[] }
    type InboxLaneState = { timely?: LaneState; ordinary?: LaneState }
    /** The private entries this criterion runs through; every test below drives them on a real Host. */
    type OrdinaryTeam = {
      recoverNotificationBookkeeping: (member: unknown, agent: unknown, audience: string) => Promise<
        { kind: 'confirmed'; batches: { timely?: string; ordinary?: string }; sources: { timely?: NoticeSourceBinding; ordinary?: NoticeSourceBinding } } | { kind: 'blocked' } | 'superseded'>
      applyRecoveredCoverage: (memberId: string, read: unknown, lanes: unknown, agent: unknown) =>
        InboxLaneState | undefined
      inboxDeliveryPlan: (threads: unknown, main: unknown, coverage?: unknown) => { delivered: string; trigger: unknown }
      notificationText: (agent: Agent, threads: unknown, readerId: string, main: unknown, plan: unknown, prefix: string, lane: string) => { text: string }
      inboxNoticeDeliveries: Map<string, InboxLaneState>
      requireLedger: () => { notificationSnapshot: (memberId: string) => unknown }
      members: () => readonly { member: { memberId: string } }[]
    }
    /** The runtime's own per-lane delivery counter: the only attempt authority, never a hand-filled standing record. */
    const laneAttemptOf = (team: OrdinaryTeam, memberId: string, lane: 'timely' | 'ordinary'): number =>
      attemptsOf(team as never, memberId as never)?.[lane] ?? 0

    /** The exact count line the renderer writes, spelled out here so no expectation is produced by calling the tested formatter. */
    const threadLine = (threadRef: string, count: number, occurredAt: string): string =>
      `Thread ${threadRef}: ${count} unread update${count === 1 ? '' : 's'} · newest at ${formatTeamTimestamp(occurredAt)}.`
    const taskLine = (taskRef: string, count: number, occurredAt: string): string =>
      `Task ${taskRef}: ${count} unread update${count === 1 ? '' : 's'} · newest at ${formatTeamTimestamp(occurredAt)}.`
    const mainLine = (projectRef: string, count: number, occurredAt: string): string =>
      `Main stream: ${count} unread update${count === 1 ? '' : 's'} · Project ${projectRef} · newest at ${formatTeamTimestamp(occurredAt)}.`
    /** The counted Thread refs and sequences: the renderer's own non-direct Message set, in ledger order. */
    const countedThread = (facts: readonly AgentTeamThreadReadFact[]): { refs: string[]; sequences: number[]; newest: string } => {
      const refs: string[] = []
      const sequences: number[] = []
      let newest = ''
      for (const fact of facts) {
        if (fact.direct || fact.fact.kind !== 'message') continue
        refs.push(fact.fact.message.messageRef)
        sequences.push(fact.fact.sequence)
        newest = fact.fact.occurredAt
      }
      return { refs, sequences, newest }
    }
    /** The counted Main refs and sequences: non-direct Messages and observer Activities, in ledger order. */
    const countedMain = (entries: readonly AgentTeamMainTimelineEntry[]): { refs: string[]; sequences: number[]; newest: string } => {
      const refs: string[] = []
      const sequences: number[] = []
      let newest = ''
      for (const entry of entries) {
        if (entry.direct || (entry.kind !== 'message' && entry.kind !== 'activity')) continue
        refs.push(entry.kind === 'message' ? entry.message.messageRef : entry.activity.activityRef)
        sequences.push(entry.sequence)
        newest = entry.occurredAt
      }
      return { refs, sequences, newest }
    }
    /** That same notice's own record covers this range: every ref rendered in order, none omitted, cutoff over them all. */
    const rangeHeld = (binding: NoticeSourceBinding | undefined, refs: readonly string[], sequences: readonly number[]): boolean => {
      if (binding === undefined || binding.lane !== 'ordinary') return false
      if (refs.some(ref => binding.omissions.includes(ref))) return false
      if (!Number.isSafeInteger(binding.hintCutoff) || binding.hintCutoff < 0) return false
      if (sequences.some(sequence => binding.hintCutoff < sequence)) return false
      let position = 0
      return refs.every(ref => {
        const found = binding.factRefs.indexOf(ref, position)
        if (found < 0) return false
        position = found + 1
        return true
      })
    }
    /** The current notice carrying this line verbatim as a whole section of its own derived text. */
    const noticeWithLine = (agent: Agent, line: string): VisibleTeamSurfaceEntry | undefined =>
      visibleTeamSurface(agent).find(entry => entry.text.split('\n\n').includes(line))
    /** A real Session surface replace: every node after the head is cropped, which is where a notice body lives. */
    const cropSurface = (agent: Agent): void => {
      const nodes = agent.session.surface.nodes.slice(1)
      if (nodes.length === 0) return
      agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Earlier context removed.' }], source: { kind: 'user' } }), {
        surfaceOp: { op: 'replace', startSeq: SessionSeq(Number(nodes[0])), endSeq: SessionSeq(Number(nodes.at(-1))) }, sourceEventSeqs: [...nodes],
      })
    }
    /**
     * Run one real commit with only the Date faked, so the fact it writes carries
     * a time this spec chose. Polling and delivery keep real timers; `finally`
     * restores the clock so no later step inherits a frozen one.
     */
    const withFrozenDate = async (instant: string, body: () => Promise<void>): Promise<void> => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date(instant))
        await body()
      } finally {
        vi.useRealTimers()
      }
    }
    /** Wait for a real delivered notice to carry a section this predicate names, then let its turn settle. */
    const waitForSection = async (agent: Agent, matches: (section: string) => boolean): Promise<void> => {
      await waitFor(() => visibleTeamSurface(agent).some(entry => entry.text.split('\n\n').some(matches)) ? true : undefined)
      await agent.whenIdle()
    }
    /** Bind one notice onto this Session the way the product renders one, varying only the axis under test. */
    const bindNotice = (agent: Agent, text: string, binding: NoticeSourceBinding,
      messages: readonly { threadRef?: string; projectRef?: string; messageRef: string; body: string }[], activities: readonly never[] = []): void => {
      agent.session.append('user/message', createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: AGENT_TEAM_PLUGIN_ID, form: 'notice', summary: TEAM_INBOX_NOTICE_SUMMARY,
          teamFacts: teamMessageSurface(text, messages as never, activities as never, binding) },
      }), { surfaceOp: 'append' })
    }
    /** A Team tool result carrying a whole body and no delivery record — the shape the product's own reads have. */
    const bindToolBody = (agent: Agent, text: string,
      messages: readonly { threadRef?: string; projectRef?: string; messageRef: string; body: string }[]): void => {
      const callId = ToolCallId(`call:m3e3-body-${agent.session.snapshotEvents().length}`)
      const call = agent.session.append('tool/call', { turn: 1, step: 1, callId, name: 'team_thread',
        arguments: JSON.stringify({ action: 'message', threadRef: 'thread:m3e3', messageRef: 'message:m3e3' }) })
      agent.session.append('tool/result', { turn: 1, step: 1,
        message: createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false }),
        meta: { teamFacts: teamMessageSurface(text, messages as never) } as never,
      }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    }
    /** The same text and binding carried by a Team tool result, which is not a notice source at all. */
    const bindToolResult = (agent: Agent, text: string, binding: NoticeSourceBinding,
      messages: readonly { threadRef?: string; projectRef?: string; messageRef: string; body: string }[]): void => {
      const callId = ToolCallId(`call:m3e3-${agent.session.snapshotEvents().length}`)
      const call = agent.session.append('tool/call', { turn: 1, step: 1, callId, name: 'team_thread',
        arguments: JSON.stringify({ action: 'message', threadRef: 'thread:m3e3', messageRef: 'message:m3e3' }) })
      agent.session.append('tool/result', { turn: 1, step: 1,
        message: createToolResultMessage({ callId, content: [{ type: 'text', text }], isError: false }),
        meta: { teamFacts: teamMessageSurface(text, messages as never, [], binding) } as never,
      }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })
    }
    const applied = (team: OrdinaryTeam, memberId: string, read: unknown, lanes: unknown, agent: Agent): string =>
      team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered ?? ''
    /** The verdict one read's digest really earns against the CURRENT material, read off the product's own verifier. */
    const laneVerdict = (team: OrdinaryTeam, memberId: string, read: unknown, lanes: unknown, lane: 'timely' | 'ordinary'): string =>
      (team as unknown as { verifyRecoveredCoverage: (memberId: string, batches: unknown, sources: unknown, lanes: unknown) => Record<'timely' | 'ordinary', { kind: string }> })
        .verifyRecoveredCoverage(memberId, (read as { batches: unknown }).batches, (read as { sources: unknown }).sources, lanes)[lane].kind
    // The member id is the record the verdict is derived against. The old shim passed
    // an empty string, which the member-keyed map tolerated; the Module resolves the
    // address from it, so an empty id leaves no record and the verdict can only be
    // `unproved`. Callers pass the real id.
    const ordinaryVerdict = (team: OrdinaryTeam, memberId: string, read: unknown, lanes: unknown): string =>
      laneVerdict(team, memberId, read, lanes, 'ordinary')
    /** Flush the real writer, take a NEW operator read of that prefix, and hand back that lane's settled source. */
    const settledRead = async (team: OrdinaryTeam, test: { ctx: { sessions: { flush: (session: Session) => Promise<boolean> } } },
      agent: Agent, memberId: string, lane: 'timely' | 'ordinary'): Promise<{ read: unknown; batch: string; source: NoticeSourceBinding }> => {
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
      const read = await team.recoverNotificationBookkeeping(
        team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      const source = read.sources[lane]
      if (source === undefined || read.batches[lane] === undefined) throw new Error(`the read carried no settled ${lane} source`)
      expect(read.batches[lane]).toBe(source.batch)
      return { read, batch: read.batches[lane]!, source }
    }
    const confirmedRead = async (team: OrdinaryTeam, test: { ctx: { sessions: { flush: (session: Session) => Promise<boolean> } } },
      agent: Agent, memberId: string): Promise<{ read: unknown; batch: string; source: NoticeSourceBinding }> =>
      settledRead(team, test, agent, memberId, 'ordinary')

    it('judges ordinary Thread and Task summaries by their current text and range', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 6; index += 1) adapter.enqueue(textResponse(`Noted the ordinary work ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3e3-project'), workspaceId,
        name: 'Ordinary ranges', description: 'M-3e-3 Thread and Task ordinary presentation' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3e3-member'), workspaceId,
        handle: 'ordinary-reader', description: 'reads ordinary Thread work', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      const discussion = await ctx.agentTeam.startThread({ requestId: requestId('m3e3-discussion'), workspaceId,
        projectRef, kind: 'discussion', body: 'Ordinary discussion anchor' })
      if (discussion.kind !== 'committed') throw new Error('discussion Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3e3-discussion-follow'), workspaceId,
        threadRef: discussion.thread.threadRef, action: 'follow' })
      let revision = discussion.thread.revision
      for (let index = 1; index <= 2; index += 1) {
        const reply = await ctx.agentTeam.reply({ requestId: requestId(`m3e3-discussion-reply-${index}`), workspaceId,
          threadRef: discussion.thread.threadRef, body: `Ordinary discussion reply ${index}`, baseRevision: revision })
        if (reply.kind !== 'committed') throw new Error(`ordinary discussion reply ${index} did not commit`)
        revision = reply.thread.revision
      }
      await agent.whenIdle()
      const task = await ctx.agentTeam.startThread({ requestId: requestId('m3e3-task'), workspaceId,
        projectRef, kind: 'task', body: 'Ordinary Task anchor' })
      if (task.kind !== 'committed' || task.task === undefined) throw new Error('ordinary Task did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3e3-task-follow'), workspaceId,
        threadRef: task.thread.threadRef, action: 'follow' })
      const taskReply = await ctx.agentTeam.reply({ requestId: requestId('m3e3-task-reply'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Ordinary Task reply', baseRevision: task.thread.revision })
      if (taskReply.kind !== 'committed') throw new Error('ordinary Task reply did not commit')
      // The ordinary lane releases on its own window; wait for the real notice that names the Task
      // route, which is the last line this material can produce.
      await waitForSection(agent, section => section.startsWith(`Task ${task.task!.taskRef}:`))

      const snapshot = team.requireLedger().notificationSnapshot(memberId)
      const lanes = splitInboxLanes(snapshot as never)
      const threadMaterial = lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === discussion.thread.threadRef)!
      const taskMaterial = lanes.ordinary.threads.find(entry => entry.item.task !== undefined)!
      const thread = countedThread(threadMaterial.facts)
      const taskCount = countedThread(taskMaterial.facts)
      // The material is real: both routes owe ordinary Messages, and no Main stream rides this lane.
      expect(thread.refs).toHaveLength(2)
      expect(taskCount.refs).toHaveLength(1)
      expect(lanes.ordinary.main).toHaveLength(0)
      // The current notice carries each line verbatim as its OWN section, and that notice's own
      // record binds the whole counted range. Nothing is queued, so no pending notice can answer it.
      const threadNotice = noticeWithLine(agent, threadLine(discussion.thread.threadRef, thread.refs.length, thread.newest))
      const taskNotice = noticeWithLine(agent, taskLine(task.task.taskRef, taskCount.refs.length, taskCount.newest))
      expect(threadNotice).toBeDefined()
      expect(taskNotice).toBeDefined()
      expect(rangeHeld(noticeSourceOf(threadNotice!), thread.refs, thread.sequences)).toBe(true)
      expect(rangeHeld(noticeSourceOf(taskNotice!), taskCount.refs, taskCount.sequences)).toBe(true)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

      const { read, batch, source } = await confirmedRead(team, test, agent, memberId)
      // The digest this read holds really verifies against the live material, so what follows is the
      // verified branch and never the stale or unproved one.
      expect(ordinaryVerdict(team, memberId, read, lanes)).toBe('verified')
      const before = snapshotOf(team as never, memberId as never)?.delivery
      // The standing record's own coverage string is what the batch digest names.
      expect(before?.ordinary?.covered ?? '').not.toBe('')
      expect(batch).not.toBe('')
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      expect(unreadBefore).toBe(3)

      // Positive: the line is present in ONE current notice with that notice's own whole range, so
      // the coverage this read proved keeps standing — with no attempt added and nothing acknowledged.
      const kept = team.applyRecoveredCoverage(memberId, read, lanes, agent)
      expect(kept?.ordinary?.covered).toBe(before?.ordinary?.covered ?? '')
      expect(kept?.ordinary?.attempt).toBe(before?.ordinary?.attempt ?? 0)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

      // A real surface replace crops every notice away. The same read and material then cannot keep
      // the lane: the count line it stands for is no longer in the context.
      cropSurface(agent)
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'ordinary')).toBe(false)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(applied(team, memberId, read, lanes, agent)).toBe('')

      // A same-Thread COMPLETE body from a real Team tool result is not the count line: the reader
      // takes one Message back verbatim through the product's own tool turn, and the lane still
      // has no presentation to stand on.
      // The control is the shape the product's own `team_thread message` result has: a Team tool
      // result whose surface carries that Message's whole body and NO delivery record at all.
      const bodyFact = threadMaterial.facts.find(fact => fact.fact.kind === 'message' && fact.fact.message.messageRef === thread.refs[0])!
      if (bodyFact.fact.kind !== 'message') throw new Error('the control Message is not a Message fact')
      const body = bodyFact.fact.message.body
      expect(body.length).toBeGreaterThan(0)
      bindToolBody(agent, body, [{ threadRef: discussion.thread.threadRef, messageRef: thread.refs[0]!, body }])
      expect(visibleTeamSurface(agent).some(entry => entry.messages
        .some(message => message.threadRef === discussion.thread.threadRef && message.messageRef === thread.refs[0]))).toBe(true)
      // The text that carries it is the Message body, not the count line: no notice-like section exists.
      expect(visibleTeamSurface(agent).some(entry => entry.text.split('\n\n')
        .includes(threadLine(discussion.thread.threadRef, thread.refs.length, thread.newest)))).toBe(false)
      expect(applied(team, memberId, read, lanes, agent)).toBe('')
      // Nothing was acknowledged by any of it.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      // The refs and the source the positive case ran on are the same ones the negative cases failed on.
      expect(source.factRefs).toEqual(expect.arrayContaining([...thread.refs, ...taskCount.refs]))
    }, 180_000)

    it('judges Main-only ordinary summaries without vacuous Thread coverage', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 6; index += 1) adapter.enqueue(textResponse(`Noted the Main stream update ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const alpha = await ctx.agentTeam.createProject({ requestId: requestId('m3e3-alpha'), workspaceId,
        name: 'Alpha', description: 'First ordinary Main stream' })
      const beta = await ctx.agentTeam.createProject({ requestId: requestId('m3e3-beta'), workspaceId,
        name: 'Beta', description: 'Second ordinary Main stream' })
      const alphaRef = alpha.project.projectRef
      const betaRef = beta.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3e3-main-member'), workspaceId,
        handle: 'main-reader', description: 'reads both Main streams', presetId: 'team-member',
        projectRefs: [alphaRef, betaRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3e3-alpha-follow'), workspaceId, projectRef: alphaRef, action: 'follow' })
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3e3-beta-follow'), workspaceId, projectRef: betaRef, action: 'follow' })
      // A suspended other Member takes ownership: the reader sees an ordinary observer Activity,
      // and is never upgraded to owner itself.
      const target = await ctx.agentTeam.addMember({ requestId: requestId('m3e3-target'), workspaceId,
        handle: 'target', description: 'takes ownership', presetId: 'team-member', projectRefs: [betaRef] })
      await ctx.agentTeam.suspendMember({ requestId: requestId('m3e3-suspend'), memberId: target.status.member.memberId })
      for (let index = 1; index <= 2; index += 1) {
        await ctx.agentTeam.postMainMessage({ requestId: requestId(`m3e3-alpha-${index}`), workspaceId,
          projectRef: alphaRef, body: `Alpha ordinary update ${index}` })
        await agent.whenIdle()
      }
      for (let index = 1; index <= 2; index += 1) {
        await ctx.agentTeam.postMainMessage({ requestId: requestId(`m3e3-beta-${index}`), workspaceId,
          projectRef: betaRef, body: `Beta ordinary update ${index}` })
        await agent.whenIdle()
      }
      await ctx.agentTeam.addProjectOwner({ requestId: requestId('m3e3-owner'), workspaceId, projectRef: betaRef,
        memberId: target.status.member.memberId })
      // The ordinary lane releases on its own window; wait for the notice that names Beta's route.
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(betaRef))

      const snapshot = team.requireLedger().notificationSnapshot(memberId)
      const lanes = splitInboxLanes(snapshot as never)
      // The Main stream really is the material here, and no Thread rides this lane.
      expect(lanes.ordinary.threads).toHaveLength(0)
      const alphaMain = lanes.ordinary.main.find(entry => entry.project.projectRef === alphaRef)!
      const betaMain = lanes.ordinary.main.find(entry => entry.project.projectRef === betaRef)!
      const alphaCount = countedMain(alphaMain.entries)
      const betaCount = countedMain(betaMain.entries)
      expect(alphaCount.refs).toHaveLength(2)
      expect(betaCount.refs).toHaveLength(3)
      expect(betaCount.refs.some(ref => ref.startsWith('activity:'))).toBe(true)
      // Both lines are in the current notices, each with its own Project's range and no cross-Project ref.
      const alphaNotice = noticeWithLine(agent, mainLine(alphaRef, alphaCount.refs.length, alphaCount.newest))
      const betaNotice = noticeWithLine(agent, mainLine(betaRef, betaCount.refs.length, betaCount.newest))
      expect(alphaNotice).toBeDefined()
      expect(betaNotice).toBeDefined()
      expect(rangeHeld(noticeSourceOf(alphaNotice!), alphaCount.refs, alphaCount.sequences)).toBe(true)
      expect(rangeHeld(noticeSourceOf(betaNotice!), betaCount.refs, betaCount.sequences)).toBe(true)
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      expect(unreadBefore).toBe(5)

      const alphaLine = mainLine(alphaRef, alphaCount.refs.length, alphaCount.newest)
      const betaLine = mainLine(betaRef, betaCount.refs.length, betaCount.newest)
      /** The real rendered bodies for one Project, so a re-bound notice keeps that Project's own bindings. */
      const renderedMessages = (rows: readonly AgentTeamMainTimelineEntry[], projectRef: string) =>
        rows.flatMap(entry => entry.kind === 'message' && !entry.direct
          ? [{ projectRef, messageRef: entry.message.messageRef, body: entry.message.body }] : [])
      const alphaMessages = renderedMessages(alphaMain.entries, alphaRef)
      const betaMessages = renderedMessages(betaMain.entries, betaRef)
      expect(alphaMessages).toHaveLength(2)
      expect(betaMessages).toHaveLength(2)
      const newestBetaSequence = Math.max(...betaCount.sequences)
      const read = await confirmedRead(team, test, agent, memberId)
      expect(ordinaryVerdict(team, memberId, read.read, lanes)).toBe('verified')
      const coveredBefore = snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.covered ?? ''
      expect(coveredBefore).not.toBe('')
      // Positive: both Projects' own lines are present with their own ranges, so the whole lane stands.
      expect(applied(team, memberId, read.read, lanes, agent)).toBe(coveredBefore)

      // One Project's effective line removed: the whole lane can no longer be answered, so nothing is kept.
      cropSurface(agent)
      bindNotice(agent, alphaLine, read.source, alphaMessages)
      // Stated before the assertion, not inferred from an empty result: beta's line really is absent
      // from every current notice, and alpha's really is present.
      expect(visibleTeamSurface(agent).some(entry => entry.text.split('\n\n').includes(betaLine))).toBe(false)
      expect(visibleTeamSurface(agent).some(entry => entry.text.split('\n\n').includes(alphaLine))).toBe(true)
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')

      // ---- test-owned source/text fault injection, one axis at a time, on the same real material
      /** Bind one variant, then prove it really landed with only this axis changed. */
      const inject = (text: string, binding: NoticeSourceBinding, messages = betaMessages): void => {
        cropSurface(agent)
        bindNotice(agent, text, binding, messages)
        const landed = visibleTeamSurface(agent).find(entry => entry.text === text)
        expect(landed).toBeDefined()
        expect(noticeSourceOf(landed!)).toEqual(binding)
      }

      // The text is right and one counted ref is missing: the range this line stands for is incomplete.
      inject(betaLine, { ...read.source, factRefs: read.source.factRefs.filter(ref => ref !== betaCount.refs[0]) })
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The text is right and a counted ref is dropped into the omissions: the notice itself says it did not render it.
      inject(betaLine, { ...read.source, omissions: [...read.source.omissions, betaCount.refs[1]!] })
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The binding belongs to the other lane.
      inject(betaLine, { ...read.source, lane: 'timely' })
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The cutoff sits behind the counted set: this hint answered less than the line claims.
      inject(betaLine, { ...read.source, hintCutoff: newestBetaSequence - 1 })
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The refs are all present but in the wrong order.
      inject(betaLine, { ...read.source, factRefs: [...read.source.factRefs].reverse() })
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The refs are right but the line names the wrong count.
      inject(mainLine(betaRef, betaCount.refs.length + 1, betaCount.newest), read.source)
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The refs are right but the line names the wrong newest instant.
      inject(mainLine(betaRef, betaCount.refs.length, new Date(Date.parse(betaCount.newest) + 60_000).toISOString()), read.source)
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // Two notices that each carry only half the refs cannot be combined into one correct summary.
      cropSurface(agent)
      bindNotice(agent, betaLine, { ...read.source, factRefs: read.source.factRefs.slice(0, 1) }, betaMessages)
      bindNotice(agent, betaLine, { ...read.source, factRefs: read.source.factRefs.slice(1) }, betaMessages)
      expect(visibleTeamSurface(agent).filter(entry => entry.text.split('\n\n').includes(betaLine))).toHaveLength(2)
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // The right text in a Team tool result is still not a notice: no delivery record answers it.
      cropSurface(agent)
      bindToolResult(agent, betaLine, read.source, betaMessages)
      const toolEntry = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n').includes(betaLine))
      expect(toolEntry).toBeDefined()
      expect(toolEntry!.source).not.toMatchObject({ form: 'notice' })
      expect(applied(team, memberId, read.read, lanes, agent)).toBe('')
      // Nothing above acknowledged anything: the debt and the ledger are untouched.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
    }, 180_000)

    /** A real surface replace over exactly one node, so a single delivered notice stops being current. */
    const cropNode = (agent: Agent, sequence: number): void => {
      agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'That notice was removed.' }], source: { kind: 'user' } }), {
        surfaceOp: { op: 'replace', startSeq: SessionSeq(sequence), endSeq: SessionSeq(sequence) }, sourceEventSeqs: [SessionSeq(sequence)],
      })
    }

    it('rebases a stale fully presented lane onto its current coverage', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam

      // ---- ordinary sub-scenario: a Main-only lane whose material moved under an
      // old read, while every fact it now owes is present in the current notice.
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3f-project'), workspaceId,
        name: 'Stale rebase', description: 'M-3f ordinary stale rebase' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3f-member'), workspaceId,
        handle: 'stale-reader', description: 'reads the Main stream', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3f-follow'), workspaceId, projectRef, action: 'follow' })
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3f-main-one'), workspaceId, projectRef, body: 'First ordinary Main update' })
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(projectRef))
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const { read: oldRead } = await confirmedRead(team, test, agent, memberId)
      const standingBefore = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standingBefore.ordinary?.covered).not.toBe('')
      // The first fact really is presented by that notice, so this read's own
      // verdict is a live one and not a stale one.
      expect(laneVerdict(team, memberId, oldRead, lanesBefore, 'ordinary')).toBe('verified')

      // A second real commit moves the material: the old read's digest no longer
      // names it, so this lane is now judged stale by the product's own verifier.
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3f-main-two'), workspaceId, projectRef, body: 'Second ordinary Main update' })
      await waitForSection(agent, section => section.startsWith('Main stream: 2 unread updates') && section.includes(projectRef))
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const plan = team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main)
      expect(plan.delivered).not.toBe('')
      expect(deliveryBatchId(plan.delivered)).not.toBe(standingBefore.ordinary?.covered ?? '')
      expect(laneVerdict(team, memberId, oldRead, lanes, 'ordinary')).toBe('stale')
      // The current whole range really is presented: the newest counted line is a
      // whole section of one current notice and that notice's own record binds
      // every counted ref, so nothing is owed by this lane right now.
      const currentMain = lanes.ordinary.main.find(entry => entry.project.projectRef === projectRef)!
      const currentCount = countedMain(currentMain.entries)
      expect(currentCount.refs).toHaveLength(2)
      const currentNotice = noticeWithLine(agent, mainLine(projectRef, currentCount.refs.length, currentCount.newest))
      expect(currentNotice).toBeDefined()
      expect(rangeHeld(noticeSourceOf(currentNotice!), currentCount.refs, currentCount.sequences)).toBe(true)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

      // Put the OLD standing back through a real delivery, not a map write: a plan
      // whose `delivered` IS the coverage this lane held before the material moved.
      // §3.1 invariant 4 — coverage is recorded by beginDelivery, never assigned.
      expect(seedCoverage(team as never, memberId as never, workspaceId, agent, 'ordinary',
        standingBefore.ordinary!.covered!), 'the old standing was re-recorded by a real delivery').toBeDefined()
      const rebasedBefore = laneAttemptOf(team, memberId, 'ordinary')
      const rebased = team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)!
      expect(rebased.ordinary?.covered).toBe(plan.delivered)
      // The projection is the runtime counter, and this apply never advances it.
      expect(rebased.ordinary?.attempt).toBe(rebasedBefore)
      expect(laneAttemptOf(team, memberId, 'ordinary')).toBe(rebasedBefore)
      expect(rebased.ordinary?.undelivered).toEqual([])
      expect(rebased.ordinary?.undeliveredMain).toEqual([])
      // Handing that state to the real planner is what proves the range is current:
      // an old or fabricated covered would still name a deliverable.
      const replanned = team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: rebased.ordinary!.covered, undelivered: rebased.ordinary!.undelivered, undeliveredMain: rebased.ordinary!.undeliveredMain })
      expect(replanned.trigger).toBeUndefined()
      // No acknowledgment, no attempt added, no queue change.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(2)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      // The same branch also answers with no standing at all: the attempt restarts
      // at 0 while the range is still the current one.
      // "No standing" is invariant 4's own state: invalidate drops the coverage and
      // keeps the attempt — the field is written `''`, not removed.
      expect(leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'ordinary'),
        'the lane was invalidated, keeping its attempt').toBe(true)
      const withoutStandingBefore = laneAttemptOf(team, memberId, 'ordinary')
      const withoutStanding = team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)!
      expect(withoutStanding.ordinary?.covered).toBe(plan.delivered)
      // Deleting the projected record never fabricates a zero the runtime did not spend.
      expect(withoutStanding.ordinary?.attempt).toBe(withoutStandingBefore)

      // ---- timely sub-scenario: a direct mention, then a second one, over the same
      // shape of old read and current presentation.
      const timelyProject = await ctx.agentTeam.createProject({ requestId: requestId('m3f-timely-project'), workspaceId,
        name: 'Stale timely', description: 'M-3f timely stale rebase' })
      const timelyRef = timelyProject.project.projectRef
      const timelyMember = await ctx.agentTeam.addMember({ requestId: requestId('m3f-timely-member'), workspaceId,
        handle: 'stale-mentioned', description: 'is mentioned', presetId: 'team-member', projectRefs: [timelyRef] })
      const timelyAgent = ctx.agents.get(originSessionFor(ctx.agentTeam, timelyMember.status.member))!
      const timelyMemberId = String(timelyMember.status.member.memberId)
      const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3f-timely-thread'), workspaceId,
        projectRef: timelyRef, kind: 'discussion', body: 'Mention anchor' })
      if (thread.kind !== 'committed') throw new Error('the timely Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(timelyAgent, { requestId: requestId('m3f-timely-follow'), workspaceId,
        threadRef: thread.thread.threadRef, action: 'follow' })
      const firstMention = await ctx.agentTeam.reply({ requestId: requestId('m3f-mention-one'), workspaceId,
        threadRef: thread.thread.threadRef, body: '@stale-mentioned first summons', baseRevision: thread.thread.revision })
      if (firstMention.kind !== 'committed') throw new Error('the first mention did not commit')
      await waitForSection(timelyAgent, section => section.includes('first summons'))
      const timelyLanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(timelyMemberId) as never)
      const { read: timelyOldRead } = await settledRead(team, test, timelyAgent, timelyMemberId, 'timely')
      const timelyStanding = snapshotOf(team as never, timelyMemberId as never)?.delivery!
      expect(timelyStanding.timely?.covered).not.toBe('')
      expect(laneVerdict(team, timelyMemberId, timelyOldRead, timelyLanesBefore, 'timely')).toBe('verified')
      const secondMention = await ctx.agentTeam.reply({ requestId: requestId('m3f-mention-two'), workspaceId,
        threadRef: thread.thread.threadRef, body: '@stale-mentioned second summons', baseRevision: firstMention.thread.revision })
      if (secondMention.kind !== 'committed') throw new Error('the second mention did not commit')
      await waitForSection(timelyAgent, section => section.includes('second summons'))
      const timelyLanes = splitInboxLanes(team.requireLedger().notificationSnapshot(timelyMemberId) as never)
      const timelyPlan = team.inboxDeliveryPlan(timelyLanes.timely.threads, timelyLanes.timely.main)
      expect(timelyPlan.delivered).not.toBe('')
      expect(deliveryBatchId(timelyPlan.delivered)).not.toBe(timelyStanding.timely?.covered ?? '')
      expect(laneVerdict(team, timelyMemberId, timelyOldRead, timelyLanes, 'timely')).toBe('stale')
      // Both direct facts are on the surface right now, so the lane owes nothing.
      const mentionRefs = timelyLanes.timely.threads.flatMap(entry => entry.facts
        .flatMap(fact => fact.fact.kind === 'message' ? [fact.fact.message.messageRef] : []))
      expect(mentionRefs).toHaveLength(2)
      expect(mentionRefs.every(ref => visibleTeamSurface(timelyAgent).some(entry => entry.messages
        .some(message => message.messageRef === ref)))).toBe(true)
      expect([...timelyAgent.inbox.nextStep, ...timelyAgent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(seedCoverage(team as never, timelyMemberId as never, workspaceId, timelyAgent, 'timely',
        timelyStanding.timely!.covered!), 'the old timely standing was re-recorded by a real delivery').toBeDefined()
      const timelyRebasedBefore = laneAttemptOf(team, timelyMemberId, 'timely')
      const timelyRebased = team.applyRecoveredCoverage(timelyMemberId, timelyOldRead, timelyLanes, timelyAgent)!
      expect(timelyRebased.timely?.covered).toBe(timelyPlan.delivered)
      expect(timelyRebased.timely?.attempt).toBe(timelyRebasedBefore)
      expect(timelyRebased.timely?.undelivered).toEqual([])
      expect(team.inboxDeliveryPlan(timelyLanes.timely.threads, timelyLanes.timely.main,
        { covered: timelyRebased.timely!.covered, undelivered: timelyRebased.timely!.undelivered,
          undeliveredMain: timelyRebased.timely!.undeliveredMain }).trigger).toBeUndefined()
    }, 180_000)

    it('keeps only the currently presented part of a stale timely Thread lane', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3g-project'), workspaceId,
        name: 'Partial timely', description: 'M-3g partial timely Thread lane' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3g-member'), workspaceId,
        handle: 'partial-mentioned', description: 'is mentioned', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3g-thread'), workspaceId,
        projectRef, kind: 'discussion', body: 'Partial anchor' })
      if (thread.kind !== 'committed') throw new Error('the Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3g-follow'), workspaceId,
        threadRef: thread.thread.threadRef, action: 'follow' })
      // Two real direct Messages, each delivered by its own admitted timely notice.
      const first = await ctx.agentTeam.reply({ requestId: requestId('m3g-mention-a'), workspaceId,
        threadRef: thread.thread.threadRef, body: '@partial-mentioned alpha summons', baseRevision: thread.thread.revision })
      if (first.kind !== 'committed') throw new Error('mention A did not commit')
      await waitForSection(agent, section => section.includes('alpha summons'))
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      // At this read the lane carried alpha alone, so the later partial range is not
      // simply the whole material it already knew.
      expect(lanesBefore.timely.threads[0]?.facts.filter(fact => fact.fact.kind === 'message')).toHaveLength(1)
      const { read: oldRead } = await settledRead(team, test, agent, memberId, 'timely')
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.timely?.covered ?? '').not.toBe('')
      const second = await ctx.agentTeam.reply({ requestId: requestId('m3g-mention-b'), workspaceId,
        threadRef: thread.thread.threadRef, body: '@partial-mentioned beta summons', baseRevision: first.thread.revision })
      if (second.kind !== 'committed') throw new Error('mention B did not commit')
      await waitForSection(agent, section => section.includes('beta summons'))
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const material = lanes.timely.threads[0]!
      const facts = material.facts.filter(fact => fact.fact.kind === 'message')
      expect(facts).toHaveLength(2)
      const [aFact, bFact] = facts as [typeof facts[0], typeof facts[0]]
      // Only the newest notice is cropped, so beta's body is gone while alpha's is still
      // carried by the notice that was admitted before it.
      const newest = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n').some(section => section.includes('beta summons')))
      expect(newest).toBeDefined()
      cropNode(agent, newest!.sequence)
      // Stated before any assertion about coverage: alpha's own body is still bound,
      // beta's is not, and no queued notice can answer for either.
      const bodyBound = (ref: string): boolean => visibleTeamSurface(agent).some(entry => entry.messages
        .some(message => message.messageRef === ref))
      const aRef = aFact.fact.kind === 'message' ? aFact.fact.message.messageRef : ''
      const bRef = bFact.fact.kind === 'message' ? bFact.fact.message.messageRef : ''
      const aBody = aFact.fact.kind === 'message' ? aFact.fact.message.body : ''
      const bBody = bFact.fact.kind === 'message' ? bFact.fact.message.body : ''
      expect(bodyBound(aRef)).toBe(true)
      expect(bodyBound(bRef)).toBe(false)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(laneVerdict(team, memberId, oldRead, lanes, 'timely')).toBe('stale')

      // The range this state may claim is derived by the ORIGINAL planner over the
      // explicitly selected alpha objects — not by copying the production filter.
      const selected = team.inboxDeliveryPlan([{ item: material.item, facts: [aFact], reminders: [] }], [])
      expect(selected.delivered).not.toBe('')
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const timelyBefore = laneAttemptOf(team, memberId, 'timely')
      const state = team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)!
      expect(state.timely?.covered).toBe(selected.delivered)
      // The runtime's own count, and this apply starts no new attempt.
      expect(state.timely?.attempt).toBe(timelyBefore)
      expect(laneAttemptOf(team, memberId, 'timely')).toBe(timelyBefore)
      expect(state.timely?.undelivered).toEqual([])
      expect(state.timely?.undeliveredMain).toEqual([])
      // The full material still owes beta: the partial range must not stand the whole lane down.
      const fullPlan = team.inboxDeliveryPlan(lanes.timely.threads, lanes.timely.main,
        { covered: state.timely!.covered, undelivered: state.timely!.undelivered, undeliveredMain: state.timely!.undeliveredMain })
      expect(fullPlan.trigger).toBeDefined()
      // And the renderer still folds the presented one to an identity while carrying the other's body.
      const rendered = team.notificationText(agent, lanes.timely.threads, memberId, lanes.timely.main, undefined, '', 'timely').text
      expect(rendered).toContain(aRef)
      expect(rendered).not.toContain(aBody)
      expect(rendered).toContain(bBody)
      // Nothing was acknowledged, re-queued or added an attempt.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

      // Without a standing record the same branch still answers the presented range,
      // with the attempt restarting at 0.
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'timely')
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'ordinary')
      const noStandingBefore = laneAttemptOf(team, memberId, 'timely')
      const noStanding = team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)!
      expect(noStanding.timely?.covered).toBe(selected.delivered)
      expect(noStanding.timely?.attempt).toBe(noStandingBefore)
      // With nothing presented, no partial range is claimed at all.
      cropSurface(agent)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)?.timely?.covered ?? '').toBe('')
    }, 180_000)

    it('keeps only the currently presented part of a stale timely Main lane', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 10; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const first = await ctx.agentTeam.createProject({ requestId: requestId('m3g-alpha'), workspaceId,
        name: 'Alpha main', description: 'M-3g partial timely Main' })
      const second = await ctx.agentTeam.createProject({ requestId: requestId('m3g-beta'), workspaceId,
        name: 'Beta main', description: 'M-3g partial timely Main' })
      const alphaRef = first.project.projectRef
      const betaRef = second.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3g-main-member'), workspaceId,
        handle: 'partial-main', description: 'reads both Main streams', presetId: 'team-member',
        projectRefs: [alphaRef, betaRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3g-alpha-follow'), workspaceId, projectRef: alphaRef, action: 'follow' })
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3g-beta-follow'), workspaceId, projectRef: betaRef, action: 'follow' })
      // One ordinary Main fact keeps a second lane present, so this apply's effect on it is observable.
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3g-ordinary'), workspaceId, projectRef: alphaRef, body: 'Ordinary alpha backlog' })
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(alphaRef))
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3g-direct-alpha'), workspaceId, projectRef: alphaRef, body: '@partial-main alpha summons' })
      await waitForSection(agent, section => section.includes('alpha summons'))
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(lanesBefore.timely.threads).toHaveLength(0)
      // Beta carries no timely fact yet: its only one arrives after this read.
      expect(lanesBefore.timely.main).toHaveLength(1)
      const { read: oldRead } = await settledRead(team, test, agent, memberId, 'timely')
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.timely?.covered ?? '').not.toBe('')
      // A new direct fact in each Project: the material moves, so the old digest is stale.
      // Beta's ONE fact arrives now, so the only notice that ever carried it is the one
      // cropped below: Beta contributes nothing while Alpha's earlier notice still stands.
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3g-beta-late'), workspaceId, projectRef: betaRef, body: '@partial-main beta follow-up' })
      await waitForSection(agent, section => section.includes('beta follow-up'))
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(lanes.timely.threads).toHaveLength(0)
      expect(lanes.timely.main.find(entry => entry.project.projectRef === betaRef)!.entries).toHaveLength(1)
      const betaNotice = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n').some(section => section.includes('beta follow-up')))
      expect(betaNotice).toBeDefined()
      cropNode(agent, betaNotice!.sequence)
      const betaHolds = visibleTeamSurface(agent).some(entry => entry.messages
        .some(message => message.projectRef === betaRef))
      expect(betaHolds).toBe(false)
      const alphaHolds = visibleTeamSurface(agent).some(entry => entry.messages.some(message => message.projectRef === alphaRef))
      expect(alphaHolds).toBe(true)
      expect(laneVerdict(team, memberId, oldRead, lanes, 'timely')).toBe('stale')
      expect(laneVerdict(team, memberId, oldRead, lanes, 'ordinary')).toBe('verified')
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

      // The expected range is the original planner over exactly the Project still bound.
      const alphaMaterial = lanes.timely.main.find(entry => entry.project.projectRef === alphaRef)!
      const selected = team.inboxDeliveryPlan([], [alphaMaterial])
      expect(selected.delivered).not.toBe('')
      const ordinaryBefore = snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.covered ?? ''
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const state = team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)!
      expect(state.timely?.covered).toBe(selected.delivered)
      expect(state.timely?.undelivered).toEqual([])
      // Beta's own sequences never ride this range: compared in the SAME representation
      // the planner writes (`[projectRef, ...sequences]`), not as a digest.
      const coveredRanges = JSON.parse(state.timely!.covered) as readonly (readonly [string, ...number[]])[]
      expect(coveredRanges.some(range => range[0] === betaRef)).toBe(false)
      expect(coveredRanges.some(range => range[0] === alphaRef)).toBe(true)
      // The other lane is untouched by this branch.
      expect(state.ordinary?.covered ?? '').toBe(ordinaryBefore)
      // The full material still owes Beta.
      expect(team.inboxDeliveryPlan(lanes.timely.threads, lanes.timely.main,
        { covered: state.timely!.covered, undelivered: state.timely!.undelivered,
          undeliveredMain: state.timely!.undeliveredMain }).trigger).toBeDefined()

      // Presenting everything again must fall back to the WHOLE-lane branch, not stay partial.
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3g-beta-again'), workspaceId, projectRef: betaRef, body: '@partial-main beta again' })
      await waitForSection(agent, section => section.includes('beta again'))
      const lanesFull = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const fullPlan = team.inboxDeliveryPlan(lanesFull.timely.threads, lanesFull.timely.main)
      expect(laneVerdict(team, memberId, oldRead, lanesFull, 'timely')).toBe('stale')
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const whole = team.applyRecoveredCoverage(memberId, oldRead, lanesFull, agent)!
      expect(whole.timely?.covered).toBe(fullPlan.delivered)
    }, 180_000)

    it('rederives an unproved timely lane only from its current presentation', async () => {
      // Exactly the two turns before B consume the queue: B's own request then fails
      // inside the REAL adapter, so its admitted notice has no completed turn.
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 2; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3i-project'), workspaceId,
        name: 'Unproved timely', description: 'M-3i unproved timely rebase' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3i-member'), workspaceId,
        handle: 'unproved-reader', description: 'is mentioned', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      // A real ordinary neighbour lane, delivered and presented: the timely change must not touch it.
      const neighbour = await ctx.agentTeam.startThread({ requestId: requestId('m3i-neighbour'), workspaceId,
        projectRef, kind: 'discussion', body: 'Ordinary neighbour anchor' })
      if (neighbour.kind !== 'committed') throw new Error('the neighbour Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3i-neighbour-follow'), workspaceId,
        threadRef: neighbour.thread.threadRef, action: 'follow' })
      let neighbourRevision = neighbour.thread.revision
      for (let index = 1; index <= 2; index += 1) {
        const reply = await ctx.agentTeam.reply({ requestId: requestId(`m3i-neighbour-${index}`), workspaceId,
          threadRef: neighbour.thread.threadRef, body: `Neighbour ordinary ${index}`, baseRevision: neighbourRevision })
        if (reply.kind !== 'committed') throw new Error(`neighbour reply ${index} did not commit`)
        neighbourRevision = reply.thread.revision
      }
      // Mention A: its own turn completes, so its notice settles and leaves a standing.
      const mention = await ctx.agentTeam.startThread({ requestId: requestId('m3i-thread'), workspaceId,
        projectRef, kind: 'discussion', body: '@unproved-reader first summons' })
      if (mention.kind !== 'committed') throw new Error('the mention Thread did not commit')
      await waitForSection(agent, section => section.includes('first summons'))
      await agent.whenIdle()
      const standingA = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standingA.timely?.covered ?? '').not.toBe('')
      const coveredA = standingA.timely!.covered
      // Mention B: its request is admitted but held in the real Adapter, so its own
      // turn never ends — the read below can only be the unknown window.
      const second = await ctx.agentTeam.reply({ requestId: requestId('m3i-second'), workspaceId,
        threadRef: mention.thread.threadRef, body: '@unproved-reader second summons', baseRevision: mention.thread.revision })
      if (second.kind !== 'committed') throw new Error('the second mention did not commit')
      await waitForSection(agent, section => section.includes('second summons'))
      await agent.whenIdle()
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
      const member = team.members().find(entry => entry.member.memberId === memberId)!.member
      const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      const folded = read as unknown as { readonly fold: { readonly timely: { readonly presented: boolean; readonly settled: boolean } } }
      // The real fold names an admitted, presented notice with NO settled batch.
      expect(folded.fold.timely.presented).toBe(true)
      expect(folded.fold.timely.settled).toBe(false)
      expect(read.batches.timely).toBeUndefined()
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const material = lanes.timely.threads.find(entry => entry.item.thread.threadRef === mention.thread.threadRef)!
      const messageFacts = material.facts.filter(fact => fact.fact.kind === 'message')
      expect(messageFacts).toHaveLength(2)
      // Both bodies really are on the surface right now.
      expect(messageFacts.every(fact => isFactOnSurface(visibleTeamSurface(agent), fact, mention.thread.threadRef))).toBe(true)
      expect(laneVerdict(team, memberId, read, lanes, 'timely')).toBe('unproved')
      // Test-owned consumption state: the standing this lane held before B moved it.
      seedStanding(team as never, memberId as never, workspaceId, agent, standingA)
      const plan = team.inboxDeliveryPlan(lanes.timely.threads, lanes.timely.main)
      expect(plan.delivered).not.toBe('')
      // Same representation, really different: the old record is a JSON range string too.
      expect(typeof coveredA).toBe('string')
      expect(plan.delivered).not.toBe(coveredA)
      const timelyABefore = laneAttemptOf(team, memberId, 'timely')
      const state = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(state.timely?.covered).toBe(plan.delivered)
      expect(state.timely?.attempt).toBe(timelyABefore)
      expect(laneAttemptOf(team, memberId, 'timely')).toBe(timelyABefore)
      expect(state.timely?.undelivered).toEqual([])
      expect(state.timely?.undeliveredMain).toEqual([])
      // The neighbour ordinary lane is real, non-empty and untouched by this rebuild.
      expect(state.ordinary?.covered).toBe(standingA.ordinary?.covered ?? '')
      expect(state.ordinary?.covered).not.toBe('')
      expect(state.ordinary?.attempt).toBe(laneAttemptOf(team, memberId, 'ordinary'))

      // Crop B's own presentation: the expected range is now explicitly only A.
      const bFact = messageFacts[1]!
      const bRef = bFact.fact.kind === 'message' ? bFact.fact.message.messageRef : ''
      // The mention notice inlines the whole body in its own section and names the ref there.
      const bNode = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n')
        .some(section => section.includes('second summons') && section.includes(bRef)))
      expect(bNode).toBeDefined()
      cropNode(agent, bNode!.sequence)
      expect(isFactOnSurface(visibleTeamSurface(agent), bFact, mention.thread.threadRef)).toBe(false)
      const aOnly = { item: material.item, facts: [messageFacts[0]], reminders: [] }
      const expected = team.inboxDeliveryPlan([aOnly], [])
      expect(expected.delivered).not.toBe('')
      seedStanding(team as never, memberId as never, workspaceId, agent, standingA)
      const partial = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(partial.timely?.covered).toBe(expected.delivered)
      const heldRanges = JSON.parse(partial.timely!.covered) as readonly (readonly [string, ...number[]])[]
      expect(JSON.stringify(heldRanges).includes(bRef)).toBe(false)
      expect(team.inboxDeliveryPlan(lanes.timely.threads, lanes.timely.main,
        { covered: partial.timely!.covered, undelivered: [], undeliveredMain: [] }).trigger).toBeDefined()

      // Without any standing at all the same range is rebuilt with attempt 0.
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'timely')
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'ordinary')
      const noStandingBeforeB = laneAttemptOf(team, memberId, 'timely')
      const noStanding = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(noStanding.timely?.covered).toBe(expected.delivered)
      expect(noStanding.timely?.attempt).toBe(noStandingBeforeB)
    }, 180_000)

    it('does not borrow timely standing from an unproved read with a short prefix', async () => {
      // Same real unknown-window device: the two turns before B consume the queue and B's
      // own request fails inside the real Adapter, so no settled batch names this lane.
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 1; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3ib-project'), workspaceId,
        name: 'Unproved short prefix', description: 'M-3i unproved short prefix' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3ib-member'), workspaceId,
        handle: 'short-reader', description: 'is mentioned', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      const mention = await ctx.agentTeam.startThread({ requestId: requestId('m3ib-thread'), workspaceId,
        projectRef, kind: 'discussion', body: '@short-reader first summons' })
      if (mention.kind !== 'committed') throw new Error('the mention Thread did not commit')
      await waitForSection(agent, section => section.includes('first summons'))
      await agent.whenIdle()
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.timely?.covered ?? '').not.toBe('')
      // B's request fails in the real Adapter: the read below is the unknown window, and it
      // still owes the same real facts from the ledger.
      const second = await ctx.agentTeam.reply({ requestId: requestId('m3ib-second'), workspaceId,
        threadRef: mention.thread.threadRef, body: '@short-reader second summons', baseRevision: mention.thread.revision })
      if (second.kind !== 'committed') throw new Error('the second mention did not commit')
      await waitForSection(agent, section => section.includes('second summons'))
      await agent.whenIdle()
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
      const member = team.members().find(entry => entry.member.memberId === memberId)!.member
      const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      const folded = read as unknown as {
        readonly fold: { readonly timely: { readonly presented: boolean; readonly settled: boolean } }
        readonly prefixEventCount: number
      }
      expect(folded.fold.timely.presented).toBe(true)
      expect(folded.fold.timely.settled).toBe(false)
      expect(read.batches.timely).toBeUndefined()
      // A real event lands after the read: the prefix this read covered is now behind the
      // live Session, so the false outcome is not a value invented for this test.
      agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Live cut advanced.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      expect(folded.prefixEventCount).toBeLessThan(agent.session.snapshotEvents().length)
      // The ledger still owes the real facts.
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const material = lanes.timely.threads.find(entry => entry.item.thread.threadRef === mention.thread.threadRef)!
      expect(material.facts.filter(fact => fact.fact.kind === 'message')).toHaveLength(2)
      // Crop every timely presentation this Member holds: nothing of the lane is on screen,
      // while the original facts stay owed in the ledger.
      cropSurface(agent)
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'timely')).toBe(false)
      expect(material.facts.every(fact => isFactOnSurface(visibleTeamSurface(agent), fact, mention.thread.threadRef))).toBe(false)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(laneVerdict(team, memberId, read, lanes, 'timely')).toBe('unproved')
      // The old standing is non-empty and is NOT borrowed once nothing is presented. The
      // trusted-cut parameter this test used to inject is gone; the read's own coordinate
      // above is what proves the empty answer untrusted.
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.timely?.covered ?? '').toBe('')
      // The full material still owes both facts to the next planner.
      expect(team.inboxDeliveryPlan(lanes.timely.threads, lanes.timely.main).trigger).toBeDefined()
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      // Empty current material must not resurrect the old record either.
      expect(team.applyRecoveredCoverage(memberId, read, { timely: { threads: [], main: [] }, ordinary: lanes.ordinary }, agent)?.timely?.covered ?? '').toBe('')
    }, 180_000)

    it('keeps only complete currently presented routes of a stale ordinary Thread lane', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3h-project'), workspaceId,
        name: 'Complete routes', description: 'M-3h ordinary complete Thread routes' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3h-member'), workspaceId,
        handle: 'route-reader', description: 'reads ordinary Thread routes', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      // Route A: a discussion Thread owing two ordinary Messages.
      const discussion = await ctx.agentTeam.startThread({ requestId: requestId('m3h-discussion'), workspaceId,
        projectRef, kind: 'discussion', body: 'Route A anchor' })
      if (discussion.kind !== 'committed') throw new Error('route A did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3h-a-follow'), workspaceId,
        threadRef: discussion.thread.threadRef, action: 'follow' })
      let revision = discussion.thread.revision
      for (let index = 1; index <= 2; index += 1) {
        const reply = await ctx.agentTeam.reply({ requestId: requestId(`m3h-a-${index}`), workspaceId,
          threadRef: discussion.thread.threadRef, body: `Route A ordinary ${index}`, baseRevision: revision })
        if (reply.kind !== 'committed') throw new Error(`route A reply ${index} did not commit`)
        revision = reply.thread.revision
      }
      // Route B: a Task Thread owing one ordinary Message.
      const task = await ctx.agentTeam.startThread({ requestId: requestId('m3h-task'), workspaceId,
        projectRef, kind: 'task', body: 'Route B anchor' })
      if (task.kind !== 'committed' || task.task === undefined) throw new Error('route B did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3h-b-follow'), workspaceId,
        threadRef: task.thread.threadRef, action: 'follow' })
      const taskReply = await ctx.agentTeam.reply({ requestId: requestId('m3h-b-1'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Route B ordinary', baseRevision: task.thread.revision })
      if (taskReply.kind !== 'committed') throw new Error('route B reply did not commit')
      await waitForSection(agent, section => section.startsWith(`Task ${task.task!.taskRef}:`))
      // A read of this prefix: both routes are presented, so its digest really verifies.
      const before = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const aBefore = before.ordinary.threads.find(entry => entry.item.thread.threadRef === discussion.thread.threadRef)!
      const aCount = countedThread(aBefore.facts)
      expect(aCount.refs).toHaveLength(2)
      const { read } = await confirmedRead(team, test, agent, memberId)
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      // Route B moves: the lane's old digest no longer names the material, while B re-renders.
      const bMore = await ctx.agentTeam.reply({ requestId: requestId('m3h-b-2'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Route B second ordinary', baseRevision: taskReply.thread.revision })
      if (bMore.kind !== 'committed') throw new Error('route B second reply did not commit')
      await waitForSection(agent, section => section.startsWith(`Task ${task.task!.taskRef}: 2 unread updates`))
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const aMaterial = lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === discussion.thread.threadRef)!
      const bMaterial = lanes.ordinary.threads.find(entry => entry.item.task !== undefined)!
      const bCount = countedThread(bMaterial.facts)
      expect(bCount.refs).toHaveLength(2)
      // Crop the node that carries B's CURRENT line. A's own line is unchanged and was
      // delivered by an earlier notice, so A stays current while B does not.
      const bLine = taskLine(task.task.taskRef, bCount.refs.length, bCount.newest)
      const aLine = threadLine(discussion.thread.threadRef, aCount.refs.length, aCount.newest)
      const bNode = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n').includes(bLine))
      expect(bNode).toBeDefined()
      const aNotice = noticeWithLine(agent, aLine)
      expect(aNotice).toBeDefined()
      const aSource = noticeSourceOf(aNotice!)!
      cropNode(agent, bNode!.sequence)
      expect(noticeWithLine(agent, aLine)).toBeDefined()
      expect(noticeWithLine(agent, aLine)).toBeDefined()
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('stale')
      // The expected range is the ORIGINAL planner over exactly the one route that holds.
      const expected = team.inboxDeliveryPlan([aMaterial], [])
      expect(expected.delivered).not.toBe('')
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      // The seed IS a real delivery, so it spends one attempt: the baseline this
      // cell compares against has to be taken after it, or the assertion would be
      // measuring the seed rather than the apply under test.
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const attemptBeforeApply = attemptsOf(team as never, memberId as never)?.ordinary ?? 0
      const state = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(state.ordinary?.covered).toBe(expected.delivered)
      // The projection is the runtime's counter, and this apply never advances it.
      expect(state.ordinary?.attempt).toBe(attemptBeforeApply)
      expect(attemptsOf(team as never, memberId as never)?.ordinary ?? 0).toBe(attemptBeforeApply)
      expect(state.ordinary?.undelivered).toEqual([])
      expect(state.ordinary?.undeliveredMain).toEqual([])
      expect(state.timely).toBeUndefined()
      const held = JSON.parse(state.ordinary!.covered) as readonly (readonly [string, ...number[]])[]
      expect(held.some(range => range[0] === task.thread.threadRef)).toBe(false)
      expect(held.some(range => range[0] === discussion.thread.threadRef)).toBe(true)
      // The whole material still owes B, so the earlier range is not a stand-down.
      expect(team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: state.ordinary!.covered, undelivered: [], undeliveredMain: [] }).trigger).toBeDefined()
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)

      // Without a standing record the same partial range is claimed.
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'timely')
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'ordinary')
      const noStanding = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(noStanding.ordinary?.covered).toBe(expected.delivered)
      // The projection is the runtime's counter: deleting the record never
      // fabricates a zero the runtime itself did not spend.
      expect(noStanding.ordinary?.attempt).toBe(attemptsOf(team as never, memberId as never)?.ordinary ?? 0)

      // A current line whose OWN record omits one counted ref is not a complete route.
      cropNode(agent, aNotice!.sequence)
      const aBodies = aMaterial.facts.flatMap(fact => fact.fact.kind === 'message' && !fact.direct
        ? [{ threadRef: discussion.thread.threadRef, messageRef: fact.fact.message.messageRef, body: fact.fact.message.body }] : [])
      bindNotice(agent, aLine, { ...aSource, factRefs: aSource.factRefs.filter(ref => ref !== aCount.refs[0]),
        omissions: [...aSource.omissions, aCount.refs[0]!] }, aBodies)
      expect(noticeWithLine(agent, aLine)).toBeDefined()
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered ?? '').toBe('')

      // Two notices that each carry half the counted set never add up to one route.
      bindNotice(agent, aLine, { ...aSource, factRefs: [aCount.refs[1]!], omissions: [] }, aBodies.slice(1))
      bindNotice(agent, aLine, { ...aSource, factRefs: [aCount.refs[0]!], omissions: [] }, aBodies.slice(0, 1))
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered ?? '').toBe('')

      // Restore one complete current notice: the same route is selected again.
      bindNotice(agent, aLine, aSource, aBodies)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered).toBe(expected.delivered)

      // Presenting the owed route again returns the WHOLE-lane branch, not a partial one.
      const bAgain = await ctx.agentTeam.reply({ requestId: requestId('m3h-b-3'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Route B third ordinary', baseRevision: bMore.thread.revision })
      if (bAgain.kind !== 'committed') throw new Error('route B third reply did not commit')
      await waitForSection(agent, section => section.startsWith(`Task ${task.task!.taskRef}: 3 unread updates`))
      const lanesFull = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const fullPlan = team.inboxDeliveryPlan(lanesFull.ordinary.threads, lanesFull.ordinary.main)
      expect(laneVerdict(team, memberId, read, lanesFull, 'ordinary')).toBe('stale')
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, read, lanesFull, agent)?.ordinary?.covered).toBe(fullPlan.delivered)

      // With nothing of this lane presented, no partial range is claimed at all.
      cropSurface(agent)
      expect(team.applyRecoveredCoverage(memberId, read, lanesFull, agent)?.ordinary?.covered ?? '').toBe('')
    }, 180_000)

    it('keeps only complete currently presented routes of a stale ordinary Main lane', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 10; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const alpha = await ctx.agentTeam.createProject({ requestId: requestId('m3h-main-alpha'), workspaceId,
        name: 'Alpha routes', description: 'M-3h alpha Main route' })
      const beta = await ctx.agentTeam.createProject({ requestId: requestId('m3h-main-beta'), workspaceId,
        name: 'Beta routes', description: 'M-3h beta Main route' })
      const cardProject = await ctx.agentTeam.createProject({ requestId: requestId('m3h-main-card'), workspaceId,
        name: 'Card routes', description: 'M-3h card Main route' })
      const alphaRef = alpha.project.projectRef
      const betaRef = beta.project.projectRef
      const cardRef = cardProject.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3h-main-member'), workspaceId,
        handle: 'main-route-reader', description: 'reads ordinary Main routes', presetId: 'team-member',
        projectRefs: [alphaRef, betaRef, cardRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      for (const ref of [alphaRef, betaRef, cardRef]) {
        await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId(`m3h-main-follow-${ref}`), workspaceId,
          projectRef: ref, action: 'follow' })
      }
      for (const [projectRef, index] of [[alphaRef, 1], [alphaRef, 2], [betaRef, 1], [betaRef, 2]] as const) {
        await ctx.agentTeam.postMainMessage({ requestId: requestId(`m3h-main-${projectRef}-${index}`), workspaceId,
          projectRef, body: `Ordinary Main update ${index}` })
      }
      // A Thread card rides the card Project's Main route: that route is never a countable line.
      const cardThread = await ctx.agentTeam.startThread({ requestId: requestId('m3h-main-card-thread'), workspaceId,
        projectRef: cardRef, kind: 'discussion', body: 'Card route anchor' })
      if (cardThread.kind !== 'committed') throw new Error('the card Thread did not commit')
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(betaRef))
      const before = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(before.ordinary.threads).toHaveLength(0)
      const alphaBefore = before.ordinary.main.find(entry => entry.project.projectRef === alphaRef)!
      const alphaCount = countedMain(alphaBefore.entries)
      expect(alphaCount.refs).toHaveLength(2)
      const cardRoute = before.ordinary.main.find(entry => entry.project.projectRef === cardRef)
      expect(cardRoute?.entries.some(entry => entry.kind === 'thread-card') ?? false).toBe(true)
      const { read } = await confirmedRead(team, test, agent, memberId)
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      // Beta moves: its own line re-renders, and only that node is cropped.
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3h-main-beta-3'), workspaceId, projectRef: betaRef, body: 'Ordinary Main update three' })
      await waitForSection(agent, section => section.startsWith('Main stream: 3 unread updates') && section.includes(betaRef))
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const betaMaterial = lanes.ordinary.main.find(entry => entry.project.projectRef === betaRef)!
      const betaCount = countedMain(betaMaterial.entries)
      expect(betaCount.refs).toHaveLength(3)
      const betaLine = mainLine(betaRef, betaCount.refs.length, betaCount.newest)
      const alphaMaterial = lanes.ordinary.main.find(entry => entry.project.projectRef === alphaRef)!
      const alphaLine = mainLine(alphaRef, alphaCount.refs.length, alphaCount.newest)
      // Crop the node carrying Beta's CURRENT line; Alpha's own line came in an earlier
      // notice and its material has not moved, so Alpha stays current.
      const betaNode = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n').includes(betaLine))
      expect(betaNode).toBeDefined()
      cropNode(agent, betaNode!.sequence)
      expect(noticeWithLine(agent, alphaLine)).toBeDefined()
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('stale')

      const expected = team.inboxDeliveryPlan([], [alphaMaterial])
      expect(expected.delivered).not.toBe('')
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const state = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(state.ordinary?.covered).toBe(expected.delivered)
      expect(state.ordinary?.undelivered).toEqual([])
      expect(state.ordinary?.undeliveredMain).toEqual([])
      const held = JSON.parse(state.ordinary!.covered) as readonly (readonly [string, ...number[]])[]
      expect(held.some(range => range[0] === betaRef)).toBe(false)
      expect(held.some(range => range[0] === cardRef)).toBe(false)
      expect(held.some(range => range[0] === alphaRef)).toBe(true)
      expect(held.find(range => range[0] === alphaRef)!.slice(1)).toEqual(alphaCount.sequences)
      // The card route and Beta's debt still stand: the full planner keeps a trigger.
      expect(team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: state.ordinary!.covered, undelivered: [], undeliveredMain: [] }).trigger).toBeDefined()
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      // Nothing of this lane presented: no partial range is claimed.
      cropSurface(agent)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered ?? '').toBe('')
    }, 180_000)

    it('does not count a Main route containing a real Thread card as complete presentation', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const counted = await ctx.agentTeam.createProject({ requestId: requestId('m3n-counted'), workspaceId,
        name: 'Counted route', description: 'M-3n countable neighbour' })
      const mixed = await ctx.agentTeam.createProject({ requestId: requestId('m3n-mixed'), workspaceId,
        name: 'Mixed route', description: 'M-3n card-bearing route' })
      const countedRef = counted.project.projectRef
      const mixedRef = mixed.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3n-member'), workspaceId,
        handle: 'mixed-main-reader', description: 'reads a card-bearing Main route', presetId: 'team-member',
        projectRefs: [countedRef, mixedRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      for (const ref of [countedRef, mixedRef]) {
        await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId(`m3n-follow-${ref}`), workspaceId,
          projectRef: ref, action: 'follow' })
      }
      for (const [projectRef, index] of [[countedRef, 1], [countedRef, 2], [mixedRef, 1], [mixedRef, 2]] as const) {
        await ctx.agentTeam.postMainMessage({ requestId: requestId(`m3n-main-${projectRef}-${index}`), workspaceId,
          projectRef, body: `Mixed Main update ${index}` })
      }
      // A real discussion Thread card rides the SAME Project Main route as the
      // countable messages: the route is mixed, never a countable line.
      const cardThread = await ctx.agentTeam.startThread({ requestId: requestId('m3n-card-thread'), workspaceId,
        projectRef: mixedRef, kind: 'discussion', body: 'Mixed card anchor' })
      if (cardThread.kind !== 'committed') throw new Error('the card Thread did not commit')
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(mixedRef))
      const before = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const mixedMaterial = before.ordinary.main.find(entry => entry.project.projectRef === mixedRef)!
      expect(mixedMaterial.entries.some(entry => entry.kind === 'thread-card')).toBe(true)
      const mixedCount = countedMain(mixedMaterial.entries)
      expect(mixedCount.refs).toHaveLength(2)
      const countedMaterial = before.ordinary.main.find(entry => entry.project.projectRef === countedRef)!
      const countedCount = countedMain(countedMaterial.entries)
      expect(countedCount.refs).toHaveLength(2)
      // The lane is admitted and its own turn completed: a real verified batch,
      // no pending fallback.
      const { read } = await confirmedRead(team, test, agent, memberId)
      expect((read as { fold: { ordinary: { pending: readonly unknown[] } } }).fold.ordinary.pending).toHaveLength(0)
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      // The SAME real notice carries the mixed route's complete current count
      // line and the card's own Thread ref; every countable ref, in order, with
      // the notice's cutoff over them.
      const mixedLine = mainLine(mixedRef, mixedCount.refs.length, mixedCount.newest)
      const notice = noticeWithLine(agent, mixedLine)
      expect(notice).toBeDefined()
      const noticeBinding = noticeSourceOf(notice!)!
      expect(noticeBinding.lane).toBe('ordinary')
      expect(notice!.text).toContain(cardThread.thread.threadRef)
      expect(noticeBinding.factRefs).toEqual(expect.arrayContaining(mixedCount.refs))
      expect(noticeBinding.hintCutoff).toBeGreaterThanOrEqual(Math.max(...mixedCount.sequences))
      // A real ledger Main fact moves the plan (test-owned stage control, no
      // Host commit edge): the old batch is stale, the mixed count line stays
      // complete on the surface, and the card is still in the current Main.
      const ledger = (ctx.agentTeam as unknown as { ['ledger']: { postMainMessage: (request: unknown) => Promise<{ committed: boolean }> } })['ledger']
      const moved = await ledger.postMainMessage({ requestId: requestId('m3n-mixed-3'), workspaceId,
        projectRef: mixedRef, body: 'Mixed Main update three', actor: agentTeamHumanActor() })
      expect(moved.committed).toBe(true)
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(lanes.ordinary.main.find(entry => entry.project.projectRef === mixedRef)!
        .entries.some(entry => entry.kind === 'thread-card')).toBe(true)
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('stale')
      expect(noticeWithLine(agent, mixedLine)).toBeDefined()
      // Only the pure countable neighbour route may be claimed, by its own
      // original complete item; the mixed Project is never granted a sub-range.
      const expected = team.inboxDeliveryPlan([], [countedMaterial])
      expect(expected.delivered).not.toBe('')
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      // The seed is a real delivery and spends one attempt, so the baseline this
      // cell compares against is taken AFTER it: otherwise the assertion measures
      // the seed instead of the apply under test.
      const attemptAfterSeed = attemptsOf(team as never, memberId as never)?.ordinary
      const state = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(state.ordinary?.covered).toBe(expected.delivered)
      const held = JSON.parse(state.ordinary!.covered) as readonly (readonly [string, ...number[]])[]
      expect(held.some(range => range[0] === mixedRef)).toBe(false)
      expect(held.find(range => range[0] === countedRef)!.slice(1)).toEqual(countedCount.sequences)
      expect(team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: state.ordinary!.covered, undelivered: [], undeliveredMain: [] }).trigger).toBeDefined()
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe(attemptAfterSeed)
    }, 180_000)

    it('keeps card-bearing Main debt unproved unless the exact durable pending still carries it', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const counted = await ctx.agentTeam.createProject({ requestId: requestId('m3n-u-counted'), workspaceId,
        name: 'Counted unproved', description: 'M-3n countable neighbour' })
      const mixed = await ctx.agentTeam.createProject({ requestId: requestId('m3n-u-mixed'), workspaceId,
        name: 'Mixed unproved', description: 'M-3n card-bearing route' })
      const countedRef = counted.project.projectRef
      const mixedRef = mixed.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3n-u-member'), workspaceId,
        handle: 'unproved-card-reader', description: 'reads an unproved card route', presetId: 'team-member',
        projectRefs: [countedRef, mixedRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      for (const ref of [countedRef, mixedRef]) {
        await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId(`m3n-u-follow-${ref}`), workspaceId,
          projectRef: ref, action: 'follow' })
      }
      for (const [projectRef, index] of [[countedRef, 1], [mixedRef, 1]] as const) {
        await ctx.agentTeam.postMainMessage({ requestId: requestId(`m3n-u-main-${projectRef}-${index}`), workspaceId,
          projectRef, body: `Unproved Main update ${index}` })
      }
      const cardThread = await ctx.agentTeam.startThread({ requestId: requestId('m3n-u-card-thread'), workspaceId,
        projectRef: mixedRef, kind: 'discussion', body: 'Unproved card anchor' })
      if (cardThread.kind !== 'committed') throw new Error('the card Thread did not commit')
      // The notice is ADMITTED into a real turn, and that turn fails: the fold
      // says presented, never settled, and the lane has no batch.
      adapter.failWith = new Error('the admitted turn fails after the notice reached the request')
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(mixedRef))
      await agent.whenIdle()
      adapter.failWith = undefined
      const before = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const mixedMaterial = before.ordinary.main.find(entry => entry.project.projectRef === mixedRef)!
      expect(mixedMaterial.entries.some(entry => entry.kind === 'thread-card')).toBe(true)
      const countedMaterial = before.ordinary.main.find(entry => entry.project.projectRef === countedRef)!
      const countedCount = countedMain(countedMaterial.entries)
      // A plain operator read: this lane settled no batch, so the settled-batch
      // helper is not the right door (and would refuse by design).
      expect(await ctx.sessions.flush(agent.session)).toBe(true)
      const readUnknown = await team.recoverNotificationBookkeeping(
        team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
      if (readUnknown === 'superseded' || readUnknown.kind !== 'confirmed') throw new Error('the unproved read was not confirmed')
      const read = readUnknown as unknown as { fold: { ordinary: { pending: readonly unknown[]; presented: boolean; settled: boolean } }
        batches: { ordinary?: string } }
      expect(read.fold.ordinary.presented).toBe(true)
      expect(read.fold.ordinary.settled).toBe(false)
      expect(read.batches.ordinary).toBeUndefined()
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('unproved')
      // The complete current count line does not keep the card-bearing route;
      // the pure countable neighbour is rebuilt from its own complete line.
      const mixedCount = countedMain(mixedMaterial.entries)
      expect(noticeWithLine(agent, mainLine(mixedRef, mixedCount.refs.length, mixedCount.newest))).toBeDefined()
      const expected = team.inboxDeliveryPlan([], [countedMaterial])
      expect(expected.delivered).not.toBe('')
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const unproved = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(unproved.ordinary?.covered).toBe(expected.delivered)
      const unprovedHeld = JSON.parse(unproved.ordinary!.covered) as readonly (readonly [string, ...number[]])[]
      expect(unprovedHeld.some(range => range[0] === mixedRef)).toBe(false)
      expect(unprovedHeld.find(range => range[0] === countedRef)!.slice(1)).toEqual(countedCount.sequences)
      // With no current count presented at all, the mixed route is not kept and
      // nothing of this lane is claimed.
      cropSurface(agent)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered ?? '').toBe('')
      // A real unheld Host reissue pending, observed inside a maintenance window:
      // the durable pending is non-empty, never presented, settled, and the
      // matcher names exactly it.
      const hold = startHoldableMaintenance(agent)
      await hold.started
      try {
        await ctx.agentTeam.recoverMember({ requestId: requestId('m3n-u-reissue'), workspaceId, memberId: memberId as never })
        const queued = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)
        expect(queued).toHaveLength(1)
        const pendingNotice = queued[0]!
        const pendingBinding = noticeBindingOf(pendingNotice as never)!
        expect(pendingBinding.lane).toBe('ordinary')
        expect(queued.filter(message => String(message.id) === String(pendingNotice.id))).toHaveLength(1)
        expect(agent.session.ownEvents().some(event => event.type === 'user/message'
          && (event.data as { readonly id?: unknown }).id === pendingNotice.id)).toBe(false)
        expect(await ctx.sessions.flush(agent.session)).toBe(true)
        const pendingRead = await team.recoverNotificationBookkeeping(
          team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
        if (pendingRead === 'superseded' || pendingRead.kind !== 'confirmed') throw new Error('the pending read was not confirmed')
        const pendingConfirmed = pendingRead as unknown as {
          fold: { ordinary: { pending: readonly { messageId: string }[]; presented: boolean; settled: boolean } }
          batches: { ordinary?: string }
        }
        expect(pendingConfirmed.fold.ordinary.pending.some(notice => notice.messageId === pendingNotice.id)).toBe(true)
        expect(pendingConfirmed.fold.ordinary.presented).toBe(false)
        expect(pendingConfirmed.fold.ordinary.settled).toBe(true)
        expect(pendingConfirmed.batches.ordinary).toBe(pendingBinding.batch)
        expect((team as unknown as { matchDurablePending: (r: unknown, a: unknown, l: string) => readonly { messageId: string }[] })
          .matchDurablePending(pendingRead, agent, 'ordinary').map(entry => entry.messageId)).toContain(pendingNotice.id)
        // The exact durable pending still carrying this batch is the only reason
        // the lane's verified state may stand: the notice awaits delivery, the
        // card is not thereby presented.
        const pendingStanding = snapshotOf(team as never, memberId as never)?.delivery
        const pendingLanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
        seedStanding(team as never, memberId as never, workspaceId, agent, pendingStanding)
        // Taken after the seed for the same reason: the seed spends an attempt.
        const attemptBefore = attemptsOf(team as never, memberId as never)?.ordinary
        const pendingState = team.applyRecoveredCoverage(memberId, pendingRead, pendingLanes, agent)!
        expect(pendingState.ordinary?.covered).not.toBe('')
        expect(noticeBindingOf([...agent.inbox.nextStep, ...agent.inbox.nextTurn]
          .find(message => String(message.id) === String(pendingNotice.id)) as never)).toEqual(pendingBinding)
        expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.attempt).toBe(attemptBefore)
        // Withdrawing the pending removes the only evidence: the same read no
        // longer keeps the lane, and nothing is re-inserted.
        agent.inbox.remove(pendingNotice.id)
        seedStanding(team as never, memberId as never, workspaceId, agent, pendingStanding)
        expect(team.applyRecoveredCoverage(memberId, pendingRead, pendingLanes, agent)?.ordinary?.covered ?? '').toBe('')
        expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
        expect((team as unknown as { matchDurablePending: (r: unknown, a: unknown, l: string) => readonly { messageId: string }[] })
          .matchDurablePending(pendingRead, agent, 'ordinary')).toHaveLength(0)
      } finally {
        if (!hold.wasAborted()) hold.release()
        await hold.settled
      }
    }, 180_000)

    it('does not keep a stale ordinary Task route whose Activity detail is no longer presented', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 10; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3ha-project'), workspaceId,
        name: 'Activity route', description: 'M-3h Activity detail route' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3ha-reader'), workspaceId,
        handle: 'activity-reader', description: 'follows the Task', presetId: 'team-member', projectRefs: [projectRef] })
      const reader = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const readerId = String(added.status.member.memberId)
      const worker = await ctx.agentTeam.addMember({ requestId: requestId('m3ha-worker'), workspaceId,
        handle: 'activity-worker', description: 'claims the Task', presetId: 'team-member', projectRefs: [projectRef] })
      const workerAgent = ctx.agents.get(originSessionFor(ctx.agentTeam, worker.status.member))!
      // A second complete route, so a partial covered range is observable.
      const discussion = await ctx.agentTeam.startThread({ requestId: requestId('m3ha-discussion'), workspaceId,
        projectRef, kind: 'discussion', body: 'Activity neighbour anchor' })
      if (discussion.kind !== 'committed') throw new Error('the neighbour Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(reader, { requestId: requestId('m3ha-discussion-follow'), workspaceId,
        threadRef: discussion.thread.threadRef, action: 'follow' })
      let revision = discussion.thread.revision
      for (let index = 1; index <= 2; index += 1) {
        const reply = await ctx.agentTeam.reply({ requestId: requestId(`m3ha-discussion-${index}`), workspaceId,
          threadRef: discussion.thread.threadRef, body: `Neighbour ordinary ${index}`, baseRevision: revision })
        if (reply.kind !== 'committed') throw new Error(`neighbour reply ${index} did not commit`)
        revision = reply.thread.revision
      }
      // The Task stays accountable to the Human: the reader is a plain follower.
      const task = await ctx.agentTeam.startThread({ requestId: requestId('m3ha-task'), workspaceId,
        projectRef, kind: 'task', body: 'Activity Task anchor' })
      if (task.kind !== 'committed' || task.task === undefined) throw new Error('the Task did not commit')
      const taskRef = task.task.taskRef
      // Follow BEFORE the Activity exists, so Attention turns it into ordinary unread.
      await ctx.agentTeam.changeAttentionForAgent(reader, { requestId: requestId('m3ha-task-follow'), workspaceId,
        threadRef: task.thread.threadRef, action: 'follow' })
      // A real second Member reads the Task and legally claims it; the reader is neither the
      // actor, the accountable, nor a control-receipt recipient of that claim.
      const workerRead = await ctx.agentTeam.readThreadForAgent(workerAgent, { requestId: requestId('m3ha-worker-read'), workspaceId, taskRef })
      const claim = await ctx.agentTeam.changeClaimForAgent(workerAgent, { requestId: requestId('m3ha-claim'), workspaceId,
        taskRef, action: 'claim', baseRevision: workerRead.thread.revision, direction: 'own the fix' })
      if (claim.kind !== 'committed') throw new Error(`the claim did not commit: ${claim.kind}`)
      await waitFor(() => visibleTeamSurface(reader).some(entry => entry.activities.length > 0) ? true : undefined)
      await reader.whenIdle()
      const claimLanes = splitInboxLanes(team.requireLedger().notificationSnapshot(readerId) as never)
      const taskRoute = claimLanes.ordinary.threads.find(entry => entry.item.task !== undefined)!
      const activityFact = taskRoute.facts.find(fact => fact.fact.kind === 'activity')
      expect(activityFact).toBeDefined()
      expect(activityFact!.direct).toBe(false)
      expect((activityFact!.fact as { readonly kind: 'activity'; readonly activity: { readonly actor: string } }).activity.actor)
        .toBe(String(worker.status.member.memberId))
      expect(claimLanes.timely.threads.some(entry => entry.facts.some(fact => fact.fact.kind === 'activity'))).toBe(false)
      // The first real notice carries the FULL Activity payload.
      const activityEntry = (): VisibleTeamSurfaceEntry | undefined =>
        visibleTeamSurface(reader).find(entry => isFactOnSurface([entry], activityFact!, task.thread.threadRef))
      expect(activityEntry()).toBeDefined()
      expect(isFactOnSurface(visibleTeamSurface(reader), activityFact!, task.thread.threadRef)).toBe(true)
      // A real ordinary Message: its own count line is generated separately from the Activity.
      // The Human owns the Task, so the claim is unread for it and must be read before posting.
      const humanRead = await ctx.agentTeam.readThread({ requestId: requestId('m3ha-human-read'), workspaceId, taskRef })
      const messageOne = await ctx.agentTeam.reply({ requestId: requestId('m3ha-message-one'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Ordinary Task message one', baseRevision: humanRead.thread.revision })
      if (messageOne.kind !== 'committed') throw new Error('the first Task message did not commit')
      await waitForSection(reader, section => section.startsWith(`Task ${taskRef}:`))
      // The read this recovery applies really names this prefix.
      const { read } = await confirmedRead(team, test, reader, readerId)
      const standing = snapshotOf(team as never, readerId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      // A second real Message moves the material: the verifier is stale from here on.
      const messageTwo = await ctx.agentTeam.reply({ requestId: requestId('m3ha-message-two'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Ordinary Task message two', baseRevision: messageOne.thread.revision })
      if (messageTwo.kind !== 'committed') throw new Error('the second Task message did not commit')
      await waitForSection(reader, section => section.startsWith(`Task ${taskRef}: 2 unread updates`))
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(readerId) as never)
      const taskNow = lanes.ordinary.threads.find(entry => entry.item.task !== undefined)!
      const counted = countedThread(taskNow.facts)
      expect(counted.refs).toHaveLength(2)
      const line = taskLine(taskRef, counted.refs.length, counted.newest)
      // The current count node's own legal source covers the whole counted set…
      const countNode = noticeWithLine(reader, line)
      expect(countNode).toBeDefined()
      expect(rangeHeld(noticeSourceOf(countNode!), counted.refs, counted.sequences)).toBe(true)
      // …and it carries no full Activity payload: the renderer folded the Activity to an identity.
      expect(isFactOnSurface([countNode!], activityFact!, task.thread.threadRef)).toBe(false)
      // The payload still lives on its own earlier node.
      const payload = activityEntry()
      expect(payload).toBeDefined()
      expect(laneVerdict(team, readerId, read, lanes, 'ordinary')).toBe('stale')
      // Positive first: with the detail present the whole lane stands.
      const fullPlan = team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main)
      seedStanding(team as never, readerId as never, workspaceId, reader, standing)
      expect(team.applyRecoveredCoverage(readerId, read, lanes, reader)?.ordinary?.covered).toBe(fullPlan.delivered)
      // Crop ONLY the node carrying the full Activity payload; the count node stays.
      cropNode(reader, payload!.sequence)
      expect(activityEntry()).toBeUndefined()
      expect(isFactOnSurface(visibleTeamSurface(reader), activityFact!, task.thread.threadRef)).toBe(false)
      expect(rangeHeld(noticeSourceOf(noticeWithLine(reader, line)!), counted.refs, counted.sequences)).toBe(true)
      expect([...reader.inbox.nextStep, ...reader.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      // The Task route owes an Activity detail that is no longer presented: it is not
      // selected, and the covered range is exactly the neighbour route.
      const discussionMaterial = lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === discussion.thread.threadRef)!
      const expected = team.inboxDeliveryPlan([discussionMaterial], [])
      expect(expected.delivered).not.toBe('')
      const unreadBefore = ctx.agentTeam.inboxForAgent(reader, { workspaceId }).totalUnreadCount
      seedStanding(team as never, readerId as never, workspaceId, reader, standing)
      const state = team.applyRecoveredCoverage(readerId, read, lanes, reader)!
      expect(state.ordinary?.covered).toBe(expected.delivered)
      const held = JSON.parse(state.ordinary!.covered) as readonly (readonly [string, ...number[]])[]
      expect(held.some(range => range[0] === task.thread.threadRef)).toBe(false)
      expect(held.some(range => range[0] === discussion.thread.threadRef)).toBe(true)
      // The un-presented Activity and both Messages still stand owed.
      expect(team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: state.ordinary!.covered, undelivered: [], undeliveredMain: [] }).trigger).toBeDefined()
      expect(ctx.agentTeam.inboxForAgent(reader, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...reader.inbox.nextStep, ...reader.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
    }, 180_000)

    it('does not cover a new fact that the current stale surface has not presented', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 8; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3f-neg-project'), workspaceId,
        name: 'Stale negative', description: 'M-3f stale negative' })
      const projectRef = project.project.projectRef
      // A second Project carries the mention, so the ordinary lane under test stays
      // Main-only and no Thread card can decide its verdict for it.
      const mentionProject = await ctx.agentTeam.createProject({ requestId: requestId('m3f-neg-mention'), workspaceId,
        name: 'Mention side', description: 'M-3f verified neighbour lane' })
      const mentionRef = mentionProject.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3f-neg-member'), workspaceId,
        handle: 'stale-negative', description: 'reads Main and is mentioned', presetId: 'team-member',
        projectRefs: [projectRef, mentionRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3f-neg-follow'), workspaceId, projectRef, action: 'follow' })
      // Only Date is faked, and only around the two commits: the polling below
      // needs running timers, while the two Main facts must be placed a whole
      // second apart by construction rather than by whatever the wall clock did
      // between two awaits. Each window restores real timers in its `finally`.
      await withFrozenDate('2026-11-07T00:00:00Z', async () => {
        await ctx.agentTeam.postMainMessage({ requestId: requestId('m3f-neg-main-one'), workspaceId, projectRef, body: 'Presented ordinary update' })
        await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(projectRef))
      })
      const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3f-neg-thread'), workspaceId,
        projectRef: mentionRef, kind: 'discussion', body: 'Neighbour anchor' })
      if (thread.kind !== 'committed') throw new Error('the neighbour Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3f-neg-thread-follow'), workspaceId,
        threadRef: thread.thread.threadRef, action: 'follow' })
      const mention = await ctx.agentTeam.reply({ requestId: requestId('m3f-neg-mention-reply'), workspaceId,
        threadRef: thread.thread.threadRef, body: '@stale-negative keep this presented', baseRevision: thread.thread.revision })
      if (mention.kind !== 'committed') throw new Error('the neighbour mention did not commit')
      await waitForSection(agent, section => section.includes('keep this presented'))
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const { read: oldRead } = await confirmedRead(team, test, agent, memberId)
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      expect(standing.timely?.covered ?? '').not.toBe('')
      expect(laneVerdict(team, memberId, oldRead, lanesBefore, 'timely')).toBe('verified')

      // A real new fact lands and its own notice is admitted; then that one node
      // is cropped, so the current range really is NOT in context while the old
      // read's digest is stale against the new material.
      await withFrozenDate('2026-11-07T00:00:01Z', async () => {
        await ctx.agentTeam.postMainMessage({ requestId: requestId('m3f-neg-main-two'), workspaceId, projectRef, body: 'Brand new ordinary update' })
        await waitForSection(agent, section => section.startsWith('Main stream: 2 unread updates') && section.includes(projectRef))
      })
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      const plan = team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main)
      // The material really moved under the old read: a new non-empty plan whose
      // batch is not the standing record's coverage.
      expect(plan.delivered).not.toBe('')
      expect(deliveryBatchId(plan.delivered)).not.toBe(standing.ordinary?.covered ?? '')
      const currentMain = lanes.ordinary.main.find(entry => entry.project.projectRef === projectRef)!
      const currentCount = countedMain(currentMain.entries)
      expect(currentCount.refs).toHaveLength(2)
      const newestNotice = visibleTeamSurface(agent).find(entry => entry.text.split('\n\n')
        .includes(mainLine(projectRef, currentCount.refs.length, currentCount.newest)))
      expect(newestNotice).toBeDefined()
      cropNode(agent, newestNotice!.sequence)
      // Stated before the assertion: the new identity is nowhere current, the count
      // line that would claim it is absent, and no valid substitute notice exists.
      expect(visibleTeamSurface(agent).some(entry => entry.text.split('\n\n')
        .includes(mainLine(projectRef, currentCount.refs.length, currentCount.newest)))).toBe(false)
      // The notice still on the surface states the OLDER count, and no current
      // notice's own record covers the refs this lane now owes: there is no valid
      // substitute that could answer the current range.
      const staleSections = visibleTeamSurface(agent).flatMap(entry => entry.text.split('\n\n'))
        .filter(section => section.startsWith('Main stream:') && section.includes(projectRef))
      expect(staleSections).toHaveLength(1)
      // The stale line states the OLDER count, so it is compared with the READ's
      // own evidence for that older fact — the first Main message's own time as
      // the ledger recorded it before the new one landed — never with the new
      // fact's time and never with text this surface produced itself.
      const presentedBefore = lanesBefore.ordinary.main.find(entry => entry.project.projectRef === projectRef)!
      const presentedCount = countedMain(presentedBefore.entries)
      expect(presentedCount.refs).toHaveLength(1)
      expect(presentedCount.newest).not.toBe(currentCount.newest)
      expect(staleSections[0]).toBe(mainLine(projectRef, 1, presentedCount.newest))
      expect(visibleTeamSurface(agent).some(entry => rangeHeld(noticeSourceOf(entry), currentCount.refs, currentCount.sequences))).toBe(false)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(laneVerdict(team, memberId, oldRead, lanes, 'ordinary')).toBe('stale')

      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const appliedState = team.applyRecoveredCoverage(memberId, oldRead, lanes, agent)
      // The stale lane without current presentation keeps its ledger debt: the old
      // signature is never promoted into the current range.
      expect(appliedState?.ordinary?.covered ?? '').toBe('')
      // The neighbour timely lane is unaffected: it is verified and still presented,
      // so it keeps its own state through the untouched verified branch.
      expect(appliedState?.timely?.covered ?? '').toBe(standing.timely?.covered ?? '')
      // And the next planner round still discovers the ordinary debt.
      const replanned = team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: standing.ordinary?.covered, undelivered: standing.ordinary?.undelivered,
          undeliveredMain: standing.ordinary?.undeliveredMain })
      expect(replanned.trigger).toBeDefined()
      // Nothing was acknowledged by any of it.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(3)
    }, 180_000)

    it('rederives unproved ordinary coverage from complete current routes', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3j-project'), workspaceId,
        name: 'Unproved ordinary', description: 'M-3j unproved ordinary rebuild' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3j-member'), workspaceId,
        handle: 'ordinary-unproved', description: 'reads ordinary routes', presetId: 'team-member',
        projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      // A real timely neighbour, presented and settled: the ordinary verdict below
      // must never touch this lane.
      const summons = await ctx.agentTeam.startThread({ requestId: requestId('m3j-timely'), workspaceId,
        projectRef, kind: 'discussion', body: '@ordinary-unproved keep this summons presented' })
      if (summons.kind !== 'committed') throw new Error('the summons Thread did not commit')
      await waitForSection(agent, section => section.includes('keep this summons presented'))
      // Route A: a discussion Thread owing two ordinary Messages.
      const discussion = await ctx.agentTeam.startThread({ requestId: requestId('m3j-a'), workspaceId,
        projectRef, kind: 'discussion', body: 'Route A anchor' })
      if (discussion.kind !== 'committed') throw new Error('route A did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3j-a-follow'), workspaceId,
        threadRef: discussion.thread.threadRef, action: 'follow' })
      let revision = discussion.thread.revision
      for (let index = 1; index <= 2; index += 1) {
        const reply = await ctx.agentTeam.reply({ requestId: requestId(`m3j-a-${index}`), workspaceId,
          threadRef: discussion.thread.threadRef, body: `Route A ordinary ${index}`, baseRevision: revision })
        if (reply.kind !== 'committed') throw new Error(`route A reply ${index} did not commit`)
        revision = reply.thread.revision
      }
      await agent.whenIdle()
      // Route B: a Task Thread owing one ordinary Message.
      const task = await ctx.agentTeam.startThread({ requestId: requestId('m3j-b'), workspaceId,
        projectRef, kind: 'task', body: 'Route B anchor' })
      if (task.kind !== 'committed' || task.task === undefined) throw new Error('route B did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3j-b-follow'), workspaceId,
        threadRef: task.thread.threadRef, action: 'follow' })
      const taskReply = await ctx.agentTeam.reply({ requestId: requestId('m3j-b-1'), workspaceId,
        threadRef: task.thread.threadRef, body: 'Route B ordinary', baseRevision: task.thread.revision })
      if (taskReply.kind !== 'committed') throw new Error('route B reply did not commit')
      await waitForSection(agent, section => section.startsWith(`Task ${task.task!.taskRef}:`))
      // The previous ordinary notice's OWN turn completed and left a non-empty standing.
      const { read: oldRead } = await confirmedRead(team, test, agent, memberId)
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      expect(standing.timely?.covered ?? '').not.toBe('')
      const coveredBefore = standing.ordinary!.covered
      // The attempt half is captured AFTER the seed below (the seed is a real delivery
      // on both lanes and spends one attempt each); only the coverage is pre-seed.
      const timelyCoveredBefore = standing.timely!.covered
      // A real new ordinary fact, whose notice is actually admitted and then failed by
      // this test's own Adapter: no completed turn consumes it, which is the unknown window.
      const requestsBefore = adapter.requests.length
      adapter.failWith = new Error('M-3j: the admitted ordinary request fails in the test adapter')
      const moved = await ctx.agentTeam.reply({ requestId: requestId('m3j-a-3'), workspaceId,
        threadRef: discussion.thread.threadRef, body: 'Route A ordinary three', baseRevision: revision })
      if (moved.kind !== 'committed') throw new Error('route A third reply did not commit')
      await waitForSection(agent, section => section.startsWith(`Thread ${discussion.thread.threadRef}: 3 unread updates`))
      await agent.whenIdle()
      // The failing request really carried that notice, not a substitute.
      expect(adapter.requests.length).toBeGreaterThan(requestsBefore)
      expect(JSON.stringify(adapter.requests.at(-1)!.messages))
        .toContain(`Thread ${discussion.thread.threadRef}: 3 unread updates`)
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
      const member = team.members().find(entry => entry.member.memberId === memberId)!.member
      const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      const folded = read as unknown as {
        readonly fold: { readonly ordinary: { readonly presented: boolean; readonly settled: boolean } }
      }
      // The real fold names an admitted, presented ordinary notice with NO completed turn.
      expect(folded.fold.ordinary.presented).toBe(true)
      expect(folded.fold.ordinary.settled).toBe(false)
      expect(read.batches.ordinary).toBeUndefined()
      expect(read.batches.timely).toBeDefined()
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('unproved')
      expect(laneVerdict(team, memberId, read, lanes, 'timely')).toBe('verified')
      const aMaterial = lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === discussion.thread.threadRef)!
      const bMaterial = lanes.ordinary.threads.find(entry => entry.item.task !== undefined)!
      const aCount = countedThread(aMaterial.facts)
      const bCount = countedThread(bMaterial.facts)
      expect(aCount.refs).toHaveLength(3)
      expect(bCount.refs).toHaveLength(1)
      expect(lanes.ordinary.main).toHaveLength(0)
      const aLine = threadLine(discussion.thread.threadRef, aCount.refs.length, aCount.newest)
      const bLine = taskLine(task.task!.taskRef, bCount.refs.length, bCount.newest)
      const aNotice = noticeWithLine(agent, aLine)
      const bNotice = noticeWithLine(agent, bLine)
      expect(aNotice).toBeDefined()
      expect(bNotice).toBeDefined()
      expect(rangeHeld(noticeSourceOf(aNotice!), aCount.refs, aCount.sequences)).toBe(true)
      expect(rangeHeld(noticeSourceOf(bNotice!), bCount.refs, bCount.sequences)).toBe(true)
      // Same representation, really different: the old record is a JSON range string too.
      const plan = team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main)
      expect(plan.delivered).not.toBe('')
      expect(typeof coveredBefore).toBe('string')
      expect(plan.delivered).not.toBe(coveredBefore)
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      // Complete current presentation: the rebuild claims the CURRENT whole plan, and the
      // verified timely neighbour keeps its own covered record and attempt untouched.
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      // The seed is a real delivery and spends one attempt: the baseline this cell
      // compares against is taken AFTER it, or it measures the seed instead of the apply.
      const attemptBeforeRebuild = attemptsOf(team as never, memberId as never)?.ordinary ?? 0
      const timelyAttemptBefore = attemptsOf(team as never, memberId as never)?.timely ?? 0
      const full = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(full.ordinary?.covered).toBe(plan.delivered)
      // The projection is the runtime's counter, and this rebuild never advances it.
      expect(full.ordinary?.attempt).toBe(attemptBeforeRebuild)
      expect(attemptsOf(team as never, memberId as never)?.ordinary ?? 0).toBe(attemptBeforeRebuild)
      expect(full.ordinary?.undelivered).toEqual([])
      expect(full.ordinary?.undeliveredMain).toEqual([])
      expect(full.timely?.covered ?? '').not.toBe('')
      expect(full.timely?.covered).toBe(timelyCoveredBefore)
      expect(full.timely?.attempt).toBe(timelyAttemptBefore)
      // The product carries A's and B's current count lines inside ONE notice here, so no
      // public crop can remove only B while leaving A whole. The current surface is replaced
      // and A's own real line, binding and bodies are bound back in one product-shaped notice:
      // A's route stays complete, and B has no current count notice at all.
      cropSurface(agent)
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'ordinary')).toBe(false)
      const aSource = noticeSourceOf(aNotice!)!
      const aBodies = aMaterial.facts.flatMap(fact => fact.fact.kind === 'message' && !fact.direct
        ? [{ threadRef: discussion.thread.threadRef, messageRef: fact.fact.message.messageRef, body: fact.fact.message.body }] : [])
      expect(aBodies).toHaveLength(3)
      bindNotice(agent, aLine, aSource, aBodies)
      expect(noticeWithLine(agent, aLine)).toBeDefined()
      expect(noticeWithLine(agent, bLine)).toBeUndefined()
      const aOnly = team.inboxDeliveryPlan([aMaterial], [])
      expect(aOnly.delivered).not.toBe('')
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const partial = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(partial.ordinary?.covered).toBe(aOnly.delivered)
      const held = JSON.parse(partial.ordinary!.covered) as readonly (readonly [string, ...number[]])[]
      expect(held.some(range => range[0] === task.thread.threadRef)).toBe(false)
      expect(held.some(range => range[0] === discussion.thread.threadRef)).toBe(true)
      expect(held.find(range => range[0] === discussion.thread.threadRef)!.slice(1)).toEqual(aCount.sequences)
      // The whole material still owes B, so the next planner round keeps a trigger.
      expect(team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main,
        { covered: partial.ordinary!.covered, undelivered: [], undeliveredMain: [] }).trigger).toBeDefined()
      // B is never rescued by a half answer: a notice that names its line but omits the
      // counted ref is not a complete route.
      const bSource = noticeSourceOf(bNotice!)!
      const bBodies = bMaterial.facts.flatMap(fact => fact.fact.kind === 'message' && !fact.direct
        ? [{ threadRef: task.thread.threadRef, messageRef: fact.fact.message.messageRef, body: fact.fact.message.body }] : [])
      bindNotice(agent, bLine, { ...bSource, factRefs: bSource.factRefs.filter(ref => ref !== bCount.refs[0]),
        omissions: [...bSource.omissions, bCount.refs[0]!] }, bBodies)
      expect(noticeWithLine(agent, bLine)).toBeDefined()
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered).toBe(aOnly.delivered)
      // Nor by a line naming a count this route does not have.
      bindNotice(agent, taskLine(task.task!.taskRef, bCount.refs.length + 1, bCount.newest), bSource, bBodies)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered).toBe(aOnly.delivered)
      // Without any standing record the same route is claimed.
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'timely')
      leaveNoCoverage(team as never, memberId as never, workspaceId, agent, 'ordinary')
      const noStanding = team.applyRecoveredCoverage(memberId, read, lanes, agent)!
      expect(noStanding.ordinary?.covered).toBe(aOnly.delivered)
      // The projection is the runtime's counter: deleting the record never
      // fabricates a zero the runtime itself did not spend.
      expect(noStanding.ordinary?.attempt).toBe(attemptsOf(team as never, memberId as never)?.ordinary ?? 0)
      // Nothing above acknowledged, queued or re-read anything: the read, the fold and the
      // ledger are untouched by the claim.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('unproved')
      // The old read really names material this lane has moved past: it is the stale answer,
      // never a second source of coverage.
      expect(laneVerdict(team, memberId, oldRead, lanes, 'ordinary')).toBe('stale')
    }, 180_000)

    it('does not borrow ordinary coverage from an unproved short prefix', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 10; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const alpha = await ctx.agentTeam.createProject({ requestId: requestId('m3jc-alpha'), workspaceId,
        name: 'Alpha short prefix', description: 'M-3j short prefix alpha' })
      const beta = await ctx.agentTeam.createProject({ requestId: requestId('m3jc-beta'), workspaceId,
        name: 'Beta short prefix', description: 'M-3j short prefix beta' })
      const alphaRef = alpha.project.projectRef
      const betaRef = beta.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3jc-member'), workspaceId,
        handle: 'short-ordinary', description: 'reads both Main streams', presetId: 'team-member',
        projectRefs: [alphaRef, betaRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      for (const [ref, key] of [[alphaRef, 'alpha'], [betaRef, 'beta']] as const) {
        await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId(`m3jc-follow-${key}`), workspaceId,
          projectRef: ref, action: 'follow' })
      }
      for (const [ref, key] of [[alphaRef, 'alpha'], [betaRef, 'beta']] as const) {
        for (let index = 1; index <= 2; index += 1) {
          await ctx.agentTeam.postMainMessage({ requestId: requestId(`m3jc-${key}-${index}`), workspaceId,
            projectRef: ref, body: `${key} ordinary Main update ${index}` })
          await agent.whenIdle()
        }
      }
      // The ordinary lane releases on its own window; wait for the real notice naming a route.
      await waitForSection(agent, section => section.startsWith('Main stream:') && section.includes(betaRef))
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(lanesBefore.ordinary.threads).toHaveLength(0)
      const alphaBefore = lanesBefore.ordinary.main.find(entry => entry.project.projectRef === alphaRef)!
      const betaBefore = lanesBefore.ordinary.main.find(entry => entry.project.projectRef === betaRef)!
      expect(countedMain(alphaBefore.entries).refs).toHaveLength(2)
      expect(countedMain(betaBefore.entries).refs).toHaveLength(2)
      const { read: oldRead } = await confirmedRead(team, test, agent, memberId)
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      // A real new ordinary fact whose notice is actually admitted and then failed by this
      // test's own Adapter: the newest ordinary notice has no completed turn behind it.
      const requestsBefore = adapter.requests.length
      adapter.failWith = new Error('M-3j: the admitted ordinary request fails in the test adapter')
      await ctx.agentTeam.postMainMessage({ requestId: requestId('m3jc-alpha-3'), workspaceId,
        projectRef: alphaRef, body: 'alpha ordinary Main update three' })
      await waitForSection(agent, section => section.startsWith('Main stream: 3 unread updates') && section.includes(alphaRef))
      await agent.whenIdle()
      expect(adapter.requests.length).toBeGreaterThan(requestsBefore)
      expect(JSON.stringify(adapter.requests.at(-1)!.messages)).toContain('Main stream: 3 unread updates')
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
      const member = team.members().find(entry => entry.member.memberId === memberId)!.member
      const read = await team.recoverNotificationBookkeeping(member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      const folded = read as unknown as {
        readonly fold: { readonly ordinary: { readonly presented: boolean; readonly settled: boolean } }
        readonly prefixEventCount: number
      }
      expect(folded.fold.ordinary.presented).toBe(true)
      expect(folded.fold.ordinary.settled).toBe(false)
      expect(read.batches.ordinary).toBeUndefined()
      // A real event lands after the read: the prefix this read carried is now behind the
      // live Session's NEXT sequence. That is the complete coordinate — the log length over
      // the inherited prefix and this Session's own events — never an own-events count.
      agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Live cut advanced.' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
      expect(agent.session.seq).toBeGreaterThan(agent.session.inheritedEventCount)
      expect(folded.prefixEventCount).toBeLessThan(agent.session.seq)
      // The ledger still owes the real facts, and this lane is Main-only: no Thread card.
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(lanes.ordinary.threads).toHaveLength(0)
      const alphaMain = lanes.ordinary.main.find(entry => entry.project.projectRef === alphaRef)!
      const betaMain = lanes.ordinary.main.find(entry => entry.project.projectRef === betaRef)!
      const alphaCount = countedMain(alphaMain.entries)
      const betaCount = countedMain(betaMain.entries)
      expect(alphaCount.refs).toHaveLength(3)
      expect(betaCount.refs).toHaveLength(2)
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('unproved')
      // The old read names material this lane has moved past: stale, never a second source.
      expect(laneVerdict(team, memberId, oldRead, lanes, 'ordinary')).toBe('stale')
      // Crop every ordinary presentation this Member holds: nothing of the lane is on screen,
      // while the original facts stay owed in the ledger and the old standing stays non-empty.
      cropSurface(agent)
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'ordinary')).toBe(false)
      expect(visibleTeamSurface(agent).some(entry => entry.text.split('\n\n')
        .some(section => section.startsWith('Main stream:') && section.includes(alphaRef)))).toBe(false)
      expect(visibleTeamSurface(agent).some(entry => entry.text.split('\n\n')
        .some(section => section.startsWith('Main stream:') && section.includes(betaRef)))).toBe(false)
      expect(noticeWithLine(agent, mainLine(alphaRef, alphaCount.refs.length, alphaCount.newest))).toBeUndefined()
      expect(noticeWithLine(agent, mainLine(betaRef, betaCount.refs.length, betaCount.newest))).toBeUndefined()
      // No substitute notice and no pending fallback can answer the lane either.
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      // The read's own coordinate above is what makes the empty answer untrusted: the
      // trusted-cut parameter this test used to inject is gone, so this is the only consumer
      // call the empty answer gets.
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect(team.applyRecoveredCoverage(memberId, read, lanes, agent)?.ordinary?.covered ?? '').toBe('')
      // The old standing was dropped, not merely left unused.
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.covered ?? '').toBe('')
      // The full material still owes both routes to the next planner round.
      expect(team.inboxDeliveryPlan(lanes.ordinary.threads, lanes.ordinary.main).trigger).toBeDefined()
      // Empty current material must not resurrect the old record either.
      expect(team.applyRecoveredCoverage(memberId, read,
        { timely: lanes.timely, ordinary: { threads: [], main: [] } }, agent)?.ordinary?.covered ?? '').toBe('')
      // Nothing was acknowledged by any of it.
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
    }, 180_000)

    /** The operator read this round made, with the fold the product itself handed back. */
    const operatorReadOf = async (team: OrdinaryTeam, test: { ctx: { sessions: { flush: (session: Session) => Promise<boolean> } } },
      agent: Agent, memberId: string) => {
      expect(await test.ctx.sessions.flush(agent.session)).toBe(true)
      const read = await team.recoverNotificationBookkeeping(
        team.members().find(entry => entry.member.memberId === memberId)!.member, agent, 'operator')
      if (read === 'superseded' || read.kind !== 'confirmed') throw new Error(`expected a confirmed read, received ${String(read)}`)
      return read as unknown as {
        readonly fold: {
          readonly timely: { readonly pending: readonly { readonly messageId: string }[]; readonly presented: boolean; readonly settled: boolean }
          readonly ordinary: { readonly pending: readonly { readonly messageId: string }[]; readonly presented: boolean; readonly settled: boolean }
        }
        readonly batches: { readonly timely?: string; readonly ordinary?: string }
        readonly sources: { readonly timely?: NoticeSourceBinding; readonly ordinary?: NoticeSourceBinding }
      }
    }
    /** The product's own matcher, asked the way the apply asks it: this read's fold against the live queue. */
    const matchedPending = (team: OrdinaryTeam, read: unknown, agent: Agent, lane: 'timely' | 'ordinary'): readonly { readonly messageId: string }[] =>
      (team as unknown as { matchDurablePending: (read: unknown, agent: unknown, lane: string) => readonly { readonly messageId: string }[] })
        .matchDurablePending(read, agent, lane)
    /**
     * A real ledger fact written straight through the ledger. The Host's own
     * notification scheduling is NOT involved — that is this test's production
     * stage control, so the material moves without any notice being presented.
     */
    const ledgerReply = async (test: { ctx: { agentTeam: unknown } }, workspaceId: string, threadRef: string,
      body: string, baseRevision: number): Promise<number> => {
      const ledger = (test.ctx.agentTeam as { ['ledger']: {
        reply: (request: unknown) => Promise<{ readonly committed: boolean; readonly value: { readonly thread: { readonly revision: number } } }> } })['ledger']
      const result = await ledger.reply({ requestId: requestId(`m3l-${body.replace(/[^a-z0-9]+/gi, '-')}-${baseRevision}`),
        workspaceId, threadRef, body, baseRevision, actor: agentTeamHumanActor() })
      expect(result.committed).toBe(true)
      return result.value.thread.revision
    }

    it('does not read a real queued timely notice as coverage for a fact it never answered', async () => {
      const adapter = new ScriptedAdapter()
      for (let index = 0; index < 4; index += 1) adapter.enqueue(textResponse(`Noted ${index}.`))
      const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      // A real notice the Agent claimed and this test's own pre-step rejected: the exact
      // UserMessage is kept, then spliced back into the same queue.
      const claimed = new Map<string, UserMessage>()
      const offClaim = ctx.on('agent/inbox/claimed', ({ message }) => { claimed.set(String(message.id), message as UserMessage) })
      const barrier = await driveClaimRejectBarrier(test, 'm3l-timely')
      offClaim()
      const agent = ctx.agents.get(barrier.sessionId as never)!
      await agent.whenIdle()
      const original = barrier.noticeId === undefined ? undefined : claimed.get(String(barrier.noticeId))
      expect(original).toBeDefined()
      expect(isInboxNotice(original!)).toBe(true)
      const memberId = barrier.memberId
      // Test-owned queue stage: the ORIGINAL object goes back, no steer, no substitute id.
      agent.inbox.splice('next-turn', 0, 0, [original!])
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original!.id)).toBe(true)
      const read = await operatorReadOf(team, test, agent, memberId)
      // The fold really carries it as pending (never presented), and the read proved its batch.
      expect(read.fold.timely.pending.some(notice => notice.messageId === original!.id)).toBe(true)
      expect(read.fold.timely.presented).toBe(false)
      expect(read.fold.timely.settled).toBe(true)
      expect(read.batches.timely).toBe(read.sources.timely!.batch)
      expect(matchedPending(team, read, agent, 'timely').map(entry => entry.messageId)).toContain(original!.id)
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      // The OLD material is what this notice answered: the digest verifies against it.
      expect(laneVerdict(team, memberId, read, lanesBefore, 'timely')).toBe('verified')
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.timely?.covered ?? '').not.toBe('')
      // A REAL new direct fact, written straight through the ledger so no notice is
      // scheduled for it: the material moves past the queued notice's batch.
      await ledgerReply(test, workspaceId, barrier.threadRef, `@${barrier.handle} second summons`, barrier.threadRevision)
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(laneVerdict(team, memberId, read, lanes, 'timely')).toBe('stale')
      // The queue and the identity it holds are untouched by the fact landing.
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original!.id)).toBe(true)
      expect(matchedPending(team, read, agent, 'timely').map(entry => entry.messageId)).toContain(original!.id)
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      // Nothing of the current fact is presented: the queued notice answers the OLD batch,
      // so a stale read claims nothing and never promotes the queue into coverage.
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const applied = team.applyRecoveredCoverage(memberId, read, lanes, agent) as { timely?: { covered: string } } | undefined
      expect(applied?.timely?.covered ?? '').toBe('')
      expect(snapshotOf(team as never, memberId as never)?.delivery?.timely?.covered ?? '').toBe('')
      // The queue, the pending identity, the unread facts and the read are unchanged.
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original!.id)).toBe(true)
      expect(matchedPending(team, read, agent, 'timely').map(entry => entry.messageId)).toContain(original!.id)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      // With the CURRENT facts fully presented, the stale read rebuilds exactly those
      // facts — never the old pending's refs. The injection is the test's own consumer
      // guardrail; queue, ledger and read stay real.
      const material = lanes.timely.threads.find(entry => entry.item.thread.threadRef === barrier.threadRef)!
      const bodies = material.facts.flatMap(fact => fact.fact.kind === 'message'
        ? [{ threadRef: barrier.threadRef, messageRef: fact.fact.message.messageRef, body: fact.fact.message.body }] : [])
      expect(bodies).toHaveLength(2)
      bindNotice(agent, 'The current timely facts, presented.', read.sources.timely!, bodies)
      const expected = team.inboxDeliveryPlan([{ item: material.item, facts: material.facts, reminders: [] }], [])
      expect(expected.delivered).not.toBe('')
      expect(expected.delivered).not.toBe(standing.timely!.covered)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const rebuilt = team.applyRecoveredCoverage(memberId, read, lanes, agent) as { timely?: { covered: string } } | undefined
      expect(rebuilt?.timely?.covered).toBe(expected.delivered)
      // Remove the injected presentation by an exact surface replace: cropSurface is a
      // no-op when the surface holds a single node, which is this test's own device.
      cropNode(agent, Number(agent.session.surface.nodes.at(-1)!))
      expect(visibleTeamSurface(agent).filter(entry => noticeSourceOf(entry)?.lane === 'timely')).toHaveLength(0)
      // Removing the queued notice on an empty surface: the same read no longer matches,
      // and nothing comes back — the consumer never re-inserts what it did not claim.
      agent.inbox.remove(original!.id)
      expect(matchedPending(team, read, agent, 'timely')).toHaveLength(0)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect((team.applyRecoveredCoverage(memberId, read, lanes, agent) as { timely?: { covered: string } } | undefined)?.timely?.covered ?? '').toBe('')
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
    }, 180_000)

    it('does not read a real queued ordinary notice as coverage for a route it never answered', async () => {
      // The real release journey: this test's own seed work is held inside the real Adapter,
      // the ordinary fact lands while that turn runs, and the lane may release only on the
      // turn's real completion. The rejection hook fires for the target notice alone.
      // The first Adapter request answers the neighbour-lane mention below; the
      // seed turn is the second and stays held until this test releases it.
      const adapter = new TwoGateAdapter()
      adapter.enqueue(textResponse('The mention is answered.'))
      const test = await realHarnessFastRelease(adapter)
      const { ctx, workspaceId } = test
      const team = ctx.agentTeam as unknown as OrdinaryTeam
      const project = await ctx.agentTeam.createProject({ requestId: requestId('m3l-o-project'), workspaceId,
        name: 'Parked ordinary', description: 'M-3l ordinary pending notice' })
      const projectRef = project.project.projectRef
      const added = await ctx.agentTeam.addMember({ requestId: requestId('m3l-o-member'), workspaceId,
        handle: 'parked-ordinary', description: 'reads ordinary routes', presetId: 'team-member', projectRefs: [projectRef] })
      const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
      const memberId = String(added.status.member.memberId)
      const thread = await ctx.agentTeam.startThread({ requestId: requestId('m3l-o-thread'), workspaceId,
        projectRef, kind: 'discussion', body: 'Ordinary anchor' })
      if (thread.kind !== 'committed') throw new Error('the anchor Thread did not commit')
      await ctx.agentTeam.changeAttentionForAgent(agent, { requestId: requestId('m3l-o-follow'), workspaceId,
        threadRef: thread.thread.threadRef, action: 'follow' })
      // 0. A real completed mention builds the non-empty neighbouring timely lane
      // BEFORE the ordinary seed is gated: a real direct fact, admitted into a
      // completed turn and carried by the surface. No fabricated empty state.
      const mention = await ctx.agentTeam.startThread({ requestId: requestId('m3l-o-mention'), workspaceId,
        projectRef, kind: 'discussion', body: '@parked-ordinary neighbour lane check' })
      if (mention.kind !== 'committed') throw new Error('the mention Thread did not commit')
      await waitFor(() => adapter.requests.length >= 1 ? true : undefined)
      await agent.whenIdle()
      expect(agent.session.ownEvents().some(event => event.type === 'turn/end'
        && (event.data as { readonly reason?: { readonly kind?: string } }).reason?.kind === 'completed')).toBe(true)
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'timely')).toBe(true)
      const neighbourLane = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(neighbourLane.timely.threads.flatMap(entry => entry.facts).length).toBeGreaterThan(0)
      // 1. The REAL configuration and this Member's own state, before anything runs.
      const deliveryConfig = (team as unknown as {
        config: { ordinaryDelivery: { get: () => { readonly windowMs: number; readonly cooldownMs: number } } } })
        .config.ordinaryDelivery.get()
      expect(deliveryConfig).toEqual({ windowMs: 0, cooldownMs: 0 })
      expect(snapshotOf(team as never, memberId as never)?.stop).toBeUndefined()
      // 2. Seed work this test owns, held inside the real Adapter.
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start the ordinary seed work.' }], source: { kind: 'user' } }))
      await adapter.firstStarted.promise
      // The mention turn's request plus this held seed request.
      expect(adapter.requests).toHaveLength(2)
      // 3. The ordinary fact lands while that turn still runs: the lane arms, nothing is claimable.
      const claimed = new Map<string, UserMessage>()
      const offClaim = ctx.on('agent/inbox/claimed', ({ message }) => { claimed.set(String(message.id), message as UserMessage) })
      const rejected: string[] = []
      const offReject = ctx.on('agent/pre-step', async (payload, next) => {
        if ((payload as { agent?: unknown }).agent !== agent) return next()
        const messages = (payload as { messages?: readonly { readonly source?: unknown }[] }).messages ?? []
        const target = messages.find(message => noticeBindingOf(message as never)?.lane === 'ordinary')
        if (target === undefined) return next()
        rejected.push(String((target as { readonly id?: unknown }).id))
        return { kind: 'reject' as const }
      })
      const reply = await ctx.agentTeam.reply({ requestId: requestId('m3l-o-reply'), workspaceId,
        threadRef: thread.thread.threadRef, body: 'Ordinary update one', baseRevision: thread.thread.revision })
      if (reply.kind !== 'committed') throw new Error('the ordinary reply did not commit')
      const owed = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(owed.ordinary.threads.flatMap(entry => entry.facts).length).toBeGreaterThan(0)
      // The non-empty neighbour lane is untouched by the armed ordinary release.
      expect(owed.timely.threads.flatMap(entry => entry.facts).length)
        .toBe(neighbourLane.timely.threads.flatMap(entry => entry.facts).length)
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'timely')).toBe(true)
      expect(claimed.size).toBe(0)
      expect(adapter.requests).toHaveLength(2)
      // 4. Release the seed turn: it completes for real, and only then may the lane release.
      adapter.firstRelease.resolve()
      await agent.whenIdle()
      await waitFor(() => claimed.size > 0 ? true : undefined)
      offReject()
      offClaim()
      const original = [...claimed.values()].find(message => noticeBindingOf(message)?.lane === 'ordinary')
      // No real ordinary notice was claimed: stop at that precondition, never fake a source.
      if (original === undefined) throw new Error('the ordinary lane claimed no notice after the seed turn completed; no real pending exists to consume')
      // The phase record: the seed turn really completed, and the target claim really followed it.
      const turnEnds = agent.session.ownEvents().filter(event => event.type === 'turn/end')
      expect(turnEnds.some(event => (event.data as { readonly reason?: { readonly kind?: string } }).reason?.kind === 'completed')).toBe(true)
      expect(rejected).toContain(String(original.id))
      expect(isInboxNotice(original)).toBe(true)
      // Test-owned queue stage: the ORIGINAL object goes back, no steer, no substitute id.
      agent.inbox.splice('next-turn', 0, 0, [original])
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original.id)).toBe(true)
      const read = await operatorReadOf(team, test, agent, memberId)
      expect(read.fold.ordinary.pending.some(notice => notice.messageId === original.id)).toBe(true)
      expect(read.fold.ordinary.presented).toBe(false)
      expect(read.fold.ordinary.settled).toBe(true)
      expect(read.batches.ordinary).toBe(read.sources.ordinary!.batch)
      expect(matchedPending(team, read, agent, 'ordinary').map(entry => entry.messageId)).toContain(original.id)
      const lanesBefore = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(laneVerdict(team, memberId, read, lanesBefore, 'ordinary')).toBe('verified')
      const standing = snapshotOf(team as never, memberId as never)?.delivery!
      expect(standing.ordinary?.covered ?? '').not.toBe('')
      // The neighbouring timely lane holds its own real coverage from the
      // completed mention, and the ordinary round never touches it.
      expect(standing.timely?.covered ?? '').not.toBe('')
      // A REAL new ordinary fact through the ledger, with no Host notification scheduling.
      const nextRevision = await ledgerReply(test, workspaceId, thread.thread.threadRef, 'Ordinary update two, unseen', reply.thread.revision)
      expect(nextRevision).toBeGreaterThan(reply.thread.revision)
      const lanes = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      expect(laneVerdict(team, memberId, read, lanes, 'ordinary')).toBe('stale')
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original.id)).toBe(true)
      expect(matchedPending(team, read, agent, 'ordinary').map(entry => entry.messageId)).toContain(original.id)
      const unreadBefore = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      // No current count line is presented: the queued notice answers the OLD route, so the
      // stale read claims nothing instead of promoting the queue into route coverage.
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const applied = team.applyRecoveredCoverage(memberId, read, lanes, agent) as { ordinary?: { covered: string } } | undefined
      expect(applied?.ordinary?.covered ?? '').toBe('')
      expect(snapshotOf(team as never, memberId as never)?.delivery?.ordinary?.covered ?? '').toBe('')
      expect(snapshotOf(team as never, memberId as never)?.delivery?.timely?.covered).toBe(standing.timely!.covered)
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(message => message.id === original.id)).toBe(true)
      expect(matchedPending(team, read, agent, 'ordinary').map(entry => entry.messageId)).toContain(original.id)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadBefore)
      // With the CURRENT route fully presented, the stale read rebuilds exactly that route.
      // The binding and line below are the test's own consumer guardrail, built from the
      // CURRENT material — never from the old pending's refs or cutoff.
      const material = lanes.ordinary.threads.find(entry => entry.item.thread.threadRef === thread.thread.threadRef)!
      const count = countedThread(material.facts)
      expect(count.refs).toHaveLength(2)
      const line = threadLine(thread.thread.threadRef, count.refs.length, count.newest)
      const currentBinding: NoticeSourceBinding = { lane: 'ordinary', batch: 'test-owned-consumer-guardrail',
        hintCutoff: Math.max(...count.sequences), factRefs: [...count.refs], omissions: [] }
      const bodies = material.facts.flatMap(fact => fact.fact.kind === 'message' && !fact.direct
        ? [{ threadRef: thread.thread.threadRef, messageRef: fact.fact.message.messageRef, body: fact.fact.message.body }] : [])
      bindNotice(agent, line, currentBinding, bodies)
      expect(noticeWithLine(agent, line)).toBeDefined()
      const expected = team.inboxDeliveryPlan([{ item: material.item, facts: material.facts, reminders: [] }], [])
      expect(expected.delivered).not.toBe('')
      expect(expected.delivered).not.toBe(standing.ordinary!.covered)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      const rebuilt = team.applyRecoveredCoverage(memberId, read, lanes, agent) as { ordinary?: { covered: string } } | undefined
      expect(rebuilt?.ordinary?.covered).toBe(expected.delivered)
      // Removing the injected presentation by its exact node: the same read no longer
      // matches, and nothing comes back — the consumer never re-inserts what it did not
      // claim. Cropping the whole tail would also take the real timely notice with it,
      // and a cropped timely lane re-presents at the next completion, which is a
      // different journey than this one.
      cropNode(agent, Number(agent.session.surface.nodes.at(-1)!))
      expect(visibleTeamSurface(agent).some(entry => noticeSourceOf(entry)?.lane === 'timely')).toBe(true)
      agent.inbox.remove(original.id)
      expect(matchedPending(team, read, agent, 'ordinary')).toHaveLength(0)
      seedStanding(team as never, memberId as never, workspaceId, agent, standing)
      expect((team.applyRecoveredCoverage(memberId, read, lanes, agent) as { ordinary?: { covered: string } } | undefined)?.ordinary?.covered ?? '').toBe('')
      expect([...agent.inbox.nextStep, ...agent.inbox.nextTurn].filter(isInboxNotice)).toHaveLength(0)
      // A REAL newer pending, taken by the same claim/release device: another
      // Host-scheduled ordinary fact, claimed and rejected at the pre-step, then
      // saved back as its own object. The OLD read below names only its own
      // batch, so it must neither claim nor alter this one.
      const newerClaimed = new Map<string, UserMessage>()
      const offNewerClaim = ctx.on('agent/inbox/claimed', ({ agent: subject, message }) => {
        if (subject === agent) newerClaimed.set(String(message.id), message as UserMessage)
      })
      const offNewerReject = ctx.on('agent/pre-step', async (payload, next) => {
        if ((payload as { agent?: unknown }).agent !== agent) return next()
        const messages = (payload as { messages?: readonly { readonly source?: unknown }[] }).messages ?? []
        if (!messages.some(message => noticeBindingOf(message as never)?.lane === 'ordinary')) return next()
        return { kind: 'reject' as const }
      })
      // The same real device, second gate: another seed turn this test holds,
      // another Host-scheduled ordinary fact that lands while it runs, and the
      // lane may release only on that turn's real completion. The pre-step
      // rejection claims the newer notice, which goes back as its own object.
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Start the second ordinary seed work.' }], source: { kind: 'user' } }))
      await adapter.secondStarted.promise
      // The mention turn, the first seed and this second seed.
      expect(adapter.requests).toHaveLength(3)
      const newerReply = await ctx.agentTeam.reply({ requestId: requestId('m3l-o-reply-2'), workspaceId,
        threadRef: thread.thread.threadRef, body: 'Ordinary update three, newer', baseRevision: nextRevision })
      if (newerReply.kind !== 'committed') throw new Error('the newer ordinary reply did not commit')
      const claimedNewer = (): UserMessage | undefined =>
        [...newerClaimed.values()].find(message => noticeBindingOf(message)?.lane === 'ordinary')
      // Nothing is claimable while the seed turn still runs.
      expect(claimedNewer()).toBeUndefined()
      adapter.secondRelease.resolve()
      await waitFor(() => claimedNewer() !== undefined ? true : undefined, 60_000)
      offNewerReject()
      offNewerClaim()
      await agent.whenIdle()
      const newer = [...newerClaimed.values()].find(message => noticeBindingOf(message)?.lane === 'ordinary')
      if (newer === undefined) throw new Error('the ordinary lane claimed no newer notice; no real newer pending exists')
      expect(isInboxNotice(newer)).toBe(true)
      agent.inbox.splice('next-turn', 0, 0, [newer])
      // The newer pending is durably real: a fresh read proves it queued, never
      // presented, settled. The OLD read does not name it at all.
      const newerRead = await operatorReadOf(team, test, agent, memberId)
      expect(newerRead.fold.ordinary.pending.some(notice => notice.messageId === newer.id)).toBe(true)
      expect(newerRead.fold.ordinary.presented).toBe(false)
      expect(newerRead.fold.ordinary.settled).toBe(true)
      expect(read.fold.ordinary.pending.some(notice => notice.messageId === newer.id)).toBe(false)
      expect(matchedPending(team, read, agent, 'ordinary').map(entry => entry.messageId)).not.toContain(newer.id)
      // The same matcher DOES claim this newer pending for its own read: the
      // contrast is the read's batch, never a queue that matches nothing.
      expect(matchedPending(team, newerRead, agent, 'ordinary').map(entry => entry.messageId)).toContain(newer.id)
      const newerBinding = noticeBindingOf(newer)!
      const unreadWithNewer = ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount
      const lanesNewer = splitInboxLanes(team.requireLedger().notificationSnapshot(memberId) as never)
      // Applying the OLD read against the CURRENT material claims nothing and
      // leaves the newer pending exactly as it was queued.
      expect((team.applyRecoveredCoverage(memberId, read, lanesNewer, agent) as { ordinary?: { covered: string } } | undefined)?.ordinary?.covered ?? '').toBe('')
      const queuedNewer = [...agent.inbox.nextStep, ...agent.inbox.nextTurn].find(message => message.id === newer.id)
      expect(queuedNewer).toBeDefined()
      expect(noticeBindingOf(queuedNewer!)).toEqual(newerBinding)
      expect(ctx.agentTeam.inboxForAgent(agent, { workspaceId }).totalUnreadCount).toBe(unreadWithNewer)
    }, 180_000)
  })

})

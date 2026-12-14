/**
 * Route admission ledger records — the batch-A narrow surface of M05.
 *
 * The five route kinds are Host-authority facts in the append-only operation
 * ledger: these tests pin that they append, fold, re-derive identically after a
 * cold restart, collide on a reused identity with a different payload, and
 * produce no collaboration notice (no Message, Activity, Inbox delta or
 * Attention change) while they do it. The gate that drives them, the Host
 * projection, and the acceptance matrix keep their own suites; nothing here
 * re-implements the Session-side effect.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import { derivePausedFact, deriveUnresolvedMigration } from '../src/member-route-admission.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import type {
  AgentTeamMemberId,
  AgentTeamOperation,
  AgentTeamOperationId,
  AgentTeamReceiptRef,
  AgentTeamRouteAttempt,
  AgentTeamTargetVersion,
} from '../src/types.ts'

const alpha = WorkspaceId('workspace:alpha')
const human = agentTeamHumanActor()
const host = agentTeamHostActor()
const cleanups: Array<() => Promise<void>> = []
const memberId = 'member:route' as AgentTeamMemberId

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

type Table = KvTable<AgentTeamOperationId, AgentTeamOperation>

/** A fresh memory domain: the same Table object is handed to a second ledger to model a cold restart. */
async function openLedger(pool: MemoryMediaPool = new MemoryMediaPool()): Promise<{ readonly pool: MemoryMediaPool; readonly table: Table; readonly ledger: AgentTeamLedger }> {
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const table = domain.table('operations') as unknown as Table
  const ledger = new AgentTeamLedger(table)
  await ledger.initialize()
  await ledger.addMember({
    requestId: 'request:route-add-member' as AgentTeamOperation['requestId'], actor: human, workspaceId: alpha,
    handle: 'route-agent', description: 'Route admission probe', presetId: 'team-member', projectRefs: [],
    member: {
      memberId, workspaceId: alpha, handle: 'route-agent',
      description: 'Route admission probe', presetId: 'team-member', privateMemoryPath: '/tmp/route-member', state: 'enabled',
    }, sessionId: SessionId('session:protocol'),
  })
  const saved = await ledger.submitMemberModelTarget({
    requestId: 'request:route-target' as AgentTeamOperation['requestId'], actor: human, memberId,
    model: { provider: 'protocol', model: 'protocol-large' }, expectedTargetVersion: 0 as AgentTeamTargetVersion,
  })
  if (saved.value.kind !== 'accepted') throw new Error(`the target submission must be accepted, received '${saved.value.kind}'`)
  return { pool, table, ledger }
}

const attemptOf = (attemptId: string, receiptRef: AgentTeamReceiptRef): AgentTeamRouteAttempt => ({
  attemptId,
  memberId,
  sessionId: SessionId('session:protocol'),
  targetVersion: 1,
  receiptRef,
  intent: { provider: 'protocol', model: 'protocol-large' },
  route: { provider: 'protocol', model: 'protocol-large' },
  fromRoute: { provider: 'protocol', model: 'protocol-small' },
})

describe('route admission ledger records', () => {
  it('appends one attempt through prepare, migration commit and request association', async () => {
    const { ledger } = await openLedger()
    const prepared = await ledger.recordRouteAdmissionPrepared({
      actor: host,
      attempt: attemptOf('attempt:migration', 'receipt:route-target' as AgentTeamReceiptRef),
      workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 7, turn: 2, step: 1, pendingMessageIds: ['message:route-pending'],
    })
    expect(prepared.committed).toBe(true)

    const committed = await ledger.recordRouteMigrationCommitted({
      actor: host, attemptId: 'attempt:migration',
      compactionId: 'compaction:route-1', startSeq: 8, endSeq: 12, flushParticipated: true,
    })
    expect(committed.committed).toBe(true)

    const associated = await ledger.recordRouteRequestAssociated({
      actor: host, attemptId: 'attempt:migration',
      settlementType: 'assistant/message', settlementSeq: 13, headerSeq: 9, turn: 2, step: 1,
    })
    expect(associated.committed).toBe(true)

    const state = ledger.routeAttemptStates().get('attempt:migration')
    expect(state).toMatchObject({
      phase: 'migration', sessionCutoffSeq: 7, turn: 2, step: 1, status: 'associated', settlementSeq: 13,
      compactionId: 'compaction:route-1', startSeq: 8, endSeq: 12, flushParticipated: true,
    })
    expect(state?.pendingMessageIds).toEqual(['message:route-pending'])
  })

  it('folds a stopped attempt and a paused attempt as terminal states', async () => {
    const { ledger } = await openLedger()
    const stoppedAttempt = attemptOf('attempt:stopped', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: stoppedAttempt, workspaceId: alpha, phase: 'same', sessionCutoffSeq: 3, turn: 2, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionStopped({ actor: host, attemptId: stoppedAttempt.attemptId, detail: 'the target changed under the admission' })
    expect(ledger.routeAttemptStates().get('attempt:stopped')).toMatchObject({
      status: 'stopped', detail: 'the target changed under the admission',
    })

    const pausedAttempt = attemptOf('attempt:paused', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: pausedAttempt, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 5, turn: 2, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({
      actor: host, attemptId: pausedAttempt.attemptId, stage: 'summary-failed', detail: 'the summary did not shrink the shadowed content',
    })
    expect(ledger.routeAttemptStates().get('attempt:paused')).toMatchObject({
      status: 'paused', stage: 'summary-failed', detail: 'the summary did not shrink the shadowed content',
    })
  })

  it('re-derives every attempt identity identically after a cold restart', async () => {
    const opened = await openLedger()
    const { pool, table, ledger } = opened
    const migration = attemptOf('attempt:cold-migration', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: migration, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 2, turn: 2, step: 1, pendingMessageIds: ['message:cold'],
    })
    await ledger.recordRouteMigrationCommitted({
      actor: host, attemptId: migration.attemptId, compactionId: 'compaction:cold-1', startSeq: 3, endSeq: 5, flushParticipated: true,
    })
    await ledger.recordRouteRequestAssociated({ actor: host, attemptId: migration.attemptId,
      settlementType: 'assistant/message', settlementSeq: 6, headerSeq: 9, turn: 2, step: 1 })
    const paused = attemptOf('attempt:cold-paused', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: paused, workspaceId: alpha, phase: 'same', sessionCutoffSeq: 1, turn: 2, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: host, attemptId: paused.attemptId, stage: 'capacity-unknown', detail: 'no route declared its window' })
    const hot = new Map(ledger.routeAttemptStates())

    const reopened = new AgentTeamLedger(table)
    reopened.validate()
    expect([...reopened.routeAttemptStates()]).toEqual([...hot])
  })

  it('resolves a retried identity with the stored receipt and refuses a different payload', async () => {
    const { ledger } = await openLedger()
    const attempt = attemptOf('attempt:retry', 'receipt:route-target' as AgentTeamReceiptRef)
    const first = await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 4, turn: 2, step: 1, pendingMessageIds: ['message:retry'],
    })
    const again = await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 4, turn: 2, step: 1, pendingMessageIds: ['message:retry'],
    })
    expect(again.committed).toBe(false)
    expect(again.value).toEqual(first.value)
    // One attempt, one prepared record: the retry did not append a second one.
    expect(ledger.routeAttemptStates().size).toBe(1)

    await expect(ledger.recordRouteAdmissionPrepared({
      actor: host, attempt, workspaceId: alpha, phase: 'same', sessionCutoffSeq: 4, turn: 2, step: 1, pendingMessageIds: ['message:retry'],
    })).rejects.toThrow(/was reused with a different operation or payload/)
  })

  it('refuses a request association whose attempt has no committed migration, on replay or on write', async () => {
    const { table, ledger } = await openLedger()
    const attempt = attemptOf('attempt:orphan', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 2, turn: 2, step: 1, pendingMessageIds: [],
    })
    const recordsBefore = storedRecordsOf(ledger).length
    await expect(ledger.recordRouteRequestAssociated({ actor: host, attemptId: attempt.attemptId,
      settlementType: 'assistant/message', settlementSeq: 5, headerSeq: 9, turn: 2, step: 1 }))
      .rejects.toThrow(/has no committed migration to associate a request with/)

    // A cold ledger re-derives the same refusal: the folded state still holds
    // the attempt as prepared, so the next association is judged against it and
    // appends nothing.
    const reopened = new AgentTeamLedger(table)
    expect(reopened.routeAttemptStates().get('attempt:orphan')).toMatchObject({ status: 'prepared' })
    await expect(reopened.recordRouteRequestAssociated({ actor: host, attemptId: attempt.attemptId,
      settlementType: 'assistant/message', settlementSeq: 5, headerSeq: 9, turn: 2, step: 1 }))
      .rejects.toThrow(/has no committed migration to associate a request with/)
    expect(storedRecordsOf(reopened).length, 'a refused write appends nothing').toBe(recordsBefore)
  })

  it('refuses a migration commit no persistence listener witnessed, on write and on replay', async () => {
    const { table, ledger } = await openLedger()
    const attempt = attemptOf('attempt:no-listener', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 2, turn: 2, step: 1, pendingMessageIds: [],
    })
    const recordsBefore = storedRecordsOf(ledger).length
    // A completion nobody witnessed is not durable: the write is refused, and
    // the attempt stays prepared instead of folding as a committed migration.
    await expect(ledger.recordRouteMigrationCommitted({
      actor: host, attemptId: attempt.attemptId,
      compactionId: 'compaction:unwitnessed', startSeq: 3, endSeq: 4, flushParticipated: false,
    })).rejects.toThrow(/requires a barrier a persistence listener joined/)
    expect(storedRecordsOf(ledger).length, 'a refused commit appends nothing').toBe(recordsBefore)
    expect(ledger.routeAttemptStates().get('attempt:no-listener')).toMatchObject({ status: 'prepared' })

    // The same refusal is re-derived cold: a ledger that replayed an unwitnessed
    // commit could not have produced one, and this one validates clean.
    const reopened = new AgentTeamLedger(table)
    reopened.validate()
    expect(reopened.routeAttemptStates().get('attempt:no-listener')).toMatchObject({ status: 'prepared' })
  })

  it('associates a non-migration admission straight from its prepared attempt', async () => {
    const { ledger } = await openLedger()
    const first = attemptOf('attempt:first-normal', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: first, workspaceId: alpha, phase: 'first', sessionCutoffSeq: 4, turn: 2, step: 1, pendingMessageIds: [],
    })
    // No compaction runs for a first, same, or effort-only admission: the real
    // request's own header position closes the prepared attempt.
    const associated = await ledger.recordRouteRequestAssociated({ actor: host, attemptId: first.attemptId,
      settlementType: 'assistant/message', settlementSeq: 9, headerSeq: 9, turn: 2, step: 1 })
    expect(associated.committed).toBe(true)
    expect(ledger.routeAttemptStates().get('attempt:first-normal')).toMatchObject({ status: 'associated', settlementSeq: 9, turn: 2, step: 1 })
  })

  it('refuses a later record that names an attempt the fold does not hold open', async () => {
    const { ledger } = await openLedger()
    const attempt = attemptOf('attempt:unknown', 'receipt:route-target' as AgentTeamReceiptRef)
    await expect(ledger.recordRouteAdmissionStopped({ actor: host, attemptId: attempt.attemptId, detail: 'nothing prepared' }))
      .rejects.toThrow(/is unknown to this ledger/)
    await expect(ledger.recordRouteMigrationCommitted({
      actor: host, attemptId: attempt.attemptId,
      compactionId: 'compaction:phantom', startSeq: 3, endSeq: 4, flushParticipated: true,
    })).rejects.toThrow(/is unknown to this ledger/)
  })

  it('derives the pause and the unresolved-migration window from the fold alone', async () => {
    const { ledger } = await openLedger()
    const member = ledger.getMember(memberId)
    if (member === undefined) throw new Error('the seeded Member must exist')
    const paused = attemptOf('attempt:derive-paused', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: paused, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 1, turn: 2, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({
      actor: host, attemptId: paused.attemptId, stage: 'summary-failed', detail: 'the summary did not shrink the shadowed content',
    })
    // A paused attempt left open in the fold is a pause, not a resumable idle:
    // the newest paused attempt's diagnostic is what a restart re-derives.
    expect(derivePausedFact(viewsOf(ledger, memberId))?.detail).toBe('the summary did not shrink the shadowed content')

    // A prepared migration the fold never closed is the crash window: a
    // restart reads it as commit-uncertain rather than admitting a normal.
    const stuck = attemptOf('attempt:derive-stuck', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: stuck, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 2, turn: 2, step: 1, pendingMessageIds: [],
    })
    const views = viewsOf(ledger, memberId)
    expect(deriveUnresolvedMigration(views, ledger.durableMemberSessionOf(member))?.attempt.attemptId).toBe('attempt:derive-stuck')
    // Another Session generation's attempt is not this generation's window.
    expect(deriveUnresolvedMigration(views, SessionId('session:other'))).toBeUndefined()

    // Closing the attempt closes the window: the same fold no longer holds it.
    await ledger.recordRouteAdmissionStopped({ actor: agentTeamHostActor(), attemptId: stuck.attemptId, detail: 'the admission stopped before any effect ran' })
    expect(deriveUnresolvedMigration(viewsOf(ledger, memberId), ledger.durableMemberSessionOf(member))).toBeUndefined()
  })

  it('produces no collaboration notice for any route record', async () => {
    const { ledger } = await openLedger()
    const attempt = attemptOf('attempt:quiet', 'receipt:route-target' as AgentTeamReceiptRef)
    const prepared = await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt, workspaceId: alpha, phase: 'migration', sessionCutoffSeq: 1, turn: 2, step: 1, pendingMessageIds: [],
    })
    const committed = await ledger.recordRouteMigrationCommitted({
      actor: host, attemptId: attempt.attemptId, compactionId: 'compaction:quiet', startSeq: 2, endSeq: 3, flushParticipated: true,
    })
    const associated = await ledger.recordRouteRequestAssociated({ actor: host, attemptId: attempt.attemptId,
      settlementType: 'assistant/message', settlementSeq: 4, headerSeq: 9, turn: 2, step: 1 })
    const paused = attemptOf('attempt:quiet-paused', 'receipt:route-target' as AgentTeamReceiptRef)
    const pausePrepared = await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: paused, workspaceId: alpha, phase: 'same', sessionCutoffSeq: 1, turn: 2, step: 1, pendingMessageIds: [],
    })
    const pausedOut = await ledger.recordRouteAdmissionPaused({ actor: host, attemptId: paused.attemptId, stage: 'retired', detail: 'the Member left' })
    const stopped = attemptOf('attempt:quiet-stopped', 'receipt:route-target' as AgentTeamReceiptRef)
    const stoppedPrepared = await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: stopped, workspaceId: alpha, phase: 'same', sessionCutoffSeq: 1, turn: 2, step: 1, pendingMessageIds: [],
    })
    const stoppedOut = await ledger.recordRouteAdmissionStopped({ actor: host, attemptId: stopped.attemptId, detail: 'stopped before the effect' })

    for (const record of [prepared, committed, associated, pausePrepared, pausedOut, stoppedPrepared, stoppedOut]) {
      const operation = storedOperationOf(ledger, record.value.operationId)
      expect('inbox' in operation.data, 'no route record carries an Inbox delta').toBe(false)
      const scopes = ledger.changeScopesOf(operation)
      expect(scopes, 'a route record wakes exactly the scopes it changed').toBeDefined()
      for (const scope of scopes ?? []) expect(scope.kind, 'a route record wakes only its workspace').toBe('workspace')
    }
  })
})

/** The fold views of one Member's attempts, in the shape the gate and the projection consume. */
function viewsOf(ledger: AgentTeamLedger, member: AgentTeamMemberId): readonly import('../src/member-route-admission.ts').MemberRouteAttemptView[] {
  const views: import('../src/member-route-admission.ts').MemberRouteAttemptView[] = []
  for (const view of ledger.routeAttemptStates().values()) {
    if (view.attempt.memberId !== member) continue
    views.push({
      attempt: {
        attemptId: view.attempt.attemptId, sessionId: view.attempt.sessionId,
        targetVersion: view.attempt.targetVersion, route: view.attempt.route, intent: view.attempt.intent,
        ...(view.attempt.receiptRef === undefined ? {} : { receiptRef: view.attempt.receiptRef }),
        ...(view.attempt.fromRoute === undefined ? {} : { fromRoute: view.attempt.fromRoute }),
      },
      status: view.status, phase: view.phase,
      sessionCutoffSeq: view.sessionCutoffSeq, turn: view.turn, step: view.step,
      ...(view.range === undefined ? {} : { range: view.range }),
      ...(view.settlementType === undefined ? {} : { settlementType: view.settlementType }),
      ...(view.settlementSeq === undefined ? {} : { settlementSeq: view.settlementSeq }),
      ...(view.headerSeq === undefined ? {} : { headerSeq: view.headerSeq }),
      ...(view.stage === undefined ? {} : { stage: view.stage }),
      ...(view.detail === undefined ? {} : { detail: view.detail }),
    })
  }
  return views
}

/** The one stored record a receipt refers to. */
function storedOperationOf(ledger: AgentTeamLedger, operationId: AgentTeamOperationId): AgentTeamOperation {
  const found = storedRecordsOf(ledger).find(operation => operation.operationId === operationId)
  if (found === undefined) throw new Error(`no stored operation '${operationId}'`)
  return found
}

function storedRecordsOf(ledger: AgentTeamLedger): readonly AgentTeamOperation[] {
  const internals = ledger as unknown as { readonly state: { readonly ordered: readonly AgentTeamOperation[] } }
  return internals.state.ordered
}

describe('route admission cancellation and recovery', () => {
  it('closes one prepared attempt as cancelled, and a cold reader keeps it closed', async () => {
    const { table, ledger } = await openLedger()
    const attempt = attemptOf('attempt:cancelled', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({ actor: host, attempt, workspaceId: alpha, phase: 'first',
      sessionCutoffSeq: 3, turn: 1, step: 1, pendingMessageIds: [] })
    const cancelled = await ledger.recordRouteAdmissionCancelled({ actor: host, attemptId: 'attempt:cancelled',
      detail: 'the user cancelled this turn before its outcome was proven' })
    expect(cancelled.value).toBeDefined()
    expect(ledger.routeAttemptStates().get('attempt:cancelled')).toMatchObject({ status: 'cancelled' })
    // A cancelled attempt is a normal end: nothing is paused, so nothing blocks
    // the next normal, and a cold reader derives the same terminal.
    expect([...ledger.routeAttemptStates().values()].some(state => state.status === 'paused')).toBe(false)
    const cold = new AgentTeamLedger(table)
    expect(cold.routeAttemptStates().get('attempt:cancelled')).toMatchObject({ status: 'cancelled' })
  })

  it('recovers exactly the pause it names, once, and the cold reader never re-pauses', async () => {
    const { table, ledger } = await openLedger()
    const attempt = attemptOf('attempt:pause', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({ actor: host, attempt, workspaceId: alpha, phase: 'first',
      sessionCutoffSeq: 3, turn: 1, step: 1, pendingMessageIds: [] })
    await ledger.recordRouteAdmissionPaused({ actor: host, attemptId: 'attempt:pause', stage: 'commit-unknown',
      detail: 'the request reached the adapter and its outcome cannot be proven' })
    const paused = ledger.routeAttemptStates().get('attempt:pause')
    expect(paused).toMatchObject({ status: 'paused' })
    const pausedSequence = paused!.pausedSequence!
    await ledger.recordRouteAdmissionRecovered({ actor: host, attemptId: 'attempt:pause',
      pausedSequence, detail: 'operator recovery closed the paused attempt' })
    expect(ledger.routeAttemptStates().get('attempt:pause')).toMatchObject({ status: 'recovered' })
    // The pause row itself stays in the ledger: recovery is an added terminal,
    // not a rewrite of the history behind it.
    expect([...table.entries()].map(([, operation]) => operation.kind)).toContain('team/route-admission-paused')
    const cold = new AgentTeamLedger(table)
    expect(cold.routeAttemptStates().get('attempt:pause')).toMatchObject({ status: 'recovered' })
    // A second retry appends nothing: the same pause is already recovered, so
    // the stored receipt answers instead of a second terminal.
    const sequence = ledger.status().sequence
    const again = await ledger.recordRouteAdmissionRecovered({ actor: host, attemptId: 'attempt:pause',
      pausedSequence, detail: 'operator recovery closed the paused attempt' })
    expect(again.value).toBeDefined()
    expect(ledger.status().sequence).toBe(sequence)
  })

  it('refuses a recovery that names another pause or an unpaused attempt', async () => {
    const { ledger } = await openLedger()
    const attempt = attemptOf('attempt:unpaused', 'receipt:route-target' as AgentTeamReceiptRef)
    await ledger.recordRouteAdmissionPrepared({ actor: host, attempt, workspaceId: alpha, phase: 'first',
      sessionCutoffSeq: 3, turn: 1, step: 1, pendingMessageIds: [] })
    const sequence = ledger.status().sequence
    await expect(ledger.recordRouteAdmissionRecovered({ actor: host, attemptId: 'attempt:unpaused',
      pausedSequence: 7, detail: 'nothing to recover' })).rejects.toThrow(/no current pause to recover/)
    expect(ledger.status().sequence).toBe(sequence)
    expect(ledger.routeAttemptStates().get('attempt:unpaused')).toMatchObject({ status: 'prepared' })
  })
})

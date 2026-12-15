/**
 * #438 L4 — the abandoned terminal and the fresh-session recovery that writes it. The successor
 * Session is bound first and the attempt abandoned only after it exists, because the fold
 * aggregates attempts by Member and Workspace: a successor still reads the pause until the
 * abandonment is durable. Ledger cells drive the record; journey cells drive the real Host.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool, MemoryStorageBackend } from './helpers/memory-backend.ts'
import { AgentTeamLedger, agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import { agentTeamDomainSpec } from '../src/spec.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { originSessionFor } from './helpers/member-session.ts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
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
const ABANDON_DETAIL = 'the user abandoned this route admission attempt; its external effect can never be proven'

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(cleanup => cleanup()))
})

type Table = KvTableLike
type KvTableLike = { get: (key: AgentTeamOperationId) => Promise<AgentTeamOperation | undefined> }

/** A fresh memory domain, with the host member and one accepted target the route records need. */
async function openLedger(): Promise<{ readonly table: KvTableLike; readonly ledger: AgentTeamLedger }> {
  const pool = new MemoryMediaPool()
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register('memory', new MemoryStorageBackend(pool))
  const facility = new DomainFacility(ctx, { backend: 'memory', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  cleanups.push(async () => { await facility.closeAll() })
  const domain = await ctx.storageDomain.open(agentTeamDomainSpec)
  const table = domain.table('operations') as unknown as Table
  const ledger = new AgentTeamLedger(table as never)
  await ledger.initialize()
  await ledger.addMember({
    requestId: 'request:abandon-add-member' as AgentTeamOperation['requestId'], actor: human, workspaceId: alpha,
    handle: 'route-agent', description: 'Route admission probe', presetId: 'team-member', projectRefs: [],
    member: {
      memberId, workspaceId: alpha, handle: 'route-agent',
      description: 'Route admission probe', presetId: 'team-member', privateMemoryPath: '/tmp/route-member', state: 'enabled',
    }, sessionId: SessionId('session:protocol'),
  })
  const saved = await ledger.submitMemberModelTarget({
    requestId: 'request:abandon-target' as AgentTeamOperation['requestId'], actor: human, memberId,
    model: { provider: 'protocol', model: 'protocol-large' }, expectedTargetVersion: 0 as AgentTeamTargetVersion,
  })
  if (saved.value.kind !== 'accepted') throw new Error(`the target submission must be accepted, received '${saved.value.kind}'`)
  return { table, ledger }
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

describe('route admission abandonment', () => {
  it('resolves a prepared attempt and re-derives identically after a cold restart', async () => {
    const { table, ledger } = await openLedger()
    const attemptId = 'attempt:abandon-prepared'
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: attemptOf(attemptId, 'receipt:abandon-target' as AgentTeamReceiptRef),
      workspaceId: alpha, phase: 'first', sessionCutoffSeq: 4, turn: 1, step: 1, pendingMessageIds: ['message:abandon-1'],
    })
    const written = await ledger.recordRouteAdmissionAbandoned({ actor: host, attemptId, detail: ABANDON_DETAIL })
    expect(written.committed).toBe(true)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    expect(ledger.routeAttemptStates().get(attemptId)?.detail).toBe(ABANDON_DETAIL)
    // Nothing open is left for the pause reader: the attempt keeps its history, but no fold view reports a pause.
    expect([...ledger.routeAttemptStates().values()].some(view => view.status === 'paused')).toBe(false)
    const cold = new AgentTeamLedger(table as never)
    await cold.initialize()
    expect(cold.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    expect(cold.routeAttemptStates().get(attemptId)?.detail).toBe(ABANDON_DETAIL)
  })

  it('resolves a paused attempt, which is the shape a user actually abandons', async () => {
    const { ledger } = await openLedger()
    const attemptId = 'attempt:abandon-paused'
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: attemptOf(attemptId, 'receipt:abandon-target' as AgentTeamReceiptRef),
      workspaceId: alpha, phase: 'first', sessionCutoffSeq: 4, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: host, attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('paused')
    await ledger.recordRouteAdmissionAbandoned({ actor: host, attemptId, detail: ABANDON_DETAIL })
    const folded = ledger.routeAttemptStates().get(attemptId)
    expect(folded?.status).toBe('abandoned')
    // The pause's own structured stage survives as history, so a reader still sees which stage was abandoned.
    expect(folded?.stage).toBe('commit-unknown')
  })

  it('refuses an attempt whose outcome this ledger can already prove', async () => {
    const { ledger } = await openLedger()
    const attemptId = 'attempt:abandon-cancelled'
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: attemptOf(attemptId, 'receipt:abandon-target' as AgentTeamReceiptRef),
      workspaceId: alpha, phase: 'first', sessionCutoffSeq: 4, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionCancelled({ actor: host, attemptId, detail: 'the user cancelled this turn' })
    await expect(ledger.recordRouteAdmissionAbandoned({ actor: host, attemptId, detail: ABANDON_DETAIL }))
      .rejects.toThrow(/holds no outcome this ledger cannot already prove/)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('cancelled')
  })

  it('replays the same abandonment and collides on a differing one', async () => {
    const { ledger } = await openLedger()
    const attemptId = 'attempt:abandon-replay'
    await ledger.recordRouteAdmissionPrepared({
      actor: host, attempt: attemptOf(attemptId, 'receipt:abandon-target' as AgentTeamReceiptRef),
      workspaceId: alpha, phase: 'first', sessionCutoffSeq: 4, turn: 1, step: 1, pendingMessageIds: [],
    })
    const first = await ledger.recordRouteAdmissionAbandoned({ actor: host, attemptId, detail: ABANDON_DETAIL })
    const replay = await ledger.recordRouteAdmissionAbandoned({ actor: host, attemptId, detail: ABANDON_DETAIL })
    expect(replay.committed).toBe(false)
    expect(replay.value.operationId).toBe(first.value.operationId)
    await expect(ledger.recordRouteAdmissionAbandoned({ actor: host, attemptId, detail: 'a different reason' }))
      .rejects.toThrow()
    expect([...ledger.routeAttemptStates().values()].filter(view => view.attempt.attemptId === attemptId)).toHaveLength(1)
  })
})

/** An adapter whose `pinned` route names a window too small for the migration summary: the real gate stops before any effect. */
class PinnedRouteAdapter extends ScriptedAdapter {
  constructor() {
    super()
    this.resolveModelWindow = model => (model === 'pinned' ? 1_000 : 320_000)
  }
}

/** An adapter that declares a window and image input for every route, the way m05's journey does. */
class ImageCapableAdapter extends ScriptedAdapter {
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 }, inputModalities: ['text', 'image'] as const })
  }
}

/** A real lossless raster fixture, admitted by the real attachment writer at the member's own home. */
async function admittedImage(home: string): Promise<{ type: 'image'; attachment: never }> {
  const { Context } = await import('@deepseek-ai/cordis')
  const LocalAttachmentStore = (await import('@deepseek-ai/dsh-attachment-local')).default
  const ctx = new Context()
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgaPgPQhAKACX2Bf2gcp/LAAAAAElFTkSuQmCC', 'base64')
  const ref = await ctx.attachments.saveImage({ data, mediaType: 'image/png', name: 's12-one-pixel.png' })
  await ctx.fiber.dispose()
  return { type: 'image', attachment: ref } as never
}

/** The real gate: a paused Member, the composed recovery, and the two typed refusals around it. */
describe('fresh-session recovery over a paused address', () => {
  const boots: MemberBootResult[] = []
  afterEach(async () => { for (const boot of boots.splice(0)) await boot.dispose() })

  it('gives a paused address a fresh Session and abandons the attempt only after it exists', async () => {
    // The paused attempt is seeded through the same Host-authority writes the gate
    // itself performs (`recordRouteAdmissionPrepared` + `recordRouteAdmissionPaused`),
    // because a gate-produced pause is m05's own journey cell; what this cell measures
    // is the composition: pending input discarded, successor bound first, attempt
    // abandoned after it, and the pause diagnostic resolved only at the end.
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-member'), workspaceId: boot.workspaceId,
      handle: 'abandon-probe', description: 'Abandonment probe', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const host = agentTeamHostActor()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-journey'
    await ledger.recordRouteAdmissionPrepared({
      actor: host,
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({
      actor: host, attemptId, stage: 'commit-unknown', detail: 'prepared and never closed',
    })
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('paused')

    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(result.kind).toBe('restarted')
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    const after = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    expect(after.state).toBe('active')
    expect(after.generation).toBe(binding.generation + 1)
    expect(after.currentSessionId).not.toBe(binding.currentSessionId)
    // The abandoned pause no longer reports: the address reads its successor's own facts, not the retired generation's.
    const projection = boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId })
    expect(projection.application.kind).not.toBe('paused')
  })

  it('discards the old generation\'s real queued input from both queues, one canceled splice each, and the successor carries none of it', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-queue'), workspaceId: boot.workspaceId,
      handle: 'abandon-queue', description: 'Queued input', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, added.status.member))
    if (agent === undefined) throw new Error(JSON.stringify(added.status))
    // Two real ordinary user messages, one per queue: `followup` takes next-turn, `steer` takes next-step.
    const turnInput = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'queued turn work the user abandoned' }] })
    const stepInput = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'queued step work the user abandoned' }] })
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-queue'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [turnInput.id, stepInput.id],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // The paused session cannot start either, so both stand in their durable queues.
    agent.followup(turnInput)
    agent.steer(stepInput)
    await agent.whenIdle()
    const turnQueued = agent.inbox.nextTurn.filter(message => message.source.kind === 'user').map(message => message.id)
    const stepQueued = agent.inbox.nextStep.filter(message => message.source.kind === 'user').map(message => message.id)
    expect(turnQueued).toEqual([turnInput.id])
    expect(stepQueued).toEqual([stepInput.id])
    // The attempt's own identities are exactly the ones standing: the coverage assertion is a set relation, not a count.
    const owed = new Set(ledger.routeAttemptStates().get(attemptId)?.pendingMessageIds ?? [])
    expect([...owed].sort()).toEqual([turnInput.id, stepInput.id].sort())
    const splicesBefore = agent.session.snapshotEvents().filter(event => event.type === 'agent/inbox/spliced').length

    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-queue-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(result.kind).toBe('restarted')
    // Each queue left with its own logged canceled splice; both messages are named by the queues they stood in.
    const canceled = agent.session.snapshotEvents().filter(event => event.type === 'agent/inbox/spliced')
      .slice(splicesBefore)
      .filter(event => event.type === 'agent/inbox/spliced' && event.data.outcome === 'canceled')
    expect(canceled.map(event => event.type === 'agent/inbox/spliced' ? event.data.target : undefined).sort()).toEqual(['next-step', 'next-turn'])
    expect(canceled.every(event => event.type === 'agent/inbox/spliced' && (event.data.removedCount ?? 0) >= 1)).toBe(true)
    // Neither queue holds either message any more, and the successor never received them.
    const after = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const successor = boot.ctx.agents.get(after.currentSessionId)
    const successorIds = [...(successor?.inbox.nextTurn ?? []), ...(successor?.inbox.nextStep ?? [])].map(message => message.id)
    expect(successorIds).not.toContain(turnInput.id)
    expect(successorIds).not.toContain(stepInput.id)
    expect(agent.inbox.nextTurn.some(message => message.id === turnInput.id)).toBe(false)
    expect(agent.inbox.nextStep.some(message => message.id === stepInput.id)).toBe(false)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
  })

  it('keeps the pause and answers a typed refusal when the successor cannot be bound', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-window-a'), workspaceId: boot.workspaceId,
      handle: 'abandon-window-a', description: 'Window A', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-window-a'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // Fault injection at the transition's own write: the ledger refuses the binding swap.
    const ledgerAny = ledger as unknown as { replaceExecutionBinding: (...args: never[]) => Promise<never> }
    const original = ledgerAny.replaceExecutionBinding
    ledgerAny.replaceExecutionBinding = (async () => { throw new Error('injected: the successor could not be bound') }) as never
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-a-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    ledgerAny.replaceExecutionBinding = original
    expect(result).toEqual({ kind: 'rejected', reason: 'restart-refused' })
    // The pause stands exactly as it did: no abandonment was written, and the address is still blocked.
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('paused')
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)?.currentSessionId).toBe(binding.currentSessionId)
  })

  it('reports the address unresolved when the abandonment cannot be written, and the same request converges', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-window-b'), workspaceId: boot.workspaceId,
      handle: 'abandon-window-b', description: 'Window B', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-window-b'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // Fault injection at the abandonment's own write, after the successor is already bound.
    const ledgerAny = ledger as unknown as { recordRouteAdmissionAbandoned: (...args: never[]) => Promise<never> }
    const original = ledgerAny.recordRouteAdmissionAbandoned
    ledgerAny.recordRouteAdmissionAbandoned = (async () => { throw new Error('injected: the abandonment could not be written') }) as never
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-b-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    ledgerAny.recordRouteAdmissionAbandoned = original
    expect(first.kind).toBe('unresolved')
    // The successor is in place and the pause is still owed — and the address's own projection says so,
    // so a reader sees the block rather than a fresh Session that looks ready.
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)?.currentSessionId).not.toBe(binding.currentSessionId)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('paused')
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application).toMatchObject({ kind: 'paused' })
    // The same request converges once the write lands again, and only then does the pause stop reporting.
    const second = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-b-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(second).toMatchObject({ kind: 'restarted' })
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application.kind).not.toBe('paused')
  })

  it('reports the address unresolved when the transition fails after its Binding commit, and the same request converges', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-window-c'), workspaceId: boot.workspaceId,
      handle: 'abandon-window-c', description: 'Post-commit window', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-window-c'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // Fault injection at the post-commit half of the transition: the successor Binding is committed and the
    // old generation's retire then fails, so the Remote must not claim a clean refusal.
    const hostAny = boot.ctx.agentTeam as unknown as { retireMemberGeneration: (...args: never[]) => Promise<never> }
    const original = hostAny.retireMemberGeneration
    hostAny.retireMemberGeneration = (async () => { throw new Error('injected: the retire after the commit failed') }) as never
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-c-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    hostAny.retireMemberGeneration = original
    expect(first.kind).toBe('unresolved')
    // The successor Binding is committed, the pause is still owed, and the projection says so.
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)?.currentSessionId).not.toBe(binding.currentSessionId)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('paused')
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application).toMatchObject({ kind: 'paused' })
    // The same request converges into the resolution, and the convergence finishes the effects the
    // first attempt left half-done: the old generation is retired and the successor is live on its Binding.
    const second = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-c-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(second.kind).toBe('restarted')
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    const successorSession = ledger.executionBindingOf(memberId2, boot.workspaceId)!.currentSessionId
    expect(successorSession).not.toBe(binding.currentSessionId)
    expect(boot.ctx.agents.get(binding.currentSessionId)).toBeUndefined()
    const liveAfterRetire = (boot.ctx.agentTeam as unknown as { executionHandleFor: (key: unknown) => { agent: { id: string } } | undefined })
      .executionHandleFor({ memberId: memberId2, workspaceId: boot.workspaceId })
    expect(liveAfterRetire?.agent.id).toBe(successorSession)
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application.kind).not.toBe('paused')
  })

  it('completes the successor activation on the retry when the activation itself failed', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-window-d'), workspaceId: boot.workspaceId,
      handle: 'abandon-window-d', description: 'Activation window', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-window-d'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // Fault injection at the activation itself, after the successor Binding is committed.
    const hostD = boot.ctx.agentTeam as unknown as { activateMember: (...args: never[]) => Promise<never> }
    const originalActivate = hostD.activateMember
    hostD.activateMember = (async () => { throw new Error('injected: the successor could not be activated') }) as never
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-d-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    hostD.activateMember = originalActivate
    expect(first.kind).toBe('unresolved')
    // The address has a successor Binding and no live Session on it: the pause still reports, so nothing claims a recovery.
    const moved = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    expect(moved.currentSessionId).not.toBe(binding.currentSessionId)
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application).toMatchObject({ kind: 'paused' })
    const liveBefore = (boot.ctx.agentTeam as unknown as { executionHandleFor: (key: unknown) => unknown }).executionHandleFor({ memberId: memberId2, workspaceId: boot.workspaceId })
    expect(liveBefore).toBeUndefined()
    // The same request completes the activation, and only then resolves the attempt.
    const second = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-window-d-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(second.kind).toBe('restarted')
    const liveAfter = (boot.ctx.agentTeam as unknown as { executionHandleFor: (key: unknown) => { agent: { id: string } } | undefined })
      .executionHandleFor({ memberId: memberId2, workspaceId: boot.workspaceId })
    expect(liveAfter?.agent.id).toBe(moved.currentSessionId)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application.kind).not.toBe('paused')
  })

  it('answers a replay with the result its request already produced, and never merges two callers', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-identity'), workspaceId: boot.workspaceId,
      handle: 'abandon-identity', description: 'Request identity', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-identity'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    const requestId2 = requestId('abandon-identity-session')
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    expect(first.kind).toBe('restarted')
    // Nothing is waiting on this address, so the switch discards nothing; a count that moved here would be counting
    // the attempt's own history instead of what this reset really dropped.
    if (first.kind === 'restarted') expect(first.droppedInputCount).toBe(0)
    // The same request replays to the result it already produced — not to a refusal about a vanished attempt.
    const replay = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    expect(replay).toMatchObject({ kind: 'restarted' })
    if (first.kind === 'restarted' && replay.kind === 'restarted') expect(replay.receipt.operationId).toBe(first.receipt.operationId)
    // A different caller on the same address meets the address's own state, never the first caller's result.
    const other = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-identity-other'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(other).toEqual({ kind: 'rejected', reason: 'no-open-attempt' })
  })

  it('recovers an address the real gate itself paused, with the real summary refusal in the record', async () => {
    // m05's recipe verbatim: a real compaction with the real meter over a history that carries a real
    // image, so the gate — not a seeded write — refuses the summary and pauses the Member.
    const adapter = new ImageCapableAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, true, 'sqlite', { realMeter: true })
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-gate'), workspaceId: boot.workspaceId,
      handle: 'abandon-gate', description: 'Gate pause', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, added.status.member))
    if (agent === undefined) throw new Error(JSON.stringify(added.status))
    const { join } = await import('node:path')
    const image = await admittedImage(join(boot.root, 'dsh-home'))
    for (let n = 0; n < 4; n++) {
      adapter.enqueue(textResponse('seed accepted ' + n))
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Seed history ' + n + ' ' + 'e'.repeat(24_000) }, ...(n === 0 ? [image] : [])] }))
      await agent.whenIdle()
    }
    const saved = await boot.ctx.agentTeam.submitMemberModelTarget({
      requestId: requestId('abandon-gate-target'), memberId: memberId2, model: { provider: 'mock', model: 'pinned' }, expectedTargetVersion: 0 as never,
    })
    expect(saved.kind).toBe('accepted')
    adapter.enqueue(textResponse('unused summary'))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Now use the pinned route.' }] }))
    await agent.whenIdle()
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const gated = [...ledger.routeAttemptStates().values()].filter(view => view.status === 'paused')
    expect(gated, 'the gate must have paused this address on its own').toHaveLength(1)
    expect(gated[0]!.stage).toBe('summary-failed')
    const gatedAttemptId = gated[0]!.attempt.attemptId
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!

    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-gate-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(result.kind).toBe('restarted')
    expect(ledger.routeAttemptStates().get(gatedAttemptId)?.status).toBe('abandoned')
    const after = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    expect(after.generation).toBe(binding.generation + 1)
    expect(boot.ctx.agentTeam.memberModelTarget({ memberId: memberId2, workspaceId: boot.workspaceId }).application.kind).not.toBe('paused')
  })

  it('resets an address this Host holds no live Agent for, and reports the input that reset discards', async () => {
    // This Host has no live Agent for the address: the second boot opens the same durable ledger on its own,
    // so nothing in this process holds a generation for it. The attempt's `pendingMessageIds` are the
    // durable record the prepared operation wrote — seeded here, because a gate-produced pause's queue is
    // the L4-①/m05 shape, not this one. What this cell proves is exactly: no live Agent + the attempt
    // records pending ⇒ the reset happens, and the count it reports is written before the input leaves.
    const adapter = new ScriptedAdapter()
    const first = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(first)
    const added = await first.ctx.agentTeam.addMember({
      requestId: requestId('abandon-cold'), workspaceId: first.workspaceId,
      handle: 'abandon-cold', description: 'Cold address', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (first.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, first.workspaceId)!
    const attemptId = 'attempt:abandon-cold'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: first.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: ['message:cold-pending'],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // The first Host stays alive but this second one is a separate Host over the same durable ledger, with
    // no live Agent of its own for the address: the cold shape a restart leaves.
    const boot = await bootMemberHarness(adapter, 'jsonl', { root: first.root }, false, 'sqlite')
    boots.push(boot)
    const reopened = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    expect(reopened.routeAttemptStates().get(attemptId)?.status).toBe('paused')
    const held = reopened.executionBindingOf(memberId2, boot.workspaceId)!
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-cold-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    // The reset happens even though no cancel site exists to splice the queue message by message: the input is
    // discarded, and the result says how many. Refusing here was the older contract; it left this address (the shape
    // a restart leaves, and the shape the two broken Members have) with no way out at all.
    expect(result.kind).toBe('restarted')
    if (result.kind !== 'restarted') return
    expect(result.droppedInputCount).toBe(1)
    const after = reopened.executionBindingOf(memberId2, boot.workspaceId)!
    expect(after.generation).toBe(held.generation + 1)
    expect(after.currentSessionId).not.toBe(held.currentSessionId)
    expect(reopened.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
    // The number is not a value that lives only in this answer: the same message id still reads back from the durable
    // attempt record, so a second Host recomputes the same count instead of trusting what this call returned.
    expect(reopened.routeAttemptStates().get(attemptId)?.pendingMessageIds).toEqual(['message:cold-pending'])
    // The reset's own snapshot is durable too, and a Host that took no part in it reads the same one.
    expect(reopened.memberSessionResetOf(memberId2, boot.workspaceId)).toMatchObject({ droppedInputCount: 1, liveBefore: false })
    const third = await bootMemberHarness(adapter, 'jsonl', { root: first.root }, false, 'sqlite')
    boots.push(third)
    const reread = (third.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    expect(reread.memberSessionResetOf(memberId2, third.workspaceId)).toMatchObject({ droppedInputCount: 1, liveBefore: false })
  })

  it('counts what the live Session holds as well as what the attempt named, and a refresh reads the same number', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-live-n'), workspaceId: boot.workspaceId,
      handle: 'abandon-live-n', description: 'Live input', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-live-n'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: ['message:attempt-pending'],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // One more input the attempt never named: the user typed it into the live Session after the pause.
    const live = (boot.ctx.agentTeam as unknown as {
      executionHandleFor: (key: unknown) => { agent: { inbox: { append: (target: 'next-turn', message: unknown) => void } } } | undefined
    }).executionHandleFor({ memberId: memberId2, workspaceId: boot.workspaceId })!
    const typed = createUserMessage({ content: [{ type: 'text', text: 'typed after the pause' }], source: { kind: 'user' } })
    live.agent.inbox.append('next-turn', typed)
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-live-n-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(result.kind).toBe('restarted')
    if (result.kind !== 'restarted') return
    expect(result.droppedInputCount, 'the attempt id and the inbox message are two inputs, not one').toBe(2)
    // Durable, and read by a Host that took no part in the reset: the sentence survives a refresh with the same number.
    const reopened = await bootMemberHarness(adapter, 'jsonl', { root: boot.root }, false, 'sqlite')
    boots.push(reopened)
    const reread = (reopened.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    expect(reread.memberSessionResetOf(memberId2, reopened.workspaceId)).toMatchObject({ droppedInputCount: 2, liveBefore: true })
  })

  it('names the inputs it discards even when the switch then refuses, so no reset is a silent loss', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-refused-n'), workspaceId: boot.workspaceId,
      handle: 'abandon-refused-n', description: 'Refused switch', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-refused-n'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: ['message:attempt-pending'],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    const live = (boot.ctx.agentTeam as unknown as {
      executionHandleFor: (key: unknown) => { agent: { inbox: { append: (target: 'next-turn', message: unknown) => void } } } | undefined
    }).executionHandleFor({ memberId: memberId2, workspaceId: boot.workspaceId })!
    const typed = createUserMessage({ content: [{ type: 'text', text: 'typed before a refused switch' }], source: { kind: 'user' } })
    live.agent.inbox.append('next-turn', typed)
    const requestId2 = requestId('abandon-refused-n-session')
    const ledgerAny = ledger as unknown as { replaceExecutionBinding: (...args: never[]) => Promise<never> }
    const original = ledgerAny.replaceExecutionBinding
    ledgerAny.replaceExecutionBinding = (async () => { throw new Error('injected: the successor Binding could not be written') }) as never
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    ledgerAny.replaceExecutionBinding = original
    expect(result).toEqual({ kind: 'rejected', reason: 'restart-refused' })
    // The cancel runs before the switch, so the input is gone; the record naming it was written before the cancel.
    // Either half alone is a silent loss: the ids are on the medium and this address claims no reset happened.
    const written = ledger.sessionResetIntentOf(requestId2)
    expect(written, 'the reset wrote what it was about to discard before it discarded it').toBeDefined()
    expect([...(written?.droppedInputIds ?? [])].sort()).toEqual(['message:attempt-pending', typed.id].sort())
    // The clear proved the discard, so the reader is told: the number is owed even though no successor was bound.
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId))
      .toMatchObject({ droppedInputCount: 2, switched: false, liveBefore: true })
    // A second click with its own request id keeps the first attempt's count: a retry must not wash the ledger clean.
    const retried = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-refused-n-retry'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(retried.kind).toBe('restarted')
    if (retried.kind === 'restarted') expect(retried.droppedInputCount).toBe(0)
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId))
      .toMatchObject({ droppedInputCount: 2, switched: true })
  })

  it('settles the account when a switch really happens, so two independent resets never read each other\'s number', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-settle'), workspaceId: boot.workspaceId,
      handle: 'abandon-settle', description: 'Settlement', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const pauseOn = async (sessionId: SessionId, attemptId: string, pending: readonly string[]) => {
      await ledger.recordRouteAdmissionPrepared({
        actor: agentTeamHostActor(),
        attempt: {
          attemptId, memberId: memberId2, sessionId,
          targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
        },
        workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: pending,
      })
      await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    }
    const typeInto = (text: string) => {
      const live = (boot.ctx.agentTeam as unknown as {
        executionHandleFor: (key: unknown) => { agent: { inbox: { append: (target: 'next-turn', message: unknown) => void } } } | undefined
      }).executionHandleFor({ memberId: memberId2, workspaceId: boot.workspaceId })!
      live.agent.inbox.append('next-turn', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    }
    const first = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    await pauseOn(first.currentSessionId, 'attempt:settle-1', ['message:settle-a'])
    typeInto('typed in the first pause')
    // Click one refuses after the clear: two inputs are on this chain's account and nothing is settled.
    const ledgerAny = ledger as unknown as { replaceExecutionBinding: (...args: never[]) => Promise<never> }
    const original = ledgerAny.replaceExecutionBinding
    ledgerAny.replaceExecutionBinding = (async () => { throw new Error('injected: no successor yet') }) as never
    const refused = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('settle-1'), memberId: memberId2, workspaceId: boot.workspaceId })
    ledgerAny.replaceExecutionBinding = original
    expect(refused).toEqual({ kind: 'rejected', reason: 'restart-refused' })
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId)).toMatchObject({ droppedInputCount: 2, switched: false })
    // Click two succeeds: it closes the chain and carries the whole chain's count.
    const settled = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('settle-2'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(settled.kind).toBe('restarted')
    if (settled.kind !== 'restarted') return
    expect(settled.droppedInputCount).toBe(0)
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId)).toMatchObject({ droppedInputCount: 2, switched: true })
    // A second, independent reset on the successor: its row reads its own number, never the settled chain's.
    const successor = ledger.executionBindingOf(memberId2, boot.workspaceId)!.currentSessionId
    await pauseOn(successor, 'attempt:settle-2', ['message:settle-b'])
    const independent = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('settle-3'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(independent.kind).toBe('restarted')
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId)).toMatchObject({ droppedInputCount: 1, switched: true })
  })

  it('reports the switch unfinished when the record of an already-cleared queue cannot land, and the retry records it', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-record-gap'), workspaceId: boot.workspaceId,
      handle: 'abandon-record-gap', description: 'Record gap', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-record-gap'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: ['message:record-gap'],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // The completion record is the second write: the first (what the switch is about to drop) still lands.
    const ledgerAny = ledger as unknown as { recordMemberSessionResetIntent: (request: { dropped: boolean }) => Promise<unknown> }
    const original = ledgerAny.recordMemberSessionResetIntent
    let intents = 0
    ledgerAny.recordMemberSessionResetIntent = (async (request: { dropped: boolean }) => {
      intents += 1
      if (request.dropped) throw new Error('injected: the record of the cleared queue could not be written')
      return original.call(ledgerAny, request)
    }) as never
    const requestId2 = requestId('abandon-record-gap-session')
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    ledgerAny.recordMemberSessionResetIntent = original
    // Not a refusal: the input already left, so claiming "nothing happened" would be the lie the record exists to prevent.
    expect(result.kind).toBe('unresolved')
    expect(intents).toBe(2)
    expect(ledger.sessionResetIntentOf(requestId2)?.droppedInputIds).toEqual(['message:record-gap'])
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId)).toBeUndefined()
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)).toEqual(binding)
    // The same request re-enters, records what the first attempt cleared, and only then moves the address.
    const retry = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    expect(retry.kind).toBe('restarted')
    if (retry.kind === 'restarted') expect(retry.droppedInputCount).toBe(1)
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId))
      .toMatchObject({ droppedInputCount: 1, switched: true, liveBefore: true })
  })

  it('takes real work on the successor after the recovery: a new turn on the new Session, none on the retired one', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-dispatch'), workspaceId: boot.workspaceId,
      handle: 'abandon-dispatch', description: 'Dispatch evidence', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-dispatch'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-dispatch-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(result.kind).toBe('restarted')
    const successorSessionId = ledger.executionBindingOf(memberId2, boot.workspaceId)!.currentSessionId
    const successor = boot.ctx.agents.get(successorSessionId)
    expect(successor, 'the recovered address must hold a live Session to take work').toBeDefined()
    const retired = boot.ctx.agents.get(binding.currentSessionId)
    const retiredTurns = retired?.session.snapshotEvents().filter(event => event.type === 'turn/start').length ?? 0
    const requestsBefore = adapter.requests.length

    // Ordinary input dispatched after the recovery: the successor must actually run it.
    adapter.enqueue(textResponse('successor answer'))
    successor!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work after recovery' }] }))
    await successor!.whenIdle()
    expect(adapter.requests.length, 'the adapter must have received the request').toBeGreaterThan(requestsBefore)
    const successorTurns = successor!.session.snapshotEvents().filter(event => event.type === 'turn/start').length
    expect(successorTurns, 'the successor Session started a new turn').toBeGreaterThan(0)
    // The retired Session takes no turn of its own after the recovery.
    expect(retired?.session.snapshotEvents().filter(event => event.type === 'turn/start').length ?? 0).toBe(retiredTurns)
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('abandoned')
  })

  it('switches an address whose pause outlived its attempt, instead of answering nothing to save', async () => {
    // @pm 62271 §4 / @mi 62276 §一: a recorded pause with nothing open to abandon is still owed, not "nothing left to
    // save". The fold derives a pause only from a paused attempt (member-route-admission.ts:1984, and
    // openRouteAttemptOf counts that as open), so no durable write produces this shape yet; the cell seeds the Host's
    // own pause mirror to pin the contract B's reset branch must keep — the entry stays clickable and the click really
    // switches, rather than answering a refusal the screen contradicts.
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-orphan-pause'), workspaceId: boot.workspaceId,
      handle: 'abandon-orphan-pause', description: 'Pause without an attempt', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const host = boot.ctx.agentTeam as unknown as {
      diagnostics: { set: (key: { memberId: string; workspaceId: string }, slot: 'routePause', value: { class: string; detail: string }) => void }
      executionStatusFor: (memberId: string, workspaceId: string) => { readonly availability: string; readonly diagnostic?: { readonly class?: string }; readonly strategy?: string }
    }
    host.diagnostics.set({ memberId: memberId2, workspaceId: boot.workspaceId }, 'routePause', {
      class: 'route-admission-paused', detail: 'the pause outlived the attempt that produced it',
    })
    const before = host.executionStatusFor(memberId2, boot.workspaceId)
    expect(before.diagnostic?.class, 'the pause is on the record').toBe('route-admission-paused')
    expect([...ledger.routeAttemptStates().values()].filter(view => view.attempt.memberId === memberId2), 'and nothing is open to abandon at this address').toHaveLength(0)
    expect(before.strategy, 'a recorded pause owes a switch, not a retry').toBe('new-session')

    const result = await boot.ctx.agentTeam.abandonMemberSession({
      requestId: requestId('abandon-orphan-pause-session'), memberId: memberId2, workspaceId: boot.workspaceId,
    })
    // no-open-attempt here would answer the very button this row shows with "nothing left to save".
    expect(result.kind, 'the click must switch, not refuse').toBe('restarted')
    if (result.kind !== 'restarted') return
    const after = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    expect(after.generation).toBe(binding.generation + 1)
    expect(after.currentSessionId).not.toBe(binding.currentSessionId)
    // @mi 62276 §二: the pause wording and the entry leave in the same Host result — the row reads clean afterwards,
    // so a second click cannot stack another "switched" line on top of a screen that still says paused.
    const settled = host.executionStatusFor(memberId2, boot.workspaceId)
    expect(settled.diagnostic, 'the pause the switch settled is gone from the row').toBeUndefined()
    expect(settled.strategy, 'and so is the entry it justified').toBeUndefined()
    expect(settled.availability).toBe('active')
    // The successor is live and takes real work: a new turn on the new Session.
    const successor = boot.ctx.agents.get(after.currentSessionId)
    expect(successor, 'the recovered address must hold a live Session to take work').toBeDefined()
    adapter.enqueue(textResponse('successor after an orphan pause'))
    successor!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work after the switch' }] }))
    await successor!.whenIdle()
    expect(successor!.session.snapshotEvents().filter(event => event.type === 'turn/start').length, 'the successor started a new turn').toBeGreaterThan(0)
  })

  it('keeps the count a settled switch recorded, so a later click cannot settle it to zero', async () => {
    // @pm 62307 §一: what a second click from a stale screen could erase is not a sentence but the only number the row
    // has. A `running` refusal happens before any write, so the count the first switch proved must survive it.
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('reset-count-kept'), workspaceId: boot.workspaceId,
      handle: 'reset-count-kept', description: 'Count kept', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:count-kept'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1,
      pendingMessageIds: ['message:keep-1', 'message:keep-2'],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'two inputs waited here' })
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('reset-count-kept-1'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(first.kind).toBe('restarted')
    if (first.kind !== 'restarted') return
    expect(first.droppedInputCount).toBe(2)
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId), 'the switch settled on two dropped inputs').toMatchObject({ droppedInputCount: 2 })
    // A second click while the successor is busy: the refusal must not settle the same address onto a fresh, empty record.
    const successor = boot.ctx.agents.get(ledger.executionBindingOf(memberId2, boot.workspaceId)!.currentSessionId)
    successor!.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'work in flight' }] }))
    const again = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('reset-count-kept-2'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(again, 'a busy address refuses the switch').toEqual({ kind: 'rejected', reason: 'running' })
    expect(ledger.memberSessionResetOf(memberId2, boot.workspaceId), 'the count the row shows is still the one that was proven').toMatchObject({ droppedInputCount: 2 })
  })

  it('refuses a request id that names another committed operation, leaving the address untouched', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    // The add-member request commits an operation under this id: reusing it for a recovery is a caller violation.
    const foreign = requestId('abandon-foreign-op')
    const added = await boot.ctx.agentTeam.addMember({
      requestId: foreign, workspaceId: boot.workspaceId,
      handle: 'abandon-foreign', description: 'Foreign id', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    const attemptId = 'attempt:abandon-foreign'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId, stage: 'commit-unknown', detail: 'prepared and never closed' })
    await expect(boot.ctx.agentTeam.abandonMemberSession({ requestId: foreign, memberId: memberId2, workspaceId: boot.workspaceId }))
      .rejects.toThrow(/reused with a different operation or payload/)
    // The address is exactly as it was: no abandonment, no transition, the pause still owes.
    expect(ledger.routeAttemptStates().get(attemptId)?.status).toBe('paused')
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)).toEqual(binding)
  })

  it('replays to the original result when the address has paused again, and never resolves the newer pause', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-second-pause'), workspaceId: boot.workspaceId,
      handle: 'abandon-second', description: 'Second pause', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    // An earlier attempt on this Session already closed: the ordinary history a working Session carries.
    const closedAttempt = 'attempt:abandon-second-closed'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId: closedAttempt, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionCancelled({ actor: agentTeamHostActor(), attemptId: closedAttempt, detail: 'the user cancelled this turn' })
    const firstAttempt = 'attempt:abandon-second-1'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId: firstAttempt, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'same', sessionCutoffSeq: 9, turn: 2, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId: firstAttempt, stage: 'commit-unknown', detail: 'prepared and never closed' })
    const requestId2 = requestId('abandon-second-session')
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    expect(first.kind).toBe('restarted')
    if (first.kind !== 'restarted') return
    const successor = ledger.executionBindingOf(memberId2, boot.workspaceId)!.currentSessionId

    // The same address pauses again, on a fresh attempt bound to the successor Session.
    const secondAttempt = 'attempt:abandon-second-2'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId: secondAttempt, memberId: memberId2, sessionId: successor,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId: secondAttempt, stage: 'commit-unknown', detail: 'prepared and never closed again' })

    // A replay of the old request answers its own original result — it does not clear the newer pause.
    const replay = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId2, workspaceId: boot.workspaceId })
    expect(replay.kind).toBe('restarted')
    if (replay.kind === 'restarted') expect(replay.receipt.operationId).toBe(first.receipt.operationId)
    expect(ledger.routeAttemptStates().get(firstAttempt)?.status).toBe('abandoned')
    expect(ledger.routeAttemptStates().get(secondAttempt)?.status).toBe('paused')
    expect(ledger.routeAttemptStates().get(closedAttempt)?.status).toBe('cancelled')
  })

  it('converges a window-B retry when the old Session also holds a closed attempt before its pause', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-closed-first'), workspaceId: boot.workspaceId,
      handle: 'abandon-closed-first', description: 'Closed attempt first', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const binding = ledger.executionBindingOf(memberId2, boot.workspaceId)!
    // The ordinary shape of a working Session: an earlier attempt that already closed.
    const closedAttempt = 'attempt:abandon-closed-first-closed'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId: closedAttempt, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionCancelled({ actor: agentTeamHostActor(), attemptId: closedAttempt, detail: 'the user cancelled this turn' })
    // The pause the recovery resolves, on the same Session as the closed one.
    const openAttempt = 'attempt:abandon-closed-first-open'
    await ledger.recordRouteAdmissionPrepared({
      actor: agentTeamHostActor(),
      attempt: {
        attemptId: openAttempt, memberId: memberId2, sessionId: binding.currentSessionId,
        targetVersion: 0, intent: { provider: 'mock', model: 'pinned' }, route: { provider: 'mock', model: 'pinned' },
      },
      workspaceId: boot.workspaceId, phase: 'same', sessionCutoffSeq: 9, turn: 2, step: 1, pendingMessageIds: [],
    })
    await ledger.recordRouteAdmissionPaused({ actor: agentTeamHostActor(), attemptId: openAttempt, stage: 'commit-unknown', detail: 'prepared and never closed' })
    // Window B with the closed attempt present: the retry must still converge onto the open one.
    const ledgerAny = ledger as unknown as { recordRouteAdmissionAbandoned: (...args: never[]) => Promise<never> }
    const original = ledgerAny.recordRouteAdmissionAbandoned
    ledgerAny.recordRouteAdmissionAbandoned = (async () => { throw new Error('injected: the abandonment could not be written') }) as never
    const first = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-closed-first-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    ledgerAny.recordRouteAdmissionAbandoned = original
    expect(first.kind).toBe('unresolved')
    expect(ledger.routeAttemptStates().get(closedAttempt)?.status).toBe('cancelled')
    const second = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-closed-first-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(second.kind).toBe('restarted')
    expect(ledger.routeAttemptStates().get(openAttempt)?.status).toBe('abandoned')
    expect(ledger.routeAttemptStates().get(closedAttempt)?.status).toBe('cancelled')
  })

  it('answers a typed refusal for an address with nothing open to abandon', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-none'), workspaceId: boot.workspaceId,
      handle: 'abandon-none', description: 'No open attempt', presetId: 'team-member', projectRefs: [],
    })
    const result = await boot.ctx.agentTeam.abandonMemberSession({
      requestId: requestId('abandon-none-session'), memberId: added.status.member.memberId, workspaceId: boot.workspaceId,
    })
    expect(result).toEqual({ kind: 'rejected', reason: 'no-open-attempt' })
  })

  it('gives a discarded address a fresh Session, which is the one road out of a terminal binding', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-discarded'), workspaceId: boot.workspaceId,
      handle: 'abandon-discarded', description: 'Discarded address', presetId: 'team-member', projectRefs: [],
    })
    const memberId3 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const discardedAt = ledger.executionBindingOf(memberId3, boot.workspaceId)!
    const discarded = await boot.ctx.agentTeam.discardExecution({ requestId: requestId('abandon-discard'), memberId: memberId3, workspaceId: boot.workspaceId })
    expect(discarded.kind).toBe('discarded')
    const executionOf = (memberId: string) => (boot.ctx.agentTeam as unknown as {
      executionStatusFor: (memberId: unknown, workspaceId: unknown) => { readonly availability: string; readonly diagnostic?: { readonly class: string } }
    }).executionStatusFor(memberId, boot.workspaceId)
    expect(executionOf(memberId3).availability).toBe('discarded')
    const requestId2 = requestId('abandon-discarded-session')
    const result = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId2, memberId: memberId3, workspaceId: boot.workspaceId })
    expect(result.kind).toBe('restarted')
    if (result.kind !== 'restarted') return
    const after = ledger.executionBindingOf(memberId3, boot.workspaceId)!
    expect(after.state).toBe('active')
    expect(after.generation).toBe(discardedAt.generation + 1)
    expect(after.currentSessionId).not.toBe(discardedAt.currentSessionId)
    // Nothing was waiting on a terminal binding, so the switch discarded nothing, and it says so.
    expect(result.droppedInputCount).toBe(0)
    expect(ledger.memberSessionResetOf(memberId3, boot.workspaceId)).toMatchObject({ droppedInputCount: 0, liveBefore: false })
    // The address reads executable again, and a Host that took no part in the switch reads the same binding.
    expect(executionOf(memberId3).availability).toBe('active')
    const reopened = await bootMemberHarness(adapter, 'jsonl', { root: boot.root }, false, 'sqlite')
    boots.push(reopened)
    const reread = (reopened.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    expect(reread.executionBindingOf(memberId3, reopened.workspaceId)).toEqual(after)
  })

  it('switches a Session whose failure no retry heals, and leaves a resumable one alone', async () => {
    const adapter = new ScriptedAdapter()
    const boot = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(boot)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: requestId('abandon-unhealable'), workspaceId: boot.workspaceId,
      handle: 'abandon-unhealable', description: 'Unhealable Session', presetId: 'team-member', projectRefs: [],
    })
    const memberId2 = added.status.member.memberId
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const key = { memberId: memberId2, workspaceId: boot.workspaceId }
    const diagnostics = (boot.ctx.agentTeam as unknown as {
      diagnostics: { set: (key: unknown, slot: string, value: unknown) => void; clear: (key: unknown, slot: string) => boolean }
    }).diagnostics
    // A saved tool selection whose effect never converged: the retry reports the same failure, so the row's one
    // honest entry is a new Session. A runtime failure by contrast is healed in place, so this action must refuse.
    diagnostics.set(key, 'capabilityApply', { class: 'capability-apply', detail: 'optional tools did not converge' })
    const executionOf = (memberId: string) => (boot.ctx.agentTeam as unknown as {
      executionStatusFor: (memberId: unknown, workspaceId: unknown) => { readonly diagnostic?: { readonly class: string } }
    }).executionStatusFor(memberId, boot.workspaceId)
    expect(executionOf(memberId2).diagnostic).toMatchObject({ class: 'capability-apply' })
    const switched = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-unhealable-session'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(switched.kind).toBe('restarted')
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)!.generation).toBe(2)
    diagnostics.clear(key, 'capabilityApply')
    diagnostics.set(key, 'runtime', 'model failed')
    expect(executionOf(memberId2).diagnostic).toMatchObject({ class: 'runtime' })
    const resumable = await boot.ctx.agentTeam.abandonMemberSession({ requestId: requestId('abandon-resumable-runtime'), memberId: memberId2, workspaceId: boot.workspaceId })
    expect(resumable).toEqual({ kind: 'rejected', reason: 'no-open-attempt' })
    expect(ledger.executionBindingOf(memberId2, boot.workspaceId)!.generation).toBe(2)
  })
})
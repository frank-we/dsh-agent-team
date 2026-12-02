import { describe, expect, it } from 'vitest'
import { isDeepStrictEqual } from 'node:util'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'
import type { AgentTeamAgentMember, AgentTeamHostActor, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'

const host: AgentTeamHostActor = agentTeamHostActor()

const sessionOf = (value: string) => SessionId(value)

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const bindingOf = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId, workspaceId: WorkspaceId) => ledger.executionBindingOf(memberId, workspaceId)

const operationCount = (ledger: AgentTeamLedger) => ledger.status().operationCount

type Recorded = [string, AgentTeamOperation]

const recordsOf = (test: TeamHarness): Recorded[] => [...test.facility.get('agent_team')!.table('operations').entries()]
  .map(([key, operation]) => [key, operation as AgentTeamOperation] as Recorded)

const operationTable = (test: TeamHarness) => test.facility.get('agent_team')!.table('operations')

const recordOf = (test: TeamHarness, kind: AgentTeamOperation['kind']): Recorded => {
  const found = recordsOf(test).find(([, operation]) => operation.kind === kind)
  if (found === undefined) throw new Error(`the ${kind} record must be on the medium`)
  return found
}

const bindingKinds = (test: TeamHarness): string[] => recordsOf(test)
  .map(([, operation]) => operation.kind).filter(kind => kind.startsWith('team/member-binding-'))

/** The records one recycled commit must never produce: a legacy Session swap or a second Binding write. */
const substituteWrites = (test: TeamHarness): string[] => recordsOf(test)
  .map(([, operation]) => operation.kind)
  .filter(kind => kind === 'team/member-session-recycled' || kind === 'team/member-binding-replaced')

/** Size of every projection index a Binding recycle must never touch, except the recovery index it feeds. */
const otherFacts = (ledger: AgentTeamLedger) => {
  const { state } = ledger as unknown as { readonly state: {
    readonly claims: Map<string, unknown>
    readonly tasks: Map<string, unknown>
    readonly attention: Map<string, unknown>
    readonly directMarkers: Map<string, unknown>
    readonly activityMarkers: Map<string, unknown>
    readonly reminderMarkers: Map<string, unknown>
    readonly memberships: Map<string, unknown>
    readonly sessionTransitions: Map<string, unknown>
    readonly threads: Map<string, unknown>
  } }
  return {
    claims: state.claims.size, tasks: state.tasks.size, attention: state.attention.size,
    directMarkers: state.directMarkers.size, activityMarkers: state.activityMarkers.size,
    reminderMarkers: state.reminderMarkers.size, memberships: state.memberships.size,
    threads: state.threads.size,
  }
}

/** Members a recycle record must never invent or drop: the same Member, on the Session its Binding names. */
const memberSessionOf = (ledger: AgentTeamLedger) => [...(ledger as unknown as { readonly state: {
  readonly sessionTransitions: Map<string, { readonly previousSessionId: string }> } }).state.sessionTransitions.entries()]
  .map(([memberId, transition]) => [memberId, transition.previousSessionId] as const)

const createRequest = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId, workspaceId: WorkspaceId, sessionId: SessionId, id: string) => (
  ledger.createExecutionBinding({ requestId: requestId(id), actor: host, memberId, workspaceId, sessionId })
)

const offset = (value: number) => value as SessionLogOffset

describe('durable origin Binding recycle with input recovery', () => {
  it('records one recycle and reads the Binding, the runtime Member and the recovery step back from a new reader', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'recycle-create')
      const head = operationCount(ledger)
      const request = { requestId: requestId('recycle-once'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:successor'), inputFromSeq: offset(0) }

      const out = await ledger.recycleExecutionBinding(request)
      expect(out.committed).toBe(true)
      expect(out.value.binding).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:successor'), generation: 2, state: 'active' })
      expect(out.value.receipt.sequence).toBe(head + 1)

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha), 'a new reader reads the recycled Binding').toEqual(out.value.binding)
      expect(cold.runtimeMemberOf(member.memberId), 'the runtime Member projects the bound Session').toEqual({ ...member, sessionId: sessionOf('session:successor') })
      expect(cold.getMember(member.memberId), 'the recycle keeps every other Member field on the projection').toEqual({ ...member, sessionId: undefined })
      expect(Object.hasOwn(cold.getMember(member.memberId)!, 'sessionId'), 'and carries no Session field').toBe(false)
      expect(cold.storedSessionOf(member.memberId), 'the stored snapshot advances onto the successor').toBe(sessionOf('session:successor'))
      const transition = cold.executionTransitionOf(member.memberId, alpha)
      expect(transition, 'the recovery step names the retired Session, the target and the cutoff')
        .toEqual({ previousSessionId: sessionOf(`session:${member.memberId}`), targetSessionId: sessionOf('session:successor'), inputFromSeq: 0 })
      expect(cold.storedSessionOf(member.memberId), 'the stored Member and its Binding name one Session').toBe(transition!.targetSessionId)
      expect(cold.lastTransitionForMember(member.memberId), 'the legacy recovery reader is fed by the same record')
        .toEqual({ previousSessionId: sessionOf(`session:${member.memberId}`), targetSessionId: sessionOf('session:successor'), inputFromSeq: 0 })
      expect(cold.status().operationCount).toBe(head + 1)
      expect(bindingKinds(test)).toEqual(['team/member-binding-created', 'team/member-binding-recycled'])
      expect(substituteWrites(test), 'one recycle is one record: no legacy Session swap and no extra replacement stand in for it').toEqual([])
      cold.validate()

      const again = await ledger.recycleExecutionBinding(request)
      expect(again.committed).toBe(false)
      expect(again.value.receipt).toEqual(out.value.receipt)
      expect(operationCount(ledger)).toBe(head + 1)
    } finally { await cleanup(test) }
  })

  it('records a recycle with no cutoff and keeps that absence in the cold read', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'nocut-create')
      const out = await ledger.recycleExecutionBinding({ requestId: requestId('nocut-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:nocut-next') })
      expect(out.value.binding.generation).toBe(2)
      const [, record] = recordOf(test, 'team/member-binding-recycled')
      expect('inputFromSeq' in record.data, 'an absent cutoff stays absent on the medium').toBe(false)
      const cold = ledgerAtBoot(test)
      expect(cold.executionTransitionOf(member.memberId, alpha)).toEqual({ previousSessionId: sessionId, targetSessionId: sessionOf('session:nocut-next') })
      expect('inputFromSeq' in cold.executionTransitionOf(member.memberId, alpha)!).toBe(false)
    } finally { await cleanup(test) }
  })

  it('keeps an explicit zero and a positive cutoff through a cold read', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const zero = (await addLedgerMember(ledger, undefined)).member
      const positive = (await addLedgerMember(ledger, undefined)).member
      await createRequest(ledger, zero.memberId, alpha, ledger.durableMemberSessionOf(zero), 'cut-zero-create')
      await createRequest(ledger, positive.memberId, alpha, ledger.durableMemberSessionOf(positive), 'cut-pos-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('cut-zero'), actor: host, memberId: zero.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(zero), expectedGeneration: 1, sessionId: sessionOf('session:zero-next'), inputFromSeq: offset(0) })
      await ledger.recycleExecutionBinding({ requestId: requestId('cut-pos'), actor: host, memberId: positive.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(positive), expectedGeneration: 1, sessionId: sessionOf('session:pos-next'), inputFromSeq: offset(42) })
      const cold = ledgerAtBoot(test)
      expect(cold.executionTransitionOf(zero.memberId, alpha)?.inputFromSeq, 'a zero cutoff is a real boundary, not absent').toBe(0)
      expect(cold.executionTransitionOf(positive.memberId, alpha)?.inputFromSeq).toBe(42)
    } finally { await cleanup(test) }
  })

  it('recycles the origin Binding and leaves the other Workspace and the Member snapshot exact', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('two-ws-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      const betaSession = sessionOf('session:member-in-beta')
      await createRequest(ledger, member.memberId, alpha, sessionId, 'two-ws-bind-alpha')
      await createRequest(ledger, member.memberId, beta, betaSession, 'two-ws-bind-beta')
      const facts = otherFacts(ledger)
      const betaBefore = bindingOf(ledger, member.memberId, beta)

      await ledger.recycleExecutionBinding({ requestId: requestId('two-ws-recycle-alpha'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:alpha-successor'), inputFromSeq: offset(7) })

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:alpha-successor'), generation: 2, state: 'active' })
      expect(bindingOf(cold, member.memberId, beta), 'the other Workspace Binding is exact').toEqual(betaBefore)
      expect(cold.getMember(member.memberId), 'only the origin Session moves; every other Member field is preserved').toEqual({ ...member, sessionId: undefined })
      expect(Object.hasOwn(cold.getMember(member.memberId)!, 'sessionId'), 'and carries no Session field').toBe(false)
      expect(cold.storedSessionOf(member.memberId), 'the stored snapshot still names it').toBe(sessionOf('session:alpha-successor'))
      expect(cold.runtimeMemberOf(member.memberId)?.sessionId, 'the runtime Member follows the origin Binding only').toBe(sessionOf('session:alpha-successor'))
      expect(cold.workspacesOf(member.memberId)).toEqual([alpha, beta])
      expect(otherFacts(cold), 'Claims, Tasks, Threads, Attention and Inbox are untouched').toEqual(facts)
      expect(memberSessionOf(cold), 'the recovery index gains exactly this Member').toEqual([[member.memberId, sessionId]])
      expect(cold.previousSessionForMember(member.memberId), 'the lineage reader names the Session the successor replaces').toBe(sessionId)
      expect(cold.lastTransitionForMember(member.memberId), 'the legacy recovery reader is fed by the same record')
        .toEqual({ previousSessionId: sessionId, targetSessionId: sessionOf('session:alpha-successor'), inputFromSeq: 7 })
    } finally { await cleanup(test) }
  })

  it('reads no runtime Member when only a non-origin Binding exists', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('origin-only-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      await createRequest(ledger, member.memberId, beta, sessionOf('session:beta-only'), 'origin-only-bind-beta')
      expect(bindingOf(ledger, member.memberId, beta)).toBeDefined()
      expect(bindingOf(ledger, member.memberId, alpha), 'the origin Workspace has no Binding').toBeUndefined()
      expect(ledger.runtimeMemberOf(member.memberId), 'the runtime Member reads the origin Binding alone, so its absence answers nothing').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('refuses to recycle a non-origin Workspace even when a legal Binding exists there', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('nonorigin-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      const betaSession = sessionOf('session:nonorigin-beta')
      await createRequest(ledger, member.memberId, alpha, sessionId, 'nonorigin-bind-alpha')
      await createRequest(ledger, member.memberId, beta, betaSession, 'nonorigin-bind-beta')
      const betaBefore = bindingOf(ledger, member.memberId, beta)
      const head = operationCount(ledger)

      await expect(ledger.recycleExecutionBinding({ requestId: requestId('nonorigin-recycle-beta'), actor: host, memberId: member.memberId,
        workspaceId: beta, expectedSessionId: betaSession, expectedGeneration: 1, sessionId: sessionOf('session:beta-successor') }))
        .rejects.toThrow(/does not originate in Workspace/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, beta)).toEqual(betaBefore)

      // The same Member recycles its origin Workspace fine — the control that the guard is about origin, not the Member.
      const ok = await ledger.recycleExecutionBinding({ requestId: requestId('nonorigin-recycle-alpha'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:alpha-successor') })
      expect(ok.committed).toBe(true)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, beta)).toEqual(betaBefore)
    } finally { await cleanup(test) }
  })

  it('resolves a repeated recycle without rolling a later recycle back, and the recovery step follows the later one', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'rollback-create')
      const second = { requestId: requestId('rollback-recycle-2'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:gen2'), inputFromSeq: offset(1) }
      const secondOut = await ledger.recycleExecutionBinding(second)
      const third = { requestId: requestId('rollback-recycle-3'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionOf('session:gen2'), expectedGeneration: 2, sessionId: sessionOf('session:gen3'), inputFromSeq: offset(9) }
      const thirdOut = await ledger.recycleExecutionBinding(third)
      expect(thirdOut.value.binding.generation).toBe(3)
      const head = operationCount(ledger)

      const replay = await ledger.recycleExecutionBinding(second)
      expect(replay.committed).toBe(false)
      expect(replay.value.receipt).toEqual(secondOut.value.receipt)
      expect(replay.value.binding, 'the replayed result is the one that request produced').toEqual(secondOut.value.binding)
      expect(operationCount(ledger)).toBe(head)

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha), 'a replay never re-applies the older record').toEqual(thirdOut.value.binding)
      expect(cold.runtimeMemberOf(member.memberId)?.sessionId, 'the runtime Member reads the later recycle').toBe(sessionOf('session:gen3'))
      expect(cold.executionTransitionOf(member.memberId, alpha), 'the recovery step follows the later recycle, not the replayed older one')
        .toEqual({ previousSessionId: sessionOf('session:gen2'), targetSessionId: sessionOf('session:gen3'), inputFromSeq: 9 })
    } finally { await cleanup(test) }
  })

  it('drops the recycle cutoff once an ordinary replacement advances the Binding onto another Session', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'drop-replace-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('drop-replace-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:recycled'), inputFromSeq: offset(4) })
      expect(ledger.executionTransitionOf(member.memberId, alpha)).toBeDefined()
      await ledger.replaceExecutionBinding({ requestId: requestId('drop-replace-replace'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:recycled'), expectedGeneration: 2, sessionId: sessionOf('session:replaced') })
      const cold = ledgerAtBoot(test)
      expect(cold.executionTransitionOf(member.memberId, alpha), 'a later replacement retires the old cutoff').toBeUndefined()
      expect(cold.runtimeMemberOf(member.memberId)?.sessionId).toBe(sessionOf('session:replaced'))
    } finally { await cleanup(test) }
  })

  it('drops the recycle cutoff when a same-Session replacement advances the generation past it', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'gen-only-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('gen-only-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:gen-only-next'), inputFromSeq: offset(6) })
      // A same-Session replacement is legal and advances the generation, so the current
      // Session matches the recycle record's while the generation does not: comparing the
      // Session alone would keep handing out a boundary that belongs to generation 2.
      const moved = await ledger.replaceExecutionBinding({ requestId: requestId('gen-only-replace'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:gen-only-next'), expectedGeneration: 2, sessionId: sessionOf('session:gen-only-next') })
      expect(moved.value.binding.generation).toBe(3)
      expect(moved.value.binding.currentSessionId, 'the Session is the one the recycle recorded').toBe(sessionOf('session:gen-only-next'))
      const cold = ledgerAtBoot(test)
      expect(cold.executionBindingOf(member.memberId, alpha)?.generation).toBe(3)
      expect(cold.executionTransitionOf(member.memberId, alpha), 'the generation moved past the recorded one, so no cutoff applies').toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('drops the recycle cutoff once the Binding is retired', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'drop-retire-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('drop-retire-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:recycled'), inputFromSeq: offset(3) })
      await ledger.retireExecutionBinding({ requestId: requestId('drop-retire-retire'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:recycled'), expectedGeneration: 2 })
      const cold = ledgerAtBoot(test)
      expect(cold.executionTransitionOf(member.memberId, alpha), 'a retired Binding carries no live recovery step').toBeUndefined()
      expect(cold.runtimeMemberOf(member.memberId), 'a retired Binding still projects its Session for the compat read').toEqual({ ...member, sessionId: sessionOf('session:recycled') })
    } finally { await cleanup(test) }
  })

  it('collides on any changed request field under the same request id and leaves the head alone', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'collide-create')
      const request = { requestId: requestId('collide-recycle'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:collide-next'), inputFromSeq: offset(5) }
      const out = await ledger.recycleExecutionBinding(request)
      const head = operationCount(ledger)

      await expect(ledger.recycleExecutionBinding({ ...request, inputFromSeq: offset(6) }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      await expect(ledger.recycleExecutionBinding({ ...request, inputFromSeq: undefined }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      await expect(ledger.recycleExecutionBinding({ ...request, sessionId: sessionOf('session:collide-other') }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      await expect(ledger.recycleExecutionBinding({ ...request, expectedSessionId: sessionOf('session:elsewhere') }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      await expect(ledger.recycleExecutionBinding({ ...request, expectedGeneration: 2 }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(out.value.binding)
    } finally { await cleanup(test) }
  })

  it('keeps live and cold facts untouched when the put fails, then commits on the same request', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool)
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'put-fail-create')
      const before = bindingOf(ledger, member.memberId, alpha)
      const head = operationCount(ledger)

      const request = { requestId: requestId('put-fail-recycle'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:put-fail-next'), inputFromSeq: offset(8) }
      pool.injectedWriteFailuresRemaining = 1
      await expect(ledger.recycleExecutionBinding(request)).rejects.toThrow(/injected write failure/)
      expect(bindingOf(ledger, member.memberId, alpha), 'a refused put leaves the live Binding unchanged').toEqual(before)
      expect(ledger.runtimeMemberOf(member.memberId)?.sessionId, 'a refused put leaves the runtime Member on its old Session').toBe(sessionId)
      expect(ledger.executionTransitionOf(member.memberId, alpha), 'a refused put leaves no recovery step').toBeUndefined()
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha), 'a refused put leaves the cold Binding unchanged').toEqual(before)
      expect(ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha)).toBeUndefined()
      expect(operationCount(ledger)).toBe(head)

      const retried = await ledger.recycleExecutionBinding(request)
      expect(retried.committed).toBe(true)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(retried.value.binding)
      expect(ledgerAtBoot(test).executionTransitionOf(member.memberId, alpha)?.inputFromSeq).toBe(8)
    } finally { await cleanup(test) }
  })

  it('commits exactly one of two concurrent recycles of the same expected version', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'concurrent-create')
      const head = operationCount(ledger)
      const base = { actor: host, memberId: member.memberId, workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1 }
      const results = await Promise.allSettled([
        ledger.recycleExecutionBinding({ ...base, requestId: requestId('concurrent-a'), sessionId: sessionOf('session:a') }),
        ledger.recycleExecutionBinding({ ...base, requestId: requestId('concurrent-b'), sessionId: sessionOf('session:b') }),
      ])
      const fulfilled = results.filter((result): result is PromiseFulfilledResult<Awaited<ReturnType<AgentTeamLedger['recycleExecutionBinding']>>> => result.status === 'fulfilled')
      const rejected = results.filter(result => result.status === 'rejected')
      expect(fulfilled.length, 'exactly one concurrent recycle commits').toBe(1)
      expect(rejected.length).toBe(1)
      expect(fulfilled[0]!.value.committed).toBe(true)
      expect(operationCount(ledger)).toBe(head + 1)
      const winner = fulfilled[0]!.value.value.binding
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha), 'the cold read holds the winner exactly').toEqual(winner)
      expect(winner.generation).toBe(2)
    } finally { await cleanup(test) }
  })

  it('writes nothing when a recycle caller or its expected version is not admissible', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'guard-create')
      const before = bindingOf(ledger, member.memberId, alpha)
      const head = operationCount(ledger)
      const base = { actor: host, memberId: member.memberId, workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1 }

      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-not-host'), actor: agentTeamHumanActor() as unknown as AgentTeamHostActor, sessionId: sessionOf('session:g1') }))
        .rejects.toThrow(/requires Host authority/)
      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-unknown'), memberId: 'member:ghost' as AgentTeamMemberId, sessionId: sessionOf('session:g2') }))
        .rejects.toThrow(/unknown Agent Member/)
      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-same-session'), sessionId: sessionId }))
        .rejects.toThrow(/already runs Session/)
      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-stale-generation'), expectedGeneration: 2, sessionId: sessionOf('session:g3') }))
        .rejects.toThrow(/holds a different Binding/)
      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-stale-session'), expectedSessionId: sessionOf('session:elsewhere'), sessionId: sessionOf('session:g4') }))
        .rejects.toThrow(/holds a different Binding/)
      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-bad-cutoff'), sessionId: sessionOf('session:g5'), inputFromSeq: offset(-1) }))
        .rejects.toThrow(/non-negative input log offset/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)).toEqual(before)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(before)

      // Suspended Member: participation stays true, so this rejects on lifecycle state alone.
      await ledger.suspendMember({ requestId: requestId('guard-suspend'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(ledger.participatesIn(member.memberId, alpha), 'a suspended Member still participates').toBe(true)
      const headSuspended = operationCount(ledger)
      await expect(ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-suspended'), sessionId: sessionOf('session:g6') }))
        .rejects.toThrow(/cannot recycle a Binding: suspended/)
      expect(operationCount(ledger), 'the suspension record is the only one that moved the head').toBe(headSuspended)
      await ledger.resumeMember({ requestId: requestId('guard-resume'), actor: agentTeamHumanActor(), memberId: member.memberId })

      // A Member that left a non-origin Workspace is refused on origin, not on participation.
      await ledger.joinWorkspace({ requestId: requestId('guard-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      await createRequest(ledger, member.memberId, beta, sessionOf('session:guard-beta'), 'guard-bind-beta')
      await ledger.leaveWorkspace({ requestId: requestId('guard-leave-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      expect(ledger.participatesIn(member.memberId, beta)).toBe(false)
      const headLeft = operationCount(ledger)
      await expect(ledger.recycleExecutionBinding({ ...base, workspaceId: beta, expectedSessionId: sessionOf('session:guard-beta'), requestId: requestId('guard-left-beta'), sessionId: sessionOf('session:g7') }))
        .rejects.toThrow(/does not originate in Workspace/)
      expect(operationCount(ledger)).toBe(headLeft)

      // Valid control on the untouched origin Binding still commits.
      const ok = await ledger.recycleExecutionBinding({ ...base, requestId: requestId('guard-ok'), sessionId: sessionOf('session:g8') })
      expect(ok.committed).toBe(true)
    } finally { await cleanup(test) }
  })

  it('writes nothing when the target Binding is missing or retired', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const absent = (await addLedgerMember(ledger, undefined)).member
      const retiredMember = (await addLedgerMember(ledger, undefined)).member
      const head = operationCount(ledger)
      await expect(ledger.recycleExecutionBinding({ requestId: requestId('target-absent'), actor: host, memberId: absent.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(absent), expectedGeneration: 1, sessionId: sessionOf('session:absent-next') }))
        .rejects.toThrow(/has no Binding/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, absent.memberId, alpha)).toBeUndefined()

      await createRequest(ledger, retiredMember.memberId, alpha, ledger.durableMemberSessionOf(retiredMember), 'target-retire-create')
      await ledger.retireExecutionBinding({ requestId: requestId('target-retire'), actor: host, memberId: retiredMember.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(retiredMember), expectedGeneration: 1 })
      const retiredHead = operationCount(ledger)
      const retired = bindingOf(ledger, retiredMember.memberId, alpha)
      await expect(ledger.recycleExecutionBinding({ requestId: requestId('target-retired-recycle'), actor: host, memberId: retiredMember.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(retiredMember), expectedGeneration: 1, sessionId: sessionOf('session:revive-next') }))
        .rejects.toThrow(/cannot recycle a retired Binding/)
      expect(operationCount(ledger)).toBe(retiredHead)
      expect(bindingOf(ledgerAtBoot(test), retiredMember.memberId, alpha)).toEqual(retired)
    } finally { await cleanup(test) }
  })

  it('pins the recycle record through the real operation parser', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'parser-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('parser-recycle'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:parser-next'), inputFromSeq: offset(0) })
      const [, raw] = recordOf(test, 'team/member-binding-recycled')
      if (raw.kind !== 'team/member-binding-recycled') throw new Error('the recycle record must be on the medium')
      const recycled = raw

      expect(agentTeamOperationSchema.safeParse(recycled).success, 'the committed recycle record must parse').toBe(true)

      const withPatch = (patch: { readonly binding?: Record<string, unknown>; readonly data?: Record<string, unknown> }) => ({
        ...recycled,
        data: { ...recycled.data, ...patch.data, binding: { ...recycled.data.binding, ...patch.binding } },
      })
      const rejected: Array<{ readonly binding?: Record<string, unknown>; readonly data?: Record<string, unknown> }> = [
        { binding: { state: 'retired' } },
        { binding: { state: 'suspended' } },
        { binding: { generation: recycled.data.previousGeneration } },
        { binding: { generation: recycled.data.previousGeneration + 2 } },
        { binding: { generation: 1.5 } },
        { binding: { generation: 2 ** 53 } },
        { binding: { currentSessionId: '' } },
        { binding: { memberId: 'not-a-member' } },
        { binding: { currentSessionId: recycled.data.previousSessionId } },
        { data: { previousGeneration: recycled.data.previousGeneration - 1 } },
        { data: { previousGeneration: 2 ** 53 } },
        { data: { previousSessionId: '' } },
        { data: { inputFromSeq: -1 } },
        { data: { inputFromSeq: 1.5 } },
        { binding: { generation: 1 }, data: { previousGeneration: 0 } },
        { binding: { generation: 0 }, data: { previousGeneration: -1 } },
      ]
      for (const patch of rejected) {
        expect(agentTeamOperationSchema.safeParse(withPatch(patch)).success, `recycle must reject ${JSON.stringify(patch)}`).toBe(false)
      }

      expect(agentTeamOperationSchema.safeParse({ ...recycled, protocolField: 'uncovered' }).success, 'an unknown operation field must fail').toBe(false)
      expect(agentTeamOperationSchema.safeParse({ ...recycled, data: { ...recycled.data, protocolField: 'uncovered' } }).success, 'an unknown data field must fail').toBe(false)
    } finally { await cleanup(test) }
  })

  it('rejects a stored recycle the prior projection cannot justify', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const { member: other, sessionId: otherSessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('replay-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: other.memberId })
      await createRequest(ledger, other.memberId, alpha, ledger.durableMemberSessionOf(other), 'replay-other-alpha')
      await createRequest(ledger, other.memberId, beta, sessionOf('session:replay-other-beta'), 'replay-other-beta')
      await createRequest(ledger, member.memberId, alpha, sessionId, 'replay-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('replay-recycle'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:replay-next'), inputFromSeq: offset(2) })
      expect(() => ledgerAtBoot(test), 'the untouched history must replay').not.toThrow()

      const table = operationTable(test)
      const [recycleKey, recycleRaw] = recordOf(test, 'team/member-binding-recycled')
      if (recycleRaw.kind !== 'team/member-binding-recycled') throw new Error('the recycle record must be on the medium')

      await table.put(recycleKey, { ...recycleRaw, data: { ...recycleRaw.data, previousSessionId: sessionOf('session:foreign') } })
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding recycling/)

      await table.put(recycleKey, { ...recycleRaw, data: { ...recycleRaw.data, previousGeneration: 1, binding: { ...recycleRaw.data.binding, generation: 3 } } })
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding recycling/)

      await table.put(recycleKey, { ...recycleRaw, data: { ...recycleRaw.data,
        binding: { ...recycleRaw.data.binding, currentSessionId: recycleRaw.data.previousSessionId },
        member: { ...recycleRaw.data.member, sessionId: recycleRaw.data.previousSessionId } } })
      expect(() => ledgerAtBoot(test), 'a recycle cannot keep the Session it retires').toThrow(/invalid Member Binding recycling/)

      await table.put(recycleKey, { ...recycleRaw, actor: agentTeamHumanActor() })
      expect(() => ledgerAtBoot(test), 'a non-Host recycle record must not replay').toThrow(/invalid Member Binding recycling authority/)
      await table.put(recycleKey, recycleRaw)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()

      const append = async (fields: Record<string, unknown>, suffix: string): Promise<string> => {
        const last = recordsOf(test).map(([, operation]) => operation).sort((left, right) => left.sequence - right.sequence).at(-1)!
        const copy = { ...last, actor: host, ...fields, operationId: `operation:injected-${suffix}` as AgentTeamOperationId,
          requestId: requestId(`injected-${suffix}`), sequence: last.sequence + 1, previousOperationId: last.operationId } as unknown as AgentTeamOperation
        await table.put(copy.operationId, copy)
        return copy.operationId
      }
      const recycledShape = (previous: { readonly sessionId: SessionId; readonly generation: number }, binding: Record<string, unknown>, base: AgentTeamAgentMember, extra: Record<string, unknown> = {}) => ({
        kind: 'team/member-binding-recycled',
        data: {
          binding,
          member: { ...base, sessionId: binding.currentSessionId },
          previousSessionId: previous.sessionId, previousGeneration: previous.generation,
          ...extra,
        },
      })

      // parser-legal but the prior projection cannot justify: a suspended Member cannot have recycled.
      await ledger.suspendMember({ requestId: requestId('replay-suspend'), actor: agentTeamHumanActor(), memberId: other.memberId })
      const suspendedId = await append(recycledShape({ sessionId: otherSessionId, generation: 1 },
        { memberId: other.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:twin'), generation: 2, state: 'active' }, other), 'suspended')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === suspendedId)?.[1]).success, 'the forged recycle must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'a suspended Member cannot have recycled a Binding').toThrow(/invalid Member Binding recycling/)
      await table.delete(suspendedId)
      await ledger.resumeMember({ requestId: requestId('replay-resume'), actor: agentTeamHumanActor(), memberId: other.memberId })

      // parser-legal but the prior projection cannot justify: a non-origin Workspace recycle.
      const nonOriginId = await append(recycledShape({ sessionId: sessionOf('session:replay-other-beta'), generation: 1 },
        { memberId: other.memberId, workspaceId: beta, currentSessionId: sessionOf('session:beta-twin'), generation: 2, state: 'active' }, other), 'nonorigin')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === nonOriginId)?.[1]).success, 'the forged recycle must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'a non-origin Workspace recycle cannot replay').toThrow(/invalid Member Binding recycling/)
      await table.delete(nonOriginId)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()

      // Each injected record differs from the genuine one in exactly one field, so a red
      // names the guard it was meant to test rather than a neighbouring mismatch.
      const genuine = { sessionId: sessionOf('session:replay-next'), generation: 2 } as const
      // Records the parser itself rejects can only reach replay through the medium.
      const badStateId = await append(recycledShape(genuine,
        { memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:bad-state'), generation: 3, state: 'suspended' }, member), 'bad-state')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === badStateId)?.[1]).success, 'a non-active recycle is not parser-legal').toBe(false)
      expect(() => ledgerAtBoot(test), 'a recycle record whose result is not active must not replay').toThrow(/invalid Member Binding recycling/)
      await table.delete(badStateId)

      const badCutoffId = await append(recycledShape(genuine,
        { memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:bad-cutoff'), generation: 3, state: 'active' }, member,
        { inputFromSeq: -1 }), 'bad-cutoff')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === badCutoffId)?.[1]).success, 'a negative cutoff is not parser-legal').toBe(false)
      expect(() => ledgerAtBoot(test), 'a recycle record with a negative cutoff must not replay').toThrow(/invalid Member Binding recycling/)
      await table.delete(badCutoffId)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()

      // parser-legal but the prior Binding is no longer active: a retired Binding cannot be recycled again.
      await ledger.retireExecutionBinding({ requestId: requestId('replay-retire'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: genuine.sessionId, expectedGeneration: genuine.generation })
      const retiredPriorId = await append(recycledShape(genuine,
        { memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:retired-prior'), generation: 3, state: 'active' }, member), 'retired-prior')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === retiredPriorId)?.[1]).success, 'the forged recycle must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'a retired Binding cannot be the prior of a recycle').toThrow(/invalid Member Binding recycling/)
      await table.delete(retiredPriorId)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()
    } finally { await cleanup(test) }
  })

  it('rejects a recycle whose Member snapshot was rewritten on the medium', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'snapshot-create')
      await ledger.recycleExecutionBinding({ requestId: requestId('snapshot-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:snapshot-next'), inputFromSeq: offset(4) })
      expect(() => ledgerAtBoot(test), 'the untouched history must replay').not.toThrow()

      const table = operationTable(test)
      const [recycleKey, recycleRaw] = recordOf(test, 'team/member-binding-recycled')
      if (recycleRaw.kind !== 'team/member-binding-recycled') throw new Error('the recycle record must be on the medium')
      // The Binding and the previous facts stay exactly as committed, and every
      // forgery keeps `sessionId === binding.currentSessionId`, so the only
      // broken invariant is the field it names. The parser checks shape alone, so
      // a forged record reaches replay, and replay's same-source comparison is the
      // only guard that reads those fields. That this comparison is the sole
      // interceptor is not proven here — it is carried by an out-of-tree mutation
      // reading (delete the comparison in `ledger.ts` ⇒ all three forgeries replay
      // cleanly and the narrow suite stays green). This case asserts only that a
      // rewritten snapshot is refused; it does not self-prove the guard.
      const genuine = recycleRaw.data.member
      const forgeries = [
        { label: 'handle', patch: { handle: 'renamed-on-the-medium' } },
        { label: 'state', patch: { state: 'suspended' as const } },
        { label: 'capabilities', patch: { capabilities: { tools: { allow: ['forged-tool'] } } } },
      ]
      for (const forgery of forgeries) {
        const member = { ...genuine, ...forgery.patch }
        expect(Object.keys(forgery.patch), `the ${forgery.label} forgery moves exactly one field`).toHaveLength(1)
        expect(genuine.sessionId, `the ${forgery.label} forgery keeps the snapshot in step with its Binding`)
          .toBe(recycleRaw.data.binding.currentSessionId)
        // Moving one field is not enough: the forgery must also differ from what
        // the projection already holds, or the same-source comparison has nothing
        // to see and the case would pass without proving anything.
        expect(isDeepStrictEqual(member, genuine), `the ${forgery.label} forgery really differs from the stored snapshot`)
          .toBe(false)
        const forged = { ...recycleRaw, data: { ...recycleRaw.data, member } }
        expect(agentTeamOperationSchema.safeParse(forged).success,
          `the forged ${forgery.label} snapshot must stay parser-legal, so replay is what stops it`).toBe(true)
        await table.put(recycleKey, forged)
        expect(() => ledgerAtBoot(test), `a rewritten Member ${forgery.label} must not replay`)
          .toThrow(/invalid Member Binding recycling/)
      }
      await table.put(recycleKey, recycleRaw)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()
    } finally { await cleanup(test) }
  })

  it('keeps the change scope to the target Workspace and leaves other domains untouched', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('scope-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      await createRequest(ledger, member.memberId, alpha, sessionId, 'scope-bind-alpha')
      const facts = otherFacts(ledger)
      await ledger.recycleExecutionBinding({ requestId: requestId('scope-recycle'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:scope-next'), inputFromSeq: offset(1) })

      const [, record] = recordOf(test, 'team/member-binding-recycled')
      expect(ledger.changeScopesOf(record), 'a recycle moves the Member row, so every Workspace it participates in wakes; the Binding itself stays origin-owned')
        .toEqual([{ kind: 'workspace', workspaceId: alpha }, { kind: 'workspace', workspaceId: beta }])
      expect(Object.keys(record.data).sort(), 'no claims, inbox, or thread payload').toEqual(['binding', 'inputFromSeq', 'member', 'previousGeneration', 'previousSessionId'])
      expect(otherFacts(ledger), 'Claims, Tasks, Threads, Attention and Inbox are untouched').toEqual(facts)
      expect(ledger.getMember(member.memberId), 'the stored Member advances on the Session and keeps every other field').toEqual({ ...member, sessionId: undefined })
      expect(Object.hasOwn(ledger.getMember(member.memberId)!, 'sessionId'), 'and carries no Session field').toBe(false)
      expect(ledger.storedSessionOf(member.memberId), 'the stored snapshot advances onto the successor').toBe(sessionOf('session:scope-next'))
    } finally { await cleanup(test) }
  })

  it('opens an older ledger without a Binding and never backfills one', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(ledger.runtimeMemberOf(member.memberId), 'no Binding means no running Session, not the stored field').toBeUndefined()
      expect(ledger.executionTransitionOf(member.memberId, alpha)).toBeUndefined()
      expect(bindingKinds(test).length, 'no Binding record is invented on boot').toBe(0)
      const head = operationCount(ledger)
      await expect(ledger.recycleExecutionBinding({ requestId: requestId('backfill-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:backfill') }))
        .rejects.toThrow(/has no Binding/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('replays a recycle from a real SQLite file after the medium is closed and reopened', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-binding-recycle-'))
    const path = join(root, 'team.sqlite')
    const harnesses: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      harnesses.push(first)
      const ledger = ledgerAtBoot(first)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, sessionId, 'sqlite-create')
      const recycled = await ledger.recycleExecutionBinding({ requestId: requestId('sqlite-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:sqlite-next'), inputFromSeq: offset(11) })
      const kinds = bindingKinds(first)
      expect(kinds).toEqual(['team/member-binding-created', 'team/member-binding-recycled'])
      expect(substituteWrites(first), 'the recycle is not spelled as a legacy swap plus an extra replacement').toEqual([])
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      harnesses.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.executionBindingOf(member.memberId, alpha)).toEqual(recycled.value.binding)
      expect(replay.runtimeMemberOf(member.memberId)?.sessionId).toBe(sessionOf('session:sqlite-next'))
      expect(replay.executionTransitionOf(member.memberId, alpha), 'the cutoff survives the reopen').toEqual({ previousSessionId: sessionId, targetSessionId: sessionOf('session:sqlite-next'), inputFromSeq: 11 })
      expect(bindingKinds(second), 'the reopened medium holds exactly the two Binding records').toEqual(kinds)
      const replayed = await replay.recycleExecutionBinding({ requestId: requestId('sqlite-recycle'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionId, expectedGeneration: 1, sessionId: sessionOf('session:sqlite-next'), inputFromSeq: offset(11) })
      expect(replayed.committed).toBe(false)
      expect(replayed.value.receipt).toEqual(recycled.value.receipt)
      expect(replayed.value.binding).toEqual(recycled.value.binding)
      replay.validate()
      second.ctx.agentTeam.validateLedger()
    } finally {
      for (const test of harnesses) {
        try { await test.fiber.dispose(); await test.facility.closeAll(); await test.backend.close() } catch { /* already closed by the case */ }
      }
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})

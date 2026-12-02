import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'
import type { AgentTeamHostActor, AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'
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

/** Re-establish the sequence and previous-operation chain after a record is dropped. */
const renumber = async (test: TeamHarness, records: readonly Recorded[]): Promise<void> => {
  const table = operationTable(test)
  for (const [index, [key, operation]] of records.entries()) {
    await table.put(key, Object.freeze({ ...operation, sequence: index + 1, previousOperationId: index === 0 ? null : records[index - 1]![1].operationId }))
  }
}

/** Size of every projection index a Binding transition must never touch. */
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
    sessionTransitions: state.sessionTransitions.size, threads: state.threads.size,
  }
}

const createRequest = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId, workspaceId: WorkspaceId, sessionId: SessionId, id: string) => (
  ledger.createExecutionBinding({ requestId: requestId(id), actor: host, memberId, workspaceId, sessionId })
)

describe('durable Workspace Execution Binding replacement and retirement', () => {
  it('records one replacement and reads the same facts back from a new reader', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'replace-create')
      const head = operationCount(ledger)
      const request = { requestId: requestId('replace-once'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:replacement') }

      const out = await ledger.replaceExecutionBinding(request)
      expect(out.committed).toBe(true)
      expect(out.value.binding).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:replacement'), generation: 2, state: 'active' })
      expect(out.value.receipt.sequence).toBe(head + 1)

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)).toEqual(out.value.binding)
      expect(cold.status().operationCount).toBe(head + 1)
      cold.validate()
    } finally { await cleanup(test) }
  })

  it('advances the generation when a replacement keeps the same Session', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'same-session-create')
      const out = await ledger.replaceExecutionBinding({ requestId: requestId('same-session-replace'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionId })
      expect(out.value.binding.generation, 'a same-Session replacement is not a no-op').toBe(2)
      expect(out.value.binding.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(out.value.binding)
    } finally { await cleanup(test) }
  })

  it('retires one Binding while keeping its Member, Workspace, Session and generation', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'retire-create')
      const out = await ledger.retireExecutionBinding({ requestId: requestId('retire-once'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1 })
      expect(out.committed).toBe(true)
      expect(out.value.binding).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: ledger.durableMemberSessionOf(member), generation: 1, state: 'retired' })
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha), 'a retired Binding stays queryable').toEqual(out.value.binding)
    } finally { await cleanup(test) }
  })

  it('keeps the other Workspace of one Member untouched and leaves the Member snapshot alone', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('transitions-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      const betaSession = sessionOf('session:member-in-beta')
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'transitions-bind-alpha')
      await createRequest(ledger, member.memberId, beta, betaSession, 'transitions-bind-beta')
      const facts = otherFacts(ledger)

      await ledger.replaceExecutionBinding({ requestId: requestId('transitions-replace-alpha'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:alpha-next') })
      await ledger.retireExecutionBinding({ requestId: requestId('transitions-retire-beta'), actor: host, memberId: member.memberId,
        workspaceId: beta, expectedSessionId: betaSession, expectedGeneration: 1 })

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:alpha-next'), generation: 2, state: 'active' })
      expect(bindingOf(cold, member.memberId, beta)).toEqual({ memberId: member.memberId, workspaceId: beta, currentSessionId: betaSession, generation: 1, state: 'retired' })
      expect(cold.getMember(member.memberId), 'a Binding transition never rewrites the Member snapshot').toEqual(member)
      expect(cold.workspacesOf(member.memberId)).toEqual([alpha, beta])
      expect(otherFacts(cold)).toEqual(facts)
    } finally { await cleanup(test) }
  })

  it('resolves a repeated replacement without rolling a later transition back', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'rollback-create')
      const second = { requestId: requestId('rollback-replace-2'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:gen2') }
      const firstOut = await ledger.replaceExecutionBinding(second)
      const third = { requestId: requestId('rollback-replace-3'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionOf('session:gen2'), expectedGeneration: 2, sessionId: sessionOf('session:gen3') }
      const thirdOut = await ledger.replaceExecutionBinding(third)
      expect(thirdOut.value.binding.generation).toBe(3)
      const head = operationCount(ledger)

      const replay = await ledger.replaceExecutionBinding(second)
      expect(replay.committed).toBe(false)
      expect(replay.value.receipt).toEqual(firstOut.value.receipt)
      expect(replay.value.binding, 'the replayed result is the one that request produced').toEqual(firstOut.value.binding)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha), 'a replay never re-applies the older record').toEqual(thirdOut.value.binding)
    } finally { await cleanup(test) }
  })

  it('resolves a repeated retirement and refuses a second request id for the same Binding', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'retire-replay-create')
      const request = { requestId: requestId('retire-replay'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1 }
      const first = await ledger.retireExecutionBinding(request)
      const head = operationCount(ledger)

      const replay = await ledger.retireExecutionBinding(request)
      expect(replay.committed).toBe(false)
      expect(replay.value.receipt).toEqual(first.value.receipt)
      expect(operationCount(ledger)).toBe(head)

      await expect(ledger.retireExecutionBinding({ ...request, requestId: requestId('retire-again') }))
        .rejects.toThrow(/cannot retire a retired Binding/)
      await expect(ledger.retireExecutionBinding({ ...request, expectedGeneration: 2 }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      await expect(ledger.retireExecutionBinding({ ...request, expectedSessionId: sessionOf('session:elsewhere') }))
        .rejects.toThrow(/was reused with a different operation or payload/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)?.state).toBe('retired')
    } finally { await cleanup(test) }
  })

  it('collides when a replacement request id is reused with any changed field', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'collide-create')
      const request = { requestId: requestId('collide-replace'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:collide') }
      await ledger.replaceExecutionBinding(request)
      const head = operationCount(ledger)
      const collision = /was reused with a different operation or payload/

      await expect(ledger.replaceExecutionBinding({ ...request, sessionId: sessionOf('session:collide-other') })).rejects.toThrow(collision)
      await expect(ledger.replaceExecutionBinding({ ...request, expectedGeneration: 2 })).rejects.toThrow(collision)
      await expect(ledger.replaceExecutionBinding({ ...request, expectedSessionId: sessionOf('session:collide') })).rejects.toThrow(collision)
      await expect(ledger.retireExecutionBinding({ requestId: request.requestId, actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:collide'), expectedGeneration: 2 })).rejects.toThrow(collision)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)?.currentSessionId).toBe(sessionOf('session:collide'))
    } finally { await cleanup(test) }
  })

  it('leaves both readers and the head untouched when the medium refuses either transition', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool)
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'put-fail-create')
      const before = bindingOf(ledger, member.memberId, alpha)
      const head = operationCount(ledger)

      const replace = { requestId: requestId('put-fail-replace'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:put-fail') }
      pool.injectedWriteFailuresRemaining = 1
      await expect(ledger.replaceExecutionBinding(replace)).rejects.toThrow(/injected write failure/)
      expect(bindingOf(ledger, member.memberId, alpha), 'a refused put leaves the live Binding unchanged').toEqual(before)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha), 'a refused put leaves the cold Binding unchanged').toEqual(before)
      expect(operationCount(ledger)).toBe(head)

      const retried = await ledger.replaceExecutionBinding(replace)
      expect(retried.committed).toBe(true)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(retried.value.binding)

      const afterReplace = bindingOf(ledger, member.memberId, alpha)
      const headAfterReplace = operationCount(ledger)
      const retire = { requestId: requestId('put-fail-retire'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionOf('session:put-fail'), expectedGeneration: 2 }
      pool.injectedWriteFailuresRemaining = 1
      await expect(ledger.retireExecutionBinding(retire)).rejects.toThrow(/injected write failure/)
      expect(bindingOf(ledger, member.memberId, alpha), 'a refused put leaves the live Binding unchanged').toEqual(afterReplace)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha), 'a refused put leaves the cold Binding unchanged').toEqual(afterReplace)
      expect(operationCount(ledger)).toBe(headAfterReplace)

      const retired = await ledger.retireExecutionBinding(retire)
      expect(retired.committed).toBe(true)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(retired.value.binding)
    } finally { await cleanup(test) }
  })

  it('commits exactly one of two concurrent replacements of the same expected version', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'race-create')
      const head = operationCount(ledger)
      const base = { actor: host, memberId: member.memberId, workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1 }
      const settled = await Promise.allSettled([
        ledger.replaceExecutionBinding({ ...base, requestId: requestId('race-replace-a'), sessionId: sessionOf('session:race-a') }),
        ledger.replaceExecutionBinding({ ...base, requestId: requestId('race-replace-b'), sessionId: sessionOf('session:race-b') }),
      ])
      expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(settled.filter(result => result.status === 'rejected')).toHaveLength(1)
      expect(operationCount(ledger)).toBe(head + 1)
      const winner = settled.find(result => result.status === 'fulfilled')
      const cold = bindingOf(ledgerAtBoot(test), member.memberId, alpha)
      expect(cold?.generation).toBe(2)
      expect(cold?.currentSessionId).toBe(winner?.status === 'fulfilled' ? winner.value.value.binding.currentSessionId : undefined)
    } finally { await cleanup(test) }
  })

  it('writes nothing when a replacement caller or its expected version is not admissible', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'guard-create')
      const before = bindingOf(ledger, member.memberId, alpha)
      const head = operationCount(ledger)
      const base = { actor: host, memberId: member.memberId, workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:guarded') }

      await expect(ledger.replaceExecutionBinding({ ...base, requestId: requestId('guard-not-host'), actor: agentTeamHumanActor() as unknown as AgentTeamHostActor }))
        .rejects.toThrow(/requires Host authority/)
      await expect(ledger.replaceExecutionBinding({ ...base, requestId: requestId('guard-unknown'), memberId: 'member:ghost' as AgentTeamMemberId }))
        .rejects.toThrow(/unknown Agent Member/)
      await expect(ledger.replaceExecutionBinding({ ...base, requestId: requestId('guard-unjoined'), workspaceId: beta }))
        .rejects.toThrow(/does not participate in Workspace/)
      await expect(ledger.replaceExecutionBinding({ ...base, requestId: requestId('guard-stale-generation'), expectedGeneration: 2 }))
        .rejects.toThrow(/holds a different Binding/)
      await expect(ledger.replaceExecutionBinding({ ...base, requestId: requestId('guard-stale-session'), expectedSessionId: sessionOf('session:stale') }))
        .rejects.toThrow(/holds a different Binding/)

      await ledger.suspendMember({ requestId: requestId('guard-suspend'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(ledger.participatesIn(member.memberId, alpha), 'suspension keeps the participation relation').toBe(true)
      const suspendedHead = operationCount(ledger)
      const suspendedBefore = bindingOf(ledger, member.memberId, alpha)
      await expect(ledger.replaceExecutionBinding({ ...base, requestId: requestId('guard-suspended') }))
        .rejects.toThrow(/cannot replace a Binding: suspended/)
      expect(operationCount(ledger)).toBe(suspendedHead)
      expect(bindingOf(ledger, member.memberId, alpha)).toEqual(suspendedBefore)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(suspendedBefore)
      expect(before).toEqual(suspendedBefore)
      expect(head).toBeLessThan(suspendedHead)
    } finally { await cleanup(test) }
  })

  it('writes nothing when a replacement targets a retired or absent Binding', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool, [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const first = await addLedgerMember(ledger, undefined)
      const second = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      await expect(ledger.replaceExecutionBinding({ requestId: requestId('absent-replace'), actor: host, memberId: first.member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(first.member), expectedGeneration: 1, sessionId: sessionOf('session:absent') }))
        .rejects.toThrow(/has no Binding/)
      await expect(ledger.retireExecutionBinding({ requestId: requestId('absent-retire'), actor: host, memberId: second.member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(second.member), expectedGeneration: 1 }))
        .rejects.toThrow(/has no Binding/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, first.member.memberId, alpha)).toBeUndefined()

      await createRequest(ledger, first.member.memberId, alpha, ledger.durableMemberSessionOf(first.member), 'retired-create')
      await ledger.retireExecutionBinding({ requestId: requestId('retired-retire'), actor: host, memberId: first.member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(first.member), expectedGeneration: 1 })
      const retiredHead = operationCount(ledger)
      const retired = bindingOf(ledger, first.member.memberId, alpha)
      await expect(ledger.replaceExecutionBinding({ requestId: requestId('revive'), actor: host, memberId: first.member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(first.member), expectedGeneration: 1, sessionId: sessionOf('session:revive') }))
        .rejects.toThrow(/cannot replace a retired Binding/)
      await expect(createRequest(ledger, first.member.memberId, alpha, ledger.durableMemberSessionOf(first.member), 'retired-recreate'))
        .rejects.toThrow(/already has a Binding/)
      expect(operationCount(ledger)).toBe(retiredHead)
      expect(bindingOf(ledgerAtBoot(test), first.member.memberId, alpha)).toEqual(retired)
    } finally { await cleanup(test) }
  })

  it('retires the Bindings of a suspended Member and of one that left the Workspace', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('cleanup-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      const betaSession = sessionOf('session:cleanup-beta')
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'cleanup-bind-alpha')
      await createRequest(ledger, member.memberId, beta, betaSession, 'cleanup-bind-beta')

      await ledger.suspendMember({ requestId: requestId('cleanup-suspend'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(ledger.participatesIn(member.memberId, beta)).toBe(true)
      const suspended = await ledger.retireExecutionBinding({ requestId: requestId('cleanup-retire-suspended'), actor: host,
        memberId: member.memberId, workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1 })
      expect(suspended.committed).toBe(true)
      expect(suspended.value.binding.state).toBe('retired')

      await ledger.resumeMember({ requestId: requestId('cleanup-resume'), actor: agentTeamHumanActor(), memberId: member.memberId })
      await ledger.leaveWorkspace({ requestId: requestId('cleanup-leave-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      expect(ledger.participatesIn(member.memberId, beta), 'the Member no longer participates').toBe(false)
      const departed = await ledger.retireExecutionBinding({ requestId: requestId('cleanup-retire-departed'), actor: host,
        memberId: member.memberId, workspaceId: beta, expectedSessionId: betaSession, expectedGeneration: 1 })
      expect(departed.committed).toBe(true)
      expect(departed.value.binding).toEqual({ memberId: member.memberId, workspaceId: beta, currentSessionId: betaSession, generation: 1, state: 'retired' })

      const archivedMember = (await addLedgerMember(ledger, undefined)).member
      await createRequest(ledger, archivedMember.memberId, alpha, ledger.durableMemberSessionOf(archivedMember), 'cleanup-bind-archived')
      await ledger.archiveMember({ requestId: requestId('cleanup-archive'), actor: agentTeamHumanActor(), memberId: archivedMember.memberId })
      expect(ledger.getMember(archivedMember.memberId)?.state).toBe('archived')
      const archived = await ledger.retireExecutionBinding({ requestId: requestId('cleanup-retire-archived'), actor: host,
        memberId: archivedMember.memberId, workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(archivedMember), expectedGeneration: 1 })
      expect(archived.committed).toBe(true)
      expect(archived.value.binding).toEqual({ memberId: archivedMember.memberId, workspaceId: alpha, currentSessionId: ledger.durableMemberSessionOf(archivedMember), generation: 1, state: 'retired' })

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)?.state).toBe('retired')
      expect(bindingOf(cold, member.memberId, beta)?.state).toBe('retired')
      expect(bindingOf(cold, archivedMember.memberId, alpha)).toEqual(archived.value.binding)
      cold.validate()
    } finally { await cleanup(test) }
  })

  it('writes nothing when a retirement caller or its expected version is not admissible', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'retire-guard-create')
      const before = bindingOf(ledger, member.memberId, alpha)
      const head = operationCount(ledger)
      const base = { actor: host, memberId: member.memberId, workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1 }

      await expect(ledger.retireExecutionBinding({ ...base, requestId: requestId('retire-guard-not-host'), actor: agentTeamHumanActor() as unknown as AgentTeamHostActor }))
        .rejects.toThrow(/requires Host authority/)
      await expect(ledger.retireExecutionBinding({ ...base, requestId: requestId('retire-guard-unknown'), memberId: 'member:ghost' as AgentTeamMemberId }))
        .rejects.toThrow(/unknown Agent Member/)
      await expect(ledger.retireExecutionBinding({ ...base, requestId: requestId('retire-guard-stale'), expectedGeneration: 2 }))
        .rejects.toThrow(/holds a different Binding/)
      await expect(ledger.retireExecutionBinding({ ...base, requestId: requestId('retire-guard-stale-session'), expectedSessionId: sessionOf('session:elsewhere') }))
        .rejects.toThrow(/holds a different Binding/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)).toEqual(before)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(before)
    } finally { await cleanup(test) }
  })

  it('pins both transition records through the real operation parser', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'parser-create')
      await ledger.replaceExecutionBinding({ requestId: requestId('parser-replace'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:parser-next') })
      await ledger.retireExecutionBinding({ requestId: requestId('parser-retire'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionOf('session:parser-next'), expectedGeneration: 2 })

      const [, replacedRaw] = recordOf(test, 'team/member-binding-replaced')
      if (replacedRaw.kind !== 'team/member-binding-replaced') throw new Error('the replacement record must be on the medium')
      const replaced = replacedRaw
      const [, retiredRaw] = recordOf(test, 'team/member-binding-retired')
      if (retiredRaw.kind !== 'team/member-binding-retired') throw new Error('the retirement record must be on the medium')
      const retired = retiredRaw

      expect(agentTeamOperationSchema.safeParse(replaced).success, 'the committed replacement record must parse').toBe(true)
      expect(agentTeamOperationSchema.safeParse(retired).success, 'the committed retirement record must parse').toBe(true)

      const withReplacement = (patch: { readonly binding?: Record<string, unknown>; readonly data?: Record<string, unknown> }) => ({
        ...replaced,
        data: { ...replaced.data, ...patch.data, binding: { ...replaced.data.binding, ...patch.binding } },
      })
      const rejectedReplacements: Array<{ readonly binding?: Record<string, unknown>; readonly data?: Record<string, unknown> }> = [
        { binding: { state: 'retired' } },
        { binding: { state: 'suspended' } },
        { binding: { generation: replaced.data.previousGeneration } },
        { binding: { generation: replaced.data.previousGeneration + 2 } },
        { binding: { generation: 1.5 } },
        { binding: { generation: 2 ** 53 } },
        { binding: { currentSessionId: '' } },
        { binding: { memberId: 'not-a-member' } },
        { binding: { memberGeneration: 2 } },
        { data: { previousGeneration: replaced.data.previousGeneration - 1 } },
        { data: { previousGeneration: 2 ** 53 } },
        { data: { previousSessionId: '' } },
        { data: { previousState: 'active' } },
        { binding: { generation: 1 }, data: { previousGeneration: 0 } },
        { binding: { generation: 0 }, data: { previousGeneration: -1 } },
      ]
      for (const patch of rejectedReplacements) {
        expect(agentTeamOperationSchema.safeParse(withReplacement(patch)).success, `replacement must reject ${JSON.stringify(patch)}`).toBe(false)
      }

      const withRetirement = (patch: { readonly binding?: Record<string, unknown>; readonly data?: Record<string, unknown> }) => ({
        ...retired,
        data: { ...retired.data, ...patch.data, binding: { ...retired.data.binding, ...patch.binding } },
      })
      const rejectedRetirements: Array<{ readonly binding?: Record<string, unknown>; readonly data?: Record<string, unknown> }> = [
        { binding: { state: 'active' } },
        { binding: { state: 'suspended' } },
        { binding: { generation: retired.data.binding.generation + 1 } },
        { binding: { generation: 2 ** 53 } },
        { binding: { currentSessionId: 'session:parser-elsewhere' } },
        { binding: { memberId: 'not-a-member' } },
        { binding: { memberState: 'retired' } },
        { data: { previousGeneration: retired.data.previousGeneration + 1 } },
        { data: { previousSessionId: 'session:parser-elsewhere' } },
        { data: { previousState: 'active' } },
        { binding: { generation: 0 }, data: { previousGeneration: 0 } },
        { binding: { generation: -1 }, data: { previousGeneration: -1 } },
      ]
      for (const patch of rejectedRetirements) {
        expect(agentTeamOperationSchema.safeParse(withRetirement(patch)).success, `retirement must reject ${JSON.stringify(patch)}`).toBe(false)
      }

      expect(agentTeamOperationSchema.safeParse({ ...replaced, protocolField: 'uncovered' }).success, 'an unknown operation field must fail').toBe(false)
      expect(agentTeamOperationSchema.safeParse({ ...replaced, data: { ...replaced.data, protocolField: 'uncovered' } }).success, 'an unknown data field must fail').toBe(false)
      expect(agentTeamOperationSchema.safeParse({ ...retired, data: { ...retired.data, protocolField: 'uncovered' } }).success, 'an unknown data field must fail').toBe(false)
    } finally { await cleanup(test) }
  })

  it('rejects a stored transition the prior projection cannot justify', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const { member: other, sessionId: otherSessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('replay-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: other.memberId })
      await createRequest(ledger, other.memberId, alpha, ledger.durableMemberSessionOf(other), 'replay-other-alpha')
      await createRequest(ledger, other.memberId, beta, sessionOf('session:replay-other-beta'), 'replay-other-beta')
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'replay-create')
      await ledger.replaceExecutionBinding({ requestId: requestId('replay-replace'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:replay-next') })
      await ledger.retireExecutionBinding({ requestId: requestId('replay-retire'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionOf('session:replay-next'), expectedGeneration: 2 })
      expect(() => ledgerAtBoot(test), 'the untouched history must replay').not.toThrow()

      const table = operationTable(test)
      const [replaceKey, replaceRaw] = recordOf(test, 'team/member-binding-replaced')
      if (replaceRaw.kind !== 'team/member-binding-replaced') throw new Error('the replacement record must be on the medium')

      await table.put(replaceKey, { ...replaceRaw, data: { ...replaceRaw.data, previousSessionId: sessionOf('session:foreign') } })
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding replacement/)

      await table.put(replaceKey, { ...replaceRaw, data: { ...replaceRaw.data, previousGeneration: 1, binding: { ...replaceRaw.data.binding, generation: 3 } } })
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding replacement/)

      await table.put(replaceKey, { ...replaceRaw, data: { ...replaceRaw.data, binding: { ...replaceRaw.data.binding, state: 'active', generation: 2 } } })
      expect(() => ledgerAtBoot(test), 'restoring the record must replay again').not.toThrow()

      const [retireKey, retireRaw] = recordOf(test, 'team/member-binding-retired')
      if (retireRaw.kind !== 'team/member-binding-retired') throw new Error('the retirement record must be on the medium')
      await table.put(retireKey, { ...retireRaw, data: { ...retireRaw.data, previousSessionId: sessionOf('session:foreign') } })
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding retirement/)
      await table.put(retireKey, retireRaw)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()

      await table.put(replaceKey, { ...replaceRaw, actor: agentTeamHumanActor() })
      expect(() => ledgerAtBoot(test), 'a non-Host transition record must not replay').toThrow(/invalid Member Binding replacement authority/)
      // Only replay can refuse these: the parser never sees an injected record
      // on boot, so a medium that holds a record the schema would reject still
      // has to be refused by the prior-projection guard.
      await table.put(replaceKey, { ...replaceRaw, actor: agentTeamHumanActor() })
      expect(() => ledgerAtBoot(test), 'a non-Host transition record must not replay').toThrow(/invalid Member Binding replacement authority/)
      await table.put(replaceKey, replaceRaw)

      await table.put(retireKey, { ...retireRaw, data: { ...retireRaw.data, binding: { ...retireRaw.data.binding, currentSessionId: sessionOf('session:moved') } } })
      expect(() => ledgerAtBoot(test), 'a retirement cannot move the Session it retires').toThrow(/invalid Member Binding retirement/)
      await table.put(retireKey, retireRaw)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()

      const append = async (fields: Record<string, unknown>, suffix: string): Promise<string> => {
        const last = recordsOf(test).map(([, operation]) => operation).sort((left, right) => left.sequence - right.sequence).at(-1)!
        const copy = { ...last, actor: host, ...fields, operationId: `operation:injected-${suffix}` as AgentTeamOperationId,
          requestId: requestId(`injected-${suffix}`), sequence: last.sequence + 1, previousOperationId: last.operationId } as unknown as AgentTeamOperation
        await table.put(copy.operationId, copy)
        return copy.operationId
      }
      const appended = (previous: { readonly sessionId: SessionId; readonly generation: number }, binding: Record<string, unknown>) => ({
        kind: 'team/member-binding-replaced', data: { binding, previousSessionId: previous.sessionId, previousGeneration: previous.generation },
      })

      await ledger.suspendMember({ requestId: requestId('replay-suspend'), actor: agentTeamHumanActor(), memberId: other.memberId })
      const suspendedId = await append(appended({ sessionId: otherSessionId, generation: 1 },
        { memberId: other.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:twin'), generation: 2, state: 'active' }), 'suspended')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === suspendedId)?.[1]).success, 'the forged replacement must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'a suspended Member cannot have replaced a Binding').toThrow(/invalid Member Binding replacement/)
      await table.delete(suspendedId)

      await ledger.resumeMember({ requestId: requestId('replay-resume'), actor: agentTeamHumanActor(), memberId: other.memberId })
      await ledger.leaveWorkspace({ requestId: requestId('replay-leave'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: other.memberId })
      const departedId = await append(appended({ sessionId: sessionOf('session:replay-other-beta'), generation: 1 },
        { memberId: other.memberId, workspaceId: beta, currentSessionId: sessionOf('session:twin-beta'), generation: 2, state: 'active' }), 'departed')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === departedId)?.[1]).success, 'the forged replacement must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'a Member that left the Workspace cannot have replaced its Binding').toThrow(/invalid Member Binding replacement/)
      await table.delete(departedId)

      const activePrior = { sessionId: otherSessionId, generation: 1 }
      const stateId = await append(appended(activePrior,
        { memberId: other.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:twin'), generation: 2, state: 'suspended' }), 'state')
      expect(() => ledgerAtBoot(test), 'a replacement can only produce an active Binding').toThrow(/invalid Member Binding replacement/)
      await table.delete(stateId)

      const retiredPrior = { sessionId: sessionOf('session:replay-next'), generation: 2 }
      const reviveId = await append(appended(retiredPrior,
        { memberId: member.memberId, workspaceId: alpha, currentSessionId: sessionOf('session:revived'), generation: 3, state: 'active' }), 'revive')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === reviveId)?.[1]).success, 'the forged replacement must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'a retired Binding cannot be replaced').toThrow(/invalid Member Binding replacement/)
      await table.delete(reviveId)

      const twiceId = await append({ kind: 'team/member-binding-retired',
        data: { binding: { memberId: member.memberId, workspaceId: alpha, currentSessionId: retiredPrior.sessionId, generation: 2, state: 'retired' },
          previousSessionId: retiredPrior.sessionId, previousGeneration: 2 } }, 'twice')
      expect(agentTeamOperationSchema.safeParse(recordsOf(test).find(([key]) => key === twiceId)?.[1]).success, 'the forged retirement must be parser-legal').toBe(true)
      expect(() => ledgerAtBoot(test), 'an already retired Binding cannot retire again').toThrow(/invalid Member Binding retirement/)
      await table.delete(twiceId)
      expect(() => ledgerAtBoot(test), 'the repaired history must replay').not.toThrow()

      const withoutCreation = recordsOf(test).filter(([, operation]) => operation.kind !== 'team/member-binding-created')
      await table.delete(recordOf(test, 'team/member-binding-created')[0])
      await renumber(test, withoutCreation)
      expect(() => ledgerAtBoot(test), 'a transition without a prior Binding must not replay').toThrow(/invalid Member Binding replacement/)
    } finally { await cleanup(test) }
  })

  it('derives only the target Workspace scope and records no other domain effect', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('scope-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'scope-bind-alpha')
      const facts = otherFacts(ledger)
      await ledger.replaceExecutionBinding({ requestId: requestId('scope-replace'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:scope-next') })
      await ledger.retireExecutionBinding({ requestId: requestId('scope-retire'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: sessionOf('session:scope-next'), expectedGeneration: 2 })

      for (const kind of ['team/member-binding-replaced', 'team/member-binding-retired'] as const) {
        const [, record] = recordOf(test, kind)
        expect(ledger.changeScopesOf(record), `${kind}: only the target Workspace wakes`).toEqual([{ kind: 'workspace', workspaceId: alpha }])
        expect(Object.keys(record.data).sort(), `${kind}: no claims, inbox, or thread payload`).toEqual(['binding', 'previousGeneration', 'previousSessionId'])
      }
      expect(otherFacts(ledger), 'Claims, Tasks, Threads, Attention and Inbox are untouched').toEqual(facts)
      expect(ledger.getMember(member.memberId)).toEqual(member)
    } finally { await cleanup(test) }
  })

  it('opens an older ledger without a Binding and never backfills one', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(recordsOf(test).filter(([, operation]) => operation.kind.startsWith('team/member-binding-')).length, 'no Binding record is invented on boot').toBe(0)
      const head = operationCount(ledger)
      await expect(ledger.replaceExecutionBinding({ requestId: requestId('backfill-replace'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:backfill') }))
        .rejects.toThrow(/has no Binding/)
      expect(operationCount(ledger)).toBe(head)
      expect(ledgerAtBoot(test).executionBindingOf(member.memberId, alpha)).toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('replays both transitions from a real SQLite file after the medium is closed and reopened', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-binding-transitions-'))
    const path = join(root, 'team.sqlite')
    const harnesses: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      harnesses.push(first)
      const ledger = ledgerAtBoot(first)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await createRequest(ledger, member.memberId, alpha, ledger.durableMemberSessionOf(member), 'sqlite-create')
      const replaced = await ledger.replaceExecutionBinding({ requestId: requestId('sqlite-replace'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:sqlite-next') })
      const retired = await ledger.retireExecutionBinding({ requestId: requestId('sqlite-retire'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:sqlite-next'), expectedGeneration: 2 })
      const bindingKinds = recordsOf(first).filter(([, operation]) => operation.kind.startsWith('team/member-binding-')).map(([, operation]) => operation.kind)
      expect(bindingKinds).toEqual(['team/member-binding-created', 'team/member-binding-replaced', 'team/member-binding-retired'])
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      harnesses.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.executionBindingOf(member.memberId, alpha)).toEqual(retired.value.binding)
      const reopened = recordsOf(second).filter(([, operation]) => operation.kind.startsWith('team/member-binding-'))
      expect(reopened.map(([, operation]) => operation.kind), 'the reopened medium holds exactly the three Binding records').toEqual(bindingKinds)
      const replayedReplace = await replay.replaceExecutionBinding({ requestId: requestId('sqlite-replace'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: sessionOf('session:sqlite-next') })
      expect(replayedReplace.committed).toBe(false)
      expect(replayedReplace.value.receipt).toEqual(replaced.value.receipt)
      expect(replayedReplace.value.binding).toEqual(replaced.value.binding)
      const replayedRetire = await replay.retireExecutionBinding({ requestId: requestId('sqlite-retire'), actor: host, memberId: member.memberId,
        workspaceId: alpha, expectedSessionId: sessionOf('session:sqlite-next'), expectedGeneration: 2 })
      expect(replayedRetire.committed).toBe(false)
      expect(replayedRetire.value.receipt).toEqual(retired.value.receipt)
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

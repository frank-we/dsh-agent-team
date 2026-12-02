import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { agentTeamOperationSchema } from '../src/spec.ts'
import type { AgentTeamHostActor } from '../src/types.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import type { AgentTeamOperation, AgentTeamOperationId } from '../src/types.ts'

const host: AgentTeamHostActor = { kind: 'host', handle: 'agent-team' }

const sessionOf = (value: string) => SessionId(value)

const cleanup = async (test: { fiber: { dispose(): Promise<void> }; facility: { closeAll(): Promise<void> } }) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const bindingOf = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId, workspaceId: WorkspaceId) => ledger.executionBindingOf(memberId, workspaceId)

const operationCount = (ledger: AgentTeamLedger) => ledger.status().operationCount

describe('durable Workspace Execution Binding creation and cold read', () => {
  it('records the first Binding and reads the same facts back from a new reader', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const request = { requestId: requestId('bind-member'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId }
      const out = await ledger.createExecutionBinding(request)
      expect(out.committed).toBe(true)
      expect(out.value.binding).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: ledger.durableMemberSessionOf(member), generation: 1, state: 'active' })
      const receipt = out.value.receipt

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)).toEqual(out.value.binding)
      expect(cold.status().operationCount).toBe(operationCount(ledger))
      expect(receipt.sequence).toBe(operationCount(ledger))
      cold.validate()
    } finally { await cleanup(test) }
  })

  it('resolves an identical retry and refuses a changed payload under the same request id', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const request = { requestId: requestId('bind-replay'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId }
      const first = await ledger.createExecutionBinding(request)
      const head = operationCount(ledger)

      const replay = await ledger.createExecutionBinding(request)
      expect(replay.committed).toBe(false)
      expect(replay.value.receipt).toEqual(first.value.receipt)
      expect(operationCount(ledger)).toBe(head)

      await expect(ledger.createExecutionBinding({ ...request, sessionId: sessionOf('session:different') })).rejects.toThrow(/was reused with a different operation or payload/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)?.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
    } finally { await cleanup(test) }
  })

  it('refuses a second request id for one Member and Workspace', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.createExecutionBinding({ requestId: requestId('bind-once'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      const head = operationCount(ledger)
      await expect(ledger.createExecutionBinding({ requestId: requestId('bind-again'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionOf('session:other') }))
        .rejects.toThrow(/already has a Binding/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)?.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
    } finally { await cleanup(test) }
  })

  it('keeps the two Workspaces of one Member independent', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      const betaSession = sessionOf('session:member-in-beta')
      await ledger.createExecutionBinding({ requestId: requestId('bind-alpha'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      await ledger.createExecutionBinding({ requestId: requestId('bind-beta'), actor: host, memberId: member.memberId, workspaceId: beta, sessionId: betaSession })

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)?.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
      expect(bindingOf(cold, member.memberId, beta)?.currentSessionId).toBe(betaSession)
      expect(cold.workspacesOf(member.memberId)).toEqual([alpha, beta])
    } finally { await cleanup(test) }
  })

  it('leaves no half Binding in either reader when the medium refuses the put', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool, [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      pool.injectedWriteFailuresRemaining = 1
      await expect(ledger.createExecutionBinding({ requestId: requestId('bind-fail'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId }))
        .rejects.toThrow(/injected write failure/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toBeUndefined()

      const retried = await ledger.createExecutionBinding({ requestId: requestId('bind-fail'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      expect(retried.committed).toBe(true)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)?.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
    } finally { await cleanup(test) }
  })

  it('writes nothing for a caller that is not the Host, an unknown Member, or an unjoined Workspace', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      await expect(ledger.createExecutionBinding({ requestId: requestId('not-host'), actor: agentTeamHumanActor() as unknown as AgentTeamHostActor, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId }))
        .rejects.toThrow(/requires Host authority/)
      await expect(ledger.createExecutionBinding({ requestId: requestId('ghost'), actor: host, memberId: 'member:ghost' as AgentTeamMemberId, workspaceId: alpha, sessionId: sessionId }))
        .rejects.toThrow(/unknown Agent Member/)
      await expect(ledger.createExecutionBinding({ requestId: requestId('unjoined'), actor: host, memberId: member.memberId, workspaceId: beta, sessionId: sessionId }))
        .rejects.toThrow(/does not participate in Workspace/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(bindingOf(ledger, member.memberId, beta)).toBeUndefined()
    } finally { await cleanup(test) }
  })

  it('writes nothing for a suspended Member that still participates in the Workspace', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.suspendMember({ requestId: requestId('suspend'), actor: agentTeamHumanActor(), memberId: member.memberId })
      const suspended = ledger.status()
      expect(ledger.participatesIn(member.memberId, alpha), 'suspension keeps the participation relation').toBe(true)
      const head = operationCount(ledger)
      await expect(ledger.createExecutionBinding({ requestId: requestId('suspended-bind'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId }))
        .rejects.toThrow(/cannot bind a Session/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toBeUndefined()
      expect(ledger.status()).toEqual(suspended)
    } finally { await cleanup(test) }
  })

  it('commits once when two request ids race for the same key', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      const settled = await Promise.allSettled([
        ledger.createExecutionBinding({ requestId: requestId('race-a'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionOf('session:race-a') }),
        ledger.createExecutionBinding({ requestId: requestId('race-b'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionOf('session:race-b') }),
      ])
      expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1)
      expect(settled.filter(result => result.status === 'rejected')).toHaveLength(1)
      expect(operationCount(ledger)).toBe(head + 1)
      const winner = bindingOf(ledgerAtBoot(test), member.memberId, alpha)
      expect([sessionOf('session:race-a'), sessionOf('session:race-b')]).toContain(winner?.currentSessionId)
    } finally { await cleanup(test) }
  })

  it('pins the creation record through the real operation parser: generation 1, state active, no unknown fields', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.createExecutionBinding({ requestId: requestId('bind-contract'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      const record = [...test.facility.get('agent_team')!.table('operations').entries()]
        .map(([, operation]) => operation as AgentTeamOperation)
        .find(operation => operation.kind === 'team/member-binding-created')
      if (record === undefined || record.kind !== 'team/member-binding-created') throw new Error('the Binding record must be on the medium')
      expect(agentTeamOperationSchema.safeParse(record).success, 'the committed creation record must parse').toBe(true)

      const withBinding = (patch: Record<string, unknown>) => ({ ...record, data: { binding: { ...record.data.binding, ...patch } } })
      const rejected = [
        { generation: 2 },
        { generation: 0 },
        { generation: 1.5 },
        { state: 'suspended' },
        { state: 'retired' },
        { generationTwin: 1 },
        { memberId: 'not-a-member' },
      ]
      for (const patch of rejected) {
        expect(agentTeamOperationSchema.safeParse(withBinding(patch)).success, `creation must reject ${JSON.stringify(patch)}`).toBe(false)
      }
      const withExtra = { ...record, data: { ...record.data, binding: { ...record.data.binding, unexpected: true } } }
      expect(agentTeamOperationSchema.safeParse(withExtra).success, 'creation must reject an unknown Binding field').toBe(false)
      const withTopLevel = { ...record, unexpected: true }
      expect(agentTeamOperationSchema.safeParse(withTopLevel).success, 'creation must reject an unknown operation field').toBe(false)
    } finally { await cleanup(test) }
  })

  it('rejects a stored Binding the projection cannot hold: illegal state, duplicate key, no participation', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.createExecutionBinding({ requestId: requestId('bind-stored'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      const table = test.facility.get('agent_team')!.table('operations')
      const stored = [...table.entries()].map(([id, operation]) => [id, operation as AgentTeamOperation] as const)
      type BindingOperation = Extract<AgentTeamOperation, { kind: 'team/member-binding-created' }>
      const bindingOp = stored.find(([, operation]) => operation.kind === 'team/member-binding-created')
      if (bindingOp === undefined || bindingOp[1].kind !== 'team/member-binding-created') throw new Error('the Binding record must be on the medium')
      const bindingId = bindingOp[0]
      const binding = bindingOp[1] as BindingOperation
      const tampered = (data: BindingOperation['data']): BindingOperation => ({ ...binding, data })

      await table.put(bindingId, tampered({ binding: { ...binding.data.binding, generation: 2 } }))
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding creation/)

      await table.put(bindingId, tampered({ binding: { ...binding.data.binding, state: 'suspended' } }))
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding creation/)

      await table.put(bindingId, tampered({ binding: { ...binding.data.binding, workspaceId: beta } }))
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding creation/)

      await table.put(bindingId, binding)
      const last = [...table.entries()].map(([, operation]) => operation as AgentTeamOperation).sort((left, right) => left.sequence - right.sequence).at(-1)
      if (last === undefined) throw new Error('the ledger must hold a last record')
      const twin: BindingOperation = {
        ...binding, operationId: 'operation:binding-twin' as AgentTeamOperationId, requestId: requestId('bind-twin'),
        sequence: last.sequence + 1, previousOperationId: last.operationId,
      }
      await table.put(twin.operationId, twin)
      expect(() => ledgerAtBoot(test)).toThrow(/invalid Member Binding creation/)
      await table.delete(twin.operationId)
      expect(() => ledgerAtBoot(test)).not.toThrow()
    } finally { await cleanup(test) }
  })

  it('replays the Binding from a real SQLite file after the medium is closed and reopened', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-binding-'))
    const path = join(root, 'team.sqlite')
    const harnesses: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      harnesses.push(first)
      const ledger = ledgerAtBoot(first)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const created = await ledger.createExecutionBinding({ requestId: requestId('bind-sqlite'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      const binding = created.value.binding
      const receipt = created.value.receipt
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      harnesses.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.executionBindingOf(member.memberId, alpha)).toEqual(binding)
      const reopenedHead = replay.status().operationCount
      expect(reopenedHead).toBeGreaterThanOrEqual(receipt.sequence)
      const again = await replay.createExecutionBinding({ requestId: requestId('bind-sqlite'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      expect(again.committed).toBe(false)
      expect(again.value.receipt).toEqual(receipt)
      expect(replay.status().operationCount).toBe(reopenedHead)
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

import { describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { AgentTeamLegacyProjector } from '../src/binding/binding-ledger.ts'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamHostActor, AgentTeamMemberId } from '../src/types.ts'
import type { AgentTeamOperation } from '../src/types.ts'

const host: AgentTeamHostActor = { kind: 'host', handle: 'agent-team' }
const sessionOf = (value: string) => SessionId(value)

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const adoptionId = (memberId: AgentTeamMemberId, workspaceId: WorkspaceId) =>
  `agent-team:binding-adoption:v1:${JSON.stringify([memberId, workspaceId])}`

const bindingCreates = (test: TeamHarness): AgentTeamOperation[] =>
  [...test.facility.get('agent_team')!.table('operations').entries()]
    .map(([, operation]) => operation as AgentTeamOperation)
    .filter(operation => operation.kind === 'team/member-binding-created')

const operationCount = (ledger: AgentTeamLedger) => ledger.status().operationCount

const bindingOf = (ledger: AgentTeamLedger, memberId: AgentTeamMemberId, workspaceId: WorkspaceId) =>
  ledger.executionBindingOf(memberId, workspaceId)

describe('origin Binding adoption through the one legacy Projector', () => {
  it('adopts the missing origin Binding once and reads the same facts back from a new reader', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      const projector = new AgentTeamLegacyProjector(alpha)

      const out = await projector.adopt(ledger, member.memberId)
      expect(out.committed).toBe(true)
      expect(out.binding).toEqual({
        memberId: member.memberId, workspaceId: alpha,
        currentSessionId: ledger.durableMemberSessionOf(member), generation: 1, state: 'active',
      })
      expect(out.receipt).toBeDefined()
      expect(operationCount(ledger)).toBe(head + 1)

      const cold = ledgerAtBoot(test)
      expect(bindingOf(cold, member.memberId, alpha)).toEqual(out.binding)
      expect(ledger.getMember(member.memberId)).toEqual(member)

      const again = await projector.adopt(cold, member.memberId)
      expect(again.committed).toBe(false)
      expect(again.binding).toEqual(out.binding)
      expect(again.receipt, 'a pure read must not invent a receipt').toBeUndefined()
      expect({ ...again }, 'the pure-read side carries no receipt key at all').toStrictEqual({ binding: out.binding, committed: false })
      expect(operationCount(cold)).toBe(head + 1)
      expect(bindingCreates(test)).toHaveLength(1)
      cold.validate()
    } finally { await cleanup(test) }
  })

  it('converges two concurrent adoptions into one commit under the same deterministic request id', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      const projector = new AgentTeamLegacyProjector(alpha)

      const [first, second] = await Promise.all([projector.adopt(ledger, member.memberId), projector.adopt(ledger, member.memberId)])
      expect([first.committed, second.committed].filter(Boolean), 'exactly one adoption commits').toHaveLength(1)
      const expected = { memberId: member.memberId, workspaceId: alpha, currentSessionId: ledger.durableMemberSessionOf(member), generation: 1, state: 'active' }
      expect(first.binding).toEqual(expected)
      expect(second.binding).toEqual(expected)
      const winner = first.committed ? first : second
      const loser = first.committed ? second : first
      expect(winner.receipt, 'the committing side carries its own receipt').toBeDefined()
      expect(loser.receipt, 'a side that committed nothing carries no receipt, exactly like the already-present path').toBeUndefined()
      expect({ ...loser }, 'both non-committing sides share one shape, key for key').toStrictEqual({ binding: expected, committed: false })
      expect(operationCount(ledger)).toBe(head + 1)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(expected)

      const record = bindingCreates(test)[0]
      if (record === undefined || record.kind !== 'team/member-binding-created') throw new Error('the adoption record must be on the medium')
      expect(record.requestId, 'the adoption id is Member x origin Workspace, never random').toBe(adoptionId(member.memberId, alpha))
      expect(record.sequence).toBe(head + 1)
    } finally { await cleanup(test) }
  })

  it('returns an existing origin Binding untouched, whatever Session or state it records', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.createExecutionBinding({ requestId: requestId('adopt-preexisting'), actor: host, memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
      const successor = sessionOf('session:adopt-successor')
      await ledger.replaceExecutionBinding({ requestId: requestId('adopt-replace'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: ledger.durableMemberSessionOf(member), expectedGeneration: 1, sessionId: successor })
      const advanced = { memberId: member.memberId, workspaceId: alpha, currentSessionId: successor, generation: 2, state: 'active' as const }
      expect(bindingOf(ledger, member.memberId, alpha)).toEqual(advanced)
      const head = operationCount(ledger)
      const projector = new AgentTeamLegacyProjector(alpha)

      const kept = await projector.adopt(ledger, member.memberId)
      expect(kept.committed).toBe(false)
      expect(kept.binding, 'adoption never rewrites an existing Binding back to the Member Session').toEqual(advanced)
      expect(operationCount(ledger)).toBe(head)
      expect(ledger.getMember(member.memberId)).toEqual(member)

      await ledger.retireExecutionBinding({ requestId: requestId('adopt-retire'), actor: host, memberId: member.memberId, workspaceId: alpha,
        expectedSessionId: successor, expectedGeneration: 2 })
      const retiredHead = operationCount(ledger)
      const retired = await projector.adopt(ledger, member.memberId)
      expect(retired.committed).toBe(false)
      expect(retired.binding).toEqual({ ...advanced, state: 'retired' })
      expect(operationCount(ledger), 'a retired Binding is not revived by adoption').toBe(retiredHead)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual({ ...advanced, state: 'retired' })
    } finally { await cleanup(test) }
  })

  it('adopts only the origin Workspace of a two-Workspace Member', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      await ledger.joinWorkspace({ requestId: requestId('adopt-join-beta'), actor: agentTeamHumanActor(), workspaceId: beta, memberId: member.memberId })
      const betaSession = sessionOf('session:adopt-beta')
      await ledger.createExecutionBinding({ requestId: requestId('adopt-bind-beta'), actor: host, memberId: member.memberId, workspaceId: beta, sessionId: betaSession })
      const betaBefore = bindingOf(ledger, member.memberId, beta)
      const head = operationCount(ledger)

      const out = await new AgentTeamLegacyProjector(alpha).adopt(ledger, member.memberId)
      expect(out.committed).toBe(true)
      expect(out.binding.workspaceId).toBe(alpha)
      await expect(new AgentTeamLegacyProjector(beta).adopt(ledger, member.memberId),
        'origin rejection runs before the already-present shortcut, even when the Member holds a Binding in this Workspace')
        .rejects.toThrow(/not origin/)
      expect(bindingOf(ledger, member.memberId, beta), 'the joined Workspace Binding is untouched').toEqual(betaBefore)
      expect(operationCount(ledger)).toBe(head + 1)
      expect(bindingCreates(test)).toHaveLength(2)
    } finally { await cleanup(test) }
  })

  it('leaves no Binding in either reader when the medium refuses the put, then commits on retry', async () => {
    const pool = new MemoryMediaPool()
    const test = await harness(pool)
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)
      const projector = new AgentTeamLegacyProjector(alpha)

      pool.injectedWriteFailuresRemaining = 1
      await expect(projector.adopt(ledger, member.memberId)).rejects.toThrow(/injected write failure/)
      expect(operationCount(ledger)).toBe(head)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toBeUndefined()
      expect(bindingCreates(test)).toHaveLength(0)

      const retried = await projector.adopt(ledger, member.memberId)
      expect(retried.committed).toBe(true)
      expect(retried.binding).toEqual({ memberId: member.memberId, workspaceId: alpha, currentSessionId: ledger.durableMemberSessionOf(member), generation: 1, state: 'active' })
      expect(operationCount(ledger)).toBe(head + 1)
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toEqual(retried.binding)
    } finally { await cleanup(test) }
  })

  it('refuses an unknown Member, a non-origin Projector, and a suspended Member without writing', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const control = await addLedgerMember(ledger, undefined)
      const head = operationCount(ledger)

      await expect(new AgentTeamLegacyProjector(alpha).adopt(ledger, 'member:adopt-ghost' as AgentTeamMemberId))
        .rejects.toThrow(/unknown Agent Member/)
      await expect(new AgentTeamLegacyProjector(beta).adopt(ledger, member.memberId))
        .rejects.toThrow(/not origin/)

      await ledger.suspendMember({ requestId: requestId('adopt-suspend'), actor: agentTeamHumanActor(), memberId: member.memberId })
      expect(ledger.participatesIn(member.memberId, alpha), 'suspension keeps the participation relation').toBe(true)
      await expect(new AgentTeamLegacyProjector(alpha).adopt(ledger, member.memberId))
        .rejects.toThrow(/cannot bind a Session/)

      expect(operationCount(ledger)).toBe(head + 1)
      expect(bindingOf(ledger, member.memberId, alpha)).toBeUndefined()
      expect(bindingOf(ledgerAtBoot(test), member.memberId, alpha)).toBeUndefined()

      const legal = await new AgentTeamLegacyProjector(alpha).adopt(ledger, control.member.memberId)
      expect(legal.committed, 'an enabled origin Member still adopts after the refusals').toBe(true)
      expect(bindingOf(ledger, control.member.memberId, alpha)).toEqual(legal.binding)
    } finally { await cleanup(test) }
  })

  it('adopts once through a real SQLite file across a close and reopen', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-origin-adoption-'))
    const path = join(root, 'team.sqlite')
    const harnesses: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      harnesses.push(first)
      const ledger = ledgerAtBoot(first)
      const { member, sessionId } = await addLedgerMember(ledger, undefined)
      const projector = new AgentTeamLegacyProjector(alpha)
      const out = await projector.adopt(ledger, member.memberId)
      expect(out.committed).toBe(true)
      if (out.receipt === undefined) throw new Error('a committing adoption must carry its receipt')
      const binding = out.binding
      const receipt = out.receipt
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      harnesses.push(second)
      const reopened = ledgerAtBoot(second)
      expect(bindingOf(reopened, member.memberId, alpha)).toEqual(binding)
      const reopenedHead = operationCount(reopened)
      const again = await projector.adopt(reopened, member.memberId)
      expect(again.committed).toBe(false)
      expect(again.binding).toEqual(binding)
      expect(operationCount(reopened), 'a reopened medium is not re-written by adoption').toBe(reopenedHead)

      const records = [...second.facility.get('agent_team')!.table('operations').entries()]
        .map(([, operation]) => operation as AgentTeamOperation)
        .filter(operation => operation.kind === 'team/member-binding-created')
      expect(records).toHaveLength(1)
      expect(records[0]?.operationId).toBe(receipt.operationId)
      expect(records[0]?.sequence).toBe(receipt.sequence)
      const reopenedMember = reopened.getMember(member.memberId)
      expect(reopened.storedSessionOf(member.memberId), 'adoption must not move the Member Session').toBe(ledger.durableMemberSessionOf(member))
      expect(reopenedMember?.workspaceId).toBe(alpha)
      expect(reopenedMember?.state).toBe('enabled')
      expect(reopenedMember?.handle).toBe(member.handle)
      reopened.validate()
      second.ctx.agentTeam.validateLedger()
    } finally {
      for (const test of harnesses) {
        try { await test.fiber.dispose(); await test.facility.closeAll(); await test.backend.close() } catch { /* already closed by the case */ }
      }
      await rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})

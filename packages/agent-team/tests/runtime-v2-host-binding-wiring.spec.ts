import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionLogOffset } from '@deepseek-ai/dsh-session'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { MemoryMediaPool } from './helpers/memory-backend.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, harness, ledgerAtBoot, requestId, sqliteHarness } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamAgentMember } from '../src/types.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import { bootMemberHarness, requestId as bootRequestId, ScriptedAdapter } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

const host = agentTeamHostActor()
const sessionOf = (value: string) => SessionId(value)
const offset = (value: number) => value as SessionLogOffset

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

/** One Member with an origin Binding, plus the request a swap would send. */
const boundMember = async (ledger: AgentTeamLedger): Promise<{ readonly member: AgentTeamAgentMember }> => {
  const { member } = await addLedgerMember(ledger, undefined)
  await ledger.createExecutionBinding({ requestId: requestId('wiring-create'), actor: host,
    memberId: member.memberId, workspaceId: alpha, sessionId: member.sessionId })
  return { member }
}

const recycleRequest = (member: AgentTeamAgentMember, to: SessionId, id: string, cutoff?: number) => ({
  requestId: requestId(id), actor: host, memberId: member.memberId, workspaceId: alpha,
  expectedSessionId: member.sessionId, expectedGeneration: 1, sessionId: to,
  ...(cutoff === undefined ? {} : { inputFromSeq: offset(cutoff) }),
})

describe('the Host reads and writes the origin Binding only through the main ledger', () => {
  const boots: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const dispose of boots.splice(0).reverse()) await dispose()
  })

  it('holds the origin Binding as soon as a new Member has activated', async () => {
    const boot = await bootMemberHarness(new ScriptedAdapter())
    boots.push(() => boot.dispose())
    const added = await boot.ctx.agentTeam.addMember({
      requestId: bootRequestId('wiring-add'), workspaceId: boot.workspaceId,
      handle: 'wired', description: 'Reads through the ledger', presetId: 'team-member', projectRefs: [],
    })
    const member = added.status.member
    const ledger = boot.ctx.agentTeam['ledger'] as AgentTeamLedger
    const durable = ledger.executionBindingOf(member.memberId, boot.workspaceId)
    expect(durable, 'adoption runs at the activation entry, so a first activation leaves a Binding').toBeDefined()
    expect(boot.ctx.agentTeam.executionBinding(member.memberId, boot.workspaceId),
      'the Host accessor answers with the durable Binding, not a process Map').toEqual(durable)
    expect(ledger.getMember(member.memberId)?.sessionId, 'the Member record and its Binding name one Session')
      .toBe(durable!.currentSessionId)
    expect(durable!.currentSessionId).toBe(member.sessionId)
  })

  it('commits consecutive recycles, and the second record supersedes the first', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await boundMember(ledger)
      const second = sessionOf('session:wiring-second')
      const third = sessionOf('session:wiring-third')

      expect((await ledger.recycleExecutionBinding(recycleRequest(member, second, 'wiring-recycle-1', 2))).committed).toBe(true)
      const mid = ledger.getMember(member.memberId)!
      expect(mid.sessionId, 'the first swap advances the Member record in the same commit').toBe(second)
      const secondRequest = { ...recycleRequest(member, third, 'wiring-recycle-2', 5),
        expectedSessionId: second, expectedGeneration: 2 }
      expect((await ledger.recycleExecutionBinding(secondRequest)).committed,
        'the second swap reads its expectation from the Binding, so a frozen Member field cannot block it').toBe(true)

      const cold = ledgerAtBoot(test)
      const records = [...test.facility.get('agent_team')!.table('operations').entries()]
        .map(([, operation]) => operation as { readonly kind: string; readonly data?: { readonly previousGeneration?: number } })
      const recycled = records.filter(record => record.kind === 'team/member-binding-recycled')
      expect(recycled.map(record => record.data?.previousGeneration), 'two swaps, two records, one per generation')
        .toEqual([1, 2])
      expect(records.filter(record => record.kind === 'team/member-session-recycled'),
        'the legacy Member Session swap is not written any more').toEqual([])

      const transition = cold.executionTransitionOf(member.memberId, alpha)
      expect(transition, 'the index keeps the latest swap only').toEqual({
        previousSessionId: second, targetSessionId: third, inputFromSeq: 5,
      })
      expect(cold.lastTransitionForMember(member.memberId)?.targetSessionId,
        'the legacy recovery reader names the same target: its target comes from the Member record, which advanced').toBe(third)
      expect(cold.previousSessionForMember(member.memberId), 'the lineage reader names the Session the successor replaces').toBe(second)
      expect(cold.getMember(member.memberId)!.sessionId, 'every reader names the current Session').toBe(third)
      expect(cold.runtimeMemberOf(member.memberId)!.sessionId).toBe(third)
      expect(cold.executionBindingOf(member.memberId, alpha)!.currentSessionId).toBe(third)
      cold.validate()
    } finally { await cleanup(test) }
  })

  it('reads the committed swap back from a reopened SQLite medium without writing again', async () => {
    const root = await mkdtemp(join(tmpdir(), 'agent-team-host-binding-wiring-'))
    const path = join(root, 'team.sqlite')
    const opened: Array<Awaited<ReturnType<typeof sqliteHarness>>> = []
    try {
      const first = await sqliteHarness(path)
      opened.push(first)
      const ledger = ledgerAtBoot(first)
      const { member } = await boundMember(ledger)
      const successor = sessionOf('session:wiring-sqlite')
      await ledger.recycleExecutionBinding(recycleRequest(member, successor, 'wiring-sqlite-recycle', 0))
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      opened.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.executionBindingOf(member.memberId, alpha)?.currentSessionId, 'the medium carries the swap').toBe(successor)
      expect(replay.executionTransitionOf(member.memberId, alpha), 'the cutoff survives the reopen').toEqual({
        previousSessionId: member.sessionId, targetSessionId: successor, inputFromSeq: 0,
      })
      expect(replay.lastTransitionForMember(member.memberId)?.targetSessionId, 'the legacy recovery reader names the target').toBe(successor)
      expect(replay.getMember(member.memberId)!.sessionId, 'the Member record advanced in the same commit').toBe(successor)
      const records = [...second.facility.get('agent_team')!.table('operations').entries()]
        .map(([, operation]) => operation as { readonly kind: string })
      expect(records.filter(record => record.kind === 'team/member-binding-created'),
        'reopening the medium adopts nothing: exactly the one adoption the first activation made').toHaveLength(1)
      expect(records.filter(record => record.kind === 'team/member-binding-recycled'), 'and exactly the one swap').toHaveLength(1)
    } finally {
      for (const open of opened.reverse()) {
        try { await open.fiber.dispose() } catch { /* the medium may already be closed */ }
        try { await open.facility.closeAll() } catch { /* idem */ }
        try { await open.backend.close() } catch { /* idem */ }
      }
      await rm(root, { recursive: true, force: true })
    }
  })
})

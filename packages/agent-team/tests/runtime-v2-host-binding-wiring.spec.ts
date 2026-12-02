import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, realHarness, requestId as bootRequestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import AgentTeam from '../src/index.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

type RecordedOperation = {
  readonly kind: string
  readonly actor?: { readonly kind?: string }
  readonly requestId?: string
  readonly data?: { readonly binding?: { readonly memberId?: string } }
}

const host = agentTeamHostActor()
const sessionOf = (value: string) => SessionId(value)
const offset = (value: number) => value as SessionLogOffset

const cleanup = async (test: TeamHarness) => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

/** One Member with an origin Binding, plus the request a swap would send. */
const boundMember = async (ledger: AgentTeamLedger): Promise<{ readonly member: AgentTeamAgentMember; readonly sessionId: SessionId }> => {
  const { member, sessionId } = await addLedgerMember(ledger, undefined)
  await ledger.createExecutionBinding({ requestId: requestId('wiring-create'), actor: host,
    memberId: member.memberId, workspaceId: alpha, sessionId: sessionId })
  return { member, sessionId }
}

const recycleRequest = (member: AgentTeamAgentMember, expectedSessionId: SessionId, to: SessionId, id: string, cutoff?: number) => ({
  requestId: requestId(id), actor: host, memberId: member.memberId, workspaceId: alpha,
  expectedSessionId, expectedGeneration: 1, sessionId: to,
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
    expect(ledger.storedSessionOf(member.memberId), 'the Member record and its Binding name one Session')
      .toBe(durable!.currentSessionId)
    expect(durable!.currentSessionId).toBe(ledger.durableMemberSessionOf(member))
  })

  it('commits consecutive recycles, and the second record supersedes the first', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await boundMember(ledger)
      const second = sessionOf('session:wiring-second')
      const third = sessionOf('session:wiring-third')

      expect((await ledger.recycleExecutionBinding(recycleRequest(member, sessionId, second, 'wiring-recycle-1', 2))).committed).toBe(true)
      const mid = ledger.getMember(member.memberId)!
      expect(ledger.durableMemberSessionOf(mid), 'the first swap advances the Member record in the same commit').toBe(second)
      const secondRequest = { ...recycleRequest(member, sessionId, third, 'wiring-recycle-2', 5),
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
      expect(cold.storedSessionOf(member.memberId), 'every reader names the current Session').toBe(third)
      expect(cold.runtimeMemberOf(member.memberId)!.sessionId).toBe(third)
      expect(cold.executionBindingOf(member.memberId, alpha)!.currentSessionId).toBe(third)
      cold.validate()
    } finally { await cleanup(test) }
  })

  /**
   * Boot one Member, give it a Session large enough to be priced past the wake
   * gates, then restart the service over the same medium. `dropBinding` turns the
   * medium into the pre-slice shape: the Member and its Session are durable, the
   * Binding record is not.
   */
  const coldUpgradeRun = async (dropBinding: boolean) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-20T08:00:00Z'))
    const adapter = new ScriptedAdapter()
    const boot = await realHarness(adapter)
    const added = await boot.ctx.agentTeam.addMember({
      requestId: bootRequestId('wiring-upgrade-add'), workspaceId: boot.workspaceId,
      handle: 'upgraded', description: 'Predates the durable Binding', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    const sessionId = originSessionFor(boot.ctx.agentTeam, added.status.member)
    const agent = boot.ctx.agents.get(sessionId)!
    adapter.enqueue(textResponse('First look done.'))
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Take a first look.' }], source: { kind: 'user' } }))
    await agent.whenIdle()

    if (dropBinding) {
      // Dropping the record renumbers the rest: replay requires contiguous
      // sequences and an unbroken previous-operation chain.
      const table = boot.storageDomain.get('agent_team')!.table('operations')
      const records = [...table.entries()]
        .map(([key, operation]) => [key, operation as { readonly kind: string; readonly sequence: number }] as const)
        .sort((left, right) => left[1].sequence - right[1].sequence)
      const created = records.filter(([, operation]) => operation.kind === 'team/member-binding-created')
      expect(created, 'the first activation adopted, so the medium starts complete').toHaveLength(1)
      const remaining = records.filter(([, operation]) => operation.kind !== 'team/member-binding-created')
      for (const [key] of created) await table.delete(key)
      for (const [index, [key, operation]] of remaining.entries()) {
        await table.put(key, Object.freeze({
          ...(operation as object), sequence: index + 1,
          previousOperationId: index === 0 ? null : (remaining[index - 1]![1] as unknown as { operationId: string }).operationId,
        }))
      }
    }

    boot.pressureState.bySession.set(sessionId, 130_000)
    await vi.advanceTimersByTimeAsync(61 * 60_000)
    await boot.teamFiber.dispose()
    await boot.ctx.plugin(AgentTeam)
    // Wait until the restart has resolved either way — it swapped, or it resumed
    // the cold generation — so the assertions below discriminate rather than race.
    const settledSession = await vi.waitFor(() => {
      const current = boot.ctx.agentTeam.members().find(entry => entry.member.memberId === memberId)
      if (current === undefined) throw new Error('the Member is not visible yet')
      if (boot.ctx.agents.get(sessionId) !== undefined) return originSessionFor(boot.ctx.agentTeam, current.member)
      if (originSessionFor(boot.ctx.agentTeam, current.member) !== sessionId) return originSessionFor(boot.ctx.agentTeam, current.member)
      throw new Error('the restart is still starting')
    }, { timeout: 20_000 })
    return { boot, memberId, sessionId, settledSession, ledger: boot.ctx.agentTeam['ledger'] as AgentTeamLedger }
  }

  it('adopts before the wake precheck so an upgraded medium still swaps its cold generation', async () => {
    try {
      // Positive control: on a complete medium the restart prices the cold
      // generation and replaces it. Without this reading the deletion run below
      // could not tell "the precheck consumed the Binding" from "no swap happened
      // for an unrelated reason".
      const control = await coldUpgradeRun(false)
      expect(control.settledSession, 'control: the restart replaces the cold generation').not.toBe(control.sessionId)
      expect(control.ledger.executionTransitionOf(control.memberId, control.boot.workspaceId)?.targetSessionId,
        'control: the swap judgement really ran, so the deletion run may assert the same fact').toBe(control.settledSession)
      vi.useRealTimers()

      // The upgraded medium: the same run, minus the Binding record.
      const upgraded = await coldUpgradeRun(true)
      expect(upgraded.settledSession, 'the adoption ran before the precheck asked, so the cold generation was replaced').not.toBe(upgraded.sessionId)
      expect(upgraded.boot.ctx.agents.get(upgraded.sessionId), 'and the retired generation is gone').toBeUndefined()

      const after = [...upgraded.boot.storageDomain.get('agent_team')!.table('operations').entries()]
        .map(([, operation]) => operation as RecordedOperation)
      const adoptions = after.filter(record => record.kind === 'team/member-binding-created')
      expect(adoptions, 'the upgrade appends exactly one adoption for this Member').toHaveLength(1)
      expect(adoptions[0]!.data?.binding?.memberId, 'and it names the Member whose Binding was missing').toBe(upgraded.memberId)
      expect(adoptions[0]!.actor?.kind, 'written by the Host, not by another writer').toBe('host')
      expect(adoptions[0]!.requestId?.startsWith('agent-team:binding-adoption:'),
        'and it came through the adoption entry, not a hand-rolled Binding create').toBe(true)
    } finally { vi.useRealTimers() }
  })

  it('leaves no half state when the swap commit fails, and retries the same identity', async () => {
    const test = await harness()
    try {
      const ledger = ledgerAtBoot(test)
      const { member, sessionId } = await boundMember(ledger)
      const head = ledger.status().operationCount
      const held = ledger.executionBindingOf(member.memberId, alpha)
      const target = sessionOf('session:wiring-refused')
      const request = recycleRequest(member, sessionId, target, 'wiring-refused-recycle', 3)

      const table = test.facility.get('agent_team')!.table('operations')
      const realPut = table.put.bind(table)
      let refused = 0
      const spy = vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
        if ((value as { readonly kind?: string }).kind === 'team/member-binding-recycled') {
          refused += 1
          throw new Error('injected recycle put failure')
        }
        return realPut(key, value)
      })
      await expect(ledger.recycleExecutionBinding(request), 'the commit really was refused').rejects.toThrow(/injected recycle put failure/)
      spy.mockRestore()
      expect(refused, 'the gate hit the commit it names, so a green below is not vacuous').toBe(1)

      expect(ledger.executionBindingOf(member.memberId, alpha), 'the Binding stays exactly where it was').toEqual(held)
      expect(ledger.storedSessionOf(member.memberId), 'and so does the Member record').toBe(sessionId)
      expect(ledger.executionTransitionOf(member.memberId, alpha), 'no recovery step is recorded').toBeUndefined()
      expect(ledger.lastTransitionForMember(member.memberId), 'nor a legacy recovery record').toBeUndefined()
      expect(ledger.status().operationCount, 'and nothing was appended').toBe(head)

      const retried = await ledger.recycleExecutionBinding(request)
      expect(retried.committed, 'the same identity then commits').toBe(true)
      expect(ledger.executionBindingOf(member.memberId, alpha)!.currentSessionId).toBe(target)
      expect(ledger.storedSessionOf(member.memberId), 'the retry advances both projections in its own commit').toBe(target)
      expect(ledger.executionTransitionOf(member.memberId, alpha)).toEqual({
        previousSessionId: sessionId, targetSessionId: target, inputFromSeq: 3,
      })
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
      const { member, sessionId } = await boundMember(ledger)
      const successor = sessionOf('session:wiring-sqlite')
      await ledger.recycleExecutionBinding(recycleRequest(member, sessionId, successor, 'wiring-sqlite-recycle', 0))
      await first.fiber.dispose(); await first.facility.closeAll(); await first.backend.close()

      const second = await sqliteHarness(path)
      opened.push(second)
      const replay = ledgerAtBoot(second)
      expect(replay.executionBindingOf(member.memberId, alpha)?.currentSessionId, 'the medium carries the swap').toBe(successor)
      expect(replay.executionTransitionOf(member.memberId, alpha), 'the cutoff survives the reopen').toEqual({
        previousSessionId: sessionId, targetSessionId: successor, inputFromSeq: 0,
      })
      expect(replay.lastTransitionForMember(member.memberId)?.targetSessionId, 'the legacy recovery reader names the target').toBe(successor)
      expect(replay.storedSessionOf(member.memberId), 'the Member record advanced in the same commit').toBe(successor)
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

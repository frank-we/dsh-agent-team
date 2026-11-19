import { describe, expect, it } from 'vitest'
import type { AgentTeamLeaveWorkspaceRequest } from '@contexera/dsh-agent-team/types'
import { departuresOf, withDepartures, withdrawKey } from '../src/client/departures.ts'
import { addLedgerMember, agentTeamHumanActor, alpha, beta, harness, ledgerAtBoot, requestId } from '../../agent-team/tests/helpers/host-harness.ts'
import { MemoryMediaPool } from '../../agent-team/tests/helpers/memory-backend.ts'

/**
 * The Client wrapper against the real ledger, because the reachable false success of #110 lived in the seam between
 * them: a previous withdrawal committed, its reply was lost, the Member rejoined, and a new confirmation was answered
 * by the Host replaying the old success — `ok: true`, while the participation that confirmation meant to end stayed.
 *
 * The coordinator holds only unsettled flights, so a confirmation that arrives with nothing in flight carries its own
 * identity and therefore reaches the ledger as a new operation.
 */
describe('withdrawal identity across participation episodes', () => {
  it('ends the participation created by a rejoin instead of replaying the earlier departure', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await addLedgerMember(ledger, undefined)
      const actor = agentTeamHumanActor()
      const payload = { workspaceId: beta, memberId: member.memberId }
      await ledger.joinWorkspace({ ...payload, requestId: requestId('join-first'), actor })

      const calls: string[] = []
      let loseFirstReply = true
      const leave = withDepartures({} as object, async (request: AgentTeamLeaveWorkspaceRequest) => {
        calls.push(request.requestId)
        const result = await ledger.leaveWorkspace({ ...request, actor })
        // The commit stands; only the answer is lost, which is what leaves the Client believing it failed.
        if (loseFirstReply) {
          loseFirstReply = false
          return { ok: false as const, error: { message: 'reply lost after commit' } }
        }
        return { ok: true as const, value: result.value }
      }, withdrawKey)

      const original = await leave({ ...payload, requestId: requestId('leave-first') })
      expect(original.ok).toBe(false)
      expect(ledger.workspacesOf(member.memberId)).toEqual([alpha])
      // The Member comes back: this is a different participation from the one the first request ended.
      await ledger.joinWorkspace({ ...payload, requestId: requestId('join-second'), actor })
      expect(ledger.workspacesOf(member.memberId)).toEqual([alpha, beta])

      const latest = await leave({ ...payload, requestId: requestId('leave-second') })
      expect(latest.ok).toBe(true)
      // A cold reader sees the durable fact, not just the returned outcome.
      expect(ledgerAtBoot(test).workspacesOf(member.memberId)).toEqual([alpha])
      // And the identity really was the new one: no replay of the earlier departure.
      expect(calls).toEqual(['leave-first', 'leave-second'])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })

  it('still joins a live flight, so one committed withdrawal is not submitted twice', async () => {
    const test = await harness(new MemoryMediaPool(), [alpha, beta])
    try {
      const ledger = ledgerAtBoot(test)
      const { member } = await addLedgerMember(ledger, undefined)
      const actor = agentTeamHumanActor()
      const payload = { workspaceId: beta, memberId: member.memberId }
      await ledger.joinWorkspace({ ...payload, requestId: requestId('join-first'), actor })

      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const calls: string[] = []
      const leave = withDepartures({} as object, async (request: AgentTeamLeaveWorkspaceRequest) => {
        calls.push(request.requestId)
        await gate
        const result = await ledger.leaveWorkspace({ ...request, actor })
        return { ok: true as const, value: result.value }
      }, withdrawKey)

      const first = leave({ ...payload, requestId: requestId('leave-first') })
      // A second confirm while that call is still in flight joins it rather than minting a second write.
      const second = leave({ ...payload, requestId: requestId('leave-second') })
      expect(departuresOf(leave as never)!.flight(withdrawKey(payload))?.requestId).toBe('leave-first')
      expect(calls).toEqual(['leave-first'])
      release()
      await expect(first).resolves.toMatchObject({ ok: true })
      await expect(second).resolves.toMatchObject({ ok: true })
      expect(calls).toEqual(['leave-first'])
      expect(ledger.workspacesOf(member.memberId)).toEqual([alpha])
    } finally {
      await test.fiber.dispose()
      await test.facility.closeAll()
    }
  })
})
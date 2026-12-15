/**
 * One recovery control, clicked twice on the same stop. The second click runs a
 * real turn, and that turn can fail on its own — which must not replace the
 * reason the row already carries: the Member's automatic notice path is still
 * stopped, so the row keeps saying so, next to whatever this attempt hit.
 */

import { describe, expect, it, vi } from 'vitest'
import AgentTeam from '../src/index.ts'
import { ScriptedAdapter, requestId, textResponse } from './helpers/member-boot.ts'
import { realHarness } from './helpers/member-harness.ts'
import { driveClaimRejectBarrier } from './helpers/n09-scenario.ts'

type StopView = { readonly stop?: { readonly stages?: Record<string, { readonly detail?: string; readonly occurredAt?: string }> } }

describe('#460 one recovery control, one reason', () => {
  it('keeps the typed flush stop on the row through a second click whose own turn fails', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f460r')
    // The composed absence of the durability capability is what this stop names:
    // the queued notice could be lost to a crash, so the recovery path stops
    // instead of confirming. Removal mirrors the same seam the existing
    // capability-absence cell uses.
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const reflect = (test.ctx as unknown as { reflect: { store: Record<symbol, { name: string; value: unknown }> } }).reflect
    const { symbols } = await import('@deepseek-ai/cordis')
    const isolateMap: Record<string, symbol> = (test.ctx as unknown as Record<symbol, Record<string, symbol>>)[symbols.isolate]!
    const storeKey: symbol = isolateMap.sessions!
    const savedImpl = reflect.store[storeKey]
    if (savedImpl === undefined) throw new Error('the sessions capability is not in the reflect store')

    const team = test.ctx.agentTeam as unknown as Record<string, any>
    const key = { memberId: barrier.memberId, workspaceId: test.workspaceId }
    const rowOf = () => test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
    const stopOf = (): StopView['stop'] => {
      const handle = team['executionOwners'].lookup(key)?.handle
      return handle === undefined ? undefined : (team['notifications'].read(key, handle.agent) as StopView | undefined)?.stop
    }
    const recover = (tag: string) => test.ctx.agentTeam.recoverMember({ requestId: requestId(tag), workspaceId: test.workspaceId, memberId: barrier.memberId as never })
    const handleOf = (): any => team['executionOwners'].lookup(key)?.handle
    const awaitStop = () => vi.waitFor(() => {
      if (stopOf()?.stages?.flush?.detail === undefined) throw new Error('the typed flush stop has not surfaced yet')
    })

    delete reflect.store[storeKey]
    try {
      // The first click is the one that leaves the stop: its own turn runs, its
      // flush cannot confirm, and the reason stands.
      await recover('f460-row-1')
      await awaitStop()
      const first = stopOf()!.stages!.flush!
      expect(first.detail).toBe('no durability capability is composed to confirm queued notices against')
      expect(rowOf().diagnostic?.class).toBe('notification-stopped')

      // The record that carries the stop, pinned to the Agent that carries it:
      // a successor generation would answer with its own record, indistinguishable
      // by text, so the identity is what this cell holds the flow to.
      const pinnedAgent = handleOf().agent
      expect(team['notifications'].read(key, pinnedAgent)?.stop?.stages?.flush?.detail).toBe(first.detail)

      // The second click is the same action. This attempt's own turn fails --
      // the response queue is empty -- so the row has a fresher, shallower error
      // to report. The stop did not go away: the reason is still the flush.
      const before = adapter.requests.length
      await recover('f460-row-2')
      await vi.waitFor(() => {
        if (adapter.requests.length === before) throw new Error('the second click never steered its own turn')
      })
      await vi.waitFor(() => {
        if (rowOf().presence === 'working') throw new Error('the failing turn has not settled yet')
      })
      expect(adapter.requests.length).toBe(before + 1)
      const second = stopOf()!.stages!.flush!
      expect(second.detail).toBe(first.detail)
      // This branch never rebuilds: the click keeps the generation and its record.
      // Pinning that generation is what a re-seeded identical reason cannot pass,
      // and a rebuild here would mean this flow changed shape (see the orphan cell).
      expect(handleOf().agent).toBe(pinnedAgent)
      expect(team['notifications'].read(key, pinnedAgent)?.stop?.stages?.flush?.detail).toBe(first.detail)
      // The load-bearing assertion: the row still names the stop that blocks it.
      // Reporting only this attempt's error hides the reason the Member is not
      // receiving notices, which is the state the operator has to act on.
      const rendered = (rowOf().diagnostics ?? [rowOf().diagnostic]) as ReadonlyArray<{ class: string; detail?: string }>
      // Both facts stay on the row; the order is the projection's business, the
      // presence of the reason the Member cannot work is this cell's.
      expect(rendered.map(entry => entry.class)).toContain('notification-stopped')
      expect(rendered.find(entry => entry.class === 'notification-stopped')?.detail).toContain('no durability capability is composed')
      // The attempt's own error is not swallowed either: whichever shape the row
      // takes, this failure is still reported somewhere on it.
      expect(rendered.map(entry => entry.class)).toContain('runtime')
      // The other projection this Host publishes for the address keeps both facts
      // too: a Client reading either path must still find the reason it is stuck.
      const execution = team['executionStatusFor'](key.memberId, key.workspaceId) as { diagnostic?: { class: string }; diagnostics?: ReadonlyArray<{ class: string }> }
      const executionAll = execution.diagnostics ?? (execution.diagnostic === undefined ? [] : [execution.diagnostic])
      expect(executionAll.map(entry => entry.class)).toContain('notification-stopped')
      expect(executionAll.map(entry => entry.class)).toContain('runtime')

      // And the stop really does stand: the automatic path stays stopped.
      const armed = adapter.requests.length
      await test.ctx.agentTeam.startThread({
        requestId: requestId('f460-row-still-stopped'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} another mention while the stop stands`,
      })
      expect(adapter.requests.length).toBe(armed)
    } finally {
      reflect.store[storeKey] = savedImpl
    }
  })
})

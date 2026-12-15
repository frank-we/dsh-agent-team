/**
 * The other branch, and the opposite guarantee: a rebuild that cannot compose
 * still disposes the generation, so the stop it was carrying goes with it. The
 * successor must therefore keep a real action on the row, and once the
 * composition can compose again the same retry must put the address back to
 * work on the Session it already had — a dropped record is not a confirmation.
 */

import { describe, expect, it, vi } from 'vitest'
import AgentTeam from '../src/index.ts'
import { ScriptedAdapter, requestId, textResponse } from './helpers/member-boot.ts'
import { realHarness } from './helpers/member-harness.ts'
import { driveClaimRejectBarrier } from './helpers/n09-scenario.ts'

type StopView = { readonly stop?: { readonly stages?: Record<string, unknown> } }

describe('#460 a dropped stop still leaves an action', () => {
  it('drops the generation with its stop, keeps a retry on the row, and recovers the same Session once the composition composes', async () => {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f460b')
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)

    const team = test.ctx.agentTeam as unknown as Record<string, any>
    const key = { memberId: barrier.memberId, workspaceId: test.workspaceId }
    const rowOf = () => test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!
    const viewOf = () => team['executionStatusFor'](key.memberId, key.workspaceId)
    const handleOf = (): any => team['executionOwners'].lookup(key)?.handle
    const recordFor = (agent: unknown) => team['notifications'].read(key, agent) as StopView | undefined
    const sessionOf = (): string | undefined => team['ledger'].executionBindingOf(key.memberId, key.workspaceId)?.currentSessionId
    const recover = (tag: string) => test.ctx.agentTeam.recoverMember({ requestId: requestId(tag), workspaceId: test.workspaceId, memberId: barrier.memberId as never })

    // A stop of the kind that has no user action to confirm it: the composed
    // absence of the durability capability.
    const owner = team['notificationOwnerFor'](key)
    if (owner === undefined) throw new Error('no notification owner for the address')
    const ticket = team['notifications'].beginVerification(owner, 'flush')
    expect(ticket.fail({ detail: 'flush confirmed no durability listener: queued notices are not durable', occurredAt: new Date().toISOString() })).toBe(true)
    ticket.end()
    await vi.waitFor(() => {
      if (rowOf().diagnostic?.class !== 'notification-stopped') throw new Error('the stop has not surfaced yet')
    })

    const before = handleOf()
    const sessionBefore = sessionOf()
    expect(before).toBeDefined()
    expect(sessionBefore).toBeDefined()

    // A reload: the registry that composed this Agent is gone, so the recovery
    // finds an orphaned composition and rebuilds in place.
    const registry = test.ctx.agentPresets as unknown as Record<string, any>
    const generations: Map<unknown, unknown> = registry['generations']
    const saved = [...generations.entries()]
    for (const entry of saved) generations.delete(entry[0])
    expect(registry.composedPreset(before.agent.ctx)).toBeUndefined()

    try {
      await recover('f460-branch-1')
      // The generation is gone, and with it the record that carried the stop.
      await vi.waitFor(() => {
        if (recordFor(before.agent) !== undefined) throw new Error('the retired generation still holds its record')
      })
      expect(sessionOf()).toBe(sessionBefore)

      // The failure is a real projection, and it keeps an action: the row says
      // the composition was lost, and the retry is still offered for it.
      expect(rowOf().diagnostic?.class).toBe('preset-composition')
      expect(rowOf().presence).toBe('error')
      expect(rowOf().availability).toBe('active')
      // The row's own recovery entry renders on that presence (TeamAgentsPanel
      // recoveryState) and offers the retry, never the new-session action.
      expect(viewOf().strategy === 'new-session').toBe(false)

      // That click did not restore the address: the composition could not compose.
      const dead = adapter.requests.length
      await test.ctx.agentTeam.startThread({
        requestId: requestId('f460-branch-dead'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} while the composition is still lost`,
      })
      expect(adapter.requests.length).toBe(dead)

      // The composition composes again: the same retry puts the address back to
      // work on the Session it already had, and releases the failure it named.
      for (const entry of saved) generations.set(entry[0], entry[1])
      await recover('f460-branch-2')
      await vi.waitFor(() => {
        if (rowOf().diagnostic !== undefined) throw new Error('the preset-composition failure has not cleared yet')
      })
      expect(rowOf().availability).toBe('active')
      expect(sessionOf()).toBe(sessionBefore)
      const live = adapter.requests.length
      await test.ctx.agentTeam.startThread({
        requestId: requestId('f460-branch-live'), workspaceId: test.workspaceId, projectRef: barrier.projectRef as never,
        kind: 'discussion', body: `@${barrier.handle} back at work?`,
      })
      await vi.waitFor(() => {
        if (adapter.requests.length === live) throw new Error('the recovered address never ran a turn')
      })
    } finally {
      for (const entry of saved) generations.set(entry[0], entry[1])
    }
  })
})

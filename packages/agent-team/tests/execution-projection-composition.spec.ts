/**
 * An address whose preset composition was lost still runs, so the execution
 * projection must not call it available. The failure is a fact about this
 * address, and the projection answers with the same reason the row already
 * names — and names the retry as well, because re-activating the address is
 * what composes its preset again. The second cell is the guard on the shape
 * that keeps it one entry: the attempt-level failure beside it adds no second
 * action, and a failure a retry heals in place keeps the same word.
 */

import { describe, expect, it, vi } from 'vitest'
import AgentTeam from '../src/index.ts'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { ScriptedAdapter, requestId, textResponse } from './helpers/member-boot.ts'
import { realHarness } from './helpers/member-harness.ts'
import { driveClaimRejectBarrier } from './helpers/n09-scenario.ts'
import { projectWorkspaceExecution } from '../src/workspace-execution-status.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

type HostSeam = { diagnostics: { set(key: unknown, slot: 'runtime', value: string): void } }

describe('#466 the execution projection answers for a lost composition', () => {
  /** One real Member with a Session, a client-facing read for its address, and its row. */
  async function address(tag: string) {
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, tag)
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const team = test.ctx.agentTeam as unknown as Record<string, any>
    const key = { memberId: barrier.memberId, workspaceId: test.workspaceId }
    return {
      test, barrier, team, key,
      viewOf: () => team['executionStatusFor'](key.memberId, key.workspaceId),
      rowOf: () => test.ctx.agentTeam.members().find(member => member.member.memberId === barrier.memberId)!,
    }
  }

  it('keeps the address active, names the failure on it, and keeps the retry that recomposes it', async () => {
    const { test, team, key, viewOf, rowOf } = await address('f466')

    // The control: an address whose composition composed answers as a working one, with no reason.
    // It may be mid-turn, so the control is "not a failure" rather than one particular word.
    expect(viewOf().availability).toBe('active')
    expect(viewOf().presence).not.toBe('error')
    expect(viewOf().diagnostic).toBeUndefined()

    // A reload: the registry that composed this Agent is gone.
    const registry = test.ctx.agentPresets as unknown as Record<string, any>
    const generations: Map<unknown, unknown> = registry['generations']
    const saved = [...generations.entries()]
    for (const entry of saved) generations.delete(entry[0])

    try {
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('f466-orphan'), workspaceId: test.workspaceId, memberId: key.memberId as never })
      const view = viewOf()
      // The row already names the reason, and the projection answers the same address with it.
      expect(rowOf().diagnostic?.class).toBe('preset-composition')
      expect(view.availability).toBe('active')
      expect(view.presence).toBe('error')
      expect(view.diagnostic?.class).toBe('preset-composition')
      // The retry re-activates the address, which composes its preset again: the entry is the one action that can heal it.
      expect(view.strategy, 'a lost composition owes the retry that recomposes it').toBe('resume')
    } finally {
      for (const entry of saved) generations.set(entry[0], entry[1])
    }
  })

  it('names the lost composition over the attempt that failed, and keeps one entry for both', async () => {
    const { test, team, key, viewOf } = await address('f466-both')
    const registry = test.ctx.agentPresets as unknown as Record<string, any>
    const generations: Map<unknown, unknown> = registry['generations']
    const saved = [...generations.entries()]
    for (const entry of saved) generations.delete(entry[0])

    try {
      await test.ctx.agentTeam.recoverMember({ requestId: requestId('f466-both-orphan'), workspaceId: test.workspaceId, memberId: key.memberId as never })
      // The attempt-level failure arrives second and must not displace the reason no retry heals.
      const host = test.ctx.agentTeam as unknown as HostSeam
      host.diagnostics.set(key, 'runtime', 'the live runtime could not be composed for this address')
      const view = viewOf()
      expect(view.availability).toBe('active')
      expect(view.presence).toBe('error')
      expect(view.diagnostic?.class).toBe('preset-composition')
      expect(view.strategy, 'the attempt-level failure does not add a second entry').toBe('resume')
    } finally {
      for (const entry of saved) generations.set(entry[0], entry[1])
    }
  })

  it('keeps a real activation failure on the lifecycle it always had', () => {
    // A failed activation abandons its handle before it sets the slot, so this address has no
    // live Agent: the projection answers from the activation failure itself, never as an
    // active address that merely looks broken.
    const status = projectWorkspaceExecution({
      workspaceId: 'workspace:probe' as never,
      memberState: 'enabled',
      binding: { memberId: 'member:probe' as never, workspaceId: 'workspace:probe' as never, currentSessionId: 'session:probe' as never, generation: 1, state: 'active' },
      actualStatus: undefined,
      rollover: false,
      diagnostics: { activation: { class: 'activation', detail: 'activation is unavailable: the preset refused to load' } },
      noticeStop: undefined,
    })
    expect(status.availability).toBe('unavailable')
    expect(status.presence).toBe('unavailable')
    expect(status.diagnostic?.class).toBe('activation')
  })

  it('still names the retry for a failure a retry heals in place', async () => {
    const { test, team, key, viewOf } = await address('f466-healable')
    const host = test.ctx.agentTeam as unknown as HostSeam
    host.diagnostics.set(key, 'runtime', 'the live runtime could not be composed for this address')

    const view = viewOf()
    expect(view.presence).toBe('error')
    expect(view.diagnostic?.class).toBe('runtime')
    expect(view.strategy, 'a runtime failure is one a retry heals in place').toBe('resume')
  })

  it('still names the retry for a stopped notification', async () => {
    const { test, team, key, viewOf, rowOf } = await address('f466-stop')
    const owner = team['notificationOwnerFor'](key)
    if (owner === undefined) throw new Error('no notification owner for the address')
    const ticket = team['notifications'].beginVerification(owner, 'flush')
    expect(ticket.fail({ detail: 'flush confirmed no durability listener: queued notices are not durable', occurredAt: new Date().toISOString() })).toBe(true)
    ticket.end()
    await vi.waitFor(() => {
      if (rowOf().diagnostic?.class !== 'notification-stopped') throw new Error('the stop has not surfaced yet')
    })

    const view = viewOf()
    expect(view.diagnostic?.class).toBe('notification-stopped')
    expect(view.strategy, 'a stopped notice path is recovered by an explicit retry').toBe('resume')
  })

  it('names a lost composition on the address that lost it, never on another address of the Member', async () => {
    // Two live Generations for one Member is a product state: a joined Workspace gets its own
    // Agent through the public entry. The row answers per address, so the reason it prints must
    // belong to the Agent running there, not to the origin one it happens to hold a key for.
    const adapter = new ScriptedAdapter()
    adapter.enqueue(textResponse('Acknowledged.'))
    const test = await realHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    const barrier = await driveClaimRejectBarrier(test, 'f466-two-addresses')
    await test.teamFiber.dispose()
    await test.ctx.plugin(AgentTeam)
    const team = test.ctx.agentTeam as unknown as Record<string, any>
    const origin = test.workspaceId
    const beta = WorkspaceId('workspace:f466-beta')
    test.workspaces.set(beta, { id: beta, path: test.checkout, attachSession: async () => {} })
    const memberId = barrier.memberId as AgentTeamMemberId
    await test.ctx.agentTeam.joinWorkspace({ requestId: requestId('f466-beta-join'), workspaceId: beta, memberId })
    await test.ctx.agentTeam.recoverMember({ requestId: requestId('f466-beta-activate'), workspaceId: beta, memberId })
    expect(team['executionHandleAt']({ memberId, workspaceId: beta })?.agent,
      'the second address runs its own Agent').toBeDefined()

    const originAgent = team['executionHandleOfMember'](memberId)?.agent
    expect(originAgent, 'the origin address still runs its own Agent').toBeDefined()
    // Only the origin loses its composition; the second address keeps its own.
    test.presets.orphaned.add(originAgent.ctx)
    // A second reason on the same address, so the row really carries the list: with a single
    // blocker the row omits the list entirely and a wrong first reason could hide behind that.
    const host = test.ctx.agentTeam as unknown as HostSeam
    host.diagnostics.set({ memberId, workspaceId: origin } as never, 'runtime', 'the provider failed this turn')

    const rowOf = (workspaceId: unknown) => test.ctx.agentTeam.membersForClient({ workspaceId: workspaceId as never })
      .find(status => status.member.memberId === memberId)!
    const originRow = rowOf(origin)
    const betaRow = rowOf(beta)
    expect(originRow.diagnostic?.class, 'the address that lost its composition names it').toBe('preset-composition')
    expect(originRow.diagnostics?.length, 'and carries the list that proves the plural is on').toBeGreaterThan(1)
    expect(betaRow.diagnostic?.class, 'the address that lost nothing answers with its own reason').toBe('runtime')
    const betaReasons = (betaRow.diagnostics ?? [betaRow.diagnostic!]).map(entry => entry?.class)
    expect(betaReasons, 'and never with the other address reason').not.toContain('preset-composition')
  })
})

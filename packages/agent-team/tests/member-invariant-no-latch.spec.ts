import * as agentTeamInvariant from '../src/invariant.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { realHarness, ScriptedAdapter, waitFor, requestId } from './helpers/member-harness.ts'

/**
 * A divergence latched by the post-commit recheck surfaces twice: as the `logger.error` line where it is
 * detected, and as an `AgentTeamInvariantError` on the next commit. Both cells swap the address for real
 * first — a cell that never swapped would pass without proving anything. The swap here is a Binding
 * transition (`team/member-binding-recycled`); the `team/member-session-*` kinds are replay-only.
 */
describe('a committed Binding swap never latches a divergence', () => {
  const boots: Array<() => Promise<void>> = []
  afterEach(async () => {
    for (const dispose of boots.splice(0).reverse()) await dispose()
    vi.restoreAllMocks()
  })

  const seeded = async () => {
    const adapter = new ScriptedAdapter()
    const boot = await realHarness(adapter)
    boots.push(() => boot.dispose())
    const { ctx, workspaceId } = boot
    const member = await ctx.agentTeam.addMember({ requestId: requestId('latch-add'), workspaceId,
      handle: 'latch', description: 'Swaps twice', presetId: 'team-member', projectRefs: [] })
    const memberId = String(member.status.member.memberId)
    await waitFor(() => ctx.agentTeam.executionBinding(memberId as never, workspaceId as never)?.currentSessionId)
    await ctx.plugin(agentTeamInvariant)
    const management = (ctx.agentTeam as unknown as {
      contextManagement: { requestRecycle: (key: never, member: never) => Promise<void> }
    }).contextManagement
    const session = () => String(ctx.agentTeam.executionBinding(memberId as never, workspaceId as never)!.currentSessionId)
    /** One committed generation swap, through the same entry the Host uses. */
    const swap = async (id: string) => {
      const from = session()
      const current = ctx.agentTeam.members().find(entry => String(entry.member.memberId) === memberId)!.member
      await management.requestRecycle({ memberId, workspaceId } as never, { ...current, sessionId: from } as never).catch(() => {})
      return waitFor(() => {
        const bound = session()
        if (bound === from) throw new Error('the address has not swapped yet')
        return bound
      })
    }
    return { ctx, workspaceId, memberId, swap, session }
  }

  it('logs no divergence once the post-commit recheck has drained', async () => {
    const { ctx, swap } = await seeded()
    const errors: string[] = []
    vi.spyOn(ctx.logger, 'error').mockImplementation((...args: unknown[]) => { errors.push(args.map(String).join(' ')) })

    const first = await swap('latch-swap-a')
    expect(first, 'the cell is only meaningful if the address really swapped').toBeTruthy()

    // The recheck is armed with setImmediate: drain one turn so it runs before the assertion.
    await new Promise(resolve => setImmediate(resolve))
    expect(errors, 'a completed swap must not lock a divergence').toEqual([])
  })

  it('lets the next commit through after a second swap', async () => {
    const { ctx, workspaceId, swap } = await seeded()
    await swap('latch-swap-1')
    await new Promise(resolve => setImmediate(resolve))
    await swap('latch-swap-2')
    await new Promise(resolve => setImmediate(resolve))

    // A settled write of its own: another Member with a fresh request id, so the idempotent path cannot answer.
    await expect(ctx.agentTeam.addMember({ requestId: requestId('latch-after'), workspaceId,
      handle: 'after', description: 'Committed after two swaps', presetId: 'team-member', projectRefs: [] }))
      .resolves.toBeDefined()
  })
})

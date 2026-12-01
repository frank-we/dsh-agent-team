/**
 * Card #11: inside `activateMember` the address is fixed once at the entry
 * (`const key = options?.address ?? …`), and the activation lease must judge
 * *that* address. `:4788` fed the lease an origin-gated read, so on a second
 * address the "a mounted handle must be this very Agent" half of
 * `activationLeaseHeld` was vacuous: what the store held there was never asked.
 *
 * The cells measure the shipped journey, not the accessors: an activation that
 * reaches the post-install recheck after the address was taken over must abandon
 * rather than publish itself onto someone else's address.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

/** The one Host surface these cells spy on, and the cause each notice carries. */
type NotifyMemberSurface = { notifyMember: (...args: unknown[]) => void }

const activationCause = (args: readonly unknown[]): boolean =>
  (args[1] as { kind?: string } | undefined)?.kind === 'activation'

const boots: MemberBootResult[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:activation-guard-beta')

/** One Member on its origin, plus a second Workspace it participates in with a committed Binding. */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 12; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `activation guard ${tag}`, description: 'activation guard',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:activation-guard-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')
  const owners = team['executionOwners'] as WorkspaceExecutionOwners

  const recover = async (key: WorkspaceExecutionKey, suffix: string): Promise<void> => {
    await team.recoverMember({ requestId: requestId(`${tag}-recover-${suffix}`), memberId, workspaceId: key.workspaceId })
    const handle = owners.lookup(key)?.handle
    if (handle !== undefined && handle.agent.status !== 'idle') await handle.agent.whenIdle()
    await Promise.resolve()
  }

  return {
    adapter, harness, team, ledger, memberId, owners, originHandle, recover,
    originKey: { memberId, workspaceId: harness.workspaceId } as WorkspaceExecutionKey,
    betaKey: { memberId, workspaceId: beta } as WorkspaceExecutionKey,
  }
}

/**
 * Take the second address over with another Agent at the one await between the
 * install and the lease recheck, and count what the activation publishes after it.
 *
 * The swap is a barrier, not a race: it happens inside one named await, so the
 * recheck below always runs after it. `remove` then `install` is the store's own
 * way to change who holds an address — `install` alone refuses a second occupant.
 */
async function takeoverThenActivate(tag: string) {
  const w = await world(tag)
  const notifyMember = vi.spyOn(w.team as unknown as NotifyMemberSurface, 'notifyMember')
  const mountMemoryPlugin = vi.spyOn(w.team as unknown as { mountMemoryPlugin: () => Promise<void> }, 'mountMemoryPlugin')
  let swapped = false
  mountMemoryPlugin.mockImplementation(async () => {
    if (swapped) return
    const betaNow = w.owners.lookup(w.betaKey)?.handle
    const originNow = w.owners.lookup(w.originKey)?.handle
    if (betaNow === undefined || originNow === undefined) return
    w.owners.removeExact(w.betaKey, betaNow)
    w.owners.removeExact(w.originKey, originNow)
    w.owners.install(w.betaKey, originNow)
    swapped = true
  })
  await w.recover(w.betaKey, 'activate')
  const betaHandle = w.owners.lookup(w.betaKey)?.handle
  if (betaHandle !== undefined && betaHandle.agent.status !== 'idle') await betaHandle.agent.whenIdle()
  await Promise.resolve()
  return {
    w, swapped, betaHandle,
    activationNotices: notifyMember.mock.calls.filter(args => activationCause(args)).length,
  }
}

it('格 1: an activation whose address was taken over abandons at the recheck, and never notifies', async () => {
  const taken = await takeoverThenActivate('taken')
  expect(taken.swapped, 'the fixture really moved the second address to another Agent').toBe(true)
  expect(taken.betaHandle, 'the address holds the Agent that took it over, untouched by the abort').toBe(taken.w.originHandle)
  // The reading under test: this activation no longer owns the address, so it
  // publishes nothing. Before the fix the lease never asked what the address
  // held, and the activation notified the Agent of a generation it had lost.
  expect(taken.activationNotices, 'a lost address publishes no activation notice').toBe(0)

  // Control: on the same journey without the takeover the count reads 1 — so the
  // 0 above is a refusal, not an instrument that never counts.
  const untouched = await world('untouched')
  const spy = vi.spyOn(untouched.team as unknown as NotifyMemberSurface, 'notifyMember')
  await untouched.recover(untouched.betaKey, 'activate')
  expect(spy.mock.calls.filter(args => activationCause(args)).length,
    'control: this counter reads a notice on a run that publishes one').toBe(1)
}, 120_000)

it('格 2: the origin journey is unchanged — one activation notice, one operator steer, same handle', async () => {
  const w = await world('origin-unchanged')
  const notifyMember = vi.spyOn(w.team as unknown as NotifyMemberSurface, 'notifyMember')
  await w.recover(w.betaKey, 'activate')
  expect(notifyMember.mock.calls.filter(args => activationCause(args)).length,
    'the second address activates exactly once when nobody takes it over').toBe(1)

  // The origin address: the same activation entry, keyed at the origin, still ends
  // with the very Agent it started with. This is the protection reading — it is
  // equal on the base head and on this one, so it cannot red on its own; its
  // discriminating knife is `liveAgent: {} as never` at `:4788`, which makes the
  // lease refuse every activation, including the origin one, and reds this cell.
  const originBefore = w.owners.lookup(w.originKey)?.handle
  await w.recover(w.originKey, 'steer')
  expect(w.owners.lookup(w.originKey)?.handle, 'the origin address keeps the very same Agent').toBe(originBefore)
  expect(w.owners.lookup(w.originKey)?.handle, 'and it is the Agent the Member started on').toBe(w.originHandle)
}, 120_000)
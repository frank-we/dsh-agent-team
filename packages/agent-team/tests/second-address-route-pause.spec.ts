/**
 * Card #13: the route-admission pause face on a Member's second address.
 *
 * Nothing in the repository ever produced a route pause away from the origin
 * address, so the two reads inside `onPause` (`:4899` lease argument, `:4907`
 * presence) had no world to answer in. This file builds that world from the
 * capacity side — the metered input plus its output allowance exceeding the
 * frozen route's context window — and measures what those two reads do there.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitForIdle } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

/**
 * Record the `liveAgent` argument of every activation-lease review. The wrapper
 * delegates to the shipped predicate, so no cell's behaviour changes: only the
 * argument this file is about is kept.
 */
const leaseArguments = vi.hoisted(() => [] as Array<boolean>)
vi.mock('../src/member-route-admission.ts', async importOriginal => {
  const real = await importOriginal<typeof import('../src/member-route-admission.ts')>()
  return {
    ...real,
    activationLeaseHeld: (facts: Parameters<typeof real.activationLeaseHeld>[0]) => {
      leaseArguments.push(facts.liveAgent !== undefined)
      return real.activationLeaseHeld(facts)
    },
  }
})

const boots: MemberBootResult[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const BETA_SESSION = SessionId('session:pause-face-beta')

/** One Member on its origin, plus a second Workspace it participates in with a committed Binding. */
async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 16; index += 1) adapter.enqueue(textResponse('noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `pause face ${tag}`, description: 'pause face',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const ledger = team['ledger'] as AgentTeamLedger
  const originHandle = originExecutionFixture(team, memberId).read()!
  await originHandle.agent.whenIdle()

  const beta = WorkspaceId(`workspace:pause-face-${tag}`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/beta`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })
  if (originHandle.agent.status !== 'idle') await originHandle.agent.whenIdle()
  const created = await ledger.createExecutionBinding({
    requestId: requestId(`${tag}-bind`), actor: agentTeamHostActor(), memberId,
    workspaceId: beta, sessionId: BETA_SESSION,
  })
  if (!created.committed) throw new Error('the second address holds no committed Binding')
  const owners = team['executionOwners'] as WorkspaceExecutionOwners
  const diagnostics = team['diagnostics'] as {
    read(key: WorkspaceExecutionKey): { routePause?: { class?: string; detail?: string } } | undefined
  }
  return {
    adapter, harness, team, ledger, memberId, owners, originHandle, diagnostics,
    originKey: { memberId, workspaceId: harness.workspaceId } as WorkspaceExecutionKey,
    betaKey: { memberId, workspaceId: beta } as WorkspaceExecutionKey,
  }
}

/**
 * Shrink the capacity the admission meters against, leaving every other model
 * fact real: the pause then comes from the capacity side, not from a target
 * change (a Member-level target never reaches a second address).
 */
function shrinkCapacity(harness: MemberBootResult, contextWindow: number): void {
  const llm = harness.ctx.get('llm') as unknown as {
    resolveModelInfo: (...args: never[]) => Promise<{ context?: { contextWindow?: number } }>
  }
  const real = llm.resolveModelInfo.bind(llm)
  vi.spyOn(llm, 'resolveModelInfo').mockImplementation(async (...args: never[]) => {
    const info = await real(...args)
    return { ...info, context: { ...info.context, contextWindow } }
  })
}

/** One turn at one address: its own presence emissions, and whether it ended paused. */
async function turnAt(
  w: Awaited<ReturnType<typeof world>>,
  key: WorkspaceExecutionKey,
  text: string,
): Promise<{ presenceEmits: number; paused: boolean; requests: number }> {
  const emitPresence = vi.spyOn(
    w.team as unknown as { emitPresenceChanged: (workspaceId: unknown) => void }, 'emitPresenceChanged')
  emitPresence.mockClear()
  const agent = w.owners.lookup(key)?.handle.agent
  if (agent === undefined) throw new Error('that address holds no live Agent')
  if (agent.status !== 'idle') await agent.whenIdle()
  const before = w.adapter.requests.length
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await waitForIdle(w.harness.ctx, agent)
  await (w.team as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters()
  return {
    presenceEmits: emitPresence.mock.calls.length,
    paused: w.diagnostics.read(key)?.routePause !== undefined,
    requests: w.adapter.requests.length - before,
  }
}

it('格 1: a capacity pause really happens at the second address and nowhere else', async () => {
  const w = await world('capacity')
  await w.team.recoverMember({ requestId: requestId('capacity-activate'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  const beta = w.owners.lookup(w.betaKey)?.handle
  expect(beta, 'the second address holds a live Agent before the pause').toBeDefined()
  if (beta !== undefined && beta.agent.status !== 'idle') await beta.agent.whenIdle()

  shrinkCapacity(w.harness, 4_000)
  const atBeta = await turnAt(w, w.betaKey, 'a turn at the second address')
  expect(atBeta.paused, 'the second address records the pause').toBe(true)
  expect(w.diagnostics.read(w.betaKey)?.routePause?.class, 'and it is the admission pause, not another slot')
    .toBe('route-admission-paused')
  expect(atBeta.requests, 'a paused turn dispatches no request at all').toBe(0)
  expect(w.diagnostics.read(w.originKey)?.routePause, 'the origin address is untouched by it').toBeUndefined()

  // The positive control for the injection itself: the same capacity at the origin
  // pauses the origin turn too. Without it, "beta paused" could be a fixture that
  // pauses everything for an unrelated reason.
  const atOrigin = await turnAt(w, w.originKey, 'a turn at the origin address')
  expect(atOrigin.paused, 'control: the same injection pauses the origin turn as well').toBe(true)
}, 120_000)

it('格 2: the pause is projected once more than an ordinary turn, at every address of the Member', async () => {
  const w = await world('presence')
  await w.team.recoverMember({ requestId: requestId('presence-activate'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  const beta = w.owners.lookup(w.betaKey)?.handle
  if (beta !== undefined && beta.agent.status !== 'idle') await beta.agent.whenIdle()

  // The ordinary round is this cell's own baseline: it is what the same turn emits
  // when nothing pauses, so the delta below belongs to the pause and not to "the
  // endpoint emits something".
  const ordinary = await turnAt(w, w.betaKey, 'an ordinary turn at the second address')
  expect(ordinary.paused, 'the baseline turn does not pause').toBe(false)
  expect(ordinary.requests, 'and it really ran').toBeGreaterThan(0)

  shrinkCapacity(w.harness, 4_000)
  const paused = await turnAt(w, w.betaKey, 'a turn at the second address')
  expect(paused.paused, 'the metered turn pauses').toBe(true)
  // The pause emits one extra member round: `emitMemberPresenceChanged` walks every
  // Workspace the Member participates in, so the extra round is one endpoint per
  // address. What is measured is one named round — the pause's own — not "some emit
  // happened": the endpoint already emits on the baseline turn, so a bare "> 0"
  // would pass without any of this work.
  //
  // The `+ 2` encodes this fixture's shape, not a rule: this Member participates in
  // exactly two Workspaces (its origin and the second address). A future world with
  // a third address makes this cell fail rather than merely weaken — a false red,
  // which is the safe direction, and the fix then is the number, not the assertion.
  expect(paused.presenceEmits, 'the pause adds exactly one member round over the baseline turn')
    .toBe(ordinary.presenceEmits + 2)
}, 120_000)

it('格 3: the pause lease review stops reading a missing handle at the second address', async () => {
  const w = await world('lease-argument')
  await w.team.recoverMember({ requestId: requestId('lease-activate'), memberId: w.memberId, workspaceId: w.betaKey.workspaceId })
  const beta = w.owners.lookup(w.betaKey)?.handle
  if (beta !== undefined && beta.agent.status !== 'idle') await beta.agent.whenIdle()

  shrinkCapacity(w.harness, 4_000)
  leaseArguments.length = 0
  const paused = await turnAt(w, w.betaKey, 'a turn at the second address')
  expect(paused.paused, 'the turn under measure really paused').toBe(true)
  // This cell answers one question only: whether the lease was handed the live
  // Agent of this address instead of `undefined`. It does NOT answer "the lease
  // refused what it should refuse" — at a pause the live Agent IS the captured
  // one, so the verdict passes either way. Written as an argument reading so that
  // nobody later reads it as a refusal.
  expect(leaseArguments.length, 'the lease review ran during the paused turn').toBeGreaterThan(0)
  // `every`, not `some`: within one turn every review reads the same address through
  // the same read, so the two agree here — and in the one world where they diverge
  // (an origin review slipping into the window, where For ≡ At answers a handle)
  // `some` would pass while `every` fails, which is the reading this cell wants.
  expect(leaseArguments.every(defined => defined), 'and none of them read the address as empty')
    .toBe(true)
}, 120_000)
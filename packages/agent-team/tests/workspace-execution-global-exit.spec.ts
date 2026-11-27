/**
 * The two global exits of the one execution store.
 *
 * S3 in issue 50: a live execution handle is filed by Member AND Workspace, so
 * one Member can own two entries. Both cells below state the contract, not the
 * current behaviour: a Host unload releases every owned address and waits for
 * each disposal, and a Member-level exit releases every address that Member
 * owns. Where an exit has to capture its set once, the membership of that set
 * is what the cells read.
 *
 * Every observation below is flattened to a string or a boolean before it is
 * compared: a live handle reaches an Agent and its Context, and the failure
 * formatter cannot print one — a rich object turns a real red into a formatter
 * crash, which is not a judgement about the store.
 */

import { afterEach, expect, it, vi } from 'vitest'

import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { WorkspaceExecutionKey, WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** One real Member with its real origin entry, plus the store the Host files it in. */
async function scene(tag: string) {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `global exit ${tag}`, description: 'global exit',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const origin = fixture.read()!
  // The one store the Host owns, reached the way its own exits reach it.
  const owners: WorkspaceExecutionOwners = team['executionOwners']
  const originKey: WorkspaceExecutionKey = { memberId, workspaceId: fixture.key.workspaceId }
  // A second address for the SAME Member. It is not a Binding and grants no
  // execution: it is the store's own key space, which the old one had no room for.
  const secondKey: WorkspaceExecutionKey = { memberId, workspaceId: WorkspaceId('workspace:second-address') }
  /** The addresses this Member is filed under, as flat strings the failure formatter can print. */
  const addresses = (): string[] => owners.entries(memberId).map(entry => String(entry.key.workspaceId)).sort()
  return { harness, team, memberId, fixture, origin, owners, originKey, secondKey, addresses }
}

/** The two questions one held disposer answers: was it reached, and did the exit wait for it? */
function holdDispose(handle: { dispose: () => Promise<void> }) {
  const real = handle.dispose.bind(handle)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let reached = false
  const held = vi.spyOn(handle, 'dispose').mockImplementation(async () => {
    await real()
    reached = true
    entered.resolve()
    await release.promise
  })
  return { entered, release, held, reached: (): boolean => reached }
}

it('S3-M1: a Member-level exit releases every address the Member owns', async () => {
  const s = await scene('member-exit')
  const second = await s.harness.ctx.agents.create({ sessionId: SessionId('session:second-address') })
  const disposedOrigin = vi.spyOn(s.origin, 'dispose')
  const secondDispose = holdDispose(second)
  // The exit is read while the second address's own disposer is held: a Member
  // exit that owns this address cannot have settled before that disposal returns.
  let exitSettled = false
  const settled = Promise.withResolvers<void>()
  let exit: Promise<unknown> | undefined
  try {
    s.owners.install(s.secondKey, second)
    // The precondition the old key space could not express at all.
    expect(s.addresses(), 'one Member really holds two addresses')
      .toEqual([String(s.harness.workspaceId), String(s.secondKey.workspaceId)].sort())

    exit = s.team.suspendMember({ requestId: requestId('member-exit-suspend'), memberId: s.memberId })
      .then(() => { exitSettled = true; settled.resolve() })
    const outcome = await Promise.race([
      secondDispose.entered.promise.then(() => 'entered' as const),
      settled.promise.then(() => 'settled' as const),
      new Promise<'deadlock'>(resolve => { setTimeout(() => resolve('deadlock'), 10_000) }),
    ])
    // The contract: this exit owns the second address too, so it reaches it and
    // waits for its disposal instead of settling first.
    expect(outcome, 'the Member exit reaches the second address and disposes it').toBe('entered')
    expect(exitSettled, 'the Member exit waits for that disposal').toBe(false)
    secondDispose.release.resolve()
    await exit

    expect(disposedOrigin, 'the origin entry is disposed once').toHaveBeenCalledTimes(1)
    expect(secondDispose.held, 'the second entry is disposed once').toHaveBeenCalledTimes(1)
    expect(s.addresses(), 'the Member owns no address after its exit').toEqual([])
    expect(s.harness.ctx.agents.get(s.origin.agent.session.id) === undefined, 'the origin Agent is released').toBe(true)
    expect(s.harness.ctx.agents.get(second.agent.session.id) === undefined, 'the second Agent is released').toBe(true)
  } finally {
    secondDispose.release.resolve()
    await exit?.catch(() => undefined)
    if (s.owners.lookup(s.secondKey) !== undefined) s.owners.removeExact(s.secondKey, second)
    if (s.harness.ctx.agents.get(second.agent.session.id) !== undefined) await second.dispose()
  }
}, 60_000)

it('S3-M0: the same Member exit with no second address releases its one entry', async () => {
  const s = await scene('member-exit-control')
  const disposedOrigin = vi.spyOn(s.origin, 'dispose')
  expect(s.addresses(), 'the control owns exactly the origin address').toEqual([String(s.harness.workspaceId)])

  await s.team.suspendMember({ requestId: requestId('member-exit-control-suspend'), memberId: s.memberId })

  expect(disposedOrigin, 'the legal exit disposes its one entry').toHaveBeenCalledTimes(1)
  expect(s.addresses()).toEqual([])
  expect(s.harness.ctx.agents.get(s.origin.agent.session.id) === undefined, 'the legal exit releases its Agent').toBe(true)
}, 60_000)

it('S3-U1: a Host unload releases every owned address and waits for each disposal', async () => {
  const s = await scene('unload')
  const second = await s.harness.ctx.agents.create({ sessionId: SessionId('session:unload-second') })
  const disposedOrigin = vi.spyOn(s.origin, 'dispose')
  const secondDispose = holdDispose(second)
  let unloadSettled = false
  const settled = Promise.withResolvers<void>()
  let unload: Promise<unknown> | undefined
  try {
    s.owners.install(s.secondKey, second)
    expect(s.addresses(), 'the unload really has two addresses to release').toHaveLength(2)
    unload = s.harness.teamFiber.dispose().then(() => { unloadSettled = true; settled.resolve() })
    // The race is between the exit reaching this address and the exit finishing:
    // no wall-clock threshold decides it.
    const outcome = await Promise.race([
      secondDispose.entered.promise.then(() => 'entered' as const),
      settled.promise.then(() => 'settled' as const),
      new Promise<'deadlock'>(resolve => { setTimeout(() => resolve('deadlock'), 10_000) }),
    ])
    expect(outcome, 'the unload reaches the second address and disposes it').toBe('entered')
    expect(unloadSettled, 'the unload is still waiting on the second address\'s own disposer').toBe(false)
    secondDispose.release.resolve()
    await unload
    expect(unloadSettled, 'the unload settles once every disposal returned').toBe(true)
    expect(disposedOrigin, 'the origin entry is disposed once').toHaveBeenCalledTimes(1)
    expect(secondDispose.held, 'the second entry is disposed once').toHaveBeenCalledTimes(1)
    expect(s.owners.entries().length, 'the store owns nothing after the unload').toBe(0)
    expect(s.harness.ctx.agents.get(s.origin.agent.session.id) === undefined, 'the origin Agent is released').toBe(true)
    expect(s.harness.ctx.agents.get(second.agent.session.id) === undefined, 'the second Agent is released').toBe(true)
  } finally {
    secondDispose.release.resolve()
    await unload?.catch(() => undefined)
  }
}, 60_000)

it('S3-U2: a Host unload removes exactly the entries it disposed, not what the address holds when it finishes', async () => {
  const s = await scene('unload-replacement')
  const real = s.origin.dispose.bind(s.origin)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let disposedTimes = 0
  // Held AFTER the real disposal returned: the entry is still filed while the
  // unload waits, which is exactly the window a successor can land in.
  const heldOrigin = vi.spyOn(s.origin, 'dispose').mockImplementation(async () => {
    disposedTimes += 1
    await real()
    entered.resolve()
    await release.promise
  })
  const replacement = await s.harness.ctx.agents.create({ sessionId: SessionId('session:unload-replacement') })
  const replacementDisposed = vi.spyOn(replacement, 'dispose')
  let unload: Promise<unknown> | undefined
  try {
    unload = s.harness.teamFiber.dispose()
    await entered.promise
    // The successor lands at the same address while the unload waits: the entry
    // that is still filed leaves by its own exact handle, then this one installs.
    s.fixture.inject(replacement)
    expect(s.owners.lookup(s.originKey)?.handle === replacement, 'the successor really is the entry under this address').toBe(true)
    release.resolve()
    await unload

    expect(disposedTimes, 'the unload disposed exactly the entry it captured').toBe(1)
    // The contract: removal must be the capture that was disposed, never a fresh
    // read of the address — a successor nobody disposed is not a released resource.
    expect(s.owners.lookup(s.originKey)?.handle === replacement,
      'the unload does not remove an entry it never disposed').toBe(true)
    expect(replacementDisposed, 'and it does not dispose it either').not.toHaveBeenCalled()
    expect(s.harness.ctx.agents.get(replacement.agent.session.id) === replacement.agent,
      'the successor Agent is still live and still filed').toBe(true)
  } finally {
    release.resolve()
    await unload?.catch(() => undefined)
    if (s.owners.lookup(s.originKey) !== undefined) s.owners.removeExact(s.originKey, replacement)
    if (s.harness.ctx.agents.get(replacement.agent.session.id) !== undefined) await replacement.dispose()
    heldOrigin.mockRestore()
  }
}, 60_000)

it('S3-U2 control: the same held window with no successor leaves the store empty', async () => {
  const s = await scene('unload-replacement-control')
  const real = s.origin.dispose.bind(s.origin)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let disposedTimes = 0
  const heldOrigin = vi.spyOn(s.origin, 'dispose').mockImplementation(async () => {
    disposedTimes += 1
    await real()
    entered.resolve()
    await release.promise
  })
  let unload: Promise<unknown> | undefined
  try {
    unload = s.harness.teamFiber.dispose()
    await entered.promise
    expect(s.owners.lookup(s.originKey)?.handle === s.origin, 'with no successor the address still holds the captured entry').toBe(true)
    release.resolve()
    await unload

    expect(disposedTimes, 'the same window disposes the captured entry once').toBe(1)
    expect(s.owners.entries().length, 'with no successor the unload leaves nothing behind').toBe(0)
    expect(s.harness.ctx.agents.get(s.origin.agent.session.id) === undefined, 'and releases its Agent').toBe(true)
  } finally {
    release.resolve()
    await unload?.catch(() => undefined)
    heldOrigin.mockRestore()
  }
}, 60_000)

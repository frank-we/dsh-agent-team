/**
 * The origin caller key, fixed where it is captured: the retire window.
 *
 * K2 in issue 49: while `retireMemberGeneration` waits for the captured
 * disposer, the same key may already hold a successor. The cleanup that follows
 * must remove the exact captured handle, never "whatever this Member holds now".
 *
 * The two cells are one real scene, one variable: whether a same-key replacement
 * is injected inside the dispose window. The legal exit (no replacement) must stay
 * green, so the successor cell is not passing on a scene that cannot retire.
 */

import { afterEach, expect, it, vi } from 'vitest'

import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdBrand } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { OriginExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** The Host's own succession entry, reached the way #48's guards reach it. */
interface HostInternals {
  executionHandleFor: (key: { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId }) => AgentHandle | undefined
  retireMemberGeneration: (
    key: { readonly memberId: AgentTeamMemberId; readonly workspaceId: WorkspaceId },
    active: unknown,
    previousSessionId: SessionIdBrand,
  ) => Promise<void>
  drainRouteWriters: () => Promise<void>
}

interface Subject {
  readonly harness: MemberBootResult
  readonly host: HostInternals
  readonly memberId: AgentTeamMemberId
  readonly fixture: OriginExecutionFixture
  readonly captured: AgentHandle
}

/** One real Member on its real origin entry, converged to a true idle boundary. */
async function subject(tag: string): Promise<Subject> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `origin key ${tag}`, description: 'origin caller key',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const memberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const captured = fixture.read()!
  await captured.agent.whenIdle()
  const host = team as unknown as HostInternals
  await host.drainRouteWriters()
  return { harness, host, memberId, fixture, captured }
}

/**
 * Hold the real disposer after it completes, so the retire caller is inside the
 * window its cleanup runs in. Returns the spy and the two gates.
 */
function holdDispose(captured: AgentHandle) {
  const real = captured.dispose.bind(captured)
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const retired = vi.spyOn(captured, 'dispose').mockImplementation(async () => {
    await real()
    entered.resolve()
    await release.promise
  })
  return { entered, release, retired }
}

it('K2: a retired captured handle cannot delete the same-key successor that replaced it', async () => {
  const s = await subject('retire-successor')
  const { entered, release, retired } = holdDispose(s.captured)
  const ledger = s.harness.ctx.agentTeam['ledger']!
  const held = ledger.executionBindingOf(s.memberId, s.harness.workspaceId)
  const operations = ledger.status().operationCount
  let replacement: AgentHandle | undefined
  let operation: Promise<void> | undefined
  try {
    // The first parameter is the Member today; the dev changes it to `s.fixture.key`
    // and nothing else in this cell moves.
    operation = s.host.retireMemberGeneration(s.fixture.key, s.captured,
      s.captured.agent.session.id)
    await entered.promise
    // The same key already holds a successor while the retire is still waiting.
    replacement = await s.harness.ctx.agents.create({ sessionId: SessionId('session:key-replacement') })
    s.fixture.inject(replacement)
    expect(s.fixture.read() === replacement, 'the successor really is the entry under this key').toBe(true)
    release.resolve()
    await operation

    expect(s.fixture.read() === replacement, 'a retired captured handle cannot delete its successor').toBe(true)
    expect(s.harness.ctx.agents.get(s.captured.agent.session.id), 'the captured Agent is really released').toBeUndefined()
    expect(retired).toHaveBeenCalledTimes(1)
    expect(ledger.executionBindingOf(s.memberId, s.harness.workspaceId),
      'the durable Binding is not rewritten by the cleanup').toEqual(held)
    expect(ledger.status().operationCount, 'no durable ledger operation was written').toBe(operations)
  } finally {
    // Release the hold first, then let the retire itself finish, and only then clean the
    // object this cell created: abandoning it mid-window would leave the caller waiting on
    // a promise nobody resolves, and disposing early would dispose a successor under test.
    release.resolve()
    await operation?.catch(() => undefined)
    if (replacement !== undefined && s.harness.ctx.agents.get(replacement.agent.session.id) !== undefined) {
      await replacement.dispose()
    }
  }
}, 60_000)

it('K2 control: the same window with no successor retires the generation cleanly', async () => {
  const s = await subject('retire-legal')
  const { entered, release, retired } = holdDispose(s.captured)
  const ledger = s.harness.ctx.agentTeam['ledger']!
  const operations = ledger.status().operationCount
  let operation: Promise<void> | undefined
  try {
    operation = s.host.retireMemberGeneration(s.fixture.key, s.captured,
      s.captured.agent.session.id)
    await entered.promise
    expect(s.fixture.read() === s.captured, 'with no successor the captured entry is what the key holds').toBe(true)
    release.resolve()
    await operation

    expect(s.fixture.read() === undefined, 'the retired generation leaves no entry behind').toBe(true)
    expect(s.harness.ctx.agents.get(s.captured.agent.session.id), 'the captured Agent is released').toBeUndefined()
    expect(retired).toHaveBeenCalledTimes(1)
    expect(ledger.status().operationCount, 'the legal exit writes no durable ledger operation').toBe(operations)
  } finally {
    release.resolve()
    await operation?.catch(() => undefined)
  }
}, 60_000)

it('K3: injecting a successor never disposes the object the fixture was handed', async () => {
  const s = await subject('inject-no-dispose')
  const ledger = s.harness.ctx.agentTeam['ledger']!
  const held = ledger.executionBindingOf(s.memberId, s.harness.workspaceId)
  const operations = ledger.status().operationCount
  const disposed = vi.spyOn(s.captured, 'dispose')
  const replacement = await s.harness.ctx.agents.create({ sessionId: SessionId('session:key-injected') })
  try {
    s.fixture.inject(replacement)
    expect(s.fixture.read() === replacement, 'the injected successor is the entry').toBe(true)
    expect(disposed, 'an injection never disposes anything').not.toHaveBeenCalled()
    expect(s.harness.ctx.agents.get(s.captured.agent.session.id),
      'the registry still holds the captured Agent').toBe(s.captured.agent)
    expect(ledger.executionBindingOf(s.memberId, s.harness.workspaceId)).toEqual(held)
    expect(ledger.status().operationCount, 'no ledger operation was written').toBe(operations)
  } finally {
    s.fixture.inject(s.captured)
    await replacement.dispose()
  }
  expect(disposed, 'the round trip never disposed the real handle').not.toHaveBeenCalled()
  expect(s.fixture.read() === s.captured, 'the captured handle is restored exactly').toBe(true)
}, 60_000)

it('K1: the explicit origin address finds the captured handle and refuses another Workspace', async () => {
  const s = await subject('key-address')

  // The address its durable row names is the one that answers, and it answers with the
  // very object the Host captured — not a fresh lookup that happens to be equal.
  expect(s.host.executionHandleFor(s.fixture.key) === s.captured,
    'the origin address resolves to the captured handle').toBe(true)
  // Another Workspace of the same Member must not fall back to the Member's entry: that
  // fallback is exactly what makes the address decorative instead of an address.
  expect(s.host.executionHandleFor({ ...s.fixture.key, workspaceId: WorkspaceId('workspace:key-other') }) === undefined,
    'an entry under this Member is not an entry under this key').toBe(true)
  // Still exactly the captured handle after the refused lookup changed nothing.
  expect(s.fixture.read() === s.captured, 'the refused lookup left the origin entry in place').toBe(true)
}, 60_000)

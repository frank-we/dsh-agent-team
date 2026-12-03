/**
 * #14 — the second Workspace gets its execution Binding on first activation.
 *
 * A joined address carries no bootstrap intent, so `resolveActivationSource` answers
 * `unavailable` there forever: the address never starts in production, and only a fixture
 * could build one. The wiring opens the Session first and the Binding second, so a failure
 * between them leaves a Session no address claims (harmless) instead of an active Binding
 * naming a Session that does not exist (which makes every later activation resume a missing
 * log).
 *
 *   W1  first activation at a joined address    the Binding lands, the entry installs at that
 *       address, its Agent runs the minted Session, and this address records no diagnostic.
 *       The origin does not move.
 *   W2  a failure while creating the Binding     no Binding lands. Positive control: the
 *       Session that was minted really exists, so "no Binding" is not "nothing happened".
 *   W3  a second activation                      it reuses the Binding: one Session minted,
 *       one Binding, generation still 1.
 *
 * Every observation is flattened to a string, a boolean or a count: a live handle reaches an
 * Agent and its Context, and the failure formatter cannot print one.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { bootMemberHarness, requestId } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamMemberId } from '../src/types.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** A Member with a live origin execution plus one joined Workspace nobody has activated yet. */
async function joinedWorld(tag: string) {
  const harness = await bootMemberHarness()
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `address binding ${tag}`, description: '',
  })
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member',
    projectRefs: [project.project.projectRef],
  })
  const memberId: AgentTeamMemberId = added.status.member.memberId
  const fixture = originExecutionFixture(team, memberId)
  const prior = fixture.read()
  if (prior === undefined) throw new Error('the added Member has no live origin handle')
  await prior.agent.whenIdle()

  const beta = WorkspaceId(`workspace:${tag}-beta`)
  harness.workspaces.set(beta, { id: beta, path: `${harness.root}/${tag}-beta`, attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join`), workspaceId: beta, memberId })

  const ledger = team['ledger'] as AgentTeamLedger
  const diagnostics = (team as unknown as { diagnostics: { read(key: object): unknown } }).diagnostics
  const betaKey = { memberId, workspaceId: beta }
  return { harness, team, ledger, diagnostics, memberId, fixture, prior, beta, betaKey, originKey: fixture.key }
}

/** How many Sessions this Member's activations minted; the wiring mints at most one per address. */
function countCreates(harness: MemberBootResult, after?: () => void): { ids: SessionId[]; cwds: (string | undefined)[]; restore: () => void } {
  const agents = harness.ctx.agents as unknown as { create: (options: { sessionId: SessionId; meta?: { cwd?: string } }) => Promise<AgentHandle> }
  // Restore the original method rather than the bound copy: `bind` fixes the receiver, and putting a bound
  // function back would leave that receiver behind for any later case sharing this process.
  const original = agents.create
  const real = original.bind(agents)
  const ids: SessionId[] = []
  // The cwd each minted Session's stored header carries: a later attach validates it, so an empty header is
  // the difference between "the Binding names a Session" and "that Session can be opened at this address".
  const cwds: (string | undefined)[] = []
  agents.create = async (options: { sessionId: SessionId; meta?: { cwd?: string } }) => {
    ids.push(options.sessionId)
    cwds.push(options.meta?.cwd)
    const handle = await real(options)
    after?.()
    return handle
  }
  return { ids, cwds, restore: () => { agents.create = original } }
}

describe('the joined address opens its own execution Binding', () => {
  it('W1: the first activation lands the Binding at that address, and the origin does not move', async () => {
    const w = await joinedWorld('w1')
    const originBinding = w.ledger.executionBindingOf(w.memberId, w.harness.workspaceId)
    const originHandle = w.harness.ctx

    // Red-before value: the joined address has no Binding, and that is why it cannot start.
    expect(w.ledger.executionBindingOf(w.memberId, w.beta), 'the joined address starts with no Binding').toBeUndefined()

    const created = countCreates(w.harness)
    try {
      await w.team.recoverMember({ requestId: requestId('w1-recover'), memberId: w.memberId, workspaceId: w.beta })
    } finally {
      created.restore()
    }

    const binding = w.ledger.executionBindingOf(w.memberId, w.beta)
    expect(binding === undefined ? 'none' : `${binding.state}|${binding.generation}`,
      'the joined address holds an active first-generation Binding').toBe('active|1')

    const entry = (w.team as unknown as { executionOwners: { lookup(key: object): { key: { workspaceId: WorkspaceId }; handle: { agent: { session: { id: SessionId } } } } | undefined } })
      .executionOwners.lookup(w.betaKey)
    expect(entry?.key.workspaceId, 'the entry is filed under the joined address itself').toBe(w.beta)
    const sessionId = entry?.handle.agent.session.id
    expect(sessionId === undefined ? 'no entry' : String(sessionId),
      'the entry runs the Session the Binding names').toBe(String(binding?.currentSessionId))
    // Minted once, opened twice: the bootstrap create makes the Session exist, and the
    // activation opens that same id again because it is not a persisted log yet. The
    // relation that matters is "every Session this activation opened is the one it bound".
    expect([...new Set(created.ids.map(String))], 'every Session opened here is the one the Binding names')
      .toEqual([String(binding?.currentSessionId)])
    expect(w.diagnostics.read(w.betaKey), 'this address carries no diagnostic: the activation really ran').toBeUndefined()

    // The Binding must name a Session that exists, not just one that matches the entry by id.
    // This is what keeps "Binding first, session later" from passing: it opens that id again.
    expect(created.ids.length > 1 ? 'opened twice' : 'opened once',
      'the minted Session is opened once by the bootstrap and once by the activation, so it exists').toBe('opened twice')

    // The header written at creation is what a later attach validates, so the minted Session has to carry this
    // address's path from its first write: an empty header is a Session the address holds but cannot open.
    expect(created.cwds.length === 0 ? ['none'] : [...new Set(created.cwds)],
      'every Session opened here carries the joined address path in its stored header')
      .toEqual([w.harness.workspaces.get(w.beta)!.path])

    // The origin address is untouched: same Binding, same live Agent.
    expect(w.ledger.executionBindingOf(w.memberId, w.harness.workspaceId), 'the origin Binding is byte-identical')
      .toEqual(originBinding)
    expect(w.fixture.read()?.agent, 'the origin Agent is still the same live object').toBe(w.prior.agent)
    expect(originHandle, 'sanity: the harness object is the one this world used').toBe(w.harness.ctx)
  })

  it('W2: a failure while creating the Binding lands no Binding, and the minted Session really exists', async () => {
    const w = await joinedWorld('w2')
    const sessions = (w.harness.ctx as unknown as { sessions: { list(): readonly unknown[] } }).sessions
    const sessionCount = (): number => sessions.list().length
    const baselineSessions = sessionCount()
    // Two moments the wiring itself creates, sampled where they happen rather than inferred at
    // the end: `create` puts one Session in the live list, and the dispose that follows takes it
    // out again. A missing dispose shows up at the second sample, not only at the last one.
    let afterCreate: number | undefined
    let afterDispose: number | undefined
    const team = w.team as unknown as { disposeWithWakeGuard(handle: unknown): Promise<void> }
    const realDispose = team.disposeWithWakeGuard.bind(team)
    team.disposeWithWakeGuard = async (handle: unknown) => {
      await realDispose(handle)
      afterDispose = sessionCount()
    }
    const created = countCreates(w.harness, () => { afterCreate = sessionCount() })
    const real = w.ledger.createExecutionBinding.bind(w.ledger)
    let minted: SessionId | undefined
    w.ledger.createExecutionBinding = async (...args: Parameters<AgentTeamLedger['createExecutionBinding']>) => {
      minted = args[0].sessionId
      throw new Error('injected: the Binding write failed')
    }
    try {
      await expect(w.team.recoverMember({ requestId: requestId('w2-recover'), memberId: w.memberId, workspaceId: w.beta }))
        .rejects.toThrow('injected: the Binding write failed')
    } finally {
      w.ledger.createExecutionBinding = real
      created.restore()
      team.disposeWithWakeGuard = realDispose
    }

    expect(w.ledger.executionBindingOf(w.memberId, w.beta), 'no Binding lands when its write fails').toBeUndefined()

    // The residue this failure leaves, read at the two moments that matter. `create` puts one
    // Session in the live list; the dispose that follows takes it out again, so what a failed
    // Binding write leaves behind is nothing — not a ghost Session and not a disk file.
    expect(afterCreate === undefined ? 'not sampled' : afterCreate - baselineSessions,
      't1: creating the Session puts exactly one more in the live list').toBe(1)
    expect(afterDispose === undefined ? 'not sampled' : baselineSessions - afterDispose,
      't2: the dispose takes that one back out again').toBe(0)
    expect(sessionCount() - baselineSessions,
      't3: a failed Binding write therefore leaves the live Session count at its baseline').toBe(0)

    // Positive control: "no Binding" must not be the "nothing ran" shape. The activation
    // really reached the mint and opened that Session before the Binding write failed, so
    // this cell reds on the Binding step and not on a world that never started.
    expect(created.ids.length > 0 ? 'opened' : 'never opened a Session',
      'the activation opened the Session before the Binding write failed').toBe('opened')
    expect([...new Set(created.ids.map(String))], 'and the Session it opened is the one it tried to bind')
      .toEqual([String(minted)])
    const entry = (w.team as unknown as { executionOwners: { lookup(key: object): unknown } }).executionOwners.lookup(w.betaKey)
    expect(entry, 'and nothing is installed at an address whose Binding never landed').toBeUndefined()
  })

  it('W3: an address that already holds a Binding is not given a second one', async () => {
    const w = await joinedWorld('w3')
    // The world judgment 3 needs: an active Binding at the joined address that has never been
    // activated, so no live handle stands in front of the wiring. Withdrawing a live handle
    // instead does not reach it — the recovery answers through the steer branch first.
    const prebound = SessionId('session:w3-prebound')
    const created = await w.ledger.createExecutionBinding({
      requestId: requestId('w3-prebind'), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: w.beta, sessionId: prebound,
    })
    expect(created.committed, 'the world really carries an active Binding before any activation').toBe(true)
    const binding = w.ledger.executionBindingOf(w.memberId, w.beta)

    const opened = countCreates(w.harness)
    try {
      await w.team.recoverMember({ requestId: requestId('w3-recover'), memberId: w.memberId, workspaceId: w.beta })
        .then(() => 'resolved', (error: unknown) => `threw: ${(error as Error).message}`)
    } finally {
      opened.restore()
    }

    // The existing Binding is kept, and no second Session is minted for this address: the only
    // id the activation opens is the one that Binding already names.
    expect(w.ledger.executionBindingOf(w.memberId, w.beta), 'the Binding is not replaced').toEqual(binding)
    expect(w.ledger.executionBindingOf(w.memberId, w.beta)?.generation, 'still the first generation').toBe(1)
    expect(opened.ids.map(String), 'no second Session is minted; the activation opens the bound one')
      .toEqual([String(prebound)])
  })
})

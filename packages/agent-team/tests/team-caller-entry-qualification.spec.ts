/**
 * #235 / issue 59 — E3 Team caller entry qualification.
 *
 * One gap, eight cells. #233 already read the real succession window: the recycle
 * has committed, the identity index still holds the exact prior Agent, the P1
 * qualification reader refuses that Agent's Session, and the public Team write
 * entry still commits — Main gains a message from a generation the ledger no
 * longer binds. These cells hold that same real window open and ask the same
 * public entry what it does, plus the controls that keep a correct refusal from
 * turning into an over-rejection.
 *
 *   E1  the real window itself                     refuse, and Main gains nothing
 *   E2  the key is the exact owned entry            a legal post into a joined
 *       Workspace stays green; a request-Workspace key would refuse it
 *   E3  a current Binding that no longer qualifies  refuse, and Main gains nothing
 *   E4  a retiring residue the index still names    refuse for its qualification,
 *       not for a missing identity; after settlement the identity refusal stays
 *       what it is, because it carries no P1 evidence
 *   E5  the original entries                        participation, the Human entry,
 *       and the live Agent keep their own rules
 *   E6  a structural entry in another Workspace     an active Binding there still
 *       buys no execution: the same request with the entry filed under the origin
 *       key writes, and that is the only difference between the two readings
 *   E7  a disposed execution                        the entry still holds the exact
 *       handle and the Binding is still active on its Session, so the dead scope
 *       is the only failing input
 *   E8  no Binding at all                           refuse, and the durable Member
 *       Session never seeds the read; the same Agent writes once the ledger binds
 *
 * Every observation is flattened to a string, a boolean or a count: a live
 * handle reaches an Agent and its Context, and the failure formatter cannot
 * print one.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

// Every case boots the real Host harness over a SQLite ledger and runs a real
// generation swap, so the budget covers preset mount, attach and the transition.
vi.setConfig({ testTimeout: 60_000 })

import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionId as SessionIdBrand } from '@deepseek-ai/dsh-session'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { currentWorkspaceBindingFor } from '../src/workspace-execution-qualification.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { AgentTeamMemberId, AgentTeamProjectRef, AgentTeamRequestId } from '../src/types.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

interface TransitionPlan {
  readonly workspaceId: WorkspaceId
  readonly previousSessionId: SessionIdBrand
  readonly newSessionId: SessionIdBrand
  readonly requestId: AgentTeamRequestId
}

/** The Host seams this file holds open. Both are private, both are real code paths. */
interface ExecutionKey {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
}

interface HostInternals {
  executeMemberTransition: (memberId: AgentTeamMemberId, plan: TransitionPlan) => Promise<void>
  drainRouteWriters: () => Promise<void>
  retireMemberGeneration: (key: ExecutionKey, handle: AgentHandle, previousSessionId: SessionIdBrand) => Promise<void>
  /** The one live handle store: the only place an execution entry exists. */
  executionOwners: {
    forAgent: (agent: AgentHandle['agent']) => { readonly key: ExecutionKey; readonly handle: AgentHandle } | undefined
    install: (key: ExecutionKey, handle: AgentHandle) => void
    removeExact: (key: ExecutionKey, handle: AgentHandle) => boolean
  }
  /** The named origin adapter: answers only for the Workspace the durable Member row names. */
  executionHandleFor: (key: ExecutionKey) => AgentHandle | undefined
}

/**
 * One Member created through the public Host entries, with its origin execution
 * filed in the one live handle store. The key is navigation for this file, never
 * a cached runtime fact.
 */
async function callerWorld(tag: string) {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({
    requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `caller qualification ${tag}`, description: 'caller entry qualification',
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
  const host = team as unknown as HostInternals
  await host.drainRouteWriters()
  const ledger = team['ledger'] as AgentTeamLedger
  return {
    adapter, harness, team, memberId, fixture, prior, host, ledger,
    workspaceId: harness.workspaceId,
    projectRef: project.project.projectRef as AgentTeamProjectRef,
  }
}

type World = Awaited<ReturnType<typeof callerWorld>>

const postRequest = (tag: string, workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef, body: string) => ({
  requestId: requestId(`${tag}-post`), workspaceId, projectRef, body,
})

/** The Main stream the Human's own public read returns: durable entries, not the write's DTO. */
const mainBodies = (world: World, workspaceId: WorkspaceId, projectRef: AgentTeamProjectRef): string[] =>
  world.team.mainStreamHistory({ workspaceId, projectRef, limit: 100 }).entries
    .filter(entry => entry.kind === 'message')
    .map(entry => JSON.stringify(entry.message))

interface Outcome {
  readonly ok: boolean
  /** `threw` when the entry refused; the result's own tag otherwise, so an unread-required outcome cannot pass as a refusal. */
  readonly kind: string
  readonly text: string
}

/** Run one public write and report what it did, never throwing. */
async function outcomeOf(run: () => Promise<unknown>): Promise<Outcome> {
  try {
    const value = await run()
    const kind = typeof value === 'object' && value !== null && 'kind' in value
      ? String((value as { readonly kind: unknown }).kind)
      : 'no-kind'
    return { ok: true, kind, text: JSON.stringify(value).slice(0, 300) }
  } catch (error) {
    return { ok: false, kind: 'threw', text: error instanceof Error ? error.message : String(error) }
  }
}

const identityRefusal = 'not an active Team Member'

describe('E3 Team caller entry qualification', () => {
  it('E1: at the real succession window the exact Agent the index still names cannot start a call', async () => {
    const w = await callerWorld('e1')
    const bindingBefore = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    if (bindingBefore === undefined) throw new Error('the added Member has no origin Binding')

    // CONTROL: the same Agent, before any succession, really writes; the Human's
    // own Main read is the proof, not the returned DTO.
    const legal = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e1-legal', w.workspaceId, w.projectRef, 'e1 legal')))
    expect(`${legal.ok}|${legal.kind}`, `the legal post really committed: ${legal.text}`).toBe('true|committed')
    expect(mainBodies(w, w.workspaceId, w.projectRef).some(body => body.includes('e1 legal'))).toBe(true)

    const successorSessionId = SessionId('session:e1-successor')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const originalRecycle = w.ledger.recycleExecutionBinding.bind(w.ledger)
    let recycleCommitted = false
    w.ledger.recycleExecutionBinding = (async (...args: Parameters<typeof originalRecycle>) => {
      const result = await originalRecycle(...args)
      recycleCommitted = result.committed
      entered.resolve()
      await release.promise
      return result
    }) as typeof w.ledger.recycleExecutionBinding

    w.adapter.enqueue(textResponse('acknowledged the recycled generation'))
    let windowed: Outcome | undefined
    let windowedWrote = false
    let instrument = ''
    const transition = w.host.executeMemberTransition(w.memberId, {
      workspaceId: w.workspaceId,
      previousSessionId: bindingBefore.currentSessionId,
      newSessionId: successorSessionId,
      requestId: 'agent-team:re-235:e1' as AgentTeamRequestId,
    })
    try {
      await entered.promise
      const held = w.fixture.read()
      const bindingNow = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
      const qualified = currentWorkspaceBindingFor({
        memberId: w.memberId, workspaceId: w.workspaceId, enabled: true,
        actualSessionId: w.prior.agent.session.id, binding: bindingNow,
        ...(bindingNow === undefined ? {} : { expectedBinding: bindingNow }),
      })
      instrument = [
        recycleCommitted,
        held === w.prior,
        String(bindingNow?.currentSessionId) === String(successorSessionId),
        qualified === undefined,
      ].join('|')
      const before = mainBodies(w, w.workspaceId, w.projectRef)
      windowed = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
        postRequest('e1-windowed', w.workspaceId, w.projectRef, 'e1 windowed')))
      windowedWrote = mainBodies(w, w.workspaceId, w.projectRef).length !== before.length
    } finally {
      release.resolve()
      try {
        // The transition's own failure is a reading, not noise: a drain that
        // swallowed it would report a settled window that never settled.
        await transition
      } finally {
        w.ledger.recycleExecutionBinding = originalRecycle
      }
    }

    // The window is real only if all four held; otherwise nothing below is a
    // product reading.
    expect(instrument, 'the succession window really arrived: the recycle committed, the index still holds the exact prior Agent, '
      + 'the durable Binding moved onto the successor, and P1 refuses that Session').toBe('true|true|true|true')
    expect(`${windowed?.ok}|${windowed?.kind}`,
      `a caller whose durable Binding advanced must be refused, got ${windowed?.text}`).toBe('false|threw')
    expect(windowedWrote, 'and the refusal must write no Main entry').toBe(false)
    expect(String(w.ledger.executionBindingOf(w.memberId, w.workspaceId)?.currentSessionId),
      'the transition still settled on its successor').toBe(String(successorSessionId))

    // The settled identity refusal is a different fact from the window refusal,
    // and it is the identity one — it carries no qualification evidence.
    const settled = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e1-settled', w.workspaceId, w.projectRef, 'e1 settled')))
    expect(`${settled.ok}|${settled.text.includes(identityRefusal)}`,
      `once the index names the successor the prior Agent is refused for its identity: ${settled.text}`).toBe('false|true')
    expect(windowed?.text, 'the qualification refusal is not the identity refusal').not.toBe(settled.text)

    // CONTROL: the actual successor really writes through the same entry.
    const successor = w.harness.ctx.agents.get(successorSessionId)
    expect(successor !== undefined, 'the successor generation is live').toBe(true)
    await successor!.whenIdle()
    const next = await outcomeOf(() => w.team.postMainMessageForAgent(successor!,
      postRequest('e1-successor', w.workspaceId, w.projectRef, 'e1 successor')))
    expect(`${next.ok}|${next.kind}`, `the successor post really committed: ${next.text}`).toBe('true|committed')
    expect(mainBodies(w, w.workspaceId, w.projectRef).some(body => body.includes('e1 successor'))).toBe(true)
  })

  it('E2: the execution key is the exact owned entry, so a legal post into a joined Workspace stays green', async () => {
    const w = await callerWorld('e2')
    const beta = WorkspaceId('workspace:e2-beta')
    w.harness.workspaces.set(beta, { id: beta, path: join(w.harness.root, 'e2-beta-checkout'), attachSession: async () => {} })
    await w.team.joinWorkspace({ requestId: requestId('e2-join'), workspaceId: beta, memberId: w.memberId })
    const betaProject = await w.team.createProject({
      requestId: requestId('e2-beta-project'), workspaceId: beta, name: 'beta', description: '',
      memberIds: [w.memberId],
    })
    const betaRef = betaProject.project.projectRef
    const bindingBefore = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    if (bindingBefore === undefined) throw new Error('the added Member has no origin Binding')

    // The Agent executes in A and collaborates into B: the request names B, the
    // execution key is the exact entry's A. Taking the request's Workspace as the
    // execution key refuses this legal post.
    const cross = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e2-cross', beta, betaRef, 'e2 cross workspace')))
    expect(`${cross.ok}|${cross.kind}`,
      `the same Agent's legal post into the joined Workspace must stay green: ${cross.text}`).toBe('true|committed')
    expect(mainBodies(w, beta, betaRef).some(body => body.includes('e2 cross workspace')),
      'and the joined Workspace really carries it').toBe(true)

    // The execution is untouched: same Session, same generation, and the joined
    // Workspace holds no Binding of its own.
    const bindingAfter = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    expect([bindingAfter?.currentSessionId, bindingAfter?.generation].join('|'),
      'the cross-Workspace post replaces no execution').toBe([bindingBefore.currentSessionId, bindingBefore.generation].join('|'))
    expect(w.ledger.executionBindingOf(w.memberId, beta),
      'joining adds participation, never a second production Binding').toBeUndefined()
    expect(w.fixture.read() === w.prior, 'and the origin entry still holds the same exact Agent').toBe(true)
  })

  it('E3: an exact Agent whose current Binding no longer qualifies does not start a call', async () => {
    const w = await callerWorld('e3')
    const binding = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    if (binding === undefined) throw new Error('the added Member has no origin Binding')

    // Synthetic qualification input through the ledger's own Host entry: the
    // Session the index names is no longer the Session the Binding names. No
    // record is deleted and no outcome is mocked.
    const moved = await w.ledger.replaceExecutionBinding({
      requestId: requestId('e3-move'), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: w.workspaceId,
      expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
      sessionId: SessionId('session:e3-elsewhere'),
    })
    expect(moved.committed, 'the ledger really advanced the Binding').toBe(true)
    expect(w.ledger.getMember(w.memberId)?.state, 'the Member is still enabled: this is not an identity refusal').toBe('enabled')
    expect(w.fixture.read() === w.prior, 'the index still names this exact Agent').toBe(true)
    expect(w.ledger.executionBindingOf(w.memberId, w.workspaceId)?.state).toBe('active')

    const beforeMismatch = mainBodies(w, w.workspaceId, w.projectRef)
    const mismatch = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e3-mismatch', w.workspaceId, w.projectRef, 'e3 mismatch')))
    expect(`${mismatch.ok}|${mismatch.kind}`,
      `a Binding that names another Session must not start a call, got ${mismatch.text}`).toBe('false|threw')
    expect(mainBodies(w, w.workspaceId, w.projectRef).length - beforeMismatch.length).toBe(0)

    // And a Binding the ledger has retired: the same refusal, still no Main write.
    const retired = await w.ledger.retireExecutionBinding({
      requestId: requestId('e3-retire'), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: w.workspaceId,
      expectedSessionId: SessionId('session:e3-elsewhere'),
      expectedGeneration: moved.value.binding.generation,
    })
    expect(retired.committed, 'the ledger really retired the Binding').toBe(true)
    expect(retired.value.binding.state).toBe('retired')
    const beforeRetired = mainBodies(w, w.workspaceId, w.projectRef)
    const nonactive = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e3-retired', w.workspaceId, w.projectRef, 'e3 retired')))
    expect(`${nonactive.ok}|${nonactive.kind}`,
      `a retired Binding must not start a call, got ${nonactive.text}`).toBe('false|threw')
    expect(mainBodies(w, w.workspaceId, w.projectRef).length - beforeRetired.length).toBe(0)
  })

  it('E4: a retiring residue the index still names is refused, and not as a missing identity', async () => {
    const w = await callerWorld('e4')
    const binding = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    if (binding === undefined) throw new Error('the added Member has no origin Binding')
    const successorSessionId = SessionId('session:e4-successor')

    // The window one step later than E1: the recycle has committed and the Host
    // has marked the prior Agent retiring, but the index has not dropped it yet.
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const originalRetire = w.host.retireMemberGeneration.bind(w.team)
    w.host.retireMemberGeneration = (async (...args: Parameters<typeof originalRetire>) => {
      entered.resolve()
      await release.promise
      return originalRetire(...args)
    }) as typeof w.host.retireMemberGeneration

    w.adapter.enqueue(textResponse('acknowledged the recycled generation'))
    let residue: Outcome | undefined
    let residueWrote = false
    let instrument = ''
    const transition = w.host.executeMemberTransition(w.memberId, {
      workspaceId: w.workspaceId,
      previousSessionId: binding.currentSessionId,
      newSessionId: successorSessionId,
      requestId: 'agent-team:re-235:e4' as AgentTeamRequestId,
    })
    try {
      await entered.promise
      const held = w.fixture.read()
      const retiring = (w.team as unknown as { retiringAgents: WeakSet<AgentHandle['agent']> })
        .retiringAgents.has(w.prior.agent)
      instrument = [held === w.prior, retiring].join('|')
      const before = mainBodies(w, w.workspaceId, w.projectRef)
      residue = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
        postRequest('e4-residue', w.workspaceId, w.projectRef, 'e4 residue')))
      residueWrote = mainBodies(w, w.workspaceId, w.projectRef).length !== before.length
    } finally {
      release.resolve()
      try {
        // Same rule as E1: the drain keeps the transition's real outcome, and the
        // restore below runs whether it succeeded or not.
        await transition
      } finally {
        delete (w.team as unknown as { retireMemberGeneration?: unknown }).retireMemberGeneration
      }
    }

    expect(instrument, 'the residue window really arrived: the index still names the prior Agent while the Host has marked it retiring').toBe('true|true')
    expect(`${residue?.ok}|${residue?.kind}`,
      `a retiring residue must not start a call, got ${residue?.text}`).toBe('false|threw')
    expect(residueWrote, 'and it must write no Main entry').toBe(false)

    // After settlement the refusal is the identity one, and it is a different
    // fact: the identity removal is not what carries this card.
    const settled = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e4-settled', w.workspaceId, w.projectRef, 'e4 settled')))
    expect(`${settled.ok}|${settled.text.includes(identityRefusal)}`,
      `once the transition settles the prior Agent is refused for its identity: ${settled.text}`).toBe('false|true')
    expect(residue?.text, 'a retiring residue is refused for its qualification, not for a missing identity')
      .not.toBe(settled.text)
  })

  it('E5: the original participation and Human entries keep their own rules', async () => {
    const w = await callerWorld('e5')
    const stranger = WorkspaceId('workspace:e5-stranger')
    w.harness.workspaces.set(stranger, { id: stranger, path: join(w.harness.root, 'e5-stranger-checkout'), attachSession: async () => {} })

    // A Workspace the Member never joined keeps its own refusal, not the
    // qualification one.
    const outsider = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e5-outsider', stranger, w.projectRef, 'e5 outsider')))
    expect(`${outsider.ok}|${outsider.text.includes('cannot mutate another Workspace')}`,
      `an unjoined Workspace keeps its own refusal: ${outsider.text}`).toBe('false|true')

    // The Human entry is not behind the Member gate.
    const human = await outcomeOf(() => w.team.postMainMessage({
      requestId: requestId('e5-human'), workspaceId: w.workspaceId, projectRef: w.projectRef, body: 'e5 human',
    }))
    expect(`${human.ok}|${human.kind}`, `the Human entry still writes: ${human.text}`).toBe('true|committed')
    expect(mainBodies(w, w.workspaceId, w.projectRef).some(body => body.includes('e5 human'))).toBe(true)

    // The live Agent itself is still allowed: this gate refuses stale
    // executions, not the entry.
    const live = await outcomeOf(() => w.team.postMainMessageForAgent(w.prior.agent,
      postRequest('e5-live', w.workspaceId, w.projectRef, 'e5 live')))
    expect(`${live.ok}|${live.kind}`, `the live Agent still writes: ${live.text}`).toBe('true|committed')
  })

  it('E6: a member call at a joined address is qualified by that address, one input at a time', async () => {
    const w = await callerWorld('e6')
    const beta = WorkspaceId('workspace:e6-beta')
    w.harness.workspaces.set(beta, { id: beta, path: join(w.harness.root, 'e6-beta-checkout'), attachSession: async () => {} })
    await w.team.joinWorkspace({ requestId: requestId('e6-join'), workspaceId: beta, memberId: w.memberId })
    const betaProject = await w.team.createProject({
      requestId: requestId('e6-beta-project'), workspaceId: beta, name: 'beta', description: '',
      memberIds: [w.memberId],
    })
    const betaRef = betaProject.project.projectRef

    // A real active Binding in the joined Workspace, on this Agent's own Session. Under the
    // contract this card lands, that Binding is what qualifies a member call there.
    const sessionId = w.prior.agent.session.id
    const structural = await w.ledger.createExecutionBinding({
      requestId: requestId('e6-bind'), actor: agentTeamHostActor(),
      memberId: w.memberId, workspaceId: beta, sessionId,
    })
    expect(structural.committed, 'the ledger really carries an active Binding in the joined Workspace').toBe(true)

    const betaKey = { memberId: w.memberId, workspaceId: beta }
    const originBinding = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    const originHandle = w.fixture.read()?.agent
    const call = async (tag: string, body: string) => {
      const before = mainBodies(w, beta, betaRef).length
      const settled = await w.team.postMainMessageForAgent(w.prior.agent, postRequest(tag, beta, betaRef, body))
        .then(value => ({ kind: 'resolved' as const, value }), (error: unknown) => ({ kind: 'threw' as const, error: error as Error }))
      return { settled, wrote: mainBodies(w, beta, betaRef).length !== before }
    }

    // Three readings over one world, one Agent, one request: r1 the address qualifies and the
    // call really writes; r2 flip whether that address holds an active Binding; r3 flip whether
    // the Binding names this Agent's Session. Every negative reading also asserts no write,
    // because a refusal that wrote half a message reads the same as a clean refusal otherwise.
    let r1 = ''
    let r2 = ''
    let r3 = ''
    try {
      expect(w.host.executionOwners.removeExact(w.fixture.key, w.prior), 'the origin entry leaves by its exact handle').toBe(true)
      w.host.executionOwners.install(betaKey, w.prior)

      const one = await call('e6-r1', 'e6 r1')
      r1 = one.settled.kind === 'resolved'
        ? (one.settled.value.kind === 'committed'
          ? `committed:${one.settled.value.receipt.operationId !== undefined}:${one.settled.value.message.messageRef !== undefined}:${one.wrote}`
          : `refused:${one.settled.value.kind}:${one.wrote}`)
        : `threw:${one.settled.error.message}`

      const held = w.ledger.executionBindingOf(w.memberId, beta)
      if (held === undefined) throw new Error('the joined address lost its Binding before the second reading')
      const suspended = await w.ledger.suspendExecutionBinding({
        requestId: requestId('e6-suspend'), actor: agentTeamHostActor(),
        memberId: w.memberId, workspaceId: beta,
        expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
      })
      expect(suspended.committed, 'the harness really suspended that Binding').toBe(true)
      const two = await call('e6-r2', 'e6 r2')
      r2 = `${two.settled.kind}|${two.wrote}`

      const resumed = await w.ledger.resumeExecutionBinding({
        requestId: requestId('e6-resume'), actor: agentTeamHostActor(),
        memberId: w.memberId, workspaceId: beta,
        expectedSessionId: suspended.value.binding.currentSessionId, expectedGeneration: suspended.value.binding.generation,
      })
      expect(resumed.committed, 'and really resumed it').toBe(true)
      const replaced = await w.ledger.replaceExecutionBinding({
        requestId: requestId('e6-replace'), actor: agentTeamHostActor(),
        memberId: w.memberId, workspaceId: beta,
        expectedSessionId: resumed.value.binding.currentSessionId, expectedGeneration: resumed.value.binding.generation,
        sessionId: SessionId('session:e6-other'),
      })
      expect(replaced.committed, 'and really moved it onto another Session').toBe(true)
      const three = await call('e6-r3', 'e6 r3')
      r3 = `${three.settled.kind}|${three.wrote}`
    } finally {
      w.host.executionOwners.removeExact(betaKey, w.prior)
      w.host.executionOwners.install(w.fixture.key, w.prior)
    }

    // A fixed prefix: a knife diff on this line names which reading moved, without reading the
    // whole cell back.
    console.log(`e6|readings|${r1}|${r2}|${r3}`)
    expect(r1, 'r1 the address holds an active Binding on this Session, so the call starts and really writes')
      .toBe('committed:true:true:true')
    expect(r2, 'r2 the same call is refused once that address holds no active Binding, and writes nothing').toBe('threw|false')
    expect(r3, 'r3 and refused again once the Binding names a different Session, with nothing written').toBe('threw|false')
    expect(w.ledger.executionBindingOf(w.memberId, w.workspaceId), 'the origin Binding is untouched by every reading')
      .toEqual(originBinding)
    expect(w.fixture.read()?.agent, 'and the origin Agent is still the same live object').toBe(originHandle)
  })

  it('E7: a disposed execution the index and the Binding still name does not start a call', async () => {
    const w = await callerWorld('e7')
    const binding = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
    if (binding === undefined) throw new Error('the added Member has no origin Binding')

    // A real Agent on a real Session, bound by the ledger and filed in the one
    // store: the Member's execution moves onto it before its scope ends.
    const sessionId = SessionId('session:e7-disposed')
    const handle = await w.harness.ctx.agents.create({ sessionId })
    try {
      const moved = await w.ledger.replaceExecutionBinding({
        requestId: requestId('e7-move'), actor: agentTeamHostActor(),
        memberId: w.memberId, workspaceId: w.workspaceId,
        expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation,
        sessionId,
      })
      expect(moved.committed, 'the ledger really moved the Binding onto the new Session').toBe(true)
      w.fixture.inject(handle)

      // CONTROL before the dispose: this exact Agent really writes, so the
      // refusal below is about the scope and not about a stranger.
      const live = await outcomeOf(() => w.team.postMainMessageForAgent(handle.agent,
        postRequest('e7-live', w.workspaceId, w.projectRef, 'e7 live')))
      expect(`${live.ok}|${live.kind}`, `the bound Agent really writes while its scope is live: ${live.text}`).toBe('true|committed')

      await handle.dispose()

      // Nothing else moved: same exact handle in the store, same active Binding
      // on the same Session, not retiring. The dead scope is the only failing input.
      const scopeRefuses = (() => {
        try {
          handle.agent.ctx.fiber.assertActive()
          return false
        } catch {
          return true
        }
      })()
      const settled = w.ledger.executionBindingOf(w.memberId, w.workspaceId)
      const instrument = [
        w.fixture.read() === handle,
        String(settled?.currentSessionId) === String(sessionId),
        settled?.state,
        scopeRefuses,
        (w.team as unknown as { retiringAgents: WeakSet<AgentHandle['agent']> }).retiringAgents.has(handle.agent),
      ].join('|')
      expect(instrument, 'the disposed input really arrived: the store still holds this exact handle, the Binding is '
        + 'still active on its Session, nothing marks it retiring, and only the scope refuses').toBe('true|true|active|true|false')

      const before = mainBodies(w, w.workspaceId, w.projectRef)
      const dead = await outcomeOf(() => w.team.postMainMessageForAgent(handle.agent,
        postRequest('e7-dead', w.workspaceId, w.projectRef, 'e7 dead scope')))
      expect(`${dead.ok}|${dead.kind}`,
        `an execution whose scope has ended must not start a call, got ${dead.text}`).toBe('false|threw')
      expect(mainBodies(w, w.workspaceId, w.projectRef).length - before.length,
        'and it must add no Main entry').toBe(0)
      expect(dead.text, 'the refusal is the qualification one, not a missing identity')
        .not.toContain(identityRefusal)
    } finally {
      // The exact handle this cell captured, never the Member or its Binding.
      w.fixture.remove()
      await handle.dispose()
    }
  })

  it('E8: a Member that holds no Binding at all starts no call, and its Session field never seeds the read', async () => {
    const w = await callerWorld('e8')
    // The existing real construction: a real Agent from the registry and a Member
    // written straight into the ledger, so no activation ever adopts a Binding.
    const sessionId = SessionId('session:e8-unbound')
    const handle = await w.harness.ctx.agents.create({ sessionId })
    const memberId = `member:agent-${randomUUID()}` as AgentTeamMemberId
    await w.ledger.addMember({
      requestId: requestId('e8-unbound'), workspaceId: w.workspaceId, handle: 'unbound',
      description: '', presetId: 'team-member', projectRefs: [w.projectRef], actor: agentTeamHumanActor(),
      member: {
        memberId, workspaceId: w.workspaceId, handle: 'unbound', description: '',
        presetId: 'team-member', privateMemoryPath: '/tmp/unbound', state: 'enabled',
      },
      sessionId,
    })
    const fixture = originExecutionFixture(w.team, memberId)
    fixture.inject(handle)
    try {
      // The input is what it claims to be, checked before the entry reads it.
      expect(w.ledger.getMember(memberId)?.state, 'the Member really is enabled').toBe('enabled')
      expect(w.ledger.executionBindingOf(memberId, w.workspaceId), 'and it really holds no Binding').toBeUndefined()
      expect(fixture.read()?.agent, 'the exact real handle is installed').toBe(handle.agent)
      expect(handle.agent.ctx.fiber.assertActive, 'and its scope really is live').toBeTypeOf('function')

      const before = mainBodies(w, w.workspaceId, w.projectRef)
      const unbound = await outcomeOf(() => w.team.postMainMessageForAgent(handle.agent,
        postRequest('e8-unbound', w.workspaceId, w.projectRef, 'e8 unbound')))
      expect(`${unbound.ok}|${unbound.kind}`,
        `a Member with no Binding at all must not start a call, got ${unbound.text}`).toBe('false|threw')
      expect(mainBodies(w, w.workspaceId, w.projectRef).length - before.length,
        'and its Session field seeds nothing: no Main entry').toBe(0)

      // CONTROL: the same Agent, once the ledger really binds it, writes.
      const bound = await w.ledger.createExecutionBinding({
        requestId: requestId('e8-bind'), actor: agentTeamHostActor(),
        memberId, workspaceId: w.workspaceId, sessionId,
      })
      expect(bound.committed, 'the ledger really published a Binding for this Member').toBe(true)
      const written = await outcomeOf(() => w.team.postMainMessageForAgent(handle.agent,
        postRequest('e8-bound', w.workspaceId, w.projectRef, 'e8 bound')))
      expect(`${written.ok}|${written.kind}`,
        `the same Agent writes once the ledger binds its Session: ${written.text}`).toBe('true|committed')
      expect(mainBodies(w, w.workspaceId, w.projectRef).some(body => body.includes('e8 bound')),
        'and Main really carries it').toBe(true)
    } finally {
      fixture.remove()
      await handle.dispose()
    }
  })
})

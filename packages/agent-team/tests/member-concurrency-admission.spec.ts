import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { bindTypertRemote, Remote, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { AgentTeamLedger, agentTeamHostActor } from '../src/ledger.ts'
import { MemberConcurrencyAdmission } from '../src/member-concurrency-admission.ts'
import type { MemberConcurrencyBudget } from '../src/member-concurrency-admission.ts'
import type {
  AgentTeamAddMemberFromProfileResult,
  AgentTeamMemberId,
  AgentTeamProfileRevisionId,
  AgentTeamSubmitAgentProfileResult,
} from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'

/** One address of one Member, as the Host names a reservation's owner. */
const keyOf = (memberId: string, workspaceId = 'w1'): WorkspaceExecutionKey =>
  ({ memberId: memberId as AgentTeamMemberId, workspaceId: workspaceId as never })

/** The admission only ever compares an Agent by identity, so a bare marker stands in for a live one. */
const agentOf = (name: string): Agent => ({ name } as unknown as Agent)

const limited = (maxParallelAttempts: number): MemberConcurrencyBudget => ({ kind: 'limited', maxParallelAttempts })
const unlimited: MemberConcurrencyBudget = { kind: 'unlimited' }

const newTurn = (admission: MemberConcurrencyAdmission, memberId: string, budget: MemberConcurrencyBudget,
  options: { workspaceId?: string, agent?: Agent, start?: () => void } = {}) =>
  admission.startNewTurn({
    key: keyOf(memberId, options.workspaceId),
    agent: options.agent ?? agentOf(memberId),
    budget,
    start: options.start ?? (() => {}),
  })

/**
 * The Member-wide admission budget, one cell per承重格.
 *
 * Every case here reads the Module alone: the Host wiring (which call sites go through it, which budget the
 * ledger resolves) is proven separately in the Host spec, so a green cell here never stands in for the wiring.
 */
describe('Member concurrency admission', () => {
  it('U1 keeps the legacy behaviour while the effective policy is unset', () => {
    const admission = new MemberConcurrencyAdmission()
    const start = vi.fn()
    expect(newTurn(admission, 'member:a', unlimited, { start })).toEqual({ kind: 'bypassed' })
    expect(start).toHaveBeenCalledTimes(1)
    // Nothing was taken: the same Member can still admit the single slot an explicit budget of one allows.
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'refused', reason: 'budget-exceeded' })
  })

  it('U3 admits up to the explicit budget across two addresses of the same Member', () => {
    const admission = new MemberConcurrencyAdmission()
    const first = newTurn(admission, 'member:a', limited(2), { workspaceId: 'w1' })
    const second = newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2' })
    expect(first.kind).toBe('started')
    expect(second.kind).toBe('started')
    // The budget belongs to the Member, not the address: a second Workspace does not get its own two slots.
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w3' })).toEqual({
      kind: 'refused',
      reason: 'budget-exceeded',
      detail: expect.stringContaining('starts no external effect and is not queued'),
    })
  })

  it('U4 refuses before any external effect, and the slot is reusable once released', () => {
    const admission = new MemberConcurrencyAdmission()
    const held = newTurn(admission, 'member:a', limited(1))
    if (held.kind !== 'started' || held.reservation === undefined) throw new Error('the first turn was not admitted')
    const start = vi.fn()
    expect(newTurn(admission, 'member:a', limited(1), { start })).toMatchObject({ kind: 'refused', reason: 'budget-exceeded' })
    // The refused turn produced no external effect at all — the start callback never ran.
    expect(start).not.toHaveBeenCalled()
    admission.release(held.reservation)
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'started' })
  })

  it('U5 releases exactly one reservation, idempotently, and survives a throwing start', () => {
    const admission = new MemberConcurrencyAdmission()
    const first = newTurn(admission, 'member:a', limited(2))
    const second = newTurn(admission, 'member:a', limited(2))
    if (first.kind !== 'started' || second.kind !== 'started') throw new Error('two turns were not admitted')
    admission.release(first.reservation!)
    admission.release(first.reservation!)
    // Only one slot came back: the second reservation still holds, so the third turn is still refused.
    expect(newTurn(admission, 'member:a', limited(2))).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(2))).toMatchObject({ kind: 'refused' })
    // A start that throws takes no slot with it.
    const thrown = new Error('the turn never began')
    expect(() => admission.startNewTurn({ key: keyOf('member:b'), agent: agentOf('b'), budget: limited(1), start: () => { throw thrown } })).toThrow(thrown)
    expect(newTurn(admission, 'member:b', limited(1))).toMatchObject({ kind: 'started' })
  })

  it('U6 lets an already-running turn proceed without taking a second slot', () => {
    const admission = new MemberConcurrencyAdmission()
    const first = newTurn(admission, 'member:a', limited(1))
    expect(first).toMatchObject({ kind: 'started' })
    const steer = vi.fn()
    // A steer on the running turn is not a new turn: it neither consults the budget nor consumes a slot.
    expect(admission.startExistingTurn(steer)).toEqual({ kind: 'started' })
    expect(steer).toHaveBeenCalledTimes(1)
    expect(newTurn(admission, 'member:a', limited(1))).toMatchObject({ kind: 'refused' })
  })

  it('U8 refuses an unreadable or invalid budget instead of running the turn', () => {
    const admission = new MemberConcurrencyAdmission()
    for (const budget of [undefined, limited(0), limited(-1), limited(1.5), limited(Number.NaN)]) {
      const start = vi.fn()
      const outcome = admission.startNewTurn({ key: keyOf('member:a'), agent: agentOf('a'), budget: budget as MemberConcurrencyBudget | undefined, start })
      expect(outcome).toMatchObject({ kind: 'refused', reason: 'budget-unavailable' })
      expect(start).not.toHaveBeenCalled()
    }
  })

  it('U9 releases by address, by Member, or globally, and never across Members', () => {
    const admission = new MemberConcurrencyAdmission()
    const a1 = agentOf('a1')
    const a2 = agentOf('a2')
    const b1 = agentOf('b1')
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w1', agent: a1 })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2', agent: a2 })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:b', limited(1), { workspaceId: 'w1', agent: b1 })).toMatchObject({ kind: 'started' })
    // One address leaving frees that address only.
    admission.releaseKey(keyOf('member:a', 'w1'))
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w1' })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2' })).toMatchObject({ kind: 'refused' })
    // A Member-wide release frees that Member's addresses and leaves the other Member's slot alone.
    admission.releaseMember('member:a' as AgentTeamMemberId)
    expect(newTurn(admission, 'member:a', limited(2), { workspaceId: 'w2' })).toMatchObject({ kind: 'started' })
    expect(newTurn(admission, 'member:b', limited(1), { workspaceId: 'w1' })).toMatchObject({ kind: 'refused' })
    // Disposal clears every Member and refuses every later turn.
    admission.dispose()
    expect(newTurn(admission, 'member:b', limited(1), { workspaceId: 'w1' })).toMatchObject({ kind: 'refused', reason: 'budget-unavailable' })
  })
})

/**
 * The composer's Session Controller stand-in: it exposes the real `prompt` entry and, when the seam lets the
 * call through, starts a real turn on the live Agent that holds that Session. Every call it sees is recorded,
 * so "refused before the original method" and "delegated" are told apart by the record, not by a mock.
 */
class FixtureSessionController extends Service {
  readonly typertRemote = bindTypertRemote(this, 'sessionController', { namespace: 'session' })
  readonly originalCalls: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'sessionController')
  }

  @Remote('prompt')
  async prompt(request: { readonly sessionId: string }): Promise<{ readonly accepted: true }> {
    this.originalCalls.push(request.sessionId)
    const agent = this.ctx.agents.get(request.sessionId as SessionId)
    if (agent === undefined) throw new Error(`no live Agent holds Session '${request.sessionId}'`)
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'COMPOSER_INPUT' }] }))
    return { accepted: true }
  }
}

/** A Scripted adapter that parks one designated Session's first request at the real model boundary. */
class HeldAddressAdapter extends ScriptedAdapter {
  holdSession: string | undefined
  readonly reached = Promise.withResolvers<void>()
  readonly gate = Promise.withResolvers<void>()
  private held = false

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const sessionId = (options as { readonly sessionId?: string }).sessionId
    if (this.holdSession === undefined || sessionId !== this.holdSession || this.held) {
      yield* super.stream(options)
      return
    }
    this.held = true
    this.requests.push(options)
    this.requestSessions.push(sessionId)
    this.reached.resolve()
    // The abort contract every real adapter honours: disposal cancels the phase signal, so the gate ends
    // with it instead of pinning the disposer on a promise nobody resolves.
    const aborted = new Promise<'abort'>(resolve => {
      const signal = options.signal
      if (signal === undefined) return
      if (signal.aborted) { resolve('abort'); return }
      signal.addEventListener('abort', () => resolve('abort'), { once: true })
    })
    const outcome = await Promise.race([this.gate.promise.then(() => 'released' as const), aborted])
    if (outcome === 'abort') return
    for (const chunk of textResponse('First address finished.')) yield chunk
  }
}

const templateConfig = (concurrency: unknown) => ({
  persona: '',
  preset: 'team-member',
  model: { provider: 'mock', model: 'from-template' },
  tools: ['team_task'],
  permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
  delegation: { kind: 'unset' },
  concurrency,
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
})

const hosts: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of hosts.splice(0).reverse()) await harness.dispose()
})

/**
 * The composer request the shipped Controller accepts, narrowed to the fields this cell sends. The seam reads
 * `sessionId`; the rest is the real shape a Client submission carries.
 */
interface ComposerPromptRequest {
  readonly requestId: string
  readonly sessionId: string
  readonly mode: 'queue' | 'steer'
  readonly content: readonly { readonly type: 'text'; readonly text: string }[]
}

const promptRequest = (sessionId: string, token: string): ComposerPromptRequest => ({
  requestId: token, sessionId, mode: 'queue', content: [{ type: 'text', text: 'COMPOSER_INPUT' }],
})

describe('Member concurrency admission on the assembled Host', () => {
  it('U2b reads the durable `set(1)` budget and refuses the second address before any effect, then admits it once the first turn ends', async () => {
    const adapter = new HeldAddressAdapter()
    for (let index = 0; index < 24; index += 1) adapter.enqueue(textResponse('noted'))
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
      { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
    hosts.push(harness)
    const ctx = harness.ctx
    const team = ctx.agentTeam
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(RemoteAccess)
    await ctx.plugin(TypertGateway)
    const peer = new Peer(ctx.root, { principal: { kind: 'owner' } })
    ctx.provide('connection', { browserPeer: peer } as never)
    const invoke = <T>(method: string, request: unknown): Promise<T> =>
      ctx.typertGateway.invoke({ peer, namespace: 'agentTeam', method, args: { request } }) as Promise<T>

    // The budget comes from the durable chain the Host reads: shared revision -> personal revision -> Desired.
    const authored = await invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
      requestId: requestId('u2b-template'), expectedVersion: 0, name: 'U2b budgeted',
      config: templateConfig({ maxParallelAttempts: { kind: 'set', value: 1 } }),
    })
    expect(authored.kind, 'the shared revision carrying an explicit budget was created').toBe('accepted')
    if (authored.kind !== 'accepted') throw new Error('template was not created')
    const created = await invoke<AgentTeamAddMemberFromProfileResult>('addMemberFromProfile', {
      requestId: requestId('u2b-add'), workspaceId: harness.workspaceId, handle: 'u2b-budget',
      description: '', projectRefs: [], profileRevisionId: authored.revision.revisionId as AgentTeamProfileRevisionId,
    })
    expect(created.kind, 'the Member was created from that revision').toBe('accepted')
    if (created.kind !== 'accepted') throw new Error('creation refused')
    const memberId = created.value.status.member.memberId
    const ledger = team['ledger'] as AgentTeamLedger

    const alpha = harness.workspaceId
    const bindingA = team.executionBinding(memberId, alpha)!
    const a = ctx.agents.get(bindingA.currentSessionId)!
    expect(a, 'A holds the Agent activated by creation').toBeDefined()
    await a.whenIdle()
    await team.drainRouteWriters()

    const beta = WorkspaceId('workspace:u2b-beta')
    const betaPath = join(harness.root, 'beta')
    await mkdir(betaPath, { recursive: true })
    harness.workspaces.set(beta, { id: beta, path: betaPath, attachSession: async () => {} })
    await team.joinWorkspace({ requestId: requestId('u2b-join'), memberId, workspaceId: beta })
    await a.whenIdle()
    await team.drainRouteWriters()
    const bound = await ledger.createExecutionBinding({
      requestId: requestId('u2b-bind'), actor: agentTeamHostActor(), memberId,
      workspaceId: beta, sessionId: SessionId('session:u2b-beta'),
    })
    expect(bound.committed, 'B has a real committed Binding before Host recovery').toBe(true)
    await team.recoverMember({ requestId: requestId('u2b-recover'), memberId, workspaceId: beta })
    const bindingB = team.executionBinding(memberId, beta)!
    const b = ctx.agents.get(bindingB.currentSessionId)!
    expect(b, 'B holds the Agent activated by Host recoverMember').toBeDefined()
    expect(b, 'the two addresses hold distinct Agents').not.toBe(a)
    expect(bindingB.currentSessionId, 'and distinct Sessions').not.toBe(bindingA.currentSessionId)
    await a.whenIdle()
    await b.whenIdle()
    await team.drainRouteWriters()

    // The durable half of U2b: a real Member-wide budget, read from Desired -> revision -> effective policy.
    const desired = ledger.desiredProfileOf(memberId)
    expect(desired, 'the Member carries a Desired').toBeDefined()
    const revision = ledger.profileRevisionOf(desired!.revisionId)
    expect(revision?.config.concurrency.maxParallelAttempts, 'the desired revision carries the explicit budget')
      .toStrictEqual({ kind: 'set', value: 1 })

    // The real prompt seam the shipped Host installs over `sessionController.prompt`.
    await ctx.plugin(FixtureSessionController)
    const fixture = ctx.get('sessionController') as unknown as FixtureSessionController
    // Read `prompt` off the Context, which is where the installed accessor sits: this is the shipped entry.
    const composer = (request: ComposerPromptRequest) =>
      (ctx as unknown as { sessionController: { prompt(request: ComposerPromptRequest): Promise<{ accepted: true }> } })
        .sessionController.prompt(request)
    const before = adapter.requests.length
    const sessionIdOf = (agent: Agent) => String(agent.session.id)
    const requestsFor = (agent: Agent) => adapter.requestSessions.filter(id => id === sessionIdOf(agent)).length
    const turnsStarted = (agent: Agent) => agent.session.ownEvents().filter(event => event.type === 'turn/start').length
    const turnEnds = (agent: Agent) => agent.session.ownEvents().flatMap(event =>
      event.type === 'turn/end' ? [event.data.reason.kind] : [])
    const baselineA = requestsFor(a)
    const baselineB = requestsFor(b)
    expect(turnsStarted(a), 'A starts from a settled address').toBe(turnEnds(a).length)
    expect(turnsStarted(b), 'B starts from a settled address').toBe(turnEnds(b).length)

    // A: a new turn through the composer seam, held at the real model boundary.
    adapter.holdSession = sessionIdOf(a)
    const startedA = composer(promptRequest(sessionIdOf(a), 'u2b-prompt-a'))
    await adapter.reached.promise
    expect(fixture.originalCalls, 'A reached the original prompt method').toEqual([sessionIdOf(a)])
    expect(requestsFor(a), 'A produced one real model request').toBe(baselineA + 1)
    expect(a.status, 'and its turn is the live effect being held').toBe('running')
    expect(turnsStarted(a), 'A really started a turn').toBe(turnEnds(a).length + 1)

    // B: a second address of the same Member must be refused before the original method and before any effect.
    const refused = (() => {
      try {
        composer(promptRequest(sessionIdOf(b), 'u2b-prompt-b-refused'))
        return undefined
      } catch (error) {
        return error
      }
    })()
    expect(refused, 'B was refused rather than run').toBeInstanceOf(RemoteError)
    expect((refused as RemoteError).code, 'the refusal is the typed Member budget refusal').toBe('team/concurrency-budget-exceeded')
    expect((refused as RemoteError).details, 'and it names the budget the Host actually read')
      .toMatchObject({ memberId: String(memberId), maxParallelAttempts: 1 })
    expect(fixture.originalCalls, 'B never reached the original prompt method').toEqual([sessionIdOf(a)])
    expect(requestsFor(b), 'B produced no model request').toBe(baselineB)
    expect(turnsStarted(b), 'B started no turn').toBe(turnEnds(b).length)
    expect(adapter.requests.length, 'no adapter request was added by the refused prompt').toBe(before + 1)
    expect(startedA, 'the admitted prompt is still the pending one').toBeInstanceOf(Promise)

    // Release A at the effect boundary; its turn end is what hands the Member slot back.
    const endsA = turnEnds(a).length
    adapter.gate.resolve()
    await waitFor(() => turnEnds(a).length > endsA ? true : undefined, 10_000)
    await a.whenIdle()
    await team.drainRouteWriters()
    expect(turnEnds(a).at(-1), 'A finished a real turn').toBe('completed')
    expect(a.status).toBe('idle')

    // B's successor new turn: accepted, and it produces exactly one real model request.
    const startedB = composer(promptRequest(sessionIdOf(b), 'u2b-prompt-b-after'))
    await startedB
    await waitFor(() => turnEnds(b).length > 0 && b.status === 'idle' ? true : undefined, 10_000)
    await team.drainRouteWriters()
    expect(fixture.originalCalls, 'B reached the original prompt method once released').toEqual([sessionIdOf(a), sessionIdOf(b)])
    expect(requestsFor(b), 'B produced exactly one real model request').toBe(baselineB + 1)
    expect(turnsStarted(b), 'B really started a turn').toBe(turnEnds(b).length)
    expect(turnEnds(b).at(-1), 'and it completed').toBe('completed')
  }, 120_000)
})

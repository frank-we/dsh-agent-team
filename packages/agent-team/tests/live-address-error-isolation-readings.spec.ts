import { expect, it } from 'vitest'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-boot.ts'

const FAILURE = 'B_STORY_12_FAILURE_138'
const B_INPUT = 'B_FAIL_138'
const A_INPUT = 'A_AFTER_B_FAIL_138'
const ANSWER = '138 ordinary answered'

class OneAddressFailureAdapter extends ScriptedAdapter {
  failedSession: string | undefined
  observe: (sessionId: string | undefined, purpose: GenerateOptions['purpose']) => void = () => {}

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const id = (options as { readonly sessionId?: string }).sessionId
    this.observe(id, options.purpose)
    if (this.failedSession !== undefined && id === this.failedSession && options.purpose === undefined) {
      this.requests.push(options)
      this.requestSessions.push(id)
      this.failedSession = undefined
      throw new Error(FAILURE)
    }
    yield* super.stream(options)
  }
}

const turnEnds = (agent: Agent): number =>
  agent.session.ownEvents().filter(event => event.type === 'turn/end').length

it('B fails a real ordinary model turn; A then answers at its original address without clearing B', async () => {
  const require = createRequire(import.meta.url)
  const checkout = resolve(import.meta.dirname, '../../..')
  const assembly = await Promise.all([
    ['@contexera/dsh-agent-team/member-context', 'packages/agent-team/lib/member-context.js'],
    ['@contexera/dsh-agent-team/member-time-context', 'packages/agent-team/lib/member-time-context.js'],
    ['@contexera/dsh-agent-team/tools', 'packages/tool-agent-team/lib/index.js'],
  ].map(async ([specifier, relativePath]) => {
    const path = await realpath(require.resolve(specifier!))
    expect(path, `${specifier} must resolve to this checkout's real lib`).toBe(join(checkout, relativePath!))
    return { specifier, path, sha256: createHash('sha256').update(await readFile(path)).digest('hex') }
  }))
  console.log('138 assembly', JSON.stringify(assembly))
  const adapter = new OneAddressFailureAdapter()
  for (let i = 0; i < 24; i += 1) adapter.enqueue(textResponse(ANSWER))
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', {
    ordinaryDelivery: { windowMs: 0, cooldownMs: 0 },
  })
  const trace: Array<{ kind: string; sessionId: string | undefined; data: unknown }> = []
  let phase = 'P: dual live addresses'
  const off: Array<() => void> = []
  try {
    const team = h.ctx.agentTeam
    const added = await team.addMember({
      requestId: requestId('138-add'), workspaceId: h.workspaceId,
      handle: 'error-live-138', description: '', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    const alpha = h.workspaceId
    const bindingA = team.executionBinding(memberId, alpha)!
    const a = h.ctx.agents.get(bindingA.currentSessionId)!
    expect(a, 'A holds the Agent activated by addMember').toBeDefined()
    await a.whenIdle()
    await team.drainRouteWriters()

    const beta = WorkspaceId('workspace:error-live-138-b')
    const betaPath = join(h.root, 'beta')
    await mkdir(betaPath, { recursive: true })
    h.workspaces.set(beta, { id: beta, path: betaPath, attachSession: async () => {} })
    await team.joinWorkspace({ requestId: requestId('138-join'), memberId, workspaceId: beta })
    await a.whenIdle()
    await team.drainRouteWriters()
    const ledger = team['ledger'] as AgentTeamLedger
    const bound = await ledger.createExecutionBinding({
      requestId: requestId('138-bind'), actor: agentTeamHostActor(), memberId,
      workspaceId: beta, sessionId: SessionId('session:error-live-138-b'),
    })
    expect(bound.committed, 'B has a real committed Binding before Host recovery').toBe(true)
    await team.recoverMember({ requestId: requestId('138-start'), memberId, workspaceId: beta })
    const bindingB = team.executionBinding(memberId, beta)!
    const b = h.ctx.agents.get(bindingB.currentSessionId)!
    expect(b, 'B holds the Agent activated by Host recoverMember').toBeDefined()
    expect(b, 'the two addresses hold distinct Agents').not.toBe(a)
    expect(bindingB.currentSessionId, 'the two Bindings hold distinct Sessions').not.toBe(bindingA.currentSessionId)
    await a.whenIdle()
    await b.whenIdle()
    await team.drainRouteWriters()
    const bindings = structuredClone({ a: team.executionBinding(memberId, alpha), b: team.executionBinding(memberId, beta) })
    const executionAt = (workspaceId: WorkspaceId) =>
      structuredClone(team.membersForClient({ workspaceId }).find(x => x.member.memberId === memberId)!.execution!)
    const before = { a: executionAt(alpha), b: executionAt(beta), bindings }
    console.log('138 P readings', JSON.stringify({ memberId, alpha, beta, before }))
    expect(bindings.a?.state).toBe('active')
    expect(bindings.b?.state).toBe('active')
    expect(before.a).toMatchObject({ started: true, availability: 'active', presence: 'available' })
    expect(before.b).toMatchObject({ started: true, availability: 'active', presence: 'available' })

    adapter.observe = (sessionId, purpose) => trace.push({ kind: 'adapter/request', sessionId, data: { purpose: purpose ?? 'ordinary' } })
    off.push(h.ctx.on('session/event', (session, event) => {
      if (session !== a.session && session !== b.session) return
      if (event.type === 'turn/start' || event.type === 'assistant/message' || event.type === 'turn/end') {
        trace.push({ kind: event.type, sessionId: String(session.id), data: structuredClone(event.data) })
      }
    }))
    const errors: Array<{ sessionId: string; detail: string }> = []
    off.push(h.ctx.on('agent/error', ({ agent, error }) => {
      if (agent !== a && agent !== b) return
      const observation = { sessionId: String(agent.session.id), detail: error instanceof Error ? error.message : String(error) }
      errors.push(observation)
      trace.push({ kind: 'agent/error', sessionId: observation.sessionId, data: observation.detail })
    }))
    const requestsSince = (start: number, agent: Agent) => adapter.requests.slice(start).flatMap((request, index) =>
      adapter.requestSessions[start + index] !== String(agent.session.id) || request.purpose !== undefined ? [] : [{
        index: start + index, sessionId: adapter.requestSessions[start + index], purpose: request.purpose ?? 'ordinary',
        model: request.model, hasBInput: request.messages.some(message => message.content.some(part => part.type === 'text' && part.text === B_INPUT)),
        hasAInput: request.messages.some(message => message.content.some(part => part.type === 'text' && part.text === A_INPUT)),
      }])

    phase = 'B: real ordinary failure and local diagnostic'
    const bStart = b.session.ownEvents().length
    const beforeB = turnEnds(b)
    const requestsStartB = adapter.requests.length
    adapter.failedSession = String(b.session.id)
    b.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: B_INPUT }] }))
    await waitFor(() => turnEnds(b) > beforeB ? true : undefined, 10_000)
    await b.whenIdle()
    await team.drainRouteWriters()
    const bEvents = structuredClone(b.session.ownEvents().slice(bStart))
    const bRequests = requestsSince(requestsStartB, b)
    const bFailed = executionAt(beta)
    console.log('138 B readings', JSON.stringify({ errors, bRequests, bEvents, execution: bFailed, trace }))
    expect(bRequests, 'B reached the normal model adapter exactly once in the measured window').toHaveLength(1)
    expect(bRequests[0]?.hasBInput, 'the model request contains this B input').toBe(true)
    expect(errors.filter(error => error.sessionId === String(b.session.id)).map(error => error.detail)).toEqual([FAILURE])
    expect(bEvents.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind)).toEqual(['error'])
    expect(bFailed.presence, 'the Client projection for B reports its runtime failure').toBe('error')
    expect(bFailed.diagnostic).toMatchObject({ class: 'runtime', detail: FAILURE })

    phase = 'A: new ordinary answer after B failed'
    const aStart = a.session.ownEvents().length
    const beforeA = turnEnds(a)
    const requestsStartA = adapter.requests.length
    const traceStartA = trace.length
    a.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: A_INPUT }] }))
    await waitFor(() => turnEnds(a) > beforeA ? true : undefined, 10_000)
    await a.whenIdle()
    await team.drainRouteWriters()
    const aEvents = structuredClone(a.session.ownEvents().slice(aStart))
    const aRequests = requestsSince(requestsStartA, a)
    const answers = aEvents.flatMap(event => event.type !== 'assistant/message' ? []
      : event.data.message.content.flatMap(part => part.type === 'text' ? [part.text] : []))
    const after = { a: executionAt(alpha), b: executionAt(beta), bindings: structuredClone({
      a: team.executionBinding(memberId, alpha), b: team.executionBinding(memberId, beta),
    }) }
    console.log('138 A/I readings', JSON.stringify({ aRequests, answers, aEvents, before, bFailed, after, traceStartA, trace }))
    expect(aRequests, 'A reached the ordinary adapter after the B error boundary').toHaveLength(1)
    expect(aRequests[0]?.hasAInput, 'A request contains the new post-failure input').toBe(true)
    expect(answers, 'only the new A turn can supply this answer').toEqual([ANSWER])
    expect(aEvents.filter(event => event.type === 'turn/end').map(event => event.data.reason.kind)).toEqual(['completed'])
    expect(after.a, 'A success is visible at A itself').toMatchObject({ started: true, availability: 'active', presence: 'available' })
    expect(trace.slice(0, traceStartA).some(event => event.kind === 'agent/error' && event.sessionId === String(b.session.id))).toBe(true)
    expect(trace.slice(traceStartA).some(event => event.kind === 'adapter/request' && event.sessionId === String(a.session.id))).toBe(true)

    phase = 'I: original Bindings and B diagnostic survive A success'
    expect(after.bindings).toEqual(bindings)
    expect(h.ctx.agents.get(bindings.a!.currentSessionId), 'A kept its exact original Agent').toBe(a)
    expect(h.ctx.agents.get(bindings.b!.currentSessionId), 'B was not silently reopened').toBe(b)
    expect(after.b.presence, 'A success did not clear B error presence').toBe('error')
    expect(after.b.diagnostic, 'A success did not replace or clear B diagnostic').toEqual(bFailed.diagnostic)
    expect(trace.map(event => `${event.sessionId === String(b.session.id) ? 'B' : 'A'}:${event.kind}`)).toEqual([
      'B:turn/start', 'B:adapter/request', 'B:agent/error', 'B:turn/end',
      'A:turn/start', 'A:adapter/request', 'A:assistant/message', 'A:turn/end',
    ])
    const artifact = process.env.RE2_138_READINGS
    if (artifact !== undefined) await writeFile(artifact, JSON.stringify({
      assembly, memberId, alpha, beta, before, errors, bRequests, bEvents, bFailed,
      aRequests, answers, aEvents, after, traceStartA, trace,
    }, null, 2) + '\n')
  } catch (error) {
    console.log('138 first failure', JSON.stringify({ phase, detail: error instanceof Error ? error.message : String(error), trace }))
    throw error
  } finally {
    for (const dispose of off.reverse()) dispose()
    await h.dispose()
  }
})

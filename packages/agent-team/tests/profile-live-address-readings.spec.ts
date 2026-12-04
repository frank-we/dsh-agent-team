/**
 * Card 133 preflight: one Member, two live Workspace addresses, one new Desired
 * revision. A applies it; B cannot, because its own address denies the one tool
 * the revision requires — and the tool's effect reads back refused through the
 * public dispatch. These are mechanism readings, not the page journey: the Q89
 * sentence, the revision identification on the page, and the business-success
 * claim stay outside this card, and a scripted adapter ack is not a business
 * claim.
 *
 * Cells (issue 133 §5): P dual live addresses of one Member; L the local
 * restriction seam; D the single new Desired; A the success control; B the local
 * real failure; N no contagion; F the tool-effect refusal. Setup follows the
 * shipped dual-address and owner-Gateway fixtures; the only test-owned surface
 * is this file.
 */
import { afterEach, expect, it } from 'vitest'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type {
  AgentTeamAddMemberFromProfileResult,
  AgentTeamAgentProfileConfigInput,
  AgentTeamMemberDesiredProfileResult,
  AgentTeamProfileActual,
  AgentTeamSetMemberDesiredProfileWireResult,
  AgentTeamSubmitAgentProfileResult,
} from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitFor } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const unset = { kind: 'unset' } as const

const turnEnds = (agent: Agent): number =>
  agent.session.ownEvents().filter(event => event.type === 'turn/end').length

/** One ordinary turn on the legal entry, settled by a NEW turn/end, then idle and drained. */
async function ordinaryTurn(harness: MemberBootResult, team: { drainRouteWriters(): Promise<void> }, adapter: ScriptedAdapter, agent: Agent, text: string): Promise<void> {
  const before = turnEnds(agent)
  adapter.enqueue(textResponse('133 noted'))
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
  await waitFor(() => (turnEnds(agent) > before ? true : undefined))
  await agent.whenIdle()
  await team.drainRouteWriters()
}

it('133: one Member, two live addresses, one new Desired — A applies, B fails its own tools axis, the tool effect is refused', async () => {
  const adapter = new ScriptedAdapter()
  for (let i = 0; i < 24; i += 1) adapter.enqueue(textResponse('133 noted'))
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', {
    ordinaryDelivery: { windowMs: 0, cooldownMs: 0 },
  })
  boots.push(h)
  const team = h.ctx.agentTeam
  await h.ctx.plugin(TypertRegistry)
  await h.ctx.plugin(RemoteAccess)
  await h.ctx.plugin(TypertGateway)
  const peer = new Peer(h.ctx.root, { principal: { kind: 'owner' } })
  h.ctx.provide('connection', { browserPeer: peer } as never)
  const invoke = <T>(method: string, request: unknown): Promise<T> =>
    h.ctx.typertGateway.invoke({ peer, namespace: 'agentTeam', method, args: { request } }) as Promise<T>

  const unsetPolicy = { kind: 'unset' } as const
  const config: AgentTeamAgentProfileConfigInput = {
    persona: '', preset: 'team-member', model: { provider: 'mock', model: 'mock' }, tools: [],
    permissions: { shell: unsetPolicy, fileWrite: unsetPolicy, network: unsetPolicy }, delegation: unsetPolicy,
    concurrency: { maxParallelAttempts: unsetPolicy },
    budget: { maxTokensPerAttempt: unsetPolicy, maxAttemptsPerTask: unsetPolicy },
    memoryPolicy: { autoPublish: unsetPolicy, requireConfirmation: unsetPolicy },
  }
  const r1 = await invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
    requestId: requestId('133-r1'), expectedVersion: 0, name: 'Live Profile 133', config,
  })
  if (r1.kind !== 'accepted') throw new Error(`R1 setup refused: ${r1.kind}`)
  const added = await invoke<AgentTeamAddMemberFromProfileResult>('addMemberFromProfile', {
    requestId: requestId('133-member'), workspaceId: h.workspaceId,
    handle: 'live-profile-133', description: '', projectRefs: [], profileRevisionId: r1.revision.revisionId,
  })
  if (added.kind !== 'accepted') throw new Error(`Member setup refused: ${added.kind}`)
  const memberId = added.value.status.member.memberId
  const ledger = h.ctx.agentTeam['ledger'] as AgentTeamLedger
  const alpha = h.workspaceId
  const beta = WorkspaceId('workspace:live-profile-133-beta')
  h.workspaces.set(beta, { id: beta, path: h.checkout, attachSession: async () => {} })
  await h.ctx.agentTeam.joinWorkspace({ requestId: requestId('133-join'), memberId, workspaceId: beta })
  const bound = await ledger.createExecutionBinding({ requestId: requestId('133-bind-b'),
    actor: agentTeamHostActor(), memberId, workspaceId: beta, sessionId: SessionId('session:live-profile-133-beta') })
  expect(bound.committed, 'the second address holds a committed Binding').toBe(true)
  await h.ctx.agentTeam.recoverMember({ requestId: requestId('133-start-b'), memberId, workspaceId: beta })
  const bindingA = h.ctx.agentTeam.executionBinding(memberId, alpha)!
  const bindingB = h.ctx.agentTeam.executionBinding(memberId, beta)!
  const a = h.ctx.agents.get(bindingA.currentSessionId)!
  const b = h.ctx.agents.get(bindingB.currentSessionId)!
  expect(a, 'address A holds a live Agent').toBeDefined()
  expect(b, 'address B holds a live Agent').toBeDefined()
  expect(b, 'and the two addresses are not one Agent').not.toBe(a)
  expect(bindingB.currentSessionId, 'their Sessions differ').not.toBe(bindingA.currentSessionId)
  await a.whenIdle()
  await b.whenIdle()
  await team.drainRouteWriters()
  const bindings = structuredClone({ a: bindingA, b: bindingB })
  const actualAt = (workspaceId: WorkspaceId) =>
    invoke<AgentTeamProfileActual>('memberProfileActual', { memberId, workspaceId })
  const readDesired = () => invoke<AgentTeamMemberDesiredProfileResult>('memberDesiredProfile', { memberId })

  await ordinaryTurn(h, team, adapter, a, '133-before-a')
  await ordinaryTurn(h, team, adapter, b, '133-before-b')
  expect((await actualAt(alpha)).application.kind, 'A applied R1').toBe('applied')
  expect((await actualAt(beta)).application.kind, 'B applied R1').toBe('applied')
  expect(h.ctx.tools.schemas(a).map(t => t.name), 'A sees team_view before the restriction').toContain('team_view')
  expect(h.ctx.tools.schemas(b).map(t => t.name), 'B sees team_view before the restriction').toContain('team_view')

  const release = b.ctx.tools.restrict({ deny: ['team_view'] })
  try {
    expect(h.ctx.tools.schemas(a).map(t => t.name), 'the deny did not touch A').toContain('team_view')
    expect(h.ctx.tools.schemas(b).map(t => t.name), 'B no longer sees team_view').not.toContain('team_view')

    const r2 = await invoke<AgentTeamSubmitAgentProfileResult>('submitAgentProfile', {
      requestId: requestId('133-r2'), profileId: r1.profile.profileId,
      expectedVersion: r1.profile.headVersion, name: r1.profile.name, config: { ...config, tools: ['team_view'] },
    })
    if (r2.kind !== 'accepted') throw new Error(`R2 setup refused: ${r2.kind}`)
    const desiredBefore = await readDesired()
    if (desiredBefore.version === undefined) throw new Error('durable Desired has no version')
    const selected = await invoke<AgentTeamSetMemberDesiredProfileWireResult>('setMemberDesiredProfile', {
      requestId: requestId('133-select-r2'), memberId, revisionId: r2.revision.revisionId,
      expectedDesiredVersion: desiredBefore.version,
    })
    expect(selected.kind, 'the Member selected R2').toBe('accepted')

    await ordinaryTurn(h, team, adapter, a, '133-after-a')
    await ordinaryTurn(h, team, adapter, b, '133-after-b')
    const actualA = await actualAt(alpha)
    const actualB = await actualAt(beta)
    for (const actual of [actualA, actualB]) {
      expect(actual.desired.revisionId, 'each address reads the same new Desired').toBe(r2.revision.revisionId)
      expect(actual.application.revisionId, 'and the application carries that revision').toBe(r2.revision.revisionId)
    }
    expect(actualA.application.kind, 'A applied R2').toBe('applied')
    expect(actualB.application, 'B failed its own application').toMatchObject({ kind: 'failed', code: 'capability-apply-failed' })
    expect(actualB.fields.find(f => f.field === 'tools'), 'the tools axis is the failed one').toMatchObject({ state: 'failed' })
    expect(actualB.fields.find(f => f.field === 'tools')?.detail, 'and the detail names the missing tool').toContain('team_view')
    expect(actualB.key, 'the failed actual is keyed to B').toEqual({ memberId, workspaceId: beta })

    await ordinaryTurn(h, team, adapter, a, '133-a-still-usable')
    expect((await actualAt(alpha)).application, 'B’s failure did not move A').toEqual(actualA.application)
    expect(h.ctx.agentTeam.executionBinding(memberId, alpha)).toEqual(bindings.a)
    expect(h.ctx.agentTeam.executionBinding(memberId, beta)).toEqual(bindings.b)
    expect(h.ctx.agents.get(bindings.a.currentSessionId)).toBe(a)
    expect(h.ctx.agents.get(bindings.b.currentSessionId)).toBe(b)

    const dispatched: string[] = []
    const offDispatch = h.ctx.on('tools/execute', async (exec, next) => {
      if ((exec.agent === a && exec.callId === ToolCallId('133-effect-a'))
        || (exec.agent === b && exec.callId === ToolCallId('133-effect-b'))) dispatched.push(String(exec.callId))
      return next()
    })
    let effectA: Awaited<ReturnType<typeof h.ctx.tools.execute>> | undefined
    let effectB: Awaited<ReturnType<typeof h.ctx.tools.execute>> | undefined
    try {
      effectA = await h.ctx.tools.execute({ agent: a, name: 'team_view', arguments: { workspace: alpha },
        callId: ToolCallId('133-effect-a'), signal: new AbortController().signal })
      effectB = await h.ctx.tools.execute({ agent: b, name: 'team_view', arguments: { workspace: beta },
        callId: ToolCallId('133-effect-b'), signal: new AbortController().signal })
      expect(effectA.isError, 'A’s identical call is the success control').toBe(false)
      expect(effectB.isError, 'B’s required tool effect is refused').toBe(true)
      expect(dispatched, 'the refused call never reached dispatch').toEqual(['133-effect-a'])
    } finally { offDispatch() }

    const turnEndReason = (agent: Agent): string => {
      const last = agent.session.ownEvents().findLast(event => event.type === 'turn/end')
      return JSON.stringify((last?.data as { reason?: unknown } | undefined)?.reason)
    }
    console.log('133 readings', JSON.stringify({
      actualA, actualB, effectA, effectB, bindings, dispatched,
      turnEndReasons: { afterA: turnEndReason(a), afterB: turnEndReason(b) },
      requests: adapter.requests.map((request, index) => ({
        sessionId: adapter.requestSessions[index], model: request.model, purpose: request.purpose,
      })),
    }))
  } finally { release() }
})

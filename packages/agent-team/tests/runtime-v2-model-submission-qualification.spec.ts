import { originSessionFor } from './helpers/member-session.ts'
/**
 * Issue 21: a Session model submission qualifies through the Member's origin
 * Binding, not through the Member's compatible Session field.
 *
 * Every case runs the real Host inside a real Cordis tree and reaches the
 * adapter through the real Typert Gateway with an authenticated owner `Peer`,
 * exactly as the shipped Client does. The fixture Session Controller stands in
 * for the shipped one and records what the *original* method observed, so a
 * delegation and a bypass are told apart by counting calls and by the Peer each
 * call spoke for — never by a mocked classifier.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { SessionId } from '@deepseek-ai/dsh-session'
import { bindTypertRemote, Remote } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { SESSION_MODEL_SUBMISSION_REFUSALS, SessionModelSubmissionRefusal } from '../src/session-model-submission.ts'
import type { AgentTeamAgentMember, AgentTeamMemberId } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

/** The Session Controller stand-in: it exposes the real entry point and records every original call. */
class ObservableSessionController extends Service {
  readonly typertRemote = bindTypertRemote(this, 'sessionController', { namespace: 'session' })
  readonly originalCalls: string[] = []
  readonly defaultSaves: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'sessionController')
  }

  @Remote('selectModel')
  async selectModel(request: { readonly sessionId: string; readonly provider: string; readonly model: string }) {
    this.originalCalls.push(request.sessionId)
    this.defaultSaves.push(`${request.provider}/${request.model}`)
    return { selected: { provider: request.provider, model: request.model } }
  }
}

interface Scene {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly controller: ObservableSessionController
  readonly adapter: ScriptedAdapter
  readonly member: AgentTeamAgentMember
  readonly memberId: AgentTeamMemberId
  /** The Session id the Member row records, which a divergent Binding target no longer matches. */
  readonly creationSession: SessionId
  readonly submit: (sessionId: SessionId, model: string) => Promise<unknown>
  readonly classify: (sessionId: SessionId) => { readonly kind: string } & Record<string, unknown>
}

/** Assemble the real Host plus the real Gateway seam over one throwaway medium. */
async function scene(handle = 'saved'): Promise<Scene> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const ctx = harness.ctx
  const team = ctx.agentTeam
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(ObservableSessionController)
  const peer = new Peer(ctx.root, { principal: { kind: 'owner' } })
  const added = await team.addMember({ requestId: requestId(`model-add-${handle}`), workspaceId: harness.workspaceId,
    handle, description: '', presetId: 'team-member', projectRefs: [] })
  const member = added.status.member
  return {
    harness, team, ledger: team['ledger']!, controller: ctx.get('sessionController') as unknown as ObservableSessionController,
    adapter, member, memberId: member.memberId, creationSession: originSessionFor(ctx.agentTeam, member),
    submit: (sessionId, model) => ctx.typertGateway.invoke({ namespace: 'session', method: 'selectModel', peer,
      args: { request: { sessionId, provider: 'mock', model } } }),
    classify: sessionId => team['classifyModelSubmission']({ sessionId, principalKind: 'owner' }) as
      { readonly kind: string } & Record<string, unknown>,
  }
}

/** The stable refusal code a rejected submission carries, or undefined when it was admitted. */
async function refusalCode(operation: Promise<unknown>): Promise<string | undefined> {
  try {
    await operation
    return undefined
  } catch (error) {
    return error instanceof SessionModelSubmissionRefusal ? error.code : undefined
  }
}

/**
 * Move only the durable facts that classification reads: suspend through the
 * public call, restore the enabled identity without Host activation, replace the
 * origin Binding onto `target`, then hand the classifier a real Agent handle on
 * that target. Nothing here claims activation, preset, or route completion.
 */
async function divergeBinding(s: Scene, target: SessionId) {
  await s.team.suspendMember({ requestId: requestId('model-stop-old'), memberId: s.memberId })
  await s.ledger.resumeMember({ requestId: requestId('model-enable-identity'),
    actor: agentTeamHumanActor(), memberId: s.memberId })
  const before = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
  const replaced = await s.ledger.replaceExecutionBinding({ requestId: requestId('model-move-target'),
    actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
    expectedSessionId: before.currentSessionId, expectedGeneration: before.generation, sessionId: target })
  return replaced.value
}

describe('issue 21: a model submission qualifies through the origin Binding', () => {
  it('delegates the current Team Session to its durable target with zero ledger appends and zero model requests', async () => {
    const s = await scene()
    const before = s.ledger.status().operationCount
    expect(s.classify(s.creationSession), 'the live handle plus its active origin Binding is the Team verdict')
      .toEqual({ kind: 'team-member', memberId: s.memberId })
    expect(s.ledger.status().operationCount, 'classification appends nothing').toBe(before)

    expect(await s.submit(s.creationSession, 'next-model'), 'the Gateway delegates the same Session')
      .toMatchObject({ memberId: s.memberId, accepted: { provider: 'mock', model: 'next-model' }, applied: false })
    expect(s.controller.originalCalls, 'the original method never runs').toEqual([])
    expect(s.controller.defaultSaves, 'and no Host-default save happens').toEqual([])
    expect(s.adapter.requests, 'a model save is not a model request').toEqual([])
    expect(s.ledger.modelTargetOf(s.memberId).target, 'the durable Member target carries the save')
      .toEqual({ provider: 'mock', model: 'next-model' })
  }, 60_000)

  it('runs the original method exactly once for an ordinary Session and keeps its receiver contract', async () => {
    const s = await scene()
    const outside = SessionId('session:ordinary-model-submission')
    expect(s.classify(outside), 'a Session no Team fact describes is ordinary').toEqual({ kind: 'ordinary' })
    expect(await s.submit(outside, 'plain-model')).toEqual({ selected: { provider: 'mock', model: 'plain-model' } })
    expect(s.controller.originalCalls, 'the original ran once, for this Session').toEqual([outside])
    expect(s.controller.defaultSaves, 'with the default save the original path performs').toEqual(['mock/plain-model'])
    expect(s.ledger.getMember(s.memberId)?.model, 'the Team Member target is untouched').toBeUndefined()
  }, 60_000)

  it('still classifies as the Team when the Binding target diverges from the Member Session row', async () => {
    const s = await scene()
    const target = SessionId('session:model-submission-target')
    await divergeBinding(s, target)
    // The fork is what the classifier must face: the row still names the old
    // Session, the Binding names the target, and the target has no live Agent.
    expect(s.ledger.storedSessionOf(s.memberId), 'the compatible row keeps the creation Session').toBe(s.creationSession)
    expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!.currentSessionId).toBe(target)

    expect(s.classify(target), 'a Binding target without a live Agent is not granted, but is refused')
      .toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(target, 'fork-model')), 'and the Gateway refuses rather than running the original')
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls).toEqual([])
    expect(s.controller.defaultSaves).toEqual([])

    const handle = await s.harness.ctx.agents.create({ sessionId: target })
    originExecutionFixture(s.team, s.memberId).inject(handle)
    expect(handle.agent.session.id, 'the exact real handle holds the Binding target').toBe(target)
    expect(s.classify(target), 'the same Session now qualifies through the Binding, not the row')
      .toEqual({ kind: 'team-member', memberId: s.memberId })
    expect(await s.submit(target, 'fork-model'), 'and delegates to the Member target')
      .toMatchObject({ memberId: s.memberId, applied: false })
    expect(s.controller.originalCalls, 'the original still never ran').toEqual([])
    expect(s.controller.defaultSaves).toEqual([])
    expect(s.ledger.modelTargetOf(s.memberId).target).toEqual({ provider: 'mock', model: 'fork-model' })
  }, 60_000)

  it('refuses the old Session on the compatible field alone, in both the live and the handle-less window', async () => {
    const s = await scene()
    const target = SessionId('session:model-submission-replacement')
    // The live handle of the generation the suspend is about to retire: it is
    // the Agent a stale submission would still be holding.
    const retired = originExecutionFixture(s.team, s.memberId).read()!
    await divergeBinding(s, target)
    expect(originExecutionFixture(s.team, s.memberId).read() !== undefined, 'the suspend released the old Agent').toBe(false)
    expect(s.classify(s.creationSession), 'the compat Session is a deny-only clue without a live handle')
      .toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(s.creationSession, 'old-model')))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls).toEqual([])

    // A handle that still holds the retired Session cannot revive the Member's
    // qualification either: the Binding no longer records it.
    originExecutionFixture(s.team, s.memberId).inject(retired)
    expect(retired.agent.session.id, 'the reinstated handle really holds the retired Session').toBe(s.creationSession)
    expect(s.classify(s.creationSession), 'a live handle on the retired Session is refused, never granted')
      .toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(s.creationSession, 'old-model')))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls).toEqual([])
    expect(s.controller.defaultSaves).toEqual([])
  }, 60_000)

  it('refuses a claimed Session whose origin Binding is retired, and a Session with no Binding at all', async () => {
    const s = await scene()
    const held = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
    await s.ledger.retireExecutionBinding({ requestId: requestId('model-retire'),
      actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation })
    expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!.state).toBe('retired')
    expect(s.classify(s.creationSession), 'the live handle is there but the Binding is retired').toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(s.creationSession, 'retired-model'))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls).toEqual([])

    // A Member written straight into the ledger holds no Binding: a seed from
    // its compatible Session field is exactly what this read must not do.
    const unbound = SessionId('session:model-submission-unbound')
    const handle = await s.harness.ctx.agents.create({ sessionId: unbound })
    const memberId = `member:agent-model-unbound` as AgentTeamMemberId
    await s.ledger.addMember({ requestId: requestId('model-unbound'), workspaceId: s.harness.workspaceId,
      handle: 'unbound', description: '', presetId: 'team-member', projectRefs: [], actor: agentTeamHumanActor(),
      member: { memberId, workspaceId: s.harness.workspaceId, handle: 'unbound', description: '',
        presetId: 'team-member', privateMemoryPath: '/tmp/unbound-model', state: 'enabled' }, sessionId: unbound })
    originExecutionFixture(s.team, memberId).inject(handle)
    expect(s.ledger.getMember(memberId)!.state, 'the Member really is enabled').toBe('enabled')
    expect(s.ledger.executionBindingOf(memberId, s.harness.workspaceId), 'and holds no Binding').toBeUndefined()
    expect(handle.agent.session.id).toBe(unbound)
    expect(s.classify(unbound), 'no Binding means no execution, and never the ordinary write path')
      .toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(unbound, 'unbound-model'))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls, 'the ordinary default-save write never runs').toEqual([])
    expect(s.controller.defaultSaves).toEqual([])

    // Control: the real adoption write is the only thing that grants it.
    const adopted = await s.ledger.createExecutionBinding({ requestId: requestId('model-unbound-adopt'),
      actor: agentTeamHostActor(), memberId, workspaceId: s.harness.workspaceId, sessionId: unbound })
    expect(adopted.value.binding.state).toBe('active')
    expect(s.classify(unbound), 'the adopted Binding is the qualification').toEqual({ kind: 'team-member', memberId })
    expect(await s.submit(unbound, 'adopted-model')).toMatchObject({ memberId, applied: false })
    expect(s.controller.originalCalls).toEqual([])
  }, 60_000)

  it('refuses a retired Binding target the Member row no longer names, in any Binding state', async () => {
    const s = await scene()
    const target = SessionId('session:model-submission-retired-target')
    await divergeBinding(s, target)
    const moved = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
    await s.ledger.retireExecutionBinding({ requestId: requestId('model-retire-target'),
      actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
      expectedSessionId: moved.currentSessionId, expectedGeneration: moved.generation })
    // The shape only a Binding-sourced deny clue can catch: the Member row still
    // names the creation Session, the Binding still records the target, and the
    // Binding is no longer active.
    const retired = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
    expect(retired.state, 'the Binding is retired, not active').toBe('retired')
    expect(retired.currentSessionId, 'and it still records the target').toBe(target)
    expect(s.ledger.storedSessionOf(s.memberId), 'which the compatible row no longer names').toBe(s.creationSession)
    expect(originExecutionFixture(s.team, s.memberId).read() !== undefined, 'and no live Agent holds it').toBe(false)
    expect(s.classify(target), 'the deny clue answers for any Binding state, not only an active one')
      .toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(target, 'retired-target-model')))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls, 'the original method never ran').toEqual([])
    expect(s.controller.defaultSaves, 'and no Host-default save happened').toEqual([])
  }, 60_000)

  it('refuses a globally suspended Member instead of running the original method', async () => {
    const s = await scene()
    await s.team.suspendMember({ requestId: requestId('model-suspend'), memberId: s.memberId })
    expect(s.ledger.getMember(s.memberId)!.state).toBe('suspended')
    expect(s.classify(s.creationSession), 'a non-enabled Member grants nothing').toMatchObject({ kind: 'refused' })
    expect(await refusalCode(s.submit(s.creationSession, 'suspended-model'))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(s.controller.originalCalls).toEqual([])
    expect(s.controller.defaultSaves).toEqual([])
  }, 60_000)

  it('re-reads the same Session across a generation advance, granting both times', async () => {
    const s = await scene()
    const held = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
    expect(s.classify(s.creationSession)).toEqual({ kind: 'team-member', memberId: s.memberId })
    await s.ledger.replaceExecutionBinding({ requestId: requestId('model-same-session'),
      actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation, sessionId: held.currentSessionId })
    expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!.generation).toBe(held.generation + 1)
    expect(s.classify(s.creationSession), 'the same Session in the new generation qualifies again').toEqual({
      kind: 'team-member',
      memberId: s.memberId,
    })
    expect(await s.submit(s.creationSession, 'regenerated-model')).toMatchObject({ memberId: s.memberId, applied: false })
    expect(s.controller.originalCalls).toEqual([])
  }, 60_000)
})
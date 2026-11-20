import { afterEach, describe, expect, it, vi } from 'vitest'
// Every case boots a real Host harness and drives a real activation, so the
// per-test budget covers preset mount, attach and the ordinary request path.
vi.setConfig({ testTimeout: 60_000 })
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamWorkspaceExecutionBinding } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** Every kind this run wrote through the ledger's single write seam, in order. */
interface Recorded {
  readonly operations: AgentTeamOperation[]
}

interface Scene {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly ledger: AgentTeamLedger
  readonly memberId: AgentTeamMemberId
  readonly adapter: ScriptedAdapter
  readonly workspaceId: MemberBootResult['workspaceId']
  readonly recorded: Recorded
}

/**
 * Every operation this run wrote, captured at the ledger's single write seam.
 * A kind is evidence; a count is not — a withdrawal and an adoption both add
 * one record, so only the kind tells them apart.
 */
const recordPuts = (team: MemberBootResult['ctx']['agentTeam']): Recorded => {
  const table = team['ledger']!['table'] as unknown as {
    put: (key: AgentTeamOperationId, value: AgentTeamOperation) => Promise<void>
  }
  const recorded: AgentTeamOperation[] = []
  const realPut = table.put.bind(table)
  vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
    recorded.push(value)
    return realPut(key, value)
  })
  return { operations: recorded }
}

const bindingKinds = (scene: Scene): readonly string[] => scene.recorded.operations
  .filter(operation => operation.kind.startsWith('team/member-binding'))
  .map(operation => operation.kind)

const legacyKinds = (scene: Scene): readonly string[] => scene.recorded.operations
  .filter(operation => operation.kind === 'team/member-session-renewed'
    || operation.kind === 'team/member-session-recycled'
    || operation.kind === 'team/member-session-rolled-over')
  .map(operation => operation.kind)

/** One Member created through the public Host entry, with its origin Binding adopted there. */
async function scene(tag: string): Promise<Scene> {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const recorded = recordPuts(team)
  const added = await team.addMember({
    requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [],
  })
  return { harness, team, ledger: team['ledger']!, memberId: added.status.member.memberId,
    adapter, workspaceId: harness.workspaceId, recorded }
}

const bindingOf = (scene: Scene): AgentTeamWorkspaceExecutionBinding | undefined =>
  scene.ledger.executionBindingOf(scene.memberId, scene.workspaceId)

const handle = (scene: Scene): { readonly agent: Agent } | undefined =>
  scene.team['handles'].get(scene.memberId) as { readonly agent: Agent } | undefined

const replace = (scene: Scene, expected: AgentTeamWorkspaceExecutionBinding, target: SessionId, tag: string) =>
  scene.ledger.replaceExecutionBinding({
    requestId: requestId(`replace-${tag}`), actor: agentTeamHostActor(), memberId: scene.memberId,
    workspaceId: scene.workspaceId, expectedSessionId: expected.currentSessionId,
    expectedGeneration: expected.generation, sessionId: target,
  })

const statusOf = (scene: Scene) =>
  scene.team.members().find(entry => entry.member.memberId === scene.memberId)!
const resolver = (scene: Scene) => (scene.team as unknown as {
  resolveActivationSource: (memberId: AgentTeamMemberId) => { readonly kind: string; readonly detail?: string }
}).resolveActivationSource.bind(scene.team)
const resolved = (scene: Scene, memberId = scene.memberId) => resolver(scene)(memberId)

describe('AgentTeam origin activation effects', () => {
  it('activates the origin Binding target after a legal replacement, never the compat Member Session', async () => {
    const subject = await scene('origin-target')
    const canonical = subject.ledger.getMember(subject.memberId)!.sessionId
    const before = bindingOf(subject)!
    const target = SessionId('session:origin-current')
    const replaced = await replace(subject, before, target, 'gen2')
    expect(replaced.committed, 'the replacement commits a new generation').toBe(true)
    expect(subject.ledger.getMember(subject.memberId)!.state).toBe('enabled')
    expect(subject.ledger.getMember(subject.memberId)!.sessionId,
      'the replacement leaves the compat Member Session exactly where it was').toBe(canonical)
    expect(bindingOf(subject)!.currentSessionId, 'the Binding names the new target').toBe(target)
    expect(bindingOf(subject)!.generation, 'a same-Workspace replacement advances the generation').toBe(2)

    await subject.team.suspendMember({ requestId: requestId('origin-target-suspend'), memberId: subject.memberId })
    expect(handle(subject) !== undefined, 'a suspended Member runs nothing').toBe(false)
    const adopted = bindingKinds(subject).length
    await subject.team.resumeMember({ requestId: requestId('origin-target-resume'), memberId: subject.memberId })

    const live = handle(subject)
    expect(live !== undefined, 'the resumed Member runs a generation again').toBe(true)
    expect(live!.agent.session.id, 'activation runs the Binding target, not the compat Session').toBe(target)
    expect(live!.agent.session.id === canonical, 'the two sources really did diverge').toBe(false)
    expect(legacyKinds(subject), 'a plain replacement records no legacy transition to replay').toEqual([])
    expect(bindingKinds(subject).filter(kind => kind === 'team/member-binding-created').length,
      'the activation adopted no second origin Binding').toBe(1)
    expect(bindingKinds(subject).length, 'the resumed activation appended no Binding record at all').toBe(adopted)

    const message = createUserMessage({ content: [{ type: 'text', text: 'prove ordinary input' }], source: { kind: 'user' } })
    subject.adapter.enqueue(textResponse('done'))
    live!.agent.followup(message)
    await vi.waitFor(() => expect(subject.adapter.requestSessions.some(sessionId => sessionId === target)).toBe(true))
    expect(subject.adapter.requestSessions.at(-1), 'the ordinary request ran in the Binding target').toBe(target)
    await live!.agent.whenIdle()
    expect(live!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === message.id),
      'the ordinary input is delivered exactly once').toHaveLength(1)
    expect(statusOf(subject).availability, 'the Member is usable on the Binding target').toBe('active')
  }, 60_000)

  it('withdraws an activation whose origin Binding advances inside its mount window', async () => {
    const subject = await scene('origin-race')
    const before = bindingOf(subject)!
    const target = SessionId('session:race-target')
    await replace(subject, before, target, 'gen2')
    await subject.team.suspendMember({ requestId: requestId('origin-race-suspend'), memberId: subject.memberId })

    const gate = Promise.withResolvers<void>()
    subject.harness.presets.holdMount = gate.promise
    try {
      const resuming = subject.team.resumeMember({ requestId: requestId('origin-race-resume'), memberId: subject.memberId })
      await vi.waitFor(() => expect(subject.harness.presets.heldMounts, 'the activation is parked inside its mount').toBe(1))
      const parked = subject.harness.presets.heldMounts
      const captured = bindingOf(subject)!
      const advanced = await replace(subject, captured, captured.currentSessionId, 'gen3-same-session')
      expect(advanced.committed, 'the same-Session generation advance commits inside the window').toBe(true)
      expect(bindingOf(subject)!.generation, 'the window really moved the captured source').toBe(3)
      expect(bindingOf(subject)!.currentSessionId, 'this variant keeps the same Session id').toBe(target)
      expect(parked, 'the readings were taken while the mount was still parked').toBe(1)
      gate.resolve()
      await resuming
    } finally {
      subject.harness.presets.holdMount = undefined
    }

    expect(handle(subject) !== undefined, 'a generation advance inside the mount window publishes nothing').toBe(false)
    expect(subject.team['routeAdmissions'].has(subject.memberId),
      'the withdrawn activation leaves no admission of its own behind').toBe(false)
    expect(subject.harness.ctx.agents.get(target) !== undefined, 'the Agent the withdrawn activation created is disposed').toBe(false)
    expect(statusOf(subject).diagnostic, 'a withdrawn activation is not the Member\'s failure').toBeUndefined()
    expect(bindingOf(subject)!.generation, 'the successor generation the window wrote still stands').toBe(3)
  }, 60_000)

  it('withdraws an activation whose origin Binding swaps its Session inside its attach window', async () => {
    const subject = await scene('origin-attach')
    const before = bindingOf(subject)!
    const target = SessionId('session:attach-target')
    await replace(subject, before, target, 'gen2')
    await subject.team.suspendMember({ requestId: requestId('origin-attach-suspend'), memberId: subject.memberId })

    const registry = subject.harness.ctx.workspaceRegistry as unknown as {
      get: (id: never) => { attachSession: (id: never) => Promise<void> } | undefined
    }
    const workspace = registry.get(subject.workspaceId as never)!
    const attach = workspace.attachSession.bind(workspace)
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    let blocking = false
    workspace.attachSession = (async (id: never) => {
      const result = await attach(id)
      if (!blocking) {
        blocking = true
        entered.resolve()
        await gate.promise
      }
      return result
    }) as typeof workspace.attachSession
    try {
      const resuming = subject.team.resumeMember({ requestId: requestId('origin-attach-resume'), memberId: subject.memberId })
      await entered.promise
      const captured = bindingOf(subject)!
      const swapped = await replace(subject, captured, SessionId('session:attach-swapped'), 'gen3-swap')
      expect(swapped.committed, 'the Session swap commits inside the attach window').toBe(true)
      expect(swapped.value.binding.currentSessionId).not.toBe(captured.currentSessionId)
      gate.resolve()
      await resuming
    } finally {
      workspace.attachSession = attach as typeof workspace.attachSession
    }

    expect(handle(subject) !== undefined, 'a Session swap inside the attach window publishes nothing').toBe(false)
    expect(subject.harness.ctx.agents.get(target) !== undefined, 'the Agent created for the captured target is disposed').toBe(false)
    expect(subject.team['routeAdmissions'].has(subject.memberId)).toBe(false)
    expect(statusOf(subject).diagnostic).toBeUndefined()
    expect(bindingOf(subject)!.currentSessionId, 'the successor target the window wrote still stands')
      .toBe(SessionId('session:attach-swapped'))
  }, 60_000)

  it('publishes the activation when nothing moves inside its mount window', async () => {
    const subject = await scene('origin-control')
    const before = bindingOf(subject)!
    const target = SessionId('session:control-target')
    await replace(subject, before, target, 'gen2')
    await subject.team.suspendMember({ requestId: requestId('origin-control-suspend'), memberId: subject.memberId })

    const gate = Promise.withResolvers<void>()
    subject.harness.presets.holdMount = gate.promise
    try {
      const resuming = subject.team.resumeMember({ requestId: requestId('origin-control-resume'), memberId: subject.memberId })
      await vi.waitFor(() => expect(subject.harness.presets.heldMounts).toBe(1))
      expect(bindingOf(subject)!.generation, 'this control advances no generation').toBe(2)
      gate.resolve()
      await resuming
    } finally {
      subject.harness.presets.holdMount = undefined
    }

    const live = handle(subject)
    expect(live !== undefined, 'the same window without a moved source publishes the handle').toBe(true)
    expect(live!.agent.session.id).toBe(target)
    expect(statusOf(subject).availability).toBe('active')
  }, 60_000)

  it('resumes a stored origin target that the caller\'s session hint does not name', async () => {
    const subject = await scene('origin-hint')
    const canonical = subject.ledger.getMember(subject.memberId)!.sessionId
    const before = bindingOf(subject)!
    const target = SessionId('session:hint-target')
    await replace(subject, before, target, 'gen2')
    await subject.team.suspendMember({ requestId: requestId('origin-hint-suspend1'), memberId: subject.memberId })
    await subject.team.resumeMember({ requestId: requestId('origin-hint-resume1'), memberId: subject.memberId })
    const first = handle(subject)
    expect(first !== undefined, 'the first activation materializes the target').toBe(true)
    expect(first!.agent.session.id).toBe(target)
    const message = createUserMessage({ content: [{ type: 'text', text: 'the stored target keeps this' }], source: { kind: 'user' } })
    subject.adapter.enqueue(textResponse('kept'))
    first!.agent.followup(message)
    await first!.agent.whenIdle()
    const written = first!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === message.id)
    expect(written, 'the target has a real stored log before the second activation').toHaveLength(1)

    await subject.team.suspendMember({ requestId: requestId('origin-hint-suspend2'), memberId: subject.memberId })
    // The public resume names the Member's compat Session as its hint, which is
    // not the origin target: a hint that omits the target proves nothing about
    // the medium, so the activation must still read the stored log.
    await subject.team.resumeMember({ requestId: requestId('origin-hint-resume2'), memberId: subject.memberId })
    const second = handle(subject)
    expect(second !== undefined, 'the second activation runs again').toBe(true)
    expect(second!.agent.session.id, 'the hint does not retarget the activation').toBe(target)
    expect(second!.agent.session.id === canonical).toBe(false)
    expect(second!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === message.id),
      'a hint that omits the target must not be read as "no stored log": the log is resumed, not recreated').toHaveLength(1)
  }, 60_000)

  it('recovers a first create whose mount failed from the durable bootstrap intent', async () => {
    const adapter = new ScriptedAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(harness)
    const team = harness.ctx.agentTeam
    const recorded = recordPuts(team)
    const ledger = team['ledger']!
    harness.presets.failingMount = true
    const added = await team.addMember({
      requestId: requestId('intent-add'), workspaceId: harness.workspaceId,
      handle: 'intent', description: '', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    const subject: Scene = { harness, team, ledger, memberId, adapter, workspaceId: harness.workspaceId, recorded }
    const intended = ledger.getMember(memberId)!.sessionId
    expect(handle(subject) !== undefined, 'a failed first mount publishes no handle').toBe(false)
    expect(bindingOf(subject) !== undefined, 'a withdrawn first activation appends no Binding at all').toBe(false)
    expect(bindingKinds(subject), 'the zero is a kind reading, not a count reading').toEqual([])
    expect(ledger.originBootstrapIntentOf(memberId)?.kind, 'the unadopted Member still has an explicit intent')
      .toBe('initial-member')
    expect(ledger.originBootstrapIntentOf(memberId)?.sessionId, 'the intent names the Session the create used').toBe(intended)

    harness.presets.failingMount = false
    await team.recoverMember({ requestId: requestId('intent-recover'), memberId, workspaceId: harness.workspaceId })
    const live = handle(subject)
    expect(live !== undefined, 'the public recovery activates the Member again').toBe(true)
    expect(live!.agent.session.id, 'activation runs the Session the intent names').toBe(intended)
    expect(bindingOf(subject)?.generation, 'the successful adoption is the first generation').toBe(1)
    expect(bindingOf(subject)?.state).toBe('active')
    expect(bindingKinds(subject), 'the recovery adopts exactly once').toEqual(['team/member-binding-created'])
    expect(ledger.originBootstrapIntentOf(memberId) !== undefined, 'an adopted Member has no bootstrap intent left').toBe(false)

    const message = createUserMessage({ content: [{ type: 'text', text: 'recovered and running' }], source: { kind: 'user' } })
    adapter.enqueue(textResponse('recovered'))
    live!.agent.followup(message)
    await vi.waitFor(() => expect(adapter.requestSessions.some(sessionId => sessionId === intended)).toBe(true))
    await live!.agent.whenIdle()
    expect(live!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === message.id),
      'the recovered generation takes ordinary input exactly once').toHaveLength(1)
  }, 60_000)

  it('refuses an activation whose origin Binding is retired instead of resuming the compat Session', async () => {
    const subject = await scene('origin-retired')
    const canonical = subject.ledger.getMember(subject.memberId)!.sessionId
    const before = bindingOf(subject)!
    await subject.team.suspendMember({ requestId: requestId('origin-retired-suspend'), memberId: subject.memberId })
    const retired = await subject.ledger.retireExecutionBinding({
      requestId: requestId('origin-retired-retire'), actor: agentTeamHostActor(), memberId: subject.memberId,
      workspaceId: subject.workspaceId, expectedSessionId: before.currentSessionId, expectedGeneration: before.generation,
    })
    expect(retired.committed).toBe(true)
    expect(bindingOf(subject)!.state, 'the record is history, not an executable target').toBe('retired')
    expect(subject.ledger.originBootstrapIntentOf(subject.memberId) !== undefined,
      'a retired Binding is not an unadopted intent to fall back on').toBe(false)
    expect(subject.ledger.getMember(subject.memberId)!.sessionId,
      'the compat field still names the Session the retire left behind').toBe(canonical)
    const adopted = bindingKinds(subject).length

    await subject.team.resumeMember({ requestId: requestId('origin-retired-resume'), memberId: subject.memberId })

    expect(handle(subject) !== undefined, 'a retired origin Binding is never resurrected into a live generation').toBe(false)
    expect(subject.harness.ctx.agents.get(canonical) !== undefined, 'the old compat Session is not resumed either').toBe(false)
    expect(bindingKinds(subject).length, 'the refusal adopts nothing').toBe(adopted)
    expect(bindingOf(subject)!.state, 'the retired record is untouched by the refusal').toBe('retired')
    const status = statusOf(subject)
    expect(status.availability).toBe('unavailable')
    expect(status.diagnostic?.class, 'the refusal reports itself instead of posing as a healthy Member').toBe('activation')
    expect(status.diagnostic?.detail, 'the diagnostic names the retired source').toContain('retired')
  }, 60_000)

  it('answers an unavailable source instead of deriving one, for an unknown Member or a non-enabled one', async () => {
    const subject = await scene('origin-none')
    const unknown = resolved(subject, 'member:never-created' as AgentTeamMemberId)
    expect(unknown.kind, 'an unknown Member has no executable source').toBe('unavailable')
    expect(unknown.detail).toContain('unknown Agent Member')

    expect(resolved(subject).kind, 'the live Member resolves through its origin Binding').toBe('ready')
    await subject.team.suspendMember({ requestId: requestId('origin-none-suspend'), memberId: subject.memberId })
    const suspended = resolved(subject)
    expect(suspended.kind, 'a suspended Member has no executable source even with an active Binding').toBe('unavailable')
    expect(suspended.detail).toContain('suspended')
    expect(bindingOf(subject)!.state, 'the refusal reads, it does not retire the Binding').toBe('active')
  }, 60_000)
})
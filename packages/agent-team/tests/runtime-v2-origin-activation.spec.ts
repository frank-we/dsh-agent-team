import { addressSessionOf, originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
// Every case boots a real Host harness and drives a real activation, so the
// per-test budget covers preset mount, attach and the ordinary request path.
vi.setConfig({ testTimeout: 60_000 })
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor, agentTeamHumanActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamAgentMember, AgentTeamMemberId, AgentTeamOperation, AgentTeamOperationId, AgentTeamWorkspaceExecutionBinding } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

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
  originExecutionFixture(scene.team, scene.memberId).read() as { readonly agent: Agent } | undefined

const replace = (scene: Scene, expected: AgentTeamWorkspaceExecutionBinding, target: SessionId, tag: string) =>
  scene.ledger.replaceExecutionBinding({
    requestId: requestId(`replace-${tag}`), actor: agentTeamHostActor(), memberId: scene.memberId,
    workspaceId: scene.workspaceId, expectedSessionId: expected.currentSessionId,
    expectedGeneration: expected.generation, sessionId: target,
  })

/**
 * Capture the Agent the Host's own activation setup builds, by delegating
 * through the public `options.setup(agentCtx, agent)` entry and returning its
 * result unchanged. Needed because a withdrawn activation's Agent is disposed
 * before the assertions run, yet the leftover record has to be read with the
 * *exact object* — `read` judges the address and that object, not liveness.
 */
const captureSetupAgent = (scene: Scene): { readonly captured: () => Agent | undefined; readonly restore: () => void } => {
  const registry = scene.harness.ctx.agents as unknown as {
    resume(options: Record<string, unknown>): Promise<unknown>
    create(options: Record<string, unknown>): Promise<unknown>
  }
  const realResume = registry.resume.bind(registry)
  const realCreate = registry.create.bind(registry)
  let captured: Agent | undefined
  const delegate = (options: Record<string, unknown>): Record<string, unknown> => {
    const inner = options.setup as ((ctx: unknown, agent: Agent) => unknown) | undefined
    if (inner === undefined) return options
    return { ...options, setup: (ctx: unknown, agent: Agent) => { captured = agent; return inner(ctx, agent) } }
  }
  registry.resume = (options: Record<string, unknown>) => realResume(delegate(options))
  registry.create = (options: Record<string, unknown>) => realCreate(delegate(options))
  return {
    captured: () => captured,
    restore: () => { registry.resume = realResume as typeof registry.resume; registry.create = realCreate as typeof registry.create },
  }
}

/** The admission that address left behind, read with the exact captured Agent. */
const admissionOfCaptured = (scene: Scene, agent: Agent): unknown =>
  (scene.team as unknown as {
    executionModels?: { read(key: { memberId: string; workspaceId: string }, agent: Agent): { readonly admission?: unknown } | undefined }
  }).executionModels?.read({ memberId: scene.memberId, workspaceId: scene.workspaceId }, agent)?.admission

const coordinatorOptions = (scene: Scene) => (scene.team as unknown as {
  readonly contextManagement: {
    readonly options: {
      readonly memberForAgent: (agent: Agent) => AgentTeamAgentMember | undefined
    }
  }
}).contextManagement.options
const statusOf = (scene: Scene) =>
  scene.team.members().find(entry => entry.member.memberId === scene.memberId)!
/** The client projection of one address, read through the Host's own entry. */
const executionOf = (scene: Scene) =>
  scene.team.membersForClient({ workspaceId: scene.workspaceId })
    .find(entry => entry.member.memberId === scene.memberId)!.execution!
const resolver = (scene: Scene) => (scene.team as unknown as {
  resolveActivationSource: (memberId: AgentTeamMemberId) => { readonly kind: string; readonly detail?: string }
}).resolveActivationSource.bind(scene.team)
const resolved = (scene: Scene, memberId = scene.memberId) => resolver(scene)(memberId)

describe('AgentTeam origin activation effects', () => {
  it('activates the origin Binding target after a legal replacement, never the compat Member Session', async () => {
    const subject = await scene('origin-target')
    const canonical = subject.ledger.storedSessionOf(subject.memberId)
    const before = bindingOf(subject)!
    const target = SessionId('session:origin-current')
    const replaced = await replace(subject, before, target, 'gen2')
    expect(replaced.committed, 'the replacement commits a new generation').toBe(true)
    expect(subject.ledger.getMember(subject.memberId)!.state).toBe('enabled')
    expect(subject.ledger.storedSessionOf(subject.memberId),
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
    const setupCapture = captureSetupAgent(subject)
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
      setupCapture.restore()
    }

    expect(handle(subject) !== undefined, 'a generation advance inside the mount window publishes nothing').toBe(false)
    // The withdrawn activation leaves no admission of its own behind. Read with
    // the exact Agent its setup built: the record is judged by address and that
    // object, so a disposed Agent still answers for what it left.
    expect(setupCapture.captured(), 'the activation really ran a setup').toBeDefined()
    expect(admissionOfCaptured(subject, setupCapture.captured()!),
      'the withdrawn activation leaves no admission of its own behind').toBeUndefined()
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
    const setupCapture = captureSetupAgent(subject)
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
      setupCapture.restore()
    }

    expect(handle(subject) !== undefined, 'a Session swap inside the attach window publishes nothing').toBe(false)
    expect(subject.harness.ctx.agents.get(target) !== undefined, 'the Agent created for the captured target is disposed').toBe(false)
    // The withdrawn activation leaves no admission of its own behind. Read with
    // the exact Agent its setup built: the record is judged by address and that
    // object, so a disposed Agent still answers for what it left.
    expect(setupCapture.captured(), 'the activation really ran a setup').toBeDefined()
    expect(admissionOfCaptured(subject, setupCapture.captured()!),
      'the withdrawn activation leaves no admission of its own behind').toBeUndefined()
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
    const setupCapture = captureSetupAgent(subject)
    subject.harness.presets.holdMount = gate.promise
    try {
      const resuming = subject.team.resumeMember({ requestId: requestId('origin-control-resume'), memberId: subject.memberId })
      await vi.waitFor(() => expect(subject.harness.presets.heldMounts).toBe(1))
      expect(bindingOf(subject)!.generation, 'this control advances no generation').toBe(2)
      gate.resolve()
      await resuming
    } finally {
      subject.harness.presets.holdMount = undefined
      setupCapture.restore()
    }

    const live = handle(subject)
    expect(live !== undefined, 'the same window without a moved source publishes the handle').toBe(true)
    expect(live!.agent.session.id).toBe(target)
    expect(statusOf(subject).availability).toBe('active')
  }, 60_000)

  it('retires a handle a plain replacement stranded and activates the origin target', async () => {
    const subject = await scene('origin-plain-recover')
    const canonical = subject.ledger.storedSessionOf(subject.memberId)
    const before = bindingOf(subject)!
    const target = SessionId('session:plain-recover-target')
    const oldAgent = handle(subject)!.agent
    const replaced = await replace(subject, before, target, 'gen2')
    expect(replaced.committed, 'a plain replacement commits without any transition record').toBe(true)
    expect(subject.ledger.storedSessionOf(subject.memberId), 'the Member row never follows the Binding').toBe(canonical)
    expect(subject.ledger.executionTransitionOf(subject.memberId, subject.workspaceId),
      'a plain replacement records no recovery step to finish').toBeUndefined()
    expect(originExecutionFixture(subject.team, subject.memberId).read()!.agent,
      'the live handle still runs the Session the replacement retired').toBe(oldAgent)
    expect(subject.harness.ctx.agentPresets.composedPreset(oldAgent.ctx) !== undefined,
      'the stranded handle is a real composed Agent, not a dead reference').toBe(true)

    await subject.team.recoverMember({
      requestId: requestId('plain-recover'), memberId: subject.memberId, workspaceId: subject.workspaceId,
    })

    const current = handle(subject)
    expect(current !== undefined, 'the public recovery activates a generation again').toBe(true)
    expect(current!.agent.session.id, 'the recovered generation runs the origin target').toBe(target)
    expect(current!.agent === oldAgent, 'the stranded handle was replaced, not reused').toBe(false)
    expect(subject.harness.ctx.agents.get(oldAgent.id) !== undefined,
      'the stranded Agent is disposed instead of left running a retired Session').toBe(false)
    expect(bindingOf(subject)!.currentSessionId, 'the recovery writes no Binding of its own').toBe(target)
    expect(bindingKinds(subject).filter(kind => kind === 'team/member-binding-created').length).toBe(1)
    expect(subject.ledger.storedSessionOf(subject.memberId), 'recovery does not rewrite the compat row').toBe(canonical)
    expect(legacyKinds(subject), 'recovery invents no transition record').toEqual([])

    const message = createUserMessage({ content: [{ type: 'text', text: 'the recovered target answers' }], source: { kind: 'user' } })
    subject.adapter.enqueue(textResponse('answered'))
    current!.agent.followup(message)
    await vi.waitFor(() => expect(subject.adapter.requestSessions.some(sessionId => sessionId === target)).toBe(true))
    await current!.agent.whenIdle()
    expect(current!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === message.id),
      'the recovered generation takes ordinary input exactly once').toHaveLength(1)
  }, 60_000)

  it('hands the context coordinator the execution target while the public identity stays canonical', async () => {
    const subject = await scene('origin-projection')
    const canonical = subject.ledger.storedSessionOf(subject.memberId)
    const before = bindingOf(subject)!
    const target = SessionId('session:projection-target')
    await replace(subject, before, target, 'gen2')
    await subject.team.suspendMember({ requestId: requestId('projection-suspend'), memberId: subject.memberId })
    await subject.team.resumeMember({ requestId: requestId('projection-resume'), memberId: subject.memberId })
    const current = handle(subject)!.agent
    expect(current.session.id, 'the live Agent runs the target').toBe(target)

    const publicIdentity = subject.team.memberForAgent(current)
    expect(publicIdentity !== undefined, 'the public identity still resolves this exact Agent').toBe(true)
    expect(originSessionFor(subject.team, publicIdentity!), 'the public identity keeps the canonical Session, unchanged in semantics').toBe(canonical)
    // The coordinator's own wiring, read through the real options it was built
    // with: this is the surface `performTransition` derives its identity from.
    const coordinated = coordinatorOptions(subject).memberForAgent(current)
    expect(coordinated !== undefined, 'the coordinator projection resolves the same Agent').toBe(true)
    // The coordinator's wiring answers with the execution target: that is the binding read, not the carried record.
    expect(addressSessionOf(subject.ledger, subject.memberId, subject.team.memberForAgent(current)!.workspaceId),
      'the coordinator projection reads the origin Binding target').toBe(target)
    expect(coordinated!.memberId, 'the projection is the same Member, not a synthesized one').toBe(subject.memberId)
    expect(originSessionFor(subject.team, publicIdentity!) === addressSessionOf(subject.ledger, subject.memberId, publicIdentity!.workspaceId),
      'this Member is the case where the two sources really diverge').toBe(false)

    // A Member whose source is not executable has no projection at all, so no
    // plan is built for a target it cannot run.
    const retired = bindingOf(subject)!
    await subject.ledger.retireExecutionBinding({
      requestId: requestId('projection-retire'), actor: agentTeamHostActor(), memberId: subject.memberId,
      workspaceId: subject.workspaceId, expectedSessionId: retired.currentSessionId, expectedGeneration: retired.generation,
    })
    expect(coordinatorOptions(subject).memberForAgent(current), 'a retired source projects nothing').toBeUndefined()
    expect(subject.team.memberForAgent(current) !== undefined, 'the public identity still resolves it').toBe(true)
  }, 60_000)

  it('withdraws an activation whose origin source moves while its stored generation is probed', async () => {
    const subject = await scene('origin-probe-window')
    const canonical = subject.ledger.storedSessionOf(subject.memberId)
    const before = bindingOf(subject)!
    const target = SessionId('session:probe-window-target')
    await replace(subject, before, target, 'gen2')
    await subject.team.suspendMember({ requestId: requestId('probe-window-suspend'), memberId: subject.memberId })

    const reader = subject.team['sessionReader'] as unknown as { exists: (sessionId: SessionId) => Promise<boolean> }
    const realExists = reader.exists.bind(reader)
    const entered = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    let holding = true
    reader.exists = async (sessionId: SessionId) => {
      const answer = await realExists(sessionId)
      if (holding && sessionId === target) {
        holding = false
        entered.resolve()
        await gate.promise
      }
      return answer
    }
    try {
      const resuming = subject.team.resumeMember({ requestId: requestId('probe-window-resume'), memberId: subject.memberId })
      await entered.promise
      const captured = bindingOf(subject)!
      const advanced = await replace(subject, captured, SessionId('session:probe-window-moved'), 'gen3')
      expect(advanced.committed, 'the source may move while the probe is open').toBe(true)
      gate.resolve()
      await resuming
    } finally {
      reader.exists = realExists as typeof reader.exists
    }

    expect(handle(subject) !== undefined, 'a source that moved during the probe publishes nothing').toBe(false)
    expect(subject.harness.ctx.agents.get(target) !== undefined,
      'the Agent created for the captured target is disposed').toBe(false)
    expect(subject.harness.ctx.agents.get(canonical!) !== undefined,
      'the compat Session is not resumed in its place').toBe(false)
    expect(bindingOf(subject)!.currentSessionId, 'the successor the window wrote still stands')
      .toBe(SessionId('session:probe-window-moved'))
    expect(statusOf(subject).diagnostic, 'a withdrawn activation is not the Member\'s failure').toBeUndefined()
  }, 60_000)

  it('finishes a stored legacy transition at startup from the recorded intent', async () => {
    const adapter = new ScriptedAdapter()
    const first = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    let second: MemberBootResult | undefined
    try {
      // A real Session this transition retired, holding one ordinary message:
      // its log exists on the medium and only that medium can prove the replay
      // read the message this test put there.
      const retiredOwner = await first.ctx.agentTeam.addMember({
        requestId: requestId('legacy-previous-owner'), workspaceId: first.workspaceId,
        handle: 'legacy-previous', description: '', presetId: 'team-member', projectRefs: [],
      })
      const previous = originSessionFor(first.ctx.agentTeam, retiredOwner.status.member)
      const carried = createUserMessage({ content: [{ type: 'text', text: 'carried across the retire' }], source: { kind: 'user' } })
      // The input lands on the retired generation's log without a turn
      // consuming it: the owner is suspended first, so its write path is
      // released and the message really is unanswered when the restart reads it.
      await first.ctx.agentTeam.suspendMember({
        requestId: requestId('legacy-previous-suspend'), memberId: retiredOwner.status.member.memberId,
      })
      const writeHandle = await first.ctx.sessionPersistence.open(previous, 'write')
      try {
        const storedLog = await writeHandle.read()
        await writeHandle.append([{
          type: 'agent/inbox/spliced', seq: storedLog.events.length, time: Date.now(),
          data: { target: 'next-turn', start: 0, removedCount: 0, inserted: [carried] },
        } as never])
      } finally {
        await writeHandle.close()
      }

      // The Member and its transition are written as old medium: no origin
      // Binding, exactly as a process that committed and died would leave them.
      const target = SessionId('session:legacy-target')
      const memberId = `member:agent-${crypto.randomUUID()}` as AgentTeamMemberId
      const ledger = first.ctx.agentTeam['ledger']!
      const shape = {
        memberId, sessionId: previous, workspaceId: first.workspaceId, handle: 'legacy',
        description: '', presetId: 'team-member', privateMemoryPath: `/tmp/${memberId}`, state: 'enabled' as const,
      }
      await ledger.addMember({
        requestId: requestId('legacy-add'), actor: agentTeamHumanActor(), member: shape, sessionId: shape.sessionId as never,
        handle: shape.handle, description: shape.description, presetId: shape.presetId,
        workspaceId: first.workspaceId, projectRefs: [], baseline: { outcome: 'complete', grants: [] },
      })
      const head = ledger.status()
      const table = ledger['table'] as unknown as { put: (key: AgentTeamOperationId, value: AgentTeamOperation) => Promise<void> }
      const operations = [...(ledger['table'] as unknown as { entries: () => Iterable<[AgentTeamOperationId, AgentTeamOperation]> }).entries()]
        .map(([, operation]) => operation).sort((left, right) => left.sequence - right.sequence)
      const previousOperation = operations.at(-1)!
      const transition: AgentTeamOperation = {
        operationId: 'operation:legacy-startup' as AgentTeamOperationId,
        requestId: requestId('legacy-startup'), sequence: previousOperation.sequence + 1,
        previousOperationId: previousOperation.operationId, occurredAt: previousOperation.occurredAt,
        actor: agentTeamHostActor(), kind: 'team/member-session-recycled',
        data: { member: { ...ledger.getMember(memberId)!, sessionId: target }, previousSessionId: previous,
          newSessionId: target, inputFromSeq: 0 },
      } as AgentTeamOperation
      await table.put(transition.operationId, transition)
      expect(head.operationCount + 1, 'the medium now carries the old records').toBeGreaterThan(head.operationCount)
      expect(ledger.executionBindingOf(memberId, first.workspaceId),
        'the old medium carries no origin Binding for this Member').toBeUndefined()

      // A real restart over the same tree: the Host is unmounted without the
      // medium being deleted, then mounted again, so startup is the entry that
      // finishes the transition and activates.
      // The replayed input starts a turn of its own, so its response is queued
      // before the restart that replays it.
      adapter.enqueue(textResponse('the replayed generation answered'))
      await first.ctx.fiber.dispose()
      await first.storageDomain.closeAll()
      second = await bootMemberHarness(adapter, 'jsonl', { root: first.root }, false, 'sqlite')
      boots.push(second)
      const team = second.ctx.agentTeam
      const replay = team['ledger']!

      const live = originExecutionFixture(team, memberId).read()
      expect(live !== undefined, 'startup activates the recorded target').toBe(true)
      expect(live!.agent.session.id, 'the started generation runs the recorded target').toBe(target)
      expect(second.archived.includes(previous),
        'the recorded previous Session is archived by the finished transition').toBe(true)
      expect(replay.executionBindingOf(memberId, second.workspaceId)?.generation,
        'the adoption that follows is the first generation').toBe(1)
      // The carried input is delivered by the activation itself, before any turn
      // of this test: the replay read the retired Session and handed the message
      // to the new generation exactly once.
      await vi.waitFor(() => expect(live!.agent.session.ownEvents()
        .filter(event => event.type === 'user/message' && event.data.id === carried.id).length).toBe(1))
      expect(live!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === carried.id),
        'the carried input from the retired Session reaches the target exactly once').toHaveLength(1)

      const message = createUserMessage({ content: [{ type: 'text', text: 'the started target answers' }], source: { kind: 'user' } })
      adapter.enqueue(textResponse('answered'))
      live!.agent.followup(message)
      await vi.waitFor(() => expect(adapter.requestSessions.some(sessionId => sessionId === target)).toBe(true))
      await live!.agent.whenIdle()
      expect(live!.agent.session.ownEvents().filter(event => event.type === 'user/message' && event.data.id === message.id),
        'the started generation takes ordinary input exactly once').toHaveLength(1)
      expect(adapter.requests.filter(request => request.sessionId === target
        && JSON.stringify(request.messages).includes('carried across the retire')).length,
      'the model request on the target carried the replayed message').toBeGreaterThan(0)
    } finally {
      await second?.dispose()
      await first.dispose()
    }
  }, 60_000)

  it('resumes a stored origin target that the caller\'s session hint does not name', async () => {
    const subject = await scene('origin-hint')
    const canonical = subject.ledger.storedSessionOf(subject.memberId)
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
    const intended = ledger.storedSessionOf(memberId)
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

  it('offers the retry at an address with no Binding that reports a failure, whatever class it named', async () => {
    const adapter = new ScriptedAdapter()
    const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
    boots.push(harness)
    const team = harness.ctx.agentTeam
    const recorded = recordPuts(team)
    const ledger = team['ledger']!
    harness.presets.failingMount = true
    const added = await team.addMember({
      requestId: requestId('unbound-add'), workspaceId: harness.workspaceId,
      handle: 'unbound', description: '', presetId: 'team-member', projectRefs: [],
    })
    const subject: Scene = { harness, team, ledger, memberId: added.status.member.memberId,
      adapter, workspaceId: harness.workspaceId, recorded }
    expect(bindingOf(subject) !== undefined, 'the failed first activation leaves no Binding to name a target').toBe(false)
    const failed = executionOf(subject)
    // What this pins is the position, not the class: every failed activation
    // writes the same slot, so a mount that never reaches a Binding, a refused
    // stored Session and an unreadable one all land here. The scene is the mount
    // failure; the predicate is the presence that slot gives the projection.
    expect(failed.diagnostic?.class, 'the class the slot named is carried through unchanged').toBe('preset-composition')
    expect([failed.started, failed.availability, failed.presence],
      'an unstarted address reports the failure instead of posing as idle').toEqual([false, 'not-started', 'error'])
    expect(failed.strategy, 'no Binding plus a failed start keeps the retry that starts it').toBe('resume')

    harness.presets.failingMount = false
    await team.recoverMember({ requestId: requestId('unbound-recover'), memberId: subject.memberId, workspaceId: harness.workspaceId })
    expect(handle(subject) !== undefined, 'the retry the projection named is the entry that starts it').toBe(true)
    expect(executionOf(subject).strategy, 'the running generation withdraws the retry').toBe(undefined)
  }, 60_000)

  it('refuses an activation whose origin Binding is retired instead of resuming the compat Session', async () => {
    const subject = await scene('origin-retired')
    const canonical = subject.ledger.storedSessionOf(subject.memberId)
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
    expect(subject.ledger.storedSessionOf(subject.memberId),
      'the compat field still names the Session the retire left behind').toBe(canonical)
    const adopted = bindingKinds(subject).length

    await subject.team.resumeMember({ requestId: requestId('origin-retired-resume'), memberId: subject.memberId })

    expect(handle(subject) !== undefined, 'a retired origin Binding is never resurrected into a live generation').toBe(false)
    expect(subject.harness.ctx.agents.get(canonical!) !== undefined, 'the old compat Session is not resumed either').toBe(false)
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
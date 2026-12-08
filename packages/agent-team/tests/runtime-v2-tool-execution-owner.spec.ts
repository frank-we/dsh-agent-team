/**
 * Issue30: a saved tool follows the Member's actual execution owner — the
 * working Agent and the origin Binding it runs as — not the durable
 * `Member.sessionId`, which an origin replacement deliberately leaves alone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { installOwnerToolGateway } from './helpers/owner-tool-gateway.ts'
import { agentTeamHostActor } from '../src/ledger.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => { for (const harness of boots.splice(0).reverse()) await harness.dispose() })

/** Mount a real Member, move its origin Binding to `target` when given, and resume onto that exact Session. */
async function bootOwner(options: { readonly fork: boolean; readonly label: string }) {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index++) adapter.enqueue(textResponse('done'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', { productionToolRows: true })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const owner = await installOwnerToolGateway(harness.ctx)
  const added = await team.addMember({ requestId: requestId(`${options.label}-add`), workspaceId: harness.workspaceId,
    handle: options.label, description: '', presetId: 'team-member', projectRefs: [] })
  const memberId = added.status.member.memberId
  const ledger = team['ledger']!
  const canonical = ledger.storedSessionOf(memberId)
  const target = SessionId(`session:${options.label}-target`)
  if (options.fork) {
    const binding = ledger.executionBindingOf(memberId, harness.workspaceId)!
    const moved = await ledger.replaceExecutionBinding({ requestId: requestId(`${options.label}-replace`),
      actor: agentTeamHostActor(), memberId, workspaceId: harness.workspaceId,
      expectedSessionId: binding.currentSessionId, expectedGeneration: binding.generation, sessionId: target })
    expect(moved.committed).toBe(true)
    await team.suspendMember({ requestId: requestId(`${options.label}-suspend`), memberId })
    await team.resumeMember({ requestId: requestId(`${options.label}-resume`), memberId })
  }
  const agent = originExecutionFixture(team, memberId).read()!.agent
  const optionalTools = team['optionalTools']
  return { harness, adapter, team, owner, memberId, ledger, canonical, target, agent, optionalTools }
}

const selectable = (read: { options: readonly { kind: string; name: string }[] }, name: string) => {
  const row = read.options.find(option => option.kind === 'selectable' && option.name === name)
  if (row?.kind !== 'selectable') throw new Error(`row '${name}' is not selectable`)
  return row as { readonly kind: 'selectable'; readonly name: string; readonly token: never }
}

/** Complete real maintenance calls; the third one holds so a looping job cannot starve the runner silently. */
function countMaintenance(agent: { runMaintenance: (task: (signal: AbortSignal) => Promise<void>) => Promise<void> }) {
  const held = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const original = agent.runMaintenance.bind(agent)
  const state = { completed: 0 }
  agent.runMaintenance = async task => {
    const result = await original(task)
    state.completed += 1
    if (state.completed === 3) { held.resolve(); await release.promise }
    return result
  }
  return { state, held: held.promise, release: release.resolve, restore: () => { agent.runMaintenance = original } }
}

/**
 * Locate the live mount of this exact Agent without naming the module's key: the
 * key moved from Member to address in 77, and a cell that spells either one is
 * reading the implementation's assumption rather than the effect.
 */
interface MountProbe {
  readonly scope: { dispose: () => Promise<void> }
  readonly flights: Set<Promise<unknown>>
  readonly active?: boolean
}
const mountOf = (optionalTools: unknown, agent: unknown): MountProbe | undefined =>
  [...(optionalTools as { mounts: Map<unknown, { agent: unknown }> }).mounts.values()]
    .find(mount => mount.agent === agent) as MountProbe | undefined

/** The one convergence job of a single-address scene, located without naming the key. */
const jobOf = (optionalTools: unknown): Promise<void> | undefined =>
  [...(optionalTools as { jobs: Map<unknown, Promise<void>> }).jobs.values()][0]

/** Converge this Member's origin address through the Host's own resolver, as production does. */
const scheduleOrigin = (team: unknown, harness: MemberBootResult, memberId: Parameters<typeof requestId>[0] & string): void => {
  const host = team as {
    optionalToolExecutionOwner(key: { memberId: string; workspaceId: string }): unknown
    optionalTools: { schedule(owner: unknown): void }
  }
  const owner = host.optionalToolExecutionOwner({ memberId, workspaceId: harness.workspaceId })
  if (owner !== undefined) host.optionalTools.schedule(owner)
}

describe('Member tool execution owner', () => {
  it('applies a saved production tool on the actual origin target Session and installs it once', async () => {
    const { adapter, team, owner, memberId, ledger, canonical, target, agent, optionalTools } = await bootOwner({ fork: true, label: 'owner-fork' })
    expect(agent.session.id).toBe(target)
    // The durable compatibility field is untouched by the replacement.
    expect(ledger.storedSessionOf(memberId)).toBe(canonical)
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    const boot = countMaintenance(agent)
    const requests = adapter.requests.length
    try {
      expect((await owner.submit({ requestId: requestId('owner-fork-grant'), memberId,
        expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
        .toBe('accepted')
      // The real effect this cell waits on is the wrapper arriving in the Agent
      // scope; the private job map is no longer the observation (77 §4.1).
      await Promise.race([vi.waitFor(() => {
        expect(agent.ctx.tools.get('todo_write', agent), 'the mount reached this Agent').toBeDefined()
      }), boot.held])
      expect(boot.state.completed).toBeLessThan(3)
      await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
      expect(mountOf(optionalTools, agent), 'and it is the mount of this exact Agent').toBeDefined()
      expect(adapter.requests.length).toBe(requests)
      const call = await agent.ctx.tools.execute({ callId: ToolCallId('owner-fork-call'), name: 'todo_write',
        arguments: { todos: [{ content: 'actual owner', status: 'pending' }] }, agent, signal: new AbortController().signal })
      expect(call.isError).toBe(false)
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'deterministic ordinary followup' }], source: { kind: 'user' } }))
      await agent.whenIdle()
      expect(adapter.requests.at(-1)?.tools?.some(tool => tool.name === 'todo_write')).toBe(true)
      expect(ledger.storedSessionOf(memberId)).toBe(canonical)
    } finally {
      boot.release()
      boot.restore()
    }
  })

  it('controls the same save on the unchanged origin Session', async () => {
    const { adapter, team, owner, memberId, ledger, canonical, agent, optionalTools } = await bootOwner({ fork: false, label: 'owner-control' })
    expect(agent.session.id).toBe(canonical)
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    expect((await owner.submit({ requestId: requestId('owner-control-grant'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
      .toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    expect(mountOf(optionalTools, agent), 'this Agent holds the mount').toBeDefined()
    const call = await agent.ctx.tools.execute({ callId: ToolCallId('owner-control-call'), name: 'todo_write',
      arguments: { todos: [{ content: 'control', status: 'pending' }] }, agent, signal: new AbortController().signal })
    expect(call.isError).toBe(false)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'deterministic ordinary followup' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.requests.at(-1)?.tools?.some(tool => tool.name === 'todo_write')).toBe(true)
  })

  it('rejects the old wrapper when the same Session advances its generation', async () => {
    const { team, owner, memberId, ledger, agent, harness } = await bootOwner({ fork: false, label: 'owner-same-session' })
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    expect((await owner.submit({ requestId: requestId('owner-same-session-grant'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
      .toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    // Same Session id, new generation: the Session string alone must not revive the old owner.
    const held = ledger.executionBindingOf(memberId, harness.workspaceId)!
    const advanced = await ledger.replaceExecutionBinding({ requestId: requestId('owner-same-session-bump'),
      actor: agentTeamHostActor(), memberId, workspaceId: harness.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation, sessionId: held.currentSessionId })
    expect(advanced.committed).toBe(true)
    expect(ledger.executionBindingOf(memberId, harness.workspaceId)!.generation).toBeGreaterThan(held.generation)
    const requests = agent.ctx.tools.schemas(agent).length
    const call = await agent.ctx.tools.execute({ callId: ToolCallId('owner-same-session-call'), name: 'todo_write',
      arguments: { todos: [{ content: 'stale owner', status: 'pending' }] }, agent, signal: new AbortController().signal })
    expect(call.isError).toBe(true)
    expect(agent.ctx.tools.schemas(agent).length).toBe(requests)
    expect((await owner.read(memberId)).application.kind).not.toBe('applied')
  })

  it('ends the job when no legal execution owner remains, and a fresh schedule applies it', async () => {
    const { adapter, team, owner, memberId, ledger, agent, optionalTools, harness } = await bootOwner({ fork: false, label: 'owner-absent' })
    const requests = adapter.requests.length
    // Clear first: a birth mints the declared defaults, so only a cleared selection
    // makes the later save install a tool this Agent does not already carry.
    const born = await owner.read(memberId)
    expect((await owner.submit({ requestId: requestId('owner-absent-clear'), memberId,
      expectedSelectionVersion: born.saved.version, intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    expect(agent.ctx.tools.get('todo_write', agent), 'the clear left this Agent without it').toBeUndefined()
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    // The handle stays alive while the Binding moves to another Session: intent
    // stays legal to save, but nothing may execute it.
    const held = ledger.executionBindingOf(memberId, harness.workspaceId)!
    expect((await ledger.replaceExecutionBinding({ requestId: requestId('owner-absent-replace'),
      actor: agentTeamHostActor(), memberId, workspaceId: harness.workspaceId,
      expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
      sessionId: SessionId('session:owner-absent-elsewhere') })).committed).toBe(true)
    const boot = countMaintenance(agent)
    try {
      expect((await owner.submit({ requestId: requestId('owner-absent-grant'), memberId,
        expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
        .toBe('accepted')
      const job = jobOf(optionalTools)
      await Promise.race([job, boot.held])
      expect(boot.state.completed).toBeLessThan(3)
      const after = await owner.read(memberId)
      expect(after.saved.grants.map(grant => grant.name)).toEqual(['todo_write'])
      expect(after.application.kind).not.toBe('applied')
      expect(agent.ctx.tools.get('todo_write', agent), 'the saved tool reached no scope of this Agent').toBeUndefined()
      expect(adapter.requests.length).toBe(requests)
      // A later legitimate schedule — the same Session that Binding names — applies it.
      await team.suspendMember({ requestId: requestId('owner-absent-suspend'), memberId })
      await team.resumeMember({ requestId: requestId('owner-absent-resume'), memberId })
      const revived = originExecutionFixture(team, memberId).read()!.agent
      expect(revived.session.id).toBe(SessionId('session:owner-absent-elsewhere'))
      await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
      expect((await revived.ctx.tools.execute({ callId: ToolCallId('owner-absent-call'), name: 'todo_write',
        arguments: { todos: [{ content: 'revived owner', status: 'pending' }] }, agent: revived,
        signal: new AbortController().signal })).isError).toBe(false)
    } finally {
      boot.release()
      boot.restore()
    }
  })


  it('stops an idle-waiting job when the same Session advances its generation, and a fresh schedule applies it', async () => {
    const { team, owner, memberId, ledger, agent, optionalTools, harness } = await bootOwner({ fork: false, label: 'owner-idle-fork' })
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    expect((await owner.submit({ requestId: requestId('owner-idle-fork-grant'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
      .toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    // Hold the real idle wait this job is inside, then advance the generation of
    // the SAME Session: the running job must end, never fold the successor in.
    const entered = Promise.withResolvers<void>()
    const releasing = Promise.withResolvers<void>()
    const originalWhenIdle = agent.whenIdle.bind(agent)
    let holds = 0
    agent.whenIdle = async () => {
      holds += 1
      const idle = originalWhenIdle()
      if (holds === 1) { entered.resolve(); await releasing.promise }
      return idle
    }
    const boot = countMaintenance(agent)
    try {
      scheduleOrigin(team, harness, memberId)
      await entered.promise
      const held = ledger.executionBindingOf(memberId, harness.workspaceId)!
      expect((await ledger.replaceExecutionBinding({ requestId: requestId('owner-idle-bump'),
        actor: agentTeamHostActor(), memberId, workspaceId: harness.workspaceId,
        expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
        sessionId: held.currentSessionId })).committed).toBe(true)
      releasing.resolve()
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(boot.state.completed).toBe(0)
      expect((await owner.read(memberId)).application.kind).not.toBe('applied')
      // A fresh schedule on the new generation applies the same saved intent.
      scheduleOrigin(team, harness, memberId)
      await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
      expect((await agent.ctx.tools.execute({ callId: ToolCallId('owner-idle-fork-call'), name: 'todo_write',
        arguments: { todos: [{ content: 'fresh owner', status: 'pending' }] }, agent,
        signal: new AbortController().signal })).isError).toBe(false)
    } finally {
      releasing.resolve()
      agent.whenIdle = originalWhenIdle
      boot.release()
      boot.restore()
    }
  })

  it('keeps a drained owner from installing after its generation advances inside the drain', async () => {
    const { team, owner, memberId, ledger, agent, optionalTools, harness } = await bootOwner({ fork: false, label: 'owner-drain' })
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    expect((await owner.submit({ requestId: requestId('owner-drain-v1'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
      .toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    // Clear first: the empty save leaves an applied mount with no binding, so the
    // next save is a real selection change (never `unchanged`) carrying a lease.
    const cleared = await owner.read(memberId)
    expect((await owner.submit({ requestId: requestId('owner-drain-clear'), memberId,
      expectedSelectionVersion: cleared.saved.version, intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    const previous = mountOf(optionalTools, agent) as MountProbe
    expect(previous).toBeDefined()
    // `scope.dispose` is one of the real awaits in the install drain, and it
    // happens after the owner capture: holding it pins the window exactly.
    const entered = Promise.withResolvers<void>()
    const releasing = Promise.withResolvers<void>()
    const originalDispose = previous.scope.dispose.bind(previous.scope)
    previous.scope.dispose = async () => { entered.resolve(); await releasing.promise; return originalDispose() }
    try {
      const again = await owner.read(memberId)
      const resave = owner.submit({ requestId: requestId('owner-drain-v3'), memberId,
        expectedSelectionVersion: again.saved.version,
        intent: { kind: 'replace', selected: [{ kind: 'grant', token: selectable(again, 'todo_write').token }] } })
      await entered.promise
      // Inside the drain, the captured owner advances generation.
      const held = ledger.executionBindingOf(memberId, harness.workspaceId)!
      expect((await ledger.replaceExecutionBinding({ requestId: requestId('owner-drain-bump'),
        actor: agentTeamHostActor(), memberId, workspaceId: harness.workspaceId,
        expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
        sessionId: held.currentSessionId })).committed).toBe(true)
      releasing.resolve()
      expect((await resave).kind).toBe('accepted')
      // Let the job finish: the drain check's verdict lands after the task returns.
      await vi.waitFor(() => expect(jobOf(optionalTools), 'the convergence job finished').toBeUndefined())
      const settled = await owner.read(memberId)
      // The stale capture must install nothing — and it must not surface as a
      // failure either: this is the exact boundary against "verified" throwing.
      expect(settled.application.kind).not.toBe('applied')
      expect(mountOf(optionalTools, agent)?.active ?? false, 'no mount of this Agent is active').toBe(false)
      expect(agent.ctx.tools.get('todo_write', agent)).toBeUndefined()
      expect(optionalTools.failureOf(memberId)).toBeUndefined()
    } finally {
      releasing.resolve()
      previous.scope.dispose = originalDispose
    }
  })

  it('waits for a legally started flight before a new owner may install', async () => {
    const { team, owner, memberId, agent, optionalTools } = await bootOwner({ fork: false, label: 'owner-flights' })
    const read = await owner.read(memberId)
    const todo = selectable(read, 'todo_write')
    expect((await owner.submit({ requestId: requestId('owner-flights-grant'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: todo.token }] } })).kind)
      .toBe('accepted')
    await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    const previous = mountOf(optionalTools, agent) as MountProbe
    expect(previous).toBeDefined()
    // A controlled promise in the mount's own flight set *is* a legally started
    // call still running; no second selectable row or controllable body needed.
    const flight = Promise.withResolvers<void>()
    previous.flights.add(flight.promise)
    try {
      const cleared = await owner.read(memberId)
      expect((await owner.submit({ requestId: requestId('owner-flights-clear'), memberId,
        expectedSelectionVersion: cleared.saved.version, intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
      const job = jobOf(optionalTools) as Promise<void>
      // The job must not finish while that flight runs; 300ms is only the
      // absence test for "finished too early", the entry point is the flight.
      const early = await Promise.race([job.then(() => true), new Promise<boolean>(resolve => setTimeout(() => resolve(false), 300))])
      expect(early).toBe(false)
      expect(mountOf(optionalTools, agent)?.active ?? false, 'the mount of this Agent is inactive').toBe(false)
      expect((await owner.read(memberId)).application.kind).not.toBe('applied')
      flight.resolve()
      await vi.waitFor(async () => expect((await owner.read(memberId)).application.kind).toBe('applied'))
    } finally {
      flight.resolve()
      previous.flights.delete(flight.promise)
    }
  })

  it('keeps an unselected Member without a non-default tool, its schema or its call', async () => {
    const { owner, memberId, agent, team } = await bootOwner({ fork: true, label: 'owner-unselected' })
    const read = await owner.read(memberId)
    // Teeth: the row is in the catalog, so the absence below is a selection fact, not a missing row.
    selectable(read, 'optional_probe')
    const saved = read.saved.grants.map(grant => grant.name)
    expect(saved, 'a birth mints the declared defaults').not.toEqual([])
    expect(saved).not.toContain('optional_probe')
    expect(agent.ctx.tools.schemas(agent).some(schema => schema.name === 'optional_probe')).toBe(false)
    const call = await agent.ctx.tools.execute({ callId: ToolCallId('owner-unselected-call'), name: 'optional_probe',
      arguments: {}, agent, signal: new AbortController().signal })
    expect(call.isError).toBe(true)
    // The fixed Team policy rows remain untouched by any of this.
    for (const name of ['working_directory']) expect(team['optionalToolConflicts'](memberId).has(name)).toBe(true)
  })
})

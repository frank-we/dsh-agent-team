import { originSessionFor } from './helpers/member-session.ts'
/**
 * 77 / #250 — optional wrappers, application, waiting, failure and exit belong to
 * the execution address and the exact Agent, while the saved intent stays one per
 * Member.
 *
 * The Interface this slice freezes (77 §4.1) is declared below as a `Port` so the
 * base commit answers with a *reading* rather than a missing-method `TypeError`:
 * every cell fails on what it observed. `schedule` takes the captured owner, and
 * the base implementation reads that object as a Member id — so nothing mounts,
 * and the cells below report "B has no wrapper", not "schedule is missing".
 *
 * Observation discipline (77 §4.1): a green only counts when it comes from a real
 * effect — `ctx.tools.get(name, agent)` identity, a real `tools.execute` result,
 * an external body, or a real scope disposer. Private maps may locate an object;
 * they may not decide the colour of a cell. Two readings that cannot carry a cell
 * are recorded in the header instead:
 *  - `application.kind` is a Member-level aggregate and reports `applied` for an
 *    empty intent (77 §4.1, measured by @re2), so no cell here reads it.
 *  - the catalog read face has no address input (`tool-selection.ts:63-65`), so
 *    "only a non-origin address has an execution" still shows `pending`; that is
 *    a recorded limit, not a cell.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { RemoteInvocation, PeerId, Principal } from '@deepseek-ai/dsh-typert-protocol'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamToolChoice, AgentTeamToolSelectionVersion } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, type MemberBootResult } from './helpers/member-boot.ts'
import { state as rowState } from './helpers/optional-row-state.mjs'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap { 'optional-address-guest': { readonly kind: 'optional-address-guest' } }
}

/** The frozen runtime surface of 77 §4.1, declared so the base yields a reading. */
interface MemberToolExecutionOwner {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  current(): boolean
}
interface Port {
  schedule(owner: MemberToolExecutionOwner): void
  definitions(memberId: AgentTeamMemberId, agent: ScopeKey): ReadonlyMap<string, ToolDefinition>
  selectionInstalled(memberId: AgentTeamMemberId, agent: ScopeKey): boolean
  failureOf(memberId: AgentTeamMemberId): string | undefined
  releaseExact(owner: MemberToolExecutionOwner): Promise<boolean>
  releaseMember(memberId: AgentTeamMemberId): Promise<void>
  close(): void
  dispose(): Promise<void>
}

/** The Host seams this file holds open: ports that locate a live object, never read faces. */
interface HostPort {
  optionalToolExecutionOwner(key: WorkspaceExecutionKey): MemberToolExecutionOwner | undefined
  executionOwners: {
    lookup(key: WorkspaceExecutionKey): { readonly handle: { readonly agent: Agent } } | undefined
    install(key: WorkspaceExecutionKey, handle: unknown): void
    removeExact(key: WorkspaceExecutionKey, handle: unknown): boolean
    entries(memberId?: AgentTeamMemberId): readonly { readonly key: WorkspaceExecutionKey }[]
  }
  requireLedger(): {
    createExecutionBinding(request: {
      requestId: string; actor: unknown; memberId: AgentTeamMemberId
      workspaceId: WorkspaceId; sessionId: SessionId
    }): Promise<{ readonly committed: boolean }>
    executionBindingOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): unknown
  }
  ledger: { getMember(memberId: AgentTeamMemberId): { readonly state: string } | undefined }
}

const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0).reverse()) await harness.dispose() })

const selectionVersion = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion

function invocation(ctx: Context, principal: Principal): RemoteInvocation {
  const signal = new AbortController().signal
  return {
    request: { namespace: 'agentTeam', method: 'submitMemberToolSelection', args: {} }, service: 'agentTeam', signal,
    peer: { id: 'optional-address-peer' as PeerId, ctx, principal, signal, interactions: 'none', dispose: async () => {} },
    async * uplink<In>() { yield* [] as In[] },
  }
}
const human = (ctx: Context) => ctx.extend({ invocation: invocation(ctx, { kind: 'owner' }) }).agentTeam

/**
 * One Member created through the public Host entries, with a real Loader row that
 * registers `optional_probe` — the only shape a catalog may offer.
 */
async function boot() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index++) adapter.enqueue(textResponse('done'))
  const harness = await bootMemberHarness(adapter)
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({
    requestId: requestId('optional-address-member'), workspaceId: harness.workspaceId,
    handle: 'address-member', description: '', presetId: 'team-member', projectRefs: [],
  })
  expect(added.status.availability).toBe('active')
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
  const memberId = added.status.member.memberId
  rowState.calls.length = 0
  rowState.probeMode = 'done'
  await harness.ctx.loader.create({ id: 'optional-row', name: pathToFileURL(
    new URL('./helpers/optional-row-fixture.mjs', import.meta.url).pathname).href } as never)
  await harness.ctx.loader.await()
  return { harness, adapter, agent, memberId, calls: rowState.calls, off: () => { harness.ctx.loader.remove('optional-row') } }
}

async function choose(ctx: Context, memberId: AgentTeamMemberId): Promise<AgentTeamToolChoice[]> {
  const options = await human(ctx).memberToolOptions({ memberId })
  const offered = options.options.find(option => option.name === 'optional_probe' && option.kind === 'selectable')
  expect(offered?.kind).toBe('selectable')
  if (offered?.kind !== 'selectable') throw new Error('fixture is not offered')
  return [{ kind: 'grant', token: offered.token }]
}

/** Save `optional_probe` for this Member through the Human entry and wait for the real wrapper. */
async function saveProbe(ctx: Context, memberId: AgentTeamMemberId, agent: Agent, version: number): Promise<void> {
  // The row fixture also registers `optional_probe` globally, so this read answers
  // before the mount exists: the reference captured here is what the wrapper replaces.
  const before = ctx.tools.get('optional_probe', agent)
  const submitted = await human(ctx).submitMemberToolSelection({ requestId: requestId(`optional-save-${version}`),
    memberId, expectedSelectionVersion: selectionVersion(version), intent: { kind: 'replace', selected: await choose(ctx, memberId) } })
  expect(submitted.kind).toBe('accepted')
  await vi.waitFor(() => {
    expect(ctx.tools.get('optional_probe', agent), 'the wrapper arrived in this address').not.toBe(before)
  }, { timeout: 3000 })
}

/**
 * Save a selection through the Human entry — the intent change the Host must fan out
 * to every address. The version comes from the current row: a save that changes
 * nothing answers `unchanged` and does not advance it, so counting saves is wrong.
 */
async function save(ctx: Context, memberId: AgentTeamMemberId, selected: AgentTeamToolChoice[]): Promise<void> {
  const current = await human(ctx).memberToolOptions({ memberId })
  const submitted = await human(ctx).submitMemberToolSelection({ requestId: requestId(`optional-save-${current.saved.version}-${selected.length}`),
    memberId, expectedSelectionVersion: current.saved.version, intent: { kind: 'replace', selected } })
  expect(['accepted', 'unchanged'], `the save was accepted or already in force, got ${submitted.kind}`).toContain(submitted.kind)
}

/** Wait until this Agent's scope stops answering with the given reference. */
async function waitGone(ctx: Context, agent: Agent, name: string, reference: unknown): Promise<void> {
  await vi.waitFor(() => {
    expect(ctx.tools.get(name, agent), `${name} left this Agent scope`).toBe(reference)
  }, { timeout: 3000 })
}

/**
 * A second real participation with its own real Agent, its own active Binding and
 * its own entry in the one live handle store. Every piece is an input this file
 * asserts is what it claims to be before a cell leans on it.
 */
async function secondAddress(w: Awaited<ReturnType<typeof boot>>) {
  const { harness, memberId } = w
  const beta = WorkspaceId('workspace:optional-address-beta')
  harness.workspaces.set(beta, { id: beta, path: join(harness.root, 'beta-checkout'), attachSession: async () => {} })
  await harness.ctx.agentTeam.joinWorkspace({ requestId: requestId('optional-beta-join'), memberId, workspaceId: beta })
  const second = await harness.ctx.agents.create({ sessionId: SessionId('session:optional-address-beta') })
  await harness.ctx.agentPresets.mount(second.agent.ctx, 'team-member')
  const host = harness.ctx.agentTeam as unknown as HostPort
  const key: WorkspaceExecutionKey = { memberId, workspaceId: beta }
  const bound = await host.requireLedger().createExecutionBinding({ requestId: requestId('optional-beta-bind'),
    actor: agentTeamHostActor(), memberId, workspaceId: beta, sessionId: second.agent.session.id })
  expect(bound.committed, 'B carries a real active Binding').toBe(true)
  host.executionOwners.install(key, second)
  return { host, key, second, agent: second.agent, dispose: () => second.dispose() }
}

const tools = (w: Awaited<ReturnType<typeof boot>>) => w.harness.ctx.agentTeam['optionalTools'] as unknown as Port

/** Locator only: this file reaches a mount to *stub its scope disposer*, never to read a colour. */
type DrainProbe = { scope: { dispose: () => Promise<void> } }
/**
 * Locate the live mount of this exact Agent. The module keys mounts by address
 * (a string it builds itself), so a locator that spells either the key object or
 * the Member id reads the implementation's keying rather than the object.
 */
const mountAt = (w: Awaited<ReturnType<typeof boot>>, agent: Agent): DrainProbe | undefined =>
  [...(w.harness.ctx.agentTeam['optionalTools'] as unknown as { mounts: Map<string, DrainProbe & { agent: Agent }> }).mounts.values()]
    .find(mount => mount.agent === agent)
const originKeyOf = (w: Awaited<ReturnType<typeof boot>>): WorkspaceExecutionKey =>
  ({ memberId: w.memberId, workspaceId: w.harness.workspaceId })
const call = (ctx: Context, agent: Agent, callId = 'optional-address-call') => ctx.tools.execute({ callId: ToolCallId(callId),
  name: 'optional_probe', arguments: {}, agent, signal: new AbortController().signal })

describe('Member optional tools per execution address', () => {
  it('installs on the exact Agent of this address and the real call runs', async () => {
    const w = await boot()
    const globalProbe = w.harness.ctx.tools.get('optional_probe', w.agent)
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const wrapper = w.harness.ctx.tools.get('optional_probe', w.agent)
      expect(wrapper, 'the wrapper is registered in this Agent scope').toBeDefined()
      expect(wrapper, 'and it is not the global registration').not.toBe(globalProbe)
      expect((await call(w.harness.ctx, w.agent)).isError, 'the real call runs').toBe(false)
      expect(w.calls).toHaveLength(1)
    } finally { w.off() }
  })

  it('resolves an owner for the second address once that address holds a real handle', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const b = await secondAddress(w)
      const ownerA = b.host.optionalToolExecutionOwner(originKeyOf(w))
      const ownerB = b.host.optionalToolExecutionOwner(b.key)
      expect(ownerA?.agent === w.agent, 'the origin address answers its own Agent').toBe(true)
      expect(ownerB, 'the Host resolves an owner for the address it filed a handle under').toBeDefined()
      expect(ownerB?.agent === b.agent, 'and it is that address\'s Agent').toBe(true)
      expect(ownerB?.key, 'the owner carries the address it was captured for').toEqual(b.key)
      expect(ownerB?.current(), 'a live handle with an active Binding is current').toBe(true)
    } finally { w.off() }
  })

  it('keeps both addresses mounted and runs each one', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const b = await secondAddress(w)
      expect(b.host.optionalToolExecutionOwner(b.key), 'B resolves an owner').toBeDefined()
      // The Human's own save is what must reach B: nothing in this cell schedules an address.
      await save(w.harness.ctx, w.memberId, [])
      await save(w.harness.ctx, w.memberId, await choose(w.harness.ctx, w.memberId))
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', b.agent), 'the save reached B without an in-cell schedule')
          .toBeDefined()
      }, { timeout: 3000 })
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', w.agent), 'and the origin address').toBeDefined()
      }, { timeout: 3000 })
      // A is the address nothing was asked to change: its wrapper and its body must
      // survive B's installation untouched.
      const wrapperA = w.harness.ctx.tools.get('optional_probe', w.agent)
      expect(wrapperA, 'A keeps its wrapper while B mounts').toBeDefined()
      expect((await call(w.harness.ctx, w.agent)).isError, 'A still runs its real body').toBe(false)
      expect((await call(b.second.agent.ctx, b.agent)).isError, 'and B runs its own').toBe(false)
      expect(w.calls, 'both bodies really executed').toHaveLength(2)
    } finally { w.off() }
  })

  it('leaves A callable after a failure that belongs to B alone', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const b = await secondAddress(w)
      expect(b.host.optionalToolExecutionOwner(b.key), 'B resolves an owner').toBeDefined()
      // What B's scope answers before it holds a wrapper: the row's own registration.
      const baselineB = w.harness.ctx.tools.get('optional_probe', b.agent)
      // The Human's save reaches both addresses on its own; nothing here schedules one.
      await save(w.harness.ctx, w.memberId, await choose(w.harness.ctx, w.memberId))
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', b.agent), 'B mounted once').not.toBe(baselineB)
      }, { timeout: 3000 })
      // Address-local injection: the drain of B's *own* previous generation throws.
      // On the base the catch writes the Member-level `unknown`, the slot
      // `bindingCurrent` reads — so A's wrapper would declare itself invalid.
      let injected = false
      await save(w.harness.ctx, w.memberId, [])
      await waitGone(w.harness.ctx, b.agent, 'optional_probe', baselineB)
      const clearedB = mountAt(w, b.agent)
      if (clearedB !== undefined) clearedB.scope.dispose = async () => { injected = true; throw new Error('address-local drain fault') }
      await save(w.harness.ctx, w.memberId, await choose(w.harness.ctx, w.memberId))
      await vi.waitFor(() => { expect(injected, 'the injected drain really ran').toBe(true) }, { timeout: 3000 })
      expect((await call(w.harness.ctx, w.agent)).isError, 'A is unaffected by a failure owned by B').toBe(false)
      expect(w.harness.ctx.tools.get('optional_probe', w.agent), 'A keeps its own wrapper').toBeDefined()
    } finally { w.off() }
  })

  it('does not let a successful install on B erase the failure recorded for A', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      // A gets an address-local failure first: its own previous scope's drain throws
      // while the next install drains it. An empty replace is what forces a real
      // selection change (the same content would answer `unchanged` and never drain).
      const previousA = mountAt(w, w.agent)
      if (previousA !== undefined) previousA.scope.dispose = async () => { throw new Error('A drain fault') }
      const resave = await human(w.harness.ctx).submitMemberToolSelection({ requestId: requestId('optional-a-resave'),
        memberId: w.memberId, expectedSelectionVersion: selectionVersion(2),
        intent: { kind: 'replace', selected: [] } })
      expect(resave.kind, 'the empty save is a real selection change, so the next install drains').toBe('accepted')
      await vi.waitFor(() => { expect(tools(w).failureOf(w.memberId), 'A records its own failure').toBeDefined() }, { timeout: 3000 })
      const recorded = tools(w).failureOf(w.memberId)
      expect(recorded, 'and it is the fault this address hit').toContain('A drain fault')
      // Then B installs successfully. Its success must not clear A's record.
      const b = await secondAddress(w)
      expect(b.host.optionalToolExecutionOwner(b.key), 'B resolves an owner').toBeDefined()
      const baselineB = w.harness.ctx.tools.get('optional_probe', b.agent)
      // The Human's own save is what reaches B — an in-cell schedule would mask a
      // broken fan-out, which is exactly the setup this cell must not depend on.
      await save(w.harness.ctx, w.memberId, await choose(w.harness.ctx, w.memberId))
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', b.agent), 'the save reached B').not.toBe(baselineB)
      }, { timeout: 3000 })
      expect(tools(w).failureOf(w.memberId), 'A\'s failure text is still the recorded one').toBe(recorded)
    } finally { w.off() }
  })

  it('hands the address to a successor generation and leaves the successor wrapper alone', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const host = w.harness.ctx.agentTeam as unknown as HostPort
      const originKey = originKeyOf(w)
      const predecessorHandle = host.executionOwners.lookup(originKey)!.handle
      // A successor generation on the SAME address: same key, a different exact Agent.
      const successor = await w.harness.ctx.agents.create({ sessionId: SessionId('session:optional-successor') })
      await w.harness.ctx.agentPresets.mount(successor.agent.ctx, 'team-member')
      const ledger = host.requireLedger() as unknown as {
        executionBindingOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): { readonly currentSessionId: SessionId; readonly generation: number } | undefined
        replaceExecutionBinding(request: Record<string, unknown>): Promise<{ readonly committed: boolean }>
      }
      const held = ledger.executionBindingOf(w.memberId, w.harness.workspaceId)!
      expect((await ledger.replaceExecutionBinding({ requestId: requestId('optional-successor-bump'),
        actor: agentTeamHostActor(), memberId: w.memberId, workspaceId: w.harness.workspaceId,
        expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
        sessionId: successor.agent.session.id })).committed, 'the Binding now names the successor Session').toBe(true)
      host.executionOwners.removeExact(originKey, predecessorHandle)
      host.executionOwners.install(originKey, successor)
      const successorBaseline = w.harness.ctx.tools.get('optional_probe', successor.agent)
      const owner = host.optionalToolExecutionOwner(originKey)
      expect(owner?.agent === successor.agent, 'the address now answers with the successor Agent').toBe(true)
      tools(w).schedule(owner!)
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', successor.agent), 'the successor mounted its own wrapper')
          .not.toBe(successorBaseline)
      }, { timeout: 3000 })
      expect((await call(w.harness.ctx, w.agent)).isError, 'the predecessor generation no longer serves the tool').toBe(true)
      // A late release that names the retired generation must be a no-op, not a delete.
      const released = await tools(w).releaseExact({ key: originKey, agent: w.agent, current: () => false })
      expect(released, 'a release that no longer matches the live generation changes nothing').toBe(false)
      expect(w.harness.ctx.tools.get('optional_probe', successor.agent), 'the successor wrapper survives it').toBeDefined()
      expect((await call(successor.agent.ctx, successor.agent)).isError, 'and still runs').toBe(false)
    } finally { w.off() }
  })

  it('starts no body once this address no longer holds the Binding it captured', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const host = w.harness.ctx.agentTeam as unknown as HostPort
      const ledger = host.requireLedger() as unknown as {
        executionBindingOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): { readonly currentSessionId: SessionId; readonly generation: number } | undefined
        replaceExecutionBinding(request: Record<string, unknown>): Promise<{ readonly committed: boolean }>
      }
      const held = ledger.executionBindingOf(w.memberId, w.harness.workspaceId)!
      expect((await ledger.replaceExecutionBinding({ requestId: requestId('optional-address-bump'),
        actor: agentTeamHostActor(), memberId: w.memberId, workspaceId: w.harness.workspaceId,
        expectedSessionId: held.currentSessionId, expectedGeneration: held.generation,
        sessionId: held.currentSessionId })).committed, 'the same Session advanced its generation').toBe(true)
      const denied = await call(w.harness.ctx, w.agent)
      expect(denied.isError, 'the wrapper refuses the call').toBe(true)
      expect(w.calls, 'and the original body never started').toHaveLength(0)
    } finally { w.off() }
  })

  it('lets a body that legally started finish under the generation that started it', async () => {
    const w = await boot()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      rowState.probeMode = 'held'
      rowState.held = { started: () => started.resolve(), release }
      const host = w.harness.ctx.agentTeam as unknown as HostPort
      const inFlight = call(w.harness.ctx, w.agent)
      await started.promise
      // The Binding moves on while the accepted body is still running.
      const ledger = host.requireLedger() as unknown as {
        executionBindingOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): { readonly currentSessionId: SessionId; readonly generation: number } | undefined
        replaceExecutionBinding(request: Record<string, unknown>): Promise<{ readonly committed: boolean }>
      }
      const held = ledger.executionBindingOf(w.memberId, w.harness.workspaceId)!
      await ledger.replaceExecutionBinding({ requestId: requestId('optional-flight-bump'),
        actor: agentTeamHostActor(), memberId: w.memberId, workspaceId: w.harness.workspaceId,
        expectedSessionId: held.currentSessionId, expectedGeneration: held.generation, sessionId: held.currentSessionId })
      release.resolve()
      expect((await inFlight).isError, 'the accepted body still answers with its own result').toBe(false)
      expect(w.calls, 'and it really ran to completion').toHaveLength(1)
    } finally {
      release.resolve()
      rowState.probeMode = 'done'
      rowState.held = { started: null, release: null }
      w.off()
    }
  })

  it('waits for every address\'s in-flight body before dispose returns', async () => {
    const w = await boot()
    const startedA = Promise.withResolvers<void>()
    const startedB = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let startedASeen = false
    let startedBSeen = false
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const baselineA = w.harness.ctx.tools.get('optional_probe', w.agent)
      const b = await secondAddress(w)
      expect(b.host.optionalToolExecutionOwner(b.key), 'B resolves an owner').toBeDefined()
      const baselineB = w.harness.ctx.tools.get('optional_probe', b.agent)
      await save(w.harness.ctx, w.memberId, await choose(w.harness.ctx, w.memberId))
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', b.agent), 'B mounted').not.toBe(baselineB)
      }, { timeout: 3000 })
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', w.agent), 'A mounted').not.toBe(baselineA)
      }, { timeout: 3000 })
      // Warm both already-mounted wrappers before measuring the held-body window;
      // this keeps installation convergence outside the fixed 5-second predicate.
      expect((await call(w.harness.ctx, w.agent, 'optional-address-warm-a')).isError).toBe(false)
      expect((await call(b.second.agent.ctx, b.agent, 'optional-address-warm-b')).isError).toBe(false)
      w.calls.length = 0
      // One legally started body per address, both still running.
      rowState.probeMode = 'held'
      const aSessionId = w.agent.session.id
      const bSessionId = b.agent.session.id
      const heldState = rowState as unknown as {
        held: { started: (sessionId?: string) => void; release: typeof release }
      }
      heldState.held = {
        started: sessionId => {
          if (sessionId === aSessionId) { startedASeen = true; startedA.resolve() }
          else if (sessionId === bSessionId) { startedBSeen = true; startedB.resolve() }
          else throw new Error(`held body started for unknown Agent session ${sessionId ?? '<missing>'}`)
        },
        release,
      }
      const first = call(w.harness.ctx, w.agent, 'optional-address-call-a')
      const startupDeadline = Date.now() + 5_000
      const waitForStarted = async (address: 'A' | 'B', signal: Promise<void>): Promise<void> => {
        const remaining = startupDeadline - Date.now()
        if (remaining <= 0) throw new Error(
          `held body start timeout after 5000ms: ${address} started=false; A started=${startedASeen}; B started=${startedBSeen}; expected=${aSessionId},${bSessionId}`)
        await Promise.race([signal, new Promise((_, reject) =>
          setTimeout(() => reject(new Error(
            `held body start timeout after 5000ms: ${address} started=false; A started=${startedASeen}; B started=${startedBSeen}; expected=${aSessionId},${bSessionId}`)), remaining))])
      }
      await waitForStarted('A', startedA.promise)
      const second = call(b.second.agent.ctx, b.agent, 'optional-address-call-b')
      // One shared deadline covers both address starts while both bodies remain
      // held; the failure names the address whose body did not start.
      await waitForStarted('B', startedB.promise)
      const disposing = tools(w).dispose()
      let finished = false
      void disposing.then(() => { finished = true })
      await new Promise(resolve => setTimeout(resolve, 60))
      expect(finished, 'dispose does not return while a body of either address still runs').toBe(false)
      release.resolve()
      await disposing
      expect((await first).isError, 'the origin body completed').toBe(false)
      expect((await second).isError, 'the second address body completed').toBe(false)
      expect(w.calls, 'both bodies really ran to completion').toHaveLength(2)
    } finally {
      release.resolve()
      rowState.probeMode = 'done'
      rowState.held = { started: null, release: null }
      w.off()
    }
  })

  it('does not fold the successor of another address into a waiting job', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      const b = await secondAddress(w)
      expect(b.host.optionalToolExecutionOwner(b.key), 'B resolves an owner').toBeDefined()
      const baselineB = w.harness.ctx.tools.get('optional_probe', b.agent)
      await save(w.harness.ctx, w.memberId, await choose(w.harness.ctx, w.memberId))
      await vi.waitFor(() => {
        expect(w.harness.ctx.tools.get('optional_probe', b.agent), 'B mounted').not.toBe(baselineB)
      }, { timeout: 3000 })
      // Hold the origin address inside its idle wait, then advance B's generation.
      // A job that re-reads the owner after the wait would adopt B's successor.
      const entered = Promise.withResolvers<void>()
      const releasing = Promise.withResolvers<void>()
      const originalWhenIdle = w.agent.whenIdle.bind(w.agent)
      let holds = 0
      w.agent.whenIdle = async () => {
        holds += 1
        const idle = originalWhenIdle()
        if (holds === 1) { entered.resolve(); await releasing.promise }
        return idle
      }
      const host = w.harness.ctx.agentTeam as unknown as HostPort
      const ledger = host.requireLedger() as unknown as {
        executionBindingOf(memberId: AgentTeamMemberId, workspaceId: WorkspaceId): { readonly currentSessionId: SessionId; readonly generation: number } | undefined
        replaceExecutionBinding(request: Record<string, unknown>): Promise<{ readonly committed: boolean }>
      }
      try {
        tools(w).schedule(host.optionalToolExecutionOwner(originKeyOf(w))!)
        await entered.promise
        const heldB = ledger.executionBindingOf(w.memberId, b.key.workspaceId)!
        expect((await ledger.replaceExecutionBinding({ requestId: requestId('optional-cross-bump'),
          actor: agentTeamHostActor(), memberId: w.memberId, workspaceId: b.key.workspaceId,
          expectedSessionId: heldB.currentSessionId, expectedGeneration: heldB.generation,
          sessionId: heldB.currentSessionId })).committed, 'B advanced its generation').toBe(true)
        releasing.resolve()
        await new Promise(resolve => setTimeout(resolve, 80))
        // The waiting job belonged to the origin address: B's successor generation
        // must still hold its own wrapper, and the origin must still serve its own.
        expect(w.harness.ctx.tools.get('optional_probe', b.agent), 'B keeps the wrapper it installed').toBeDefined()
        expect((await call(w.harness.ctx, w.agent)).isError, 'and the origin address still runs').toBe(false)
      } finally {
        releasing.resolve()
        w.agent.whenIdle = originalWhenIdle
      }
    } finally { w.off() }
  })

  it('refuses a new optional body after close', async () => {
    const w = await boot()
    try {
      await saveProbe(w.harness.ctx, w.memberId, w.agent, 1)
      tools(w).close()
      const denied = await call(w.harness.ctx, w.agent)
      expect(denied.isError, 'a body started after close is refused').toBe(true)
      expect(w.calls, 'and never runs').toHaveLength(0)
    } finally { w.off() }
  })
})

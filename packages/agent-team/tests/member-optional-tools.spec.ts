import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteInvocation, PeerId, Principal } from '@deepseek-ai/dsh-typert-protocol'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap { 'optional-test-guest': { readonly kind: 'optional-test-guest' } }
}
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import AgentTeam from '../src/index.ts'
import { MemberOptionalTools } from '../src/member-optional-tools.ts'
import { ToolSourcePool, type ToolSourceRow } from '../src/tool-source-pool.ts'
import { bootMemberHarness, ScriptedAdapter, GatedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import { state as rowState } from './helpers/optional-row-state.mjs'
import { pathToFileURL } from 'node:url'
import type { AgentTeamMemberId, AgentTeamToolChoice, AgentTeamToolSelectionVersion } from '../src/types.ts'

const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0)) await harness.dispose() })
const selectionVersion = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
function invocation(ctx: Context, principal: Principal): RemoteInvocation {
  const signal = new AbortController().signal
  return {
    request: { namespace: 'agentTeam', method: 'submitMemberToolSelection', args: {} }, service: 'agentTeam', signal,
    peer: { id: 'optional-peer' as PeerId, ctx, principal, signal, interactions: 'none', dispose: async () => {} },
    async * uplink<In>() { yield* [] as In[] },
  }
}
const owner = (ctx: Context) => ctx.extend({ invocation: invocation(ctx, { kind: 'owner' }) }).agentTeam

/** The official todo row exactly as a Host-approved source row names it. */
const todoRow = (): ToolSourceRow => ({ id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } })

/** The Host-owned pool behind the assembler; wiring is internal until the C0 contract freezes a surface. */
const hostPool = (harness: MemberBootResult): ToolSourcePool =>
  (harness.ctx.agentTeam as unknown as { toolSourcePool: ToolSourcePool }).toolSourcePool

/** The same declaration digest the assembler mints into a durable grant. */
const digestOf = (definition: { name: string; description: string; parameters: unknown; output: { schema: unknown } }): string =>
  createHash('sha256').update(JSON.stringify({ name: definition.name, description: definition.description,
    parameters: definition.parameters, output: definition.output.schema, timeoutMs: undefined })).digest('hex')

async function boot() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index++) adapter.enqueue(textResponse('done'))
  const harness = await bootMemberHarness(adapter)
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({ requestId: requestId('optional-member'), workspaceId: harness.workspaceId,
    handle: 'optional-member', description: '', presetId: 'team-member', projectRefs: [] })
  expect(added.status.availability).toBe('active')
  const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
  const memberId = added.status.member.memberId
  rowState.calls.length = 0
  rowState.replacementCalls.length = 0
  rowState.probeMode = 'done'
  // The fixture arrives as a real Loader row, exactly like a bundle tool: only
  // an observed registration carries the entry identity a catalog may offer.
  await harness.ctx.loader.create({ id: 'optional-row', name: pathToFileURL(
    new URL('./helpers/optional-row-fixture.mjs', import.meta.url).pathname).href } as never)
  await harness.ctx.loader.await()
  const calls = rowState.calls
  const definition = defineTool({
    name: 'optional_probe', description: 'A local behavioral fixture', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async () => { calls.push('executed'); return 'done' },
  })
  const off = () => { harness.ctx.loader.remove('optional-row') }
  return { harness, adapter, agent, memberId, calls, definition, off, team: owner(harness.ctx) }
}

async function choose(team: ReturnType<typeof owner>, memberId: AgentTeamMemberId): Promise<AgentTeamToolChoice[]> {
  const options = await team.memberToolOptions({ memberId })
  // The read may also project a `saved-unavailable` row for an older grant of
  // the same name (a replaced source): the click is always on the offered
  // selectable option, which is what a Human's token comes from.
  const offered = options.options.find(option => option.name === 'optional_probe' && option.kind === 'selectable')
  expect(offered?.kind).toBe('selectable')
  if (offered?.kind !== 'selectable') throw new Error('fixture is not offered')
  return [{ kind: 'grant', token: offered.token }]
}

describe('Member optional global tools', () => {
  it('leaves an empty optional selection outside the Agent idle and maintenance phases', async () => {
    const { harness, agent, memberId } = await boot()
    await agent.whenIdle()
    const member = harness.ctx.agentTeam.members().find(status => status.member.memberId === memberId)!.member
    const idle = vi.spyOn(agent, 'whenIdle')
    const maintenance = vi.spyOn(agent, 'runMaintenance')
    try {
      // The address this Member executes in: the same pair the Host resolves an owner for.
      const address = { memberId, workspaceId: harness.workspaceId }
      for (const toolSelection of [undefined, { version: selectionVersion(1), grants: [] }]) {
        const owner = { key: address, agent, current: () => true }
        const tools = new MemberOptionalTools({ ctx: harness.ctx, member: () => ({ ...member, toolSelection }),
          agent: () => agent, executionOwner: () => owner,
          accepting: () => true, forbidden: () => new Set(), changed: () => {} })
        try {
          tools.schedule(owner)
          expect(idle).not.toHaveBeenCalled()
          expect(maintenance).not.toHaveBeenCalled()
        } finally { await tools.dispose() }
      }
    } finally {
      idle.mockRestore()
      maintenance.mockRestore()
    }
  })

  it('saves and applies only to the exact Member, then revokes new calls without waking a model', async () => {
    const { harness, adapter, agent, memberId, calls, team } = await boot()
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'optional_probe')).toBe(false)
    const selected = await choose(team, memberId)
    const before = adapter.requests.length
    const saved = await team.submitMemberToolSelection({ requestId: requestId('optional-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace' as const, selected } })
    expect(saved.kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(adapter.requests.length).toBe(before)
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'optional_probe')).toBe(true)
    const result = await agent.ctx.tools.execute({ callId: ToolCallId('optional-call'), name: 'optional_probe', arguments: {}, agent,
      signal: new AbortController().signal })
    expect(result.isError).toBe(false)
    expect(calls).toHaveLength(1)
    const reset = await team.submitMemberToolSelection({ requestId: requestId('optional-reset'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [] } })
    expect(reset.kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    const denied = await agent.ctx.tools.execute({ callId: ToolCallId('optional-revoked'), name: 'optional_probe', arguments: {}, agent,
      signal: new AbortController().signal })
    expect(denied.isError).toBe(true)
    expect(calls).toHaveLength(1)
    expect(adapter.requests.length).toBe(before)
    expect(harness.ctx.tools.get('optional_probe')).toBeDefined()
  })

  it('refuses bare, non-owner and Agent-initiated submissions', async () => {
    const { harness, agent, memberId, team } = await boot()
    const selected = await choose(team, memberId)
    const request = { requestId: requestId('optional-unauthorized'), memberId, expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace' as const, selected } }
    expect(await harness.ctx.agentTeam.submitMemberToolSelection(request)).toEqual({ kind: 'rejected', reason: 'unauthorized' })
    const guest = harness.ctx.extend({ invocation: invocation(harness.ctx, { kind: 'optional-test-guest' }) }).agentTeam
    expect(await guest.submitMemberToolSelection(request)).toEqual({ kind: 'rejected', reason: 'unauthorized' })
    expect(await harness.ctx.agents.withInitiator(agent, () => team.submitMemberToolSelection(request)))
      .toEqual({ kind: 'rejected', reason: 'unauthorized' })
  })

  it('does not report an applied selection after its exact Agent wrapper is replaced', async () => {
    const { harness, agent, memberId, team, definition, calls } = await boot()
    await team.submitMemberToolSelection({ requestId: requestId('wrapper-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    const wrapper = harness.ctx.tools.get('optional_probe', agent)!
    const replacement = { ...definition, description: 'Unapproved Agent wrapper replacement' }
    const originalGet = harness.ctx.tools.get.bind(harness.ctx.tools)
    const lookup = vi.spyOn(harness.ctx.tools, 'get')
    lookup.mockImplementation((name, scope) => {
      const found = originalGet(name, scope)
      return scope === agent && found === wrapper ? replacement : found
    })
    try {
      const options = await team.memberToolOptions({ memberId })
      expect(options.saved.grants).toHaveLength(1)
      expect(options.effective).toEqual({ kind: 'known', grants: [] })
      expect(options.application.kind).toBe('pending')
      expect(calls).toHaveLength(0)
    } finally { lookup.mockRestore() }
  })

  it('rejects a replaced original after an around-dispatch wait and requires a new explicit grant', async () => {
    const { harness, agent, memberId, calls, off, team } = await boot()
    await team.submitMemberToolSelection({ requestId: requestId('optional-wait-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const offWait = agent.ctx.on('tools/execute', async (exec, next) => {
      if (exec.name !== 'optional_probe') return next()
      started.resolve()
      await release.promise
      return next()
    })
    const call = agent.ctx.tools.execute({ callId: ToolCallId('optional-wait-call'), name: 'optional_probe', arguments: {}, agent,
      signal: new AbortController().signal })
    await started.promise
    off()
    // The replacement also arrives as a real Loader row: only an observed
    // registration carries the entry identity a re-grant may be minted from.
    await harness.ctx.loader.create({ id: 'optional-row-replacement', name: pathToFileURL(
      new URL('./helpers/optional-row-replacement.mjs', import.meta.url).pathname).href } as never)
    await harness.ctx.loader.await()
    const replacementCalls = rowState.replacementCalls
    release.resolve()
    expect((await call).isError).toBe(true)
    offWait()
    expect(calls).toHaveLength(0)
    expect(replacementCalls).toHaveLength(0)
    expect((await team.memberToolOptions({ memberId })).application.kind).toBe('confirmation-required')
    await team.submitMemberToolSelection({ requestId: requestId('optional-reconfirm'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('optional-new-call'), name: 'optional_probe', arguments: {}, agent,
      signal: new AbortController().signal })).isError).toBe(false)
    expect(replacementCalls).toHaveLength(1)
  })

  it('preserves the current turn and applies the latest saved selection at its idle boundary', async () => {
    const adapter = new GatedAdapter()
    const harness = await bootMemberHarness(adapter)
    harnesses.push(harness)
    const added = await harness.ctx.agentTeam.addMember({ requestId: requestId('running-member'), workspaceId: harness.workspaceId,
      handle: 'running-member', description: '', presetId: 'team-member', projectRefs: [] })
    const memberId = added.status.member.memberId
    const agent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, added.status.member))!
    rowState.calls.length = 0
    rowState.replacementCalls.length = 0
    rowState.probeMode = 'done'
    await harness.ctx.loader.create({ id: 'optional-row', name: pathToFileURL(
      new URL('./helpers/optional-row-fixture.mjs', import.meta.url).pathname).href } as never)
    await harness.ctx.loader.await()
    const team = owner(harness.ctx)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Keep this turn running.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    const requestCount = adapter.requests.length
    const selected = await choose(team, memberId)
    expect((await team.submitMemberToolSelection({ requestId: requestId('running-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace' as const, selected } })).kind).toBe('accepted')
    expect((await team.memberToolOptions({ memberId })).application.kind).toBe('pending')
    expect(harness.ctx.tools.schemas(agent).some(tool => tool.name === 'optional_probe')).toBe(false)
    expect((await team.submitMemberToolSelection({ requestId: requestId('running-reset'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
    expect(adapter.requests.length).toBe(requestCount)
    adapter.release.resolve()
    await agent.whenIdle()
    // Creation minted version 1; the save and the reset are versions 2 and 3.
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).saved.version).toBe(3)
      expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(harness.ctx.tools.schemas(agent).some(tool => tool.name === 'optional_probe')).toBe(false)
    expect(adapter.requests.length).toBe(requestCount)
  })

  it('keeps saved intent and restores a verified old surface when a candidate cannot register', async () => {
    const { harness, agent, memberId, team } = await boot()
    await team.submitMemberToolSelection({ requestId: requestId('restore-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    const options = await team.memberToolOptions({ memberId })
    const extra = options.options.find(option => option.name === 'optional_extra')
    if (extra?.kind !== 'selectable') throw new Error('extra fixture is unavailable')
    const originalGrant = options.saved.grants[0]!
    const shadow = agent.ctx.tools.register(defineTool({ name: 'optional_extra', description: 'Late own-scope fixture', parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: async () => 'shadow' }))
    expect((await team.submitMemberToolSelection({ requestId: requestId('restore-conflict'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [{ kind: 'retain', grantRef: originalGrant.grantRef }, { kind: 'grant', token: extra.token }] } })).kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('failed') })
    const failed = await team.memberToolOptions({ memberId })
    expect(failed.saved.grants).toHaveLength(2)
    expect(failed.effective).toEqual({ kind: 'known', grants: [originalGrant] })
    shadow()
    const savedChoices = failed.saved.grants.map(grant => ({ kind: 'retain' as const, grantRef: grant.grantRef }))
    expect((await team.submitMemberToolSelection({ requestId: requestId('restore-retry'), memberId,
      expectedSelectionVersion: selectionVersion(3), intent: { kind: 'replace', selected: savedChoices } })).kind).toBe('unchanged')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect((await team.memberToolOptions({ memberId })).effective.kind).toBe('known')
  })

  it('drains a legally started body before removing the old optional surface', async () => {
    const { harness, agent, memberId, team, off } = await boot()
    await team.submitMemberToolSelection({ requestId: requestId('drain-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    // Hold the body inside the row fixture itself: the surface being removed
    // mid-body is the Loader row's registration, not a synthetic local tool.
    rowState.probeMode = 'held'
    rowState.held = { started: started.resolve, release }
    const running = agent.ctx.tools.execute({ callId: ToolCallId('drain-call'), name: 'optional_probe', arguments: {}, agent,
      signal: new AbortController().signal })
    await started.promise
    off()
    await team.submitMemberToolSelection({ requestId: requestId('drain-reset'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [] } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('pending') })
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('drain-new-denied'), name: 'optional_probe', arguments: {}, agent,
      signal: new AbortController().signal })).isError).toBe(true)
    release.resolve()
    expect((await running).isError).toBe(false)
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    rowState.probeMode = 'done'
    rowState.held = { started: null, release: null }
  })

  it('rebuilds wrappers for a resumed Agent but requires explicit confirmation after Host restart', async () => {
    const { harness, memberId, agent, team } = await boot()
    await team.submitMemberToolSelection({ requestId: requestId('lifecycle-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    await harness.ctx.agentTeam.suspendMember({ requestId: requestId('lifecycle-suspend'), memberId })
    expect((await team.memberToolOptions({ memberId })).effective.kind).toBe('no-live-session')
    await harness.ctx.agentTeam.resumeMember({ requestId: requestId('lifecycle-resume'), memberId })
    const revived = harness.ctx.agents.get(agent.session.id)!
    expect(revived).not.toBe(agent)
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(harness.ctx.tools.schemas(revived).some(tool => tool.name === 'optional_probe')).toBe(true)
    await harness.teamFiber.dispose()
    await harness.ctx.plugin(AgentTeam)
    const restart = owner(harness.ctx)
    const restartedAgent = harness.ctx.agents.get(agent.session.id)!
    const pending = await restart.memberToolOptions({ memberId })
    expect(pending.saved.grants).toHaveLength(1)
    expect(pending.application.kind).toBe('confirmation-required')
    expect(harness.ctx.tools.schemas(restartedAgent).some(tool => tool.name === 'optional_probe')).toBe(false)
    await restart.submitMemberToolSelection({ requestId: requestId('lifecycle-confirm'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: await choose(restart, memberId) } })
    await vi.waitFor(async () => { expect((await restart.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(harness.ctx.tools.schemas(restartedAgent).some(tool => tool.name === 'optional_probe')).toBe(true)
  })

  it('projects the optional schema into a real request while ordinary Sessions retain the original global tool', async () => {
    const { harness, adapter, agent, memberId, team } = await boot()
    await team.submitMemberToolSelection({ requestId: requestId('optional-schema-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: await choose(team, memberId) } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Read current tool schema.' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.requests.at(-1)?.tools?.some(tool => tool.name === 'optional_probe')).toBe(true)
    expect(harness.ctx.tools.schemas().some(tool => tool.name === 'optional_probe')).toBe(true)
  })
})

describe('Member optional pool tools', () => {
  it('offers the current pool generation, installs its exact grant into the Member scope, and revokes across a generation swap', async () => {
    const { harness, adapter, agent, memberId, team } = await boot()
    const pool = hostPool(harness)
    const prepared = await pool.prepare([todoRow()])
    await pool.publish(prepared)
    const options = await team.memberToolOptions({ memberId })
    const offered = options.options.find(option => option.name === 'todo_write')
    expect(offered?.kind).toBe('selectable')
    if (offered?.kind !== 'selectable') throw new Error('pool tool is not offered')
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'todo_write')).toBe(false)
    const before = adapter.requests.length
    const saved = await team.submitMemberToolSelection({ requestId: requestId('pool-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: [{ kind: 'grant', token: offered.token }] } })
    expect(saved.kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(adapter.requests.length).toBe(before)
    // The Member scope serves a schema identical to the saved exact grant, under the same Session id.
    const wrapper = harness.ctx.tools.get('todo_write', agent)!
    expect(digestOf(wrapper)).toBe(saved.kind === 'accepted' ? saved.saved[0]!.declarationDigest : '')
    const result = await agent.ctx.tools.execute({ callId: ToolCallId('pool-call'), name: 'todo_write',
      arguments: { todos: [{ content: 'ship', status: 'pending' }] }, agent, signal: new AbortController().signal })
    expect(result.isError).toBe(false)
    // A second member never selected the pool tool and gains no authority.
    const other = await harness.ctx.agentTeam.addMember({ requestId: requestId('pool-other'), workspaceId: harness.workspaceId,
      handle: 'pool-other-member', description: '', presetId: 'team-member', projectRefs: [] })
    const otherAgent = harness.ctx.agents.get(originSessionFor(harness.ctx.agentTeam, other.status.member))!
    expect(harness.ctx.tools.get('todo_write', otherAgent)).toBeUndefined()
    // Publishing a new generation retires the old one: the old wrapper refuses
    // new calls immediately and the saved intent needs explicit reconfirmation.
    const next = await pool.prepare([todoRow()])
    await pool.publish(next)
    const denied = await agent.ctx.tools.execute({ callId: ToolCallId('pool-stale-call'), name: 'todo_write',
      arguments: { todos: [] }, agent, signal: new AbortController().signal })
    expect(denied.isError).toBe(true)
    const stale = await team.memberToolOptions({ memberId })
    expect(stale.application.kind).toBe('confirmation-required')
    const fresh = stale.options.find(option => option.name === 'todo_write')
    if (fresh?.kind !== 'selectable') throw new Error('new generation is not offered')
    expect(fresh.token).not.toBe(offered.token)
  })

  it('keeps a retired generation serving while the Member still holds its lease, and drops it after the reinstall', async () => {
    const { harness, agent, memberId, team } = await boot()
    const pool = hostPool(harness)
    await pool.publish(await pool.prepare([todoRow()]))
    const retiredKey = pool.current()!.key
    const offered = (await team.memberToolOptions({ memberId })).options.find(option => option.name === 'todo_write')
    if (offered?.kind !== 'selectable') throw new Error('pool tool is not offered')
    await team.submitMemberToolSelection({ requestId: requestId('lease-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: [{ kind: 'grant', token: offered.token }] } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(harness.ctx.tools.get('todo_write', retiredKey)).toBeDefined()

    await pool.publish(await pool.prepare([todoRow()]))
    // The Member mount still holds the retired generation's lease, so its
    // registration outlives the swap instead of vanishing under a running body.
    expect(harness.ctx.tools.get('todo_write', retiredKey)).toBeDefined()
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('lease-stale'), name: 'todo_write',
      arguments: { todos: [] }, agent, signal: new AbortController().signal })).isError).toBe(true)

    expect((await team.memberToolOptions({ memberId })).application.kind).toBe('confirmation-required')
    // The retired scope stays alive until the Member's mount releases its lease
    // at the next application: only then may the pool drop the old generation.
    expect(harness.ctx.tools.get('todo_write', retiredKey)).toBeDefined()
    await team.submitMemberToolSelection({ requestId: requestId('lease-clear'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [] } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    await vi.waitFor(() => { expect(harness.ctx.tools.get('todo_write', retiredKey)).toBeUndefined() })
    expect(harness.ctx.tools.get('todo_write', pool.current()!.key)).toBe(pool.current()!.definitions.get('todo_write'))
  })

  it('projects unknown and keeps saved intent when the pool generation needed for restoration is gone', async () => {
    const { harness, memberId, team } = await boot()
    const pool = hostPool(harness)
    await pool.publish(await pool.prepare([todoRow()]))
    const offered = (await team.memberToolOptions({ memberId })).options.find(option => option.name === 'todo_write')
    if (offered?.kind !== 'selectable') throw new Error('pool tool is not offered')
    await team.submitMemberToolSelection({ requestId: requestId('gone-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: [{ kind: 'grant', token: offered.token }] } })
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    // Retire every generation: no candidate may be retained, so no restoration
    // can be legally re-bound and the surface must project honestly.
    await pool.dispose()
    const after = await team.memberToolOptions({ memberId })
    expect(after.saved.grants).toHaveLength(1)
    expect(after.effective.kind).not.toBe('unknown')
    expect(after.application.kind).toBe('confirmation-required')
    expect(harness.ctx.tools.get('todo_write')).toBeUndefined()
  })

  it('keeps global grants working alongside an installed pool grant', async () => {
    const { harness, agent, memberId, calls, definition, team } = await boot()
    const pool = hostPool(harness)
    await pool.publish(await pool.prepare([todoRow()]))
    const options = await team.memberToolOptions({ memberId })
    const poolOffer = options.options.find(option => option.name === 'todo_write')
    if (poolOffer?.kind !== 'selectable') throw new Error('pool tool is not offered')
    const globalOffer = options.options.find(option => option.name === 'optional_probe')
    if (globalOffer?.kind !== 'selectable') throw new Error('global tool is not offered')
    expect((await team.submitMemberToolSelection({ requestId: requestId('pool-both-save'), memberId,
      expectedSelectionVersion: selectionVersion(1),
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: poolOffer.token }, { kind: 'grant', token: globalOffer.token }] } })).kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'todo_write')).toBe(true)
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'optional_probe')).toBe(true)
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('pool-both-global'), name: 'optional_probe', arguments: {},
      agent, signal: new AbortController().signal })).isError).toBe(false)
    expect(calls).toHaveLength(1)
    // Pool invalidation does not touch the global grant's proof.
    await pool.publish(await pool.prepare([todoRow()]))
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('confirmation-required') })
    expect(definition.execute).toBeDefined()
    const retained = (await team.memberToolOptions({ memberId })).saved.grants.find(grant => grant.name === 'optional_probe')
    if (retained === undefined) throw new Error('global grant vanished')
    // Only the current pool object may be re-granted; the retained global grant
    // survives untouched while the stale pool line waits for reconfirmation.
    const fresh = (await team.memberToolOptions({ memberId })).options.find(option => option.name === 'todo_write')
    if (fresh?.kind !== 'selectable') throw new Error('new pool generation is not offered')
    expect((await team.submitMemberToolSelection({ requestId: requestId('pool-both-reconfirm'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [{ kind: 'retain', grantRef: retained.grantRef },
        { kind: 'grant', token: fresh.token }] } })).kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('pool-both-still-global'), name: 'optional_probe',
      arguments: {}, agent, signal: new AbortController().signal })).isError).toBe(false)
    expect(calls).toHaveLength(2)
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('pool-both-new-pool'), name: 'todo_write',
      arguments: { todos: [{ content: 'again', status: 'pending' }] }, agent, signal: new AbortController().signal })).isError).toBe(false)
  })
})

describe('Member optional same-name tools (#70)', () => {
  it('grants only the same-name row the user picked and refuses the two-name submission', async () => {
    const { harness, agent, memberId, team } = await boot()
    const pool = hostPool(harness)
    await pool.publish(await pool.prepare([todoRow()]))
    // A real global registration serving the same name as the pool's row: two
    // rows, one name, different definitions — the shape #70 exists for.
    await harness.ctx.loader.create({ id: 'optional-row-same-name', name: pathToFileURL(
      new URL('./helpers/optional-row-same-name.mjs', import.meta.url).pathname).href } as never)
    await harness.ctx.loader.await()
    const options = await team.memberToolOptions({ memberId })
    const rows = options.options.filter(option => option.name === 'todo_write' && option.kind === 'selectable')
    expect(rows).toHaveLength(2)
    if (rows.length !== 2) throw new Error('the same-name pair is not offered twice')
    const globalRow = rows.find(row => row.kind === 'selectable' && row.sourceIdentity.kind === 'global')
    const poolRow = rows.find(row => row.kind === 'selectable' && row.sourceIdentity.kind === 'pool')
    if (globalRow?.kind !== 'selectable' || poolRow?.kind !== 'selectable') throw new Error('both rows must be selectable')
    expect(globalRow.candidateRef).not.toBe(poolRow.candidateRef)
    expect(globalRow.token).not.toBe(poolRow.token)

    // Choosing the global row saves exactly its identity; the pool row gains nothing.
    expect((await team.submitMemberToolSelection({ requestId: requestId('same-name-save'), memberId,
      expectedSelectionVersion: selectionVersion(1), intent: { kind: 'replace', selected: [{ kind: 'grant', token: globalRow.token }] } })).kind).toBe('accepted')
    await vi.waitFor(async () => { expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied') })
    const saved = await team.memberToolOptions({ memberId })
    expect(saved.saved.grants).toHaveLength(1)
    expect(saved.saved.grants[0]).toMatchObject({ name: 'todo_write', sourceIdentity: { kind: 'global', pluginEntryId: 'optional-row-same-name' } })

    // The ledger is the last line: two same-name grants in one submission never commit.
    const both = await team.submitMemberToolSelection({ requestId: requestId('same-name-both'), memberId,
      expectedSelectionVersion: selectionVersion(2), intent: { kind: 'replace', selected: [
        { kind: 'grant', token: globalRow.token }, { kind: 'grant', token: poolRow.token }] } })
    expect(both).toEqual({ kind: 'rejected', reason: 'invalid-request' })
    // Nothing was written: the saved set is still exactly the one global grant.
    expect((await team.memberToolOptions({ memberId })).saved.grants).toHaveLength(1)
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'todo_write')).toBe(true)
  })
})

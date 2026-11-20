import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { ToolSourcePool } from '../src/tool-source-pool.ts'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-boot.ts'

const harnesses: MemberBootResult[] = []
afterEach(async () => { for (const harness of harnesses.splice(0)) await harness.dispose() })

/** The owning Human's Remote surface, reached the way the Client reaches it. */
function owner(ctx: Context) {
  const signal = new AbortController().signal
  return ctx.extend({ invocation: {
    request: { namespace: 'agentTeam', method: 'memberToolOptions', args: {} }, service: 'agentTeam', signal,
    peer: { id: 'official-source-owner', ctx, principal: { kind: 'owner' }, signal, interactions: 'none', dispose: async () => {} },
    async * uplink() {},
  } }).agentTeam
}

/** A real Loader row that cannot resolve, used as the approved-row input for faults. */
const BAD_ROW = [{ id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-missing' }]
const version = (value: number) => value as never
const hostPool = (harness: MemberBootResult): ToolSourcePool =>
  (harness.ctx.agentTeam as unknown as { toolSourcePool: ToolSourcePool }).toolSourcePool
const operationCount = (harness: MemberBootResult): number =>
  [...(harness.storageDomain.get('agent_team')?.table('operations').entries() ?? [])].length

async function boot() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index++) adapter.enqueue(textResponse('source response'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  harnesses.push(harness)
  return { harness, adapter }
}

async function addMember(harness: MemberBootResult, handle: string) {
  const added = await harness.ctx.agentTeam.addMember({ requestId: requestId(`source-add-${handle}`),
    workspaceId: harness.workspaceId, handle, description: '', presetId: 'team-member', projectRefs: [] })
  const memberId = added.status.member.memberId
  return { memberId, agent: harness.ctx.agentTeam['handles'].get(memberId)!.agent }
}

describe('official tool source wiring', () => {
  it('publishes the approved rows from production startup, and a Member calls the tool only after an explicit selection', async () => {
    const { harness, adapter } = await boot()
    // Production startup publishes the approved rows on its own: no Human read
    // has happened yet, and the pool already has a current generation.
    await vi.waitFor(() => { expect(hostPool(harness).current()).toBeDefined() })
    const { memberId, agent } = await addMember(harness, 'official-source')
    const operations = operationCount(harness)
    const team = owner(harness.ctx)
    const read = await team.memberToolOptions({ memberId })
    const offered = read.options.find(option => option.kind === 'selectable' && option.name === 'todo_write')
    if (offered?.kind !== 'selectable') throw new Error('production source caller did not publish todo')
    // The offered row is the pool's own exact source, not a preset default.
    expect(offered.sourceIdentity).toEqual({ kind: 'pool', rowId: 'official-tool-todo' })
    expect(offered.baselineDefault).toBe(false)
    expect(read.saved.grants.some(grant => grant.name === 'todo_write')).toBe(false)
    // Publishing an approved source and reading the directory append no Team fact.
    expect(operationCount(harness)).toBe(operations)
    expect(harness.ctx.tools.schemas(agent).some(schema => schema.name === 'todo_write')).toBe(false)
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('todo-unselected'), name: 'todo_write',
      arguments: { todos: [] }, agent, signal: new AbortController().signal })).isError).toBe(true)

    const requestsBefore = adapter.requests.length
    const saved = await team.submitMemberToolSelection({ requestId: requestId('todo-select'), memberId,
      expectedSelectionVersion: read.saved.version, intent: { kind: 'replace', selected: [{ kind: 'grant', token: offered.token }] } })
    expect(saved.kind).toBe('accepted')
    await vi.waitFor(async () => {
      expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied')
    })
    expect(adapter.requests.length).toBe(requestsBefore)
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('todo-selected'), name: 'todo_write',
      arguments: { todos: [{ content: 'real caller step', status: 'pending' }] },
      agent, signal: new AbortController().signal })).isError).toBe(false)
    expect(agent.session.ownEvents().some(event => event.type === 'todo/write')).toBe(true)

    // The real adapter's next request carries the selected schema.
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'keep going' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    expect(adapter.requests.at(-1)?.tools?.some(tool => tool.name === 'todo_write')).toBe(true)

    // A second Member that never selected gains neither the schema nor the call.
    const other = await addMember(harness, 'official-source-other')
    expect(harness.ctx.tools.schemas(other.agent).some(schema => schema.name === 'todo_write')).toBe(false)
    expect((await other.agent.ctx.tools.execute({ callId: ToolCallId('todo-unselected-other'), name: 'todo_write',
      arguments: { todos: [] }, agent: other.agent, signal: new AbortController().signal })).isError).toBe(true)

    // Clearing the selection revokes the call while the shared source stays current.
    expect((await team.submitMemberToolSelection({ requestId: requestId('todo-clear'), memberId,
      expectedSelectionVersion: version(2), intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
    await vi.waitFor(async () => {
      expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied')
    })
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('todo-revoked'), name: 'todo_write',
      arguments: { todos: [] }, agent, signal: new AbortController().signal })).isError).toBe(true)
    expect(hostPool(harness).current()).toBeDefined()
  })

  it('lets two concurrent cold reads share one in-flight retry instead of preparing twice', async () => {
    const original = ToolSourcePool.prototype.prepare
    let broken = 1
    let prepares = 0
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    ToolSourcePool.prototype.prepare = async function held(rows) {
      prepares += 1
      if (broken > 0) { broken -= 1; return await original.call(this, BAD_ROW) }
      await gate
      return await original.call(this, rows)
    }
    try {
      const { harness } = await boot()
      // The startup attempt failed, so no generation is current yet; the next
      // explicit reads are the retry, and they must share it.
      expect(hostPool(harness).current()).toBeUndefined()
      const { memberId } = await addMember(harness, 'official-source-concurrent')
      const team = owner(harness.ctx)
      const first = team.memberToolOptions({ memberId })
      const second = team.memberToolOptions({ memberId })
      await vi.waitFor(() => { expect(prepares).toBe(2) })
      release()
      const [one, two] = await Promise.all([first, second])
      expect(prepares).toBe(2)
      expect(one.options.some(option => option.kind === 'selectable' && option.name === 'todo_write')).toBe(true)
      expect(two.options.some(option => option.kind === 'selectable' && option.name === 'todo_write')).toBe(true)
      // A read after the success reuses the current generation: no third prepare.
      expect((await team.memberToolOptions({ memberId })).options
        .some(option => option.name === 'todo_write')).toBe(true)
      expect(prepares).toBe(2)
    } finally { ToolSourcePool.prototype.prepare = original }
  })

  it('reports the real preparation failure as the read itself, and retries the same approved rows on the next read', async () => {
    const original = ToolSourcePool.prototype.prepare
    let broken = true
    ToolSourcePool.prototype.prepare = async function substituting(rows) {
      return await original.call(this, broken ? BAD_ROW : rows)
    }
    try {
      const { harness, adapter } = await boot()
      const { memberId } = await addMember(harness, 'official-source-failure')
      const team = owner(harness.ctx)
      const requests = adapter.requests.length
      await expect(team.memberToolOptions({ memberId })).rejects.toThrow(/dsh-tool-missing/)
      // The refused attempt leaves no current and no draft: the directory read
      // failed with the real detail, it did not answer with an empty catalog.
      expect(hostPool(harness).current()).toBeUndefined()
      expect(adapter.requests.length).toBe(requests)
      broken = false
      const recovered = await team.memberToolOptions({ memberId })
      expect(recovered.options.some(option => option.kind === 'selectable' && option.name === 'todo_write')).toBe(true)
      expect(hostPool(harness).current()).toBeDefined()
      expect(adapter.requests.length).toBe(requests)
    } finally { ToolSourcePool.prototype.prepare = original }
  })

  it('refuses a directory read that crossed the unload fence while waiting for the source', async () => {
    const originalPrepare = ToolSourcePool.prototype.prepare
    let broken = true
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered: () => void = () => {}
    const started = new Promise<void>(resolve => { entered = resolve })
    ToolSourcePool.prototype.prepare = async function held(rows) {
      if (broken) { broken = false; return await originalPrepare.call(this, BAD_ROW) }
      const prepared = await originalPrepare.call(this, rows)
      entered()
      await gate
      return prepared
    }
    try {
      const { harness } = await boot()
      const { memberId } = await addMember(harness, 'official-source-stale')
      const team = owner(harness.ctx)
      const shuttingDown = team.memberToolOptions({ memberId })
      await started
      // The read is inside the source wait with a real draft already composed.
      const disposal = harness.teamFiber.dispose()
      await new Promise(resolve => setTimeout(resolve, 20))
      release()
      // Refused after the wait: the Host no longer accepts this read.
      await expect(shuttingDown).rejects.toThrow(/shutting down/)
      await disposal
      harnesses.splice(harnesses.indexOf(harness), 1)
    } finally { ToolSourcePool.prototype.prepare = originalPrepare }
  })

  it('refuses a directory read whose source publication already finished before it resumed', async () => {
    const originalPrepare = ToolSourcePool.prototype.prepare
    const originalPublish = ToolSourcePool.prototype.publish
    let broken = true
    let published = 0
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered: () => void = () => {}
    const started = new Promise<void>(resolve => { entered = resolve })
    ToolSourcePool.prototype.prepare = async function (rows) {
      if (broken) { broken = false; return await originalPrepare.call(this, BAD_ROW) }
      return await originalPrepare.call(this, rows)
    }
    // The Host's publication really completes, and the caller is still inside
    // `ensureToolSources()` when the unload fence opens: the inner recheck that
    // guards `publish` has already run and cannot cover this window.
    ToolSourcePool.prototype.publish = async function held(prepared) {
      const result = await originalPublish.call(this, prepared)
      published += 1
      entered()
      await gate
      return result
    }
    try {
      const { harness } = await boot()
      const { memberId } = await addMember(harness, 'official-source-published-fence')
      const team = owner(harness.ctx)
      const shuttingDown = team.memberToolOptions({ memberId })
      await started
      expect(published).toBe(1)
      expect(hostPool(harness).current()).toBeDefined()
      const disposal = harness.teamFiber.dispose()
      await new Promise(resolve => setTimeout(resolve, 20))
      release()
      await expect(shuttingDown).rejects.toThrow(/shutting down/)
      await disposal
      harnesses.splice(harnesses.indexOf(harness), 1)
    } finally {
      release()
      ToolSourcePool.prototype.prepare = originalPrepare
      ToolSourcePool.prototype.publish = originalPublish
    }
  })

  it('answers the same read normally when no fence opened: the control for the published-source window', async () => {
    const originalPrepare = ToolSourcePool.prototype.prepare
    const originalPublish = ToolSourcePool.prototype.publish
    let broken = true
    let published = 0
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered: () => void = () => {}
    const started = new Promise<void>(resolve => { entered = resolve })
    ToolSourcePool.prototype.prepare = async function (rows) {
      if (broken) { broken = false; return await originalPrepare.call(this, BAD_ROW) }
      return await originalPrepare.call(this, rows)
    }
    ToolSourcePool.prototype.publish = async function held(prepared) {
      const result = await originalPublish.call(this, prepared)
      published += 1
      entered()
      await gate
      return result
    }
    try {
      const { harness } = await boot()
      const { memberId } = await addMember(harness, 'official-source-published-control')
      const team = owner(harness.ctx)
      const read = team.memberToolOptions({ memberId })
      await started
      expect(published).toBe(1)
      release()
      const answered = await read
      expect(answered.options.some(option => option.kind === 'selectable' && option.name === 'todo_write')).toBe(true)
      expect(hostPool(harness).current()).toBeDefined()
    } finally {
      release()
      ToolSourcePool.prototype.prepare = originalPrepare
      ToolSourcePool.prototype.publish = originalPublish
    }
  })

  it('answers the selection committed while it waited, not the one it entered with', async () => {
    const originalPublish = ToolSourcePool.prototype.publish
    // The first attempt fails, so the read below performs the real publication
    // and its caller is still inside `ensureToolSources()` when it completes.
    let failures = 1
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered: () => void = () => {}
    const started = new Promise<void>(resolve => { entered = resolve })
    ToolSourcePool.prototype.publish = async function held(prepared) {
      if (failures > 0) { failures -= 1; throw new Error('injected publish failure') }
      const result = await originalPublish.call(this, prepared)
      entered()
      await gate
      return result
    }
    try {
      const { harness } = await boot()
      const { memberId } = await addMember(harness, 'official-source-stale-value')
      const team = owner(harness.ctx)
      const pending = team.memberToolOptions({ memberId })
      await started
      // The pool published this exact generation, so its own catalog can mint
      // the real first token for it. Reading the directory through the Remote
      // here would deadlock on the very promise this read is waiting for.
      const ledgerMember = (harness.ctx.agentTeam as unknown as {
        requireLedger(): { getMember(id: unknown): unknown } }).requireLedger().getMember(memberId)
      const optionalTools = (harness.ctx.agentTeam as unknown as { optionalTools: {
        catalog(member: unknown, forbidden: ReadonlySet<string>): {
          options: Array<{ kind: string; name: string; token?: unknown; sourceIdentity?: unknown }> } } }).optionalTools
      const minted = optionalTools.catalog(ledgerMember, new Set())
      const offered = minted.options.find(option => option.kind === 'selectable' && option.name === 'todo_write')
      if (offered === undefined || offered.token === undefined) throw new Error('the published source is not offered')
      // A token this catalog never minted cannot be submitted at all.
      expect((await team.submitMemberToolSelection({ requestId: requestId('todo-forged'), memberId,
        expectedSelectionVersion: version(1),
        intent: { kind: 'replace', selected: [{ kind: 'grant', token: 'token:forged' as never }] } })).kind).toBe('rejected')
      // A legal selection on that real token, through the original submit path.
      const saved = await team.submitMemberToolSelection({ requestId: requestId('todo-during-wait'), memberId,
        expectedSelectionVersion: version(1),
        intent: { kind: 'replace', selected: [{ kind: 'grant', token: offered.token as never }] } })
      expect(saved.kind).toBe('accepted')
      release()
      const answered = await pending
      // The projection must be the read's re-read facts, not the entry snapshot.
      expect(answered.saved.version).toBe(2)
      const granted = answered.saved.grants.filter(grant => grant.name === 'todo_write')
      expect(granted).toHaveLength(1)
      expect(granted[0]!.sourceIdentity).toEqual({ kind: 'pool', rowId: 'official-tool-todo' })
    } finally {
      release()
      ToolSourcePool.prototype.publish = originalPublish
    }
  })

  it('retries the approved rows after a publish failure instead of leaving the directory dead', async () => {
    const originalPublish = ToolSourcePool.prototype.publish
    // The startup attempt spends the first failure, so the read below is the
    // one that fails and the read after it is the retry.
    let failures = 2
    ToolSourcePool.prototype.publish = async function failOnce(prepared) {
      if (failures > 0) { failures -= 1; throw new Error('injected publish failure') }
      return await originalPublish.call(this, prepared)
    }
    try {
      const { harness } = await boot()
      const { memberId } = await addMember(harness, 'official-source-publish-retry')
      const team = owner(harness.ctx)
      const pool = hostPool(harness)
      // A refused publication is one read's failure with its own detail.
      await expect(team.memberToolOptions({ memberId })).rejects.toThrow(/injected publish failure/)
      expect(pool.current()).toBeUndefined()
      // The next explicit read retries: the draft slot was released, not held.
      const recovered = await team.memberToolOptions({ memberId })
      expect(recovered.options.some(option => option.kind === 'selectable' && option.name === 'todo_write')).toBe(true)
      expect(pool.current()).toBeDefined()
    } finally { ToolSourcePool.prototype.publish = originalPublish }
  })

  it('refuses a directory read whose Member stopped being editable during the source wait', async () => {
    const originalPrepare = ToolSourcePool.prototype.prepare
    let broken = true
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered: () => void = () => {}
    const started = new Promise<void>(resolve => { entered = resolve })
    ToolSourcePool.prototype.prepare = async function held(rows) {
      if (broken) { broken = false; return await originalPrepare.call(this, BAD_ROW) }
      entered()
      await gate
      return await originalPrepare.call(this, rows)
    }
    try {
      const { harness } = await boot()
      const { memberId } = await addMember(harness, 'official-source-archived')
      const team = owner(harness.ctx)
      const stale = team.memberToolOptions({ memberId })
      await started
      // The Member leaves the editable set while its read is still waiting.
      await harness.ctx.agentTeam.removeMember({ requestId: requestId('source-remove'), memberId })
      release()
      await expect(stale).rejects.toThrow(/not editable/)
    } finally { ToolSourcePool.prototype.prepare = originalPrepare }
  })

  it('drops the draft it prepared across the unload fence instead of publishing behind it', async () => {
    const originalPrepare = ToolSourcePool.prototype.prepare
    const originalPublish = ToolSourcePool.prototype.publish
    let broken = 1
    let release: () => void = () => {}
    const gate = new Promise<void>(resolve => { release = resolve })
    let entered: () => void = () => {}
    const started = new Promise<void>(resolve => { entered = resolve })
    let publishes = 0
    // The startup attempt fails, so the read below is a fresh retry: it composes
    // a real draft and is held so the unload fence can open mid-flight.
    ToolSourcePool.prototype.prepare = async function held(rows) {
      if (broken > 0) { broken -= 1; return await originalPrepare.call(this, BAD_ROW) }
      const prepared = await originalPrepare.call(this, rows)
      entered()
      await gate
      return prepared
    }
    ToolSourcePool.prototype.publish = async function observed(prepared) {
      publishes += 1
      return await originalPublish.call(this, prepared)
    }
    try {
      const { harness } = await boot()
      const pool = hostPool(harness)
      expect(pool.current()).toBeUndefined()
      const host = harness.ctx.agentTeam as unknown as { accepting: boolean }
      const { memberId } = await addMember(harness, 'official-source-fence')
      const pending = owner(harness.ctx).memberToolOptions({ memberId })
      void pending.catch(() => {})
      await started
      const disposal = harness.teamFiber.dispose()
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(host.accepting).toBe(false)
      // The unload waits for the Host's own source writer instead of racing it.
      let settled = false
      void disposal.then(() => { settled = true }, () => { settled = true })
      await new Promise(resolve => setTimeout(resolve, 20))
      expect(settled).toBe(false)
      release()
      await disposal
      harnesses.splice(harnesses.indexOf(harness), 1)
      // The draft crossed the fence, so it was discarded and never published.
      expect(publishes).toBe(0)
      expect(pool.current()).toBeUndefined()
    } finally {
      release()
      ToolSourcePool.prototype.prepare = originalPrepare
      ToolSourcePool.prototype.publish = originalPublish
    }
  })
})

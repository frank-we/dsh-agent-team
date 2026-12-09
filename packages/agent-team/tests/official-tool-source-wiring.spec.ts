import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
// Loads the todo row's session-event augmentation for the `todo/write` assertion below.
import '@deepseek-ai/dsh-tool-todo'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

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

const operationCount = (harness: MemberBootResult): number =>
  [...(harness.storageDomain.get('agent_team')?.table('operations').entries() ?? [])].length

async function boot() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index++) adapter.enqueue(textResponse('source response'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite', { productionToolRows: true })
  harnesses.push(harness)
  return { harness, adapter }
}

async function addMember(harness: MemberBootResult, handle: string) {
  const added = await harness.ctx.agentTeam.addMember({ requestId: requestId(`source-add-${handle}`),
    workspaceId: harness.workspaceId, handle, description: '', presetId: 'team-member', projectRefs: [] })
  const memberId = added.status.member.memberId
  return { memberId, agent: originExecutionFixture(harness.ctx.agentTeam, memberId).read()!.agent }
}

describe('official tool source wiring', () => {
  it('offers todo_write as the preset row without it being a preset baseline default', async () => {
    const { harness, adapter } = await boot()
    const { memberId, agent } = await addMember(harness, 'official-source')
    const operations = operationCount(harness)
    const team = owner(harness.ctx)
    const read = await team.memberToolOptions({ memberId })
    const offered = read.options.find(option => option.kind === 'selectable' && option.name === 'todo_write')
    if (offered?.kind !== 'selectable') throw new Error('the preset baseline did not offer todo_write')
    // Exactly one identity, and it is the preset's own.
    expect(offered.sourceIdentity).toEqual({ kind: 'baseline', presetId: 'team-member', pluginEntryId: 'tool-todo' })
    expect(offered.baselineDefault).toBe(false)
    expect(read.options.filter(option => option.name === 'todo_write')).toHaveLength(1)
    // Reading the directory appends no Team fact and wakes nobody.
    expect(operationCount(harness)).toBe(operations)
    expect(adapter.requests.length).toBe(0)

    // Visible but not default: the catalog still offers exactly this preset row,
    // while an unselected Member may not execute it.
    expect(read.options.filter(option => option.name === 'todo_write')).toHaveLength(1)
    expect(offered.kind).toBe('selectable')
    expect(offered.baselineDefault).toBe(false)
    expect(offered.sourceIdentity).toEqual({ kind: 'baseline', presetId: 'team-member', pluginEntryId: 'tool-todo' })
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('todo-unselected'), name: 'todo_write',
      arguments: { todos: [{ content: 'unselected step', status: 'pending' }] },
      agent, signal: new AbortController().signal })).isError).toBe(true)

    // Selecting the offered token grants the same preset row: execution then succeeds.
    expect((await team.submitMemberToolSelection({ requestId: requestId('todo-select'), memberId,
      expectedSelectionVersion: read.saved.version,
      intent: { kind: 'replace', selected: [{ kind: 'grant', token: offered.token }] } })).kind).toBe('accepted')
    await vi.waitFor(async () => {
      expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied')
    })
    expect((await agent.ctx.tools.execute({ callId: ToolCallId('todo-selected'), name: 'todo_write',
      arguments: { todos: [{ content: 'selected step', status: 'pending' }] },
      agent, signal: new AbortController().signal })).isError).toBe(false)
    expect(agent.session.ownEvents().some(event => event.type === 'todo/write')).toBe(true)

    // Clearing every grant leaves the preset's own row in the catalog: todo_write stays
    // selectable, and clearing no longer re-mints it as a default.
    const afterSelect = await team.memberToolOptions({ memberId })
    expect((await team.submitMemberToolSelection({ requestId: requestId('todo-clear'), memberId,
      expectedSelectionVersion: afterSelect.saved.version, intent: { kind: 'replace', selected: [] } })).kind).toBe('accepted')
    await vi.waitFor(async () => {
      expect((await team.memberToolOptions({ memberId })).application.kind).toBe('applied')
    })
    expect((await team.memberToolOptions({ memberId })).options
      .some(option => option.name === 'todo_write' && option.kind === 'selectable')).toBe(true)
  })
})

import { afterEach, expect, it, vi } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

/** One real Member with its real origin Binding and live Agent, created through the public Host entry. */
async function scene() {
  const adapter = new ScriptedAdapter()
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({ requestId: requestId('fixture-project'),
    workspaceId: harness.workspaceId, name: 'fixture', description: 'origin execution fixture' })
  const added = await team.addMember({ requestId: requestId('fixture-add'), workspaceId: harness.workspaceId,
    handle: 'fixture', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
  const memberId = added.status.member.memberId
  const ledger = team['ledger']!
  const held = ledger.executionBindingOf(memberId, harness.workspaceId)!
  return { harness, team, adapter, memberId, ledger, held }
}

it('removes and reinstalls the exact origin handle without changing durable facts or disposing its Agent', async () => {
  const s = await scene()
  const fixture = originExecutionFixture(s.team, s.memberId)
  const handle = fixture.read()!
  const records = [...s.ledger['table']!.entries()]
  const operations = s.ledger.status().operationCount
  const disposed = vi.spyOn(handle, 'dispose')
  expect(fixture.key, 'the key comes from the durable Member row')
    .toEqual({ memberId: s.memberId, workspaceId: s.harness.workspaceId })
  expect(handle.agent, 'the registry holds the exact Agent this handle speaks for')
    .toBe(s.harness.ctx.agents.get(s.held.currentSessionId))

  try {
    fixture.remove()
    expect(fixture.read(), 'a removed entry is absent, not a synthesized one').toBeUndefined()
    expect(disposed, 'the fixture never disposes the handle it holds').not.toHaveBeenCalled()
    expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId),
      'the Binding is the same value, untouched by remove').toEqual(s.held)
    expect(s.harness.ctx.agents.get(s.held.currentSessionId),
      'the registry still holds the exact Agent, not a rebuilt one').toBe(handle.agent)
    expect(s.ledger.status().operationCount, 'no ledger operation was written').toBe(operations)
    expect([...s.ledger['table']!.entries()], 'no ledger record changed').toEqual(records)
  } finally {
    fixture.inject(handle)
  }

  expect(fixture.read(), 'the captured handle is restored exactly').toBe(handle)
  expect(disposed, 'the round trip never disposed the real handle').not.toHaveBeenCalled()
  expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)).toEqual(s.held)
  expect(s.harness.ctx.agents.get(s.held.currentSessionId)).toBe(handle.agent)
  expect(s.ledger.status().operationCount).toBe(operations)
  expect([...s.ledger['table']!.entries()]).toEqual(records)
  expect(s.team['currentOriginBindingFor'](s.memberId, s.held.currentSessionId, s.held),
    'the restored handle still qualifies through its own Binding').toEqual(s.held)
  disposed.mockRestore()
}, 60_000)

it('leaves ordinary input available once the captured handle is restored', async () => {
  const s = await scene()
  const fixture = originExecutionFixture(s.team, s.memberId)
  const handle = fixture.read()!
  try {
    fixture.remove()
    expect(fixture.read()).toBeUndefined()
  } finally {
    fixture.inject(handle)
  }
  expect(handle.agent.ctx.fiber.assertActive(), 'the restored Agent scope is still live').toBeUndefined()

  const message = createUserMessage({ content: [{ type: 'text', text: 'ordinary input after the fixture round trip' }],
    source: { kind: 'user' } })
  s.adapter.enqueue(textResponse('done'))
  handle.agent.followup(message)
  await vi.waitFor(() => {
    expect(s.adapter.requestSessions.some(id => id === handle.agent.session.id),
      'the ordinary request reaches the model on the restored handle').toBe(true)
  })
  await handle.agent.whenIdle()
  expect(handle.agent.session.ownEvents()
    .filter(event => event.type === 'user/message' && event.data.id === message.id),
  'the ordinary input is delivered exactly once').toHaveLength(1)
}, 60_000)

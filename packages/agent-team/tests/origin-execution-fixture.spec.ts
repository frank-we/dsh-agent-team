import { afterEach, expect, it, vi } from 'vitest'
import type { AgentHandle } from '@deepseek-ai/dsh-agent'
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
  const agent = harness.ctx.agents.get(added.status.member.sessionId)
  if (agent === undefined) throw new Error('the added Member has no live Agent')
  return { harness, team, adapter, memberId: added.status.member.memberId, agent, ledger: team['ledger']! }
}

it('injects and removes a test entry without writing the ledger or disposing what it was given', async () => {
  const s = await scene()
  const fixture = originExecutionFixture(s.team, s.memberId)
  const captured = fixture.read()
  expect(captured, 'the Member starts with a live handle').toBeDefined()
  expect(fixture.key.workspaceId, 'the key comes from the durable Member row').toBe(s.harness.workspaceId)
  expect(fixture.key.memberId).toBe(s.memberId)

  const bindingBefore = s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId)!
  const statusBefore = s.ledger.status()
  const dispose = vi.fn(async () => {})
  const stand = { agent: s.agent, dispose } as unknown as AgentHandle

  fixture.inject(stand)
  expect(fixture.read(), 'the injected entry is what the seam reads').toBe(stand)
  fixture.remove()
  expect(fixture.read(), 'a removed entry is absent, not a synthesized one').toBeUndefined()
  fixture.inject(captured!)
  expect(fixture.read(), 'the captured handle is restored exactly').toBe(captured)

  expect(dispose, 'the fixture never disposes the object it was handed').not.toHaveBeenCalled()
  expect(s.ledger.status().operationCount, 'no ledger operation was written').toBe(statusBefore.operationCount)
  expect(s.ledger.executionBindingOf(s.memberId, s.harness.workspaceId),
    'the Binding is the same value, untouched by inject or remove').toEqual(bindingBefore)
  expect(s.agent.ctx.fiber.assertActive(), 'the real Agent scope is still live').toBeUndefined()
})

it('leaves ordinary input available once the captured handle is restored', async () => {
  const s = await scene()
  const fixture = originExecutionFixture(s.team, s.memberId)
  const captured = fixture.read()!

  fixture.remove()
  expect(fixture.read()).toBeUndefined()
  fixture.inject(captured)

  const message = createUserMessage({ content: [{ type: 'text', text: 'ordinary input after the fixture round trip' }],
    source: { kind: 'user' } })
  s.adapter.enqueue(textResponse('done'))
  captured.agent.followup(message)
  await vi.waitFor(() => {
    expect(s.adapter.requestSessions.some(id => id === captured.agent.session.id),
      'the ordinary request reaches the model on the restored handle').toBe(true)
  })
  await captured.agent.whenIdle()
  expect(captured.agent.session.ownEvents()
    .filter(event => event.type === 'user/message' && event.data.id === message.id),
  'the ordinary input is delivered exactly once').toHaveLength(1)
})

import { afterEach, expect, it, vi } from 'vitest'
// Each case boots the real Host harness and writes through the real ledger, so
// the budget covers preset mount, attach and the binding write itself.
vi.setConfig({ testTimeout: 60_000 })
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamMemberId, AgentTeamWorkspaceExecutionBinding } from '../src/types.ts'
import { bootMemberHarness, requestId, ScriptedAdapter } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
  vi.restoreAllMocks()
})

interface Scene {
  readonly harness: MemberBootResult
  readonly team: MemberBootResult['ctx']['agentTeam']
  readonly memberId: AgentTeamMemberId
  readonly expected: AgentTeamWorkspaceExecutionBinding
  readonly sessionId: SessionId
}

/** One Member created through the public Host entry, with its origin Binding written there. */
async function scene(tag: string): Promise<Scene> {
  const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const added = await team.addMember({ requestId: requestId(`${tag}-add`), workspaceId: harness.workspaceId,
    handle: tag, description: '', presetId: 'team-member', projectRefs: [] })
  const memberId = added.status.member.memberId
  const expected = team['ledger']!.executionBindingOf(memberId, harness.workspaceId)
  if (expected === undefined) throw new Error('the added Member has no origin Binding')
  const agent = harness.ctx.agents.get(expected.currentSessionId)
  if (agent === undefined) throw new Error('the origin Binding names no live Agent')
  return { harness, team, memberId, expected, sessionId: agent.session.id }
}

const qualify = (s: Scene, workspaceId: WorkspaceId, actualSessionId: SessionId,
  expected?: AgentTeamWorkspaceExecutionBinding): AgentTeamWorkspaceExecutionBinding | undefined =>
  s.team['currentWorkspaceBindingFor'](s.memberId, workspaceId, actualSessionId, expected)

const origin = (s: Scene, actualSessionId: SessionId, expected?: AgentTeamWorkspaceExecutionBinding) =>
  s.team['currentOriginBindingFor'](s.memberId, actualSessionId, expected)

it('qualifies only the explicit Workspace and the captured generation', async () => {
  const s = await scene('p1-explicit')
  expect(qualify(s, s.harness.workspaceId, s.sessionId, s.expected)).toBe(s.expected)
  expect(qualify(s, WorkspaceId('workspace:other'), s.sessionId, s.expected)).toBeUndefined()
  expect(qualify(s, s.harness.workspaceId, SessionId('session:other'), s.expected)).toBeUndefined()
})

it('stops qualifying the captured generation once the real ledger advances it', async () => {
  const s = await scene('p1-generation')
  const moved = await s.team['ledger']!.replaceExecutionBinding({ requestId: requestId('p1-bump'),
    actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: s.harness.workspaceId,
    expectedSessionId: s.expected.currentSessionId, expectedGeneration: s.expected.generation,
    sessionId: s.expected.currentSessionId })
  expect(moved.committed).toBe(true)
  expect(moved.value.binding.generation).toBeGreaterThan(s.expected.generation)
  expect(qualify(s, s.harness.workspaceId, s.sessionId, s.expected)).toBeUndefined()
  expect(qualify(s, s.harness.workspaceId, s.sessionId)).toBe(moved.value.binding)
})

it('keeps the origin adapter on the same explicit read, still origin-only', async () => {
  const s = await scene('p1-origin')
  const workspaceId = s.team['ledger']!.getMember(s.memberId)!.workspaceId
  expect(workspaceId).toBe(s.harness.workspaceId)
  expect(origin(s, s.sessionId, s.expected)).toBe(s.expected)
  expect(origin(s, s.sessionId, s.expected)).toBe(qualify(s, workspaceId, s.sessionId, s.expected))
  expect(origin(s, SessionId('session:other'), s.expected)).toBeUndefined()
  const moved = await s.team['ledger']!.replaceExecutionBinding({ requestId: requestId('p1-origin-bump'),
    actor: agentTeamHostActor(), memberId: s.memberId, workspaceId: workspaceId,
    expectedSessionId: s.expected.currentSessionId, expectedGeneration: s.expected.generation,
    sessionId: s.expected.currentSessionId })
  expect(moved.committed).toBe(true)
  expect(origin(s, s.sessionId, s.expected)).toBeUndefined()
  expect(origin(s, s.sessionId)).toBe(moved.value.binding)
})

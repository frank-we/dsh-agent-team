import { describe, expect, it } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { currentWorkspaceBindingFor, type WorkspaceBindingQualificationFacts } from '../src/workspace-execution-qualification.ts'
import type { AgentTeamMemberId, AgentTeamWorkspaceExecutionBinding } from '../src/types.ts'

const memberId = 'member:p1' as AgentTeamMemberId
const otherMemberId = 'member:p1-other' as AgentTeamMemberId
const workspaceId = WorkspaceId('workspace:p1')
const otherWorkspaceId = WorkspaceId('workspace:p1-other')
const sessionId = SessionId('session:p1')
const otherSessionId = SessionId('session:p1-other')

const binding = (overrides: Partial<AgentTeamWorkspaceExecutionBinding> = {}): AgentTeamWorkspaceExecutionBinding =>
  Object.freeze({ memberId, workspaceId, currentSessionId: sessionId, generation: 4, state: 'active' as const, ...overrides })

const facts = (overrides: Partial<WorkspaceBindingQualificationFacts> = {}): WorkspaceBindingQualificationFacts => ({
  memberId, workspaceId, actualSessionId: sessionId, enabled: true, binding: binding(), ...overrides,
})

describe('currentWorkspaceBindingFor qualifies one explicit Workspace key', () => {
  it('returns the exact held Binding, not a copy of it', () => {
    const held = binding()
    expect(currentWorkspaceBindingFor(facts({ binding: held }))).toBe(held)
  })

  it('rejects another Member while the same facts under the right Member qualify', () => {
    const held = binding()
    expect(currentWorkspaceBindingFor(facts({ binding: held }))).toBe(held)
    expect(currentWorkspaceBindingFor(facts({ binding: held, memberId: otherMemberId }))).toBeUndefined()
  })

  it('rejects another Workspace while the same facts under the right Workspace qualify', () => {
    const held = binding()
    expect(currentWorkspaceBindingFor(facts({ binding: held }))).toBe(held)
    expect(currentWorkspaceBindingFor(facts({ binding: held, workspaceId: otherWorkspaceId }))).toBeUndefined()
  })

  it('rejects a Session the Binding does not name', () => {
    const held = binding()
    expect(currentWorkspaceBindingFor(facts({ binding: held }))).toBe(held)
    expect(currentWorkspaceBindingFor(facts({ binding: held, actualSessionId: otherSessionId }))).toBeUndefined()
  })

  it('rejects an absent Binding', () => {
    expect(currentWorkspaceBindingFor(facts())).toBeDefined()
    expect(currentWorkspaceBindingFor(facts({ binding: undefined }))).toBeUndefined()
  })

  it('rejects a suspended or retired Binding', () => {
    const suspended = binding({ state: 'suspended' })
    const retired = binding({ state: 'retired' })
    expect(currentWorkspaceBindingFor(facts({ binding: binding() }))).toBeDefined()
    expect(currentWorkspaceBindingFor(facts({ binding: suspended }))).toBeUndefined()
    expect(currentWorkspaceBindingFor(facts({ binding: retired }))).toBeUndefined()
  })

  it('rejects a disabled Member that still holds a qualifying Binding', () => {
    const held = binding()
    expect(currentWorkspaceBindingFor(facts({ binding: held }))).toBe(held)
    expect(currentWorkspaceBindingFor(facts({ binding: held, enabled: false }))).toBeUndefined()
  })

  it('fences the whole expected Binding, so an older generation stops qualifying', () => {
    const held = binding({ generation: 5 })
    const older = binding({ generation: 4 })
    const equal = binding({ generation: 5 })
    expect(currentWorkspaceBindingFor(facts({ binding: held, expectedBinding: held }))).toBe(held)
    expect(currentWorkspaceBindingFor(facts({ binding: held, expectedBinding: equal }))).toBe(held)
    expect(currentWorkspaceBindingFor(facts({ binding: held, expectedBinding: older }))).toBeUndefined()
  })

  it('qualifies the current Binding when the caller captured no expectation', () => {
    const held = binding({ generation: 9 })
    expect(currentWorkspaceBindingFor(facts({ binding: held }))).toBe(held)
  })
})

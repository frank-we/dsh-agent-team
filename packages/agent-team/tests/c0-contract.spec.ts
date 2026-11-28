import { describe, expect, it } from 'vitest'
import type { AgentTeamWorkspaceExecutionBinding } from '../src/types/binding.ts'
import type { AgentTeamMemoryCommitRequest } from '../src/types/memory.ts'
import type { AgentTeamAttempt } from '../src/types/task-context.ts'
import type {
  AgentTeamAgentProfileConfig, AgentTeamProfileId, AgentTeamProfileRevision, AgentTeamProfileRevisionId,
} from '../src/types/profile.ts'

/** The stored shape, in the three-state vocabulary: nothing is a boolean any more. */
const storedConfig: AgentTeamAgentProfileConfig = {
  persona: 'x', preset: 'team-member',
  model: { kind: 'pinned', provider: 'p', model: 'm' },
  skills: { kind: 'limited', allow: [] }, tools: { kind: 'limited', allow: [] },
  permissions: {
    shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' },
  },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
}

describe('C0 contract freeze: compile-negative fixtures', () => {
  it('rejects old sessionId as a Binding identity', () => {
    // @ts-expect-error - Binding must have workspaceId + memberId + sessionId, not bare sessionId
    const bad: AgentTeamWorkspaceExecutionBinding = { sessionId: 'session:old' as never }
    expect(bad).toBeDefined()
  })

  it('rejects mutable ProfileRevision', () => {
    const rev: AgentTeamProfileRevision = {
      revisionId: 'profile-revision:r' as AgentTeamProfileRevisionId,
      profileId: 'profile:p' as AgentTeamProfileId,
      version: 1, name: 'n', createdAt: '2026-11-18T00:00:00.000Z', createdBy: 'human',
      origin: { kind: 'authored' }, config: storedConfig,
    }
    // @ts-expect-error - revisionId is readonly
    rev.revisionId = 'changed'
  })

  it('accepts the explicit read-version Memory shape', () => {
    const request: AgentTeamMemoryCommitRequest = { memberId: 'm' as never, workspaceId: 'w' as never,
      filePath: 'notes/topic.md', baseRevision: { kind: 'absent' }, content: 'x' }
    expect(request.baseRevision.kind).toBe('absent')
  })

  it('rejects a bare string baseRevision', () => {
    // @ts-expect-error - baseRevision is the explicit present/absent read version, not a bare string
    const bad: AgentTeamMemoryCommitRequest = { memberId: 'm' as never, workspaceId: 'w' as never, filePath: 'x', baseRevision: 'v1', content: 'y' }
    expect(bad).toBeDefined()
  })

  it('rejects MemoryCommitRequest without baseRevision', () => {
    // @ts-expect-error - baseRevision is required
    const bad: AgentTeamMemoryCommitRequest = { memberId: 'm' as never, workspaceId: 'w' as never, filePath: 'x', content: 'y' }
    expect(bad).toBeDefined()
  })

  it('rejects Attempt without checkpointId', () => {
    // @ts-expect-error - checkpointId is required
    const bad: AgentTeamAttempt = { attemptId: 'a', profileRevisionId: 'p', memberId: 'm' as never, status: 'running' }
    expect(bad).toBeDefined()
  })

  it('rejects non-JSON-safe AgentProfileConfig', () => {
    // @ts-expect-error - a function is not assignable to the string persona field
    const bad: AgentTeamAgentProfileConfig = { ...storedConfig, persona: () => {} }
    expect(bad).toBeDefined()
  })

  it('rejects a boolean policy value under the three-state vocabulary', () => {
    // @ts-expect-error - policy axes are `unset` or `set`, never a bare boolean
    const bad: AgentTeamAgentProfileConfig['permissions']['shell'] = false
    expect(bad).toBeDefined()
  })
})

import { describe, expect, it } from 'vitest'
import type { AgentTeamWorkspaceExecutionBinding } from '../src/types/binding.ts'
import type { AgentTeamMemoryCommitRequest } from '../src/types/memory.ts'
import type { AgentTeamAttempt } from '../src/types/task-context.ts'
import type { AgentTeamProfileConfig, AgentTeamProfileRevision } from '../src/types/profile.ts'

describe('C0 contract freeze: compile-negative fixtures', () => {
  it('rejects old sessionId as a Binding identity', () => {
    // @ts-expect-error - Binding must have workspaceId + memberId + sessionId, not bare sessionId
    const bad: AgentTeamWorkspaceExecutionBinding = { sessionId: 'session:old' as never }
    expect(bad).toBeDefined()
  })

  it('rejects mutable ProfileRevision', () => {
    const rev: AgentTeamProfileRevision = {
      revisionId: 'r', profileId: 'p', version: 1, createdAt: '2026-11-18T00:00:00.000Z', createdBy: 'human',
      config: {
        persona: 'x', preset: 'team-member', model: { provider: 'p', model: 'm' }, skills: [], tools: [],
        permissions: { shell: false, fileWrite: false, network: false },
        concurrency: { maxParallelAttempts: 1 },
        budget: { maxTokensPerAttempt: 1, maxAttemptsPerTask: 1 },
        memoryPolicy: { autoPublish: false, requireConfirmation: true },
      },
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

  it('rejects non-JSON-safe ProfileConfig', () => {
    // @ts-expect-error - a function is not assignable to the string persona field
    const bad: AgentTeamProfileConfig = { persona: () => {}, preset: 'p', model: { provider: 'x', model: 'y' }, skills: [], tools: [], permissions: { shell: false, fileWrite: false, network: false }, concurrency: { maxParallelAttempts: 1 }, budget: { maxTokensPerAttempt: 100, maxAttemptsPerTask: 1 }, memoryPolicy: { autoPublish: false, requireConfirmation: true } }
    expect(bad).toBeDefined()
  })
})

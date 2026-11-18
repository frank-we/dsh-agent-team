import { describe, expect, it } from 'vitest'
import { synthesizeProfile } from '../src/profile/profile-synthesis.ts'
import type { AgentTeamLegacyProfileFacts } from '../src/profile/profile-synthesis.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import type { AgentTeamProfileConfig } from '../src/types/profile.ts'

const memberId = 'member:c0-3' as AgentTeamMemberId

const member: AgentTeamLegacyProfileFacts = {
  memberId,
  presetId: 'team-member',
  model: { provider: 'mock', model: 'pinned', reasoningEffort: 'high' },
  capabilities: { skills: { allow: ['code-review'] }, tools: { allow: ['bash', 'read'] } },
}

describe('profile config contract', () => {
  it('keeps model optional so a config may omit it', () => {
    const config: AgentTeamProfileConfig = {
      persona: '', preset: 'team-member', skills: [], tools: [],
      permissions: { shell: false, fileWrite: false, network: false },
      concurrency: { maxParallelAttempts: 1 },
      budget: { maxTokensPerAttempt: 0, maxAttemptsPerTask: 1 },
      memoryPolicy: { autoPublish: false, requireConfirmation: true },
    }
    expect(config.model).toBeUndefined()
  })
})

describe('profile synthesis', () => {
  it('synthesizes a ProfileRevision from a legacy Member', () => {
    const revision = synthesizeProfile(member)
    expect(revision).toMatchObject({
      createdBy: 'human', version: 1,
      config: {
        preset: 'team-member',
        model: { provider: 'mock', model: 'pinned', reasoningEffort: 'high' },
        skills: ['code-review'], tools: ['bash', 'read'],
      },
    })
  })

  it('preserves every old config field', () => {
    const revision = synthesizeProfile(member)
    expect(revision.config.preset).toBe(member.presetId)
    expect(revision.config.model).toEqual(member.model)
    expect(revision.config.skills).toEqual(member.capabilities?.skills?.allow)
    expect(revision.config.tools).toEqual(member.capabilities?.tools?.allow)
  })

  it('writes nothing back to the source Member', () => {
    const before = structuredClone(member)
    synthesizeProfile(member)
    expect(member).toEqual(before)
  })

  it('is deterministic for the same input', () => {
    expect(synthesizeProfile(member).revisionId).toBe(synthesizeProfile(member).revisionId)
  })

  it('keeps absent fields absent instead of defaulting them', () => {
    const rev3 = synthesizeProfile({ memberId, presetId: 'team-member' })
    expect(rev3.config.model).toBeUndefined()
    expect(rev3.config.skills).toEqual([])
    expect(rev3.config.tools).toEqual([])
  })

  it('leaves the legacy capabilities and preset untouched', () => {
    const before = structuredClone(member)
    synthesizeProfile(member)
    expect(member.capabilities).toEqual(before.capabilities)
    expect(member.presetId).toBe(before.presetId)
  })
})

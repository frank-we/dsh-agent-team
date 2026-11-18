import { describe, expect, it } from 'vitest'
import { synthesizeProfile } from '../src/profile/profile-synthesis.ts'
import type { AgentTeamLegacyProfileFacts } from '../src/profile/profile-synthesis.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import type { AgentTeamProfileConfig } from '../src/types/profile.ts'

const memberId = 'member:c0-3' as AgentTeamMemberId

const member: AgentTeamLegacyProfileFacts = {
  memberId,
  presetId: 'preset-from-legacy-member',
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
        preset: 'preset-from-legacy-member',
        model: { provider: 'mock', model: 'pinned', reasoningEffort: 'high' },
        skills: ['code-review'], tools: ['bash', 'read'],
      },
    })
  })

  it('uses the input preset, not a hardcoded one', () => {
    const other = { ...member, presetId: 'preset-from-another-member' }
    expect(synthesizeProfile(other).config.preset).toBe('preset-from-another-member')
  })

  it('preserves preset and copies source values', () => {
    const revision = synthesizeProfile(member)
    expect(revision.config.preset).toBe(member.presetId)
    expect(revision.config.model).toEqual(member.model)
    expect(revision.config.skills).toEqual(member.capabilities?.skills?.allow)
    expect(revision.config.tools).toEqual(member.capabilities?.tools?.allow)
  })

  it('copies instead of aliasing the source arrays and model', () => {
    const skills = member.capabilities!.skills!.allow as string[]
    const tools = member.capabilities!.tools!.allow as string[]
    const model = member.model!
    const revision = synthesizeProfile(member)
    expect(revision.config.skills).not.toBe(skills)
    expect(revision.config.tools).not.toBe(tools)
    expect(revision.config.model).not.toBe(model)
    expect(Object.isFrozen(skills)).toBe(false)
    expect(Object.isFrozen(tools)).toBe(false)
  })

  it('writes nothing back to the source Member', () => {
    const before = structuredClone(member)
    synthesizeProfile(member)
    expect(member).toEqual(before)
  })

  it('is deterministic for the same input', () => {
    const first = synthesizeProfile(member)
    const second = synthesizeProfile(member)
    expect(first.revisionId).toBe(second.revisionId)
    // The revision carries no wall clock: a `new Date()` here would not be the epoch.
    expect(first.createdAt).toBe('1970-01-01T00:00:00.000Z')
    expect(first).toEqual(second)
  })

  it('keeps absent fields absent instead of defaulting them', () => {
    const rev3 = synthesizeProfile({ memberId, presetId: 'team-member' })
    expect(rev3.config.model).toBeUndefined()
    expect(rev3.config.skills).toEqual([])
    expect(rev3.config.tools).toEqual([])
  })
})

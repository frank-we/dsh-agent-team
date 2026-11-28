import { describe, expect, it } from 'vitest'
import { synthesizeProfile } from '../src/profile/profile-synthesis.ts'
import type { AgentTeamLegacyProfileFacts } from '../src/profile/profile-synthesis.ts'
import type { AgentTeamMemberId } from '../src/types/entities.ts'
import type { AgentTeamAgentProfileConfigInput } from '../src/types/profile.ts'

const memberId = 'member:c0-3' as AgentTeamMemberId

const member: AgentTeamLegacyProfileFacts = {
  memberId,
  presetId: 'preset-from-legacy-member',
  model: { provider: 'mock', model: 'pinned', reasoningEffort: 'high' },
  capabilities: { skills: { allow: ['code-review'] }, tools: { allow: ['bash', 'read'] } },
}

describe('profile config contract', () => {
  // 76 §3 voids the old claim that the STORED config may omit `model`: the stored shape is fully
  // determined. Omission belongs to the Input side, which is what a Human submits.
  it('keeps model optional on the submitted Input, not on the stored config', () => {
    const input: AgentTeamAgentProfileConfigInput = {
      persona: '', preset: 'team-member',
      permissions: {
        shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' },
      },
      delegation: { kind: 'unset' },
      concurrency: { maxParallelAttempts: { kind: 'unset' } },
      budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
      memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
    }
    expect(input.model).toBeUndefined()
    expect(input.skills).toBeUndefined()
    expect(input.tools).toBeUndefined()
  })
})

describe('profile synthesis', () => {
  it('synthesizes a ProfileRevision from a legacy Member', () => {
    const revision = synthesizeProfile(member)
    expect(revision).toMatchObject({
      createdBy: 'human', version: 1,
      config: {
        preset: 'preset-from-legacy-member',
        model: { kind: 'pinned', provider: 'mock', model: 'pinned', reasoningEffort: 'high' },
        skills: { kind: 'limited', allow: ['code-review'] },
        tools: { kind: 'limited', allow: ['bash', 'read'] },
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
    expect(revision.config.model).toEqual({ kind: 'pinned', ...member.model })
    expect(revision.config.skills).toEqual({ kind: 'limited', allow: member.capabilities?.skills?.allow })
    expect(revision.config.tools).toEqual({ kind: 'limited', allow: member.capabilities?.tools?.allow })
  })

  it('copies instead of aliasing the source arrays and model', () => {
    const skills = member.capabilities!.skills!.allow as string[]
    const tools = member.capabilities!.tools!.allow as string[]
    const model = member.model!
    const revision = synthesizeProfile(member)
    expect(revision.config.skills.kind === 'limited' && revision.config.skills.allow).not.toBe(skills)
    expect(revision.config.tools.kind === 'limited' && revision.config.tools.allow).not.toBe(tools)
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

  // 76 §3 voids "absent fields stay absent": the stored config is fully determined and has no
  // absent form. What replaces it is the projection's own invariant — a legacy Member declared no
  // policy at all, so every policy axis projects as `unset`, never as `false`/`0` ("forbade it").
  it('projects every policy axis as unset, and an omitted model as inherit-host-default', () => {
    const rev3 = synthesizeProfile({ memberId, presetId: 'team-member' })
    expect(rev3.config.model).toEqual({ kind: 'inherit-host-default' })
    expect(rev3.config.skills).toEqual({ kind: 'limited', allow: [] })
    expect(rev3.config.tools).toEqual({ kind: 'limited', allow: [] })
    expect(rev3.config.permissions).toEqual({
      shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' },
    })
    expect(rev3.config.delegation).toEqual({ kind: 'unset' })
    expect(rev3.config.memoryPolicy).toEqual({
      autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' },
    })
    // The legacy id is a derived read value and is recorded as the adoption's origin, not reused.
    expect(rev3.origin.kind).toBe('adopted-legacy')
  })
})

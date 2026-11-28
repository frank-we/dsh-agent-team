import { describe, expect, it } from 'vitest'
import { applyDiff, isJsonSafe, normalizeConfig, AgentTeamProfileConfigError } from '../src/profile/agent-profile-config.ts'
import type { AgentTeamAgentProfileConfig, AgentTeamAgentProfileConfigInput } from '../src/types/profile.ts'

const unset = { kind: 'unset' } as const

const input = (over: Partial<AgentTeamAgentProfileConfigInput> = {}): AgentTeamAgentProfileConfigInput => ({
  persona: '', preset: 'team-member',
  permissions: { shell: unset, fileWrite: unset, network: unset },
  delegation: unset,
  concurrency: { maxParallelAttempts: unset },
  budget: { maxTokensPerAttempt: unset, maxAttemptsPerTask: unset },
  memoryPolicy: { autoPublish: unset, requireConfirmation: unset },
  ...over,
})

const stored = (over: Partial<AgentTeamAgentProfileConfigInput> = {}): AgentTeamAgentProfileConfig =>
  normalizeConfig(input(over))

describe('config normalization', () => {
  it('keeps unset unset and never turns it into granted or revoked', () => {
    const config = normalizeConfig(input())
    expect(config.permissions.shell).toEqual({ kind: 'unset' })
    expect(config.delegation).toEqual({ kind: 'unset' })
    expect(config.memoryPolicy.autoPublish).toEqual({ kind: 'unset' })
    expect(config.permissions.shell).not.toEqual({ kind: 'set', value: 'revoked' })
  })

  it('treats an allow-list as a set, not a sequence', () => {
    const first = normalizeConfig(input({ skills: ['b', 'a', 'a'] }))
    const second = normalizeConfig(input({ skills: ['a', 'b'] }))
    expect(first.skills).toEqual({ kind: 'limited', allow: ['a', 'b'] })
    expect(second.skills).toEqual(first.skills)
  })

  it('reads an omitted allow-list as unrestricted and an explicit empty one as limited', () => {
    expect(normalizeConfig(input()).tools).toEqual({ kind: 'unrestricted' })
    expect(normalizeConfig(input({ tools: [] })).tools).toEqual({ kind: 'limited', allow: [] })
  })

  it('reads an omitted model as inherit-host-default and a given one as pinned', () => {
    expect(normalizeConfig(input()).model).toEqual({ kind: 'inherit-host-default' })
    expect(normalizeConfig(input({ model: { provider: 'p', model: 'm' } })).model)
      .toEqual({ kind: 'pinned', provider: 'p', model: 'm' })
  })

  it('refuses a policy axis that is neither unset nor set', () => {
    expect(() => normalizeConfig(input({ permissions: { shell: { kind: 'maybe' } as never, fileWrite: unset, network: unset } })))
      .toThrow(AgentTeamProfileConfigError)
    expect(() => normalizeConfig(input({ permissions: { shell: false as never, fileWrite: unset, network: unset } })))
      .toThrow(AgentTeamProfileConfigError)
  })
})

describe('diff application', () => {
  it('inherits a whole axis rather than half-merging inside one', () => {
    const source = stored({ permissions: { shell: { kind: 'set', value: 'granted' }, fileWrite: unset, network: unset } })
    const applied = applyDiff(source, { permissions: { fileWrite: { kind: 'set', value: 'revoked' } } })
    expect(applied.permissions.shell).toEqual({ kind: 'set', value: 'granted' })
    expect(applied.permissions.fileWrite).toEqual({ kind: 'set', value: 'revoked' })
    expect(applied.permissions.network).toEqual({ kind: 'unset' })
  })

  it('keeps the source value for every axis the diff does not name', () => {
    const source = stored({ persona: 'kept', preset: 'team-member' })
    const applied = applyDiff(source, {})
    expect(applied).toEqual(source)
  })

  it('replaces the named axis outright instead of merging its members', () => {
    const source = stored({ skills: ['a', 'b'] })
    const applied = applyDiff(source, { skills: { kind: 'limited', allow: ['c'] } })
    expect(applied.skills).toEqual({ kind: 'limited', allow: ['c'] })
  })
})

describe('JSON safety', () => {
  it('accepts a legal JSON config', () => {
    expect(isJsonSafe({ persona: '', preset: 'team-member', nested: [1, 'a', null, true] })).toBe(true)
    expect(isJsonSafe({})).toBe(true)
    expect(isJsonSafe([])).toBe(true)
  })

  it('rejects a function member that a round trip would silently drop', () => {
    expect(isJsonSafe({ x: () => 1 })).toBe(false)
  })

  it('rejects an undefined member that a round trip would silently drop', () => {
    expect(isJsonSafe({ x: undefined })).toBe(false)
    expect(isJsonSafe(undefined)).toBe(false)
  })

  it('rejects a non-finite number that a round trip would turn into null', () => {
    expect(isJsonSafe({ x: Number.POSITIVE_INFINITY })).toBe(false)
    expect(isJsonSafe({ x: Number.NaN })).toBe(false)
  })

  it('rejects a member that survives serialization with a different value', () => {
    expect(isJsonSafe({ x: 1n })).toBe(false)
    expect(isJsonSafe({ x: new Map([['a', 1]]) })).toBe(false)
  })
})

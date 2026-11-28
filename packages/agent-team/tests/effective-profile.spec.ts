/**
 * The resolver's six contract cells from 79 §8.3, plus the two rejection words §8.2 pins but the skeleton
 * leaves unexercised, and the set-semantics rule that keeps a replayed submission from becoming a new revision.
 *
 * Every cell drives the real resolver over a frozen revision: the rules here are pure, so a stand-in would
 * agree with a wrong implementation on exactly the cases these cells exist to catch.
 */
import { describe, expect, it } from 'vitest'
import type { AgentTeamAgentProfileConfig } from '../src/types/effective-profile.ts'
import { resolveEffectiveProfile } from '../src/profile/effective-profile.ts'

const base: AgentTeamAgentProfileConfig = {
  persona: '',
  preset: 'team-member',
  model: { kind: 'inherit-host-default' },
  skills: { kind: 'limited', allow: ['a', 'b'] },
  tools: { kind: 'limited', allow: ['t1', 't2'] },
  permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
}

const revisionOf = (config: AgentTeamAgentProfileConfig, revisionId = 'rev:base') => ({ revisionId, config })

describe('effective profile resolver', () => {
  it('narrows twice without widening', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { task: { tools: { allow: ['t1'] } }, host: { skills: { allow: ['a'] } } },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.tools).toStrictEqual({ kind: 'limited', allow: ['t1'] })
    expect(out.config.skills).toStrictEqual({ kind: 'limited', allow: ['a'] })
    expect(out.narrowing.map(entry => entry.by)).toEqual(['task', 'host'])
  })

  it('reads a policy layer by its own shape: a stray kind never widens and an absent allow never narrows', () => {
    const stray = resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { task: { tools: { kind: 'bogus', allow: ['t1'] } }, host: {} } as never,
    })
    expect(stray.kind).toBe('resolved')
    if (stray.kind !== 'resolved') return
    expect(stray.config.tools).toStrictEqual({ kind: 'limited', allow: ['t1'] })

    const absent = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'unrestricted' } }),
      policies: { task: { tools: { kind: 'unrestricted' } }, host: {} } as never,
    })
    expect(absent.kind).toBe('resolved')
    if (absent.kind !== 'resolved') return
    expect(absent.config.tools).toStrictEqual({ kind: 'unrestricted' })
  })

  it('keeps unset unset and never turns it into granted or revoked', () => {
    const out = resolveEffectiveProfile({ revision: revisionOf(base), policies: { host: {} } })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.permissions.shell).toStrictEqual({ kind: 'unset' })
  })

  it('revokes an axis when any layer revokes it', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { project: { permissions: { shell: 'revoked' } }, host: {} },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.permissions.shell).toStrictEqual({ kind: 'set', value: 'revoked' })
  })

  it('rejects an unsourced widening (not reachable through the type face: boundary defence for untyped input)', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { host: { permissions: { shell: 'granted' } } as never },
    })).toStrictEqual({ kind: 'rejected', reason: 'unsourced-widening' })
  })

  it('rejects a layer that both grants and revokes the same axis as a policy conflict', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { task: { permissions: { shell: ['granted', 'revoked'] } } as never, host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'policy-conflict' })
  })

  it('rejects a malformed layer instead of reading it as an absent one', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { host: { tools: { allow: 't1' } } as never },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('refuses to resolve when the mandatory host layer is absent (not reachable through the type face: boundary defence)', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: {} as never,
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('refuses a revision that carries no identity instead of returning an anonymous snapshot', () => {
    expect(resolveEffectiveProfile({
      revision: { revisionId: '', config: base },
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('records which layer revoked a permission axis', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { project: { permissions: { shell: 'revoked' } }, host: {} },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.narrowing.filter(entry => entry.field === 'permissions.shell'))
      .toStrictEqual([{ field: 'permissions.shell', by: 'project', detail: 'revoked' }])
  })

  it('never lets a layer widen an empty allow-list', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'limited', allow: [] } }),
      policies: {
        task: { tools: { allow: ['t1'] } },
        project: { tools: { allow: ['t1'] } },
        host: { tools: { allow: ['t1'] } },
      },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.tools).toStrictEqual({ kind: 'limited', allow: [] })
  })

  it('keeps every permission axis unset, not just shell', () => {
    const out = resolveEffectiveProfile({ revision: revisionOf(base), policies: { host: {} } })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.permissions).toStrictEqual({
      shell: { kind: 'unset' },
      fileWrite: { kind: 'unset' },
      network: { kind: 'unset' },
    })
  })

  it('keeps an unrestricted allow-list unrestricted when no layer narrows it', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'unrestricted' }, skills: { kind: 'unrestricted' } }),
      policies: { host: {} },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.tools).toStrictEqual({ kind: 'unrestricted' })
    expect(out.config.skills).toStrictEqual({ kind: 'unrestricted' })
  })

  it('freezes the output and is idempotent', () => {
    const input = { revision: revisionOf(base), policies: { host: {} } }
    const a = resolveEffectiveProfile(input)
    const b = resolveEffectiveProfile(input)
    expect(a).toStrictEqual(b)
    expect(Object.isFrozen(a)).toBe(true)
    if (a.kind !== 'resolved') return
    expect(Object.isFrozen(a.config)).toBe(true)
    expect(Object.isFrozen(a.config.permissions)).toBe(true)
    expect(() => { (a.config as { persona: string }).persona = 'mutated' }).toThrow()
  })

  it('copies every field it did not narrow, and never freezes the caller object', () => {
    const revision = revisionOf(base)
    const out = resolveEffectiveProfile({ revision, policies: { host: {} } })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.model).not.toBe(revision.config.model)
    expect(Object.isFrozen(revision.config)).toBe(false)
    expect(() => { (revision.config as { persona: string }).persona = 'caller edit' }).not.toThrow()
    expect(out.config.persona).toBe('')
  })

  it('reads a bare granted inside any container as an unsourced widening', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { host: { permissions: { shell: ['granted'] } } as never },
    })).toStrictEqual({ kind: 'rejected', reason: 'unsourced-widening' })
  })

  it('normalizes an allow-list that no layer narrowed', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'limited', allow: ['t2', 't1', 't1'] } }),
      policies: { host: {} },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.tools).toStrictEqual({ kind: 'limited', allow: ['t1', 't2'] })
  })

  it('reads a granted marker inside an object container by the same priority as an array', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { host: { permissions: { shell: { granted: true } } } as never },
    })).toStrictEqual({ kind: 'rejected', reason: 'unsourced-widening' })
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { host: { permissions: { shell: { granted: true, revoked: true } } } as never },
    })).toStrictEqual({ kind: 'rejected', reason: 'policy-conflict' })
  })

  it('reads a revoked marker inside a container as a real revocation, never as junk', () => {
    for (const value of [{ revoked: true }, ['revoked']]) {
      const out = resolveEffectiveProfile({
        revision: revisionOf(base),
        policies: { project: { permissions: { shell: value } }, host: {} } as never,
      })
      expect(out.kind, `container ${JSON.stringify(value)}`).toBe('resolved')
      if (out.kind !== 'resolved') return
      expect(out.config.permissions.shell).toStrictEqual({ kind: 'set', value: 'revoked' })
      expect(out.narrowing.filter(entry => entry.field === 'permissions.shell'))
        .toStrictEqual([{ field: 'permissions.shell', by: 'project', detail: 'revoked' }])
    }
  })

  it('rejects a policy layer that is not a record instead of throwing or skipping it', () => {
    for (const layer of [null, 'nope', 7, ['task']]) {
      expect(resolveEffectiveProfile({
        revision: revisionOf(base),
        policies: { task: layer, host: {} } as never,
      }), `layer ${JSON.stringify(layer)}`).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
    }
  })

  it('rejects a config that is missing a group the resolver reads', () => {
    const { tools: _tools, ...withoutTools } = base
    expect(resolveEffectiveProfile({
      revision: { revisionId: 'rev:no-tools', config: withoutTools as never },
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })

    const { permissions: _permissions, ...withoutPermissions } = base
    expect(resolveEffectiveProfile({
      revision: { revisionId: 'rev:no-permissions', config: withoutPermissions as never },
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('rejects a permissions group that does not carry all three axes', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf({ ...base, permissions: { shell: { kind: 'unset' } } as never }),
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('rejects a permission value whose kind is set but carries no value', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf({ ...base, permissions: { ...base.permissions, shell: { kind: 'set' } } as never }),
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('rejects a permission value outside the two words the axis understands, and keeps a declared grant', () => {
    for (const value of ['banana', 1, null]) {
      expect(resolveEffectiveProfile({
        revision: revisionOf({ ...base, permissions: { ...base.permissions, shell: { kind: 'set', value } } as never }),
        policies: { host: {} },
      }), `value ${JSON.stringify(value)}`).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
    }

    const granted = resolveEffectiveProfile({
      revision: revisionOf({ ...base, permissions: { ...base.permissions, shell: { kind: 'set', value: 'granted' } } }),
      policies: { host: {} },
    })
    expect(granted.kind).toBe('resolved')
    if (granted.kind !== 'resolved') return
    expect(granted.config.permissions.shell).toStrictEqual({ kind: 'set', value: 'granted' })
  })

  it('rejects a policy layer whose allow carries a member that is not a name', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf(base),
      policies: { task: { tools: { allow: ['t1', 5] } }, host: {} } as never,
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('rejects a permission value whose kind is unset but still carries a value', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf({
        ...base,
        permissions: { ...base.permissions, shell: { kind: 'unset', value: 'revoked' } } as never,
      }),
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('rejects an allow-list whose kind is not one the resolver can read', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'bogus', allow: ['t1'] } as never }),
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('rejects an allow-list carrying a member that is not a name', () => {
    expect(resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'limited', allow: ['t1', 5] } as never }),
      policies: { host: {} },
    })).toStrictEqual({ kind: 'rejected', reason: 'invalid-config' })
  })

  it('does not let a later edit change an earlier snapshot', () => {
    const r1 = revisionOf(base)
    const first = resolveEffectiveProfile({ revision: r1, policies: { host: {} } })
    const r2 = revisionOf({ ...base, persona: 'changed' }, 'rev:second')
    const second = resolveEffectiveProfile({ revision: r2, policies: { host: {} } })
    expect(first).toStrictEqual(resolveEffectiveProfile({ revision: r1, policies: { host: {} } }))
    expect(second).not.toStrictEqual(first)
  })

  it('treats an allow-list as a set: same members in any order resolve identically', () => {
    const forward = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'limited', allow: ['t2', 't1'] } }),
      policies: { task: { tools: { allow: ['t1', 't2'] } }, host: {} },
    })
    const reverse = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'limited', allow: ['t1', 't2'] } }),
      policies: { task: { tools: { allow: ['t2', 't1'] } }, host: {} },
    })
    expect(forward).toStrictEqual(reverse)
    expect(forward.kind === 'resolved' && forward.config.tools).toStrictEqual({ kind: 'limited', allow: ['t1', 't2'] })
  })

  it('narrows to empty when a layer allows nothing, and keeps that apart from unrestricted', () => {
    const out = resolveEffectiveProfile({
      revision: revisionOf({ ...base, tools: { kind: 'unrestricted' } }),
      policies: { host: { tools: { allow: [] } } },
    })
    expect(out.kind).toBe('resolved')
    if (out.kind !== 'resolved') return
    expect(out.config.tools).toStrictEqual({ kind: 'limited', allow: [] })
  })
})

/**
 * Profile surface expression against the real copy table.
 *
 * The seam asserted here is the **selection**: which production key a Client-side view state resolves to, and
 * that the key is landed in both locales. The three display rules under test are the ones a Profile screen can
 * get wrong while every Host call still succeeds: a save read as an application, an axis nobody enforced read
 * as effective, and one address's green borrowed by another.
 *
 * The view states are the Client's own. They are not the Host's request or result types, which stay in the
 * generated Remote declaration and are not restated here.
 */
import { describe, expect, it } from 'vitest'
import {
  addressKey,
  axisKey,
  mayShowApplied,
  submissionKey,
  type ProfileAxisState,
  type ProfileSurfaceKey,
} from '../src/client/profile-surface.ts'
import { en, zh } from '../src/client/locales.ts'

const EVERY_KEY: readonly ProfileSurfaceKey[] = [
  'profileSavedNotApplied', 'profileUnchanged', 'profileConflict', 'profileRejected',
  'profileAxisApplied', 'profileAxisPending', 'profileAxisNotEnforced', 'profileAxisUnconfigured',
  'profileAxisFailed', 'profileAxisUnreported', 'profileThisAddress', 'profileOtherAddress',
]

const EVERY_AXIS: readonly ProfileAxisState[] = [
  { kind: 'applied' },
  { kind: 'pending', reason: 'requires-generation-replacement' },
  { kind: 'not-enforced' },
  { kind: 'unconfigured' },
  { kind: 'failed', code: 'preset-unavailable' },
]

describe('profile surface copy keys', () => {
  it('lands every key in both locales with its own copy', () => {
    for (const key of EVERY_KEY) {
      expect(zh[key].length, `zh ${key}`).toBeGreaterThan(0)
      expect(en[key].length, `en ${key}`).toBeGreaterThan(0)
      expect(zh[key], `zh ${key} not left as its key`).not.toBe(key)
      expect(en[key], `en ${key} not left as its key`).not.toBe(key)
    }
    expect(new Set(EVERY_KEY.map(key => zh[key])).size, 'zh copy is not shared between keys').toBe(EVERY_KEY.length)
  })

  it('never renders a save as an application', () => {
    expect(submissionKey({ kind: 'saved' })).toBe('profileSavedNotApplied')
    const applied = new Set<ProfileSurfaceKey>(['profileAxisApplied'])
    expect(applied.has(submissionKey({ kind: 'saved' }))).toBe(false)
    expect(submissionKey({ kind: 'unchanged' })).toBe('profileUnchanged')
    expect(submissionKey({ kind: 'conflict' })).toBe('profileConflict')
    expect(submissionKey({ kind: 'rejected', code: 'invalid-request' })).toBe('profileRejected')
  })

  it('gives every axis state its own word, including the one nobody enforced', () => {
    const keys = EVERY_AXIS.map(axis => axisKey(axis))
    expect(new Set(keys).size, 'each axis state selects a distinct key').toBe(EVERY_AXIS.length)
    expect(axisKey({ kind: 'not-enforced' })).toBe('profileAxisNotEnforced')
    expect(axisKey({ kind: 'not-enforced' })).not.toBe(axisKey({ kind: 'applied' }))
    expect(axisKey({ kind: 'unconfigured' })).not.toBe(axisKey({ kind: 'applied' }))
    expect(axisKey({ kind: 'failed', code: 'preset-unavailable' })).not.toBe(axisKey({ kind: 'applied' }))
  })

  it('renders an unreported axis as unreported rather than defaulting it', () => {
    expect(axisKey(undefined)).toBe('profileAxisUnreported')
    expect(axisKey(undefined)).not.toBe(axisKey({ kind: 'applied' }))
    expect(axisKey(undefined)).not.toBe(axisKey({ kind: 'unconfigured' }))
  })

  it('never lets one address describe another', () => {
    expect(addressKey('ws-a', 'ws-a')).toBe('profileThisAddress')
    expect(addressKey('ws-a', 'ws-b')).toBe('profileOtherAddress')

    const applied = [{ kind: 'applied' } as const]
    expect(mayShowApplied('ws-a', 'ws-a', applied)).toBe(true)
    expect(mayShowApplied('ws-a', 'ws-b', applied)).toBe(false)
    expect(mayShowApplied('ws-a', 'ws-a', [{ kind: 'pending', reason: 'x' }])).toBe(false)
    expect(mayShowApplied('ws-a', 'ws-a', [{ kind: 'not-enforced' }])).toBe(false)
    expect(mayShowApplied('ws-a', 'ws-a', [])).toBe(false)
  })
})

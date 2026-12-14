/**
 * Profile surface expression against the real copy table.
 *
 * The seam asserted here is the **selection**: which production key a Client-side view state resolves to, and
 * that the key is landed in both locales. The display rules under test are the ones a Profile screen can get
 * wrong while every Host call still succeeds: a save read as an application, an axis nobody enforced read as
 * effective, one address's green borrowed by another, and a field list read as a statement about the whole
 * Profile.
 *
 * The view states are the Client's own. They are not the Host's request or result types, which stay in the
 * generated Remote declaration and are not restated here.
 */
import { describe, expect, it } from 'vitest'
import {
  addressKey,
  applicationKey,
  applicationSummary,
  axisKey,
  personaNoteKey,
  recordNote,
  submissionKey,
  targetCompareKey,
  type ProfileApplicationState,
  type ProfileAxisState,
  type ProfileSurfaceKey,
} from '../src/client/profile-surface.ts'
import { en, zh } from '../src/client/locales.ts'

const EVERY_KEY: readonly ProfileSurfaceKey[] = [
  'profileSavedNotApplied', 'profileUnchanged', 'profileConflict', 'profileRejected',
  'profileAxisApplied', 'profileAxisPending', 'profileAxisNotEnforced', 'profileAxisUnconfigured',
  'profileAxisFailed', 'profileAxisUnreported', 'profileThisAddress', 'profileOtherAddress',
  'profileTargetApplied', 'profileTargetIncomplete', 'profileIncompleteNeutral',
  'profileTargetCompare', 'profileActualNoRecord', 'profilePersonaNotApplied',
  'profileActualApplied', 'profileActualPending', 'profileActualFailed',
  'profileFieldModel', 'profileFieldSkills', 'profileFieldTools', 'profileFieldPreset', 'profileFieldPersona',
  'profileFieldPermissions', 'profileFieldConcurrency', 'profileFieldBudget', 'profileFieldMemoryPolicy',
  'profileFieldDelegation',
]

const EVERY_AXIS: readonly ProfileAxisState[] = [
  { kind: 'applied' },
  { kind: 'pending', reason: 'requires-generation-replacement' },
  { kind: 'not-enforced' },
  { kind: 'unconfigured' },
  { kind: 'failed', code: 'preset-unavailable' },
]

const EVERY_APPLICATION: readonly ProfileApplicationState[] = [
  { kind: 'applied', revisionId: 'rev-4' },
  { kind: 'pending', revisionId: 'rev-4' },
  { kind: 'failed', revisionId: 'rev-4' },
]

const durable = { revisionId: 'rev-4', source: 'durable' } as const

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

  it('names each application record by its own version word', () => {
    const keys = EVERY_APPLICATION.map(application => applicationKey(application))
    expect(new Set(keys).size, 'each application kind selects a distinct label').toBe(EVERY_APPLICATION.length)
    expect(applicationKey({ kind: 'applied', revisionId: 'rev-4' })).toBe('profileActualApplied')
    expect(applicationKey({ kind: 'failed', revisionId: 'rev-4' })).not.toBe(applicationKey({ kind: 'applied', revisionId: 'rev-4' }))
  })

  it('reads the target sentence from the application record, not from the field list', () => {
    const applied: ProfileApplicationState = { kind: 'applied', revisionId: 'rev-4' }
    expect(applicationSummary(durable, applied, 0)).toBe('profileTargetApplied')
    // The fields of one record say nothing about the record: no count turns a failed one into the success sentence.
    for (const count of [0, 1, 3]) {
      expect(applicationSummary(durable, { kind: 'failed', revisionId: 'rev-4' }, count)).toBe('profileTargetIncomplete')
      expect(applicationSummary(durable, { kind: 'pending', revisionId: 'rev-4' }, count))
        .toBe(count === 0 ? undefined : 'profileTargetIncomplete')
    }
    // An applied record at an older revision is not this target, and claims neither sentence.
    expect(applicationSummary(durable, { kind: 'applied', revisionId: 'rev-old' }, 1)).toBeUndefined()
    // A synthesis reading saved nothing, so its incomplete state is never the saved sentence.
    const synthesised = { revisionId: 'rev-4', source: 'legacy-synthesis' } as const
    expect(applicationSummary(synthesised, { kind: 'failed', revisionId: 'rev-4' }, 1)).toBe('profileIncompleteNeutral')
    expect(applicationSummary(synthesised, { kind: 'pending', revisionId: 'rev-4' }, 1)).not.toBe('profileTargetIncomplete')
  })

  it('never lets one address describe another', () => {
    expect(addressKey('ws-a', 'ws-a')).toBe('profileThisAddress')
    expect(addressKey('ws-a', 'ws-b')).toBe('profileOtherAddress')
  })
})

describe('the two-version line, the no-record note and the persona note', () => {
  it('prints two versions only when both are readable and the record is not the target', () => {
    expect(targetCompareKey(durable, { kind: 'applied', revisionId: 'rev-4' }, 4, 3)).toBeUndefined()
    expect(targetCompareKey(durable, { kind: 'applied', revisionId: 'rev-old' }, 4, 2)).toBe('profileTargetCompare')
    expect(targetCompareKey(durable, { kind: 'pending', revisionId: 'rev-old' }, 4, 2)).toBe('profileTargetCompare')
    // A pending record may already name the target revision: that is not the target in effect, and two equal
    // numbers would read as a comparison that changed nothing.
    expect(targetCompareKey(durable, { kind: 'pending', revisionId: 'rev-4' }, 4, 4)).toBeUndefined()
    // A number nobody reported is not filled in: the line needs both sides or it says nothing.
    expect(targetCompareKey(durable, { kind: 'applied', revisionId: 'rev-old' }, undefined, 2)).toBeUndefined()
    expect(targetCompareKey(durable, { kind: 'applied', revisionId: 'rev-old' }, 4, undefined)).toBeUndefined()
  })

  it('calls a pending record with no reported field what it is: no applied record yet', () => {
    expect(recordNote({ kind: 'pending', revisionId: 'rev-4' }, 0)).toBe('profileActualNoRecord')
    // A pending record that did report fields is incomplete, not absent.
    expect(recordNote({ kind: 'pending', revisionId: 'rev-4' }, 1)).toBeUndefined()
    expect(recordNote({ kind: 'applied', revisionId: 'rev-4' }, 0)).toBeUndefined()
    expect(recordNote({ kind: 'failed', revisionId: 'rev-4' }, 0)).toBeUndefined()
  })

  it('names the persona only when that field is configured and nobody enforced it', () => {
    expect(personaNoteKey([{ label: 'profileFieldPersona', state: { kind: 'not-enforced' } }])).toBe('profilePersonaNotApplied')
    expect(personaNoteKey([{ label: 'profileFieldPersona', state: { kind: 'applied' } }])).toBeUndefined()
    expect(personaNoteKey([{ label: 'profileFieldModel', state: { kind: 'not-enforced' } }])).toBeUndefined()
    expect(personaNoteKey([])).toBeUndefined()
  })
})

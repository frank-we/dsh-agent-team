// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { AgentTeamProfileActual } from '@contexera/dsh-agent-team/types'
import { zh } from '../src/client/locales.ts'
import type { TeamConversationProps } from '../src/client/slots.ts'
import { ProfileSurfacePanel } from '../src/client/ProfileSurfacePanel.tsx'
import type { ProfileSubmissionState, ProfileTargetState } from '../src/client/profile-surface.ts'

const t = ((key: keyof typeof zh, vars?: Record<string, string | number>) => {
  const raw = String(zh[key])
  return vars === undefined ? raw : raw.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? ''))
}) as TeamConversationProps['t']

afterEach(cleanup)

const target: ProfileTargetState = { revisionId: 'rev-4', source: 'durable' }

/** One Host answer for this address; every case below varies exactly one fact of it. */
const actualOf = (overrides: Partial<AgentTeamProfileActual> = {}): AgentTeamProfileActual => ({
  key: { memberId: 'm-a' as never, workspaceId: 'ws-a' as never },
  desired: { revisionId: 'rev-4' as never, source: 'durable' },
  application: { kind: 'applied', revisionId: 'rev-4' as never },
  fields: [],
  ...overrides,
})

const renderPanel = (props: {
  workspaceId?: string
  desired?: ProfileTargetState
  actual?: AgentTeamProfileActual
  submission?: ProfileSubmissionState
  versionOf?: (revisionId: string) => number | undefined
}) => render(<ProfileSurfacePanel
  workspaceId={props.workspaceId ?? 'ws-a'}
  desired={props.desired ?? target}
  actual={props.actual ?? actualOf()}
  submission={props.submission}
  {...(props.versionOf === undefined ? {} : { versionOf: props.versionOf })}
  t={t}
/>)

describe('profile surface panel', () => {
  it('shows a saved submission as saved, never as applied', () => {
    const view = renderPanel({ submission: { kind: 'saved' } })
    expect(view.getByText(zh.profileSavedNotApplied)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
  })

  it('renders none of another address state', () => {
    const view = renderPanel({
      workspaceId: 'ws-a',
      actual: actualOf({
        key: { memberId: 'm-a' as never, workspaceId: 'ws-b' as never },
        fields: [{ field: 'model', state: 'applied' }],
      }),
    })
    expect(view.getByText(zh.profileOtherAddress)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
    expect(view.queryByText(zh.profileTargetApplied)).toBeNull()
    expect(view.container.querySelector('[data-profile-application]')).toBeNull()
    expect(view.container.querySelectorAll('li').length).toBe(0)
  })

  it('gives an unenforced field its own line and names the field', () => {
    const view = renderPanel({ actual: actualOf({ fields: [{ field: 'tools', state: 'not-enforced' }] }) })
    expect(view.getByText(zh.profileAxisNotEnforced)).toBeTruthy()
    expect(view.getByText(zh.profileFieldTools)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
  })

  it('says unreported when the address reported no field, rather than showing it as applied', () => {
    const view = renderPanel({ actual: actualOf({ fields: [] }) })
    expect(view.getByText(zh.profileAxisUnreported)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
  })

  it('states the applied record it was given, and the target sentence only when that record is the target', () => {
    const applied = renderPanel({})
    expect(applied.getByText(zh.profileTargetApplied)).toBeTruthy()
    // No revision list was handed in, so the line states the record and prints no id and no number.
    const appliedLine = applied.container.querySelector('[data-profile-application]')?.textContent ?? ''
    expect(appliedLine).toBe(zh.profileActualApplied)
    expect(appliedLine).not.toContain('rev-4')
    cleanup()
    const older = renderPanel({ actual: actualOf({ application: { kind: 'applied', revisionId: 'rev-old' as never } }) })
    expect(older.getByText(zh.profileActualApplied)).toBeTruthy()
    expect(older.queryByText(zh.profileTargetApplied)).toBeNull()
    expect(older.queryByText(zh.profileTargetIncomplete)).toBeNull()
    expect(older.container.querySelector('[data-profile-application]')?.textContent).toBe(zh.profileActualApplied)
  })

  it('names the record by its version only when the loaded list maps the revision it reports', () => {
    const mapped = renderPanel({ versionOf: revisionId => (revisionId === 'rev-4' ? 3 : undefined) })
    expect(mapped.container.querySelector('[data-profile-application]')?.textContent)
      .toBe(`${zh.profileActualApplied} · ${zh.profileOverviewVersion.replace('{version}', '3')}`)
    cleanup()
    const unmapped = renderPanel({ versionOf: () => undefined })
    expect(unmapped.container.querySelector('[data-profile-application]')?.textContent).toBe(zh.profileActualApplied)
  })

  it('prints the target and the record side by side when the record is an older version', () => {
    const versionOf = (revisionId: string) => ({ 'rev-4': 4, 'rev-old': 2 } as Record<string, number>)[revisionId]
    const view = renderPanel({
      versionOf,
      actual: actualOf({ application: { kind: 'applied', revisionId: 'rev-old' as never } }),
    })
    expect(view.container.querySelector('[data-profile-compare]')?.textContent)
      .toBe(zh.profileTargetCompare.replace('{target}', '4').replace('{actual}', '2'))
    // Positive control: at the target itself the line is gone, so the sentence is not simply always printed.
    cleanup()
    const atTarget = renderPanel({ versionOf })
    expect(atTarget.container.querySelector('[data-profile-compare]')).toBeNull()
  })

  it('says a pending record with no field is no applied record yet, not a blank', () => {
    const view = renderPanel({
      actual: actualOf({ application: { kind: 'pending', revisionId: 'rev-4' as never, reason: 'no-live-execution' }, fields: [] }),
    })
    expect(view.container.querySelector('[data-profile-record]')?.textContent).toBe(zh.profileActualNoRecord)
    // Positive control: a pending record that reported a field is incomplete, and must not borrow this sentence.
    cleanup()
    const reported = renderPanel({
      actual: actualOf({ application: { kind: 'pending', revisionId: 'rev-4' as never, reason: 'awaiting-retry' }, fields: [{ field: 'tools', state: 'pending' }] }),
    })
    expect(reported.container.querySelector('[data-profile-record]')).toBeNull()
  })

  it('states the persona as saved-but-not-switched only when its field is unenforced', () => {
    const view = renderPanel({ actual: actualOf({ fields: [{ field: 'persona', state: 'not-enforced' }] }) })
    expect(view.getByText(zh.profilePersonaNotApplied)).toBeTruthy()
    // Positive control: an enforced persona prints no such sentence.
    cleanup()
    const enforced = renderPanel({ actual: actualOf({ fields: [{ field: 'persona', state: 'applied' }] }) })
    expect(enforced.queryByText(zh.profilePersonaNotApplied)).toBeNull()
  })

  it('never reads a failed or pending record as the target being applied', () => {
    const failed = renderPanel({ actual: actualOf({
      application: { kind: 'failed', revisionId: 'rev-4' as never, code: 'capability-apply-failed', detail: 'tools failed' },
      fields: [{ field: 'tools', state: 'failed' }],
    }) })
    expect(failed.getByText(zh.profileTargetIncomplete)).toBeTruthy()
    expect(failed.getByText(zh.profileActualFailed)).toBeTruthy()
    expect(failed.queryByText(zh.profileTargetApplied)).toBeNull()
    cleanup()
    const pending = renderPanel({ actual: actualOf({
      application: { kind: 'pending', revisionId: 'rev-4' as never, reason: 'awaiting-retry' },
      fields: [{ field: 'tools', state: 'pending' }],
    }) })
    expect(pending.getByText(zh.profileActualPending)).toBeTruthy()
    expect(pending.getByText(zh.profileTargetIncomplete)).toBeTruthy()
    cleanup()
    // A pending record that reported no field has nothing to call incomplete; the axis list says unreported.
    const silent = renderPanel({ actual: actualOf({
      application: { kind: 'pending', revisionId: 'rev-4' as never, reason: 'awaiting-retry' },
      fields: [],
    }) })
    expect(silent.getByText(zh.profileAxisUnreported)).toBeTruthy()
    expect(silent.queryByText(zh.profileTargetIncomplete)).toBeNull()
  })

  it('never says a legacy-synthesis target was saved', () => {
    const view = renderPanel({
      desired: { revisionId: 'rev-4', source: 'legacy-synthesis' },
      actual: actualOf({
        desired: { revisionId: 'rev-4' as never, source: 'legacy-synthesis' },
        application: { kind: 'failed', revisionId: 'rev-4' as never, code: 'capability-apply-failed', detail: 'tools failed' },
        fields: [{ field: 'tools', state: 'failed' }],
      }),
    })
    expect(view.getByText(zh.profileIncompleteNeutral)).toBeTruthy()
    expect(view.queryByText(zh.profileTargetIncomplete)).toBeNull()
  })
})

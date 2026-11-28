// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { zh } from '../src/client/locales.ts'
import type { TeamConversationProps } from '../src/client/slots.ts'
import { ProfileSurfacePanel } from '../src/client/ProfileSurfacePanel.tsx'
import type { ProfileAxisState } from '../src/client/profile-surface.ts'

const t = ((key: keyof typeof zh) => zh[key]) as TeamConversationProps['t']

afterEach(cleanup)

const renderPanel = (props: {
  workspaceId?: string
  describedWorkspaceId?: string
  submission?: Parameters<typeof ProfileSurfacePanel>[0]['submission']
  axes?: readonly ProfileAxisState[]
}) => render(<ProfileSurfacePanel
  workspaceId={props.workspaceId ?? 'ws-a'}
  describedWorkspaceId={props.describedWorkspaceId ?? 'ws-a'}
  submission={props.submission}
  axes={props.axes ?? []}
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
      describedWorkspaceId: 'ws-b',
      axes: [{ kind: 'applied' }],
    })
    expect(view.getByText(zh.profileOtherAddress)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
    expect(view.queryByText(zh.profileAppliedBanner)).toBeNull()
    expect(view.container.querySelectorAll('li').length).toBe(0)
  })

  it('gives an unenforced axis its own line instead of reusing the applied one', () => {
    const view = renderPanel({ axes: [{ kind: 'not-enforced' }] })
    expect(view.getByText(zh.profileAxisNotEnforced)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
  })

  it('says unreported when the address reported no axis, rather than showing it as applied', () => {
    const view = renderPanel({ axes: [] })
    expect(view.getByText(zh.profileAxisUnreported)).toBeTruthy()
    expect(view.queryByText(zh.profileAxisApplied)).toBeNull()
  })

  it('shows the applied line only when every reported axis is applied', () => {
    const applied = renderPanel({ axes: [{ kind: 'applied' }, { kind: 'applied' }] })
    expect(applied.getByText(zh.profileAppliedBanner)).toBeTruthy()
    cleanup()
    const pending = renderPanel({ axes: [{ kind: 'applied' }, { kind: 'pending', reason: 'x' }] })
    expect(pending.queryByText(zh.profileAppliedBanner)).toBeNull()
    expect(pending.getByText(zh.profileAxisPending)).toBeTruthy()
  })
})

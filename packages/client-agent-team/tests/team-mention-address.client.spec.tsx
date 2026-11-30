// @vitest-environment jsdom
/**
 * The mention menu answers for the address the reader writes in.
 *
 * Two consumers read one projection: the ordering chain (`isOnline`, which decides online-first) and the dot beside each
 * row (which says why a Member cannot be reached). The aggregate would move a Member the origin address failed on to the
 * offline segment and would print the origin address's diagnostic here. Ordering is compared *inside one group only*, so
 * the fixture pins that premise as an assertion before it reads the order — otherwise a mis-grouped pair would look like a
 * passing sort test while measuring the group order instead.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { AgentTeamClientMemberStatus, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { TeamDraftStore } from '../src/client/drafts.ts'
import { zh } from '../src/client/locales.ts'
import { buildMentionGroups } from '../src/client/mention-presentation.ts'
import { TeamComposer } from '../src/client/TeamComposer.tsx'

const t = ((key: keyof typeof zh, params?: Record<string, string | number>) => {
  let value: string = zh[key]
  for (const [name, replacement] of Object.entries(params ?? {})) value = value.replace(`{${name}}`, String(replacement))
  return value
}) as Parameters<typeof TeamComposer>[0]['t']

function storage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => { values.clear() },
    getItem: key => values.get(key) ?? null,
    key: index => [...values.keys()][index] ?? null,
    removeItem: key => { values.delete(key) },
    setItem: (key, value) => { values.set(key, value) },
  }
}

type Status = AgentTeamClientMemberStatus
type Projection = NonNullable<Status['execution']>

const ORIGIN = 'workspace:origin' as never
const READING = 'workspace:reading' as never

/** One roster row whose aggregate comes from the origin address and whose projection belongs to the reading one. */
function row(handle: string, memberId: string, options: {
  originPresence?: 'available' | 'unavailable'
  originDiagnostic?: { class: 'runtime', detail: string }
  projection?: Projection
}): Status {
  const presence = options.originPresence ?? 'available'
  return {
    member: {
      memberId: memberId as AgentTeamMemberId,
      sessionId: 'session:one' as never,
      workspaceId: ORIGIN,
      handle,
      description: '',
      presetId: 'team-member',
      state: 'enabled',
    },
    availability: presence === 'unavailable' ? 'unavailable' : 'active',
    presence,
    ...(options.originDiagnostic === undefined ? {} : { diagnostic: options.originDiagnostic }),
    capabilityState: 'applied',
    workspaceIds: [ORIGIN, READING],
    sessions: [{ workspaceId: ORIGIN, sessionId: 'session:one' as never, state: 'active', started: true }],
    ...(options.projection === undefined ? {} : { execution: options.projection }),
  } as Status
}

const healthyHere: Projection = { workspaceId: READING, started: true, availability: 'active', presence: 'available' }
const downHere: Projection = { workspaceId: READING, started: true, availability: 'unavailable', presence: 'unavailable' }

function openMenu(ui: ReturnType<typeof render>, text: string): void {
  const textarea = ui.container.querySelector('textarea') as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  setter?.call(textarea, text)
  textarea.selectionStart = text.length
  textarea.selectionEnd = text.length
  fireEvent.change(textarea, { target: { value: text, selectionStart: text.length, selectionEnd: text.length } })
}

function optionRows(ui: ReturnType<typeof render>): readonly HTMLElement[] {
  return [...ui.container.querySelectorAll('[role="option"]')] as HTMLElement[]
}

function optionTexts(ui: ReturnType<typeof render>): readonly string[] {
  return optionRows(ui).map(row => row.textContent ?? '')
}

/** The dot's accessible label: the surface that says what presence this row has and why. */
function dotLabels(ui: ReturnType<typeof render>): readonly string[] {
  return optionRows(ui).map(row => row.querySelector('[role="img"]')?.getAttribute('aria-label') ?? '')
}

afterEach(cleanup)

describe('the mention menu reads the address the reader writes in', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', storage())
  })

  it('keeps a Member the origin address failed on in the online segment, still ahead of a later handle', () => {
    // `aaa` < `zzz`, both outside every roster set, so both land in the same group: the premise the sort depends on.
    const aaa = row('aaa', 'member:aaa', { originPresence: 'unavailable', originDiagnostic: { class: 'runtime', detail: 'origin-address-failure' }, projection: healthyHere })
    const zzz = row('zzz', 'member:zzz', { projection: healthyHere })
    const groups = buildMentionGroups([aaa, zzz], '', 'project', {}, READING)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe('other')
    expect(groups[0]!.options.map(status => status.member.handle)).toEqual(['aaa', 'zzz'])
  })

  it('moves a Member this address cannot reach to the offline segment', () => {
    const aaa = row('aaa', 'member:aaa', { projection: downHere })
    const zzz = row('zzz', 'member:zzz', { projection: healthyHere })
    const groups = buildMentionGroups([aaa, zzz], '', 'project', {}, READING)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.key).toBe('other')
    expect(groups[0]!.options.map(status => status.member.handle)).toEqual(['zzz', 'aaa'])
  })

  it('prints the reading address\u2019s own word on the dot, never the origin address\u2019s diagnostic', () => {
    const aaa = row('aaa', 'member:aaa', { originPresence: 'unavailable', originDiagnostic: { class: 'runtime', detail: 'origin-address-failure' }, projection: healthyHere })
    const ui = render(<TeamComposer workspaceId={READING} members={[aaa]} drafts={new TeamDraftStore()}
      draftKey={'project:project:one' as never} pending={false} placeholder="" pendingFiles={[]} onSubmit={() => {}} t={t} />)
    openMenu(ui, '@')
    const labels = dotLabels(ui).join('\n')
    expect(labels).toContain('可用')
    expect(labels).not.toContain('origin-address-failure')
  })

  it('prints this address\u2019s own diagnostic when this address reports one', () => {
    const aaa = row('aaa', 'member:aaa', {
      originDiagnostic: { class: 'runtime', detail: 'origin-address-failure' },
      projection: { workspaceId: READING, started: true, availability: 'active', presence: 'error', diagnostic: { class: 'runtime', detail: 'reading-address-failure' } },
    })
    const ui = render(<TeamComposer workspaceId={READING} members={[aaa]} drafts={new TeamDraftStore()}
      draftKey={'project:project:one' as never} pending={false} placeholder="" pendingFiles={[]} onSubmit={() => {}} t={t} />)
    openMenu(ui, '@')
    const labels = dotLabels(ui).join('\n')
    expect(labels).toContain('reading-address-failure')
    expect(labels).not.toContain('origin-address-failure')
  })
})

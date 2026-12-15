// @vitest-environment jsdom
/**
 * Two blocking reasons on one Member's row.
 *
 * A Member can hold more than one reason at once, and the three places its row speaks must each state
 * every one of them, in the order the projection listed them: the dot's label names the first, the
 * recovery panel draws one line per reason, and the Thread's risk section draws one row per reason.
 * A second reason that is swallowed, merged into the first, or moves into the other's place is red —
 * the phrases are distinct per class, so a swap cannot pass as two lines.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { runtimeWithTeam } from './harness.tsx'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)
beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true })
  Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
})

const PRESET_DETAIL = 'agent-team: the preset team-member could not be composed for this address'
const PAUSED_DETAIL = "agent-team: the route admission 'attempt:agent-team-1:1:mock/pinned:52' was prepared and never closed"

/** One Member holding a lost runtime and a paused route at the same address, in that order, plus one reason in another. */
const twoBlockers = (b: Awaited<ReturnType<typeof runtimeWithTeam>>) => ({
  ...b.status('member:paused', 'w1', 'paused', 'error', { class: 'preset-composition', detail: PRESET_DETAIL }),
  diagnostics: [
    { memberId: 'member:paused', workspaceId: 'w1', slot: 'orphaned-preset', origin: 'projection', class: 'preset-composition', detail: PRESET_DETAIL },
    { memberId: 'member:paused', workspaceId: 'w1', slot: 'routePause', origin: 'slot', class: 'route-admission-paused', detail: PAUSED_DETAIL },
    // A reason that names another address belongs to that address's row, never to this one.
    { memberId: 'member:paused', workspaceId: 'w2', slot: 'runtime', origin: 'slot', class: 'runtime', detail: 'model failed' },
  ],
})

describe('a Member row with two blocking reasons', () => {
  it('draws one line per reason in the recovery panel and names only the first on the dot', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    b.members.mockImplementation(async () => ({ ok: true, value: [twoBlockers(b)] }))
    b.publishProjectUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('paused')

    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    expect(block).toBeTruthy()
    const lines = [...block.querySelectorAll('[data-recovery-blocker]')].map(line => line.textContent ?? '')
    expect(lines).toHaveLength(2)
    // Each reason keeps its own phrase, in the projection's order: the first reason's phrase never stands in for
    // the second's, and neither line carries the Host's mechanism text.
    expect(lines[0]).toContain(zh.blockerPreset)
    expect(lines[1]).toContain(zh.blockerPaused)
    expect(lines[0]).not.toContain(zh.blockerPaused)
    const panel = block.textContent ?? ''
    expect(panel).not.toContain('agent-team:')
    expect(panel).not.toContain('attempt:agent-team-1:1:mock/pinned:52')
    // The Host's own words live behind one disclosure per reason, and the collapsed state holds none of them.
    const disclosures = [...block.querySelectorAll('[data-blocker-detail]')] as HTMLElement[]
    expect(disclosures).toHaveLength(2)
    // No button and no aria-expanded: the detail is a focusable icon, not a disclosure.
    expect(block.querySelector('[data-blocker-detail] button')).toBeNull()
    const tips = disclosures.map(node => node.querySelector('[role="img"]') as HTMLElement)
    for (const tip of tips) {
      expect(tip.getAttribute('tabindex')).toBe('0')
      expect(tip.getAttribute('aria-label')).toBe(zh.technicalDetails)
    }
    // The phrase lives in the accessible name only; no visible copy of it stands on the row.
    expect(block.textContent).not.toContain(zh.technicalDetails)
    fireEvent.click(tips[0]!)
    // The bubble is portalled beside the page, so read it from the document, not from the row.
    await waitFor(() => { expect(document.body.textContent).toContain(PRESET_DETAIL) })
    expect(tips[0]!.getAttribute('aria-describedby')).toBeTruthy()
    expect(disclosures[1]!.textContent).not.toContain(PAUSED_DETAIL)
    // The dot is one label, so it names the first reason only — a second phrase there would be a row that speaks twice.
    const labels = b.view.getAllByRole('img')
      .map(node => node.getAttribute('aria-label') ?? '')
      .filter(label => label.startsWith(zh.statusError))
    expect(labels.length).toBeGreaterThan(0)
    for (const label of labels) expect(label).toContain(zh.blockerPresetTitle)
    for (const label of labels) expect(label).not.toContain(zh.blockerPausedTitle)
    await b.runtime.dispose()
  })

  it('states a rolled-over reason in words and says so when there is no detail to open', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    b.members.mockImplementation(async () => ({ ok: true, value: [
      b.status('member:rolling', 'w1', 'rolling', 'error', { class: 'rollover', detail: '' }),
    ] }))
    b.publishProjectUpdate()
    fireEvent.click(b.view.getByRole('button', { name: '团队' }))
    await b.view.findByText('rolling')
    const block = b.view.container.querySelector('[data-execution-recovery]') as HTMLElement
    const line = block.querySelector('[data-recovery-blocker]')!.textContent ?? ''
    // A class with one phrase still reads as words, never as its code and never as a blank line.
    expect(line).toContain(zh.blockerRollover)
    expect(line).not.toContain('rollover')
    const disclosure = block.querySelector('[data-blocker-detail]') as HTMLElement
    const tip = disclosure.querySelector('[role="img"]') as HTMLElement
    expect(tip.getAttribute('aria-label')).toBe(zh.technicalDetails)
    expect(disclosure.textContent).not.toContain(zh.noFurtherDetail)
    fireEvent.click(tip)
    // An empty detail names the emptiness instead of leaving the bubble blank.
    await waitFor(() => { expect(document.body.textContent).toContain(zh.noFurtherDetail) })
    await b.runtime.dispose()
  })

  it('draws one risk row per reason in the Thread, in the projection order', async () => {
    const b = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialProjects: true,
      seedTaskStatus: 'in_progress',
      seededMessages: [{ body: '开工任务', occurredAt: '2026-08-21T09:00:00.000Z' }],
    })
    await b.view.findByRole('button', { name: '# engineering' }).then(button => fireEvent.click(button))
    b.publishAgentReply()
    const claimEntry = await b.view.findByRole('button', { name: /^打开 Task #1：/ })
    fireEvent.click(claimEntry)
    expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
    b.failMember('member:builder', { class: 'preset-composition', detail: PRESET_DETAIL })
    // The second reason arrives with the roster read the row's own refresh installs.
    b.members.mockImplementation(async () => ({
      ok: true,
      value: [{ ...twoBlockers(b), member: { ...twoBlockers(b).member, memberId: 'member:builder', handle: 'builder' } }],
    }))
    b.publishProjectUpdate()

    const rows = await waitFor(() => {
      const section = b.view.container.querySelector('section[aria-label="当前运行风险"]')
      const found = [...(section?.querySelectorAll('p') ?? [])].filter(row => row.textContent?.includes('builder'))
      expect(found).toHaveLength(2)
      return found.map(row => row.textContent ?? '')
    })
    expect(rows[0]).toContain(zh.blockerPreset)
    expect(rows[1]).toContain(zh.blockerPaused)
    const section = b.view.container.querySelector('section[aria-label="当前运行风险"]')!
    expect(section.textContent).not.toContain('agent-team:')
    // Same disclosure rule as the panel: two rows, two closed details, and the raw detail only on request.
    const disclosures = [...section.querySelectorAll('[data-blocker-detail]')] as HTMLElement[]
    expect(disclosures).toHaveLength(2)
    expect(disclosures[1]!.textContent).not.toContain(PAUSED_DETAIL)
    fireEvent.click(disclosures[1]!.querySelector('[role="img"]') as HTMLElement)
    await waitFor(() => { expect(document.body.textContent).toContain(PAUSED_DETAIL) })
    fireEvent.click(disclosures[0]!.querySelector('[role="img"]') as HTMLElement)
    await waitFor(() => { expect(document.body.textContent).toContain(PRESET_DETAIL) })
    await b.runtime.dispose()
  })
})

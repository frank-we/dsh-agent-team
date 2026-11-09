// @vitest-environment jsdom
/**
 * The risk row a paused route admission renders.
 *
 * `route-admission-paused` is a real Member state the Host now emits: a route
 * admission whose outcome this Session cannot prove, which stops the Member's
 * new normals while its input is kept. The row is where a Human meets that
 * state, so the class label and the sentence are asserted here rather than only
 * in the formatter's mapping table — the mapping alone proves nothing about what
 * the page renders.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { runtimeWithTeam } from './harness.tsx'

afterEach(cleanup)
// The same language pin the shared test runtime applies, written out here so
// this file adds no new hook-at-module-scope finding to the lint baseline.
beforeEach(() => {
  localStorage.clear()
  Object.defineProperty(navigator, 'languages', { value: ['zh-CN'], configurable: true })
  Object.defineProperty(navigator, 'language', { value: 'zh-CN', configurable: true })
})

const PAUSED_DETAIL = "agent-team: the route admission 'attempt:agent-team-1:1:mock/pinned:52' was prepared and never closed, and this Session cannot prove its outcome: the turn failed with 'gateway answered 401', so the Session stays stopped for explicit recovery"

describe('Team Thread risk row', () => {
  it('renders a paused route admission as its own class, label, and sentence', async () => {
    const b = await runtimeWithTeam({
      mode: 'team', workspaceId: 'w1', initialProjects: true,
      seedTaskStatus: 'in_progress',
      seededMessages: [{ body: '开工任务', occurredAt: '2026-08-21T09:00:00.000Z' }],
    })
    await b.view.findByRole('button', { name: '# engineering' }).then(button => fireEvent.click(button))
    // The active Claim arrives with the agent activity refresh: the row is drawn
    // for an erroring Member holding a live Claim, so both halves are needed.
    b.publishAgentReply()
    const claimEntry = await b.view.findByRole('button', { name: /^打开 Task #1：/ })
    fireEvent.click(claimEntry)
    expect(await b.view.findByRole('heading', { name: 'Task #1' })).toBeTruthy()
    // The Host reports the paused admission with its real diagnostic class.
    b.failMember('member:builder', { class: 'route-admission-paused', detail: PAUSED_DETAIL })

    const row = await waitFor(() => {
      const section = b.view.container.querySelector('section[aria-label="当前运行风险"]')
      const element = [...(section?.querySelectorAll('p') ?? [])]
        .find(candidate => candidate.textContent?.includes('builder'))
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    // The class word and the sentence are the localized halves of the state, not
    // the Host's English detail — which rides the row's title instead.
    expect(row.textContent).toContain('模型迁移暂停')
    expect(row.textContent).toContain('builder 的模型迁移已暂停，输入已保留')
    // The Host's English diagnostic rides the row's title, first sentence beside
    // the class and the full text out of the line.
    const titled = row.querySelector('span[title]')!
    expect(titled.getAttribute('title')).toContain("attempt:agent-team-1:1:mock/pinned:52")
    expect(titled.getAttribute('title')).toContain('gateway answered 401')
    // The first sentence of the Host reason stands beside the class, and the
    // full text stays in the title rather than flooding the row.
    expect(row.textContent).toContain('agent-team:')
    await b.runtime.dispose()
  })
})

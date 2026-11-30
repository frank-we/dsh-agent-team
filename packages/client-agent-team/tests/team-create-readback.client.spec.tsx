// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Harness = Awaited<ReturnType<typeof runtimeWithTeam>>

const sleep = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms) })

async function openPanelAndName(b: Harness, handle: string) {
  fireEvent.click(b.view.getByRole('button', { name: '团队' }))
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
  fireEvent.change(b.view.getByLabelText('名称'), { target: { value: handle } })
}

/**
 * Counts the roster reads this panel issues after the commit, read off the call stack: two panels share
 * one `loadMembers`, and the sibling re-reads on every create. Stack matching holds under vitest; it is
 * not a browser-lane criterion.
 */
function countPanelReads(b: Harness) {
  const originalRead = b.members.getMockImplementation()!
  const originalAdd = b.addMember.getMockImplementation()!
  const agents: unknown[] = []
  let committed = false
  b.addMember.mockImplementation(async request => {
    const value = await originalAdd(request)
    committed = true
    return value
  })
  b.members.mockImplementation(async request => {
    if (committed && (new Error().stack ?? '').includes('TeamAgentsPanel')) agents.push(request)
    return originalRead(request)
  })
  return agents
}

// This card covers the create path only; import, model edits and recovery each decide for themselves.
describe('Team Member creation draws its own result without waiting for a wake', () => {
  it('shows the created Member even when the Host answers slowly and no wake arrives', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'slowbie')

    const originalRead = b.members.getMockImplementation()!
    const originalAdd = b.addMember.getMockImplementation()!
    // The Host records the Member as it answers, and a roster read is served from its issue-time snapshot:
    // the sibling's read, issued before the commit, settles afterwards carrying the pre-commit roster.
    b.addMember.mockImplementation(async request => {
      await sleep(20)
      return originalAdd(request)
    })
    b.members.mockImplementation(async request => {
      const answered = await originalRead(request)
      await sleep(40)
      return answered
    })

    const agents = countPanelReads(b)
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))

    await waitFor(() => expect(b.view.queryAllByText('slowbie').length).toBeGreaterThan(0), { timeout: 2000 })
    // The retry must reach the Host: a read answered from a settled payload would leave no call here, and
    // "repaired" would look the same as "the retry never happened".
    expect(agents).toHaveLength(1)
    await b.runtime.dispose()
  })

  it('reads the roster once more, not until it agrees, when the Host keeps answering with the old one', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'frozen')

    const originalRead = b.members.getMockImplementation()!
    const originalAdd = b.addMember.getMockImplementation()!
    let release!: () => void
    let readIssued!: () => void
    const committed = new Promise<void>(resolve => { release = resolve })
    const firstRead = new Promise<void>(resolve => { readIssued = resolve })
    // The Host never learns the Member: every read returns the roster it held before the commit, and a read
    // issued before the commit settles only after it. Both halves are sequenced, not timed — the commit waits
    // for the pre-commit read to be issued — so the call count below cannot drift with the machine.
    let frozen: unknown
    b.members.mockImplementation(async request => {
      if (frozen === undefined) { frozen = await originalRead(request); readIssued() }
      await committed
      await sleep(40)
      return frozen as never
    })
    b.addMember.mockImplementation(async request => {
      await firstRead
      const value = await originalAdd(request)
      release()
      return value
    })

    const agents = countPanelReads(b)
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await sleep(700)

    // A fixture self-check rather than a behaviour: the frozen roster predates the commit, so no row can show.
    expect(b.view.queryAllByText('frozen')).toHaveLength(0)
    // A bounded retry asks once and gives up; an unbounded one keeps asking. This count is the whole criterion.
    expect(agents).toHaveLength(1)
    await b.runtime.dispose()
  })

  it('issues no second read when the first one already carries the Member', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'quick')

    const agents = countPanelReads(b)
    const originalAdd = b.addMember.getMockImplementation()!
    // A Host call costs a round trip while roster reads answer at once, so the create is not coalesced
    // into the sibling's read and this panel's own read reaches the Host exactly once.
    b.addMember.mockImplementation(async request => {
      await sleep(20)
      return originalAdd(request)
    })

    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(agents.length).toBeGreaterThan(0), { timeout: 2000 })
    await sleep(100)

    expect(agents).toHaveLength(1)
    await b.runtime.dispose()
  })
})

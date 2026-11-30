// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Harness = Awaited<ReturnType<typeof runtimeWithTeam>>

const settle = () => new Promise<void>(resolve => { setTimeout(resolve, 0) })

async function openPanelAndName(b: Harness, handle: string) {
  fireEvent.click(b.view.getByRole('button', { name: '团队' }))
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: '添加 Agent' }))
  fireEvent.change(b.view.getByLabelText('名称'), { target: { value: handle } })
}

/** The create form's own field: it disappears once the commit has landed and the form closes. */
const formClosed = (b: Harness) => b.view.queryByLabelText('名称') === null

/**
 * Classifies each roster read by the component that asked for it, read off the call stack.
 * Two panels share one `loadMembers`, and the Projects panel re-reads on every create, so a count that
 * does not name the caller is satisfied by the sibling and says nothing about this panel.
 * Stack matching holds under vitest; it is not a browser-lane criterion.
 */
function classifyReads(b: Harness) {
  const originalRead = b.members.getMockImplementation()!
  const originalAdd = b.addMember.getMockImplementation()!
  const byCaller = { agents: [] as unknown[], projects: [] as unknown[], other: [] as unknown[] }
  let committed = false
  b.addMember.mockImplementation(async request => {
    const value = await originalAdd(request)
    committed = true
    return value
  })
  b.members.mockImplementation(async request => {
    if (committed) {
      const stack = new Error().stack ?? ''
      const bucket = stack.includes('TeamAgentsPanel') ? byCaller.agents : stack.includes('TeamProjectsPanel') ? byCaller.projects : byCaller.other
      bucket.push(request)
    }
    return originalRead(request)
  })
  return byCaller
}

describe('Team Member provisioning reads the address instead of inventing a row', () => {
  // The result carries `AgentTeamAgentMemberStatus`, which has no `execution`: a row built from it has no
  // projection for this address, so drawing it first would show the reader "unavailable" until a read lands.
  it('draws no row for a just-created Member while the addressed read is still in flight', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'newbie')

    // Every roster read stays in flight: that is the window in which the old code drew its own row.
    const gate = Promise.withResolvers<void>()
    const originalRead = b.members.getMockImplementation()!
    b.members.mockImplementation(async request => {
      await gate.promise
      return originalRead(request)
    })

    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    // Wait for the commit to land rather than for a wall-clock tick: the pre-insert drew its row on the
    // commit, so a window that closes early would pass on the broken code.
    await waitFor(() => expect(formClosed(b)).toBe(true))

    expect(b.view.queryAllByText('newbie')).toHaveLength(0)

    gate.resolve()
    await settle()
    await b.runtime.dispose()
  })

  it('re-reads the roster from this panel after a successful create and draws the Member from that read', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'second')

    const byCaller = classifyReads(b)
    // A Host call takes time. Answering it within the same tick would leave the sibling panel's read in
    // flight, and this panel's re-read would be coalesced into it — the cell would then only ever see the
    // sibling's read, which is exactly the reading it must not accept.
    const originalAdd = b.addMember.getMockImplementation()!
    b.addMember.mockImplementation(async request => {
      await new Promise<void>(resolve => { setTimeout(resolve, 20) })
      return originalAdd(request)
    })

    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(byCaller.agents.length).toBeGreaterThan(0), { timeout: 2000 })

    expect(byCaller.agents.at(-1)).toEqual({ workspaceId: 'w1' })
    // The sibling panel reads after the commit too; the point is that its read is not what this cell counts.
    expect(byCaller.projects.length).toBeGreaterThan(0)

    const drawn = await b.view.findAllByText('second')
    const row = drawn.map(element => element.closest('[class*="agentRow"]')).find(element => element !== null) as HTMLElement | undefined
    expect(row).toBeTruthy()
    expect(within(row!).getByRole('img', { name: '可用' })).toBeTruthy()
    await b.runtime.dispose()
  })

  // Behaviour, not evidence: when the Host records the Member only as it answers and the roster read is
  // slow, the panel's re-read is coalesced with the sibling's pre-commit read, so the new Member can stay
  // invisible until the next wake. A criterion cannot fix that; it is a separate card.
  it.todo('draws the new Member within one wake when the Host answers slowly and records on answer')
})

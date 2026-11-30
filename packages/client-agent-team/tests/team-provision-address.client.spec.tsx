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

/**
 * Splits roster reads by whether the commit has already resolved. The panel also re-reads while the form is
 * open — that read is issued after `addMember` is called but before it answers — so classifying by "addMember
 * was called" would credit that read to the commit and hide a success branch that never re-reads.
 */
function watchReads(b: Harness) {
  const originalRead = b.members.getMockImplementation()!
  const originalAdd = b.addMember.getMockImplementation()!
  const afterCommit: unknown[] = []
  let committed = false
  b.addMember.mockImplementation(async request => {
    const value = await originalAdd(request)
    committed = true
    return value
  })
  b.members.mockImplementation(async request => {
    if (!committed) return originalRead(request)
    afterCommit.push(request)
    return originalRead(request)
  })
  return { afterCommit, originalRead }
}

describe('Team Member provisioning reads the address instead of inventing a row', () => {
  // The result carries `AgentTeamAgentMemberStatus`, which has no `execution`: a row built from it has no
  // projection for this address, so drawing it first would show the reader "unavailable" until a read lands.
  it('draws no row for a just-created Member while the addressed read is still in flight', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'newbie')

    // Every roster read stays in flight: that is the window in which the old code drew its own row, and
    // holding all of them keeps the assertion independent of which read happens to answer first.
    const gate = Promise.withResolvers<void>()
    const { originalRead } = watchReads(b)
    b.members.mockImplementation(async request => {
      await gate.promise
      return originalRead(request)
    })

    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMember).toHaveBeenCalled())
    await settle()

    expect(b.view.queryAllByText('newbie')).toHaveLength(0)

    gate.resolve()
    await settle()
    await b.runtime.dispose()
  })

  it('re-reads the roster after a successful create and draws the Member from that read', async () => {
    const b = await runtimeWithTeam({ initialProjects: true })
    await openPanelAndName(b, 'second')

    const { afterCommit } = watchReads(b)
    fireEvent.click(b.view.getByRole('button', { name: '创建 Agent' }))
    await waitFor(() => expect(b.addMember).toHaveBeenCalled())

    await waitFor(() => expect(afterCommit.length).toBeGreaterThan(0), { timeout: 2000 })
    expect(afterCommit.at(-1)).toEqual({ workspaceId: 'w1' })

    const drawn = await b.view.findAllByText('second')
    const row = drawn.map(element => element.closest('[class*="agentRow"]')).find(element => element !== null) as HTMLElement | undefined
    expect(row).toBeTruthy()
    expect(within(row!).getByRole('img', { name: '可用' })).toBeTruthy()
    await b.runtime.dispose()
  })
})

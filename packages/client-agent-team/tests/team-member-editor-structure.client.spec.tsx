// @vitest-environment jsdom
/**
 * The edit-Agent dialog is the Member's detail screen (prototype 06: left = the Member itself, right = its versions and
 * what it is running), and the private-memory tree is published in exactly one place: the right column, after the
 * grants. Two facts are held here rather than by eye: the dialog has two panes, and the Agents list carries no memory
 * tree of its own — a second copy under a list row is the shape the Human rejected.
 *
 * Class assertions read the same CSS module the component binds, so a hashed name stays self-consistent and no literal
 * class is written down. Only structure is asserted: computed sizes belong to the browser lane.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { zh } from '../src/client/locales.ts'
import createCss from '../src/client/create.module.css'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

async function openEditor(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
  return await b.view.findByRole('dialog', { name: '成员详情' }) as HTMLElement
}

function panes(dialog: HTMLElement): { readonly left: HTMLElement; readonly right: HTMLElement } {
  const form = dialog.querySelector('form') as HTMLFormElement
  const found = Array.from(form.children).filter(child => child.className === createCss.editorPane)
  expect(found).toHaveLength(2)
  return { left: found[0] as HTMLElement, right: found[1] as HTMLElement }
}

describe('edit-Agent dialog: two columns and one private-memory tree', () => {
  it('publishes no memory tree while it is closed — the Agents list is not a second copy', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // Positive control: the list is really mounted, so the zero below is a fact about the tree and not an empty page.
    expect((await b.view.findAllByText('builder')).length).toBeGreaterThan(0)
    expect(b.view.container.querySelectorAll('[data-agent-row]').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('[data-member-memory]')).toHaveLength(0)
  })

  it('keeps two panes: the Member on the left, its versions and private memory on the right', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const { left, right } = panes(dialog)

    // Left column: the fields that describe the Member, and the model whose effort sits beside it.
    const row = left.querySelector('[data-model-row]') as HTMLElement | null
    expect(row).not.toBeNull()
    const modelTrigger = within(row!).getByRole('button', { name: zh.memberModel })
    expect(modelTrigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(left.querySelector('[data-team-tool-selection]')).not.toBeNull()
    expect(right.querySelector('[data-team-tool-selection]')).toBeNull()

    // The grants belong to the Member itself: prototype 06 keeps 管理授权 in the left column.
    const grants = left.querySelector('[data-team-member-management]') as HTMLElement | null
    expect(grants).not.toBeNull()
    expect(right.querySelector('[data-team-member-management]')).toBeNull()

    // Right column: the target revision, then the Profile record, then the private memory last.
    expect(right.querySelector('[data-team-model-target]')).not.toBeNull()
    const memory = right.querySelector('[data-member-memory]') as HTMLElement | null
    const profile = right.querySelector('[data-team-profile-authoring]') as HTMLElement | null
    expect(memory).not.toBeNull()
    expect(profile).not.toBeNull()
    expect(left.querySelector('[data-member-memory]')).toBeNull()
    expect(profile!.compareDocumentPosition(memory!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelectorAll('[data-member-memory]')).toHaveLength(1)
  })

  it('opens the memory tree in place: aria-expanded flips and the three rows appear', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)
    const { right } = panes(dialog)
    const memory = right.querySelector('[data-member-memory]') as HTMLElement
    const toggle = within(memory).getByRole('button', { name: /私有记忆/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(memory.querySelector('[data-member-memory-node]')).toBeNull()

    fireEvent.click(toggle)
    await waitFor(() => { expect(memory.querySelector('[data-member-memory-node]')).not.toBeNull() })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    // The three published categories, each reached from the same snapshot the tree already had.
    const names = Array.from(memory.querySelectorAll('[data-member-memory-node]')).map(node => node.textContent ?? '')
    expect(names.some(text => text.includes('memory.md'))).toBe(true)
    expect(names.some(text => text.includes('notes'))).toBe(true)
    expect(names.some(text => text.includes('skills'))).toBe(true)
    expect(b.memberMemory).toHaveBeenCalledTimes(1)
  })
})

describe('the Member detail face is reachable and its memory shows metadata only', () => {
  it('opens from the row menu, keeps the row opening the Session, and lists no tree in the list', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    expect(document.querySelectorAll('[data-member-memory]')).toHaveLength(0)

    // The row carries no second entry: the edit command is the detail face's only door.
    const row = b.view.container.querySelector('[data-agent-row]') as HTMLElement
    expect(row).not.toBeNull()
    expect(Array.from(row.querySelectorAll('button')).some(button => button.textContent === '详情')).toBe(false)

    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
    const dialog = await b.view.findByRole('dialog', { name: '成员详情' })
    expect(dialog).toBeTruthy()
    expect(b.openSession).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[data-member-memory]')).toHaveLength(1)
  })

  it('shows name, path, kind, size, mtime and a link target, never file contents', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
    const dialog = await b.view.findByRole('dialog', { name: '成员详情' })
    const memory = dialog.querySelector('[data-member-memory]') as HTMLElement
    fireEvent.click(within(memory).getByRole('button', { name: /私有记忆/ }))
    const file = await within(memory).findByRole('button', { name: /memory\.md/ })
    fireEvent.click(file)

    const meta = await waitFor(() => {
      const element = memory.querySelector('[data-member-memory-meta]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(meta.querySelector('[data-member-memory-meta-path]')?.textContent).toBe('memory.md')
    expect(meta.querySelector('[data-member-memory-meta-size]')?.textContent).toBe('12 字节')
    expect(meta.querySelector('[data-member-memory-meta-mtime]')?.textContent).toBe('2026-12-11T00:00:00.000Z')
    expect(meta.textContent).toContain('文件')
    expect(meta.textContent).not.toContain('# Member memory')
    expect(file.getAttribute('aria-selected')).toBe('true')
  })
})

describe('the row keeps both actions apart', () => {
  it('opens the Session from the member button and the detail face from the row menu', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    const row = b.view.container.querySelector('[data-agent-row]') as HTMLElement
    expect(Array.from(row.querySelectorAll('button')).some(button => button.textContent === '详情')).toBe(false)
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
    expect(await b.view.findByRole('dialog', { name: '成员详情' })).toBeTruthy()
    expect(b.openSession).not.toHaveBeenCalled()
    fireEvent.click(within(b.view.getByRole('dialog', { name: '成员详情' })).getByRole('button', { name: '关闭' }))
    await waitFor(() => { expect(b.view.queryByRole('dialog', { name: '成员详情' })).toBeNull() })

    fireEvent.click(b.view.getByRole('button', { name: /打开 builder 的会话/ }))
    await waitFor(() => { expect(b.openSession).toHaveBeenCalledTimes(1) })
    expect(b.view.queryByRole('dialog', { name: '成员详情' })).toBeNull()
  })
})

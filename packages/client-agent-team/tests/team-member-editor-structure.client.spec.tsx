// @vitest-environment jsdom
/**
 * The Member's faces are three separate dialogs reached from the row menu: 编辑 Agent (the Member itself, two panes),
 * 私有记忆 (its tree alone) and 管理授权 (who it may reconfigure). The persona has exactly one editing seat — the left
 * column of the editor — and the caption under it says where that text came from, compared against the Profile the
 * Member adopts. Only structure is asserted: computed sizes belong to the browser lane.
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

async function openMenuEntry(b: Bench, name: string): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name }))
  return await b.view.findByRole('dialog') as HTMLElement
}

function panes(dialog: HTMLElement): { readonly left: HTMLElement; readonly right: HTMLElement } {
  const form = dialog.querySelector('form') as HTMLFormElement
  const found = Array.from(form.children).filter(child => child.className === createCss.editorPane)
  expect(found).toHaveLength(2)
  return { left: found[0] as HTMLElement, right: found[1] as HTMLElement }
}

describe('three entrances, one face each', () => {
  it('offers 编辑 Agent, 私有记忆 and 管理授权 in the row menu and opens each as its own dialog', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
    const body = within(document.body)
    expect(await body.findByRole('menuitem', { name: zh.editAgent })).toBeTruthy()
    expect(body.getByRole('menuitem', { name: zh.memberMemorySection })).toBeTruthy()
    expect(body.getByRole('menuitem', { name: zh.managementTitle })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Escape' })

    const editor = await openMenuEntry(b, zh.editAgent)
    // The handle rides the title row of all three dialogs, so the row costs one line instead of two.
    expect(editor.getAttribute('aria-label')).toBe(`${zh.memberDetailTitle} · @builder`)
    expect(editor.querySelector('[data-member-memory]')).toBeNull()
    expect(editor.querySelector('[data-team-member-management]')).toBeNull()
    fireEvent.click(within(editor).getByRole('button', { name: zh.close }))
    await waitFor(() => { expect(b.view.queryByRole('dialog')).toBeNull() })

    const memory = await openMenuEntry(b, zh.memberMemorySection)
    expect(memory.getAttribute('aria-label')).toBe(`${zh.memberMemorySection} · @builder`)
    expect(memory.querySelector('[data-member-memory]')).not.toBeNull()
    expect(memory.querySelector('form')).toBeNull()
    fireEvent.click(within(memory).getByRole('button', { name: zh.close }))
    await waitFor(() => { expect(b.view.queryByRole('dialog')).toBeNull() })

    const grants = await openMenuEntry(b, zh.managementTitle)
    expect(grants.getAttribute('aria-label')).toBe(`${zh.managementTitle} · @builder`)
    expect(grants.querySelector('[data-team-member-management]')).not.toBeNull()
    expect(grants.querySelector('[data-member-memory]')).toBeNull()
  })

  it('keeps the editor two-paned: the Member on the left, its target and versions on the right', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openMenuEntry(b, zh.editAgent)
    const { left, right } = panes(dialog)
    const row = left.querySelector('[data-model-row]') as HTMLElement | null
    expect(row).not.toBeNull()
    expect(within(row!).getByRole('button', { name: zh.memberModel }).getAttribute('aria-haspopup')).toBe('menu')
    expect(left.querySelector('[data-team-tool-selection]')).not.toBeNull()
    expect(right.querySelector('[data-team-tool-selection]')).toBeNull()
    expect(right.querySelector('[data-team-model-target]')).not.toBeNull()
    expect(right.querySelector('[data-team-profile-authoring]')).not.toBeNull()
  })

  it('publishes no memory tree while every face is closed', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    expect((await b.view.findAllByText('builder')).length).toBeGreaterThan(0)
    expect(b.view.container.querySelectorAll('[data-agent-row]').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('[data-member-memory]')).toHaveLength(0)
  })
})

describe('the private memory face', () => {
  it('expands the tree in its own dialog and asks the Host exactly once', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openMenuEntry(b, zh.memberMemorySection)
    const memory = dialog.querySelector('[data-member-memory]') as HTMLElement
    await waitFor(() => { expect(memory.querySelector('[data-member-memory-node]')).not.toBeNull() })
    expect(memory.querySelector('[data-memory-tree-pane]')).not.toBeNull()
    expect(memory.querySelector('[data-memory-content-pane]')).not.toBeNull()
    const names = Array.from(memory.querySelectorAll('[data-member-memory-node]')).map(node => node.textContent ?? '')
    expect(names.some(text => text.includes('memory.md'))).toBe(true)
    expect(names.some(text => text.includes('notes'))).toBe(true)
    expect(names.some(text => text.includes('skills'))).toBe(true)
    expect(b.memberMemory).toHaveBeenCalledTimes(1)
    // The read-only footnote travels with the tree.
    expect(dialog.textContent).toContain(zh.memberMemoryReadOnlyNote)
  })

  it('shows the body of a selected file, with a truncation note and a typed refusal', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openMenuEntry(b, zh.memberMemorySection)
    const memory = dialog.querySelector('[data-member-memory]') as HTMLElement
    fireEvent.click(await within(memory).findByRole('button', { name: /memory\.md/ }))
    const body = await waitFor(() => {
      const element = memory.querySelector('[data-member-memory-body]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(body.textContent).toContain('# Member memory')

    b.seedMemoryFile({ kind: 'found', text: 'half', truncated: true, byteSize: 300000 })
    fireEvent.click(within(memory).getByRole('button', { name: '展开 notes' }))
    const entry = await within(memory).findByRole('button', { name: /entry\.md/ })
    fireEvent.click(entry)
    await waitFor(() => { expect(memory.textContent).toContain(zh.memberMemoryBodyTruncated.replace('{size}', '300000')) })

    b.seedMemoryFile({ kind: 'rejected', reason: 'credential' })
    fireEvent.click(await within(memory).findByRole('button', { name: /memory\.md/ }))
    await waitFor(() => { expect(memory.querySelector('[data-member-memory-body-refused]')?.textContent).toBe(zh.memberMemoryRefusedCredential) })
    expect(memory.querySelector('[data-member-memory-body]')).toBeNull()
  })

  it('shows one metadata line on selection: path, size and local mtime, with no labels', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openMenuEntry(b, zh.memberMemorySection)
    const memory = dialog.querySelector('[data-member-memory]') as HTMLElement
    const file = await within(memory).findByRole('button', { name: /memory\.md/ })
    fireEvent.click(file)
    const meta = await waitFor(() => {
      const element = memory.querySelector('[data-member-memory-meta]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(meta.querySelector('[data-member-memory-path]')?.textContent).toBe('memory.md')
    expect(meta.querySelector('[data-member-memory-meta-size]')?.textContent).toBe('12 B')
    expect(meta.querySelector('[data-member-memory-meta-mtime]')?.textContent).toBe('2026-12-11 08:00')
    // The line carries values only: no label stack, and never the machine's ISO form.
    for (const label of ['路径', '类型', '大小', '改动时间']) expect(meta.textContent).not.toContain(label)
    expect(meta.textContent).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/)
  })
})

describe('the persona has one editing seat and says where its text came from', () => {
  it('keeps the right column read-only: no persona editor there', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openMenuEntry(b, zh.editAgent)
    expect(within(dialog).queryByRole('button', { name: '编辑个人人设' })).toBeNull()
    expect(dialog.querySelectorAll('textarea[aria-label]')).toHaveLength(0)
    // Positive control: the left-seat persona box is still there.
    expect(dialog.querySelector('textarea')).not.toBeNull()
  })

  it('reaches that one box from the read-only pointer instead of growing a second editor', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    // The personal row is one read of `profile:<memberId>`; this answer is what puts the pointer on screen.
    const base = b.agentProfileRevisions.getMockImplementation()!
    const personalId = 'profile:member:builder'
    const personalRevision = { revisionId: 'profile-revision:personal', profileId: personalId, version: 1, name: '个人版', config: { persona: 'TEMPLATE_V1' }, origin: { kind: 'member-local', memberId: 'member:builder', sourceRevisionId: 'profile-revision:shared', diff: { persona: 'TEMPLATE_V1' } } }
    const personalProfile = { profileId: personalId, name: '个人版', headRevisionId: 'profile-revision:personal', headVersion: 1 }
    b.agentProfileRevisions.mockImplementation((async (request: { profileId?: string }) => request.profileId === personalId
      ? { ok: true as const, value: { kind: 'found' as const, profile: personalProfile, revisions: [personalRevision] } }
      : await base(request)) as never)
    const dialog = await openMenuEntry(b, zh.editAgent)
    const right = panes(dialog).right
    const area = right.querySelector('[data-member-personal-profile]') as HTMLElement
    // The pointer is a control the reader can press; the pair it replaced is gone with its keys.
    const entry = await within(area).findByRole('button', { name: zh.profilePersonalGoPersona })
    expect(within(area).queryByRole('button', { name: '编辑个人人设' })).toBeNull()
    expect(within(area).queryByRole('textbox')).toBeNull()
    // The sentence about saving the personal config reads before this control, never after it: behind a saving button
    // it reads as that button's outcome. Document order is the fact here, the wording is not.
    const desiredNote = area.querySelector('[data-personal-desired-note]') as HTMLElement
    expect(desiredNote).toBeTruthy()
    expect(entry.compareDocumentPosition(desiredNote) & Node.DOCUMENT_POSITION_PRECEDING).toBe(Node.DOCUMENT_POSITION_PRECEDING)
    fireEvent.click(entry)
    const box = dialog.querySelector('textarea') as HTMLTextAreaElement
    // Landing on the box itself is what makes the sentence an instruction rather than a slogan.
    expect(document.activeElement).toBe(box)
    expect(box.disabled).toBe(false)
    await b.runtime.dispose()
  })

  it('renders the four caption states from the adopted Profile answer', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const persona = { profileId: 'profile:member:builder', profileName: '个人版', revisionId: 'profile-revision:1' }
    b.seedAdoptedPersona({ kind: 'found', ...persona, version: 3, persona: 'builder description' })
    let dialog = await openMenuEntry(b, zh.editAgent)
    expect((dialog.querySelector('[data-persona-source]') as HTMLElement).textContent).toBe('Profile 个人版 · v3')
    fireEvent.click(within(dialog).getByRole('button', { name: zh.close }))
    await waitFor(() => { expect(b.view.queryByRole('dialog')).toBeNull() })

    b.seedAdoptedPersona({ kind: 'found', ...persona, version: 3, persona: '另一段' })
    dialog = await openMenuEntry(b, zh.editAgent)
    expect((dialog.querySelector('[data-persona-source]') as HTMLElement).textContent).toBe(zh.memberPersonaSourceEdited)
    fireEvent.click(within(dialog).getByRole('button', { name: zh.close }))
    await waitFor(() => { expect(b.view.queryByRole('dialog')).toBeNull() })

    b.seedAdoptedPersona({ kind: 'found', ...persona, persona: 'builder description' })
    dialog = await openMenuEntry(b, zh.editAgent)
    expect((dialog.querySelector('[data-persona-source]') as HTMLElement).textContent).toBe('Profile 个人版')
    fireEvent.click(within(dialog).getByRole('button', { name: zh.close }))
    await waitFor(() => { expect(b.view.queryByRole('dialog')).toBeNull() })

    b.seedAdoptedPersona({ kind: 'unavailable' })
    dialog = await openMenuEntry(b, zh.editAgent)
    expect(dialog.querySelector('[data-persona-source]')).toBeNull()
  })
})

describe('the row keeps both actions apart', () => {
  it('opens the Session from the member button and the detail face from the row menu', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    await b.view.findByText('builder')
    const row = b.view.container.querySelector('[data-agent-row]') as HTMLElement
    expect(Array.from(row.querySelectorAll('button')).some(button => button.textContent === '详情')).toBe(false)
    const dialog = await openMenuEntry(b, zh.editAgent)
    expect(b.openSession).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: zh.close }))
    await waitFor(() => { expect(b.view.queryByRole('dialog')).toBeNull() })
    fireEvent.click(b.view.getByRole('button', { name: /打开 builder 的会话/ }))
    await waitFor(() => { expect(b.openSession).toHaveBeenCalledTimes(1) })
  })
})

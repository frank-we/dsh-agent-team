// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamMemberId, AgentTeamMemberMemoryTree } from '@contexera/dsh-agent-team/types'
import { MemberMemoryTree, lostTip, selfName, selfTip } from '../src/client/MemberMemoryTree.tsx'
import { shownMemoryPath } from '../src/client/MemoryPath.tsx'
import { zh } from '../src/client/locales.ts'

const t = ((key: keyof typeof zh, vars?: Record<string, string | number>) => {
  const raw = String(zh[key])
  return vars === undefined ? raw : raw.replace(/\{(\w+)\}/g, (_match, name: string) => String(vars[name] ?? ''))
}) as Parameters<typeof MemberMemoryTree>[0]['t']

const workspaceId = 'ws-memory' as WorkspaceId
const memberId = 'member:7d1f0000-0000-4000-8000-000000000001' as AgentTeamMemberId

const tree: AgentTeamMemberMemoryTree = {
  memberId,
  truncated: false,
  unreadable: [],
  entries: [
    { name: 'memory.md', path: 'memory.md', kind: 'file', size: 12, mtime: '2026-12-11T00:00:00.000Z' },
    {
      name: 'notes',
      path: 'notes',
      kind: 'dir',
      size: 0,
      mtime: '2026-12-11T00:00:00.000Z',
      children: [
        { name: 'entry.md', path: 'notes/entry.md', kind: 'file', size: 8, mtime: '2026-12-11T00:00:00.000Z' },
        {
          name: 'archive',
          path: 'notes/archive',
          kind: 'dir',
          size: 0,
          mtime: '2026-12-11T00:00:00.000Z',
          children: [{
            name: '2026',
            path: 'notes/archive/2026',
            kind: 'dir',
            size: 0,
            mtime: '2026-12-11T00:00:00.000Z',
            children: [{ name: 'deep.md', path: 'notes/archive/2026/deep.md', kind: 'file', size: 4, mtime: '2026-12-11T00:00:00.000Z' }],
          }],
        },
        { name: 'probe-link', path: 'notes/probe-link', kind: 'symlink', size: 0, mtime: '2026-12-11T00:00:00.000Z', target: '/etc/hosts' },
      ],
    },
    { name: 'skills', path: 'skills', kind: 'dir', size: 0, mtime: '2026-12-11T00:00:00.000Z', children: [] },
  ],
}

function ok<T>(value: T): RemoteResult<T> { return { ok: true, value } }

afterEach(cleanup)

// jsdom ships no ResizeObserver; the shipped Tooltip measures its bubble with one and stays out of sight until it answers.
class ResizeObserverStub {
  constructor(private readonly report: (entries: unknown[]) => void) {}
  observe(target: Element): void { this.report([{ target, borderBoxSize: [{ inlineSize: 200, blockSize: 20 }] }]) }
  unobserve(): void {}
  disconnect(): void {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub)

async function rowOf(view: { readonly container: HTMLElement }, path: string): Promise<HTMLElement> {
  await waitFor(() => { expect(view.container.querySelector(`[data-member-memory-path="${path}"]`)).not.toBeNull() })
  return view.container.querySelector(`[data-member-memory-path="${path}"]`) as HTMLElement
}


function bench(remote = vi.fn(async () => ok(tree))) {
  const readFile = vi.fn(async (request: { readonly path: string }) => ({ ok: true as const, value: { kind: 'found' as const, text: 'body', truncated: false, byteSize: 4, echoed: request.path } }))
  const view = render(<MemberMemoryTree workspaceId={workspaceId} memberId={memberId} memberMemoryFile={readFile as never} memberMemory={remote as never} t={t} />)
  return { view, remote, readFile }
}

describe('MemberMemoryTree: two panes, folders folded until asked', () => {
  it('reads the snapshot on mount and opens memory.md in the content pane, with no visible pane title', async () => {
    const { view, remote } = bench()
    await waitFor(() => { expect(view.container.querySelector('[data-member-memory-kind="file"]')).not.toBeNull() })
    expect(remote).toHaveBeenCalledTimes(1)
    const treePane = view.container.querySelector('[data-memory-tree-pane]') as HTMLElement
    expect(treePane).not.toBeNull()
    expect(view.container.querySelector('[data-memory-content-pane]')).not.toBeNull()
    await waitFor(() => { expect(view.container.querySelector('[data-member-memory-body]')).not.toBeNull() })
    expect(view.container.querySelector('[data-memory-content-pane] [data-member-memory-path]')?.textContent).toBe('memory.md')
    expect(view.container.textContent).not.toContain('在左边点一个文件，这里显示它的内容。')
    // The pane keeps its accessible name and spends no visible line on it.
    expect(treePane.getAttribute('aria-label')).toBe(zh.memberMemoryTreeLabel)
    expect(treePane.textContent).not.toContain(zh.memberMemoryTreeLabel)
    const topLevel = [...view.container.querySelectorAll('[data-member-memory-kind]')].map(node => node.getAttribute('data-member-memory-kind'))
    expect(topLevel).toEqual(['file', 'dir', 'dir'])
    expect(view.container.textContent).not.toContain('entry.md')
  })

  it('folds every folder by default and names the control after its folder', async () => {
    const { view } = bench()
    const notes = await waitFor(() => view.getByRole('button', { name: '展开 notes' }))
    expect(notes.getAttribute('aria-expanded')).toBe('false')
    expect(view.getByRole('button', { name: '展开 skills' }).getAttribute('aria-expanded')).toBe('false')
  })

  it('expands a folder on click, renders its children, and folds them again', async () => {
    const { view } = bench()
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '展开 notes' })))
    expect(view.getByRole('button', { name: '收起 notes' }).getAttribute('aria-expanded')).toBe('true')
    expect(view.container.textContent).toContain('entry.md')
    fireEvent.click(view.getByRole('button', { name: '收起 notes' }))
    expect(view.container.textContent).not.toContain('entry.md')
  })

  it('leaves an empty folder silent instead of adding a sentence of its own', async () => {
    const { view } = bench()
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '展开 skills' })))
    // Positive control: the folder really is open, and really has nothing under it.
    expect(view.getByRole('button', { name: '收起 skills' }).getAttribute('aria-expanded')).toBe('true')
    expect((view.container.querySelector('[data-member-memory-path="skills"]') as HTMLElement).querySelector('ul')).toBeNull()
    expect(view.container.textContent).not.toContain('没有读到文件')
  })

  it('reads a chosen file into the content pane and keeps its path above the body', async () => {
    const { view, readFile } = bench()
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '展开 notes' })))
    fireEvent.click(view.getByRole('button', { name: /entry\.md/ }))
    await waitFor(() => { expect(view.container.querySelector('[data-memory-content-pane] [data-member-memory-path]')?.textContent).toBe('notes/entry.md') })
    expect(readFile.mock.calls.map(([request]) => request.path)).toEqual(['memory.md', 'notes/entry.md'])
    expect(view.container.querySelector('[data-memory-content-pane]')?.textContent).toContain('body')
  })

  it('keeps the content pane prompt when the member never wrote memory.md', async () => {
    const writesNothing = { ...tree, entries: tree.entries.filter(entry => entry.path !== 'memory.md') }
    const { view, readFile } = bench(vi.fn(async () => ok(writesNothing)))
    await waitFor(() => { expect(view.container.querySelector('[data-member-memory-kind="dir"]')).not.toBeNull() })
    expect(view.container.textContent).toContain('在左边点一个文件，这里显示它的内容。')
    // Positive control: nothing was opened, and the folders stay folded.
    expect(view.container.querySelector('[data-member-memory-body]')).toBeNull()
    expect(view.getByRole('button', { name: '展开 notes' }).getAttribute('aria-expanded')).toBe('false')
    expect(readFile).not.toHaveBeenCalled()
  })

  it('keeps the file name and its two folders, and only spends an ellipsis on longer paths', () => {
    // Positive control: a path that already fits is rendered untouched, so a rule that always truncates cannot pass.
    expect(shownMemoryPath('memory.md')).toBe('memory.md')
    expect(shownMemoryPath('notes/entry.md')).toBe('notes/entry.md')
    expect(shownMemoryPath('a/b/c.md')).toBe('a/b/c.md')
    expect(shownMemoryPath('notes/archive/2026/deep.md')).toBe('…/archive/2026/deep.md')
    expect(shownMemoryPath('a/b/c/d/e.md')).toBe('…/c/d/e.md')
  })

  it('shows that line for a deep file and keeps the whole path on the pointer', async () => {
    const { view } = bench()
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '展开 notes' })))
    fireEvent.click(view.getByRole('button', { name: '展开 archive' }))
    fireEvent.click(view.getByRole('button', { name: '展开 2026' }))
    fireEvent.click(view.getByRole('button', { name: /deep\.md/ }))
    const line = await waitFor(() => {
      const element = view.container.querySelector('[data-memory-content-pane] [data-member-memory-path]')
      expect(element).toBeTruthy()
      return element as HTMLElement
    })
    expect(line.textContent).toBe('…/archive/2026/deep.md')
    expect(line.getAttribute('title')).toBe('notes/archive/2026/deep.md')
  })

  it('names a link with its target and gives it no children', async () => {
    const { view } = bench()
    fireEvent.click(await waitFor(() => view.getByRole('button', { name: '展开 notes' })))
    const link = view.container.querySelector('[data-member-memory-kind="symlink"]')!
    expect(link.textContent).toContain('链接 → /etc/hosts')
    expect(link.querySelector('[data-member-memory-node]')).toBeNull()
  })

  it('says the snapshot is unavailable while the content pane keeps its prompt', async () => {
    const remote = vi.fn(async (): Promise<RemoteResult<AgentTeamMemberMemoryTree>> => ({ ok: false, error: { message: 'no reader' } } as never))
    const { view } = bench(remote)
    await waitFor(() => { expect(view.container.textContent).toContain('暂时读不到私有记忆') })
    expect(view.container.textContent).toContain('在左边点一个文件，这里显示它的内容。')
  })

  it('paints a folder it could not open, and stops claiming how many items it holds', async () => {
    const broken = { ...tree, unreadable: [{ path: 'notes', kind: 'dir' as const, reason: 'permission' as const }] }
    const { view } = bench(vi.fn(async () => ok(broken)))
    const row = await rowOf(view, 'notes')
    const gap = row.querySelector('[data-memory-unreadable]') as HTMLElement
    expect(gap.getAttribute('aria-label')).toBe(zh.memoryUnreadableDir)
    // Positive control: the folder that is still complete keeps its count.
    expect(row.textContent).not.toContain(zh.memberMemoryDirCount.replace('{count}', ''))
    const skills = view.container.querySelector('[data-member-memory-path="skills"]') as HTMLElement
    expect(skills.textContent).toContain('0 项')
  })

  it('names a file that could not be read as a file, and keeps its raw code out of the human sentence', async () => {
    const broken = { ...tree, unreadable: [{ path: 'memory.md', kind: 'file' as const, reason: 'permission' as const, code: 'EACCES' }] }
    const { view } = bench(vi.fn(async () => ok(broken)))
    const row = await rowOf(view, 'memory.md')
    const gap = row.querySelector('[data-memory-unreadable]') as HTMLElement
    expect(gap.getAttribute('aria-label')).toBe(zh.memoryUnreadableFile)
    expect(gap.getAttribute('aria-label')).not.toContain('EACCES')
    expect(selfName(t, broken.unreadable[0]!)).toBe(zh.memoryUnreadableFile)
    const said = selfTip(t, broken.unreadable)
    expect(said).toContain(zh.memoryUnreadableFilePermission)
    expect(said).toContain('EACCES')
  })

  it('counts what was lost under a folder it did open, and says so on that folder', async () => {
    const lost = { ...tree, unreadable: [{ path: 'notes/ghost.md', kind: 'file' as const, reason: 'not-found' as const }] }
    const { view } = bench(vi.fn(async () => ok(lost)))
    const row = await rowOf(view, 'notes')
    const gap = row.querySelector('[data-memory-unreadable]') as HTMLElement
    expect(gap.getAttribute('aria-label')).toBe(zh.memoryUnreadableLostName)
    const said = lostTip(t, lost.unreadable)
    expect(said).toContain('1')
    expect(said).toContain(zh.memoryUnreadableLostMissing)
  })

  it('draws a row for a top-level entry the snapshot never returned, and never calls it empty', async () => {
    const reserved = {
      ...tree,
      entries: tree.entries.filter(entry => entry.path !== 'notes'),
      unreadable: [{ path: 'notes', kind: 'dir' as const, reason: 'permission' as const }],
    }
    const { view } = bench(vi.fn(async () => ok(reserved)))
    const row = await rowOf(view, 'notes')
    expect(row.getAttribute('data-member-memory-reserved')).toBe('')
    expect(row.querySelector('button[aria-expanded]')).toBeNull()
    expect(row.querySelector('[data-memory-unreadable]')?.getAttribute('aria-label')).toBe(zh.memoryUnreadableDir)
    expect(view.container.textContent).not.toContain(zh.memberMemoryEmpty)
  })

  it('stays silent for a tree with nothing in it and nothing unreadable', async () => {
    const empty = { ...tree, entries: [], unreadable: [] }
    const { view } = bench(vi.fn(async () => ok(empty)))
    await waitFor(() => { expect(view.container.textContent).toContain(zh.memberMemoryEmpty) })
    expect(view.container.querySelector('[data-memory-unreadable]')).toBeNull()
  })

  it('hides the count on a folder whose subtree lost something, even on a folder it could list', async () => {
    const deep = { ...tree, unreadable: [{ path: 'notes/archive/ghost.md', kind: 'file' as const, reason: 'not-found' as const }] }
    const { view } = bench(vi.fn(async () => ok(deep)))
    const notes = await rowOf(view, 'notes')
    expect(notes.querySelector('[data-memory-unreadable]')).toBeNull()
    expect(notes.textContent).not.toContain('项')
    const skills = await rowOf(view, 'skills')
    expect(skills.textContent).toContain('0 项')
  })

  it('keeps the error button out of the folder button it belongs to', async () => {
    const broken = { ...tree, unreadable: [{ path: 'notes', kind: 'dir' as const, reason: 'permission' as const }] }
    const { view } = bench(vi.fn(async () => ok(broken)))
    const row = await rowOf(view, 'notes')
    expect(row.querySelectorAll('button button')).toHaveLength(0)
    expect(row.querySelectorAll('button')).toHaveLength(2)
    expect(row.querySelector('button[aria-expanded]')?.textContent).toContain('notes')
    const gap = row.querySelector('[data-memory-unreadable]') as HTMLElement
    expect(gap.getAttribute('aria-label')).toBe(zh.memoryUnreadableDir)
  })

  it('says why on a click, which is the gesture the card was opened for', async () => {
    const broken = { ...tree, unreadable: [{ path: 'notes', kind: 'dir' as const, reason: 'permission' as const }] }
    const { view } = bench(vi.fn(async () => ok(broken)))
    const row = await rowOf(view, 'notes')
    const gap = row.querySelector('[data-memory-unreadable]') as HTMLElement
    fireEvent.click(gap)
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(document.body.textContent).toContain(zh.memoryUnreadableDirPermission)
  })

  it('points a reader at the sentence itself, not only at the warning icon', async () => {
    const broken = { ...tree, unreadable: [{ path: 'notes', kind: 'dir' as const, reason: 'permission' as const }] }
    const { view } = bench(vi.fn(async () => ok(broken)))
    const row = await rowOf(view, 'notes')
    const gap = row.querySelector('[data-memory-unreadable]') as HTMLElement
    expect(gap.getAttribute('aria-describedby'), 'nothing describes the icon before the gesture').toBeNull()
    fireEvent.click(gap)
    await waitFor(() => {
      const described = gap.getAttribute('aria-describedby')
      expect(described, 'the icon is associated with the tip it opened').toBeTruthy()
      expect(document.getElementById(described as string)?.textContent, 'and the tip it names is the reason')
        .toContain(zh.memoryUnreadableDirPermission)
    })
  })

  it('answers a pointer and a keyboard the same way, with the same sentence', async () => {
    const broken = { ...tree, unreadable: [{ path: 'notes', kind: 'dir' as const, reason: 'permission' as const }] }
    const hovered = bench(vi.fn(async () => ok(broken)))
    const hoverGap = (await rowOf(hovered.view, 'notes')).querySelector('[data-memory-unreadable]') as HTMLElement
    fireEvent.mouseOver(hoverGap)
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(document.body.textContent).toContain(zh.memoryUnreadableDirPermission)
    cleanup()

    const focused = bench(vi.fn(async () => ok(broken)))
    const focusGap = (await rowOf(focused.view, 'notes')).querySelector('[data-memory-unreadable]') as HTMLElement
    fireEvent.focus(focusGap)
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(document.body.textContent).toContain(zh.memoryUnreadableDirPermission)
  })
})

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { AgentTeamMemberId, AgentTeamMemberMemoryTree } from '@contexera/dsh-agent-team/types'
import { MemberMemoryTree } from '../src/client/MemberMemoryTree.tsx'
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
        { name: 'probe-link', path: 'notes/probe-link', kind: 'symlink', size: 0, mtime: '2026-12-11T00:00:00.000Z', target: '/etc/hosts' },
      ],
    },
    { name: 'skills', path: 'skills', kind: 'dir', size: 0, mtime: '2026-12-11T00:00:00.000Z', children: [] },
  ],
}

function ok<T>(value: T): RemoteResult<T> { return { ok: true, value } }

afterEach(cleanup)

function bench(remote = vi.fn(async () => ok(tree))) {
  const view = render(<MemberMemoryTree workspaceId={workspaceId} memberId={memberId} memberMemoryFile={vi.fn(async () => ({ ok: true as const, value: { kind: 'found' as const, text: 'body', truncated: false, byteSize: 4 } }))}
      memberMemory={remote as never} t={t} />)
  return { view, remote }
}

describe('MemberMemoryTree: collapsed by default, one snapshot per expand, links never opened', () => {
  it('renders a single collapsed line and asks the Remote for nothing until it is opened', () => {
    const { view, remote } = bench()
    const toggle = view.getByRole('button', { name: /私有记忆/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(remote).not.toHaveBeenCalled()
    expect(view.container.querySelector('[data-member-memory-node]')).toBeNull()
  })

  it('opens a snapshot with the three published categories and no control that could write memory', async () => {
    const { view, remote } = bench()
    fireEvent.click(view.getByRole('button', { name: /私有记忆/ }))
    await waitFor(() => { expect(view.container.querySelector('[data-member-memory-node]')).not.toBeNull() })
    expect(remote).toHaveBeenCalledTimes(1)
    const kinds = [...view.container.querySelectorAll('[data-member-memory-node]')].map(node => node.getAttribute('data-member-memory-kind'))
    expect(kinds).toEqual(['file', 'dir', 'file', 'symlink', 'dir'])
    expect(view.getByRole('button', { name: /私有记忆/ }).getAttribute('aria-expanded')).toBe('true')
    expect(view.container.innerHTML).toContain('私有记忆（3 项）')
    expect(view.container.querySelector('input, textarea')).toBeNull()
  })

  it('names a link with its target and gives it no children', async () => {
    const { view } = bench()
    fireEvent.click(view.getByRole('button', { name: /私有记忆/ }))
    await waitFor(() => { expect(view.container.querySelector('[data-member-memory-kind="symlink"]')).not.toBeNull() })
    const link = view.container.querySelector('[data-member-memory-kind="symlink"]')!
    expect(link.textContent).toContain('链接 → /etc/hosts')
    expect(link.querySelector('[data-member-memory-node]')).toBeNull()
  })

  it('shows the unavailable line when the snapshot cannot be read, and asks once per expand', async () => {
    const remote = vi.fn(async (): Promise<RemoteResult<AgentTeamMemberMemoryTree>> => ({ ok: false, error: { message: 'no reader' } } as never))
    const { view } = bench(remote)
    fireEvent.click(view.getByRole('button', { name: /私有记忆/ }))
    await waitFor(() => { expect(view.container.textContent).toContain('暂时读不到私有记忆') })
    expect(remote).toHaveBeenCalledTimes(1)
  })
})

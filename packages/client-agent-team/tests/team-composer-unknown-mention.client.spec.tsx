// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.setConfig({ testTimeout: 30_000 })
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { AgentTeamClientMemberStatus, AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { TeamDraftStore } from '../src/client/drafts.ts'
import { zh } from '../src/client/locales.ts'
import { TeamComposer } from '../src/client/TeamComposer.tsx'
import { runtimeWithTeam, type MainStreamSeedEntry } from './harness.tsx'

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

function status(handle: string, memberId: string): AgentTeamClientMemberStatus {
  return {
    member: {
      memberId: memberId as AgentTeamMemberId,
      workspaceId: 'workspace:alpha' as never,
      handle,
      description: '',
      presetId: 'team-member',
      state: 'enabled',
    },
    availability: 'active',
    presence: 'available',
    capabilityState: 'applied',
    workspaceIds: ['workspace:alpha' as never],
    sessions: [{ workspaceId: 'workspace:alpha' as never, sessionId: 'session:one' as never, state: 'active', started: true }],
    execution: { workspaceId: 'workspace:alpha' as never, started: true, availability: 'active' as const, presence: 'available' as const },
  }
}

/** The 3191 roster the card was filed against: `www` beside the `e2e-*` seats. */
const roster = [status('www', 'member:www'), status('be2', 'member:be2')]

function mount(options?: { readonly humanName?: string }): ReturnType<typeof render> {
  const drafts = new TeamDraftStore()
  return render(<TeamComposer workspaceId={'workspace:alpha' as never} members={roster} drafts={drafts}
    draftKey={'project:project:one' as never} pending={false} placeholder="" pendingFiles={[]} onSubmit={() => {}} t={t} {...(options?.humanName === undefined ? {} : { humanName: options.humanName })} />)
}

function type(ui: ReturnType<typeof render>, text: string): void {
  const textarea = ui.container.querySelector('textarea') as HTMLTextAreaElement
  textarea.selectionStart = text.length
  textarea.selectionEnd = text.length
  fireEvent.change(textarea, { target: { value: text, selectionStart: text.length, selectionEnd: text.length } })
}

/** The one line that names a handle the roster cannot answer; absent when every authored `@` resolves. */
function unknownLine(ui: ReturnType<typeof render>): string | undefined {
  const line = ui.container.querySelector('[data-team-unknown-mention]')
  return line?.textContent ?? undefined
}

usePinnedBrowserLanguages('zh-CN')

afterEach(cleanup)

describe('TeamComposer unaddressed mention', () => {
  beforeEach(() => { vi.stubGlobal('localStorage', storage()) })

  it('names an authored handle the roster cannot answer, in one visible line', () => {
    const ui = mount()
    expect(unknownLine(ui)).toBeUndefined()
    type(ui, '@nosuchmember 你好')
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
  })

  it('reads an address as prose: only the unaddressed handle beside it is named', () => {
    const ui = mount()
    type(ui, 'a@b.com 是我们的邮箱地址，@nosuchmember 不是')
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
  })

  it('reads a mid-word @ as prose: only the unaddressed handle beside it is named', () => {
    const ui = mount()
    type(ui, 'x@y 这种写法不是提及，@nosuchmember 是')
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
  })

  it('says nothing for a bare @, and still names the unaddressed handle beside it', () => {
    const ui = mount()
    type(ui, '@')
    expect(unknownLine(ui)).toBeUndefined()
    type(ui, '@ 你好，还有 @nosuchmember')
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
  })

  it('says nothing for a roster handle whichever case the author types, and names the one beside it', () => {
    const ui = mount()
    type(ui, '@www 与 @WWW 都在名册，@nosuchmember 不在')
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
    type(ui, '@WWW')
    expect(unknownLine(ui)).toBeUndefined()
  })

  it('reports a finished name that is only a prefix, so silence never covers a truncated handle', () => {
    const ui = mount()
    type(ui, '@ww')
    expect(unknownLine(ui)).toBeUndefined()
    type(ui, '@ww 你好')
    expect(unknownLine(ui)).toBe('@ww 不在本工作区名册，这条只会是普通文本')
  })

  it('leaves the Human and the historic human alias alone, though neither is in `members`', () => {
    const ui = mount({ humanName: 'wzh' })
    type(ui, '@wzh 与 @human 都在这一条里，@nosuchmember 不在')
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
    type(ui, '@human 看一下')
    expect(unknownLine(ui)).toBeUndefined()
  })

  it('says @all reaches nobody, never that the roster lacks that name', () => {
    const ui = mount()
    type(ui, '@all 通知全体处理')
    expect(ui.container.querySelector('[data-team-unknown-mention-all]')?.textContent).toBe('@all 在这个版本不通知任何人；提及只认名册里的 handle')
    expect(unknownLine(ui)).toBeUndefined()
  })

  it('keeps its two failures apart: an unsupported marker reads differently from a name nobody answers', () => {
    const ui = mount()
    type(ui, '@all 与 @nosuchmember 都在这一条里')
    const all = ui.container.querySelector('[data-team-unknown-mention-all]')?.textContent
    const named = unknownLine(ui)
    expect(all).toBe('@all 在这个版本不通知任何人；提及只认名册里的 handle')
    expect(named).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
    expect(all).not.toBe(named)
  })

  it('keeps the delivery preview and the unaddressed line distinguishable', () => {
    const ui = mount()
    type(ui, '@www 看一下')
    expect(ui.container.querySelector('[data-team-notify]')?.textContent).toBe('将通知：@www')
    expect(unknownLine(ui)).toBeUndefined()
    type(ui, '@nosuchmember 看一下')
    expect(ui.container.querySelector('[data-team-notify]')).toBeNull()
    expect(unknownLine(ui)).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
  })
})

describe('TeamComposer unaddressed mention sends anyway', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('localStorage', storage())
  })

  it('posts the message with the unaddressed handle in it and keeps no draft', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1', initialProjects: true, mainStreamEntries: [] })
    fireEvent.click(await b.view.findByRole('button', { name: '# engineering' }))
    await b.view.findByRole('tab', { name: '主对话' })
    const textarea = b.view.getByRole('textbox', { name: '消息内容' }) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '@nosuchmember 这条仍是普通文本' } })
    expect(b.view.container.querySelector('[data-team-unknown-mention]')?.textContent).toBe('@nosuchmember 不在本工作区名册，这条只会是普通文本')
    fireEvent.click(b.view.getByRole('button', { name: '发送' }))
    await waitFor(() => { expect(b.postMainMessage).toHaveBeenCalledTimes(1) })
    expect(b.postMainMessage).toHaveBeenCalledWith(expect.objectContaining({ body: '@nosuchmember 这条仍是普通文本', projectRef: 'project:engineering' }))
    expect(b.startThread).not.toHaveBeenCalled()
    expect(await b.view.findByText('@nosuchmember 这条仍是普通文本')).toBeTruthy()
    expect((b.view.getByRole('textbox', { name: '消息内容' }) as HTMLTextAreaElement).value).toBe('')
    await b.runtime.dispose()
  })
})

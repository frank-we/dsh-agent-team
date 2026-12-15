// @vitest-environment jsdom
/**
 * The tool area's description sentence and its keyword search follow the DSH interface language, while the row's
 * technical name, its declaration, the draft and the submitted choice stay exactly as the Human left them.
 *
 * The bindings under test are the current combination's real declarations (the product handed them over as the
 * translation input), never placeholder fixtures: a same-named row whose declaration changed must keep its own text
 * instead of borrowing this translation.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import type {
  AgentTeamToolCandidateRef,
  AgentTeamToolCatalogOption,
  AgentTeamToolSelectionToken,
} from '@contexera/dsh-agent-team/types'
import type { TeamSidebarProps } from '../src/client/slots.ts'
import { runtimeWithTeam } from './harness.tsx'
import { en, zh, type TeamKey } from '../src/client/locales.ts'
import { toolDescription } from '../src/client/tool-description.ts'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)
beforeEach(() => { localStorage.clear() })

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

/** The real declaration the current combination carries for the built-in `read` tool. */
const readDeclaration = "Read a UTF-8 text file and return line-numbered content."
/** The Chinese sentence the product supplied for that same declaration. */
const readChinese = "读取 UTF-8 文本文件，并返回带行号的内容。"
/** The real declaration the current combination carries for the preset `timer_agent` tool. */
const timerDeclaration = "Manage scheduled timer jobs that fire on a cron schedule (the dsh-timer-agent engine; the same jobs appear in the web GUI「定时任务」panel).\nTwo job kinds: kind='agent' (default) fires a real agent session from a self-contained prompt; kind='command' (普通任务) directly spawns command+args with no AI — use it for scripts that just need a timer.\naction='create' schedules a new job (requires schedule; agent jobs also require prompt — self-contained, scheduled runs get no current-chat context unless session is pinned; command jobs require command instead).\naction='list' shows all jobs; action='update' edits prompt/schedule/name/command/args; action='pause'/'resume' arms/disarms the schedule; action='archive' freezes a job (no schedule fires, no manual runs) and action='restart' un-archives it back to idle; action='remove' deletes; action='run' fires immediately in the background (returns at once).\nschedule syntax: 5-field cron like '0 9 * * *' (min hour day month weekday), OR pass interval_minutes instead for a fixed interval from the last trigger (e.g. every 302 minutes — a cadence a cron grid cannot express), OR pass run_at alone for a ONE-SHOT job that fires once at that instant and archives afterwards (a manual run spends the shot too).\npausing keeps the stored next run time; resuming recomputes it from the last real execution, so runs missed while paused are not replayed.\nsession targeting (agent jobs only): leave both workdir and session empty → each run starts a NEW conversation in the default workspace; pass session=<existing session id> → every run continues that conversation (continuity); pass workdir=<absolute project path> → new sessions run inside that project. For command jobs, workdir is the process cwd.\npreset (agent jobs with new sessions only): the agent-preset id new sessions are composed from (its tools/prompt sections/skills); empty = the deployment default. Ignored when session is pinned.\nScheduled runs execute autonomously with no user present — prompts must not ask questions."
const timerChinese = "管理按定时计划执行的任务，使用 dsh-timer-agent 引擎，与网页「定时任务」面板管理的是同一批任务。\n支持两种任务：kind='agent'（默认）通过真实 Agent 会话执行自包含提示词；kind='command' 直接运行 command 和 args，不经过 AI，适合只需要定时执行的脚本。\naction='create' 创建定时任务，必须提供定时计划；Agent 任务还须提供自包含的 prompt，除非固定 session，否则定时执行不带当前对话上下文；普通命令任务须提供 command。\naction='list' 列出全部任务；update 修改提示词、定时计划、名称、命令或参数；pause/resume 停用或启用定时计划；archive 冻结任务，定时与手动执行都停止，restart 将其从归档恢复为待机；remove 删除；run 立即在后台执行并马上返回。\n定时方式：五段 cron，例如 0 9 * * *，依次为分钟、小时、日期、月份、星期；或用 interval_minutes 指定从上次触发起计算的固定间隔，例如每 302 分钟，这种周期不能用 cron 网格准确表达；或仅用 run_at 指定一次性执行时刻，执行后自动归档，手动运行也会消耗这次执行机会。\n暂停保留已保存的下次执行时间；恢复按上次真实执行时间重算，不补跑暂停期间错过的执行。\n会话目标仅适用于 Agent 任务：workdir 和 session 都为空时，每次在默认工作区新建对话；session 指向已有会话时，每次继续该对话；workdir 为项目绝对路径时，新会话在该项目内运行。普通命令任务的 workdir 是进程工作目录。\npreset 仅适用于新建会话的 Agent 任务，指定新会话的预设插件清单，包括工具、提示与技能；为空使用部署默认值。固定 session 时忽略 preset。\n定时任务在无用户在场时自主执行，提示词不得提出问题。"
/** A keyword that exists only in the Chinese sentence of `read`. */
const chineseKeyword = "行号"

/** A translate function reading one dictionary, shaped exactly like the seat the dialog receives. */
const translator = (dictionary: Readonly<Record<TeamKey, string>>): TeamSidebarProps['t'] =>
  ((key: string) => dictionary[key as TeamKey] ?? key) as TeamSidebarProps['t']
const englishT = translator(en)
const chineseT = translator(zh)

const candidateRef = (value: string): AgentTeamToolCandidateRef => value as AgentTeamToolCandidateRef
const tokenOf = (value: string): AgentTeamToolSelectionToken => value as AgentTeamToolSelectionToken

/** The two real rows the mounted case drives, seeded exactly as the Host reads them. */
const realCurrentOptions = (): readonly AgentTeamToolCatalogOption[] => [
  { kind: 'selectable', name: 'read', description: readDeclaration,
    sourceIdentity: { kind: 'baseline', presetId: 'preset:current-3190', pluginEntryId: 'entry:read' },
    candidateRef: candidateRef('candidate:read'), token: tokenOf('seed-token:read'), baselineDefault: false },
  { kind: 'selectable', name: 'timer_agent', description: timerDeclaration,
    sourceIdentity: { kind: 'pool', rowId: 'official-timer' },
    candidateRef: candidateRef('candidate:timer_agent'), token: tokenOf('seed-token:timer_agent'), baselineDefault: false },
]

async function openEditor(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
  const dialog = await b.view.findByRole('dialog', { name: /成员详情/ }) as HTMLElement
  // The dialog's accessible name carries the Member handle beside its title; a dropped handle reds here.
  expect(dialog.getAttribute('aria-label')).toMatch(/ · @[^ ]+$/)
  return dialog
}

const toolCheckbox = (dialog: HTMLElement, name: string): HTMLInputElement => within(dialog).getByRole('checkbox', { name }) as HTMLInputElement

/** Switch the interface language the way the shipped language row does, without unmounting the dialog. */
const switchLanguage = (b: Bench, id: 'zh' | 'en'): void => {
  act(() => { (b.runtime.ctx as unknown as { locale: { setLocale: (locale: string) => void } }).locale.setLocale(id) })
}

/** One complete run of the same draft: click `read`, optionally switch languages, save, and hand back the request. */
async function saveAfterDrafting(options: { readonly switchLanguages: boolean }): Promise<{ readonly intent: unknown, readonly readCalls: number }> {
  const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
  b.seedToolOptions(realCurrentOptions())
  const dialog = await openEditor(b)
  await waitFor(() => { expect(toolCheckbox(dialog, 'read')).toBeTruthy() })
  fireEvent.click(toolCheckbox(dialog, 'read'))
  if (options.switchLanguages) {
    switchLanguage(b, 'en')
    await waitFor(() => { expect(toolCheckbox(dialog, 'read').checked).toBe(true) })
    switchLanguage(b, 'zh')
    await waitFor(() => { expect(toolCheckbox(dialog, 'read').checked).toBe(true) })
  }
  fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
  await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
  const intent = structuredClone(b.submitMemberToolSelection.mock.calls[0]![0].intent)
  const readCalls = b.memberToolOptions.mock.calls.length
  await b.runtime.dispose()
  return { intent, readCalls }
}

describe('tool description language', () => {
  it('prints the current combination`s real declarations in both languages and leaves the row untouched', () => {
    const option = { name: 'timer_agent', description: timerDeclaration }
    const before = structuredClone(option)
    expect(toolDescription(option, englishT)).toBe(timerDeclaration)
    expect(toolDescription(option, chineseT)).toBe(timerChinese)
    expect(option).toEqual(before)
    expect(toolDescription({ name: 'read', description: readDeclaration }, englishT)).toBe(readDeclaration)
    expect(toolDescription({ name: 'read', description: readDeclaration }, chineseT)).toBe(readChinese)
  })

  it('keeps the declaration itself when the same name now declares something else', () => {
    const changed = 'a different definition of the same name'
    expect(toolDescription({ name: 'read', description: changed }, chineseT)).toBe(changed)
    expect(toolDescription({ name: 'read', description: changed }, englishT)).toBe(changed)
  })

  it('keeps the existing no-description sentence for an empty original, whoever the tool is', () => {
    expect(toolDescription({ name: 'team_inbox', description: '' }, chineseT)).toBe('（无描述）')
    expect(toolDescription({ name: 'team_inbox', description: '' }, englishT)).toBe('(no description)')
    expect(toolDescription({ name: 'read', description: '' }, chineseT)).toBe('（无描述）')
  })

  it('keeps the original text of a name this build samples nothing for, every Object prototype name included', () => {
    // The whole class, enumerated from `Object.prototype` rather than listed by hand: a plain lookup table answers every
    // one of these for an unsampled tool name, and a row is obligated to keep its own text instead of throwing over the
    // name the Host happened to declare. One example would leave the other names unguarded.
    const inherited = Object.getOwnPropertyNames(Object.prototype)
    expect(inherited.length).toBeGreaterThan(10)
    for (const name of inherited) {
      const declaration = `a real declaration of ${name}, not a table member`
      expect(toolDescription({ name, description: declaration }, chineseT)).toBe(declaration)
      expect(toolDescription({ name, description: declaration }, englishT)).toBe(declaration)
    }
    // An ordinary unsampled name is the control: without it, an implementation that answered `undefined` for every
    // unknown name and rendered some default would still pass the class above.
    expect(toolDescription({ name: 'no_such_tool', description: 'unsampled declaration' }, chineseT)).toBe('unsampled declaration')
  })

  it('covers every handed-over declaration by name and full original text, not by name alone', () => {
    // Every key this build carries resolves for its own name, and its English value is the declaration it was sampled
    // from — the same text the catalog row carries. A key that stopped matching its name would fall back to the
    // declaration and fail here.
    const cases: readonly (readonly [string, TeamKey])[] = 
      [['working_directory', 'toolDescriptionWorkingDirectory'],
        ['read', 'toolDescriptionRead'],
        ['write', 'toolDescriptionWrite'],
        ['edit', 'toolDescriptionEdit'],
        ['glob', 'toolDescriptionGlob'],
        ['grep', 'toolDescriptionGrep'],
        ['job_output', 'toolDescriptionJobOutput'],
        ['job_list', 'toolDescriptionJobList'],
        ['job_kill', 'toolDescriptionJobKill'],
        ['skill', 'toolDescriptionSkill'],
        ['web_search', 'toolDescriptionWebSearch'],
        ['web_fetch', 'toolDescriptionWebFetch'],
        ['bash', 'toolDescriptionBash'],
        ['read_image', 'toolDescriptionReadImage'],
        ['terminal_open', 'toolDescriptionTerminalOpen'],
        ['terminal_send', 'toolDescriptionTerminalSend'],
        ['terminal_read', 'toolDescriptionTerminalRead'],
        ['terminal_signal', 'toolDescriptionTerminalSignal'],
        ['terminal_close', 'toolDescriptionTerminalClose'],
        ['terminal_list', 'toolDescriptionTerminalList'],
        ['create_worktree', 'toolDescriptionCreateWorktree'],
        ['session_search', 'toolDescriptionSessionSearch'],
        ['session_event_search', 'toolDescriptionSessionEventSearch'],
        ['session_trace', 'toolDescriptionSessionTrace'],
        ['session_event_trace', 'toolDescriptionSessionEventTrace'],
        ['session_event_read', 'toolDescriptionSessionEventRead'],
        ['ralph', 'toolDescriptionRalph'],
        ['compact_now', 'toolDescriptionCompactNow'],
        ['context_status', 'toolDescriptionContextStatus'],
        ['timer_agent', 'toolDescriptionTimerAgent'],
        ['todo_write', 'toolDescriptionTodoWrite'],
        ['todo_write', 'toolDescriptionTodoWriteParallel']] as const
    for (const [name, key] of cases) {
      expect(toolDescription({ name, description: en[key] }, chineseT)).toBe(zh[key])
      expect(toolDescription({ name, description: en[key] }, englishT)).toBe(en[key])
    }
    // The two current `todo_write` wordings both exist and stay distinct.
    expect(zh.toolDescriptionTodoWrite).not.toBe(zh.toolDescriptionTodoWriteParallel)
  })

  it('opens the tool area over a row named after an Object prototype member instead of crashing the slot', async () => {
    // The consequence that made this worth fixing: the rendering and the search both go through the same lookup, so a
    // name the table answers by prototype took the whole sidebar slot down with it and left the dialog unopenable.
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const ownWords = 'a declaration carried for a tool named after a prototype member'
    b.seedToolOptions([
      ...realCurrentOptions(),
      { kind: 'selectable', name: 'constructor', description: ownWords,
        sourceIdentity: { kind: 'pool', rowId: 'official-constructor' },
        candidateRef: candidateRef('candidate:constructor'), token: tokenOf('seed-token:constructor'), baselineDefault: false },
    ])
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'constructor')).toBeTruthy() })
    // Both rows stand: the translated one in Chinese and the prototype-named one in its own words.
    expect(within(dialog).getByText(readChinese)).toBeTruthy()
    expect(within(dialog).getByText(ownWords)).toBeTruthy()
    // The search walks the same guarded lookup, so its own words still find the row.
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'prototype member' } })
    await waitFor(() => { expect(within(dialog).getByRole('checkbox', { name: 'constructor' })).toBeTruthy() })
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '' } })
    await b.runtime.dispose()
  })

  it('keeps the shown sentence and its search on the same language, without re-authorizing or resubmitting', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const seeded = realCurrentOptions()
    b.seedToolOptions(seeded)
    const dialog = await openEditor(b)
    await waitFor(() => { expect(toolCheckbox(dialog, 'read')).toBeTruthy() })
    const payloadBefore = structuredClone(b.seedToolOptionsSnapshot())
    // The Chinese interface opens on the supplied Chinese sentence, and its keyword finds the row.
    expect(within(dialog).getByText(readChinese)).toBeTruthy()
    fireEvent.click(toolCheckbox(dialog, 'read'))
    const requestsBefore = b.submitMemberToolSelection.mock.calls.length
    // The dialog's own read (twice, as the editor opens and settles) is the whole authorization traffic; the count
    // below pins that switching the language adds none.
    const readsBefore = b.memberToolOptions.mock.calls.length

    switchLanguage(b, 'en')
    await waitFor(() => { expect(within(dialog).getByText(readDeclaration)).toBeTruthy() })
    expect(within(dialog).queryByText(readChinese)).toBeNull()
    expect(toolCheckbox(dialog, 'read').checked).toBe(true)

    switchLanguage(b, 'zh')
    await waitFor(() => { expect(within(dialog).getByText(readChinese)).toBeTruthy() })
    expect(toolCheckbox(dialog, 'read').checked).toBe(true)

    // The keyword matches what is on screen, so a Chinese reader can find the row they can see — and the English
    // declaration underneath it no longer matches, because it is no longer the sentence on screen.
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: chineseKeyword } })
    await waitFor(() => { expect(within(dialog).getByRole('checkbox', { name: 'read' })).toBeTruthy() })
    expect(within(dialog).queryByText('没有匹配的工具')).toBeNull()
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'line-numbered' } })
    await waitFor(() => { expect(within(dialog).getByText('没有匹配的工具')).toBeTruthy() })
    expect(within(dialog).queryByRole('checkbox', { name: 'read' })).toBeNull()
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: chineseKeyword } })
    await waitFor(() => { expect(within(dialog).getByRole('checkbox', { name: 'read' })).toBeTruthy() })
    // The technical name still finds the row in either language.
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: 'timer_agent' } })
    await waitFor(() => { expect(within(dialog).getByRole('checkbox', { name: 'timer_agent' })).toBeTruthy() })
    fireEvent.change(within(dialog).getByRole('searchbox'), { target: { value: '' } })

    // Switching the language is not an authorization event: the catalog read count and the seeded snapshot stand.
    expect(b.submitMemberToolSelection.mock.calls).toHaveLength(requestsBefore)
    expect(b.memberToolOptions.mock.calls).toHaveLength(readsBefore)
    expect(b.seedToolOptionsSnapshot()).toEqual(payloadBefore)

    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }))
    await waitFor(() => { expect(b.submitMemberToolSelection).toHaveBeenCalledTimes(1) })
    const intent = structuredClone(b.submitMemberToolSelection.mock.calls[0]![0].intent)
    await b.runtime.dispose()

    // The same draft submitted by the same clicks gives the same choice whether or not the language was switched.
    const control = await saveAfterDrafting({ switchLanguages: false })
    expect(intent).toEqual(control.intent)
    expect(control.intent).toEqual(intent)
  })
})

import { useCallback, useEffect, useState } from 'react'
import type { AgentTeamMemberId, AgentTeamTaskBoardItem, AgentTeamThreadHistory, AgentTeamThreadRef } from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import type { TeamDraftKey } from './drafts.ts'
import { formatAbsoluteTime, formatInboxTime, plainGist, taskStatusDot } from './team-formatters.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import { BoardCardFoot } from './BoardCardFoot.tsx'
import projectCss from './project.module.css'
import css from './conversation.module.css'

const columns = [
  { key: 'todo', label: 'taskStatusTodo' },
  { key: 'in_progress', label: 'taskStatusInProgress' },
  { key: 'in_review', label: 'taskStatusInReview' },
] as const

/** The window a card reads to find the last mention; a Thread longer than this shows no line rather than a guess. */
const MENTION_WINDOW = 50

type TeamLastMention = 'unreadable' | { readonly names: readonly string[]; readonly occurredAt: string }

function lastMentionOf(history: AgentTeamThreadHistory): { readonly mentions: readonly AgentTeamMemberId[]; readonly occurredAt: string } | undefined {
  for (let index = history.facts.length - 1; index >= 0; index -= 1) {
    const fact = history.facts[index]!
    if (fact.kind === 'message' && fact.mentions.length > 0) return { mentions: fact.mentions, occurredAt: fact.message.occurredAt }
  }
  return undefined
}

export function TeamTaskBoardPage({ useWorkspaces, loadTaskBoard, loadThreadHistory, loadMembers, drafts, subscribeChanges, selectWorkspace, selectThread, humanName, t }: Pick<TeamConversationProps, 'useWorkspaces' | 'loadTaskBoard' | 'loadThreadHistory' | 'loadMembers' | 'drafts' | 'subscribeChanges' | 'selectWorkspace' | 'selectThread' | 't'> & { readonly humanName: string }) {
  const workspaces = useWorkspaces(state => state.items)
  const [items, setItems] = useState<readonly AgentTeamTaskBoardItem[]>()
  // The reader the boards are relative to, so a card can say 「你负责」 the way the Project board does.
  const [humanMemberId, setHumanMemberId] = useState<AgentTeamMemberId>()
  const [memberNames, setMemberNames] = useState<ReadonlyMap<AgentTeamMemberId, string>>(new Map())
  const [mentions, setMentions] = useState<ReadonlyMap<AgentTeamThreadRef, TeamLastMention>>(new Map())
  const [error, setError] = useState<string>()
  const nameOf = useCallback((memberId: AgentTeamMemberId): string => memberId === humanMemberId ? humanName : (memberNames.get(memberId) ?? memberId), [humanMemberId, humanName, memberNames])
  const refresh = useCallback(async () => {
    const results = await Promise.all(workspaces.map(async workspace => loadTaskBoard({ workspaceId: workspace.workspaceId })))
    const failed = results.find(result => !result.ok)
    setError(failed?.ok === false ? failed.error.message : undefined)
    if (failed === undefined) {
      setItems(results.flatMap(result => result.ok ? result.value.open : []).sort((a, b) => b.lastActivitySequence - a.lastActivitySequence))
      const first = results.find(result => result.ok)
      setHumanMemberId(first !== undefined && first.ok ? first.value.humanMemberId : undefined)
      const rosters = await Promise.all(workspaces.map(async workspace => loadMembers({ workspaceId: workspace.workspaceId })))
      setMemberNames(new Map(rosters.flatMap(result => result.ok ? result.value.map(status => [status.member.memberId, status.member.handle] as const) : [])))
    }
  }, [loadMembers, loadTaskBoard, workspaces])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => subscribeChanges(undefined, update => { if (update.type === 'changed') void refresh() }), [refresh, subscribeChanges])
  useEffect(() => {
    if (items === undefined) return
    let live = true
    void Promise.all(items.map(async (item): Promise<readonly [AgentTeamThreadRef, TeamLastMention] | undefined> => {
      const result = await loadThreadHistory({ workspaceId: item.workspaceId, threadRef: item.threadRef, limit: MENTION_WINDOW })
      if (!result.ok) return [item.threadRef, 'unreadable' as const] as const
      const found = lastMentionOf(result.value)
      return found === undefined ? undefined : [item.threadRef, { names: found.mentions.map(nameOf), occurredAt: found.occurredAt }] as const
    })).then(entries => {
      if (live) setMentions(new Map(entries.filter(entry => entry !== undefined)))
    })
    return () => { live = false }
  }, [items, loadThreadHistory, nameOf])
  const open = (item: AgentTeamTaskBoardItem): void => { selectWorkspace(item.workspaceId); selectThread(item.threadRef, item.projectRef, item.task.taskRef, item.taskNumber) }
  const prefill = (item: AgentTeamTaskBoardItem, key: 'nudgeDraft' | 'remindDraft'): void => {
    const draftKey = `thread:${item.threadRef}` as TeamDraftKey
    if (drafts.getSnapshot(draftKey).draft === '') {
      const target = mentions.get(item.threadRef)
      const name = target === undefined || target === 'unreadable' ? undefined : target.names[0]
      drafts.writeDraft(draftKey, name === undefined ? t(key).replace('@{name} ', '') : t(key, { name }))
    }
    open(item)
  }
  return <main className={css.surface} data-team-task-board>
    <div className={`${css.surfaceHeader} ${css.surfaceHeaderStacked}`}><header className={css.headerRow}><div className={css.headerCopy}><h1>{t('taskBoard')}</h1><p>{t('taskBoardHint')}</p></div></header></div>
    <section className={projectCss.board}>
      {error !== undefined && <p className={css.error} role="alert">{error}</p>}
      {items === undefined && error === undefined && <div className={css.emptySurface}><p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('boardLoading')}</p></div>}
      {items !== undefined && items.length === 0 && <div className={css.emptySurface}><div className={css.emptyState}><strong>{t('taskBoardEmpty')}</strong><span>{t('taskBoardEmptyHint')}</span></div></div>}
      {items !== undefined && items.length > 0 && <div className={projectCss.boardColumns}>{columns.map(column => {
        const columnItems = items.filter(item => item.task.status === column.key)
        return <div className={projectCss.boardColumn} key={column.key}><div className={projectCss.boardColumnHead}>{t(column.label)}<span className={projectCss.boardColumnCount}>{columnItems.length}</span></div>{columnItems.map(item => {
          const mention = mentions.get(item.threadRef)
          return <div key={item.task.taskRef} className={projectCss.boardCardStack}>
            <button type="button" className={projectCss.boardCard} onClick={() => open(item)}><span className={projectCss.boardCardNum}><TeamStateDot size={8} state={taskStatusDot(item.task.status)} />{t('taskLabel', { number: item.taskNumber })}{item.needsAcceptance && <span className={projectCss.boardAcceptBadge}>{t('boardNeedsAcceptance')}</span>}</span><span className={projectCss.boardCardTitle}>{item.projectName}: {plainGist(item.subject)}</span>{mention !== undefined && <span className={projectCss.boardCardMention} data-last-mention>{mention === 'unreadable' ? t('boardLastMentionUnreadable') : <time dateTime={mention.occurredAt} title={formatAbsoluteTime(mention.occurredAt)}>{t('boardLastMention', { names: mention.names.join('、'), time: formatInboxTime(mention.occurredAt, t) })}</time>}</span>}<BoardCardFoot item={item} human={undefined} humanMemberId={humanMemberId} t={t} /></button>
            <div className={projectCss.boardCardActions}><button type="button" className={projectCss.boardCardAction} onClick={() => open(item)}>{t('boardDispatch')}</button><button type="button" className={projectCss.boardCardAction} onClick={() => prefill(item, 'nudgeDraft')}>{t('boardNudge')}</button><button type="button" className={projectCss.boardCardAction} onClick={() => prefill(item, 'remindDraft')}>{t('boardRemind')}</button></div>
          </div>
        })}</div>
      })}</div>}
    </section>
  </main>
}

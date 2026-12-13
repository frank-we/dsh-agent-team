import { useCallback, useEffect, useState } from 'react'
import type { AgentTeamMemberId, AgentTeamTaskBoardItem, AgentTeamThreadHistory, AgentTeamThreadRef } from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import type { TeamDraftKey } from './drafts.ts'
import { formatAbsoluteTime, formatInboxTime, plainGist, taskStatusDot } from './team-formatters.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import { BoardCardFoot } from './BoardCardFoot.tsx'
import { mintRequestId } from './requests.ts'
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

export function TeamTaskBoardPage({ useWorkspaces, loadTaskBoard, loadThreadHistory, loadMembers, drafts, subscribeChanges, selectWorkspace, selectThread, humanName, reply, t }: Pick<TeamConversationProps, 'useWorkspaces' | 'loadTaskBoard' | 'loadThreadHistory' | 'loadMembers' | 'drafts' | 'subscribeChanges' | 'selectWorkspace' | 'selectThread' | 'reply' | 't'> & { readonly humanName: string }) {
  const workspaces = useWorkspaces(state => state.items)
  const [items, setItems] = useState<readonly AgentTeamTaskBoardItem[]>()
  // The reader the boards are relative to, so a card can say 「你负责」 the way the Project board does.
  const [humanMemberId, setHumanMemberId] = useState<AgentTeamMemberId>()
  const [memberNames, setMemberNames] = useState<ReadonlyMap<AgentTeamMemberId, string>>(new Map())
  const [rosters, setRosters] = useState<ReadonlyMap<string, readonly { readonly memberId: AgentTeamMemberId; readonly handle: string }[]>>(new Map())
  const [dispatching, setDispatching] = useState<AgentTeamThreadRef>()
  const [revisions, setRevisions] = useState<ReadonlyMap<AgentTeamThreadRef, number>>(new Map())
  const [sending, setSending] = useState<ReadonlySet<AgentTeamThreadRef>>(new Set())
  const [chosen, setChosen] = useState<ReadonlyMap<AgentTeamThreadRef, string>>(new Map())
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
      setRosters(new Map(workspaces.map((workspace, index) => [String(workspace.workspaceId), rosters[index]?.ok === true ? rosters[index].value.map(status => ({ memberId: status.member.memberId, handle: status.member.handle })) : []] as const)))
    }
  }, [loadMembers, loadTaskBoard, workspaces])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => subscribeChanges(undefined, update => { if (update.type === 'changed') void refresh() }), [refresh, subscribeChanges])
  useEffect(() => {
    if (items === undefined) return
    let live = true
    const nextRevisions = new Map<AgentTeamThreadRef, number>()
    void Promise.all(items.map(async (item): Promise<readonly [AgentTeamThreadRef, TeamLastMention] | undefined> => {
      const result = await loadThreadHistory({ workspaceId: item.workspaceId, threadRef: item.threadRef, limit: MENTION_WINDOW })
      if (!result.ok) return [item.threadRef, 'unreadable' as const] as const
      nextRevisions.set(item.threadRef, result.value.thread.revision)
      const found = lastMentionOf(result.value)
      return found === undefined ? undefined : [item.threadRef, { names: found.mentions.map(nameOf), occurredAt: found.occurredAt }] as const
    })).then(entries => {
      if (!live) return
      setMentions(new Map(entries.filter(entry => entry !== undefined)))
      setRevisions(new Map(nextRevisions))
    })
    return () => { live = false }
  }, [items, loadThreadHistory, nameOf])
  const open = (item: AgentTeamTaskBoardItem): void => { selectWorkspace(item.workspaceId); selectThread(item.threadRef, item.projectRef, item.task.taskRef, item.taskNumber) }
  const send = (item: AgentTeamTaskBoardItem, key: 'nudgeDraft' | 'remindDraft' | 'dispatchDraft', chosen?: string): void => {
    if (sending.has(item.threadRef)) return
    const revision = revisions.get(item.threadRef)
    if (revision === undefined) {
      setError(t('boardSendUnavailable'))
      return
    }
    const target = chosen === undefined ? mentions.get(item.threadRef) : undefined
    const name = chosen ?? (target === undefined || target === 'unreadable' ? undefined : target.names[0])
    const body = name === undefined ? t(key).replace('@{name} ', '') : t(key, { name: name.replace(/^@/, '') })
    setError(undefined)
    setSending(current => new Set(current).add(item.threadRef))
    void reply({ requestId: mintRequestId(), workspaceId: item.workspaceId, threadRef: item.threadRef, body, baseRevision: revision }).then(result => {
      setSending(current => { const next = new Set(current); next.delete(item.threadRef); return next })
      if (!result.ok) {
        setError(t('boardSendFailed'))
        return
      }
      const value = result.value
      if (value.kind === 'committed') {
        setRevisions(current => new Map(current).set(item.threadRef, value.thread.revision))
        setDispatching(undefined)
        setChosen(current => { const next = new Map(current); next.delete(item.threadRef); return next })
        return
      }
      if (value.kind === 'stale_revision') {
        setRevisions(current => new Map(current).set(item.threadRef, value.revision))
        setError(t('boardSendStale'))
        return
      }
      if (value.kind === 'unread_required') {
        setRevisions(current => new Map(current).set(item.threadRef, value.revision))
        setError(t('boardSendUnread', { count: value.unreadCount }))
        return
      }
      setError(t('boardSendFailed'))
    }, (cause: unknown) => {
      setSending(current => { const next = new Set(current); next.delete(item.threadRef); return next })
      setError(t('boardSendFailed'))
    })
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
            <div className={projectCss.boardCardActions}><button type="button" className={projectCss.boardCardAction} disabled={sending.has(item.threadRef)} onClick={() => { setDispatching(item.threadRef) }}>{t('boardDispatch')}</button>
            {dispatching === item.threadRef && <div role="group" aria-label={t('boardDispatchPick')} data-board-dispatch-picker="">
              {(rosters.get(String(item.workspaceId)) ?? []).map(member => <button key={member.memberId} type="button" aria-pressed={chosen.get(item.threadRef) === member.handle} className={projectCss.boardCardAction} disabled={sending.has(item.threadRef)} onClick={() => { setChosen(current => new Map(current).set(item.threadRef, member.handle)); send(item, 'dispatchDraft', member.handle) }}>{member.handle.replace(/^@/, '')}</button>)}
            </div>}<button type="button" className={projectCss.boardCardAction} disabled={sending.has(item.threadRef)} onClick={() => { send(item, 'nudgeDraft') }}>{t('boardNudge')}</button>{item.task.accountable === humanMemberId ? null : <button type="button" className={projectCss.boardCardAction} disabled={sending.has(item.threadRef)} onClick={() => { send(item, 'remindDraft') }}>{t('boardRemind')}</button>}</div>
          </div>
        })}</div>
      })}</div>}
    </section>
  </main>
}

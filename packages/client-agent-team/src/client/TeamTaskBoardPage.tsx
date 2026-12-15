import { useCallback, useEffect, useState } from 'react'
import type { AgentTeamMemberId, AgentTeamTaskBoardItem } from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import { formatAbsoluteTime, formatInboxTime, plainGist, taskStatusDot } from './team-formatters.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import { BoardCardActions, canBeAddressed, useBoardCardActions } from './BoardCardActions.tsx'
import { BoardCardFoot } from './BoardCardFoot.tsx'
import projectCss from './project.module.css'
import css from './conversation.module.css'

const columns = [
  { key: 'todo', label: 'taskStatusTodo' },
  { key: 'in_progress', label: 'taskStatusInProgress' },
  { key: 'in_review', label: 'taskStatusInReview' },
] as const

export function TeamTaskBoardPage({ useWorkspaces, loadTaskBoard, loadThreadHistory, loadMembers, drafts, subscribeChanges, selectWorkspace, selectThread, humanName, reply, t }: Pick<TeamConversationProps, 'useWorkspaces' | 'loadTaskBoard' | 'loadThreadHistory' | 'loadMembers' | 'drafts' | 'subscribeChanges' | 'selectWorkspace' | 'selectThread' | 'reply' | 't'> & { readonly humanName: string }) {
  const workspaces = useWorkspaces(state => state.items)
  const [items, setItems] = useState<readonly AgentTeamTaskBoardItem[]>()
  // The reader the boards are relative to, so a card can say 「你负责」 the way the Project board does.
  const [humanMemberId, setHumanMemberId] = useState<AgentTeamMemberId>()
  const [memberNames, setMemberNames] = useState<ReadonlyMap<AgentTeamMemberId, string>>(new Map())
  const [rosters, setRosters] = useState<ReadonlyMap<string, readonly { readonly memberId: AgentTeamMemberId; readonly handle: string }[]>>(new Map())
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
      setRosters(new Map(workspaces.map((workspace, index) => [String(workspace.workspaceId), rosters[index]?.ok === true ? rosters[index].value.filter(canBeAddressed).map(status => ({ memberId: status.member.memberId, handle: status.member.handle })) : []] as const)))
    }
  }, [loadMembers, loadTaskBoard, workspaces])
  useEffect(() => { void refresh() }, [refresh])
  useEffect(() => subscribeChanges(undefined, update => { if (update.type === 'changed') void refresh() }), [refresh, subscribeChanges])
  const open = (item: AgentTeamTaskBoardItem): void => { selectWorkspace(item.workspaceId); selectThread(item.threadRef, item.projectRef, item.task.taskRef, item.taskNumber, { returnTo: 'board' }) }
  const actions = useBoardCardActions({ items, rosters, humanMemberId, nameOf, loadThreadHistory, reply, reveal: open, t })
  const notice = error ?? actions.error ?? actions.unreached
  return <main className={css.surface} data-team-task-board>
    <div className={`${css.surfaceHeader} ${css.surfaceHeaderStacked}`}><header className={css.headerRow}><div className={css.headerCopy}><h1>{t('taskBoard')}</h1><p>{t('taskBoardHint')}</p></div></header></div>
    <section className={projectCss.board}>
      {notice !== undefined && <p className={css.error} role="alert">{notice}</p>}
      {items === undefined && error === undefined && <div className={css.emptySurface}><p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('boardLoading')}</p></div>}
      {items !== undefined && items.length === 0 && <div className={css.emptySurface}><div className={css.emptyState}><strong>{t('taskBoardEmpty')}</strong><span>{t('taskBoardEmptyHint')}</span></div></div>}
      {items !== undefined && items.length > 0 && <div className={projectCss.boardColumns}>{columns.map(column => {
        const columnItems = items.filter(item => item.task.status === column.key)
        return <div className={projectCss.boardColumn} key={column.key}><div className={projectCss.boardColumnHead}>{t(column.label)}<span className={projectCss.boardColumnCount}>{columnItems.length}</span></div>{columnItems.map(item => {
          const mention = actions.mentions.get(item.threadRef)
          return <div key={item.task.taskRef} className={projectCss.boardCardStack}>
            <button type="button" className={projectCss.boardCard} onClick={() => open(item)}><span className={projectCss.boardCardNum}><TeamStateDot size={8} state={taskStatusDot(item.task.status)} />{t('taskLabel', { number: item.taskNumber })}{item.needsAcceptance && <span className={projectCss.boardAcceptBadge}>{t('boardNeedsAcceptance')}</span>}</span><span className={projectCss.boardCardTitle}>{item.projectName}: {plainGist(item.subject)}</span>{mention !== undefined && <span className={projectCss.boardCardMention} data-last-mention>{mention === 'unreadable' ? t('boardLastMentionUnreadable') : <time dateTime={mention.occurredAt} title={formatAbsoluteTime(mention.occurredAt)}>{t('boardLastMention', { names: mention.names.join('、'), time: formatInboxTime(mention.occurredAt, t) })}</time>}</span>}<BoardCardFoot item={item} human={undefined} humanMemberId={humanMemberId} t={t} /></button>
            <BoardCardActions item={item} actions={actions} t={t} />
          </div>
        })}</div>
      })}</div>}
    </section>
  </main>
}

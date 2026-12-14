import { useEffect, useState } from 'react'
import type {
  AgentTeamMemberId,
  AgentTeamTaskBoardItem,
  AgentTeamThreadHistory,
  AgentTeamThreadRef,
} from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import { mintRequestId } from './requests.ts'
import projectCss from './project.module.css'

const MENTION_WINDOW = 50

export type TeamLastMention = 'unreadable' | { readonly names: readonly string[]; readonly occurredAt: string }

export interface BoardRosterMember {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

function lastMentionOf(history: AgentTeamThreadHistory): { readonly mentions: readonly AgentTeamMemberId[]; readonly occurredAt: string } | undefined {
  for (let index = history.facts.length - 1; index >= 0; index -= 1) {
    const fact = history.facts[index]!
    if (fact.kind === 'message' && fact.mentions.length > 0) return { mentions: fact.mentions, occurredAt: fact.message.occurredAt }
  }
  return undefined
}

export interface BoardCardActionsState {
  readonly sending: ReadonlySet<AgentTeamThreadRef>
  readonly dispatching: AgentTeamThreadRef | undefined
  readonly chosen: ReadonlyMap<AgentTeamThreadRef, string>
  readonly mentions: ReadonlyMap<AgentTeamThreadRef, TeamLastMention>
  readonly error: string | undefined
  readonly humanMemberId: AgentTeamMemberId | undefined
  readonly rosterOf: (item: AgentTeamTaskBoardItem) => readonly BoardRosterMember[]
  readonly openPicker: (item: AgentTeamTaskBoardItem) => void
  readonly dispatchTo: (item: AgentTeamTaskBoardItem, handle: string) => void
  readonly nudge: (item: AgentTeamTaskBoardItem) => void
  readonly remind: (item: AgentTeamTaskBoardItem) => void
}

export function useBoardCardActions({ items, rosters, humanMemberId, nameOf, loadThreadHistory, reply, reveal, t }: {
  readonly items: readonly AgentTeamTaskBoardItem[] | undefined
  readonly rosters: ReadonlyMap<string, readonly BoardRosterMember[]>
  readonly humanMemberId: AgentTeamMemberId | undefined
  readonly nameOf: (memberId: AgentTeamMemberId) => string
  readonly loadThreadHistory: TeamConversationProps['loadThreadHistory']
  readonly reply: TeamConversationProps['reply']
  readonly reveal: (item: AgentTeamTaskBoardItem) => void
  readonly t: TeamConversationProps['t']
}): BoardCardActionsState {
  const [revisions, setRevisions] = useState<ReadonlyMap<AgentTeamThreadRef, number>>(new Map())
  const [sending, setSending] = useState<ReadonlySet<AgentTeamThreadRef>>(new Set())
  const [dispatching, setDispatching] = useState<AgentTeamThreadRef>()
  const [chosen, setChosen] = useState<ReadonlyMap<AgentTeamThreadRef, string>>(new Map())
  const [mentions, setMentions] = useState<ReadonlyMap<AgentTeamThreadRef, TeamLastMention>>(new Map())
  const [error, setError] = useState<string>()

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

  const send = (item: AgentTeamTaskBoardItem, key: 'nudgeDraft' | 'remindDraft' | 'dispatchDraft', address?: string): void => {
    if (sending.has(item.threadRef)) return
    const revision = revisions.get(item.threadRef)
    if (revision === undefined) {
      setError(t('boardSendUnavailable'))
      return
    }
    const target = address === undefined ? mentions.get(item.threadRef) : undefined
    const name = address ?? (target === undefined || target === 'unreadable' ? undefined : target.names[0])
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
        reveal(item)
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
    }, () => {
      setSending(current => { const next = new Set(current); next.delete(item.threadRef); return next })
      setError(t('boardSendFailed'))
    })
  }

  return {
    sending,
    dispatching,
    chosen,
    mentions,
    error,
    humanMemberId,
    rosterOf: item => rosters.get(String(item.workspaceId)) ?? [],
    openPicker: item => { setDispatching(item.threadRef) },
    dispatchTo: (item, handle) => {
      setChosen(current => new Map(current).set(item.threadRef, handle))
      send(item, 'dispatchDraft', handle)
    },
    nudge: item => { send(item, 'nudgeDraft') },
    remind: item => { send(item, 'remindDraft') },
  }
}

export function BoardCardActions({ item, actions, t }: {
  readonly item: AgentTeamTaskBoardItem
  readonly actions: BoardCardActionsState
  readonly t: TeamConversationProps['t']
}) {
  const busy = actions.sending.has(item.threadRef)
  return <div className={projectCss.boardCardActions}>
    <button type="button" className={projectCss.boardCardAction} disabled={busy} onClick={() => { actions.openPicker(item) }}>{t('boardDispatch')}</button>
    {actions.dispatching === item.threadRef && <div role="group" aria-label={t('boardDispatchPick')} data-board-dispatch-picker="">
      {actions.rosterOf(item).map(member => <button key={member.memberId} type="button" aria-pressed={actions.chosen.get(item.threadRef) === member.handle} className={projectCss.boardCardAction} disabled={busy} onClick={() => { actions.dispatchTo(item, member.handle) }}>{member.handle.replace(/^@/, '')}</button>)}
    </div>}
    <button type="button" className={projectCss.boardCardAction} disabled={busy} onClick={() => { actions.nudge(item) }}>{t('boardNudge')}</button>
    {item.task.accountable === actions.humanMemberId ? null : <button type="button" className={projectCss.boardCardAction} disabled={busy} onClick={() => { actions.remind(item) }}>{t('boardRemind')}</button>}
  </div>
}

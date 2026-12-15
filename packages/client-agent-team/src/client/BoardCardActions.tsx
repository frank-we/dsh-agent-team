import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, MenuSurface, useAnchoredPosition, useDismissOnOutsidePointer } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamMemberId,
  AgentTeamTaskBoardItem,
  AgentTeamThreadHistory,
  AgentTeamThreadRef,
} from '@contexera/dsh-agent-team/types'
import type { TeamConversationProps } from './slots.ts'
import { mintRequestId } from './requests.ts'
import projectCss from './project.module.css'

const MENTION_WINDOW = 50
const NO_CHOICE: ReadonlySet<string> = new Set()
const UNPLACED = { visibility: 'hidden', left: 0, top: 0 } as const

export type TeamLastMention = 'unreadable' | { readonly names: readonly string[]; readonly occurredAt: string }

export interface BoardRosterMember {
  readonly memberId: AgentTeamMemberId
  readonly handle: string
}

function mentionOf(handle: string): string {
  return handle.startsWith('@') ? handle : '@' + handle
}

export function canBeAddressed(status: AgentTeamClientMemberStatus): boolean {
  return status.member.state !== 'inactive' && status.member.state !== 'archived'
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
  readonly chosen: ReadonlyMap<AgentTeamThreadRef, ReadonlySet<string>>
  readonly mentions: ReadonlyMap<AgentTeamThreadRef, TeamLastMention>
  readonly error: string | undefined
  readonly unreached: string | undefined
  readonly humanMemberId: AgentTeamMemberId | undefined
  readonly rosterOf: (item: AgentTeamTaskBoardItem) => readonly BoardRosterMember[]
  readonly openPicker: (item: AgentTeamTaskBoardItem) => void
  readonly closePicker: (item: AgentTeamTaskBoardItem) => void
  readonly toggleMember: (item: AgentTeamTaskBoardItem, handle: string) => void
  readonly confirmDispatch: (item: AgentTeamTaskBoardItem) => void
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
  const [chosen, setChosen] = useState<ReadonlyMap<AgentTeamThreadRef, ReadonlySet<string>>>(new Map())
  const [pickedIds, setPickedIds] = useState<ReadonlyMap<AgentTeamThreadRef, ReadonlyMap<string, AgentTeamMemberId>>>(new Map())
  const [mentions, setMentions] = useState<ReadonlyMap<AgentTeamThreadRef, TeamLastMention>>(new Map())
  const [error, setError] = useState<string>()
  const [unreached, setUnreached] = useState<string>()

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

  const forgetChoice = (threadRef: AgentTeamThreadRef): void => {
    setChosen(current => { const next = new Map(current); next.delete(threadRef); return next })
  }

  const accountableHandleOf = (item: AgentTeamTaskBoardItem): string | undefined => {
    const accountable = item.task.accountable
    if (accountable === humanMemberId) return undefined
    const named = nameOf(accountable)
    return named === accountable ? undefined : named
  }

  const draftOf = (key: 'nudgeDraft' | 'remindDraft', item: AgentTeamTaskBoardItem): string => {
    const name = accountableHandleOf(item)
    return name === undefined ? t(key).replace('@{name} ', '') : t(key, { name: name.replace(/^@/, '') })
  }

  const send = (item: AgentTeamTaskBoardItem, body: string, expected?: readonly BoardRosterMember[]): void => {
    if (sending.has(item.threadRef)) return
    const revision = revisions.get(item.threadRef)
    if (revision === undefined) {
      setError(t('boardSendUnavailable'))
      return
    }
    setError(undefined)
    setUnreached(undefined)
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
        forgetChoice(item.threadRef)
        const missed = expected?.filter(entry => !value.directMarkers.some(marker => marker.memberId === entry.memberId)) ?? []
        if (missed.length > 0) {
          setUnreached(t('boardDispatchUnreached', { names: missed.map(entry => entry.handle).join('、') }))
          return
        }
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
    unreached,
    humanMemberId,
    rosterOf: item => rosters.get(String(item.workspaceId)) ?? [],
    openPicker: item => { setDispatching(item.threadRef) },
    closePicker: item => {
      forgetChoice(item.threadRef)
      setDispatching(current => current === item.threadRef ? undefined : current)
    },
    toggleMember: (item, handle) => {
      const picked = new Set(chosen.get(item.threadRef) ?? [])
      const adding = !picked.has(handle)
      if (adding) picked.add(handle)
      else picked.delete(handle)
      setChosen(current => { const next = new Map(current); next.set(item.threadRef, picked); return next })
      setPickedIds(current => {
        const next = new Map(current)
        const ids = new Map(next.get(item.threadRef) ?? [])
        const member = (rosters.get(String(item.workspaceId)) ?? []).find(entry => entry.handle === handle)
        if (adding && member !== undefined) ids.set(handle, member.memberId)
        else ids.delete(handle)
        next.set(item.threadRef, ids)
        return next
      })
    },
    confirmDispatch: item => {
      const picked = chosen.get(item.threadRef)
      if (picked === undefined || picked.size === 0) return
      const roster = rosters.get(String(item.workspaceId)) ?? []
      const listed = roster.map(member => member.handle).filter(candidate => picked.has(candidate))
      const seen = new Set(listed)
      const handles = [...listed, ...[...picked].filter(candidate => !seen.has(candidate))]
      // The pick is frozen when it is made: a later roster re-read must not drop the Members this line names.
      const ids = pickedIds.get(item.threadRef) ?? new Map<string, AgentTeamMemberId>()
      const frozen = [...picked].flatMap(handle => {
        const memberId = ids.get(handle)
        return memberId === undefined ? [] : [{ handle, memberId }]
      })
      send(item, handles.map(mentionOf).join(' ') + ' ' + t('dispatchDraft'), frozen)
    },
    nudge: item => { send(item, draftOf('nudgeDraft', item)) },
    remind: item => { send(item, draftOf('remindDraft', item)) },
  }
}

export function BoardCardActions({ item, actions, t }: {
  readonly item: AgentTeamTaskBoardItem
  readonly actions: BoardCardActionsState
  readonly t: TeamConversationProps['t']
}) {
  const busy = actions.sending.has(item.threadRef)
  const open = actions.dispatching === item.threadRef
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const picked = actions.chosen.get(item.threadRef) ?? NO_CHOICE
  const position = useAnchoredPosition({ open, anchorRef: triggerRef, panelRef, gap: 2, margin: 8 })
  const close = (): void => {
    actions.closePicker(item)
    triggerRef.current?.focus({ preventScroll: true })
  }
  useDismissOnOutsidePointer(rootRef, open, dismissed => { if (!dismissed) close() }, panelRef)
  // Focus only once the panel is placed: a browser drops `focus()` aimed at a hidden element, and never retries.
  const placed = open && position !== null
  useLayoutEffect(() => {
    if (!placed) return
    const panel = panelRef.current
    const target = panel?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? panel
    target?.focus({ preventScroll: true })
  }, [placed])
  useEffect(() => {
    if (!open) return
    const onEscape = (event: KeyboardEvent): void => { if (event.key === 'Escape') close() }
    document.addEventListener('keydown', onEscape)
    return () => { document.removeEventListener('keydown', onEscape) }
  }, [open, actions, item])
  return <div ref={rootRef} className={projectCss.boardCardActions}>
    <button ref={triggerRef} type="button" className={projectCss.boardCardAction} aria-expanded={open} disabled={busy} onClick={() => { if (open) close(); else actions.openPicker(item) }}>{t('boardDispatch')}</button>
    {open && createPortal(
      <MenuSurface ref={panelRef} compact role="group" tabIndex={-1} aria-label={t('boardDispatchPick')} data-board-dispatch-picker=""
        className={projectCss.boardDispatchPanel} style={position ?? UNPLACED} onClick={event => { event.stopPropagation() }}>
        {actions.rosterOf(item).map(member => <Button key={member.memberId} type="button" variant="ghost" size="sm" className={projectCss.boardDispatchChoice} aria-pressed={picked.has(member.handle)} disabled={busy} onClick={() => { actions.toggleMember(item, member.handle) }}>{member.handle.replace(/^@/, '')}</Button>)}
        {picked.size === 0 && <p className={projectCss.boardDispatchHint}>{t('boardDispatchEmpty')}</p>}
        <Button type="button" variant="primary" size="sm" className={projectCss.boardDispatchConfirm} disabled={busy || picked.size === 0} onClick={() => { actions.confirmDispatch(item) }}>{t('boardDispatchConfirm')}</Button>
      </MenuSurface>,
      document.body,
    )}
    <button type="button" className={projectCss.boardCardAction} disabled={busy} onClick={() => { actions.nudge(item) }}>{t('boardNudge')}</button>
    {item.task.accountable === actions.humanMemberId ? null : <button type="button" className={projectCss.boardCardAction} disabled={busy} onClick={() => { actions.remind(item) }}>{t('boardRemind')}</button>}
  </div>
}

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamThreadTaskCard,
  AgentTeamProjectRef,
  AgentTeamMemberId,
  AgentTeamMessageRef,
  AgentTeamTaskRef,
  AgentTeamResearchCheckpoint,
  AgentTeamThreadFact,
  AgentTeamThreadReadFact,
  AgentTeamThreadRef,
  AgentTeamView,
  AgentTeamWhiteboardWrite,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconChevronLeftOutlineRegular, Menu, Modal, Pill, Tooltip, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import type { TeamReturnFace } from './navigation.ts'
import type { TeamDraftStore } from './drafts.ts'
import { TeamComposer } from './TeamComposer.tsx'
import { diagnosticText, TeamPresenceDot } from './TeamPresenceDot.tsx'
import { memberExecutionView } from './memberExecution.ts'
import { memberBlockerCopy, memberBlockers } from './member-blocker-text.ts'
import { BlockerDetail } from './blocker-detail.tsx'
import { TeamMessage } from './TeamMessage.tsx'
import { firstSentence, formatAbsoluteTime, formatActivity, formatRiskClass, formatTaskStatus, plainGist, taskStatusDot } from './team-formatters.ts'
import { TeamStateDot } from './TeamStateDot.tsx'
import { TeamThreadCard } from './TeamThreadCard.tsx'
import type { TeamAvatarHuman } from './TeamAvatarStack.tsx'
import { daySeparatorLabel, localDateKey } from './team-separators.ts'
import { useTaskTransfer, useThreadFollow } from './thread-actions.ts'
import { useTeamThreadController } from './thread-controller.ts'
import { cachedResolvedMessageRef, useResolvedMessageRefVersion } from './refs.ts'
import { factKey, firstUnreadMention, mergeFacts, messageFact, stableMentionNames, type ThreadFactKey } from './thread-facts.ts'
import { mintRequestId } from './requests.ts'
import { hostTaskRefLookup, jumpToTaskThread } from './refs.ts'
import { hostThreadRefLookup, jumpToThread, resolvedThreadDestination } from './refs.ts'
import { rosterAddressKey, rosterProjectName, rosterMember } from './refs.ts'
import css from './conversation.module.css'
import threadCss from './thread.module.css'

interface TeamThreadPageProps {
  readonly workspaceId: WorkspaceId
  readonly humanName: string
  readonly humanAvatarUrl?: string | undefined
  readonly projectRef?: AgentTeamProjectRef
  readonly taskRef?: AgentTeamTaskRef
  readonly threadRef: AgentTeamThreadRef
  readonly taskNumber?: number
  readonly backToWorkspace: TeamConversationProps['backToWorkspace']
  readonly returnFace?: TeamReturnFace
  readonly loadProjects: TeamConversationProps['loadProjects']
  readonly readThread: TeamConversationProps['readThread']
  readonly readTaskArtifacts: TeamConversationProps['readTaskArtifacts']
  readonly loadThreadHistory: TeamConversationProps['loadThreadHistory']
  readonly threadObservations: TeamConversationProps['threadObservations']
  readonly subscribeChanges: TeamConversationProps['subscribeChanges']
  readonly loadMembers: TeamConversationProps['loadMembers']
  readonly drafts: TeamDraftStore
  readonly getAttachment: TeamConversationProps['getAttachment']
  readonly reply: TeamConversationProps['reply']
  readonly changeAttention: TeamConversationProps['changeAttention']
  readonly transferTask: TeamConversationProps['transferTask']
  readonly changeTask: TeamConversationProps['changeTask']
  readonly writeTaskWhiteboard: TeamConversationProps['writeTaskWhiteboard']
  readonly promoteThread: TeamConversationProps['promoteThread']
  readonly putAttachment: TeamConversationProps['putAttachment']
  readonly selectProject: TeamConversationProps['selectProject']
  readonly selectThread: TeamConversationProps['selectThread']
  readonly selectDiscussion: TeamConversationProps['selectDiscussion']
  readonly resolveTaskRefs: TeamConversationProps['resolveTaskRefs']
  readonly resolveThreadRefs: TeamConversationProps['resolveThreadRefs']
  readonly resolveMessageRefs: TeamConversationProps['resolveMessageRefs']
  readonly openMemberSession: TeamConversationProps['openMemberSession']
  readonly t: TeamConversationProps['t']
}

function readMeta(facts: readonly AgentTeamThreadReadFact[]): ReadonlyMap<ThreadFactKey, AgentTeamThreadReadFact> {
  return new Map(facts.map(fact => [factKey(fact.fact), fact]))
}

export function TeamThreadPage(props: TeamThreadPageProps) {
  const {
    workspaceId, humanName, humanAvatarUrl, projectRef, taskRef, threadRef, taskNumber, backToWorkspace, returnFace, selectProject, selectThread, selectDiscussion, resolveTaskRefs, resolveThreadRefs, openMemberSession, putAttachment,
    loadProjects, readThread, readTaskArtifacts, loadThreadHistory, threadObservations,
    subscribeChanges, loadMembers, drafts, getAttachment, reply, changeAttention, transferTask, changeTask, writeTaskWhiteboard, promoteThread, resolveMessageRefs, t,
  } = props
  const threadRequest = { threadRef, ...(taskRef === undefined ? {} : { taskRef }) }
  const [projectView, setProjectView] = useState<AgentTeamView>()
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>([])
  // Early acceptance confirms exactly which live Claims the Task will complete.
  const [confirmingAccept, setConfirmingAccept] = useState(false)
  // The activity block is last and foldable: promises first, log on demand.
  const [activityOpen, setActivityOpen] = useState(true)
  const [openCard, setOpenCard] = useState<AgentTeamMessageRef>()
  // A reply send also raises `pending`; that must not retitle the promote/accept buttons.
  const [mutating, setMutating] = useState<'promote' | 'accept' | undefined>()
  const [transferMenuOpen, setTransferMenuOpen] = useState(false)
  const mountedRef = useRef(false)
  const supplementalRef = useRef<Promise<void>>()
  const supplementalPendingRef = useRef(false)

  const memberName = (memberId: AgentTeamMemberId): string => {
    if (memberId === projectView?.humanMemberId) return humanName
    const status = members.find(candidate => candidate.member.memberId === memberId)
    return status === undefined ? t('memberUnknown') : `@${status.member.handle}`
  }

  const controller = useTeamThreadController({
    workspaceId, threadRef, ...(taskRef === undefined ? {} : { taskRef }), readThread, loadThreadHistory, threadObservations, subscribeChanges,
    resolveMessageRefs, reply, drafts, putAttachment,
    projectMembers: () => projectMembers,
    memberName, t,
    openingTarget: facts => firstUnreadMention(facts, humanName),
    afterWrite: () => refreshSupplemental(),
  })

  const applySupplemental = async (): Promise<boolean> => {
    try {
      const [loadedMembers, loadedView] = await Promise.all([
        loadMembers({ workspaceId }),
        loadProjects({ workspaceId, ...(projectRef === undefined ? {} : { projectRef }), threadRef, includeActivities: false, limit: 1 }),
      ])
      if (!mountedRef.current) return false
      if (loadedMembers.ok) setMembers(loadedMembers.value)
      if (loadedView.ok) setProjectView(loadedView.value)
      const failure = [loadedMembers, loadedView].find(result => !result.ok)
      if (failure !== undefined && !failure.ok) controller.reportError(failure.error.message)
      return true
    } catch (cause) {
      if (mountedRef.current) controller.reportError(cause instanceof Error ? cause.message : String(cause))
      return mountedRef.current
    }
  }

  const refreshSupplemental = (): Promise<void> => {
    supplementalPendingRef.current = true
    if (supplementalRef.current !== undefined) return supplementalRef.current
    const round = (async () => {
      await Promise.resolve()
      while (mountedRef.current && supplementalPendingRef.current) {
        supplementalPendingRef.current = false
        if (!await applySupplemental()) return
      }
    })().finally(() => {
      if (supplementalRef.current === round) supplementalRef.current = undefined
    })
    supplementalRef.current = round
    return round
  }

  const refreshMembers = async (): Promise<void> => {
    if (!mountedRef.current) return
    try {
      const loaded = await loadMembers({ workspaceId })
      if (!mountedRef.current) return
      if (loaded.ok) setMembers(loaded.value); else controller.reportError(loaded.error.message)
    } catch (cause) {
      if (mountedRef.current) controller.reportError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const {
    projection: activeProjection, task, thread,
    currentFacts, readFacts, olderFacts, taskCards, followerIds, historyHasMore, loading, error, pending,
    autoReadExhausted, newFactsCount, replyTarget, replyTo, pendingFiles, draftKey, flashedMessage, timelineRef,
    readCurrent, loadOlder, refreshAfterFence, refreshPassiveFacts, retryAutoRead, onTimelineScroll, jumpToNewest,
    flashMessage, setReplyTarget, setPendingFiles, clearSendState, sendReply, commit, applyTaskCommit,
  } = controller

  useEffect(() => {
    if (confirmingAccept && task?.resolution === 'accepted') setConfirmingAccept(false)
  }, [confirmingAccept, task?.resolution])

  const submitted = useMemo(() => {
    const seen = new Set<string>()
    const rows: { messageRef: AgentTeamMessageRef; names: string[] }[] = []
    for (const fact of [...olderFacts, ...currentFacts]) {
      if (fact.kind !== 'message') continue
      const attachments = fact.message.attachments ?? []
      if (attachments.length === 0 || seen.has(fact.message.messageRef)) continue
      seen.add(fact.message.messageRef)
      rows.push({ messageRef: fact.message.messageRef, names: attachments.map(attachment => attachment.name) })
    }
    return rows.reverse()
  }, [currentFacts, olderFacts])

  // Checkpoints come from a Host read, not Thread facts, so this block joins both sources.
  const [checkpoints, setCheckpoints] = useState<readonly AgentTeamResearchCheckpoint[]>()
  useEffect(() => {
    if (taskRef === undefined) return
    let live = true
    void readTaskArtifacts({ workspaceId, taskRef }).then(result => {
      if (live && result.ok) setCheckpoints(result.value.context.checkpoints)
    }, () => {})
    return () => { live = false }
  }, [readTaskArtifacts, taskRef, workspaceId])

  const recentActivity = useMemo(() => {
    const rows: Extract<AgentTeamThreadFact, { kind: 'activity' }>[] = []
    for (const fact of [...olderFacts, ...currentFacts]) if (fact.kind === 'activity') rows.push(fact)
    return rows.slice(-3).reverse()
  }, [currentFacts, olderFacts])

  useEffect(() => {
    mountedRef.current = true
    supplementalRef.current = undefined
    supplementalPendingRef.current = false
    setProjectView(undefined)
    setMembers([])
    setOpenCard(undefined)
    void refreshSupplemental()
    const disposers = [
      subscribeChanges({ kind: 'workspace', workspaceId }, update => {
        if (!mountedRef.current) return
        if (update.type === 'failed') { controller.reportError(update.message); return }
        void refreshSupplemental()
      }),
      // Presence commits nothing: refresh the roster alone; the project view is reserved for workspace membership changes.
      subscribeChanges({ kind: 'presence', workspaceId }, update => {
        if (!mountedRef.current) return
        if (update.type === 'failed') { controller.reportError(update.message); return }
        void refreshMembers()
      }),
    ]
    return () => {
      mountedRef.current = false
      for (const dispose of disposers) dispose()
    }
  }, [workspaceId, taskRef, threadRef])

  const resolvedTaskNumber = taskNumber ?? projectView?.taskNumbers.find(entry => entry.taskRef === task?.taskRef)?.taskNumber
  const taskTitle = activeProjection === undefined ? undefined : plainGist(activeProjection.anchor.body)
  const taskClaims = activeProjection?.claims ?? []
  const effectiveProjectRef = task?.projectRef ?? projectRef
  const projectMemberIds = useMemo(() => new Set(projectView?.members.filter(item => item.projectRef === effectiveProjectRef).map(item => item.memberId) ?? []), [projectView, effectiveProjectRef])
  const projectOwnerIds = useMemo(() => new Set((projectView?.owners ?? []).filter(item => item.projectRef === effectiveProjectRef).map(item => item.memberId)), [projectView, effectiveProjectRef])
  const projectMembers = members.filter(status => projectMemberIds.size === 0 || projectMemberIds.has(status.member.memberId))
  const mentionHandlesMap = useMemo(() => new Map(members.map(status => [status.member.memberId, status.member.handle.replace(/^@/, '')])), [members])
  // B3: one click writes the executor's mention token into the composer; a repeat click is a no-op.
  const insertMention = (memberId: AgentTeamMemberId): void => {
    const handle = mentionHandlesMap.get(memberId)
    const token = `@${handle ?? memberName(memberId).replace(/^@/, '')}`
    const current = drafts.getSnapshot(draftKey).draft
    if (!current.includes(token)) {
      drafts.writeDraft(draftKey, `${current}${current === '' || /\s$/.test(current) ? '' : ' '}${token} `)
    }
    window.setTimeout(() => { document.querySelector<HTMLTextAreaElement>('[data-team-composer] textarea')?.focus() }, 0)
  }
  const [whiteboardNotice, setWhiteboardNotice] = useState<string>()
  const [whiteboardPending, setWhiteboardPending] = useState(false)
  const [whiteboardEditing, setWhiteboardEditing] = useState(false)
  const [goalDraft, setGoalDraft] = useState('')
  const [gatesDraft, setGatesDraft] = useState('')
  const whiteboardRequest = useRef<{ readonly key: string; readonly requestId: ReturnType<typeof mintRequestId> }>()

  const writeWhiteboard = async (write: AgentTeamWhiteboardWrite): Promise<void> => {
    if (task === undefined || thread === undefined || whiteboardPending) return
    const key = JSON.stringify(write)
    const retained = whiteboardRequest.current?.key === key ? whiteboardRequest.current.requestId : mintRequestId()
    whiteboardRequest.current = { key, requestId: retained }
    setWhiteboardPending(true)
    setWhiteboardNotice(undefined)
    try {
      const result = await writeTaskWhiteboard({ requestId: retained, workspaceId, taskRef: task.taskRef, baseRevision: thread.revision, write })
      if (!result.ok) {
        setWhiteboardNotice(t('whiteboardUnknown'))
        return
      }
      const value = result.value
      if (value.kind === 'committed') {
        whiteboardRequest.current = undefined
        await readCurrent(true)
        setWhiteboardEditing(false)
      } else if (value.kind === 'stale_revision') {
        whiteboardRequest.current = undefined
        setWhiteboardNotice(t('whiteboardConflict', { revision: value.revision }))
        await refreshPassiveFacts()
      } else if (value.kind === 'unread_required') {
        whiteboardRequest.current = undefined
        setWhiteboardNotice(t('whiteboardUnreadRequired', { count: value.unreadCount }))
        await refreshAfterFence()
      } else {
        whiteboardRequest.current = undefined
        setWhiteboardNotice(value.reason === 'whiteboard-writer'
          ? (write.kind === 'tick' ? t('whiteboardRejectedWriterTick') : t('whiteboardRejectedWriterDraft'))
          : value.reason === 'whiteboard-timing' ? t('whiteboardRejectedTiming')
            : value.reason === 'whiteboard-version' ? t('whiteboardRejectedVersion') : t('whiteboardRejectedShape'))
      }
    } catch {
      setWhiteboardNotice(t('whiteboardUnknown'))
    } finally {
      setWhiteboardPending(false)
    }
  }

  const submitWhiteboardDraft = async (): Promise<void> => {
    await writeWhiteboard({ kind: 'define', goal: goalDraft, gates: gatesDraft.split('\n').map(line => line.trim()).filter(line => line !== '') })
  }

  const humanIdentity: TeamAvatarHuman | undefined = projectView?.humanMemberId === undefined
    ? undefined
    : { memberId: projectView.humanMemberId, name: humanName, ...(humanAvatarUrl === undefined ? {} : { avatarUrl: humanAvatarUrl }) }
  const metadata = useMemo(() => readMeta(readFacts), [readFacts])
  const unreadIndex = useMemo(() => {
    const all = mergeFacts(
      ...(activeProjection === undefined ? [] : [[messageFact(activeProjection.anchor, activeProjection.anchorMentions)]]),
      readFacts.map(fact => fact.fact),
      currentFacts,
    )
    return all.findIndex(fact => metadata.get(factKey(fact))?.unread === true)
  }, [activeProjection?.anchor, readFacts, currentFacts, metadata])

  const messageSender = (fact: AgentTeamThreadFact): AgentTeamMemberId | undefined =>
    fact.kind === 'message' ? fact.message.sender : undefined

  // Transfer targets come from the Host's own Project projection: the Agent owners are the rows the
  // same view serves the Project settings page, and the Human owns every Project, so `humanMemberId`
  // is the Host's own answer for the Human target — `owners` never lists it. Handing a Task back to
  // the Human is what mends a finished Task whose accountable is no longer a Project owner. The
  // Client offers the union without re-implementing the Host's legality rule.
  // A finished Task still needs a mender: only a Member actor is confined to open Tasks, and this
  // surface is the Human's, whose Remote moves a finished Task whose accountable left the Project.
  const transferTargets = useMemo(() => {
    if (task === undefined) return []
    const projectOwners = (projectView?.owners ?? []).filter(owner => owner.projectRef === effectiveProjectRef).map(owner => owner.memberId)
    const human = projectView?.humanMemberId
    const targets = human === undefined ? projectOwners : [...projectOwners, human]
    return [...new Set(targets)].filter(memberId => memberId !== task.accountable)
  }, [projectView?.owners, projectView?.humanMemberId, effectiveProjectRef, task?.accountable])

  const transferMenuItems = useMemo<readonly MenuEntry[]>(() => transferTargets.map(memberId => ({
    id: memberId,
    label: memberId === projectView?.humanMemberId ? t('transferTargetYou') : t('transferTargetLabel', { name: memberName(memberId) }),
  })), [transferTargets, projectView?.humanMemberId, memberName, t])

  // Identity-stable: `openRef` feeds every row's props, so a fresh destination per render would re-render the timeline. The
  // resolved ref carries its own Project, so a cross-Project discussion opens beside that Project's feed — this page's
  // `projectRef` is the wrong answer, and a Thread page without one has no Project to substitute at all.
  const openThreadRef = useMemo(() => resolvedThreadDestination(selectThread, selectDiscussion), [selectThread, selectDiscussion])

  // Unresolvable refs never become links (see TeamMessage), so only Host-confirmed refs reach here. Identity-stable: a fresh
  // closure per render would defeat TeamMessage's memo.
  const openRef = useCallback((ref: string): void => {
    if (ref.startsWith('project:') && ref !== projectRef) {
      selectProject(ref as AgentTeamProjectRef)
      return
    }
    if (ref.startsWith('thread:') && ref !== threadRef) {
      jumpToThread(resolveThreadRefs, workspaceId, ref as AgentTeamThreadRef, openThreadRef)
      return
    }
    if (ref.startsWith('task:') && ref !== taskRef) {
      jumpToTaskThread(resolveTaskRefs, workspaceId, ref as AgentTeamTaskRef, selectThread)
    }
  }, [projectRef, threadRef, taskRef, workspaceId, selectProject, openThreadRef, resolveTaskRefs, resolveThreadRefs])

  const lookupTaskRefs = useMemo(() => hostTaskRefLookup(resolveTaskRefs, workspaceId), [resolveTaskRefs, workspaceId])
  const lookupThreadRefs = useMemo(() => hostThreadRefLookup(resolveThreadRefs, workspaceId), [resolveThreadRefs, workspaceId])

  const jumpToMessage = useCallback((messageRef: AgentTeamMessageRef): void => {
    const node = document.querySelector(`[data-message-ref="${messageRef}"]`)
    if (node === null) return
    node.scrollIntoView({ block: 'center', behavior: 'smooth' })
    flashMessage(messageRef)
  }, [flashMessage])
  // One stable callback for every row: TeamMessage is memoized, so a fresh
  // closure per row would re-render the whole timeline on any page render.
  const handleReply = useCallback((messageRef: AgentTeamMessageRef): void => { setReplyTarget(messageRef) }, [])
  const handleToggleCard = useCallback((messageRef: AgentTeamMessageRef): void => {
    setOpenCard(current => current === messageRef ? undefined : messageRef)
  }, [])
  const handleOpenReplyTo = useCallback((messageRef: AgentTeamMessageRef): void => { jumpToMessage(messageRef) }, [jumpToMessage])
  // Keyed on roster content, not array identity, so memoized rows survive change bursts that leave the roster untouched.
  const rosterKey = useMemo(() => [
    (projectView?.projects ?? []).map(project => `${project.projectRef}=${project.name}=${project.state}`).join(','),
    members.map(status => rosterAddressKey(status, workspaceId)).join(','),
    projectView?.humanMemberId ?? '',
  ].join(';'), [projectView, members, workspaceId])
  const projectNameOf = useMemo(() => {
    const projects = projectView?.projects ?? []
    return (ref: AgentTeamProjectRef): string | undefined => rosterProjectName(projects, ref)
  }, [rosterKey])
  const memberOf = useMemo(() => {
    const humanMemberId = projectView?.humanMemberId
    return (ref: AgentTeamMemberId) => rosterMember(members, humanMemberId, humanName, ref, workspaceId)
  }, [rosterKey, humanName, workspaceId])

  const messageRefVersion = useResolvedMessageRefVersion()
  const replyContexts = useMemo(() => {
    const contexts = new Map<AgentTeamMessageRef, { readonly senderName: string; readonly excerpt: string; readonly messageRef: AgentTeamMessageRef }>()
    const nameOf = (memberId: AgentTeamMemberId): string => {
      if (memberId === projectView?.humanMemberId) return humanName
      const status = members.find(candidate => candidate.member.memberId === memberId)
      return status === undefined ? t('memberUnknown') : `@${status.member.handle}`
    }
    for (const fact of currentFacts) {
      if (fact.kind !== 'message' || fact.message.replyToMessageRef === undefined) continue
      const parent = cachedResolvedMessageRef(fact.message.replyToMessageRef)
      // The ref travels whether or not the parent is resolved: it is the fact's
      // own pointer, so the quote line can always name where it goes.
      contexts.set(fact.message.messageRef, parent === undefined
        ? { senderName: t('memberUnknown'), excerpt: '', messageRef: fact.message.replyToMessageRef }
        : { senderName: nameOf(parent.sender), excerpt: parent.excerpt, messageRef: parent.messageRef })
    }
    return contexts
  }, [currentFacts, messageRefVersion, members, projectView, humanName, t])

  const renderFact = (fact: AgentTeamThreadFact, grouped = false) => {
    if (fact.kind === 'message') {
      const sender = memberName(fact.message.sender)
      const senderStatus = members.find(candidate => candidate.member.memberId === fact.message.sender)
      const human = fact.message.sender === projectView?.humanMemberId
      return <TeamMessage
        key={factKey(fact)}
        senderName={sender}
        memberId={fact.message.sender}
        human={human}
        readerName={humanName}
        {...(human && humanAvatarUrl !== undefined ? { avatarUrl: humanAvatarUrl } : {})}
        body={fact.message.body}
        attachments={fact.message.attachments}
        loadAttachment={getAttachment}
        t={t}
        occurredAt={fact.message.occurredAt}
        mentionNames={stableMentionNames(fact.mentions, mentionHandlesMap, humanName)}
        onOpenRef={openRef}
        onResolveTaskRefs={lookupTaskRefs}
        onResolveThreadRefs={lookupThreadRefs}
        projectNameOf={projectNameOf}
        memberOf={memberOf}
        onOpenMemberSession={openMemberSession}
        grouped={grouped}
        showGroupedTime
        cardOpen={openCard === fact.message.messageRef}
        onToggleCard={handleToggleCard}
        messageRef={fact.message.messageRef}
        {...(replyContexts.has(fact.message.messageRef) ? { replyTo: replyContexts.get(fact.message.messageRef)!, onOpenReplyTo: handleOpenReplyTo } : {})}
        onReply={handleReply}
        rowActions="always"
        replyTarget={replyTarget === fact.message.messageRef}
        replyFlash={flashedMessage === fact.message.messageRef}
        {...(senderStatus === undefined ? {} : { senderTitle: senderStatus.member.description })}
      />
    }
    return <p className={threadCss.activityRow} key={factKey(fact)}><span className={threadCss.activityMark} aria-hidden="true" /><span className={threadCss.activityText}>{formatActivity(fact.activity, { t, actorName: memberName, claims: taskClaims })}</span></p>
  }

  /**
   * One derived Task card: the discussion's own projection of work it spawned, jumping to the Task Thread. It renders the
   * same component the Main stream and the side panel use, so the three faces cannot describe one Task differently.
   */
  const renderTaskCard = (entry: AgentTeamThreadTaskCard): ReactNode => {
    const task = entry.card.task
    return <TeamThreadCard
      key={`task-card-${task.taskRef}`}
      card={entry.card}
      unread={false}
      human={humanIdentity}
      t={t}
      onOpen={() => selectThread(entry.card.threadRef, projectRef, task.taskRef, task.taskNumber)}
    />
  }

  /** One run = one same-sender reply turn; activities, derived Task cards, the unread boundary, and day changes break runs. */
  const renderFactBlocks = (facts: readonly AgentTeamThreadFact[], boundaryIndex: number | undefined, cards: readonly AgentTeamThreadTaskCard[] = []): ReactNode[] => {
    const nodes: ReactNode[] = []
    let run: AgentTeamThreadFact[] = []
    let lastDay: string | undefined
    let nextCard = 0
    const flushRun = () => {
      if (run.length > 0) {
        nodes.push(
          <div className={css.messageRun} key={`run-${factKey(run[0]!)}`}>
            {run.map((entry, entryIndex) => <Fragment key={factKey(entry)}>
              {renderFact(entry, entryIndex > 0)}
            </Fragment>)}
          </div>,
        )
      }
      run = []
    }
    facts.forEach((fact, index) => {
      const occurredAt = fact.kind === 'message' ? fact.message.occurredAt : undefined
      if (occurredAt !== undefined) {
        const day = localDateKey(occurredAt)
        if (lastDay !== undefined && day !== lastDay) {
          flushRun()
          nodes.push(<p className={threadCss.daySeparator} key={`day-${index}`}><span>{daySeparatorLabel(occurredAt)}</span></p>)
        }
        lastDay = day
      }
      while (nextCard < cards.length && cards[nextCard]!.sequence < fact.sequence) {
        flushRun()
        nodes.push(renderTaskCard(cards[nextCard]!))
        nextCard += 1
      }
      const sender = messageSender(fact)
      if (sender !== undefined && run.length > 0 && sender === messageSender(run[run.length - 1]!)) {
        run.push(fact)
        return
      }
      flushRun()
      if (boundaryIndex === index) nodes.push(<p key={`boundary-${index}`} className={threadCss.unreadBoundary} role="separator"><span>{t('unreadBoundary')}</span></p>)
      if (sender !== undefined) run.push(fact)
      else nodes.push(<Fragment key={factKey(fact)}>{renderFact(fact)}</Fragment>)
    })
    while (nextCard < cards.length) {
      flushRun()
      nodes.push(renderTaskCard(cards[nextCard]!))
      nextCard += 1
    }
    flushRun()
    return nodes
  }

  // The follow control and the transfer menu share the same two hooks the discussion panel uses, so both
  // faces display the Host's current observation and recover from a refusal the same way. The page's mount
  // observation already answered the follower set, so the control starts from that answer instead of
  // issuing a second read for the same state. That set is every Member's Attention, so the control is also
  // told which id is the Human's: the Host projects it, and it is what keeps another Member's follow from
  // reading as the Human's own.
  // The page hands in the same follower set it refreshes for the composer, so a change another face or
  // another client makes reaches the control: the set is re-read on every subscription tick, not only on
  // the mount read that seeded it.
  const follow = useThreadFollow(changeAttention, threadObservations, { workspaceId, ...threadRequest }, followerIds, projectView?.humanMemberId)
  const transfer = useTaskTransfer(transferTask, {
    workspaceId,
    taskRef: task?.taskRef as AgentTeamTaskRef,
    revisionOf: () => thread?.revision,
    onCommitted: async (committed) => {
      setTransferMenuOpen(false)
      await applyTaskCommit(committed)
    },
    // A fence re-reads through the page's own recovery path, exactly as accept, close, and reopen do:
    // the unread gate drains, the stale revision re-projects the Thread, and the Task's current
    // accountable stays on screen untouched while it happens.
    onRefusal: async (refusal) => {
      setTransferMenuOpen(false)
      if (refusal.kind === 'unread_required') await refreshAfterFence()
      else await refreshPassiveFacts()
    },
  })

  const convertToTask = async (): Promise<void> => {
    if (pending || thread === undefined || task !== undefined) return
    setMutating('promote')
    try {
      await commit({
        key: 'promote',
        write: requestId => promoteThread({ requestId, workspaceId, threadRef, baseRevision: thread.revision }),
        onCommitted: async committed => { await applyTaskCommit(committed) },
      })
    } finally {
      setMutating(undefined)
    }
  }

  const mutateTask = async (action: 'accept' | 'close' | 'reopen'): Promise<void> => {
    if (pending || task === undefined || thread === undefined) return
    if (action === 'accept') setMutating('accept')
    try {
      await commit({
        key: `task:${action}`,
        write: requestId => changeTask({ requestId, workspaceId, taskRef: task.taskRef, action, baseRevision: thread.revision }),
        onCommitted: async committed => { await applyTaskCommit(committed) },
      })
    } finally {
      setMutating(undefined)
    }
  }

  const currentFactsWithAnchor = mergeFacts(activeProjection === undefined ? [] : [messageFact(activeProjection.anchor, activeProjection.anchorMentions)], currentFacts)
  const unreadBoundary = unreadIndex >= 0 ? unreadIndex : undefined
  // One row per blocking reason on an erroring Member holding a live Claim: its class beside its own phrase.
  const risks = taskClaims.filter(claim => claim.state === 'active').flatMap(claim => {
    const status = members.find(candidate => candidate.member.memberId === claim.owner)
    if (status === undefined) return []
    // The row answers for the address the reader stands in — the same projection the dot beside it draws. A Member
    // failing in the Workspace it originates in would otherwise be drawn here, and its words borrowed.
    const view = memberExecutionView(status, workspaceId)
    if (view.presence !== 'error') return []
    // Never folded into the first, and no line prints the detail.
    return memberBlockers(view).map(blocker => {
      const copy = memberBlockerCopy(blocker)
      const { label, sentenceKey } = formatRiskClass({ diagnostic: blocker }, t)
      const sentence = t(sentenceKey, { member: status.member.handle })
      return {
        claim, status, view, label, sentenceKey, slot: blocker.class, detail: blocker.detail,
        reason: copy === undefined ? undefined : t(copy.panel),
        full: copy === undefined ? sentence : t(copy.sentence),
      }
    })
  })
  // Threads are always entered through a Project page, so a Project origin
  // returns to its timeline; a Thread restored without one returns further.
  const backLabel = returnFace === 'board' ? t('backToBoard') : returnFace === 'inbox' ? t('backToInbox') : projectRef === undefined ? t('backToWorkspace') : t('backToProject')

  // The action band's lifecycle group, decided once so the divider can ask whether that group renders:
  // a closed Task's reopen lives only in the composer-slot notice, so that state carries no group at all.
  const activeTaskClaims = activeProjection?.claims.filter(claim => claim.taskRef === task?.taskRef && claim.state === 'active') ?? []
  const activeClaimCount = activeTaskClaims.length
  // Accepting early closes Claims with the Task, so it asks first; a todo Task's work finished outside
  // the ledger, so there is nothing to confirm and no Claims to list.
  const earlyAccept = task?.resolution === 'open' && task.status === 'in_progress' && activeClaimCount > 0
  const canAccept = task?.resolution === 'open' && (task.status === 'in_review' || task.status === 'todo' || earlyAccept)
  const whiteboard = activeProjection?.whiteboard
  const whiteboardGates = whiteboard?.gates ?? []
  const whiteboardAttempts = [...(whiteboard?.attempts ?? [])].reverse()
  const unsignedGates = whiteboardGates.filter(gate => gate.signedBy === undefined)
  const signedGates = whiteboardGates.filter(gate => gate.signedBy !== undefined)
  const everClaimed = taskClaims.some(claim => claim.taskRef === task?.taskRef)
  const canDefine = task?.resolution === 'open' && task?.accountable === projectView?.humanMemberId && !everClaimed
  const showLifecycleGroup = task === undefined || task.resolution !== 'closed'
  // The transfer receipt stands only while the Host still shows the Task where the write put it, so a later
  // move — this band's or anyone else's — retires the line instead of contradicting the Task on screen.
  const transferLandedOn = transfer.landedOn !== undefined && task?.accountable === transfer.landedOn ? transfer.landedOn : undefined

  return <main className={`${css.surface} ${task === undefined ? '' : threadCss.taskDetailSurface}`} data-team-thread={threadRef}>
    <div className={`${css.surfaceHeader} ${css.surfaceHeaderStacked} ${task === undefined ? '' : threadCss.taskDetailHeader}`}>
      <div className={css.backRow}><Button size="sm" icon={<IconChevronLeftOutlineRegular />} onClick={backToWorkspace}>{backLabel}</Button></div>
      <header className={css.headerRow}>
        <div className={css.headerCopy}>
          <div className={threadCss.titleLine}>
            <h1>{task === undefined ? t('threadLabel') : t('taskLabel', { number: resolvedTaskNumber ?? '…' })}</h1>
            {task !== undefined && <Pill><TeamStateDot size={8} state={taskStatusDot(task.status)} />{formatTaskStatus(task.status, t)}</Pill>}
          </div>
          {taskTitle !== undefined && taskTitle !== '' && <p className={threadCss.taskTitle} title={taskTitle}>{taskTitle}</p>}
        </div>
        {/* One band, two groups: what the reader does with this Thread (following it, moving its
            responsibility), and what resolves it (promotion, acceptance, closing). The 1px rule
            between them states that hierarchy instead of the whitespace four siblings used to. */}
        {thread !== undefined && <div className={css.headerActions} data-team-action-band>
          <div className={css.actionGroup} data-team-action-group="thread">
            {/* The follow control stands on both faces of a Thread: a discussion and a Task alike. Its
                pressed state is the band's own fill, because a shipped outline button paints nothing
                for `aria-pressed` and "followed" and "not followed" would otherwise read alike. */}
            {/* The visible verb is the band's own grade; the accessible name keeps the full phrase, so the
                control still says what it follows while four actions share one line. While a write runs the
                name says so in the long form: the shortened visible word is not what a screen reader reads,
                and a control that stopped announcing its own progress would be a regression against the
                previous copy. */}
            <Tooltip label={follow.following === true ? t('unfollowHint') : t('followHint')} side="bottom" delayMs={500} portal maxWidth={260}>
              <Button size="sm" variant="outline" className={follow.following === true ? css.toggleOn : undefined}
                disabled={follow.pending} aria-pressed={follow.following === true}
                aria-label={follow.pending ? t('followPending') : follow.following === true ? t('unfollowThread') : t('followThread')}
                onClick={() => { void follow.toggle(follow.following === true ? 'unfollow' : 'follow') }}>
                {follow.pending ? t('followPendingLabel') : follow.following === true ? t('unfollowLabel') : t('followLabel')}
              </Button>
            </Tooltip>
            {/* A finished Task is mended from here: only a Member actor is confined to open Tasks, so the
                Human's transfer stands with the resolution. */}
            {task !== undefined && transferTargets.length > 0 && <Menu
              open={transferMenuOpen}
              onClose={() => { setTransferMenuOpen(false) }}
              items={transferMenuItems}
              onSelect={id => { void transfer.transfer(id as AgentTeamMemberId) }}
              anchor={<Tooltip label={t('transferHint')} side="bottom" delayMs={500} portal maxWidth={260}>
                <Button size="sm" variant="outline" disabled={transfer.pending} aria-haspopup="menu"
                  aria-label={transfer.pending ? t('transferringTask') : t('transferTask')} onClick={() => { setTransferMenuOpen(value => !value) }}>
                  {transfer.pending ? t('transferPendingLabel') : t('transferLabel')}
                </Button>
              </Tooltip>}
            />}
          </div>
          {showLifecycleGroup && <div className={css.actionGroup} data-team-action-group="lifecycle">
            {task === undefined
              ? <Tooltip label={t('promoteHint')} side="bottom" delayMs={500} portal maxWidth={260}>
                  <Button size="sm" variant="primary" disabled={pending} onClick={() => { void convertToTask() }}>{mutating === 'promote' ? t('promotingTask') : t('promoteToTask')}</Button>
                </Tooltip>
              : task.resolution === 'open'
                ? <>
                  {canAccept && <Tooltip label={t('acceptHint')} side="bottom" delayMs={500} portal maxWidth={260}>
                    <Button size="sm" variant="primary" disabled={pending}
                      onClick={() => { if (earlyAccept) { setConfirmingAccept(true) } else { void mutateTask('accept') } }}>{t('acceptTask')}</Button>
                  </Tooltip>}
                  <Tooltip label={t('closeHint')} side="bottom" delayMs={500} portal maxWidth={260}>
                    <Button size="sm" variant="outline" disabled={pending} onClick={() => { void mutateTask('close') }}>{t('closeTask')}</Button>
                  </Tooltip>
                </>
                : <Tooltip label={t('reopenHint')} side="bottom" delayMs={500} portal maxWidth={260}>
                    <Button size="sm" variant="primary" disabled={pending} onClick={() => { void mutateTask('reopen') }}>{t('reopenTask')}</Button>
                  </Tooltip>}
          </div>}
        </div>}
      </header>
      {/* Two failures, two lines: which control refused, and what to do next. A band's failure is not
          the whole-surface replacement `.errorState` draws, which would centre itself in the band. */}
      {follow.error !== undefined && <p className={css.actionError} role="alert">{follow.error}</p>}
      {(transfer.error !== undefined || transfer.refusal !== undefined) && <p className={css.actionError} role="alert">
        {transfer.error ?? (transfer.refusal?.kind === 'unread_required'
          ? t('transferUnreadRequired', { count: transfer.refusal.unreadCount })
          : t('transferStaleRevision'))}
      </p>}
      {/* What a committed transfer changed, where the control stands: the new accountable also lands in the
          feed as the Host's own activity row, but that row sits below the fold of a long Thread. The receipt
          is stated against the projection, so any later move of responsibility retires it instead of leaving
          a line that claims the Task went somewhere it no longer is. */}
      {transferLandedOn !== undefined && <p className={css.actionNotice} role="status">
        {transferLandedOn === projectView?.humanMemberId ? t('transferDoneYou') : t('transferDone', { name: memberName(transferLandedOn) })}
      </p>}
      {risks.length > 0 && <section className={threadCss.riskSection} aria-label={t('runtimeRisk')}>
        <h2>{t('runtimeRisk')}</h2>
        {risks.map(({ claim, status, view, label, sentenceKey, reason, full, slot, detail }) => <Fragment key={`${claim.claimRef}:${slot}`}>
          <p className={threadCss.riskRow}>
            <TeamPresenceDot status={view} t={t} />
            <span title={full}><strong className={threadCss.riskClass}>{label}</strong> · {t(sentenceKey, { member: status.member.handle })}{reason === undefined ? '' : ` — ${reason}`}</span>
          </p>
          <BlockerDetail detail={detail} t={t} />
        </Fragment>)}
      </section>}
      {task !== undefined && thread !== undefined && (() => {
        const activeClaims = activeProjection?.claims.filter(claim => claim.taskRef === task.taskRef && claim.state === 'active') ?? []
        return <Modal
          open={confirmingAccept}
          onClose={() => { if (!pending) setConfirmingAccept(false) }}
          title={t('acceptEarlyTitle')}
          closeLabel={t('cancel')}
          footer={<>
            <Button variant="outline" disabled={pending} onClick={() => { setConfirmingAccept(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={pending} onClick={() => { void mutateTask('accept') }}>{mutating === 'accept' ? t('acceptingTask') : t('acceptTask')}</Button>
          </>}
        >
          <p className={css.confirmBody}>{t('acceptEarlyBody', { count: activeClaims.length })}</p>
          <ul className={css.confirmList}>
            {activeClaims.map(claim => (
              <li key={claim.claimRef}>{memberName(claim.owner)} · {claim.direction}</li>
            ))}
          </ul>
          {whiteboardGates.length > 0 && <div data-accept-gates>
            <p className={css.confirmBody}>{t('acceptGatesSummary', { signed: signedGates.length, unsigned: unsignedGates.length })}</p>
            <ul className={css.confirmList}>
              {whiteboardGates.map(gate => <li key={gate.gateId} data-accept-gate={gate.gateId} data-signed={gate.signedBy === undefined ? 'no' : 'yes'}>
                {gate.signedBy === undefined ? t('acceptGateUnsigned', { label: gate.label }) : t('acceptGateSigned', { label: gate.label })}
              </li>)}
            </ul>
          </div>}
        </Modal>
      })()}
    </div>

    <div className={task === undefined ? undefined : threadCss.taskDetailBody}>
     <section ref={timelineRef} onScroll={onTimelineScroll} className={css.timeline} aria-label={t('timelineLabel')}>
      <div className={css.timelineContent}>
        {loading && activeProjection === undefined && error === undefined && <div className={css.emptySurface}><p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('loadingThread')}</p></div>}
        {activeProjection === undefined && error !== undefined && <div className={css.errorState} role="alert"><span>{error}</span><Button size="sm" variant="outline" onClick={() => { void readCurrent() }}>{t('retry')}</Button></div>}
        {olderFacts.length > 0 && <section className={threadCss.historySection} aria-label={t('olderHistory')}><h2>{t('olderHistory')}</h2>{renderFactBlocks(olderFacts, undefined, taskCards.filter(card => card.sequence < (currentFactsWithAnchor[0]?.sequence ?? Number.POSITIVE_INFINITY)))}</section>}
        {historyHasMore && <div className={css.timelineAction}><Button size="sm" onClick={() => { void loadOlder() }}>{t('loadOlder')}</Button></div>}
        {currentFactsWithAnchor.length > 0 && <section className={threadCss.publicSection}>
          {renderFactBlocks(currentFactsWithAnchor, unreadBoundary, taskCards.filter(card => card.sequence >= (currentFactsWithAnchor[0]?.sequence ?? 0)))}
        </section>}
        {autoReadExhausted && <div className={css.timelineAction} role="alert">
          <span>{t('autoReadIncomplete')}</span>
          <Button size="sm" onClick={retryAutoRead} disabled={loading}>{t('retry')}</Button>
        </div>}
        {newFactsCount > 0 && <div className={threadCss.newUpdates} role="status">
          <button type="button" className={threadCss.newUpdatesJump} onClick={jumpToNewest}>{t('newUpdatesJump', { count: newFactsCount })}</button>
        </div>}
      </div>
    </section>

    {activeProjection !== undefined && thread !== undefined ? (
      task?.resolution === 'closed'
        ? <div className={threadCss.closedBar} data-team-closed>
            {error !== undefined && <p className={css.error} role="alert">{error}</p>}
            <div className={threadCss.closedNotice}>
              <span>{t('taskClosedNotice')}</span>
              <Button size="sm" variant="outline" disabled={pending} onClick={() => { void mutateTask('reopen') }}>{t('reopenTask')}</Button>
            </div>
          </div>
        : <TeamComposer
      workspaceId={workspaceId}
      humanName={humanName}
      key={draftKey}
      members={members}
      followerMemberIds={followerIds}
      projectMemberIds={projectMemberIds}
      ownerMemberIds={projectOwnerIds}
      drafts={drafts}
      draftKey={draftKey}
      pending={pending}
      {...(error === undefined ? {} : { error })}
      onEdit={clearSendState}
      onSubmit={() => { void sendReply() }}
      placeholder={t('replyPlaceholder')}
      pendingFiles={pendingFiles}
      onFilesChange={setPendingFiles}
      {...(replyTo === undefined ? {} : {
        replyTo,
        onCancelReply: () => { setReplyTarget(undefined) },
      })}
      t={t}
    />
    ) : <div />}
       </div>

     {task !== undefined && <aside className={threadCss.taskDetailRail} data-testid="task-detail-rail" aria-label={t('taskLabel', { number: resolvedTaskNumber ?? '…' })}>
       <div className={threadCss.taskDetailRailHeader}>{t('taskLabel', { number: resolvedTaskNumber ?? '…' })}</div>
       <p className={threadCss.taskDetailSources} data-task-board-sources>{t('taskBoardSources')}</p>
       <section className={threadCss.taskDetailBlock} aria-label={t('taskBoardStatusBlock')} data-task-participants>
         <h2>{t('taskBoardStatusBlock')}</h2>
         <p className={threadCss.taskDetailByline} data-task-detail-accountable>{t('boardAccountable', { name: memberName(task.accountable) })}</p>
         <div className={threadCss.taskExecutorRow} data-task-detail-executor>
           <span className={threadCss.taskDetailByline}>{t('boardExecutorRole')}</span>
           {activeTaskClaims.length === 0
             ? <span className={threadCss.taskDetailEmpty}>{t('boardNoClaimer')}</span>
             : activeTaskClaims.map(claim => <button type="button" className={threadCss.taskExecutorChip} key={claim.claimRef}
                 onClick={() => { insertMention(claim.owner) }}>
                 <span className={css.mention}>@{mentionHandlesMap.get(claim.owner) ?? memberName(claim.owner)}</span>
               </button>)}
         </div>
       </section>
       {whiteboardNotice !== undefined && <p className={threadCss.taskWhiteboardNotice} role="alert" data-whiteboard-notice>{whiteboardNotice}</p>}
       <section className={threadCss.taskDetailBlock} data-task-write-block aria-label={t('taskBoardGoal')}>
         <h2>{t('taskBoardGoal')}</h2>
         <div className={threadCss.taskWriteSlot} data-task-write-slot="goal" data-task-write-state={whiteboard?.goal === undefined ? 'empty' : 'written'}>
           {whiteboard?.goal === undefined
             ? <p className={threadCss.taskWriteSlotState}>{t('whiteboardGoalEmpty')}</p>
             : <>
                 <p className={threadCss.taskWhiteboardValue} data-whiteboard-goal>{whiteboard.goal.text}</p>
                 <p className={threadCss.taskWhiteboardByline} data-whiteboard-goal-version={whiteboard.version ?? 1}>{t('whiteboardWrittenBy', { name: memberName(whiteboard.goal.author), at: formatAbsoluteTime(whiteboard.goal.at) })} · {t('whiteboardGoalVersion', { version: whiteboard.version ?? 1 })}</p>
               </>}
         </div>
         {canDefine && !whiteboardEditing && <button type="button" className={threadCss.taskWhiteboardAction} onClick={() => {
           setGoalDraft(whiteboard?.goal?.text ?? '')
           setGatesDraft((whiteboard?.gates ?? []).map(gate => gate.label).join('\n'))
           setWhiteboardEditing(true)
         }}>{t('whiteboardEdit')}</button>}
         {whiteboardEditing && <form className={threadCss.taskWhiteboardEditor} onSubmit={event => { event.preventDefault(); void submitWhiteboardDraft() }}>
           <label className={threadCss.taskWhiteboardField}>{t('taskBoardGoal')}
             <textarea aria-label={t('whiteboardGoalField')} value={goalDraft} onChange={event => { setGoalDraft(event.target.value) }} />
           </label>
           <label className={threadCss.taskWhiteboardField}>{t('whiteboardGatesField')}
             <textarea aria-label={t('whiteboardGatesField')} value={gatesDraft} onChange={event => { setGatesDraft(event.target.value) }} />
           </label>
           <div className={threadCss.taskWhiteboardActions}>
             <button type="submit" className={threadCss.taskWhiteboardAction} disabled={whiteboardPending}>{t('whiteboardSave')}</button>
             <button type="button" className={threadCss.taskWhiteboardAction} disabled={whiteboardPending} onClick={() => { setWhiteboardEditing(false) }}>{t('cancel')}</button>
           </div>
         </form>}
       </section>
       <section className={threadCss.taskDetailBlock} data-task-write-block aria-label={t('taskBoardGate')}>
         <h2>{t('taskBoardGate')}</h2>
         <div className={threadCss.taskWriteSlot} data-task-write-slot="gate" data-task-write-state={whiteboardGates.length === 0 ? 'empty' : 'written'}>
           {whiteboardGates.length === 0
             ? <p className={threadCss.taskWriteSlotState}>{t('whiteboardGateEmpty')}</p>
             : <ul className={threadCss.taskGateList}>
                 {whiteboardGates.map(gate => <li key={gate.gateId} data-whiteboard-gate={gate.gateId}>
                   <span className={threadCss.taskGateLabel}>{gate.label}</span>
                   {gate.signedBy === undefined
                     ? <>
                         {gate.recheckOf !== undefined && <span className={threadCss.taskGateSignature} data-whiteboard-recheck={gate.recheckOf.version}>{t('whiteboardRecheckNeeded')} {t('whiteboardRecheckLast', { name: memberName(gate.recheckOf.signedBy), at: formatAbsoluteTime(gate.recheckOf.signedAt) })}</span>}
                         {canAccept ? <button type="button" className={threadCss.taskWhiteboardAction} disabled={whiteboardPending}
                           onClick={() => { void writeWhiteboard({ kind: 'tick', gateId: gate.gateId, checked: true, version: whiteboard?.version ?? 1 }) }}>{t('whiteboardSign')}</button> : null}
                       </>
                     : <span className={threadCss.taskGateSignature} data-whiteboard-signature>{t('whiteboardSigned', { name: memberName(gate.signedBy), at: formatAbsoluteTime(gate.signedAt ?? '') })}</span>}
                   {gate.signedBy !== undefined && gate.signedBy === projectView?.humanMemberId && task.resolution === 'open' && <button type="button" className={threadCss.taskWhiteboardAction} disabled={whiteboardPending}
                     onClick={() => { void writeWhiteboard({ kind: 'tick', gateId: gate.gateId, checked: false, version: whiteboard?.version ?? 1 }) }}>{t('whiteboardUnsign')}</button>}
                 </li>)}
               </ul>}
         </div>
         {task.resolution === 'accepted' && unsignedGates.length > 0 && <p className={threadCss.taskWriteSlotState} data-whiteboard-unchecked>{t('whiteboardUncheckedAfterAccept', { count: unsignedGates.length })}</p>}
       </section>
       <section className={threadCss.taskDetailBlock} data-task-write-block aria-label={t('taskBoardAttempts')}>
         <h2>{t('taskBoardAttempts')}</h2>
         <p className={threadCss.taskWriteSlotState} data-task-attempt-rule>{t('whiteboardAttemptRule')}</p>
         <div className={threadCss.taskWriteSlot} data-task-write-slot="attempts" data-task-write-state={whiteboardAttempts.length === 0 ? 'empty' : 'written'}>
           {whiteboardAttempts.length === 0
             ? <p className={threadCss.taskWriteSlotState} data-task-attempt-empty>{t('whiteboardAttemptEmpty')}</p>
             : <ul className={threadCss.taskAttemptList}>
                 {whiteboardAttempts.map((attempt, index) => <li key={`${attempt.author}\u0000${attempt.at}\u0000${index}`} data-whiteboard-attempt={index}>
                   <p className={threadCss.taskWhiteboardValue}>{attempt.text}</p>
                   <p className={threadCss.taskWhiteboardByline}>{t('whiteboardAttemptByline', { name: memberName(attempt.author), at: formatAbsoluteTime(attempt.at) })}</p>
                 </li>)}
               </ul>}
         </div>
       </section>
       <section className={threadCss.taskDetailBlock} data-task-candidates aria-label={t('taskCandidates')}>
         <h2>{t('taskCandidates')}</h2>
         {submitted.length > 0 && <div data-task-detail-review-list><ol>{submitted.map(row => <li key={row.messageRef} data-task-candidate-message={row.messageRef}><span>{row.names.join('、')}</span><button type="button" onClick={() => { setReplyTarget(row.messageRef) }}>{t('taskCandidateReview')}</button></li>)}</ol></div>}
         {submitted.length === 0 && <p className={threadCss.taskDetailEmpty} data-task-candidates-empty>{t('taskCandidatesEmpty')}</p>}
       </section>
       <section className={threadCss.taskDetailBlock} aria-label={t('taskBoardRecentBlock')} data-task-activity-block>
         <button type="button" className={threadCss.taskDetailSummary} aria-expanded={activityOpen} onClick={() => { setActivityOpen(value => !value) }}>
           <span>{t('taskBoardRecentBlock')}</span>
           <span aria-hidden="true">{activityOpen ? '▾' : '▸'}</span>
         </button>
         {activityOpen && <div className={threadCss.taskDetailScroll} data-task-activity-scroll>
           {recentActivity.map(fact => <p className={threadCss.taskDetailActivity} key={factKey(fact)} data-task-activity-row={factKey(fact)}>{formatActivity(fact.activity, { t, actorName: memberName, claims: taskClaims })}</p>)}
           {checkpoints?.map(checkpoint => <p className={threadCss.taskDetailActivity} key={checkpoint.checkpointId} data-task-checkpoint={checkpoint.checkpointId}>{t('taskCheckpointRow', { revision: checkpoint.revision, goal: firstSentence(checkpoint.goal) })}</p>)}
           {recentActivity.length === 0 && checkpoints?.length === 0 && <p className={threadCss.taskDetailEmpty} data-task-activity-empty>{t('taskActivityEmpty')}</p>}
         </div>}
       </section>
     </aside>}
   </main>
}

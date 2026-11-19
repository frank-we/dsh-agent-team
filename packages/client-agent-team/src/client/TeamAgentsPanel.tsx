import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentTeamAddMemberRequest,
  AgentTeamClientMemberStatus,
  AgentTeamModelSelection,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconArchiveOutlineRegular, IconEditOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, Input, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import { TeamMemberIdentity } from './TeamMemberRow.tsx'
import { SortableRow, useSidebarRowDrag } from './sidebar-drag.tsx'
import { moveSidebarItem, useSidebarOrder } from './sidebar-order.ts'
import { useSidebarSectionOpen, setSidebarSectionOpen } from './sidebar-sections.ts'
import { mintRequestId } from './requests.ts'
import { diagnosticText, restartOffered } from './TeamPresenceDot.tsx'
import { TeamRowMenu } from './TeamRowMenu.tsx'
import { TeamSidebarSection } from './TeamSidebarSection.tsx'
import { AgentEditorDialog, ModelPickerField, sameModel, warmModelCatalog } from './TeamMemberEditor.tsx'
import { TeamAgentImport } from './TeamAgentImport.tsx'
import createCss from './create.module.css'
import { archiveKey, departuresOf, withdrawKey } from './departures.ts'
import css from './sidebar.module.css'

/**
 * How long an archive/withdraw request may stay in flight before the dialog admits it is stuck.
 * Nothing below the Client bounds this call: the Remote declares no cancellation `signal`, and the
 * transport's only settle paths are a response, a socket failure, or a mount abort. A request can
 * therefore outlive its usefulness without ever rejecting, and the dialog must not be the trap.
 */
export const ARCHIVE_STALL_MS = 20_000

interface TeamAgentsPanelProps {  readonly workspaceId: WorkspaceId
  readonly loadMembers: TeamSidebarProps['loadMembers']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly addMember: TeamSidebarProps['addMember']
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly memberModelTarget: TeamSidebarProps['memberModelTarget']
  readonly submitMemberModelTarget: TeamSidebarProps['submitMemberModelTarget']
  readonly memberToolOptions: TeamSidebarProps['memberToolOptions']
  readonly submitMemberToolSelection: TeamSidebarProps['submitMemberToolSelection']
  readonly recoverMember: TeamSidebarProps['recoverMember']
  readonly archiveMember: TeamSidebarProps['archiveMember']
  readonly joinWorkspace: TeamSidebarProps['joinWorkspace']
  readonly leaveWorkspace: TeamSidebarProps['leaveWorkspace']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly memberSessionId?: AgentTeamClientMemberStatus['member']['sessionId']
  readonly openMemberSession: TeamSidebarProps['openMemberSession']
  readonly onCreatingChange: (request: AgentTeamAddMemberRequest, creating: boolean) => void
  readonly t: TeamSidebarProps['t']
}

type MemberSessionId = AgentTeamClientMemberStatus['member']['sessionId']

type RolloverFollow =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending'; readonly previousSessionId: MemberSessionId; readonly nextSessionId: MemberSessionId }
  | { readonly kind: 'followed'; readonly nextSessionId: MemberSessionId }

/**
 * Follow a Host-initiated Session swap exactly once. The panel follows only once the refreshed status is active, so the
 * commit window never redirects to a Session that does not exist. The seat must still show the previous Session at
 * completion; navigating away first cancels the follow.
 */
function useMemberSessionFollow(
  seatSessionId: MemberSessionId | undefined,
  openMemberSession: TeamSidebarProps['openMemberSession'],
): (statuses: readonly AgentTeamClientMemberStatus[]) => void {
  const observed = useRef(new Map<string, MemberSessionId>())
  const follows = useRef(new Map<string, RolloverFollow>())
  // Refs, so the follow decision reads the live value even through a refresh closure captured before the seat rebinds.
  const seatRef = useRef(seatSessionId)
  seatRef.current = seatSessionId
  const openRef = useRef(openMemberSession)
  openRef.current = openMemberSession
  return useCallback((statuses: readonly AgentTeamClientMemberStatus[]) => {
    for (const status of statuses) {
      const memberId = status.member.memberId
      const current = status.member.sessionId
      const previous = observed.current.get(memberId)
      if (previous === undefined) {
        observed.current.set(memberId, current)
        continue
      }
      if (previous !== current) {
        observed.current.set(memberId, current)
        // Only the exact previous live page arms a follow. A binding change seen before any page is embedded is still recorded as the baseline.
        const seat = seatRef.current
        follows.current.set(memberId, seat !== undefined && previous === seat
          ? { kind: 'pending', previousSessionId: previous, nextSessionId: current }
          : { kind: 'idle' })
      }
      const follow = follows.current.get(memberId)
      if (follow?.kind === 'pending' && follow.nextSessionId === current && status.availability === 'active') {
        const seat = seatRef.current
        follows.current.set(memberId, { kind: 'followed', nextSessionId: current })
        if (seat !== undefined && seat === follow.previousSessionId) openRef.current(follow.nextSessionId)
      }
    }
  }, [])
}

export function TeamAgentsPanel({ workspaceId, loadMembers, subscribeChanges, addMember, updateMember, memberModelTarget, submitMemberModelTarget, memberToolOptions, submitMemberToolSelection, recoverMember, archiveMember, joinWorkspace, leaveWorkspace, loadModels, memberSessionId, openMemberSession, onCreatingChange, t }: TeamAgentsPanelProps) {
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [formOpen, setFormOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [handle, setHandle] = useState('')
  const [description, setDescription] = useState('')
  const [model, setModel] = useState<AgentTeamModelSelection | undefined>(undefined)
  const [creating, setCreating] = useState(false)
  const [retryRequest, setRetryRequest] = useState<AgentTeamAddMemberRequest>()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const agentRefs = useMemo(() => members.map(status => status.member.memberId), [members])
  const orderedAgentRefs = useSidebarOrder(workspaceId, 'agents', agentRefs)
  const orderedMembers = useMemo(() => {
    const byId = new Map(members.map(status => [status.member.memberId, status]))
    return orderedAgentRefs.map(memberId => byId.get(memberId)).filter(status => status !== undefined)
  }, [orderedAgentRefs, members])
  const applyMove = (movedRef: typeof agentRefs[number], targetRef: typeof agentRefs[number], marker: 'before' | 'after'): void => {
    void moveSidebarItem(workspaceId, 'agents', orderedAgentRefs, movedRef, targetRef, marker)
  }
  const drag = useSidebarRowDrag({ refs: orderedAgentRefs, onCommit: applyMove })
  const sectionOpen = useSidebarSectionOpen(workspaceId, 'agents')
  const followRollover = useMemberSessionFollow(memberSessionId, openMemberSession)

  const loadedRef = useRef(false)
  const mountedRef = useRef(false)
  const refresh = useCallback(async () => {
    if (!loadedRef.current) setLoading(true)
    const result = await loadMembers({ workspaceId })
    // A panel the user already left changes nothing; the key-remounted successor owns the roster state now.
    if (!mountedRef.current) return
    if (result.ok) {
      const next = result.value.filter(status => status.member.state !== 'inactive' && status.member.state !== 'archived')
      setMembers(next)
      followRollover(next)
      setError(undefined)
      loadedRef.current = true
    } else {
      setError(result.error.message)
    }
    setLoading(false)
  }, [loadMembers, workspaceId, followRollover])

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  // Mount-scoped, not per refresh: presence wakes must not refetch the catalog.
  useEffect(() => { warmModelCatalog(loadModels) }, [loadModels])
  useEffect(() => subscribeChanges({ kind: 'workspace', workspaceId }, update => {
    if (update.type === 'failed') {
      setError(update.message)
      return
    }
    void refresh()
  }), [subscribeChanges, refresh, workspaceId])
  // Presence commits nothing and wakes only this scope, so dots stay live without a catalog refetch.
  useEffect(() => subscribeChanges({ kind: 'presence', workspaceId }, update => {
    if (update.type === 'failed') {
      setError(update.message)
      return
    }
    void refresh()
  }), [subscribeChanges, refresh, workspaceId])

  const closeForm = () => {
    if (creating) return
    setFormOpen(false)
    queueMicrotask(() => { triggerRef.current?.focus() })
  }

  const provision = async (request: AgentTeamAddMemberRequest) => {
    setCreating(true)
    onCreatingChange(request, true)
    setError(undefined)
    setRetryRequest(request)
    try {
      const result = await addMember(request)
      if (result.ok) {
        const committed = { ...result.value.status, workspaceIds: result.value.workspaceIds }
        setMembers(current => {
          const retained = current.filter(status => status.member.memberId !== committed.member.memberId)
          return committed.member.state === 'inactive' || committed.member.state === 'archived' ? retained : [...retained, committed]
        })
        setHandle('')
        setDescription('')
        setModel(undefined)
        setFormOpen(false)
        if (result.value.status.presence === 'unavailable') {
          setError(diagnosticText(result.value.status) || t('statusUnavailable'))
        } else {
          setRetryRequest(undefined)
        }
        queueMicrotask(() => { triggerRef.current?.focus() })
      } else {
        await refresh()
        setError(result.error.message)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCreating(false)
      onCreatingChange(request, false)
    }
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalizedHandle = handle.trim()
    const normalizedDescription = description.trim()
    if (normalizedHandle.length === 0 || creating) return
    const sameRequest = retryRequest !== undefined && retryRequest.workspaceId === workspaceId
      && retryRequest.handle === normalizedHandle && retryRequest.description === normalizedDescription
      && sameModel(retryRequest.model, model)
      && retryRequest.projectRefs.length === 0
    void provision(sameRequest ? retryRequest : {
      requestId: mintRequestId(),
      workspaceId,
      handle: normalizedHandle,
      description: normalizedDescription,
      presetId: 'team-member',
      // No initial Projects: the Member joins later from the Project side, reachable through its DM view meanwhile.
      projectRefs: [],
      ...(model === undefined ? {} : { model }),
    })
  }

  // `members` is empty both before the first successful load and after a failed
  // one, so claiming the roster is empty additionally requires a clear error.
  const showEmptyRoster = !loading && error === undefined && members.length === 0

  return (
    <div className={css.panel}>
      <Modal
        open={formOpen}
        onClose={closeForm}
        title={t('addAgent')}
        closeLabel={t('close')}
        contentClassName={createCss.dialogContent!}
        footer={<><Button variant="outline" disabled={creating} onClick={closeForm}>{t('cancel')}</Button>{!importing && <Button type="submit" form="team-agent-create-form" variant="primary" disabled={creating || handle.trim().length === 0}>{creating ? t('creatingAgent') : t('createAgent')}</Button>}</>}
      >
        <Button className={createCss.modeSwitch!} variant="outline" disabled={creating} aria-expanded={importing} onClick={() => { setImporting(value => !value); setError(undefined) }}>{importing ? t('createAgent') : t('importAgentTitle')}</Button>
        {formOpen && importing ? <TeamAgentImport workspaceId={workspaceId} loadMembers={loadMembers} joinWorkspace={joinWorkspace} onPending={setCreating} onJoined={async () => { await refresh(); setFormOpen(false); queueMicrotask(() => { triggerRef.current?.focus() }) }} t={t} /> : <form id="team-agent-create-form" className={createCss.form} onSubmit={submit}>
          <label className={createCss.field}>
            <span>{t('agentName')}</span>
            <Input className={createCss.input!} value={handle} onChange={event => { setHandle(event.target.value); setRetryRequest(undefined) }} disabled={creating} autoFocus />
          </label>
          <label className={createCss.field}>
            <span>{t('agentDescription')}{t('optionalSuffix')}</span>
            <Input className={createCss.input!} value={description} placeholder={t('agentDescriptionPlaceholder')} onChange={event => { setDescription(event.target.value); setRetryRequest(undefined) }} disabled={creating} />
          </label>
          <ModelPickerField model={model} onModelChange={choice => { setModel(choice); setRetryRequest(undefined) }} loadModels={loadModels} disabled={creating} t={t} />
          {formOpen && error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
        </form>}
      </Modal>
      <TeamSidebarSection
        title={t('agents')}
        open={sectionOpen}
        onToggle={open => { setSidebarSectionOpen(workspaceId, 'agents', open) }}
        actions={(
          <Tooltip label={t('addAgent')} delayMs={500}>
            <button ref={triggerRef} type="button" className={css.iconButton} aria-label={t('addAgent')} onClick={() => { setError(undefined); setImporting(false); setFormOpen(true) }}>
              <IconPlusOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
      >
        {loading && members.length === 0 && <p className={css.emptyState}>{t('loadingAgents')}</p>}
        {showEmptyRoster && <p className={css.emptyState}>{t('emptyAgents')}</p>}
        <div className={css.agentList}>
          {orderedMembers.map(status => (
            <SortableRow key={status.member.memberId} drag={drag} orderKey={status.member.memberId}>
              <AgentRow workspaceId={workspaceId} leaveWorkspace={leaveWorkspace} status={status} {...(memberSessionId === undefined ? {} : { current: status.member.sessionId === memberSessionId })} updateMember={updateMember} memberModelTarget={memberModelTarget} submitMemberModelTarget={submitMemberModelTarget} memberToolOptions={memberToolOptions} submitMemberToolSelection={submitMemberToolSelection} subscribeChanges={subscribeChanges} recoverMember={recoverMember} archiveMember={archiveMember} loadModels={loadModels} openMemberSession={openMemberSession} onUpdated={refresh} t={t} />
            </SortableRow>
          ))}
        </div>
      </TeamSidebarSection>
      {!formOpen && error !== undefined && (
        <div className={css.retryError} role="alert">
          <span>{error}</span>
          {retryRequest !== undefined && <button type="button" className={css.textButton} disabled={creating} onClick={() => { setFormOpen(true) }}>{t('retry')}</button>}
        </div>
      )}
    </div>
  )
}

function AgentRow({ workspaceId, leaveWorkspace, status, current, updateMember, memberModelTarget, submitMemberModelTarget, memberToolOptions, submitMemberToolSelection, subscribeChanges, recoverMember, archiveMember, loadModels, openMemberSession, onUpdated, t }: {
  readonly workspaceId: WorkspaceId
  readonly leaveWorkspace: TeamSidebarProps['leaveWorkspace']
  readonly status: AgentTeamClientMemberStatus
  /** This Member's Session is the one embedded in the conversation seat. */
  readonly current?: boolean
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly memberModelTarget: TeamSidebarProps['memberModelTarget']
  readonly submitMemberModelTarget: TeamSidebarProps['submitMemberModelTarget']
  readonly memberToolOptions: TeamSidebarProps['memberToolOptions']
  readonly submitMemberToolSelection: TeamSidebarProps['submitMemberToolSelection']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly recoverMember: TeamSidebarProps['recoverMember']
  readonly archiveMember: TeamSidebarProps['archiveMember']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly openMemberSession: TeamSidebarProps['openMemberSession']
  readonly onUpdated: () => Promise<void> | void
  readonly t: TeamSidebarProps['t']
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [archiving, setArchiving] = useState(false)
  const [rowAlert, setRowAlert] = useState<string>()
  const [archivePending, setArchivePending] = useState(false)
  const [archiveStalled, setArchiveStalled] = useState(false)
  const withdrawing = workspaceId !== status.member.workspaceId
  const departureKey = withdrawing
    ? withdrawKey({ workspaceId, memberId: status.member.memberId })
    : archiveKey({ memberId: status.member.memberId })
  /** The Client instance's departure coordinator: the flight belongs here, not to this row. */
  const departures = departuresOf(withdrawing ? leaveWorkspace : archiveMember)
  /**
   * Only a request whose fate is still unknown blocks dismissal. Once the stall window has passed the reader can
   * leave; the submission itself stays refused for as long as the flight lives.
   */
  const archiveLocked = archivePending && !archiveStalled
  useEffect(() => {
    if (!archivePending) return
    const timer = setTimeout(() => { setArchiveStalled(true) }, ARCHIVE_STALL_MS)
    return () => { clearTimeout(timer) }
  }, [archivePending])
  // The Host steers a live session, rebuilds an orphaned composition, or re-runs a failed activation.
  const recover = async (): Promise<void> => {
    try {
      const result = await recoverMember({
        requestId: mintRequestId(),
        workspaceId: status.member.workspaceId,
        memberId: status.member.memberId,
      })
      await onUpdated()
      if (!result.ok) {
        setRowAlert(t('restartFailed', { message: result.error.message }))
        return
      }
      if (result.value.status.availability === 'unavailable') {
        setRowAlert(t('restartStillUnavailable', { diagnostic: diagnosticText(result.value.status) || t('statusUnavailable') }))
        return
      }
      setRowAlert(undefined)
      // A page opened while the Member was down predates the live Session;
      // re-selecting is a no-op when already bound and rebinds when stale.
      if (current === true) openMemberSession(status.member.sessionId)
    } catch (cause) {
      setRowAlert(t('restartFailed', { message: cause instanceof Error ? cause.message : String(cause) }))
    }
  }
  /** Show what a flight settled into — the same two outcomes the submitting row would have shown. */
  const settleArchive = async (submission: Promise<{ readonly ok: boolean; readonly error?: { readonly message: string } }>): Promise<void> => {
    try {
      const result = await submission
      if (!result.ok) throw new Error(result.error?.message ?? '')
      setArchiving(false)
      await onUpdated()
    } catch (cause) {
      setRowAlert(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setArchivePending(false)
      setArchiveStalled(false)
    }
  }
  const archive = async (): Promise<void> => {
    if (archivePending) return
    setArchivePending(true)
    setArchiveStalled(false)
    setRowAlert(undefined)
    // Identity belongs to the coordinator: a flight still running under this key answers with its own promise, so a
    // second confirm after a Workspace round trip never issues a second write.
    const request = { requestId: mintRequestId(), memberId: status.member.memberId }
    await settleArchive(withdrawing ? leaveWorkspace({ ...request, workspaceId }) : archiveMember(request))
  }
  // A row mounted after the one that submitted can still be the one the answer arrives at.
  useEffect(() => {
    const flight = departures?.flight(departureKey)
    if (flight === undefined) return
    setArchivePending(true)
    if (Date.now() - flight.startedAt >= ARCHIVE_STALL_MS) setArchiveStalled(true)
    void settleArchive(flight.promise as Promise<{ readonly ok: boolean; readonly error?: { readonly message: string } }>)
  }, [departureKey, departures])
  return (
    <>
      <div className={css.agentRow} data-agent-row data-menu-open={menuOpen || undefined}>
        <button type="button" className={css.agentSelect} aria-label={t('openAgentSession', { name: status.member.handle })} aria-current={current ? 'page' : undefined} disabled={status.availability !== 'active'} onClick={() => {
          openMemberSession(status.member.sessionId, message => {
            setRowAlert(t('openAgentSessionFailed', { name: status.member.handle.replace(/^@/, ''), message }))
          })
        }}>
          <TeamMemberIdentity status={status} name={status.member.handle.replace(/^@/, '')} className={css.agentCopy} t={t} />
        </button>
        <span className={css.rowMenu}>
          <TeamRowMenu
            label={t('actionsAgent', { name: status.member.handle })}
            items={[
              { id: 'edit', label: t('editAgent'), icon: <IconEditOutlineRegular /> },
              ...((status.presence === 'error' || status.diagnostic?.class === 'notification-stopped')
                ? [{ id: 'resume', label: t('resumeAgent'), icon: <IconPlayOutlineRegular /> }] : []),
              ...(status.availability === 'unavailable' && restartOffered(status) ? [{ id: 'restart', label: t('restartAgent'), icon: <IconRefreshOutlineRegular /> }] : []),
              { id: 'archive', label: t(withdrawing ? 'withdrawAgent' : 'archiveAgent'), icon: <IconArchiveOutlineRegular size={16} />, danger: true },
            ]}
            onSelect={(id) => {
              if (id === 'edit') setEditing(true)
              else if (id === 'archive') setArchiving(true)
              else void recover()
            }}
            onOpenChange={setMenuOpen}
          />
        </span>
      </div>
      {!archiving && rowAlert !== undefined && <div className={css.rowAlert} role="alert">{rowAlert}</div>}
      {archiving && (
        <Modal
          open
          onClose={() => { if (!archiveLocked) setArchiving(false) }}
          title={t(withdrawing ? 'withdrawAgentTitle' : 'archiveAgentTitle', { name: status.member.handle })}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={archiveLocked} onClick={() => { setArchiving(false) }}>{t('cancel')}</Button>
            <Button variant="primary" disabled={archivePending} onClick={() => { void archive() }}>{t(withdrawing ? 'withdrawAgent' : 'archiveAgentConfirm')}</Button>
          </>}
        >
          <p className={createCss.error}>{t(withdrawing ? 'withdrawAgentNotice' : 'archiveAgentNotice', { name: status.member.handle })}</p>
          {!withdrawing && status.workspaceIds.length > 1 && <p>{t('archiveOtherWorkspaces', { count: status.workspaceIds.length - 1 })}</p>}
          {archiveStalled && <p className={css.editHint} role="status">{t('archiveStalledNotice')}</p>}
          {rowAlert !== undefined && <p className={createCss.error} role="alert">{rowAlert}</p>}
        </Modal>
      )}
      {editing && (
        <AgentEditorDialog
          status={status}
          updateMember={updateMember}
          memberModelTarget={memberModelTarget}
          submitMemberModelTarget={submitMemberModelTarget}
          memberToolOptions={memberToolOptions}
          submitMemberToolSelection={submitMemberToolSelection}
          subscribeChanges={subscribeChanges}
          workspaceId={workspaceId}
          loadModels={loadModels}
          onCommitted={onUpdated}
          onClose={() => { setEditing(false) }}
          t={t}
        />
      )}
    </>
  )
}

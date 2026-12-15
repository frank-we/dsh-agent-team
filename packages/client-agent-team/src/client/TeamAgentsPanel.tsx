import type { SessionId } from '@deepseek-ai/dsh-session'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type {
  AgentTeamAbandonMemberSessionRejection,
  AgentTeamAddMemberFromProfileRequest,
  AgentTeamAddMemberRequest,
  AgentTeamCheckMemberModelRouteResult,
  AgentTeamClientMemberSession,
  AgentTeamClientMemberStatus,
  AgentTeamModelSelection,
  AgentTeamProfileId,
  AgentTeamProfileRevisionId,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, IconArchiveOutlineRegular, IconEditOutlineRegular, IconPlayOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, Input, Modal, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import { memberExecutionView, type MemberExecutionView } from './memberExecution.ts'
import type { TeamKey } from './locales.ts'
import { BlockerDetail } from './blocker-detail.tsx'
import { TeamMemberIdentity } from './TeamMemberRow.tsx'
import { SortableRow, useSidebarRowDrag } from './sidebar-drag.tsx'
import { moveSidebarItem, useSidebarOrder } from './sidebar-order.ts'
import { useSidebarSectionOpen, setSidebarSectionOpen } from './sidebar-sections.ts'
import { mintRequestId } from './requests.ts'
import { diagnosticText, restartOffered } from './TeamPresenceDot.tsx'
import { memberBlockerCopy, memberBlockers } from './member-blocker-text.ts'
import { formatRiskClass } from './team-formatters.ts'
import { TeamRowMenu } from './TeamRowMenu.tsx'
import { TeamSidebarSection } from './TeamSidebarSection.tsx'
import { AgentEditorDialog, ModelPickerField, sameModel, warmModelCatalog } from './TeamMemberEditor.tsx'
import { MemberMemoryDialog } from './MemberMemoryDialog.tsx'
import { MemberManagementDialog } from './MemberManagementDialog.tsx'
import { ProfileCreateDialog } from './ProfileCreateDialog.tsx'
import { SingleMenuField } from './single-menu-field.tsx'
import { isSharedProfile } from './profile/profile-authoring.ts'
import { TeamAgentImport } from './TeamAgentImport.tsx'
import createCss from './create.module.css'
import { archiveKey, departuresOf, withdrawKey, type DepartureFlight } from './departures.ts'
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
  readonly addMemberFromProfile: TeamSidebarProps['addMemberFromProfile']
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly memberModelTarget: TeamSidebarProps['memberModelTarget']
  readonly submitMemberModelTarget: TeamSidebarProps['submitMemberModelTarget']
  readonly memberProfiles: TeamSidebarProps['memberProfiles']
  readonly workspaceNameOf?: (workspaceId: string) => string | undefined
  readonly memberToolOptions: TeamSidebarProps['memberToolOptions']
  readonly memberMemory: TeamSidebarProps['memberMemory']
  readonly memberAdoptedPersona: TeamSidebarProps['memberAdoptedPersona']
  readonly memberMemoryFile: TeamSidebarProps['memberMemoryFile']
  readonly submitMemberToolSelection: TeamSidebarProps['submitMemberToolSelection']
  readonly managementGrants: TeamSidebarProps['managementGrants']
  readonly grantMemberManagement: TeamSidebarProps['grantMemberManagement']
  readonly revokeMemberManagement: TeamSidebarProps['revokeMemberManagement']
  readonly recoverMember: TeamSidebarProps['recoverMember']
  readonly abandonMemberSession: TeamSidebarProps['abandonMemberSession']
  readonly archiveMember: TeamSidebarProps['archiveMember']
  readonly joinWorkspace: TeamSidebarProps['joinWorkspace']
  readonly leaveWorkspace: TeamSidebarProps['leaveWorkspace']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly checkModelRoute: TeamSidebarProps['checkModelRoute']
  readonly memberSessionId?: SessionId
  readonly openMemberSession: TeamSidebarProps['openMemberSession']
  readonly onCreatingChange: (pending: TeamCreationPending, creating: boolean) => void
  readonly t: TeamSidebarProps['t']
}

/**
 * The fields a pending creation is published with. Both creation paths carry them and nothing else, so the projection
 * that lists in-flight creations keeps one shape instead of borrowing the manual request's configuration fields.
 */
export type TeamCreationPending = Pick<AgentTeamAddMemberRequest, 'requestId' | 'workspaceId' | 'handle' | 'description'>

type MemberSessionId = SessionId

/** The Session this Member runs in one Workspace; absent when that Workspace has not started one there. */
function sessionFor(status: AgentTeamClientMemberStatus, workspaceId: WorkspaceId): AgentTeamClientMemberSession | undefined {
  return status.sessions.find(session => session.workspaceId === workspaceId)
}

/**
 * Where a failure happened, said only when the projection can prove it. A diagnostic names its Session or nothing; the
 * Session names its Workspace only when that Workspace holds a Binding here. Without both links the row stays silent
 * about location rather than guessing one, because naming the wrong Workspace is the same defect this card removes.
 */
function failureLocationNote(status: AgentTeamClientMemberStatus, view: MemberExecutionView, workspaceId: WorkspaceId, t: TeamSidebarProps['t']): string | undefined {
  const failedSessionId = view.diagnostic?.sessionId
  if (failedSessionId === undefined) return undefined
  const holder = status.sessions.find(session => session.sessionId === failedSessionId)
  return holder === undefined || holder.workspaceId === workspaceId ? undefined : t('diagnosticOtherWorkspaceSession')
}

/** Both departure Remotes answer a `RemoteResult`; a failure always carries its message. */
type AggregateDepartureResult = Awaited<ReturnType<TeamSidebarProps['archiveMember']>> | Awaited<ReturnType<TeamSidebarProps['leaveWorkspace']>>

type RolloverFollow =
  | { readonly kind: 'idle' }
  | { readonly kind: 'pending'; readonly previousSessionId: MemberSessionId; readonly nextSessionId: MemberSessionId }
  | { readonly kind: 'followed'; readonly nextSessionId: MemberSessionId }

/**
 * Follow a Host-initiated Session swap exactly once, in the Workspace whose Session the seat shows. The per-Workspace
 * collection is the only source: `member.sessionId` means the origin Session, so reading it here would mistake an origin
 * rollover for a swap in whichever Workspace the reader happens to be browsing, and drag a seat that is not in it. A seat
 * names its Workspace by being that Workspace's Session, so the previous index answers which Workspace may steer it; with
 * no seat, or one no Workspace claims, nothing is followed. The panel follows only once the refreshed status is active, so
 * the commit window never redirects to a Session that does not exist; navigating away first cancels the follow.
 */
function useMemberSessionFollow(
  seatSessionId: MemberSessionId | undefined,
  openMemberSession: TeamSidebarProps['openMemberSession'],
): (statuses: readonly AgentTeamClientMemberStatus[]) => void {
  const observed = useRef(new Map<string, ReadonlyMap<WorkspaceId, MemberSessionId | undefined>>())
  const follows = useRef(new Map<string, RolloverFollow>())
  // Refs, so the follow decision reads the live value even through a refresh closure captured before the seat rebinds.
  const seatRef = useRef(seatSessionId)
  seatRef.current = seatSessionId
  const openRef = useRef(openMemberSession)
  openRef.current = openMemberSession
  return useCallback((statuses: readonly AgentTeamClientMemberStatus[]) => {
    for (const status of statuses) {
      const memberId = status.member.memberId
      const current: ReadonlyMap<WorkspaceId, MemberSessionId | undefined> =
        new Map(status.sessions.map(session => [session.workspaceId, session.sessionId]))
      const previous = observed.current.get(memberId)
      observed.current.set(memberId, current)
      if (previous === undefined) continue
      const seat = seatRef.current
      // No seat means no page in this Member's Session, so nothing may be steered; a seat no Workspace claims is stale.
      const seatWorkspaceId = seat === undefined
        ? undefined
        : [...previous.entries()].find(([, sessionId]) => sessionId === seat)?.[0]
      if (seat === undefined || seatWorkspaceId === undefined) {
        follows.current.delete(memberId)
        continue
      }
      const now = current.get(seatWorkspaceId)
      if (previous.get(seatWorkspaceId) !== now) {
        // Only a swap in the seat's own Workspace arms a follow, and only while the seat still shows the replaced Session.
        follows.current.set(memberId, now === undefined ? { kind: 'idle' } : { kind: 'pending', previousSessionId: seat, nextSessionId: now })
      }
      const follow = follows.current.get(memberId)
      // Only the seat's own address may steer it, so the follow waits for that address to report itself active; the
      // origin aggregate would let a Session elsewhere look ready and drag a seat that is not in it.
      const seatActive = memberExecutionView(status, seatWorkspaceId).availability === 'active'
      if (follow?.kind === 'pending' && follow.nextSessionId !== undefined && follow.nextSessionId === now && seatActive) {
        follows.current.set(memberId, { kind: 'followed', nextSessionId: follow.nextSessionId })
        if (seat === follow.previousSessionId) openRef.current(follow.nextSessionId)
      }
    }
  }, [])
}

export function TeamAgentsPanel({ workspaceId, workspaceNameOf, loadMembers, subscribeChanges, addMember, addMemberFromProfile, updateMember, memberModelTarget, submitMemberModelTarget, memberProfiles, memberToolOptions, memberMemory, memberMemoryFile, memberAdoptedPersona, submitMemberToolSelection, managementGrants, grantMemberManagement, revokeMemberManagement, recoverMember, abandonMemberSession, archiveMember, joinWorkspace, leaveWorkspace, loadModels, checkModelRoute, memberSessionId, openMemberSession, onCreatingChange, t }: TeamAgentsPanelProps) {
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const [formOpen, setFormOpen] = useState(false)
  const [profileDialogOpen, setProfileDialogOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [handle, setHandle] = useState('')
  const [description, setDescription] = useState('')
  const [model, setModel] = useState<AgentTeamModelSelection | undefined>(undefined)
  const [modelTouched, setModelTouched] = useState(false)
  const [creating, setCreating] = useState(false)
  const [routeVerdict, setRouteVerdict] = useState<AgentTeamCheckMemberModelRouteResult>()
  const [retryRequest, setRetryRequest] = useState<AgentTeamAddMemberRequest>()
  /** Where the initial configuration comes from: the manual form's own fields, or one shared Profile revision. */
  const [source, setSource] = useState<'manual' | 'profile'>('manual')
  const [profileId, setProfileId] = useState<AgentTeamProfileId>()
  const [revisionId, setRevisionId] = useState<AgentTeamProfileRevisionId>()
  const [retryProfileRequest, setRetryProfileRequest] = useState<AgentTeamAddMemberFromProfileRequest>()
  /** What the Host's last accepted creation says: the row exists, its configuration is not applied until it first works. */
  const [createdNotice, setCreatedNotice] = useState<string>()
  const profileSnapshot = useSyncExternalStore(memberProfiles.subscribe, memberProfiles.getSnapshot)
  // The templates this address may seed a Member from, and the revisions of the one chosen — both read facts, no copy.
  const sharedProfiles = profileSnapshot.profiles.kind === 'ready'
    ? profileSnapshot.profiles.profiles.filter(profile => isSharedProfile(profile.profileId))
    : []
  const revisionsRead = profileSnapshot.revisions
  const chosenProfile = sharedProfiles.find(profile => profile.profileId === profileId)
  const revisionChoices = revisionsRead.kind === 'ready' && revisionsRead.profile.profileId === profileId ? revisionsRead.revisions : []
  const chosenRevision = revisionChoices.find(revision => revision.revisionId === revisionId)
  // One template is nothing to choose, so it starts picked; two stay unpicked. Only the deciding name is a dependency.
  const onlySharedProfileId = sharedProfiles.length === 1 ? sharedProfiles[0]?.profileId : undefined
  useEffect(() => {
    if (!formOpen || source !== 'profile' || profileId !== undefined || onlySharedProfileId === undefined) return
    setProfileId(onlySharedProfileId)
    void memberProfiles.loadRevisions(onlySharedProfileId)
  }, [formOpen, memberProfiles, onlySharedProfileId, profileId, source])
  // The default revision is the Profile's head version, not the highest row: an unread or foreign list picks nothing.
  const headRevisionId = revisionsRead.kind === 'ready' && revisionsRead.profile.profileId === profileId
    ? revisionsRead.revisions.find(revision => revision.version === chosenProfile?.headVersion)?.revisionId
    : undefined
  useEffect(() => {
    if (source !== 'profile' || profileId === undefined || revisionId !== undefined || headRevisionId === undefined) return
    setRevisionId(headRevisionId)
  }, [headRevisionId, profileId, revisionId, source])
  // What the revision configures, drawn into the disabled picker: the Host derives these same fields at creation.
  const profileModel: AgentTeamModelSelection | undefined = chosenRevision === undefined || chosenRevision.config.model.kind !== 'pinned'
    ? undefined
    : {
      provider: chosenRevision.config.model.provider,
      model: chosenRevision.config.model.model,
      ...(chosenRevision.config.model.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: chosenRevision.config.model.reasoningEffort as NonNullable<AgentTeamModelSelection['reasoningEffort']> }),
    }
  useEffect(() => {
    // The manual model route is no input to a Profile creation, so its verdict must not be read, cached or obeyed there.
    if (!formOpen || importing || source === 'profile') { setRouteVerdict(undefined); return }
    let cancelled = false
    void checkModelRoute({ workspaceId, model: model ?? null }).then(
      (result) => {
        // A failed read is no verdict: leave creation unblocked and let the Host's submit-time recheck judge.
        if (!cancelled) setRouteVerdict(result.ok ? result.value : undefined)
      },
      () => { if (!cancelled) setRouteVerdict(undefined) },
    )
    return () => { cancelled = true }
  }, [checkModelRoute, formOpen, importing, model, source, workspaceId])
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
  /** The roster the last successful refresh installed, for a row that must read this address after its own action. */
  const installedRoster = useRef<readonly AgentTeamClientMemberStatus[]>([])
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
      installedRoster.current = next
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

  /** The fields every creation publishes while it is in flight, whichever source it came from. */
  const pendingOf = (request: { readonly requestId: TeamCreationPending['requestId']; readonly workspaceId: WorkspaceId; readonly handle: string; readonly description: string }): TeamCreationPending =>
    ({ requestId: request.requestId, workspaceId: request.workspaceId, handle: request.handle, description: request.description })

  /**
   * Read the roster back instead of drawing the result: `AgentTeamAgentMemberStatus` carries no `execution`, so a row
   * built from it has no projection here and would read "unavailable" until a read lands. A read issued before the
   * commit answers with the roster as it stood then, so the Member can still be missing: read again — once, no loop.
   */
  const readBackCreated = async (memberId: string): Promise<AgentTeamClientMemberStatus | undefined> => {
    await refresh()
    const installed = installedRoster.current.find(status => status.member.memberId === memberId)
    if (installed !== undefined) return installed
    await refresh()
    return installedRoster.current.find(status => status.member.memberId === memberId)
  }

  const provision = async (request: AgentTeamAddMemberRequest) => {
    setCreating(true)
    onCreatingChange(request, true)
    setError(undefined)
    setRetryRequest(request)
    try {
      const result = await addMember(request)
      if (result.ok) {
        setHandle('')
        setDescription('')
        setModel(undefined)
        setFormOpen(false)
        await readBackCreated(result.value.status.member.memberId)
        if (result.value.status.presence === 'unavailable') {
          setError(diagnosticText(result.value.status, t) || t('statusUnavailable'))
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

  /** The refusal's own word; every branch of it says the same fact first — no Member was created. */
  const refusalText = (reason: 'unauthorized' | 'host-not-ready' | 'invalid-request' | 'revision-unavailable' | 'preset-unavailable'): string =>
    reason === 'revision-unavailable'
      ? t('profileRevisionUnavailable')
      : reason === 'preset-unavailable' ? t('profilePresetUnavailable') : t('profileCreationRefused', { reason })

  const provisionProfile = async (request: AgentTeamAddMemberFromProfileRequest) => {
    const pending = pendingOf(request)
    setCreating(true)
    onCreatingChange(pending, true)
    setError(undefined)
    setRetryProfileRequest(request)
    try {
      const result = await addMemberFromProfile(request)
      if (!result.ok) {
        await refresh()
        setError(result.error.message)
        return
      }
      if (result.value.kind === 'rejected') {
        // A refusal creates nothing, and is said with the roster behind it: the draft stays so another revision can be picked.
        await refresh()
        setError(`${refusalText(result.value.reason)}${t('creationNotCreated')}`)
        return
      }
      setHandle('')
      setDescription('')
      setModel(undefined)
      setProfileId(undefined)
      setRevisionId(undefined)
      setFormOpen(false)
      const status = await readBackCreated(result.value.value.status.member.memberId)
      if (status?.presence === 'unavailable') {
        setError(diagnosticText(status, t) || t('statusUnavailable'))
        return
      }
      setRetryProfileRequest(undefined)
      // The Member exists; whether its configuration took effect is the address's own later answer, not this one.
      setSidebarSectionOpen(workspaceId, 'agents', true)
      setCreatedNotice(`${t('creationAccepted', { name: request.handle })} ${t('creationConfigOnFirstWork')}`)
      queueMicrotask(() => { triggerRef.current?.focus() })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setCreating(false)
      onCreatingChange(pending, false)
    }
  }

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalizedHandle = handle.trim()
    const normalizedDescription = description.trim()
    if (normalizedHandle.length === 0 || creating) return
    if (source === 'profile') {
      if (revisionId === undefined) return
      // Only the chosen revision answers "what is this Member configured as", so this request carries no second input.
      const sameProfileRequest = retryProfileRequest !== undefined && retryProfileRequest.workspaceId === workspaceId
        && retryProfileRequest.handle === normalizedHandle && retryProfileRequest.description === normalizedDescription
        && retryProfileRequest.profileRevisionId === revisionId
        && retryProfileRequest.projectRefs.length === 0
      void provisionProfile(sameProfileRequest ? retryProfileRequest : {
        requestId: mintRequestId(),
        workspaceId,
        handle: normalizedHandle,
        description: normalizedDescription,
        projectRefs: [],
        profileRevisionId: revisionId,
        ...(modelTouched ? { model: model === undefined ? { kind: 'inherit-host-default' as const } : { kind: 'pinned' as const, provider: model.provider, model: model.model, ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }) } } : {}),
      })
      return
    }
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
  const routeBlocks = source === 'manual' && routeVerdict?.kind === 'unavailable'
  const canCreate = handle.trim().length > 0 && (source === 'manual' || revisionId !== undefined)

  return (
    <div className={css.panel}>
      <Modal
        open={formOpen}
        onClose={closeForm}
        title={t('addAgent')}
        closeLabel={t('close')}
        contentClassName={createCss.dialogContent!}
        footer={<><Button variant="outline" disabled={creating} onClick={closeForm}>{t('cancel')}</Button>{!importing && <Button type="submit" form="team-agent-create-form" variant="primary" disabled={creating || !canCreate || routeBlocks}>{creating ? t('creatingAgent') : t('createAgent')}</Button>}</>}
      >
        <Button className={createCss.modeSwitch!} variant="outline" disabled={creating} aria-expanded={importing} onClick={() => { setImporting(value => !value); setError(undefined) }}>{importing ? t('createAgent') : t('importAgentTitle')}</Button>
        {formOpen && importing ? <TeamAgentImport workspaceId={workspaceId} loadMembers={loadMembers} joinWorkspace={joinWorkspace} onPending={setCreating} onJoined={async () => { await refresh(); setFormOpen(false); queueMicrotask(() => { triggerRef.current?.focus() }) }} t={t} /> : <form id="team-agent-create-form" className={createCss.form} onSubmit={submit}>
          <SingleMenuField
            label={t('initialConfiguration')}
            items={[
              { id: 'manual', label: t('initialConfigurationManual') },
              { id: 'profile', label: t('initialConfigurationProfile') },
            ]}
            selectedId={source}
            valueLabel={source === 'profile' ? t('initialConfigurationProfile') : t('initialConfigurationManual')}
            disabled={creating}
            onSelect={id => {
              const next = id === 'profile' ? 'profile' : 'manual'
              setSource(next)
              if (next === 'profile') setModelTouched(false)
              setError(undefined)
              setRetryRequest(undefined)
              setRetryProfileRequest(undefined)
              // Entering the source re-reads the list: one Host answer, never a cache, and nothing here reads during render.
              if (next === 'profile') void memberProfiles.loadProfiles()
            }}
          />
          <label className={createCss.field}>
            <span>{t('agentName')}</span>
            <Input className={createCss.input!} value={handle} onChange={event => { setHandle(event.target.value); setRetryRequest(undefined); setRetryProfileRequest(undefined) }} disabled={creating} autoFocus />
          </label>
          <label className={createCss.field}>
            <span>{t('agentDescription')}{t('optionalSuffix')}</span>
            <Input className={createCss.input!} value={description} placeholder={t('agentDescriptionPlaceholder')} onChange={event => { setDescription(event.target.value); setRetryRequest(undefined); setRetryProfileRequest(undefined) }} disabled={creating} />
          </label>
          {source === 'profile' && <>
            {profileSnapshot.profiles.kind === 'failed'
              ? <div className={createCss.failure} role="alert">
                <p>{t('profileReadFailed', { detail: profileSnapshot.profiles.detail })}</p>
                <Button variant="outline" disabled={creating} onClick={() => { void memberProfiles.loadProfiles() }}>{t('readAgain')}</Button>
              </div>
              : profileSnapshot.profiles.kind === 'ready' && sharedProfiles.length === 0
                ? <div className={createCss.notice} role="status">
                  <p>{t('profileSharedEmpty')}</p>
                  <Button variant="outline" disabled={creating} onClick={() => { setProfileDialogOpen(true) }}>{t('profileGoCreate')}</Button>
                </div>
                : <div className={createCss.profileRow} data-profile-row="">
                  <SingleMenuField
                    label={t('sharedProfile')}
                    items={[
                      { id: '', label: profileSnapshot.profiles.kind === 'ready' ? t('sharedProfilePlaceholder') : t('profileLoading') },
                      ...sharedProfiles.map(profile => ({ id: profile.profileId, label: profile.name })),
                    ]}
                    selectedId={profileId ?? ''}
                    valueLabel={chosenProfile?.name ?? (profileSnapshot.profiles.kind === 'ready' ? t('sharedProfilePlaceholder') : t('profileLoading'))}
                    disabled={creating || profileSnapshot.profiles.kind !== 'ready'}
                    onSelect={id => {
                      const next = sharedProfiles.find(profile => profile.profileId === id)?.profileId
                      setProfileId(next)
                      setRevisionId(undefined)
                      setRetryProfileRequest(undefined)
                      // Only the chosen Profile's revisions are read, and only when it is chosen.
                      if (next !== undefined) void memberProfiles.loadRevisions(next)
                    }}
                  />
                  {/* One decision, one row: the default is the head, and the menu keeps the older revisions reachable. */}
                  <div className={createCss.profileVersion}>
                    <SingleMenuField
                      label={t('profileRevision')}
                      items={[
                        { id: '', label: revisionsRead.kind === 'ready' ? t('profileRevisionPlaceholder') : t('profileLoading') },
                        ...revisionChoices.map(revision => ({ id: revision.revisionId, label: `v${revision.version} ${revision.name}` })),
                      ]}
                      selectedId={revisionId ?? ''}
                      valueLabel={chosenRevision !== undefined
                        ? `v${chosenRevision.version}`
                        : profileId === undefined || revisionsRead.kind === 'ready' ? t('profileRevisionPlaceholder') : t('profileLoading')}
                      disabled={creating || profileId === undefined || revisionsRead.kind !== 'ready'}
                      onSelect={id => {
                        setRevisionId(revisionChoices.find(revision => revision.revisionId === id)?.revisionId)
                        setRetryProfileRequest(undefined)
                      }}
                    />
                  </div>
                </div>}
            {profileId !== undefined && revisionsRead.kind === 'failed' && <div className={createCss.failure} role="alert">
              <p>{t('profileReadFailed', { detail: revisionsRead.detail })}</p>
              <Button variant="outline" disabled={creating} onClick={() => { void memberProfiles.loadRevisions(profileId) }}>{t('readAgain')}</Button>
            </div>}
          </>}
          <ModelPickerField model={source === 'profile' && !modelTouched ? profileModel : model} onModelChange={choice => { setModelTouched(true); setModel(choice); setRetryRequest(undefined); setRetryProfileRequest(undefined) }} loadModels={loadModels} disabled={creating} t={t} />
          <p className={createCss.notice}>{t('agentToolsAfterCreate')}</p>
          {routeVerdict?.kind === 'unavailable' && source === 'manual' && (
            <p className={createCss.error} role="status">
              {t(model === undefined ? 'modelDefaultUnavailable' : 'modelRouteUnavailable', { detail: routeVerdict.detail })}
              {model === undefined && <> {t('modelUseExplicit')}</>}
            </p>
          )}
          {formOpen && error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
        </form>}
      </Modal>
      <ProfileCreateDialog
        open={profileDialogOpen}
        onClose={() => { setProfileDialogOpen(false) }}
        service={memberProfiles}
        loadModels={loadModels}
        onCreated={async (created, revision) => {
          await memberProfiles.loadProfiles()
          await memberProfiles.loadRevisions(created.profileId)
          setSource('profile')
          setProfileId(created.profileId)
          setRevisionId(revision.revisionId)
          setRetryProfileRequest(undefined)
        }}
        t={t}
      />
      <TeamSidebarSection
        title={t('agents')}
        open={sectionOpen}
        onToggle={open => { setSidebarSectionOpen(workspaceId, 'agents', open) }}
        actions={(
          <Tooltip label={t('addAgent')} delayMs={500}>
            <button ref={triggerRef} type="button" className={css.iconButton} aria-label={t('addAgent')} onClick={() => {
              setError(undefined)
              setImporting(false)
              setCreatedNotice(undefined)
              setSource('manual')
              setProfileId(undefined)
              setRevisionId(undefined)
              setRetryProfileRequest(undefined)
              setFormOpen(true)
            }}>
              <IconPlusOutlineRegular size={14} />
            </button>
          </Tooltip>
        )}
      >
        {loading && members.length === 0 && <p className={css.emptyState}>{t('loadingAgents')}</p>}
        {showEmptyRoster && <p className={css.emptyState}>{t('emptyAgents')}</p>}
        <div className={css.agentList} data-agent-list="">
          {orderedMembers.map(status => (
            <SortableRow key={status.member.memberId} drag={drag} orderKey={status.member.memberId}>
              <AgentRow workspaceId={workspaceId} {...(workspaceNameOf === undefined ? {} : { workspaceNameOf })} leaveWorkspace={leaveWorkspace} status={status} {...(memberSessionId === undefined ? {} : { current: sessionFor(status, workspaceId)?.sessionId === memberSessionId })} updateMember={updateMember} memberModelTarget={memberModelTarget} submitMemberModelTarget={submitMemberModelTarget} memberProfiles={memberProfiles} memberToolOptions={memberToolOptions} memberMemory={memberMemory} memberMemoryFile={memberMemoryFile} memberAdoptedPersona={memberAdoptedPersona} submitMemberToolSelection={submitMemberToolSelection} managementGrants={managementGrants} grantMemberManagement={grantMemberManagement} revokeMemberManagement={revokeMemberManagement} memberStatuses={members} subscribeChanges={subscribeChanges} recoverMember={recoverMember} abandonMemberSession={abandonMemberSession} archiveMember={archiveMember} loadModels={loadModels} openMemberSession={openMemberSession} onUpdated={refresh} refreshedRoster={() => installedRoster.current} t={t} />
            </SortableRow>
          ))}
        </div>
        {!formOpen && createdNotice !== undefined && <p className={css.createdNotice} role="status">{createdNotice}</p>}
      </TeamSidebarSection>
      {!formOpen && error !== undefined && (
        <div className={css.retryError} role="alert">
          <span>{error}</span>
          {(retryRequest !== undefined || retryProfileRequest !== undefined) && <button type="button" className={css.textButton} disabled={creating} onClick={() => { setFormOpen(true) }}>{t('retry')}</button>}
        </div>
      )}
    </div>
  )
}

/** A refusal that weighed no attempt answers what cannot be done now and when it can — never the input state, which only a result row speaks, and never a verdict on an outcome nobody confirmed; 'no-binding' is absent because nothing removes a Binding, so no screen reaches it — whoever adds that removal restores this mapping first and keeps "still there" off a session-less address. The calm answer waits until this row's own block has left, because beside a live button it denies that button, and any notice yields to the row's own result line, which carries the count this click proved. */
function resetDirectionKeyOf(reason: AgentTeamAbandonMemberSessionRejection):
  'executionResetRunning' | 'executionResetMemberNotEnabled' | undefined {
  switch (reason) {
    case 'running': return 'executionResetRunning'
    case 'member-not-enabled': return 'executionResetMemberNotEnabled'
    default: return undefined
  }
}

/** Which attempt a result line came from: two reads of one record read equal, two attempts never do — the successor Session is theirs, and two different attempts can discard the same number. */
function resetRecordKey(reset: ReturnType<typeof memberExecutionView>['lastReset']): string {
  return reset === undefined ? '' : `${String(reset.sessionId)}|${reset.switched}|${reset.droppedInputCount}|${reset.liveBefore}`
}

function resetSentenceOf(reset: NonNullable<ReturnType<typeof memberExecutionView>['lastReset']>): TeamKey {
  if (!reset.switched) return reset.droppedInputCount > 0 ? 'executionResetRefused' : 'executionResetRefusedNoDrops'
  if (reset.liveBefore) return reset.droppedInputCount > 0 ? 'executionResetSwitched' : 'executionResetSwitchedNoDrops'
  return reset.droppedInputCount > 0 ? 'executionResetStarted' : 'executionResetStartedNoDrops'
}

function AgentRow({ workspaceId, leaveWorkspace, status, current, refreshedRoster, workspaceNameOf, updateMember, memberModelTarget, submitMemberModelTarget, memberProfiles, memberToolOptions, memberMemory, memberMemoryFile, memberAdoptedPersona, submitMemberToolSelection, managementGrants, grantMemberManagement, revokeMemberManagement, memberStatuses, subscribeChanges, recoverMember, abandonMemberSession, archiveMember, loadModels, openMemberSession, onUpdated, t }: {
  readonly workspaceId: WorkspaceId
  readonly leaveWorkspace: TeamSidebarProps['leaveWorkspace']
  readonly status: AgentTeamClientMemberStatus
  /** This Member's Session is the one embedded in the conversation seat. */
  readonly current?: boolean
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly memberModelTarget: TeamSidebarProps['memberModelTarget']
  readonly submitMemberModelTarget: TeamSidebarProps['submitMemberModelTarget']
  readonly memberProfiles: TeamSidebarProps['memberProfiles']
  readonly workspaceNameOf?: (workspaceId: string) => string | undefined
  readonly memberToolOptions: TeamSidebarProps['memberToolOptions']
  readonly memberMemory: TeamSidebarProps['memberMemory']
  readonly memberAdoptedPersona: TeamSidebarProps['memberAdoptedPersona']
  readonly memberMemoryFile: TeamSidebarProps['memberMemoryFile']
  readonly submitMemberToolSelection: TeamSidebarProps['submitMemberToolSelection']
  readonly managementGrants: TeamSidebarProps['managementGrants']
  readonly grantMemberManagement: TeamSidebarProps['grantMemberManagement']
  readonly revokeMemberManagement: TeamSidebarProps['revokeMemberManagement']
  readonly memberStatuses: readonly AgentTeamClientMemberStatus[]
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly recoverMember: TeamSidebarProps['recoverMember']
  readonly abandonMemberSession: TeamSidebarProps['abandonMemberSession']
  readonly archiveMember: TeamSidebarProps['archiveMember']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly openMemberSession: TeamSidebarProps['openMemberSession']
  readonly onUpdated: () => Promise<void> | void
  /** The roster as installed by the last refresh: read after an action settles, never the row's pre-action snapshot. */
  readonly refreshedRoster: () => readonly AgentTeamClientMemberStatus[]
  readonly t: TeamSidebarProps['t']
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [dialog, setDialog] = useState<'edit' | 'memory' | 'management'>()
  const [archiving, setArchiving] = useState(false)
  const [rowAlert, setRowAlert] = useState<string>()
  const [sessionNotice, setSessionNotice] = useState<{ readonly text: string; readonly tip?: string; readonly nothingLeft?: true }>()
  const [archivePending, setArchivePending] = useState(false)
  const [archiveStalled, setArchiveStalled] = useState(false)
  /** The request id this confirmation window owns: a retry inside the window replays it, a new window mints another. */
  const intentId = useRef<ReturnType<typeof mintRequestId>>()
  /** The flight this row is observing, so a late settlement only writes to the window that is still looking. */
  const observedFlight = useRef<DepartureFlight>()
  const menuAnchor = useRef<HTMLSpanElement>(null)
  const focusMenu = (): void => {
    menuAnchor.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus()
  }
  /**
   * The row draws one Member in one Workspace: the shared view composes the global lifecycle, this address's own
   * projection and this address's Session, so the dot, the menu and the open action cannot disagree.
   */
  const view = memberExecutionView(status, workspaceId)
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
  // The window is counted from the request's own start, so a remount inherits the remaining time instead of a new one.
  useEffect(() => {
    if (!archivePending) return
    const startedAt = observedFlight.current?.startedAt ?? Date.now()
    const remaining = Math.max(0, startedAt + ARCHIVE_STALL_MS - Date.now())
    if (remaining === 0) { setArchiveStalled(true); return }
    const timer = setTimeout(() => { setArchiveStalled(true) }, remaining)
    return () => { clearTimeout(timer) }
  }, [archivePending])
  /**
   * Open the confirmation window: it observes the flight already running, or starts as a new intent. The pending
   * lock is re-derived from the coordinator, never inherited: a previous window's finalizer that skips on identity
   * must not leave a successor locked with no request behind it.
   */
  const openArchive = (): void => {
    const flight = departures?.flight(departureKey)
    intentId.current = flight?.requestId ?? mintRequestId()
    observedFlight.current = flight
    setArchivePending(flight !== undefined)
    setArchiveStalled(flight === undefined ? false : Date.now() - flight.startedAt >= ARCHIVE_STALL_MS)
    setArchiving(true)
  }
  /** Close the window. A settled window ends its intent; a pending one only stops being watched. */
  const closeArchive = (): void => {
    setArchiving(false)
    if (!archivePending) intentId.current = undefined
  }
  // One remote, the row's own state naming it: resume and restart keep the operator wording they had, and a
  // not-started address starts here under its own word — the recovery entry an errored not-started row keeps is the
  // same call. The outcome is reported from the projection the refresh installs, one way for every action.
  const recover = async (action: 'start' | 'restart' = 'restart'): Promise<void> => {
    // Out here so the transport failure below speaks the clicked action's word, not the operator's.
    const wording = action === 'start'
      ? { still: 'startAgentStillUnavailable' as const, failed: 'startAgentFailed' as const }
      : { still: 'restartStillUnavailable' as const, failed: 'restartFailed' as const }
    try {
      const result = await recoverMember({
        requestId: mintRequestId(),
        // The address this row draws: recovering A's Session while the reader looks at B would repair the wrong one.
        workspaceId,
        memberId: status.member.memberId,
      })
      await onUpdated()
      if (!result.ok) {
        setRowAlert(t(wording.failed, { message: result.error.message }))
        return
      }
      // The result confirms the request only: recovery comes from the projection the refresh installs, never from the result's origin or the row's pre-refresh snapshot.
      const after = refreshedRoster().find(entry => entry.member.memberId === status.member.memberId)
      const afterView = after === undefined ? undefined : memberExecutionView(after, workspaceId)
      // A start refuses in three shapes — not-started, unavailable under its own Binding, a row missing from the refreshed roster — and only the third is unobservable today (a dropped row unmounts the alert's host). Restart keeps the silent clear.
      const refused = action === 'start'
        ? afterView === undefined || afterView.availability === 'unavailable' || afterView.availability === 'not-started'
        : afterView !== undefined && afterView.availability === 'unavailable'
      if (refused) {
        setRowAlert(t(wording.still, { diagnostic: afterView === undefined ? t('statusUnavailable') : diagnosticText(afterView, t) || t('statusUnavailable') }))
        return
      }
      setRowAlert(undefined)
      // A page opened while the Member was down predates the live Session;
      // re-selecting is a no-op when already bound and rebinds when stale.
      if (current === true && afterView?.openable === true && afterView.sessionId !== undefined) openMemberSession(afterView.sessionId)
    } catch (cause) {
      setRowAlert(t(wording.failed, { message: cause instanceof Error ? cause.message : String(cause) }))
    }
  }
  const startNewSession = async (): Promise<void> => {
    // An unconfirmed outcome and a half-done switch claim only this much: refresh. Neither the Session nor the input was read here.
    const unsettled = { text: t('executionResetUnsettled') } as const
    // What this row said before the click: a record that was already there is somebody else's outcome and cannot speak for this attempt.
    const before = resetRecordKey(view.lastReset)
    let result: Awaited<ReturnType<typeof abandonMemberSession>>
    try {
      result = await abandonMemberSession({
        requestId: mintRequestId(),
        workspaceId,
        memberId: status.member.memberId,
      })
    } catch (cause) {
      setSessionNotice({ ...unsettled, tip: cause instanceof Error ? cause.message : String(cause) })
      return
    }
    if (!result.ok) {
      setSessionNotice({ ...unsettled, tip: result.error.message })
      return
    }
    // The read below only tells the row what to draw; its failure proves nothing about the switch it reports on.
    try { await onUpdated() } catch { /* stale row; the result still decides the sentence */ }
    const outcome = result.value
    const direction = outcome.kind === 'rejected' ? resetDirectionKeyOf(outcome.reason) : undefined
    if (direction !== undefined) {
      // This click's own answer: it explains the entry the reader just pressed, so it never yields to an older result line.
      setSessionNotice({ text: t(direction) })
      return
    }
    // The record this attempt itself left, if any: only that one may speak in place of the sentence below.
    const row = refreshedRoster().find(entry => entry.member.memberId === status.member.memberId)
    const afterView = row === undefined ? undefined : memberExecutionView(row, workspaceId)
    const wrote = resetRecordKey(afterView?.lastReset) !== before
    if (outcome.kind === 'unresolved') {
      setSessionNotice(wrote ? undefined : unsettled)
      return
    }
    if (outcome.kind === 'rejected') {
      // A refusal that wrote a record is spoken for by the row's own line, count and all; "still there" needs a Session to hold it.
      if (outcome.reason === 'no-open-attempt') {
        setSessionNotice({ text: t('executionResetNothingToSave'), nothingLeft: true })
        return
      }
      setSessionNotice(wrote ? undefined : { text: t('executionResetRefusedNoDrops'), tip: outcome.reason })
      return
    }
    setSessionNotice(undefined)
    if (current === true && afterView?.openable === true && afterView.sessionId !== undefined) openMemberSession(afterView.sessionId)
  }
  /**
   * Submit one confirmation and report its outcome to the window that is still looking.
   * @param requestId - the identity this confirmation window owns.
   * @param flight - the flight to await, when one is already running.
   */
  const settleArchive = async (
    requestId: ReturnType<typeof mintRequestId>,
    flight: DepartureFlight | undefined,
  ): Promise<void> => {
    const request = { requestId, memberId: status.member.memberId }
    // The caller's identity is only meaningful when this submission starts the call; joining reuses the flight's.
    const submission = (): Promise<AggregateDepartureResult> =>
      withdrawing ? leaveWorkspace({ ...request, workspaceId }) : archiveMember(request)
    const observed = flight ?? departures?.flight(departureKey)
    observedFlight.current = observed
    setArchivePending(true)
    setArchiveStalled(false)
    // The submission stays inside the try so a Remote that throws before returning its promise is an outcome too.
    try {
      const result = await (observed === undefined ? submission() : observed.promise as Promise<AggregateDepartureResult>)
      if (!result.ok) throw new Error(result.error.message)
      // A successor window may have opened while this awaited; only the one still looking may act.
      if (intentId.current !== requestId) return
      setArchiving(false)
      await onUpdated()
    } catch (cause) {
      if (intentId.current !== requestId) return
      setRowAlert(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (intentId.current === requestId) {
        setArchivePending(false)
        setArchiveStalled(false)
      }
    }
  }
  const archive = (): void => {
    if (archivePending) return
    setRowAlert(undefined)
    intentId.current ??= mintRequestId()
    void settleArchive(intentId.current, departures?.flight(departureKey))
  }
  // A row mounted after the one that submitted keeps watching the flight that is still running.
  useEffect(() => {
    const flight = departures?.flight(departureKey)
    if (flight === undefined) return
    intentId.current = flight.requestId
    observedFlight.current = flight
    void settleArchive(flight.requestId, flight)
  }, [departureKey, departures])
  // A Workspace this Member has not started has no Session to open: the row says so rather than offering an action that
  // cannot resolve, and draws no disabled shape — a refused click would look exactly like a working one.
  const sessionId = view.sessionId
  // The failure keeps its line whether or not this Workspace has a Session; the missing Session is a second, later fact.
  const locationNote = failureLocationNote(status, view, workspaceId, t)
  const notes = [
    ...(locationNote === undefined ? [] : [locationNote]),
    ...(sessionId === undefined ? [t('agentNotStartedHere')] : []),
  ]
  const recoveryState = view.presence === 'error'
    || view.diagnostic?.class === 'notification-stopped'
    || view.diagnostic?.class === 'preset-composition'
    || view.availability === 'discarded'
    || status.sessions.some(session => session.workspaceId === workspaceId && session.state === 'discarded')
    || view.diagnostic?.class === 'rollover'
    || (view.availability === 'unavailable' && restartOffered(view))
  const recoveryWorkspace = workspaceNameOf?.(String(workspaceId)) ?? t('profileWorkspaceNameUnknown')
  const blockers = memberBlockers(view)
  const resetOffered = view.strategy === 'new-session'
  const stoppedAt = blockers.map(blocker => {
    const copy = memberBlockerCopy(blocker)
    const phrase = copy === undefined ? t(formatRiskClass({ diagnostic: blocker }, t).sentenceKey, { member: status.member.handle }) : t(copy.panel)
    return `${formatRiskClass({ diagnostic: blocker }, t).label} · ${phrase}${blocker.occurredAt === undefined ? '' : ` · ${blocker.occurredAt}`}`
  })
  if (stoppedAt.length === 0) stoppedAt.push(t('executionProgressUnavailable'))
  return (
    <>
      <div className={css.agentRow} data-agent-row data-menu-open={menuOpen || dialog !== undefined || undefined} {...(sessionId === undefined ? { 'data-not-started': '' } : {})}>
        {sessionId === undefined
          ? <div className={`${css.agentSelect} ${css.agentNotStarted}`}>
            <TeamMemberIdentity status={status} presence={view} name={status.member.handle.replace(/^@/, '')} className={css.agentCopy} note={notes} t={t} />
          </div>
          : <button type="button" className={css.agentSelect} aria-label={t('openAgentSession', { name: status.member.handle })} aria-current={current ? 'page' : undefined} disabled={!view.openable} onClick={() => {
            openMemberSession(sessionId, message => {
              setRowAlert(t('openAgentSessionFailed', { name: status.member.handle.replace(/^@/, ''), message }))
            })
          }}>
            <TeamMemberIdentity status={status} presence={view} name={status.member.handle.replace(/^@/, '')} className={css.agentCopy} {...(notes.length === 0 ? {} : { note: notes })} t={t} />
          </button>}
        <span ref={menuAnchor} className={css.rowMenu}>
          <TeamRowMenu
            label={t('actionsAgent', { name: status.member.handle })}
            items={[
              { id: 'edit', label: t('editAgent'), icon: <IconEditOutlineRegular /> },
              { id: 'memory', label: t('memberMemorySection') },
              { id: 'management', label: t('managementTitle') },
              // A not-started address gets its own entry and its own word — "restart" would claim a run this row never had —
              // while one that already carries a failure keeps the recovery entry it has, on the same remote. The lifecycle
              // conjunct cannot fail today; it stays so this gate survives a wider early return.
              ...(view.availability === 'not-started' && view.presence === 'unavailable' && status.member.state === 'enabled' ? [{ id: 'start', label: t('startAgentHere'), icon: <IconPlayOutlineRegular /> }] : []),
              { id: 'archive', label: t(withdrawing ? 'withdrawAgent' : 'archiveAgent'), icon: <IconArchiveOutlineRegular size={16} />, danger: true },
            ]}
            onSelect={(id) => {
              if (id === 'edit' || id === 'memory' || id === 'management') {
                focusMenu()
                setDialog(id)
              } else if (id === 'archive') openArchive()
              else void recover(id === 'start' ? 'start' : 'restart')
            }}
            onOpenChange={setMenuOpen}
          />
        </span>
      </div>
      {recoveryState && <div
        className={css.executionRecovery}
        data-execution-recovery
        data-recovery-member={status.member.memberId}
        data-recovery-workspace={String(workspaceId)}
      >
        <p className={css.executionRecoveryHeading}>{t('executionRecoveryTitle')}</p>
        <p className={css.executionRecoveryAddress} data-recovery-address>{t('executionAddress', { member: status.member.handle, workspace: recoveryWorkspace })}</p>
        <div className={css.executionRecoveryProgress} data-recovery-progress>
          {blockers.map((blocker, index) => <Fragment key={index}>
            <p data-recovery-blocker={index}>{`${index === 0 ? `${t('executionProgress')}：` : ''}${stoppedAt[index]}`}</p>
            <BlockerDetail detail={blocker.detail} t={t} />
          </Fragment>)}
        </div>
        {view.strategy !== undefined && <div className={css.executionRecoveryActions} data-recovery-actions>
          <Button
            variant="outline"
            size="sm"
            onClick={() => { void (resetOffered ? startNewSession() : recover('restart')) }}
          >
            {t(resetOffered ? 'executionStartNewSession' : 'executionRetry')}
          </Button>
        </div>}
      </div>}
      {view.lastReset !== undefined && (
        <p
          className={css.editHint}
          role="status"
          data-session-reset={!view.lastReset.switched ? 'refused' : view.lastReset.liveBefore ? 'switched' : 'started'}
          data-session-reset-dropped={view.lastReset.droppedInputCount}
        >
          {t(resetSentenceOf(view.lastReset), { count: view.lastReset.droppedInputCount })}
        </p>
      )}
      {sessionNotice !== undefined && !(sessionNotice.nothingLeft === true && recoveryState) && (
        <p className={css.editHint} role="status" data-session-notice {...(sessionNotice.tip === undefined ? {} : { title: sessionNotice.tip })}>
          {sessionNotice.text}
        </p>
      )}
      {!archiving && rowAlert !== undefined && <div className={css.rowAlert} role="alert">{rowAlert}</div>}
      {archiving && (
        <Modal
          open
          onClose={() => { if (!archiveLocked) closeArchive() }}
          title={t(withdrawing ? 'withdrawAgentTitle' : 'archiveAgentTitle', { name: status.member.handle })}
          closeLabel={t('close')}
          contentClassName={createCss.dialogContent!}
          footer={<>
            <Button variant="outline" disabled={archiveLocked} onClick={closeArchive}>{t('cancel')}</Button>
            <Button variant="primary" disabled={archivePending} onClick={() => { void archive() }}>{t(withdrawing ? 'withdrawAgent' : 'archiveAgentConfirm')}</Button>
          </>}
        >
          <p className={createCss.error}>{t(withdrawing ? 'withdrawAgentNotice' : 'archiveAgentNotice', { name: status.member.handle })}</p>
          {!withdrawing && status.workspaceIds.length > 1 && <p>{t('archiveOtherWorkspaces', { count: status.workspaceIds.length - 1 })}</p>}
          {archiveStalled && <p className={css.editHint} role="status">{t('archiveStalledNotice')}</p>}
          {rowAlert !== undefined && <p className={createCss.error} role="alert">{rowAlert}</p>}
        </Modal>
      )}
      {dialog === 'edit' && (
        <AgentEditorDialog
          status={status}
          updateMember={updateMember}
          memberModelTarget={memberModelTarget}
          submitMemberModelTarget={submitMemberModelTarget}
          memberProfiles={memberProfiles}
          {...(workspaceNameOf === undefined ? {} : { workspaceNameOf })}
          memberToolOptions={memberToolOptions}
          submitMemberToolSelection={submitMemberToolSelection}
          memberAdoptedPersona={memberAdoptedPersona}
          subscribeChanges={subscribeChanges}
          workspaceId={workspaceId}
          loadModels={loadModels}
          onCommitted={onUpdated}
          onClose={() => {
            focusMenu()
            setDialog(undefined)
          }}
          t={t}
        />
      )}
      {dialog === 'memory' && (
        <MemberMemoryDialog
          workspaceId={workspaceId}
          memberId={status.member.memberId}
          handle={status.member.handle}
          memberMemory={memberMemory}
          memberMemoryFile={memberMemoryFile}
          onClose={() => {
            focusMenu()
            setDialog(undefined)
          }}
          t={t}
        />
      )}
      {dialog === 'management' && (
        <MemberManagementDialog
          status={status}
          members={memberStatuses}
          workspaceId={workspaceId}
          managementGrants={managementGrants}
          grantMemberManagement={grantMemberManagement}
          revokeMemberManagement={revokeMemberManagement}
          subscribeChanges={subscribeChanges}
          onCommitted={onUpdated}
          onClose={() => {
            focusMenu()
            setDialog(undefined)
          }}
          t={t}
        />
      )}
    </>
  )
}

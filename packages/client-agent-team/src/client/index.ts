import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  AgentTeamAddMemberFromProfileRequest,
  AgentTeamAddMemberRequest,
  AgentTeamArchiveProjectRequest,
  AgentTeamArchiveMemberRequest,
  AgentTeamClientMemberStatus,
  AgentTeamInbox,
  AgentTeamInboxRequest,
  AgentTeamTaskBoardRequest,
  AgentTeamReadTaskArtifactsRequest,
  AgentTeamProjectOwnerRequest,
  AgentTeamStartThreadRequest,
  AgentTeamSubmitMemberModelTargetRequest,
  AgentTeamMemberToolOptionsRequest,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamPostMainMessageRequest,
  AgentTeamMainStreamReadRequest,
  AgentTeamMainStreamHistoryRequest,
  AgentTeamThreadHistoryRequest,
  AgentTeamThreadHistory,
  AgentTeamThreadObservationsRequest,
  AgentTeamThreadReadRequest,
  AgentTeamCreateProjectRequest,
  AgentTeamGetAttachmentRequest,
  AgentTeamJoinWorkspaceRequest,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamMembersRequest,
  AgentTeamCheckMemberModelRouteRequest,
  AgentTeamMemberAdoptedPersonaRequest,
  AgentTeamMemberMemoryFileRequest,
  AgentTeamMemberMemoryRequest,
  AgentTeamMemberModelTargetRequest,
  AgentTeamMemberModelTargetResult,
  AgentTeamPromoteThreadRequest,
  AgentTeamPutAttachmentRequest,
  AgentTeamRecoverMemberRequest,
  AgentTeamAbandonMemberSessionRequest,
  AgentTeamManagementGrantsRequest,
  AgentTeamManagementGrantsResult,
  AgentTeamGrantMemberManagementRequest,
  AgentTeamGrantMemberManagementResult,
  AgentTeamRevokeMemberManagementRequest,
  AgentTeamRevokeMemberManagementResult,
  AgentTeamReplyRequest,
  AgentTeamResolveMessageRefsRequest,
  AgentTeamResolveTaskRefsRequest,
  AgentTeamResolveThreadRefsRequest,
  AgentTeamTaskRequest,
  AgentTeamWriteTaskWhiteboardRequest,
  AgentTeamThreadAttentionRequest,
  AgentTeamTransferTaskRequest,
  AgentTeamUpdateProjectRequest,
  AgentTeamUpdateMemberRequest,
  AgentTeamView,
  AgentTeamViewRequest,
  AgentTeamProjectLatestThreadsRequest,
  AgentTeamProjectLatestThreadsStateRequest,
} from '@contexera/dsh-agent-team/types'
import agentTeamRemote from '@contexera/dsh-agent-team/remote'
import { HUMAN_PROFILE_SETTINGS_NAMESPACE } from '@contexera/dsh-agent-team/human-settings'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-general/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { TeamSettingsPage } from './TeamSettingsPage.tsx'
import { TeamConfigController, teamConfigScope } from './team-config.ts'
import { TeamHumanIdentity } from './human-identity.ts'
import { TeamEnvironmentCheck } from './environment-check.ts'
import { bytesToBase64 } from './attachment-preview.ts'
import { TEAM_PANEL_ID, TeamNavigation } from './navigation.ts'
import { TeamChangeStream, TeamReadStream, type TeamChangeListener, type TeamChangeScope } from './team-changes.ts'
import { TeamQueries, teamQueryKey, type TeamQueryIdentity, type WorkspaceScopeKind } from './team-queries.ts'
import { TeamDraftStore } from './drafts.ts'
import { archiveKey, withDepartures, withdrawKey } from './departures.ts'
import { TeamPanelIcon } from './TeamPanelIcon.tsx'
import { TeamConversation } from './TeamConversation.tsx'
import { TeamWorkspaceBrowser } from './TeamWorkspaceBrowser.tsx'
import { en, zh, type TeamKey } from './locales.ts'
import { installSettingsNavIcon } from './settings-nav-icon.ts'
import { mintRequestId } from './requests.ts'
import { ProfileAuthoringService } from './profile/profile-authoring-service.ts'
import { registerFailedMemberInput, registerRouteStopNode } from './failed-input.tsx'

export type { TeamMode, TeamNavigationActions, TeamNavigationSnapshot } from './navigation.ts'
export type { TeamKey } from './locales.ts'
export { TeamNavigation } from './navigation.ts'

const NS = 'team'

export const inject = [
  'slots', 'workspaces', 'layout', 'locale', 'remote', 'remote.session', 'sessions', 'connection', 'conversation', 'uiWorkspace',
  'configForms',
]

/** The rendered session is the one holding its `mainView` reference, so the selection is read through retention. */
function currentMainSessionId(ctx: ClientContext): SessionId | undefined {
  const sessions = ctx.sessions as unknown as ISessions
  return Object.values(sessions.list.getSnapshot().byId)
    .find(session => (session.retainedBy.mainView ?? 0) > 0)?.id
}

const openedMemberSessions = new WeakMap<ClientContext, Set<string>>()

function memberSessionsFor(ctx: ClientContext): Set<string> {
  const memberSessions = openedMemberSessions.get(ctx) ?? new Set<string>()
  openedMemberSessions.set(ctx, memberSessions)
  return memberSessions
}

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    team: TeamKey
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    teamNavigation: TeamNavigation
    teamDrafts: TeamDraftStore
    teamQueries: TeamQueries
  }
}

/**
 * The main seat lives for the life of the client: a rail row can only select a panel whose main entry is live.
 * The mode follows the selection (see the ownership effect in `applyUi`).
 */
function registerTeamPanel(
  ctx: ClientContext,
  navigation: TeamNavigation,
  queries: TeamQueries,
  reads: TeamReadStream,
  drafts: TeamDraftStore,
  humanIdentity: TeamHumanIdentity,
): void {
  const sharedRemotes = teamSharedRemotes(ctx, navigation, queries, reads, drafts, humanIdentity)
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: TEAM_PANEL_ID,
    order: 20,
    label: () => ctx.locale.bind(NS)('team'),
    locale: NS,
  }, TeamPanelIcon))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: TEAM_PANEL_ID,
    priority: -100,
    locale: NS,
    inject: () => teamSeatInject(ctx, navigation, queries, reads, sharedRemotes, 'main'),
  }, TeamConversation as never))
}

/**
 * Embed a Member's Session in the conversation seat while staying in Team mode. The Team panel yields the column
 * first, or it would render the Team page over the Member conversation.
 */
function openMemberSessionImpl(
  ctx: ClientContext,
  navigation: TeamNavigation,
  sessionId: SessionId,
  reportFailure?: (message: string) => void,
): void {
  const snapshot = navigation.getSnapshot()
  const current = currentMainSessionId(ctx)
  // Captured on first entry only, so switching between Member Sessions keeps the original return target.
  const memberSessions = memberSessionsFor(ctx)
  memberSessions.add(sessionId)
  const returnTo = snapshot.memberSessionId === undefined && current !== undefined && current !== sessionId && !memberSessions.has(current) ? current : undefined
  navigation.actions().enterMemberSession(sessionId, returnTo)
  ctx.layout.selectPanel(null)
  // `openSession` is a synchronous void; a Session the catalog does not carry yet would fail silently,
  // so undo the navigation and let the caller report it.
  try {
    ctx.uiWorkspace.openSession(sessionId)
  } catch (cause) {
    if (snapshot.memberSessionId !== undefined) navigation.actions().enterMemberSession(snapshot.memberSessionId, undefined)
    else navigation.actions().exitMemberSession()
    reportFailure?.(cause instanceof Error ? cause.message : String(cause))
  }
}

const ROSTER_SCOPE_KINDS = ['presence', 'workspace'] as const satisfies readonly WorkspaceScopeKind[]

/**
 * The key's result type is what the read hands back. The remote facade declares the unwrapped type, but every
 * consumer branches on `result.ok` and reads `result.value`, so the query layer carries the envelope: typing the key
 * with the declared type would let a key be read through a loader that never unwraps, and the mismatch would only
 * surface at the first failure.
 */
function membersQuery(request: AgentTeamMembersRequest): TeamQueryIdentity<RemoteResult<readonly AgentTeamClientMemberStatus[]>> {
  return {
    key: teamQueryKey<RemoteResult<readonly AgentTeamClientMemberStatus[]>>(`members:${request.workspaceId}`),
    rule: { kinds: ROSTER_SCOPE_KINDS, workspaceId: request.workspaceId },
  }
}

/** The Projects list one sidebar and the first screen share: one key, so a wake costs one view read instead of two. */
function projectListQuery(request: AgentTeamViewRequest): TeamQueryIdentity<RemoteResult<AgentTeamView>> {
  return {
    key: teamQueryKey<RemoteResult<AgentTeamView>>(`projects:${request.workspaceId}`),
    rule: { kinds: ['workspace'], workspaceId: request.workspaceId },
  }
}

/** Inbox data moves with any shared-projection commit (a mention can land in any Thread), so the scope-less stream is its home; presence wakes never reach it. */
function inboxQuery(request: AgentTeamInboxRequest): TeamQueryIdentity<RemoteResult<AgentTeamInbox>> {
  return {
    key: teamQueryKey<RemoteResult<AgentTeamInbox>>(`inbox:${request.workspaceId}:${request.limit ?? 'all'}`),
    rule: { kinds: ['scopeLess', 'workspace', 'project', 'thread'], workspaceId: request.workspaceId },
  }
}

function threadHistoryQuery(request: AgentTeamThreadHistoryRequest): TeamQueryIdentity<RemoteResult<AgentTeamThreadHistory>> {
  const subject = request.threadRef ?? request.taskRef ?? ''
  return {
    key: teamQueryKey<RemoteResult<AgentTeamThreadHistory>>(`threadHistory:${request.workspaceId}:${subject}:${request.beforeSequence ?? 0}:${request.limit ?? 20}`),
    rule: { kinds: ['thread'], workspaceId: request.workspaceId },
  }
}

/**
 * One Member's model target projection. The echo and application states move with the Workspace-scope invalidation
 * stream (invalidation-only: the version carries no payload), and a presence commit never touches the durable target,
 * so this rule admits exactly that scope.
 */
function memberModelTargetQuery(request: AgentTeamMemberModelTargetRequest): TeamQueryIdentity<RemoteResult<AgentTeamMemberModelTargetResult>> {
  return {
    key: teamQueryKey<RemoteResult<AgentTeamMemberModelTargetResult>>(`memberTarget:${request.workspaceId}:${request.memberId}`),
    rule: { kinds: ['workspace'], workspaceId: request.workspaceId },
  }
}

/**
 * One Member's management grants. A grant moves with a Workspace-scope commit on either the
 * manager's or a target's participation, and carries no payload, so a wake means re-read.
 */
function managementGrantsQuery(request: AgentTeamManagementGrantsRequest & { readonly workspaceId: WorkspaceId }): TeamQueryIdentity<RemoteResult<AgentTeamManagementGrantsResult>> {
  return {
    key: teamQueryKey<RemoteResult<AgentTeamManagementGrantsResult>>(`memberManagement:${request.workspaceId}:${request.memberId}`),
    rule: { kinds: ['workspace'], workspaceId: request.workspaceId },
  }
}

function teamSharedRemotes(
  ctx: ClientContext,
  navigation: TeamNavigation,
  queries: TeamQueries,
  reads: TeamReadStream,
  drafts: TeamDraftStore,
  humanIdentity: TeamHumanIdentity,
): Record<string, unknown> {
  return {
    loadProjects: (request: AgentTeamViewRequest) => request.projectRef === undefined && request.threadRef === undefined
      ? queries.read(projectListQuery(request), () => ctx.remote.agentTeam.view(request))
      : ctx.remote.agentTeam.view(request),
    loadInbox: (request: AgentTeamInboxRequest) => queries.read(inboxQuery(request), () => ctx.remote.agentTeam.inbox(request)),
    loadTaskBoard: (request: AgentTeamTaskBoardRequest) => ctx.remote.agentTeam.taskBoard(request),
    readTaskArtifacts: (request: AgentTeamReadTaskArtifactsRequest) => ctx.remote.agentTeam.readTaskArtifacts(request),
    subscribeReads: (listener: () => void) => reads.subscribe(listener),
    subscribeChanges: (scope: TeamChangeScope, listener: TeamChangeListener) => queries.subscribeChanges(scope, listener),
    drafts,
    humanIdentity,
    loadMembers: (request: AgentTeamMembersRequest) => queries.read(membersQuery(request), () => ctx.remote.agentTeam.members(request)),
    createProject: (request: AgentTeamCreateProjectRequest) => ctx.remote.agentTeam.createProject(request),
    updateProject: (request: AgentTeamUpdateProjectRequest) => ctx.remote.agentTeam.updateProject(request),
    archiveProject: (request: AgentTeamArchiveProjectRequest) => ctx.remote.agentTeam.archiveProject(request),
    addProjectOwner: (request: AgentTeamProjectOwnerRequest) => ctx.remote.agentTeam.addProjectOwner(request),
    removeProjectOwner: (request: AgentTeamProjectOwnerRequest) => ctx.remote.agentTeam.removeProjectOwner(request),
    updateMember: (request: AgentTeamUpdateMemberRequest) => ctx.remote.agentTeam.updateMember(request),
    memberModelTarget: (request: AgentTeamMemberModelTargetRequest) => queries.read(memberModelTargetQuery(request), () => ctx.remote.agentTeam.memberModelTarget(request)),
    memberMemory: (request: AgentTeamMemberMemoryRequest) => ctx.remote.agentTeam.memberMemory(request),
    memberAdoptedPersona: (request: AgentTeamMemberAdoptedPersonaRequest) => ctx.remote.agentTeam.memberAdoptedPersona(request),
    memberMemoryFile: (request: AgentTeamMemberMemoryFileRequest) => ctx.remote.agentTeam.memberMemoryFile(request),
    submitMemberModelTarget: (request: AgentTeamSubmitMemberModelTargetRequest) => ctx.remote.agentTeam.submitMemberModelTarget(request),
    // Tokens are process-local Host credentials, so this read is never cached: every call answers with the current
    // directory and the tokens this Host instance just minted.
    memberToolOptions: (request: AgentTeamMemberToolOptionsRequest) => ctx.remote.agentTeam.memberToolOptions(request),
    submitMemberToolSelection: (request: AgentTeamMemberToolSelectionSubmission) => ctx.remote.agentTeam.submitMemberToolSelection(request),
    // Management authority: the read follows the Workspace-scope invalidation stream like every
    // other member projection, and both writes answer with a result variant (never optimistic).
    managementGrants: (request: AgentTeamManagementGrantsRequest & { readonly workspaceId: WorkspaceId }) =>
      queries.read(managementGrantsQuery(request), () => ctx.remote.agentTeam.managementGrants({ memberId: request.memberId })),
    grantMemberManagement: (request: AgentTeamGrantMemberManagementRequest) => ctx.remote.agentTeam.grantMemberManagement(request),
    revokeMemberManagement: (request: AgentTeamRevokeMemberManagementRequest) => ctx.remote.agentTeam.revokeMemberManagement(request),
    recoverMember: (request: AgentTeamRecoverMemberRequest) => ctx.remote.agentTeam.recoverMember(request),
    abandonMemberSession: (request: AgentTeamAbandonMemberSessionRequest) => ctx.remote.agentTeam.abandonMemberSession(request),
    // A departure outlives the row that submitted it: the panel remounts on every Workspace switch, so these two
    // join the call already in flight instead of issuing a second write for the same Member.
    archiveMember: withDepartures(ctx, (request: AgentTeamArchiveMemberRequest) => ctx.remote.agentTeam.archiveMember(request), archiveKey),
    joinWorkspace: (request: AgentTeamJoinWorkspaceRequest) => ctx.remote.agentTeam.joinWorkspace(request),
    leaveWorkspace: withDepartures(ctx, (request: AgentTeamLeaveWorkspaceRequest) => ctx.remote.agentTeam.leaveWorkspace(request), withdrawKey),
    // Creating a Member is the one moment the Client can refuse a route before it exists: the Host resolves it here
    // with the same rule it re-checks on submit, so the dialog disables creation instead of savouring a dead Member.
    checkModelRoute: (request: AgentTeamCheckMemberModelRouteRequest) => ctx.remote.agentTeam.checkMemberModelRoute(request),
    // The Host-scoped catalog needs no live Member, so suspended ones stay editable too.
    loadModels: () => ctx.remote.session.modelCatalog(),
    openMemberSession: (sessionId: SessionId, reportFailure?: (message: string) => void) => {
      openMemberSessionImpl(ctx, navigation, sessionId, reportFailure)
    },
  }
}

/** `main` writes the conversation; the sidebar's browser seat writes the roster and Projects. */
function teamSeatInject(
  ctx: ClientContext,
  navigation: TeamNavigation,
  queries: TeamQueries,
  reads: TeamReadStream,
  sharedRemotes: Record<string, unknown>,
  name: 'sidebar.workspaces' | 'main',
): Record<string, unknown> {
  return {
    navigation,
    ...navigation.actions(),
    // The rail row is a destination: leaving Team mode also hands the column back to the conversation.
    leaveTeam: () => { navigation.actions().leaveTeamForConversation(() => { ctx.layout.selectPanel(null) }) },
    ...sharedRemotes,
    ...(name === 'main' ? {
      // A committed durable read consumes mention markers; the Host's changes stream never wakes on reads,
      // so refresh the badge from the read itself. Both read paths move the same private watermark and the
      // Host derives both Inbox slices from it, so both answer the badge.
      readThread: async (request: AgentTeamThreadReadRequest) => {
        const result = await ctx.remote.agentTeam.readThread(request)
        if (result.ok) reads.bump()
        return result
      },
      loadThreadHistory: (request: AgentTeamThreadHistoryRequest) => queries.read(threadHistoryQuery(request), () => ctx.remote.agentTeam.threadHistory(request)),
      threadObservations: (request: AgentTeamThreadObservationsRequest) => ctx.remote.agentTeam.threadObservations(request),
      postMainMessage: (request: AgentTeamPostMainMessageRequest) => ctx.remote.agentTeam.postMainMessage(request),
      startThread: (request: AgentTeamStartThreadRequest) => ctx.remote.agentTeam.startThread(request),
      readMainStream: async (request: AgentTeamMainStreamReadRequest) => {
        const result = await ctx.remote.agentTeam.readMainStream(request)
        if (result.ok) reads.bump()
        return result
      },
      mainStreamHistory: (request: AgentTeamMainStreamHistoryRequest) => ctx.remote.agentTeam.mainStreamHistory(request),
      putAttachment: (request: AgentTeamPutAttachmentRequest) => ctx.remote.agentTeam.putAttachment(request),
      getAttachment: (request: AgentTeamGetAttachmentRequest) => ctx.remote.agentTeam.getAttachment(request),
      reply: (request: AgentTeamReplyRequest) => ctx.remote.agentTeam.reply(request),
      changeAttention: (request: AgentTeamThreadAttentionRequest) => ctx.remote.agentTeam.changeAttention(request),
      transferTask: (request: AgentTeamTransferTaskRequest) => ctx.remote.agentTeam.transferTask(request),
      changeTask: (request: AgentTeamTaskRequest) => ctx.remote.agentTeam.changeTask(request),
      writeTaskWhiteboard: (request: AgentTeamWriteTaskWhiteboardRequest) => ctx.remote.agentTeam.writeTaskWhiteboard(request),
      promoteThread: (request: AgentTeamPromoteThreadRequest) => ctx.remote.agentTeam.promoteThread(request),
      resolveTaskRefs: (request: AgentTeamResolveTaskRefsRequest) => ctx.remote.agentTeam.resolveTaskRefs(request),
      resolveThreadRefs: (request: AgentTeamResolveThreadRefsRequest) => ctx.remote.agentTeam.resolveThreadRefs(request),
      resolveMessageRefs: (request: AgentTeamResolveMessageRefsRequest) => ctx.remote.agentTeam.resolveMessageRefs(request),
      projectLatestThreads: (request: AgentTeamProjectLatestThreadsRequest) => ctx.remote.agentTeam.projectLatestThreads(request),
      projectLatestThreadsState: (request: AgentTeamProjectLatestThreadsStateRequest) => ctx.remote.agentTeam.projectLatestThreadsState(request),
    } : {}),
    ...(name === 'sidebar.workspaces' ? {
      // The Member editor authors a Profile from the same Remotes on its own snapshot: there the address is a
      // parameter rather than a selection, so it can never show another Member's or Workspace's answer.
      memberProfiles: profileAuthoringService(ctx),
      addMember: (request: AgentTeamAddMemberRequest) => ctx.remote.agentTeam.addMember(request),
      addMemberFromProfile: (request: AgentTeamAddMemberFromProfileRequest) => ctx.remote.agentTeam.addMemberFromProfile(request),
    } : {}),
  }
}

function registerModeShadow<T extends object>(
  ctx: ClientContext,
  navigation: TeamNavigation,
  queries: TeamQueries,
  reads: TeamReadStream,
  drafts: TeamDraftStore,
  humanIdentity: TeamHumanIdentity,
  name: 'sidebar.workspaces' | 'main',
  component: T,
  // The reserved 'conversation' key is where the shipped Conversation registers, so the Team seat shadows that panel rather than adding one.
  entryKey?: string,
): void {
  const sharedRemotes = teamSharedRemotes(ctx, navigation, queries, reads, drafts, humanIdentity)
  ctx.slots.inject(name, () => {
    let dispose: (() => void) | undefined
    const reconcile = (): void => {
      const snapshot = navigation.getSnapshot()
      // The main seat yields to the shipped conversation root while a Member Session is embedded;
      // the browser seat stays shadowed so Team chrome keeps working.
      const active = snapshot.mode === 'team' && !(name === 'main' && snapshot.memberSessionId !== undefined)
      if (active && dispose === undefined) {
        dispose = ctx.slots.register({
          name,
          ...(entryKey === undefined ? {} : { key: entryKey }),
          priority: -100,
          locale: NS,
          inject: () => teamSeatInject(ctx, navigation, queries, reads, sharedRemotes, name),
        } as never, component as never)
      } else if (!active && dispose !== undefined) {
        dispose()
        dispose = undefined
      }
    }
    const unsubscribe = navigation.subscribe(reconcile)
    reconcile()
    return () => {
      unsubscribe()
      dispose?.()
      dispose = undefined
    }
  })
}

/**
 * One authoring service over the Profile Remotes. Each reading surface owns an instance: their snapshots are keyed by
 * address, so a shared one would let the settings page and a Member's editor overwrite each other's Member row.
 */
function profileAuthoringService(ctx: ClientContext): ProfileAuthoringService {
  const service = new ProfileAuthoringService({
    agentProfiles: () => ctx.remote.agentTeam.agentProfiles({}),
    agentProfileRevisions: request => ctx.remote.agentTeam.agentProfileRevisions(request),
    memberDesiredProfile: request => ctx.remote.agentTeam.memberDesiredProfile(request),
    memberProfileActual: request => ctx.remote.agentTeam.memberProfileActual(request),
    members: request => ctx.remote.agentTeam.members(request),
    submitAgentProfile: request => ctx.remote.agentTeam.submitAgentProfile(request),
    submitMemberProfile: request => ctx.remote.agentTeam.submitMemberProfile(request),
    setMemberDesiredProfile: request => ctx.remote.agentTeam.setMemberDesiredProfile(request),
    updateMember: request => ctx.remote.agentTeam.updateMember(request),
  }, () => mintRequestId())
  ctx.effect(() => () => service.dispose(), 'agent-team: profile authoring')
  return service
}

function applyUi(ctx: ClientContext): void {
  ctx.inject(['uiConversation'], (conversationCtx: ClientContext) => {
    registerFailedMemberInput(conversationCtx, navigation)
    registerRouteStopNode(conversationCtx, navigation, NS)
  })
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'agent-team: dictionaries')
  if (typeof document !== 'undefined') {
    ctx.effect(() => installSettingsNavIcon(document, () => ctx.locale.bind(NS)('teamSettingsNav')), 'agent-team: settings nav mark')
  }

  const navigation = new TeamNavigation()
  const disposeNavigation = ctx.reflect.provide('teamNavigation', navigation)
  const drafts = new TeamDraftStore()
  const disposeDrafts = ctx.reflect.provide('teamDrafts', drafts)
  // One identity projection for every seat, re-read after a profile write. Reads are demand-driven: the first subscriber starts the read.
  const humanIdentity = new TeamHumanIdentity({
    loadProfile: () => ctx.remote.agentTeam.humanProfile({}),
    loadAvatarUrl: async (avatarRef: string) => {
      // Avatar bytes ride the avatar Remote, not the TTL-bound attachment cache; a data URL lets an `<img>` show them directly.
      const result = await ctx.remote.agentTeam.getHumanAvatar({ avatarRef })
      if (!result.ok || !result.value.mediaType.startsWith('image/')) return null
      return `data:${result.value.mediaType};base64,${result.value.bytesBase64}`
    },
  })
  // An installation fact, not part of the Human's identity. Read once on the first subscriber; never written back.
  const environment = new TeamEnvironmentCheck({
    loadEnvironment: () => ctx.remote.agentTeam.environment({}),
  })
  // The Host row's compaction threshold. The shared settings form addresses
  // top-level section fields only, so `teamConfigScope` flattens the one group
  // this page edits and maps its writes back onto that group's child paths —
  // saving a threshold never restates the sibling fields beside it.
  const teamConfig = ctx.configForms === undefined
    ? undefined
    : new TeamConfigController(teamConfigScope(ctx.configForms.get(HUMAN_PROFILE_SETTINGS_NAMESPACE)))
  ctx.effect(() => () => {
    navigation.dispose()
    drafts.dispose()
    humanIdentity.dispose()
    environment.dispose()
    teamConfig?.dispose()
    void disposeNavigation()
    void disposeDrafts()
  }, 'agent-team: navigation service')

  // Leaving an embedded Member Session view must rebind the selection, or the departed session stays retained as `mainView`.
  // Takeover is conditional so a selection made in the meantime survives; a dead return target keeps the departed
  // selection, as no public clear exists.
  ctx.effect(() => {
    let previous = navigation.getSnapshot()
    const restore = (): void => {
      const snapshot = navigation.getSnapshot()
      const departed = previous.memberSessionId
      const returnTo = previous.returnToSessionId
      previous = snapshot
      if (departed === undefined || snapshot.memberSessionId !== undefined) return
      if (currentMainSessionId(ctx) !== departed) return
      if (returnTo !== undefined && (ctx.sessions as unknown as ISessions).list.getSnapshot().byId[returnTo] !== undefined) ctx.uiWorkspace.openSession(returnTo)
      // The Member view cleared the panel to own the column; re-enter the panel the mode names.
      if (snapshot.mode === 'team' && ctx.layout.panelInfo.getSnapshot().activePanelId === null) ctx.layout.selectPanel(TEAM_PANEL_ID)
    }
    const unsubscribe = navigation.subscribe(restore)
    return () => {
      unsubscribe()
      restore()
    }
  }, 'agent-team: member session restore')

  const changes = new TeamChangeStream(ctx.remote)
  ctx.effect(() => () => changes.dispose(), 'agent-team: change subscriptions')
  // One owner for data reads: shares in-flight reads per query, folds changes into invalidations before consumers
  // re-read, and drops superseded responses.
  const queries = new TeamQueries(changes)
  const disposeQueries = ctx.reflect.provide('teamQueries', queries)
  ctx.effect(() => () => { void disposeQueries(); queries.dispose() }, 'agent-team: shared reads')
  // A stream that ended for good must be rebuilt here; a new Host generation also restarts the presence epoch,
  // so watermarks reset and in-flight reads stop being joinable.
  ctx.on('connection/reset', () => { changes.recover(); queries.newGeneration() })
  const reads = new TeamReadStream()

  registerTeamPanel(ctx, navigation, queries, reads, drafts, humanIdentity)

  registerModeShadow(ctx, navigation, queries, reads, drafts, humanIdentity, 'sidebar.workspaces', TeamWorkspaceBrowser as never)
  registerModeShadow(ctx, navigation, queries, reads, drafts, humanIdentity, 'main', TeamConversation as never, 'conversation')

  // Rail selection and Team mode are one fact: selecting the Team panel enters the mode, another panel leaves it.
  // A null selection is left alone, since a Member Session view clears the panel to own the column.
  ctx.effect(() => {
    const sync = (): void => {
      const active = ctx.layout.panelInfo.getSnapshot().activePanelId
      const snapshot = navigation.getSnapshot()
      if (active === TEAM_PANEL_ID) {
        if (snapshot.memberSessionId !== undefined) navigation.actions().exitMemberSession()
        if (snapshot.mode !== 'team') navigation.actions().enterTeam()
        return
      }
      if (active !== null && snapshot.mode === 'team') navigation.actions().leaveTeam()
    }
    const unsubscribe = ctx.layout.panelInfo.subscribe(sync)
    // A reload re-selects the panel the mode was left in, unless a restored Member Session view owns the column.
    const restored = navigation.getSnapshot()
    if (restored.mode === 'team' && restored.memberSessionId === undefined
      && ctx.layout.panelInfo.getSnapshot().activePanelId === null) ctx.layout.selectPanel(TEAM_PANEL_ID)
    sync()
    return unsubscribe
  }, 'agent-team: panel ownership')

  // The Team sidebar's CSS keys off this marker (the shell's New Session button stands down).
  ctx.effect(() => {
    const apply = (): void => {
      if (typeof document === 'undefined') return
      if (navigation.getSnapshot().mode === 'team') document.documentElement.dataset.agentTeamMode = 'team'
      else delete document.documentElement.dataset.agentTeamMode
    }
    const unsubscribe = navigation.subscribe(apply)
    apply()
    return () => {
      unsubscribe()
      if (typeof document !== 'undefined') delete document.documentElement.dataset.agentTeamMode
    }
  }, 'agent-team: mode marker')

  // Ordered between General (0) and Models (10). One row, two panels: the Profile surface is this page's second tab, so
  // the row's id, order and label stay as they were — the Team icon is painted onto the row whose text equals that label.
  const profiles = profileAuthoringService(ctx)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'team-settings',
    order: 5,
    label: () => ctx.locale.bind(NS)('teamSettingsNav'),
    locale: NS,
    inject: () => ({
      identity: humanIdentity,
      environment,
      teamConfig,
      saveName: async (name: string) => {
        const saved = await ctx.remote.agentTeam.setHumanProfile({ name })
        if (!saved.ok) return saved.error.message
        await humanIdentity.refresh()
        return undefined
      },
      uploadAvatar: async (file: File) => {
        const put = await ctx.remote.agentTeam.putHumanAvatar({
          name: file.name,
          ...(file.type === '' ? {} : { mediaType: file.type }),
          bytesBase64: bytesToBase64(new Uint8Array(await file.arrayBuffer())),
        })
        if (!put.ok) return put.error.message
        const saved = await ctx.remote.agentTeam.setHumanProfile({ avatarRef: put.value.avatarRef })
        if (!saved.ok) return saved.error.message
        await humanIdentity.refresh()
        return undefined
      },
      removeAvatar: async () => {
        const { avatarRef } = humanIdentity.getSnapshot()
        if (avatarRef === undefined) return undefined
        // Bytes first: a failed clear leaves a readable avatar rather than a reference to unloadable bytes.
        await ctx.remote.agentTeam.removeHumanAvatar({ avatarRef })
        const cleared = await ctx.remote.agentTeam.setHumanProfile({ avatarRef: null })
        if (!cleared.ok) return cleared.error.message
        await humanIdentity.refresh()
        return undefined
      },
      // The Profile tab reads the Address the navigation shows; the model picker reads the member editor's catalog.
      service: profiles,
      navigation,
      loadModels: () => ctx.remote.session.modelCatalog(),
      // The member list names its Workspace from the same root service the rest of the client reads.
      workspaceNameOf: (workspaceId: string) => ctx.workspaces.list.getSnapshot().items
        .find(item => String(item.workspaceId) === workspaceId)?.title,
    }),
  }, TeamSettingsPage as never))
}

export async function apply(ctx: ClientContext): Promise<void> {
  const disposeRemote = await ctx.remote.$mount(agentTeamRemote)
  ctx.effect(() => () => { void disposeRemote() }, 'agent-team: remote')
  ctx.inject(['remote.agentTeam'], ready => { applyUi(ready as ClientContext) })
}

import { useSyncExternalStore } from 'react'
import type { TeamConversationProps } from './slots.ts'
import { useHumanIdentity } from './human-identity.ts'
import { TeamHomePage } from './TeamHomePage.tsx'
import { TeamProjectPage } from './TeamProjectPage.tsx'
import { TeamInboxPage } from './TeamInboxPage.tsx'
import { TeamTaskBoardPage } from './TeamTaskBoardPage.tsx'
import { TeamThreadPage } from './TeamThreadPage.tsx'
import css from './conversation.module.css'

export function TeamConversation({ t, useWorkspaces, navigation, drafts, humanIdentity, putAttachment, getAttachment, loadProjects, createProject, loadTaskBoard, readTaskArtifacts, readThread, loadThreadHistory, threadObservations, subscribeChanges, loadMembers, loadInbox, postMainMessage, startThread, readMainStream, mainStreamHistory, reply, changeAttention, transferTask, changeTask, writeTaskWhiteboard, promoteThread, selectThread, selectDiscussion, closeDiscussion, selectProject, selectWorkspace, selectProjectTab, backToWorkspace, resolveTaskRefs, resolveThreadRefs, resolveMessageRefs, openMemberSession, projectLatestThreads, projectLatestThreadsState }: TeamConversationProps) {
  const navigationState = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot)
  const identity = useHumanIdentity(humanIdentity)
  const humanName = identity.name ?? t('human')
  const workspaces = useWorkspaces(state => state.items)
  const current = workspaces.find(workspace => workspace.workspaceId === navigationState.workspaceId)
  if (navigationState.inbox === true) {
    // The Inbox page is global; selecting it clears the Project/Thread faces, so this face owns the seat while the flag stands.
    return <TeamInboxPage key="inbox" useWorkspaces={useWorkspaces} loadInbox={loadInbox} subscribeChanges={subscribeChanges} selectWorkspace={selectWorkspace} selectThread={selectThread} selectDiscussion={selectDiscussion} selectProject={selectProject} humanName={humanName} {...(identity.avatarUrl === undefined ? {} : { humanAvatarUrl: identity.avatarUrl })} t={t} />
  }
  if (navigationState.board === true) return <TeamTaskBoardPage useWorkspaces={useWorkspaces} loadTaskBoard={loadTaskBoard} loadThreadHistory={loadThreadHistory} loadMembers={loadMembers} drafts={drafts} subscribeChanges={subscribeChanges} selectWorkspace={selectWorkspace} selectThread={selectThread} humanName={humanName} reply={reply} t={t} />
  if (current !== undefined && navigationState.threadRef !== undefined) {
    return <TeamThreadPage key={navigationState.threadRef} readTaskArtifacts={readTaskArtifacts} humanName={humanName} resolveMessageRefs={resolveMessageRefs} {...(identity.avatarUrl === undefined ? {} : { humanAvatarUrl: identity.avatarUrl })} workspaceId={current.workspaceId} putAttachment={putAttachment} threadRef={navigationState.threadRef} backToWorkspace={backToWorkspace} {...(navigationState.returnFace === undefined ? {} : { returnFace: navigationState.returnFace })} selectProject={selectProject} selectThread={selectThread} selectDiscussion={selectDiscussion} resolveTaskRefs={resolveTaskRefs} resolveThreadRefs={resolveThreadRefs} openMemberSession={openMemberSession} {...(navigationState.projectRef === undefined ? {} : { projectRef: navigationState.projectRef })} {...(navigationState.taskRef === undefined ? {} : { taskRef: navigationState.taskRef })} {...(navigationState.taskNumber === undefined ? {} : { taskNumber: navigationState.taskNumber })} drafts={drafts} getAttachment={getAttachment} readThread={readThread} loadProjects={loadProjects} loadThreadHistory={loadThreadHistory} threadObservations={threadObservations} subscribeChanges={subscribeChanges} loadMembers={loadMembers} reply={reply} changeAttention={changeAttention} transferTask={transferTask} changeTask={changeTask} writeTaskWhiteboard={writeTaskWhiteboard} promoteThread={promoteThread} t={t} />
  }
  if (current !== undefined && navigationState.projectRef !== undefined) {
    // A discussion swap must not remount the Project page: its panel replaces the open one in place and re-reads the
    // discussion it was handed, so the feed behind it keeps its scroll.
    return <TeamProjectPage key={navigationState.projectRef} humanName={humanName} resolveMessageRefs={resolveMessageRefs} {...(identity.avatarUrl === undefined ? {} : { humanAvatarUrl: identity.avatarUrl })} workspaceId={current.workspaceId} projectRef={navigationState.projectRef} drafts={drafts} putAttachment={putAttachment} getAttachment={getAttachment} loadProjects={loadProjects} loadTaskBoard={loadTaskBoard} subscribeChanges={subscribeChanges} loadMembers={loadMembers} loadInbox={loadInbox} postMainMessage={postMainMessage} startThread={startThread} readMainStream={readMainStream} mainStreamHistory={mainStreamHistory} readThread={readThread} loadThreadHistory={loadThreadHistory} threadObservations={threadObservations} reply={reply} changeAttention={changeAttention} promoteThread={promoteThread} selectThread={selectThread} selectDiscussion={selectDiscussion} closeDiscussion={closeDiscussion} selectProject={selectProject} {...(navigationState.discussionRef === undefined ? {} : { discussionRef: navigationState.discussionRef })} {...(navigationState.discussionAnchor === undefined ? {} : { discussionAnchor: navigationState.discussionAnchor })} resolveTaskRefs={resolveTaskRefs} resolveThreadRefs={resolveThreadRefs} openMemberSession={openMemberSession} projectLatestThreads={projectLatestThreads} projectLatestThreadsState={projectLatestThreadsState} t={t} {...(navigationState.projectTab === undefined ? {} : { projectTab: navigationState.projectTab })} />
  }
  if (current === undefined) {
    return <main className={css.welcomeSurface} data-team-conversation>
      <div className={css.welcome}>
        <span className={css.welcomeEyebrow}>{t('teamMode')}</span>
        <h1>{t('team')}</h1>
        <p>{t('empty')}</p>
      </div>
    </main>
  }
  // The first screen is the Team's home face: three entries, both queue counts, and nothing from the editors.
  return <TeamHomePage
    key={current.workspaceId}
    workspaceId={current.workspaceId}
    workspaceTitle={current.title}
    loadProjects={loadProjects}
    loadTaskBoard={loadTaskBoard}
    loadMembers={loadMembers}
    createProject={createProject}
    subscribeChanges={subscribeChanges}
    selectProject={selectProject}
    selectThread={selectThread}
    t={t}
  />
}

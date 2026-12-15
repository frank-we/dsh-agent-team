import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamProject,
  AgentTeamTaskBoard,
  AgentTeamTaskBoardItem,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import { plainGist, taskStatusDot } from './team-formatters.ts'
import { TeamProjectCreateDialog } from './TeamProjectCreateDialog.tsx'
import { TeamStateDot } from './TeamStateDot.tsx'
import css from './home.module.css'

type Queue = 'my-tasks' | 'acceptance-queue'

const STATUS_KEYS = {
  todo: 'taskStatusTodo',
  in_progress: 'taskStatusInProgress',
  in_review: 'taskStatusInReview',
  done: 'taskStatusDone',
  closed: 'taskStatusClosed',
} as const

/**
 * The Team first screen: exactly three entries, then whatever the reader came for. Both queue counts come from the one
 * Host projection the Task board reads (never a placeholder), and the queues open as a list in place rather than
 * jumping the reader to an editor. Everything else the Team owns stays one layer down in the sidebar and Settings.
 */
export function TeamHomePage({ workspaceId, workspaceTitle, loadProjects, loadTaskBoard, loadMembers, createProject, subscribeChanges, selectProject, selectThread, t }: {
  readonly workspaceId: WorkspaceId
  readonly workspaceTitle: string | undefined
  readonly loadProjects: TeamConversationProps['loadProjects']
  readonly loadTaskBoard: TeamConversationProps['loadTaskBoard']
  readonly loadMembers: TeamConversationProps['loadMembers']
  readonly createProject: TeamConversationProps['createProject']
  readonly subscribeChanges: TeamConversationProps['subscribeChanges']
  readonly selectProject: TeamConversationProps['selectProject']
  readonly selectThread: TeamConversationProps['selectThread']
  readonly t: TeamConversationProps['t']
}) {
  const [projects, setProjects] = useState<readonly AgentTeamProject[]>()
  const [board, setBoard] = useState<AgentTeamTaskBoard>()
  const [projectsError, setProjectsError] = useState<string>()
  const [boardError, setBoardError] = useState<string>()
  const [queue, setQueue] = useState<Queue>()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [members, setMembers] = useState<readonly AgentTeamClientMemberStatus[]>([])
  const [membersRead, setMembersRead] = useState<'idle' | 'ok' | 'failed'>('idle')
  const sequenceRef = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const sequence = sequenceRef.current + 1
    sequenceRef.current = sequence
    const [projectResult, boardResult] = await Promise.all([
      loadProjects({ workspaceId, limit: 1 }),
      loadTaskBoard({ workspaceId }),
    ])
    // A Workspace the reader already left changes nothing: the key-remounted successor owns the state.
    if (sequence !== sequenceRef.current) return
    if (projectResult.ok) {
      setProjects(projectResult.value.projects)
      setProjectsError(undefined)
    } else {
      setProjectsError(projectResult.error.message)
    }
    if (boardResult.ok) {
      setBoard(boardResult.value)
      setBoardError(undefined)
    } else {
      setBoardError(boardResult.error.message)
    }
  }, [loadProjects, loadTaskBoard, workspaceId])

  useEffect(() => {
    sequenceRef.current += 1
    void refresh()
    return () => { sequenceRef.current += 1 }
  }, [refresh])
  useEffect(() => subscribeChanges(undefined, update => {
    if (update.type === 'changed') void refresh()
  }), [refresh, subscribeChanges])

  const humanMemberId = board?.humanMemberId
  const mine = useMemo(() => board?.open.filter(item => humanMemberId !== undefined
    && (item.task.accountable === humanMemberId || item.liveClaimOwners.some(owner => owner.memberId === humanMemberId))) ?? [], [board, humanMemberId])
  const acceptance = useMemo(() => board?.open.filter(item => item.needsAcceptance) ?? [], [board])
  const openTaskCount = useMemo(() => {
    const counts = new Map<string, number>()
    for (const item of board?.open ?? []) counts.set(item.projectRef, (counts.get(item.projectRef) ?? 0) + 1)
    return counts
  }, [board])

  const openDialog = (): void => {
    setDialogOpen(true)
    void loadMembers({ workspaceId }).then(result => {
      if (result.ok) {
        setMembers(result.value)
        setMembersRead('ok')
      } else {
        setMembers([])
        setMembersRead('failed')
      }
    })
  }

  // E3: a number only when the read answered; otherwise the dash stands alone (no invented zero, no fake unit).
  const count = (value: number | undefined, error: string | undefined): number | undefined =>
    error === undefined ? value : undefined
  const queueItems = queue === 'my-tasks' ? mine : acceptance
  const queueHeading = queue === 'my-tasks' ? t('homeEntryMyTasks') : t('homeEntryAcceptance')
  const queueEmpty = queue === 'my-tasks' ? t('homeQueueEmptyMyTasks') : t('homeQueueEmptyAcceptance')
  const ready = projects !== undefined && projectsError === undefined

  return <main className={css.home} data-team-home>
    <header className={css.head}>
      <h1>{t('team')}</h1>
      <span className={css.workspace}>{t('homeCurrentWorkspace', { title: workspaceTitle ?? t('empty') })}</span>
    </header>
    <div className={css.body}>
      <div className={css.entries}>
        <button type="button" className={css.entry} data-team-entry="new-project" onClick={openDialog}>
          <span className={css.entryName}>{t('homeEntryNewProject')}</span>
          <span className={css.entryHint}>{t('homeEntryNewProjectHint')}</span>
          <span className={css.entryCount}>{count(projects?.length, projectsError) === undefined ? '—' : <>{count(projects?.length, projectsError)}<small>{t('homeEntryProjectsSuffix')}</small></>}</span>
        </button>
        <button type="button" className={css.entry} data-team-entry="my-tasks" aria-expanded={queue === 'my-tasks'} onClick={() => { setQueue(current => current === 'my-tasks' ? undefined : 'my-tasks') }}>
          <span className={css.entryName}>{t('homeEntryMyTasks')}</span>
          <span className={css.entryHint}>{t('homeEntryMyTasksHint')}</span>
          <span className={css.entryCount}>{count(mine.length, boardError) === undefined ? '—' : <>{count(mine.length, boardError)}<small>{t('homeEntryTasksSuffix')}</small></>}</span>
        </button>
        <button type="button" className={css.entry} data-team-entry="acceptance-queue" aria-expanded={queue === 'acceptance-queue'} onClick={() => { setQueue(current => current === 'acceptance-queue' ? undefined : 'acceptance-queue') }}>
          <span className={css.entryName}>{t('homeEntryAcceptance')}</span>
          <span className={css.entryHint}>{t('homeEntryAcceptanceHint')}</span>
          <span className={css.entryCount}>{count(acceptance.length, boardError) === undefined ? '—' : <>{count(acceptance.length, boardError)}<small>{t('homeEntryTasksSuffix')}</small></>}</span>
        </button>
      </div>

      {queue !== undefined && <section className={css.queue} aria-label={queueHeading}>
        <div className={css.queueHead}><h2>{queueHeading}</h2><span className={css.queueCount}>{queueItems.length}</span></div>
        {queueItems.length === 0
          ? <p className={css.queueEmpty}>{queueEmpty}</p>
          : <ul className={css.queueList}>
            {queueItems.map(item => <li key={item.task.taskRef}>
              <button type="button" className={css.queueRow} onClick={() => { selectThread(item.threadRef, item.projectRef, item.task.taskRef, item.taskNumber, { returnTo: 'workspace' }) }}>
                <span className={css.queueRowTitle}><TeamStateDot size={8} state={taskStatusDot(item.task.status)} />{`${t('taskLabel', { number: item.taskNumber })} · ${plainGist(item.subject)}`}</span>
                <span className={css.queueRowMeta}>{`${item.projectName} · ${t(STATUS_KEYS[item.task.status])}`}</span>
              </button>
            </li>)}
          </ul>}
      </section>}

      {(boardError !== undefined || projectsError !== undefined) && <div className={css.failure} role="alert">
        <p>{t('homeReadFailed')}</p>
        <Button size="sm" variant="outline" onClick={() => { void refresh() }}>{t('readAgain')}</Button>
      </div>}

      {ready && projects.length === 0 && <div className={css.empty}>
        <strong>{t('homeNoTeam')}</strong>
        <p>{t('homeNoTeamHint')}</p>
      </div>}

      {ready && projects.length > 0 && <section className={css.projects} aria-label={t('homeRecentProjects')}>
        <h2>{t('homeRecentProjects')}</h2>
        <ul className={css.projectList}>
          {projects.map(project => <li key={project.projectRef}>
            <button type="button" className={css.projectRow} aria-label={t('homeOpenProject', { name: project.name })} onClick={() => { selectProject(project.projectRef) }}>
              <span className={css.projectName}>{project.name}</span>
              {board !== undefined && <span className={css.projectMeta}>{t('homeProjectTaskCount', { count: openTaskCount.get(project.projectRef) ?? 0 })}</span>}
            </button>
          </li>)}
        </ul>
      </section>}
    </div>

    <TeamProjectCreateDialog
      open={dialogOpen}
      onClose={() => { setDialogOpen(false) }}
      workspaceId={workspaceId}
      members={members}
      creatingAgents={[]}
      createProject={createProject}
      onCreated={refresh}
      {...(membersRead === 'failed' ? { membersFailure: t('homeMembersReadFailed') } : {})}
      t={t}
    />
  </main>
}

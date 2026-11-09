import type { AgentTeamLatestThreadItem, AgentTeamProjectRef } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamConversationProps } from './slots.ts'
import type { TeamAvatarHuman } from './TeamAvatarStack.tsx'
import { TeamThreadCard } from './TeamThreadCard.tsx'
import { useTeamLatestThreads } from './project-latest-threads.ts'
import css from './conversation.module.css'
import projectCss from './project.module.css'

/**
 * The Project's third tab: the Host's Latest Threads navigation as one reading
 * column. The rows are the same cards every other face shows — only their
 * displayed time is the latest Message's, which is what orders this list — and
 * every open goes through the caller's original routing, so reading stays where
 * it always was. New Messages never move the list: the update hint above it
 * carries the count until the reader asks for a fresh snapshot, and a live
 * status region announces the count the way the Thread page's own pill does.
 */
export function TeamLatestThreads({ workspaceId, projectRef, projectLatestThreads, projectLatestThreadsState, subscribeChanges, human, onOpen, t }: {
  readonly workspaceId: WorkspaceId
  readonly projectRef: AgentTeamProjectRef
  readonly projectLatestThreads: TeamConversationProps['projectLatestThreads']
  readonly projectLatestThreadsState: TeamConversationProps['projectLatestThreadsState']
  readonly subscribeChanges: TeamConversationProps['subscribeChanges']
  readonly human: TeamAvatarHuman | undefined
  readonly onOpen: (item: AgentTeamLatestThreadItem) => void
  readonly t: TeamConversationProps['t']
}) {
  const latest = useTeamLatestThreads({ workspaceId, projectRef, projectLatestThreads, projectLatestThreadsState, subscribeChanges })
  return <>
    <div className={projectCss.latestBar}>
      {latest.newThreadCount > 0
        ? <div className={projectCss.latestHintWrap} role="status">
          <button type="button" className={projectCss.latestHint} onClick={latest.refresh} aria-label={t('latestUpdateHintAria', { count: latest.newThreadCount })}>
            <span className={projectCss.latestHintDot} aria-hidden="true" />
            {t('latestUpdateHint', { count: latest.newThreadCount })}
          </button>
        </div>
        : <span className={projectCss.latestHintSpacer} />}
      <Button size="sm" variant="outline" disabled={latest.refreshing} onClick={latest.refresh}>{latest.refreshing ? t('latestRefreshing') : t('latestRefresh')}</Button>
    </div>

    {latest.error !== undefined && latest.error.kind === 'transport' && <div className={css.errorState} role="alert"><span>{latest.error.message === 'transport' ? t('latestCheckFailed') : latest.error.message}</span><Button size="sm" variant="outline" onClick={latest.retry}>{t('retry')}</Button></div>}
    {latest.error !== undefined && latest.error.kind === 'snapshot-invalid' && <div className={css.errorState} role="alert"><span>{t('latestSnapshotInvalid')}</span><Button size="sm" variant="outline" onClick={latest.refresh}>{t('latestReload')}</Button></div>}
    {latest.error !== undefined && latest.error.kind === 'access-denied' && <div className={css.errorState} role="alert"><span>{t('latestAccessDenied')}</span><Button size="sm" variant="outline" onClick={latest.refresh}>{t('retry')}</Button></div>}
    {latest.error !== undefined && latest.error.kind === 'project-unavailable' && <div className={css.errorState} role="alert"><span>{t('latestProjectUnavailable')}</span><Button size="sm" variant="outline" onClick={latest.refresh}>{t('retry')}</Button></div>}

    {latest.error === undefined && !latest.loaded && <div className={css.emptySurface}><p className={css.loadingState}><span className={css.loadingMark} aria-hidden="true" />{t('latestLoading')}</p></div>}
    {latest.error === undefined && latest.loaded && latest.items.length === 0 && <div className={css.emptySurface}><p className={css.emptyState}>{t('latestEmpty')}</p></div>}
    {latest.items.length > 0 && <div className={projectCss.latestList}>
      {latest.items.map(item => <TeamThreadCard
        key={item.card.threadRef}
        card={item.card}
        unread={false}
        human={human}
        {...(item.latestMessage.occurredAt === item.card.newestOccurredAt ? {} : { displayOccurredAt: item.latestMessage.occurredAt })}
        onOpen={() => onOpen(item)}
        t={t}
      />)}
      {latest.hasMore && <div className={projectCss.latestMore}>
        <Button size="sm" variant="outline" disabled={latest.loadingMore} onClick={latest.loadMore}>{t('latestLoadMore')}</Button>
      </div>}
    </div>}
  </>
}

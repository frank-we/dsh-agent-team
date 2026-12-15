import { IconQuestionOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'

/** The Host's own words, reachable only on request: a row's main line states the phrase and never this. */
export function BlockerDetail({ detail, t }: {
  readonly detail: string
  readonly t: TeamSidebarProps['t']
}) {
  return (
    <div data-blocker-detail>
      <Tooltip label={detail.trim() === '' ? t('noFurtherDetail') : detail} openOnClick portal>
        <span role="img" tabIndex={0} aria-label={t('technicalDetails')}><IconQuestionOutlineRegular size={14} /></span>
      </Tooltip>
    </div>
  )
}

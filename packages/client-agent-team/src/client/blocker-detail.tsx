import { useId, useState } from 'react'
import type { TeamSidebarProps } from './slots.ts'

/** The Host's own words, reachable only on request: a row's main line states the phrase and never this. */
export function BlockerDetail({ detail, t }: {
  readonly detail: string
  readonly t: TeamSidebarProps['t']
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  return (
    <div data-blocker-detail>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => { setOpen(!open) }}>{t('technicalDetails')}</button>
      {open && <div id={id}>{detail.trim() === '' ? t('noFurtherDetail') : detail}</div>}
    </div>
  )
}

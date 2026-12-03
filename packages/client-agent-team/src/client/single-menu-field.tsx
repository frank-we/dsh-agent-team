import { useState } from 'react'
import { IconChevronDownOutlineRegular, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import createCss from './create.module.css'

/** `label` doubles as the trigger's accessible name, so one field reads the same to a pointer, a keyboard and a screen reader. */
export function SingleMenuField({ label, items, selectedId, valueLabel, onSelect, disabled = false }: {
  readonly label: string
  readonly items: readonly MenuEntry[]
  readonly selectedId: string
  readonly valueLabel: string
  readonly onSelect: (id: string) => void
  readonly disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className={createCss.field}>
      <span>{label}</span>
      <Menu
        open={open}
        portal
        autoFocus
        listClassName={createCss.menuCap!}
        items={items}
        selectedId={selectedId}
        onSelect={id => { setOpen(false); onSelect(id) }}
        onClose={() => { setOpen(false) }}
        anchor={
          <button
            type="button"
            className={createCss.selectTrigger!}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={disabled}
            onClick={() => { setOpen(value => !value) }}
          >
            <span className={createCss.selectValue}>{valueLabel}</span>
            <span className={`${createCss.chevron!} ${open ? createCss.chevronOpen! : ''}`} aria-hidden><IconChevronDownOutlineRegular /></span>
          </button>
        }
      />
    </div>
  )
}

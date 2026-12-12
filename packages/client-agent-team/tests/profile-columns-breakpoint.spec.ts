import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The Profile page's two columns must not collapse at the width the settings panel actually hands over. The panel is
 * 524px at desktop, and a container query written just under it (520) leaves 4px of headroom — one scrollbar or one
 * zoom step trips it, and the page the Human asked for ("左列表＋右表单") silently becomes one column. The collapse
 * threshold therefore has to sit far enough below the panel width that ordinary chrome cannot reach it.
 *
 * This is a source invariant, not a layout measurement: the geometry reading belongs to the browser lane.
 */
const css = readFileSync(join(__dirname, '..', 'src', 'client', 'profile', 'profile.module.css'), 'utf8')
const PANEL_WIDTH = 524
const SAFE_MARGIN = 40

describe('Profile page columns', () => {
  it('declares the left list beside the right form', () => {
    expect(css).toMatch(/\.profileColumns\s*\{[^}]*grid-template-columns:\s*200px\s+minmax\(0,\s*1fr\)/)
  })

  it('collapses only far below the desktop panel width', () => {
    // Each container block stands alone: read the one whose body is the Profile grid collapsing to a single column.
    const blocks = [...css.matchAll(/@container\s*\(max-width:\s*(\d+)px\)\s*\{([\s\S]*?)\n\}/g)]
    const collapse = blocks.find(block => /\.profileColumns\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(block[2] ?? ''))
    expect(collapse, 'a narrow-width collapse rule exists').toBeDefined()
    const threshold = Number(collapse![1])
    expect(PANEL_WIDTH - threshold).toBeGreaterThanOrEqual(SAFE_MARGIN)
  })
})

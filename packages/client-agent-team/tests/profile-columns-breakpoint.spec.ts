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
const settingsCss = readFileSync(join(__dirname, '..', 'src', 'client', 'team-settings-page.module.css'), 'utf8')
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

  it('gives each column its own scroll surface instead of one page scroll', () => {
    // Two independent panes: both declare their own overflow and shrink room, the grid stretches them to the row,
    // and the page above them owns the panel height so a pane can overflow at all. The scrollTop reading belongs to
    // the browser lane; this holds the structure that makes it possible.
    expect(/\.profileList,\s*\.profileForm\s*\{[^}]*overflow-y:\s*auto/.test(css), 'both columns declare their own vertical scroll').toBe(true)
    expect(/\.profileList,\s*\.profileForm\s*\{[^}]*min-height:\s*0/.test(css), 'both columns may shrink below their content').toBe(true)
    expect(/\.profileColumns\s*\{[^}]*align-items:\s*stretch/.test(css), 'the grid stretches both columns to the row').toBe(true)
    expect(/\.profileColumns\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/.test(css), 'the grid fills the page').toBe(true)
    expect(/\.page\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/.test(css), 'the page fills the panel').toBe(true)
    // The settings shell hands the Profile tab a definite height; every other tab keeps the content-sized page.
    expect(/\.page\[data-team-settings-tab='profile'\]\s*\{[^}]*height:\s*100%/.test(settingsCss), 'the Profile tab owns the options height').toBe(true)
    expect(/\.page\[data-team-settings-tab='profile'\]\s*\.panel\s*\{[^}]*flex:\s*1/.test(settingsCss), 'the panel fills the tab page').toBe(true)
  })
})

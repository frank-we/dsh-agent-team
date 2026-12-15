import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { IconButton } from '../src/client/icon-button.tsx'

/**
 * The visible-control checklist, and the numbers that stop it drifting.
 *
 * WHY A CHECK AND NOT A NOTE. Every card that adds a control could invent its own
 * corners, padding and hover state, and until now nothing objected. A rule nobody
 * can fail is not a rule, so the six classes below are the list, and the per-file
 * counts are the baseline a change has to stay inside: a raw control in a file
 * that has none, or one more than the file already had, fails here with its file
 * and line. Moving a file down is always welcome; moving a number up is a visible
 * edit to this table, which is the decision point rather than a way around it.
 *
 * WHAT IT DOES NOT SAY. It cannot tell whether an existing control looks right; it
 * only proves a new one cannot appear without someone choosing a class.
 */

const here = dirname(fileURLToPath(import.meta.url))
const clientRoot = resolve(here, '../src/client')
const packageRoot = resolve(here, '../../..')

/**
 * One row per kind of visible control: the action it performs, and the single place it is implemented.
 * The icon button is the only local one; it is deleted — file and call sites in one change — when the
 * platform exports an icon button or the shared button gains a label-less mode. It takes layout classes
 * only and refuses `style`: colour, corners, padding and states belong to the class it composes. That
 * rule sits here rather than on the component because the client comment count is a hard ceiling.
 */
const CONTROL_CLASSES = [
  { class: 'action button', action: 'one action with a label', implementation: 'Button' },
  { class: 'icon button', action: 'one action with no label', implementation: 'IconButton' },
  { class: 'disclosure', action: 'reveal or hide a region', implementation: 'DisclosureRow' },
  { class: 'input', action: 'type or choose a value', implementation: 'Input' },
  { class: 'view switch', action: 'swap the region beside it', implementation: 'SegmentedTabs' },
  { class: 'surface', action: 'overlay or page container', implementation: 'Modal' },
] as const

/** Raw markup a file may still carry, as reviewed with this table. Only decreases. */
const RAW_BUDGETS: Readonly<Record<string, { readonly button: number; readonly expanded: number; readonly bare: number; readonly tab: number }>> = {
  'blocker-detail.tsx': { button: 1, expanded: 1, bare: 0, tab: 0 },
  'BoardCardActions.tsx': { button: 3, expanded: 1, bare: 0, tab: 0 },
  'MemberMemoryTree.tsx': { button: 3, expanded: 1, bare: 0, tab: 0 },
  'multi-menu-field.tsx': { button: 1, expanded: 1, bare: 0, tab: 0 },
  'profile/ProfileAuthoringSection.tsx': { button: 1, expanded: 0, bare: 1, tab: 0 },
  'profile/ProfileModelFields.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'ProfileCreateDialog.tsx': { button: 0, expanded: 0, bare: 1, tab: 0 },
  'single-menu-field.tsx': { button: 1, expanded: 1, bare: 0, tab: 0 },
  'TeamAgentsPanel.tsx': { button: 3, expanded: 1, bare: 0, tab: 0 },
  'TeamComposer.tsx': { button: 6, expanded: 1, bare: 2, tab: 0 },
  'TeamHomePage.tsx': { button: 5, expanded: 2, bare: 0, tab: 0 },
  'TeamInboxPage.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'TeamLatestThreads.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'TeamMemberEditor.tsx': { button: 0, expanded: 0, bare: 1, tab: 0 },
  'TeamMemberManagement.tsx': { button: 0, expanded: 0, bare: 2, tab: 0 },
  'TeamMemberToolSelection.tsx': { button: 1, expanded: 0, bare: 2, tab: 0 },
  'TeamMessage.tsx': { button: 10, expanded: 1, bare: 0, tab: 0 },
  'TeamPanelHandle.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'TeamProjectOwners.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'TeamProjectPage.tsx': { button: 4, expanded: 0, bare: 0, tab: 3 },
  'TeamProjectsPanel.tsx': { button: 2, expanded: 0, bare: 0, tab: 0 },
  'TeamRowMenu.tsx': { button: 1, expanded: 1, bare: 0, tab: 0 },
  'TeamSettingsSection.tsx': { button: 0, expanded: 0, bare: 1, tab: 0 },
  'TeamSidebarSection.tsx': { button: 2, expanded: 1, bare: 0, tab: 0 },
  'TeamTaskBoardPage.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'TeamThreadCard.tsx': { button: 1, expanded: 0, bare: 0, tab: 0 },
  'TeamThreadPage.tsx': { button: 9, expanded: 1, bare: 2, tab: 0 },
  'TeamThreadStartControls.tsx': { button: 1, expanded: 0, bare: 1, tab: 0 },
  'TeamWorkspaceBrowser.tsx': { button: 8, expanded: 0, bare: 0, tab: 0 },
  'TeamWorkspaceSelector.tsx': { button: 1, expanded: 1, bare: 0, tab: 0 },
}

/** Radius lines a stylesheet may carry. Only decreases. */
const RADIUS_BUDGETS: Readonly<Record<string, number>> = {
  'avatar-stack.module.css': 1,
  'composer.module.css': 10,
  'conversation.module.css': 17,
  'countBadge.module.css': 1,
  'create.module.css': 8,
  'environment-check.module.css': 1,
  'home.module.css': 5,
  'inbox.module.css': 2,
  'main-stream.module.css': 1,
  'member-row.module.css': 1,
  'profile/profile.module.css': 3,
  'project.module.css': 7,
  'sidebar.module.css': 21,
  'state-dot.module.css': 3,
  'team-settings.module.css': 1,
  'thread.module.css': 4,
}

/** The literal corners this repository already carries; a new one needs a visible edit here. */
const RADIUS_LITERALS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  'avatar-stack.module.css': { '50%': 1 },
  'composer.module.css': { '999px': 2 },
  'conversation.module.css': { '1px': 1, '50%': 3, '6px': 1 },
  'countBadge.module.css': { '999px': 1 },
  'create.module.css': { '50%': 1, '999px': 2 },
  'profile/profile.module.css': { '50%': 1 },
  'project.module.css': { '2px': 2, '999px': 2 },
  'sidebar.module.css': { '4px': 1, '50%': 5 },
  'state-dot.module.css': { '50%': 3 },
  'team-settings.module.css': { '50%': 1 },
  'thread.module.css': { '50%': 1, '6px': 1, '999px': 1 },
}

/** Pages that compose the local icon button; adopting it edits this list rather than copying it. */
const ICON_BUTTON_CALLERS: readonly string[] = ['MemberMemoryTree.tsx']

const RAW: Readonly<Record<'button' | 'expanded' | 'bare' | 'tab', RegExp>> = {
  button: /<button\b/,
  expanded: /aria-expanded/,
  bare: /<(?:input|textarea|select)\b/,
  tab: /role="tab"/,
}

const MESSAGE = 'ui-controls: '

function walk(dir: string): readonly string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)])
}

function countIn(file: string, pattern: RegExp): readonly number[] {
  const hits: number[] = []
  for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()) {
    // Occurrences, not lines: a second control smuggled onto an already-counted line must still be over budget.
    const found = line.match(new RegExp(pattern.source, 'g'))
    for (let seen = 0; seen < (found?.length ?? 0); seen += 1) hits.push(index + 1)
  }
  return hits
}

describe('every visible control belongs to one of the six classes, and no file grows raw ones', () => {
  it('keeps each raw control inside its file budget, or out of a file that has none', () => {
    const failures: string[] = []
    for (const file of walk(clientRoot).filter(path => path.endsWith('.tsx'))) {
      const relative = file.slice(clientRoot.length + 1)
      const budget = RAW_BUDGETS[relative]
      for (const name of Object.keys(RAW) as (keyof typeof RAW)[]) {
        const hits = countIn(file, RAW[name])
        // A file with no row may not carry one at all; a file with a row may not grow.
        const allowed = budget?.[name] ?? 0
        if (hits.length > allowed) {
          // A line named twice is the smuggled one; otherwise the first hit past the budget is.
          const doubled = hits.find((line, index) => hits.indexOf(line) !== index)
          const where = doubled ?? hits[allowed]!
          const census = doubled === undefined ? '' : ' (recorded ' + allowed + ', found at ' + hits.join(', ') + ')'
          failures.push(MESSAGE + relative + ':' + where + ' ' + name + ' outside the control list' + census)
        }
      }
    }
    expect(failures).toStrictEqual([])
  })

  it('spends a new radius line only on a token, and keeps the literal corners it inherited', () => {
    const failures: string[] = []
    for (const file of walk(clientRoot).filter(path => path.endsWith('.css'))) {
      const relative = file.slice(clientRoot.length + 1)
      const lines = readFileSync(file, 'utf8').split('\n')
        .map((line, index) => ({ line, number: index + 1 }))
        .filter(entry => /border-radius(?!\w-)/.test(entry.line))
      const budget = RADIUS_BUDGETS[relative] ?? 0
      if (lines.length > budget) failures.push(MESSAGE + relative + ' carries ' + lines.length + ' radius lines, over its recorded ' + budget)
      // Literal corners are frozen one value at a time, so a new 6px cannot hide behind an old one.
      const seen: Record<string, number> = {}
      for (const entry of lines) {
        const value = entry.line.split('border-radius:')[1]!.split(';')[0]!.trim()
        if (value.startsWith('var(--dsw-radius')) continue
        seen[value] = (seen[value] ?? 0) + 1
        if (seen[value]! > (RADIUS_LITERALS[relative]?.[value] ?? 0)) failures.push(MESSAGE + relative + ':' + entry.number + ' radius ' + value + ' is a literal corner')
      }
    }
    expect(failures).toStrictEqual([])
  })

  it('names one implementation per class, all from the declared primitive package', () => {
    const names = CONTROL_CLASSES.map(row => row.implementation)
    expect(new Set(names).size).toBe(names.length)
    for (const row of CONTROL_CLASSES) expect(row.action.length).toBeGreaterThan(0)
    const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { peerDependencies?: Record<string, string> }
    // It is a peer of the bundle, not a bundled copy: the five platform classes are the host's own controls.
    expect(manifest.peerDependencies?.['@deepseek-ai/dsh-client-ui-primitives']).toBeDefined()
    // The one local class: its file exists, and nothing else re-implements it.
    expect(existsSync(join(clientRoot, 'icon-button.tsx'))).toBe(true)
    const callers = walk(clientRoot)
      .filter(path => path.endsWith('.tsx') && path !== join(clientRoot, 'icon-button.tsx') && readFileSync(path, 'utf8').includes("from './icon-button.tsx'"))
      .map(path => path.slice(clientRoot.length + 1))
    expect(callers).toStrictEqual([...ICON_BUTTON_CALLERS])
  })

  it('offers one recovery action: no discard entry survives in the client source', () => {
    const hits = walk(clientRoot)
      .filter(path => /\.(ts|tsx)$/.test(path))
      .filter(path => /discardExecution|executionDiscard/.test(readFileSync(path, 'utf8')))
      .map(path => path.slice(clientRoot.length + 1))
    expect(hits).toStrictEqual([])
  })

  it('renders an icon button as the shared button, carrying its own accessible name', () => {
    const markup = renderToStaticMarkup(createElement(IconButton, { label: '展开 notes', icon: null, className: 'layoutOnly' }))
    expect(markup.startsWith('<button')).toBe(true)
    expect(markup).toContain('aria-label="展开 notes"')
    expect(markup).toContain('layoutOnly')
    // Nothing of its own: colour, corners and padding come from the class it composes.
    expect(markup).not.toContain('style=')
    expect(markup).not.toMatch(/border-radius|background|padding/)
  })

  it('refuses to render an icon-only control with no name', () => {
    // @ts-expect-error an unnamed icon button is exactly what this class forbids
    void createElement(IconButton, { icon: null })
  })

  it('refuses a caller who hands it a style of its own', () => {
    // @ts-expect-error the class composes the shared button; colour and corners are not a caller's to pass
    void createElement(IconButton, { label: '展开 notes', icon: null, style: { color: 'red' } })
  })
})

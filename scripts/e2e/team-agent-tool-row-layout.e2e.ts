import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, settleLayout, watchConsole,
  CHROME, HOME, STAGED_BUNDLE, type WebScaffold,
} from './__external-agent-team-support.ts'
import { chromium, type Browser, type Page } from 'playwright'

/**
 * The edit-Agent tool directory reads line by line at both viewports.
 *
 * The defect this scenario holds down was geometric, not structural: the picker is a grid capped by `max-height`, so
 * the default `auto` tracks were stretched and shrunk to that cap and every row collapsed to its own automatic
 * minimum (36px) while its text kept its real height and painted over the rows below. The match also showed the name
 * and its description sharing a baseline, because the row's facts were inline siblings of the name.
 *
 * So this lane measures the browser's own geometry after a real pointer opens the dialog: no row's text may leave its
 * row box, no two rows may overlap, no description may start before the name ends, and the cap must show up as
 * scrolling rather than squashing. The jsdom structure spec holds the markup shape; neither substitutes for the other.
 */
let scaffold: WebScaffold | undefined
let browser: Browser | undefined
let page: Page | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
})

const SHOTS = '__TEAM_ROOT__/artifacts/browser/tool-row-layout'

/** The editor dialog the unified tool area lives in, opened through the row's own menu with real pointer clicks. */
async function openEditor(): Promise<ReturnType<Page['getByRole']>> {
  const row = page!.locator('[data-agent-row]').filter({ hasText: 'parity' }).first()
  await row.hover({ force: true })
  await row.getByRole('button', { name: 'parity 的操作' }).click()
  await page!.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const editor = page!.getByRole('dialog', { name: '编辑 Agent' })
  await editor.waitFor()
  return editor
}

/** One row's own box against the text and control it holds, read from the browser after layout settled. */
interface RowFacts {
  readonly name: string
  readonly rowTop: number
  readonly rowBottom: number
  readonly rowHeight: number
  readonly textHeight: number
  readonly textTop: number
  readonly textBottom: number
  readonly nameTop: number
  readonly nameBottom: number
  readonly factTop: number
  readonly checkboxInsideRow: boolean | null
}

async function rowFacts(editor: ReturnType<Page['getByRole']>): Promise<{
  readonly rows: readonly RowFacts[]
  readonly pickerClientHeight: number
  readonly pickerScrollHeight: number
}> {
  return await editor.evaluate(dialog => {
    const elements = Array.from(dialog.querySelectorAll('[data-tool-row]'))
    const rows = elements.map(row => {
      const box = row.getBoundingClientRect()
      // The row's text container is its last element child: the checkbox (or the damaged row's dash) comes first.
      const text = row.lastElementChild as HTMLElement
      const textBox = text.getBoundingClientRect()
      const name = text.firstElementChild as HTMLElement
      const nameRange = document.createRange()
      nameRange.selectNodeContents(name)
      const nameBox = nameRange.getBoundingClientRect()
      const fact = text.querySelector('small') as HTMLElement
      const factRange = document.createRange()
      factRange.selectNodeContents(fact)
      const factBox = factRange.getBoundingClientRect()
      const checkbox = row.querySelector('input[type="checkbox"]')
      const checkboxBox = checkbox === null ? null : checkbox.getBoundingClientRect()
      return {
        // The checkbox's own accessible name; a damaged row has none, so its class stands in.
        name: checkbox?.getAttribute('aria-label') ?? (row.getAttribute('data-tool-row') ?? ''),
        rowTop: box.top,
        rowBottom: box.bottom,
        rowHeight: box.height,
        textHeight: textBox.height,
        textTop: textBox.top,
        textBottom: textBox.bottom,
        nameTop: nameBox.top,
        nameBottom: nameBox.bottom,
        factTop: factBox.top,
        checkboxInsideRow: checkboxBox === null
          ? null
          : checkboxBox.top >= box.top - 1 && checkboxBox.bottom <= box.bottom + 1,
      }
    })
    const picker = elements[0]?.parentElement
    return {
      rows,
      pickerClientHeight: picker?.clientHeight ?? 0,
      pickerScrollHeight: picker?.scrollHeight ?? 0,
    }
  })
}

/** The failures one render shows, named so a red run says which invariant broke on which row. */
function violations(rows: readonly RowFacts[]): readonly string[] {
  const found: string[] = []
  for (const [index, row] of rows.entries()) {
    if (row.textBottom > row.rowBottom + 1) found.push(`text leaves its own row: ${row.name}`)
    if (row.textTop < row.rowTop - 1) found.push(`text starts above its own row: ${row.name}`)
    if (row.factTop < row.nameBottom - 1) found.push(`description shares the name's line: ${row.name}`)
    if (row.checkboxInsideRow === false) found.push(`checkbox outside its row: ${row.name}`)
    const next = rows[index + 1]
    if (next !== undefined && next.rowTop < row.rowBottom - 1) found.push(`rows overlap: ${row.name} / ${next.name}`)
  }
  return found
}

/** One viewport's whole reading: the rows must stand on their own lines and the cap must scroll, not squash. */
function expectReadableLayout(facts: Awaited<ReturnType<typeof rowFacts>>, cap: number): void {
  expect(facts.rows.length).toBeGreaterThan(4)
  // The cap is the reason the tracks were squashed, so the run is only meaningful while the cap is really reached.
  expect(facts.pickerScrollHeight, 'the directory overflows its cap, so the capped tracks are under test')
    .toBeGreaterThan(facts.pickerClientHeight)
  expect(facts.pickerClientHeight).toBeLessThanOrEqual(cap + 1)
  expect(violations(facts.rows)).toEqual([])
}

it('lays every tool row on its own lines at both viewports, with the cap scrolling instead of squashing', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'parity-workspace')
  await page.getByRole('button', { name: '团队', exact: true }).click()

  // The Member the dialog edits: created through the real UI so the catalog is the Host's own, not a fixture.
  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('parity')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill('parity')
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText('parity', { exact: true }).waitFor({ timeout: 20_000 })

  // 1440×960: the editor's desktop cap is 320px on the directory.
  const editor = await openEditor()
  await editor.locator('[data-tool-row]').first().waitFor({ timeout: 20_000 })
  await settleLayout(page)
  expectReadableLayout(await rowFacts(editor), 320)
  await page.screenshot({ path: join(SHOTS, 'rows-desktop.png'), fullPage: true })
  // The rows the report named carry the long descriptions and sit below the capped directory's fold: the evidence
  // shot frames them instead of the short first rows, so the reading can be compared with the report line by line.
  await editor.locator('[data-tool-row]').filter({ hasText: 'glob' }).first().scrollIntoViewIfNeeded()
  await settleLayout(page)
  expectReadableLayout(await rowFacts(editor), 320)
  await page.screenshot({ path: join(SHOTS, 'rows-desktop-long.png'), fullPage: true })

  // 390×844: the same dialog reopens through the collapsed sidebar, and its own narrow cap (260px) is measured too.
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('[data-sidebar-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '打开侧边栏' }).click()
  const narrow = await openEditor()
  await narrow.locator('[data-tool-row]').first().waitFor({ timeout: 20_000 })
  await settleLayout(page)
  expectReadableLayout(await rowFacts(narrow), 260)
  await page.screenshot({ path: join(SHOTS, 'rows-mobile.png'), fullPage: true })
  // The narrow card fills the viewport, so the directory's rows sit under the tag cloud: the dialog's own frame shows
  // one row whole — its name, its description and every fact line — rather than the tags above them.
  await narrow.locator('[data-tool-row]').filter({ hasText: 'edit' }).first().scrollIntoViewIfNeeded()
  await settleLayout(page)
  expectReadableLayout(await rowFacts(narrow), 260)
  await narrow.screenshot({ path: join(SHOTS, 'rows-mobile-rows.png') })

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)
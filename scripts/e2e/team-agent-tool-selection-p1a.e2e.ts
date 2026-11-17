import { afterEach, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  CHROME, HOME, STAGED_BUNDLE, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, settleLayout, watchConsole,
  type WebScaffold,
} from './__external-agent-team-support.ts'
import { chromium, type Browser, type Page } from 'playwright'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined
let page: Page | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
})

/** The editor dialog the unified tool area lives in, opened from the row's own menu. */
async function openEditor(): Promise<ReturnType<Page['getByRole']>> {
  const row = page!.locator('[data-agent-row]').filter({ hasText: 'parity' }).first()
  await row.hover()
  await row.getByRole('button', { name: 'parity 的操作' }).click()
  await page!.getByRole('menuitem', { name: '编辑 Agent' }).click()
  const editor = page!.getByRole('dialog', { name: '编辑 Agent' })
  await editor.waitFor()
  return editor
}

/** The unified tool region, addressed by its own data attribute. */
function toolRegion(editor: ReturnType<Page['getByRole']>) {
  return editor.locator('[data-team-tool-selection]')
}

/** One row's checkbox by its accessible name (the row label is the tool name). */
function rowCheckbox(editor: ReturnType<Page['getByRole']>, name: string) {
  return toolRegion(editor).getByRole('checkbox', { name, exact: true })
}

/** One catalog row of one class carrying one tool name. */
function catalogRow(editor: ReturnType<Page['getByRole']>, kind: string, name: string) {
  return toolRegion(editor).locator(`[data-tool-row="${kind}"]`).filter({ hasText: name })
}

const SHOTS = '__TEAM_ROOT__/artifacts/browser/tool-selection'
/** The official todo row exactly as a Host-approved source row names it. */
const POOL_ROW = { id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } }

/** The unified selection one Host resolution of the narrow submission carries:
 * the read's frozen selection envelope, and the flattened grant array the
 * submission's durable outcome answers with. */
interface SavedFacts {
  readonly version: number
  readonly grants: readonly { readonly grantRef: string; readonly name: string; readonly declarationDigest?: string }[]
}

/** One flattened grant in a submission's durable outcome. */
interface OutcomeGrant {
  readonly grantRef: string
  readonly name: string
}

/** The Host's own tool surface speaking as the owning Human, exactly as the
 * Client's narrow submission rides the Remote: every call dispatches through
 * the carrier-independent Gateway seam carrying the authenticated-browser
 * owner peer, so the Service view each method runs on binds the same
 * invocation principal the real HTTP Remote carries. */
function ownerTeam(): {
  memberToolOptions(request: { memberId: string }): Promise<{
    saved: SavedFacts
    application: { kind: string }
    options: readonly { kind: string; name: string; token?: string }[]
  }>
  submitMemberToolSelection(request: {
    requestId: string; memberId: string; expectedSelectionVersion: number; intent: unknown
  }): Promise<{ kind: string; saved?: readonly OutcomeGrant[]; selectionVersion?: number }>
} {
  const ctx = scaffold!.ctx as unknown as {
    typertGateway: {
      invoke(request: {
        readonly namespace: string; readonly method: string
        readonly args: Readonly<Record<string, unknown>>; readonly peer: unknown
      }): Promise<unknown>
    }
    connection: { browserPeer: unknown }
  }
  const peer = ctx.connection.browserPeer
  return {
    memberToolOptions: async request => await ctx.typertGateway.invoke({
      peer, namespace: 'agentTeam', method: 'memberToolOptions', args: { request },
    }) as {
      saved: SavedFacts
      application: { kind: string }
      options: readonly { kind: string; name: string; token?: string }[]
    },
    submitMemberToolSelection: async request => await ctx.typertGateway.invoke({
      peer, namespace: 'agentTeam', method: 'submitMemberToolSelection', args: { request },
    }) as { kind: string; saved?: readonly OutcomeGrant[]; selectionVersion?: number },
  }
}

it('separates the same-name saved-unavailable row from the current selectable row and re-grants by real pointer', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({ harnessHome: HOME, profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] } })
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'parity-workspace')
  await page.getByRole('button', { name: '团队', exact: true }).click()

  // The Member the dialog edits: created through the real UI so the roster the
  // Client sees is the one the Host ledger carries.
  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('parity')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill('parity')
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText('parity', { exact: true }).waitFor({ timeout: 20_000 })
  const workspaceId = scaffold.ctx.workspaceRegistry.list()[0]!.id
  const member = scaffold.ctx.agentTeam.members({ workspaceId })
    .find((entry: { member: { handle: string } }) => entry.member.handle === 'parity')
  expect(member).toBeDefined()
  const memberId = String((member as { member: { memberId: string } }).member.memberId)

  // The real trigger surface: the Host-owned pool publishes the first
  // generation, exactly as a Host-approved source change would.
  const pool = (scaffold.ctx.agentTeam as unknown as { toolSourcePool: { prepare: (rows: readonly unknown[]) => Promise<unknown>; publish: (prepared: unknown) => Promise<void> } }).toolSourcePool
  await pool.publish(await pool.prepare([POOL_ROW]))

  // Generation 1's grant lands through the Host's own narrow submission — the
  // same replace intent the dialog builds: every saved grant retained by its
  // own grantRef, the current object granted with the read's token.
  const team = ownerTeam()
  const first = await team.memberToolOptions({ memberId })
  const offered = first.options.find(option => option.kind === 'selectable' && option.name === 'todo_write')
  expect(offered, 'generation 1 offers the todo row').toBeDefined()
  const submission = await team.submitMemberToolSelection({
    requestId: 'p1a-v1-grant', memberId, expectedSelectionVersion: first.saved.version,
    intent: {
      kind: 'replace',
      selected: [
        ...first.saved.grants.map(grant => ({ kind: 'retain', grantRef: grant.grantRef })),
        { kind: 'grant', token: offered!.token },
      ],
    },
  })
  expect(submission.kind).toBe('accepted')
  const savedGrants = submission.saved as readonly OutcomeGrant[]
  const oldGrantRef = savedGrants.find(grant => grant.name === 'todo_write')!.grantRef
  expect(oldGrantRef).toBeTruthy()
  const savedVersion = submission.selectionVersion as number
  expect(savedVersion).toBeGreaterThan(0)

  // The dialog reads the linked row: generation 1 still serves, so the saved
  // grant stands as the selectable row's own held link.
  const editor = await openEditor()
  await rowCheckbox(editor, 'todo_write').waitFor({ timeout: 20_000 })
  await expect.poll(async () => rowCheckbox(editor, 'todo_write').isChecked()).toBe(true)

  // The read the grant was made from, taken through the same owner seam: its
  // digest is the baseline generation 2 must really move.
  const beforeRead = await team.memberToolOptions({ memberId })

  // Generation 2 retires generation 1: the same row publishes with its
  // parallel policy flipped, so the todo tool's description — and with it the
  // real declaration digest — changes while the name and source stay put. The
  // Host reads both sides of the publish through the same owner seam: the
  // digests must really differ, and the next catalog must carry the
  // saved-unavailable row and the unlinked current selectable together.
  const generation2 = { ...POOL_ROW, config: { allowParallelInProgress: true } }
  const beforeDigest = beforeRead.saved.grants.find(grant => grant.name === 'todo_write')?.declarationDigest
  expect(beforeDigest).toBeTruthy()
  await pool.publish(await pool.prepare([generation2]))
  const afterPublish = await team.memberToolOptions({ memberId })
  const currentOption = afterPublish.options.find(option => option.kind === 'selectable' && option.name === 'todo_write')
  expect(currentOption, 'generation 2 offers the current todo row').toBeDefined()
  expect((currentOption as { declarationDigest?: string }).declarationDigest, 'generation 2 really changed the declaration digest')
    .not.toBe(beforeDigest)
  const unavailableOption = afterPublish.options.find(option =>
    option.kind === 'saved-unavailable' && option.name === 'todo_write')
  expect(unavailableOption, 'the retired saved grant projects as its own row').toBeDefined()
  expect((unavailableOption as { reason?: string }).reason).toBe('confirmation-required')
  expect((unavailableOption as { grantRef?: string }).grantRef).toBe(oldGrantRef)
  expect(currentOption!.token, 'the current row stands unlinked').not.toBe(undefined)
  expect((currentOption as { savedGrantRef?: string }).savedGrantRef).toBeUndefined()
  const unavailable = catalogRow(editor, 'saved-unavailable', 'todo_write')
  const current = catalogRow(editor, 'selectable', 'todo_write')
  await unavailable.waitFor({ timeout: 20_000 })
  await current.waitFor()
  await expect.poll(async () => (await unavailable.textContent()) ?? '').toContain('需重新确认')
  await expect.poll(async () => current.getByRole('checkbox').isChecked()).toBe(false)
  await expect.poll(async () => unavailable.getByRole('checkbox').isChecked()).toBe(true)
  await settleLayout(page)
  await page.screenshot({ path: join(SHOTS, 'p1a-two-rows-desktop.png'), fullPage: true })

  // The real pointer re-selects the current object: the initial states stand
  // independent, and this click is an explicit displacement of the same-named
  // kept intent — the old row unchecks in the same draft, so one submission
  // cannot carry a double same-name authority.
  await current.getByRole('checkbox').check()
  await expect.poll(async () => current.getByRole('checkbox').isChecked()).toBe(true)
  await expect.poll(async () => unavailable.getByRole('checkbox').isChecked()).toBe(false)
  await settleLayout(page)
  await page.screenshot({ path: join(SHOTS, 'p1a-reselected-desktop.png'), fullPage: true })
  await editor.getByRole('button', { name: '保存', exact: true }).click()
  await expect.poll(async () => (await toolRegion(editor).textContent()) ?? '').toContain('工具选择已保存')

  // Reopen forces the Host's own re-read: the saved-unavailable row is gone
  // (the new grant links the current row) and only the current checkbox stands.
  await editor.getByRole('button', { name: '取消', exact: true }).click()
  await expect.poll(() => page.getByRole('dialog', { name: '编辑 Agent' }).count()).toBe(0)
  const reopened = await openEditor()
  await rowCheckbox(reopened, 'todo_write').waitFor({ timeout: 20_000 })
  await expect.poll(async () => catalogRow(reopened, 'saved-unavailable', 'todo_write').count()).toBe(0)
  await expect.poll(async () => rowCheckbox(reopened, 'todo_write').isChecked()).toBe(true)
  await settleLayout(page)
  await page.screenshot({ path: join(SHOTS, 'p1a-reopened-desktop.png'), fullPage: true })
  const after = await team.memberToolOptions({ memberId })
  const todoGrants = after.saved.grants.filter(grant => grant.name === 'todo_write')
  expect(todoGrants).toHaveLength(1)
  expect(todoGrants[0]!.grantRef).not.toBe(oldGrantRef)
  expect(after.saved.grants.map(grant => grant.grantRef)).not.toContain(oldGrantRef)
  await reopened.getByRole('button', { name: '关闭', exact: true }).click()

  expect(consoleWatch).toEqual({ warnings: [], pageErrors: [] })
}, 240_000)

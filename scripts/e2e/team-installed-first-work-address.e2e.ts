/**
 * #123 A3: in the installed bundle, a joined address that never started comes
 * up on a collaboration signal of its own — and nobody pushes a turn into it.
 *
 * The Member is created through the shipped dialog and joined to the second
 * Workspace through the shipped import entry. Nothing opens its Session and
 * nothing presses Start: the mention posted in the second Workspace's own
 * composer is the only thing that reaches it, and the origin address must run
 * nothing for it.
 */
import { afterEach, expect, it } from 'vitest'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import {
  CHROME, HOME, STAGED_BUNDLE, TEAM_ROOT,
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold,
} from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
  await closeScenario()
})

// The shared overlay already points the composition's default model at this
// route; reusing it keeps one configuration for both address lanes.
const PROVIDER = 'n10-second-address-deterministic'
const MODEL = 'n10-second-address-deterministic-model'
const MODEL_OVERLAY = join(TEAM_ROOT, 'scripts/e2e/second-address-model.overlay.yml')
const ORIGIN_NAME = 'first-work'
const BETA_NAME = 'first-work-beta'
const HANDLE = 'first-work-reader'
const TOKEN = 'FIRST_WORK_BETA_TOKEN'

class DeterministicAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'first work deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'first work deterministic model' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(_options)
    const body = 'acknowledged'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: body }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: body } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface BindingRow { readonly currentSessionId: string; readonly state: string }
interface LedgerFace { executionBindingOf(memberId: string, workspaceId: string): BindingRow | undefined }
interface MemberEntry {
  readonly member: { readonly memberId: string; readonly handle: string }
  readonly execution?: { readonly started?: boolean; readonly availability?: string; readonly diagnostic?: unknown }
}
interface SessionLog { readonly id: string; ownEvents(): readonly { readonly type: string }[] }
interface HostAgent { readonly session: SessionLog; readonly status?: string; whenIdle(): Promise<void> }

async function waitFor(what: string, holds: () => boolean, deadlineMs = 60_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

it('starts the joined address from its own collaboration signal, not from a pushed turn', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  const adapter = new DeterministicAdapter()
  scaffold.ctx.llm.registerAdapter([PROVIDER], adapter)
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page: Page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })

  const posts: string[] = []
  page.on('request', request => {
    if (request.url().endsWith('/agentTeam/postMainMessage')) posts.push(request.postData() ?? '')
  })

  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, ORIGIN_NAME)
  const origin = scaffold.ctx.workspaceRegistry.list()[0]!
  await page.getByRole('button', { name: '团队', exact: true }).click()

  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('origin work')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await addDialog.getByLabel('名称').fill(HANDLE)
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()

  const team = scaffold.ctx.agentTeam
  const ledger = (team as unknown as { ledger: LedgerFace }).ledger
  const roster = (): MemberEntry | undefined =>
    team.members({ workspaceId: origin.id }).find((entry: { member: { handle: string } }) => entry.member.handle === HANDLE) as never
  await waitFor('the roster to carry the created Member', () => roster() !== undefined)
  const memberId = roster()!.member.memberId
  const statusAt = (workspaceId: string): MemberEntry | undefined =>
    team.membersForClient({ workspaceId } as never).find(entry => entry.member.memberId === memberId) as never
  await waitFor('the origin address to go live', () => ledger.executionBindingOf(memberId, String(origin.id))?.state === 'active')
  const originBinding = structuredClone(ledger.executionBindingOf(memberId, String(origin.id)))
  const originAgent = (scaffold.ctx.agents.list() as unknown as HostAgent[])
    .find(agent => String(agent.session.id) === String(originBinding!.currentSessionId))

  // The second Workspace is registered through the registry: this bundle has no
  // Workspace-creation entry, and the step under test is the Member's join.
  const betaDir = join(scaffold.workspaceCwd, BETA_NAME)
  await mkdir(betaDir, { recursive: true })
  const beta = await scaffold.ctx.workspaceRegistry.create(betaDir, BETA_NAME)
  const betaId = String(beta.id)

  await page.getByRole('button', { name: `工作区，${ORIGIN_NAME}`, exact: true }).click()
  const betaItem = page.getByRole('menuitem', { name: BETA_NAME, exact: true })
  await betaItem.waitFor({ timeout: 20_000 })
  await betaItem.click()
  await page.getByRole('button', { name: `工作区，${BETA_NAME}`, exact: true }).waitFor({ timeout: 20_000 })

  // The wrapper keeps the method's own receiver (`bind(betaEntry)`), so this one
  // swap changes nothing but the count; a wrapper that rebinds to another object
  // is a different, load-bearing change.
  const attachCalls: string[] = []
  const betaEntry = scaffold.ctx.workspaceRegistry.get(beta.id)!
  const originalAttach = betaEntry.attachSession.bind(betaEntry)
  betaEntry.attachSession = async (sessionId: never) => {
    attachCalls.push(String(sessionId))
    return originalAttach(sessionId)
  }

  await page.getByRole('button', { name: '添加 Agent' }).click()
  const betaAddDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await betaAddDialog.getByRole('button', { name: '从其他 Workspace 引入' }).click()
  await betaAddDialog.getByRole('button', { name: '引入', exact: true }).click()
  await waitFor('the join to record participation', () => ledger.executionBindingOf(memberId, betaId) === undefined
    && (team.members({ workspaceId: beta.id }).some((entry: { member: { handle: string } }) => entry.member.handle === HANDLE)), 30_000)
  await new Promise(resolve => setTimeout(resolve, 2_000))

  // B1: the join alone leaves the address asleep, with no Binding and no attach.
  expect(statusAt(betaId)?.execution?.availability, 'the joined address has not started').toBe('not-started')
  expect(statusAt(betaId)?.execution?.started, 'and holds no Session of its own').toBe(false)
  expect(ledger.executionBindingOf(memberId, betaId), 'and no Binding').toBeUndefined()
  expect(attachCalls, 'and nothing attached for the join').toEqual([])

  // The Project is made through the Host because the roster disables a Member
  // whose address has not started, so the dialog cannot add one; the signal
  // itself is posted through the interface below.
  const betaProject = await team.createProject({
    requestId: 'first-work-beta-project' as never, workspaceId: beta.id as never,
    name: 'beta work', description: '', memberIds: [memberId] as never,
  })
  const projectRow = page.getByRole('button', { name: '# beta work', exact: true })
  const openProject = async (): Promise<void> => {
    if (await projectRow.count() === 0) await page.reload()
    await page.getByRole('button', { name: `工作区，${BETA_NAME}`, exact: true }).click()
    await page.getByRole('menuitem', { name: BETA_NAME, exact: true }).click().catch(() => undefined)
    await projectRow.waitFor({ timeout: 20_000 })
    await projectRow.click()
  }
  await openProject()

  // The join's own participation notice runs the origin address, so the baseline
  // is taken after that turn ends. A missing origin Agent is this cell's control
  // failing, and two equal samples are the fact that the count settled.
  expect(originAgent, 'the origin address holds a live Agent — the control this cell compares against').toBeDefined()
  await originAgent!.whenIdle()
  const originAsks = (): number => adapter.requests
    .filter(request => String((request as { sessionId?: string }).sessionId) === String(originBinding!.currentSessionId)).length
  let originAskedBefore = -1
  for (let round = 0; round < 60; round += 1) {
    const sampled = originAsks()
    if (sampled === originAskedBefore && originAgent!.status === 'idle') break
    originAskedBefore = sampled
    await new Promise(resolve => setTimeout(resolve, 250))
  }

  // The premise this cell rests on: nothing has started the address yet, so the
  // attaches that follow belong to the signal alone.
  expect(ledger.executionBindingOf(memberId, betaId), 'the address still holds no Binding just before the signal').toBeUndefined()
  const attachBefore = attachCalls.length

  const composer = page.getByRole('textbox', { name: '消息内容' })
  await composer.waitFor({ timeout: 20_000 })
  await composer.fill(`@${HANDLE} ${TOKEN}`)
  await composer.press('Enter')
  // The composer can also post the Project's own opening traffic, so the fact
  // this cell reads is the one carrying its token, never whichever came first.
  const isTheMention = (body: string): boolean => body.includes(TOKEN) && body.includes(betaId)
  await waitFor('the interface to post the mention', () => posts.some(isTheMention), 30_000)
  expect(posts.some(isTheMention), 'the mention names the second Workspace').toBe(true)

  await waitFor('the address to come up on that signal', () => statusAt(betaId)?.execution?.availability === 'active', 60_000)
  const betaBinding = ledger.executionBindingOf(memberId, betaId)
  expect(betaBinding?.state, 'the address holds its own Binding').toBe('active')
  expect(attachCalls.length - attachBefore, 'one attach, from the signal alone').toBe(1)
  expect(String(betaBinding!.currentSessionId), 'and it is not the origin Session').not.toBe(String(originBinding!.currentSessionId))

  const betaAgent = (scaffold.ctx.agents.list() as unknown as HostAgent[])
    .find(agent => String(agent.session.id) === String(betaBinding!.currentSessionId))
  expect(betaAgent, 'the address has a Host Agent behind that Session').toBeDefined()
  await waitFor('the address to answer the fact', () =>
    betaAgent!.session.ownEvents().some(event => event.type === 'assistant/message'), 60_000)
  await betaAgent!.whenIdle()
  const asked = adapter.requests.filter(request => String((request as { sessionId?: string }).sessionId)
    === String(betaBinding!.currentSessionId))
  expect(asked.length, 'and asked the model on its own route').toBeGreaterThan(0)
  expect(JSON.stringify(asked.map(request => request.messages)), 'carrying the fact that summoned it').toContain(TOKEN)

  const originAsked = adapter.requests.filter(request => String((request as { sessionId?: string }).sessionId)
    === String(originBinding!.currentSessionId)).length
  expect(originAsked, 'the origin address ran nothing for the beta fact').toBe(originAskedBefore)
  expect(ledger.executionBindingOf(memberId, String(origin.id)),
    'and its Binding is field-for-field the one it held before').toEqual(originBinding)
  expect(betaProject.project.projectRef).toBeDefined()
})

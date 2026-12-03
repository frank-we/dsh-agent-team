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

const PROVIDER = 'n10-second-address-deterministic'
const MODEL = 'n10-second-address-deterministic-model'
const MODEL_OVERLAY = join(TEAM_ROOT, 'scripts/e2e/second-address-model.overlay.yml')
const ORIGIN_NAME = 'second-address'
const BETA_NAME = 'second-address-beta'
const HANDLE = 'second-address'

class DeterministicAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'second address deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'second address deterministic model' }])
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

interface BindingRow { readonly currentSessionId: string; readonly generation: number; readonly state: string }
interface LedgerFace {
  executionBindingOf(memberId: string, workspaceId: string): BindingRow | undefined
}

interface MemberEntry {
  readonly member: { readonly memberId: string; readonly handle: string }
  readonly sessions?: readonly { readonly workspaceId: string; readonly sessionId: string }[]
  readonly execution?: { readonly started?: boolean; readonly availability?: string; readonly presence?: string; readonly diagnostic?: unknown }
}

interface SessionLog {
  readonly id: string
  ownEvents(): readonly { readonly type: string; readonly data?: unknown }[]
}

interface HostAgent {
  readonly session: SessionLog
  whenIdle(): Promise<void>
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * The green account for #299: the interface now offers an address-scoped start
 * for a row that never ran here, and clicking it boots that address. ① joins
 * through the interface, then asserts the pre-click premise — the address is
 * still not-started with no Binding — so "clicked and became active" cannot be
 * silently replaced by "join booted it". ② clicks the start entry by its
 * accessible name and reads both rows; ③ drives one turn on that address with
 * the origin counter as the control. The historical red (the join-only grid,
 * blob e163eb4c) stays untouched: it documents the gap, this file documents the
 * repair. If ② refuses with a visible diagnostic (a Binding but not active),
 * that is layer B surfacing for the first time and is reported, not fixed here.
 */
it('starts the second Workspace address from its own entry and runs a turn on it', async () => {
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

  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, ORIGIN_NAME)
  // The scaffold boots an empty registry (it removes the auto-created default),
  // so the Workspace the fresh connection just opened is the only entry.
  const origin = scaffold.ctx.workspaceRegistry.list()[0]!
  await page.getByRole('button', { name: '团队', exact: true }).click()

  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('second address start')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill(HANDLE)
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()

  const team = scaffold.ctx.agentTeam
  const ledger = (team as unknown as { ledger: LedgerFace }).ledger
  const roster = (): MemberEntry | undefined =>
    team.members({ workspaceId: origin.id }).find((entry: { member: { handle: string } }) => entry.member.handle === HANDLE) as never
  await waitFor('the Members roster to carry the created Member', () => roster() !== undefined)
  const memberId = roster()!.member.memberId
  const statusAt = (workspaceId: unknown): MemberEntry | undefined =>
    team.membersForClient({ workspaceId } as never).find(entry => entry.member.memberId === memberId) as never
  await waitFor('the origin address to go live', () => ledger.executionBindingOf(memberId, String(origin.id))?.state === 'active')
  const originStatus = statusAt(origin.id)
  expect(originStatus?.execution?.availability, 'the origin address is the green control').toBe('active')
  const originBinding = ledger.executionBindingOf(memberId, String(origin.id))
  expect(originBinding?.state, 'and it holds an active Binding of its own').toBe('active')

  // The second Workspace is registered through the registry, because this
  // bundle has no Workspace-creation entry in the interface; the step under
  // test is the Member join, and that step runs through the interface alone.
  const betaDir = join(scaffold.workspaceCwd, BETA_NAME)
  await mkdir(betaDir, { recursive: true })
  const beta = await scaffold.ctx.workspaceRegistry.create(betaDir, BETA_NAME)

  const originTrigger = page.getByRole('button', { name: `工作区，${ORIGIN_NAME}`, exact: true })
  await originTrigger.waitFor({ timeout: 20_000 })
  await originTrigger.click()
  const betaItem = page.getByRole('menuitem', { name: BETA_NAME, exact: true })
  await betaItem.waitFor({ timeout: 20_000 })
  await betaItem.click()
  await page.getByRole('button', { name: `工作区，${BETA_NAME}`, exact: true }).waitFor({ timeout: 20_000 })

  await page.getByRole('button', { name: '添加 Agent' }).click()
  const betaAddDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await betaAddDialog.getByRole('button', { name: '从其他 Workspace 引入' }).click()
  const importRow = betaAddDialog.getByRole('button', { name: '引入', exact: true })
  await importRow.waitFor({ timeout: 20_000 })
  await importRow.click()
  await waitFor('the second address to list the joined Member', () => statusAt(beta.id) !== undefined, 30_000)

  // ②'s premise, asserted before the entry is clicked: the join is a pure
  // ledger relation, so the row must still be not-started with no Binding. If
  // anything booted it on its own, "clicked and became active" would have no
  // teeth.
  await new Promise(resolve => setTimeout(resolve, 3_000))
  const beforeClick = statusAt(beta.id)
  expect(beforeClick?.execution?.availability, '② premise: the joined address is still not-started').toBe('not-started')
  // The interface gates the start entry on this presence, so a wrong shape here would show up later as a menu that
  // never opens; asserting it up front keeps that failure readable.
  expect(beforeClick?.execution?.presence, '② premise: and unavailable — the half that tells A1 from an errored A2').toBe('unavailable')
  expect(ledger.executionBindingOf(memberId, String(beta.id)), '② premise: and no Binding exists yet').toBeUndefined()

  // ①/③ of the entry itself: the row renders the menu, and the start word is
  // the address's own, not the operator's "restart". The menu button is
  // revealed on row hover (visibility, not opacity), so the hover is part of the
  // gesture, not a convenience.
  const betaRow = page.locator('[data-agent-row]').filter({ hasText: HANDLE }).first()
  await betaRow.waitFor({ timeout: 20_000 })
  await betaRow.hover()
  await page.getByRole('button', { name: `${HANDLE} 的操作` }).click()
  const startEntry = page.getByRole('menuitem', { name: '在此 Workspace 启动', exact: true })
  await startEntry.waitFor({ timeout: 20_000 })
  expect(await page.getByRole('menuitem', { name: '重启', exact: true }).count(), 'the operator word is not on this row').toBe(0)
  await startEntry.click()

  // The Binding is committed before the activation runs, so "the Binding is active" is not a settle point: it is
  // already true at the click. Read the address once right after the click (mid-flight), then wait for it to reach a
  // terminal shape and read again — the assertion below stands on the second read, never on the first.
  await waitFor('the started address to open its Binding', () => ledger.executionBindingOf(memberId, String(beta.id))?.state === 'active', 60_000)
  const midFlight = statusAt(beta.id)?.execution?.availability
  const settled = await waitFor('the started address to settle', () => {
    const view = statusAt(beta.id)?.execution
    return view?.availability === 'active' || view?.diagnostic !== undefined
  }, 60_000).then(() => true, () => false)
  const betaStatus = statusAt(beta.id)
  const betaBinding = ledger.executionBindingOf(memberId, String(beta.id))
  const originAfter = statusAt(origin.id)
  const originBindingAfter = ledger.executionBindingOf(memberId, String(origin.id))
  const diagnostic = (betaStatus?.execution?.diagnostic as { class?: string; detail?: string } | undefined)
  console.log(`SECOND_ADDRESS_START clicked=${HANDLE} settled=${String(settled)} midFlight=${String(midFlight)}`
    + ` betaAvailability=${String(betaStatus?.execution?.availability)}`
    + ` betaPresence=${String(betaStatus?.execution?.presence)}`
    + ` betaStarted=${String(betaStatus?.execution?.started)}`
    + ` betaExecution=${JSON.stringify(betaStatus?.execution)}`
    + ` betaSessions=${JSON.stringify(betaStatus?.sessions)}`
    + ` hostAgentForBinding=${String((scaffold.ctx.agents.list() as unknown as HostAgent[]).some(agent => String(agent.session.id) === String(betaBinding?.currentSessionId)))}`
    + ` betaDiagnosticClass=${String(diagnostic?.class)} betaDiagnosticDetail=${String(diagnostic?.detail)}`
    + ` betaBinding=${JSON.stringify(betaBinding)}`
    + ` originAvailability=${String(originAfter?.execution?.availability)}`
    + ` originDiagnostic=${JSON.stringify(originAfter?.execution?.diagnostic)}`
    + ` originBinding=${JSON.stringify(originBindingAfter)}`)

  // ② after the click: this address is active under its own Binding, and the
  // origin is field-for-field the one it held before.
  expect(betaBinding?.state, '② red at layer C: a Binding exists but that address is not active (see diagnostic above)').toBe('active')
  expect(betaStatus?.execution?.started, '② and that address reports a started execution of its own').toBe(true)
  expect(betaStatus?.execution?.availability, '② and that address is active').toBe('active')
  expect(betaBinding?.currentSessionId, '② a Session of its own, not the origin one').not.toBe(originBinding!.currentSessionId)
  expect(originAfter?.execution?.availability, '② the origin address is still live after the start').toBe('active')
  expect(originBindingAfter, '② and its Binding is field-for-field the one it held before').toEqual(originBinding)

  // ③ is a second column: it enters only when ② is green, and its green adds
  // "usable" without back-proving ②. Both addresses are read with the same
  // counter function; the origin one is the control.
  const betaSessionId = betaStatus?.sessions?.find(session => String(session.workspaceId) === String(beta.id))?.sessionId
  const agents = (): HostAgent[] => scaffold!.ctx.agents.list() as unknown as HostAgent[]
  const turnsOf = (agent: HostAgent): number => agent.session.ownEvents().filter(event => event.type === 'assistant/message').length
  const betaAgent = agents().find(agent => String(agent.session.id) === String(betaSessionId))
  expect(betaAgent, '③ the live address has a Host Agent behind its Session').toBeDefined()
  const originAgent = agents().find(agent => String(agent.session.id) === String(originBinding!.currentSessionId))
  const requestsBefore = adapter.requests.length
  const betaTurnsBefore = turnsOf(betaAgent!)
  const originTurnsBefore = originAgent === undefined ? 0 : turnsOf(originAgent)

  await betaRow.hover()
  await page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).click()
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  await composer.waitFor({ timeout: 30_000 })
  await composer.fill('a turn on the second address')
  await composer.press('Enter')
  await waitFor('the turn to reach the deterministic adapter', () => adapter.requests.length > requestsBefore, 60_000)
  await betaAgent!.whenIdle()
  expect(turnsOf(betaAgent!), '③ the second address Session logged its own assistant turn').toBe(betaTurnsBefore + 1)
  expect(adapter.requests.length, '③ and that turn asked the model once').toBe(requestsBefore + 1)
  expect(JSON.stringify(betaAgent!.session.ownEvents()), '③ and the answer landed on that address').toContain('acknowledged')
  expect(originAgent === undefined ? 0 : turnsOf(originAgent),
    '③ while the origin counter — the same assistant/message read on its own handle — stays put').toBe(originTurnsBefore)
}, 300_000)

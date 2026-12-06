import { afterEach, expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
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
let gated: DeterministicAdapter | undefined

afterEach(async () => {
  // A scenario that ended mid-hold must not leave the parked turn pinning disposal.
  gated?.release(); gated = undefined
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
const A_INPUT = 'HISTORY_A_INPUT'
const B_INPUT = 'HISTORY_B_INPUT'
const A_REPLY = 'acknowledged HISTORY_A_REPLY'
const B_REPLY = 'acknowledged HISTORY_B_REPLY'
const A_RULE = 'ENGINEERING_A_128'
const B_RULE = 'ENGINEERING_B_128'
const A_ENTRY = 'work-entry-a.md'
const B_ENTRY = 'work-entry-b.md'
const A_BODY = 'WORK_MATERIAL_A_128'
const B_BODY = 'WORK_MATERIAL_B_128'
const HELD_INPUT = 'OVERLAP_BETA_INPUT'
const HELD_REPLY = 'acknowledged OVERLAP_BETA_REPLY'
const CROSS_INPUT = 'OVERLAP_ORIGIN_INPUT'
const CROSS_REPLY = 'acknowledged OVERLAP_ORIGIN_REPLY'
const REVERSE_HELD_INPUT = 'OVERLAP_REVERSE_ORIGIN_INPUT'
const REVERSE_HELD_REPLY = 'acknowledged OVERLAP_REVERSE_ORIGIN_REPLY'
const REVERSE_CROSS_INPUT = 'OVERLAP_REVERSE_BETA_INPUT'
const REVERSE_CROSS_REPLY = 'acknowledged OVERLAP_REVERSE_BETA_REPLY'
const STORY12_B_FAIL_INPUT = 'STORY12_B_FAIL_INPUT'
const STORY12_FAILURE_DETAIL = 'STORY12_B_REAL_ADAPTER_FAILURE'
const STORY12_A_INPUT = 'STORY12_A_INPUT'
const STORY12_A_REPLY = 'acknowledged STORY12_A_REPLY'

async function prepareWorkspace(path: string, rule: string, entry: string, body: string): Promise<void> {
  await mkdir(join(path, '.git'), { recursive: true })
  await writeFile(join(path, 'AGENTS.md'), `# Workspace engineering\n${rule}\nWork material entry: ./${entry}\n`)
  await writeFile(join(path, entry), body)
}

class DeterministicAdapter extends LlmAdapter {
  failureInjected = false
  readonly requests: GenerateOptions[] = []
  heldSessionId: string | undefined
  heldStarted = Promise.withResolvers<void>()
  releaseHeld = Promise.withResolvers<void>()
  released = false
  heldIndex: number | undefined

  arm(sessionId: string): void {
    this.heldStarted = Promise.withResolvers<void>()
    this.releaseHeld = Promise.withResolvers<void>()
    this.heldSessionId = sessionId
    this.heldIndex = undefined
    this.released = false
  }

  disarm(): void {
    this.release()
    this.heldSessionId = undefined
  }

  release(): void {
    this.released = true
    this.releaseHeld.resolve()
  }

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'second address deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'second address deterministic model' }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const asked = JSON.stringify(options.messages)
    const body = asked.includes(STORY12_A_INPUT) ? STORY12_A_REPLY
      : asked.includes(REVERSE_HELD_INPUT) ? REVERSE_HELD_REPLY
        : asked.includes(REVERSE_CROSS_INPUT) ? REVERSE_CROSS_REPLY
          : asked.includes(HELD_INPUT) ? HELD_REPLY
            : asked.includes(CROSS_INPUT) ? CROSS_REPLY
              : asked.includes(A_INPUT) ? A_REPLY : asked.includes(B_INPUT) ? B_REPLY : 'acknowledged'
    if (asked.includes(STORY12_B_FAIL_INPUT) && !this.failureInjected) {
      this.failureInjected = true
      this.requests.push(options)
      throw new Error(STORY12_FAILURE_DETAIL)
    }
    // A held request is recorded here, not through the answering path: a reply-taking turn is not held.
    if (this.heldSessionId !== undefined && String(options.sessionId) === this.heldSessionId
      && options.purpose === undefined) {
      this.heldIndex ??= this.requests.length
      this.requests.push(options)
      this.heldStarted.resolve()
      // Disposal cancels the phase signal; a gate ignoring it pins the disposer.
      const aborted = new Promise<'abort'>(resolve => {
        const signal = options.signal
        if (signal === undefined) return
        if (signal.aborted) { resolve('abort'); return }
        signal.addEventListener('abort', () => resolve('abort'), { once: true })
      })
      const outcome = await Promise.race([this.releaseHeld.promise.then(() => 'release' as const), aborted])
      if (outcome === 'abort') return
    } else {
      this.requests.push(options)
    }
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
  readonly member: { readonly memberId: string; readonly handle: string; readonly state?: string }
  readonly sessions?: readonly { readonly workspaceId: string; readonly sessionId: string }[]
  readonly execution?: { readonly started?: boolean; readonly availability?: string; readonly presence?: string; readonly diagnostic?: unknown }
}

interface ExecutionOwnerEntry {
  readonly key: { readonly memberId: string; readonly workspaceId: string }
}

interface SessionEvent {
  readonly type: string
  readonly data?: {
    readonly source?: { readonly kind?: string }
    readonly reason?: { readonly kind?: string; readonly error?: { readonly message?: string } }
    readonly content?: readonly { readonly type: string; readonly text?: string }[]
  }
}

interface SessionLog {
  readonly id: string
  readonly header: { readonly cwd: string }
  ownEvents(): readonly SessionEvent[]
}

const instructionText = (agent: HostAgent): string => agent.session.ownEvents().flatMap(event => {
  if (event.type !== 'user/message' || event.data?.source?.kind !== 'agent-instructions') return []
  return (event.data.content ?? []).flatMap(part => part.type === 'text' && part.text !== undefined ? [part.text] : [])
}).join('\n')

const participationText = (agent: HostAgent): string => agent.session.ownEvents().flatMap(event => event.type === 'user/message'
  ? (event.data?.content ?? []).flatMap(part => part.type === 'text' && part.text !== undefined
      && part.text.startsWith('Team Workspace participation') ? [part.text] : [])
  : []).join('\n')

function assertLoaded(agent: HostAgent, path: string, ownRule: string, otherRule: string, entry: string, requests: readonly GenerateOptions[]): string {
  const cwdMatch = agent.session.header.cwd === path
  expect(agent.session.header.cwd, `${ownRule} address runs in its own registered directory`).toBe(path)
  const loaded = instructionText(agent)
  expect(loaded, `${ownRule} was loaded as a sourced instruction`).toContain(ownRule)
  expect(loaded, `${ownRule} material entry is named in the instruction`).toContain(entry)
  expect(loaded, `${ownRule} did not receive the other project rule`).not.toContain(otherRule)
  expect(requests.length, `${ownRule} asked the model at least once`).toBeGreaterThan(0)
  const asked = JSON.stringify(requests.map(request => request.messages))
  expect(asked, `${ownRule} reached the model request`).toContain(ownRule)
  expect(asked, `${ownRule} entry reached the model request`).toContain(entry)
  expect(asked, `the other project rule stayed out of the ${ownRule} request`).not.toContain(otherRule)
  expect(asked, 'no material body is injected automatically').not.toContain(A_BODY)
  expect(asked, 'no material body is injected automatically').not.toContain(B_BODY)
  const participation = participationText(agent)
  expect(participation, `${ownRule} participation names its own path`).toContain(JSON.stringify(path))
  expect(participation, `${ownRule} participation names its own AGENTS path`).toContain(JSON.stringify(join(path, 'AGENTS.md')))
  return `cwdMatch=${String(cwdMatch)} loaded=${String(loaded.includes(ownRule))}`
    + ` entry=${String(asked.includes(entry))} foreignRule=${String(asked.includes(otherRule))}`
}

interface HostAgent {
  readonly session: SessionLog
  readonly status?: string
  whenIdle(): Promise<void>
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const expired = Promise.withResolvers<false>()
  const handle = setTimeout(() => expired.resolve(false), ms)
  try {
    return await Promise.race([promise.then(() => true as const), expired.promise])
  } finally {
    clearTimeout(handle)
  }
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

async function openAddressSession(page: Page, workspaceName: string, handle: string): Promise<void> {
  const trigger = page.locator('[data-team-workspace-trigger]')
  if (await trigger.count() === 0) {
    await page.getByRole('button', { name: '团队', exact: true }).first().click()
    await trigger.first().waitFor({ timeout: 20_000 })
  }
  if (await trigger.first().getAttribute('aria-label') !== `工作区，${workspaceName}`) {
    await trigger.first().click()
    const item = page.getByRole('menuitem', { name: workspaceName, exact: true })
    await item.waitFor({ timeout: 20_000 })
    await item.click()
  }
  const row = page.locator('[data-agent-row]').filter({ hasText: handle }).first()
  await row.waitFor({ timeout: 20_000 })
  await row.hover()
  await page.getByRole('button', { name: `打开 ${handle} 的会话`, exact: true }).click()
  await page.locator('[data-composer-input][contenteditable="true"]').last().waitFor({ timeout: 30_000 })
}

async function ask(page: Page, text: string): Promise<void> {
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  await composer.fill(text)
  await composer.press('Enter')
}

async function shows(page: Page, text: string, timeout = 30_000): Promise<void> {
  await page.getByText(text, { exact: true }).first().waitFor({ timeout })
}

/**
 * The green account for #299: the interface offers an address-scoped start for a
 * row that never ran, and clicking it boots that address. ① asserts the pre-click
 * premise — not-started, no Binding — so "clicked and became active" cannot be
 * replaced by "join booted it". ② clicks the start entry by name; ③ drives one
 * turn with the origin counter as the control. If ② refuses with a diagnostic
 * (a Binding but not active), that is layer B surfacing — reported, not fixed here.
 */
it('starts the second Workspace address from its own entry and runs a turn on it', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  const adapter = new DeterministicAdapter()
  gated = adapter
  scaffold.ctx.llm.registerAdapter([PROVIDER], adapter)
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page: Page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })

  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, ORIGIN_NAME)
  // The scaffold boots an empty registry (it removes the auto-created default),
  // so the Workspace the fresh connection just opened is the only entry.
  const origin = scaffold.ctx.workspaceRegistry.list()[0]!
  await prepareWorkspace(origin.path, A_RULE, A_ENTRY, A_BODY)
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
  await prepareWorkspace(betaDir, B_RULE, B_ENTRY, B_BODY)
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

  // ③ is a second column: it adds "usable" without back-proving ②; the origin counter is the control.
  const betaSessionId = betaStatus?.sessions?.find(session => String(session.workspaceId) === String(beta.id))?.sessionId
  const agents = (): HostAgent[] => scaffold!.ctx.agents.list() as unknown as HostAgent[]
  const turnsOf = (agent: HostAgent): number => agent.session.ownEvents().filter(event => event.type === 'assistant/message').length
  const turnStartsOf = (agent: HostAgent): number => agent.session.ownEvents().filter(event => event.type === 'turn/start').length
  const sessionControllers = (): number => [...scaffold!.ctx.loader.entries()]
    .filter((entry: { id: string }) => entry.id.includes('session-controller')).length
  const betaAgent = agents().find(agent => String(agent.session.id) === String(betaSessionId))
  expect(betaAgent, '③ the live address has a Host Agent behind its Session').toBeDefined()
  const originAgent = agents().find(agent => String(agent.session.id) === String(originBinding!.currentSessionId))
  const requestsBefore = adapter.requests.length
  const betaTurnsBefore = turnsOf(betaAgent!)
  const originTurnsBefore = originAgent === undefined ? 0 : turnsOf(originAgent)

  const asksAt = (sessionId: string, after: number): GenerateOptions[] => adapter.requests.slice(after)
    .filter(request => String(request.sessionId) === sessionId && request.purpose === undefined)
  const originSessionId = String(originBinding!.currentSessionId)

  // P: the premise, read before any marked turn — one Member, two Workspaces, two Sessions, two Agents, two composers.
  const memberOnes = [String(memberId), String(betaStatus?.member?.memberId), String(originAfter?.member?.memberId)]
  expect(memberOnes[1], 'P both addresses belong to the one Member').toBe(memberOnes[0])
  expect(memberOnes[2], 'P and the origin address is that same Member').toBe(memberOnes[0])
  expect(String(beta.id), 'P the two addresses are different Workspaces').not.toBe(String(origin.id))
  expect(String(betaBinding?.currentSessionId), 'P and they run different Sessions').not.toBe(originSessionId)
  expect(betaAgent, 'P each address has its own Host Agent object').not.toBe(originAgent)
  await openAddressSession(page, ORIGIN_NAME, HANDLE)
  const originComposer = await page.locator('[data-composer-input][contenteditable="true"]').last().isEditable()
  await openAddressSession(page, BETA_NAME, HANDLE)
  const betaComposerEditable = await page.locator('[data-composer-input][contenteditable="true"]').last().isEditable()
  expect(originComposer && betaComposerEditable, 'P both addresses offer an operable composer').toBe(true)

  await betaRow.hover()
  await page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).click()
  await page.locator('[data-composer-input][contenteditable="true"]').last().waitFor({ timeout: 30_000 })
  await ask(page, B_INPUT)
  await waitFor('B1 to reach the deterministic adapter', () => asksAt(String(betaSessionId), requestsBefore).length > 0, 60_000)
  await betaAgent!.whenIdle()
  expect(turnsOf(betaAgent!), '③ the second address Session logged its own assistant turn').toBe(betaTurnsBefore + 1)
  expect(adapter.requests.length, '③ and that turn asked the model once').toBe(requestsBefore + 1)
  expect(JSON.stringify(betaAgent!.session.ownEvents()), '③ and the answer landed on that address').toContain(B_REPLY)
  const b1Request = JSON.stringify(asksAt(String(betaSessionId), requestsBefore))
  const b1Count = asksAt(String(betaSessionId), requestsBefore).length
  expect(b1Request, 'B1 asked the model with the B input typed on this address').toContain(B_INPUT)
  expect(b1Request, 'B1 carried nothing typed on A').not.toContain(A_INPUT)
  expect(originAgent === undefined ? 0 : turnsOf(originAgent),
    '③ while the origin counter — the same assistant/message read on its own handle — stays put').toBe(originTurnsBefore)
  const betaLoaded = assertLoaded(betaAgent!, beta.path, B_RULE, A_RULE, B_ENTRY, asksAt(String(betaSessionId), requestsBefore))

  expect(originAgent, 'A1 needs the origin address live behind a Session of its own').toBeDefined()
  await openAddressSession(page, ORIGIN_NAME, HANDLE)
  const aBefore = adapter.requests.length
  await ask(page, A_INPUT)
  await waitFor('A1 to reach the deterministic adapter', () => asksAt(originSessionId, aBefore).length > 0, 60_000)
  await originAgent!.whenIdle()
  const aRequest = JSON.stringify(asksAt(originSessionId, aBefore))
  expect(aRequest, 'A1 asked the model with the A input typed on this address').toContain(A_INPUT)
  expect(aRequest, 'A1 carried nothing typed on B').not.toContain(B_INPUT)
  expect(aRequest, 'and nothing answered on B').not.toContain(B_REPLY)
  const originLoaded = assertLoaded(originAgent!, origin.path, A_RULE, B_RULE, A_ENTRY, asksAt(originSessionId, aBefore))
  console.log(`WORKSPACE_INSTRUCTIONS origin ${originLoaded} beta ${betaLoaded}`
    + ` originPath=${JSON.stringify(origin.path)} betaPath=${JSON.stringify(beta.path)}`)

  await openAddressSession(page, BETA_NAME, HANDLE)
  await shows(page, B_INPUT)
  await shows(page, B_REPLY)
  const priorInput = await page.getByText(B_INPUT, { exact: true }).first().elementHandle()
  const priorReply = await page.getByText(B_REPLY, { exact: true }).first().elementHandle()
  expect(priorInput, 'the original B input is rendered on return').not.toBeNull()
  expect(priorReply, 'the original B answer is rendered on return').not.toBeNull()
  const priorInOrder = await priorInput!.evaluate((input, reply) =>
    input.isConnected && reply.isConnected
      && (input.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
    priorReply!,
  )
  expect(priorInOrder, 'the original input precedes its answer on the returned page').toBe(true)
  console.log(`WORKSPACE_RETURN priorInOrder=${String(priorInOrder)} betaSession=${String(betaSessionId)}`)
  const bPageA = await page.getByText(A_INPUT, { exact: true }).count()
  const bPageAReply = await page.getByText(A_REPLY, { exact: true }).count()
  expect(bPageA, 'the B page shows nothing typed on A').toBe(0)
  expect(bPageAReply, 'and nothing answered on A').toBe(0)
  const b2Before = adapter.requests.length
  await ask(page, 'continue this Workspace conversation')
  await waitFor('B2 to reach the deterministic adapter', () => asksAt(String(betaSessionId), b2Before).length > 0, 60_000)
  await betaAgent!.whenIdle()
  const bRequest = JSON.stringify(asksAt(String(betaSessionId), b2Before))
  expect(bRequest, 'B2 asked with the transcript of this address').toContain(B_INPUT)
  expect(bRequest, 'B2 carried nothing typed on A').not.toContain(A_INPUT)
  expect(bRequest, 'and nothing answered on A').not.toContain(A_REPLY)

  await openAddressSession(page, ORIGIN_NAME, HANDLE)
  await shows(page, A_INPUT)
  await shows(page, A_REPLY)
  const aPageB = await page.getByText(B_INPUT, { exact: true }).count()
  const aPageBReply = await page.getByText(B_REPLY, { exact: true }).count()
  expect(aPageB, 'the A page shows nothing typed on B').toBe(0)
  expect(aPageBReply, 'and nothing answered on B').toBe(0)
  console.log(`HISTORY_ISOLATION bPageA=${bPageA}/${bPageAReply} aPageB=${aPageB}/${aPageBReply}`
    + ` a1Requests=${asksAt(originSessionId, aBefore).length} a1HasB=${String(aRequest.includes(B_INPUT) || aRequest.includes(B_REPLY))}`
    + ` b1Requests=${b1Count} b1HasA=${String(b1Request.includes(A_INPUT))}`
    + ` b2Requests=${asksAt(String(betaSessionId), b2Before).length} b2HasA=${String(bRequest.includes(A_INPUT) || bRequest.includes(A_REPLY))}`
    + ` aTurnsBefore=${originTurnsBefore} bTurnsBefore=${betaTurnsBefore}`
    + ` aTurns=${turnsOf(originAgent!)} bTurns=${turnsOf(betaAgent!)}`)
  const historyOf = (agent: HostAgent): string => JSON.stringify(agent.session.ownEvents()
    .filter(event => event.type === 'user/message' || event.type === 'assistant/message'))
  for (const [agent, own, other, ownReply, otherReply] of [
    [originAgent!, A_INPUT, B_INPUT, A_REPLY, B_REPLY],
    [betaAgent!, B_INPUT, A_INPUT, B_REPLY, A_REPLY],
  ] as const) {
    const history = historyOf(agent)
    expect(history, `the ${own} transcript carries its own input`).toContain(own)
    expect(history, `the ${own} transcript carries its own answer`).toContain(ownReply)
    expect(history, `the ${own} transcript carries no ${other}`).not.toContain(other)
    expect(history, `the ${own} transcript carries no ${otherReply}`).not.toContain(otherReply)
  }

  // T: the Beta turn is parked in the adapter; the origin turn must finish before that gate opens.
  expect(adapter.heldIndex, 'T no earlier turn was parked').toBeUndefined()
  adapter.heldSessionId = String(betaSessionId)
  const betaTurnsAtPark = turnsOf(betaAgent!)
  const originTurnsAtPark = turnsOf(originAgent!)
  await openAddressSession(page, BETA_NAME, HANDLE)
  await ask(page, HELD_INPUT)
  await waitFor('the Beta turn to reach the held seam', () => adapter.heldIndex !== undefined, 60_000)
  const parked = adapter.requests[adapter.heldIndex!]!
  expect(String(parked.sessionId), 'T the parked request is filed under the Beta Session').toBe(String(betaSessionId))
  expect(JSON.stringify(parked.messages), 'T and it carries the input typed on Beta').toContain(HELD_INPUT)
  expect(adapter.released, 'T the gate had not opened').toBe(false)

  await openAddressSession(page, ORIGIN_NAME, HANDLE)
  const overlapBefore = adapter.requests.length
  await ask(page, CROSS_INPUT)
  await waitFor('the second input to reach the adapter while Beta is held',
    () => adapter.requests.slice(overlapBefore).some(request => request.purpose === undefined), 60_000)
  const crossRequest = adapter.requests.slice(overlapBefore).find(request => request.purpose === undefined)!
  expect(String(crossRequest.sessionId), 'T the origin input is filed under the origin Session').toBe(originSessionId)
  const originSettled = await settlesWithin(originAgent!.whenIdle(), 30_000)
  const stillShut = adapter.released === false
  expect(stillShut, 'T the gate was still shut when the origin turn settled').toBe(true)
  expect(originSettled, 'T the origin reached idle while the Beta turn was held').toBe(true)
  expect(turnsOf(originAgent!), 'T the origin completed a turn of its own').toBe(originTurnsAtPark + 1)
  expect(turnsOf(betaAgent!), 'T while the held address completed none').toBe(betaTurnsAtPark)
  const originOverlap = historyOf(originAgent!)
  expect(originOverlap, 'T the origin answer landed on the origin Session').toContain(CROSS_REPLY)
  expect(originOverlap, 'T and the held input stayed off it').not.toContain(HELD_INPUT)

  adapter.release()
  await openAddressSession(page, BETA_NAME, HANDLE)
  const betaSettled = await settlesWithin(betaAgent!.whenIdle(), 30_000)
  expect(betaSettled, 'T the released Beta turn finished').toBe(true)
  expect(turnsOf(betaAgent!), 'T and completed a turn of its own').toBe(betaTurnsAtPark + 1)
  const betaOverlap = historyOf(betaAgent!)
  expect(betaOverlap, 'T the held answer landed on the Beta Session').toContain(HELD_REPLY)
  expect(betaOverlap, 'T and the origin input stayed off it').not.toContain(CROSS_INPUT)
  console.log(`CONCURRENT_OVERLAP forward parked=${String(adapter.heldIndex)} parkedSession=${String(parked.sessionId)}`
    + ` betaSession=${String(betaSessionId)} originSession=${originSessionId}`
    + ` shutAtOriginSettle=${String(stillShut)} originSettled=${String(originSettled)} betaSettled=${String(betaSettled)}`
    + ` originTurns=${originTurnsAtPark}->${turnsOf(originAgent!)} betaTurns=${betaTurnsAtPark}->${turnsOf(betaAgent!)}`)

  // Reverse phase: park the origin Session, then prove Beta completes before release.
  const reverseOriginTurnsAtPark = turnsOf(originAgent!)
  const reverseBetaTurnsAtPark = turnsOf(betaAgent!)
  const reverseRequestBaseline = adapter.requests.length
  adapter.arm(originSessionId)
  await openAddressSession(page, ORIGIN_NAME, HANDLE)
  await ask(page, REVERSE_HELD_INPUT)
  await waitFor('the origin reverse-phase turn to reach the held seam', () => adapter.heldIndex !== undefined, 60_000)

  const reverseHeldIndex = adapter.heldIndex!
  const reverseHeld = adapter.requests[reverseHeldIndex]!
  const reverseOriginRequests = adapter.requests.slice(reverseRequestBaseline)
    .filter(request => String(request.sessionId) === originSessionId && request.purpose === undefined)
  expect(adapter.released, 'R1 the reverse-phase origin gate is still closed').toBe(false)
  expect(reverseHeldIndex, 'R1 the held index belongs to this reverse phase').toBeGreaterThanOrEqual(reverseRequestBaseline)
  expect(reverseOriginRequests.length, 'R1 one origin ordinary request was registered in this phase').toBe(1)
  expect(String(reverseHeld.sessionId), 'R1 the held request is filed under the origin Session').toBe(originSessionId)
  expect(JSON.stringify(reverseHeld.messages), 'R1 the held request carries the reverse origin marker').toContain(REVERSE_HELD_INPUT)

  const reverseBetaRequestBaseline = adapter.requests.length
  await openAddressSession(page, BETA_NAME, HANDLE)
  await ask(page, REVERSE_CROSS_INPUT)
  await waitFor('the Beta reverse-phase turn to reach the adapter', () => adapter.requests.slice(reverseBetaRequestBaseline)
    .some(request => String(request.sessionId) === String(betaSessionId) && request.purpose === undefined), 60_000)
  const reverseBetaSettled = await settlesWithin(betaAgent!.whenIdle(), 30_000)
  const reverseBetaRequests = adapter.requests.slice(reverseBetaRequestBaseline)
    .filter(request => String(request.sessionId) === String(betaSessionId) && request.purpose === undefined)
  expect(reverseBetaRequests.length, 'R2 one Beta ordinary request reached the adapter in this phase').toBe(1)
  expect(JSON.stringify(reverseBetaRequests[0]!.messages), 'R2 the Beta request carries the reverse marker').toContain(REVERSE_CROSS_INPUT)
  expect(reverseBetaSettled, 'R2 Beta settled while the origin gate was held').toBe(true)
  expect(turnsOf(betaAgent!), 'R2 Beta completed one turn before origin release').toBe(reverseBetaTurnsAtPark + 1)
  const reverseBetaHistory = historyOf(betaAgent!)
  expect(reverseBetaHistory, 'R2 the reverse Beta answer landed on the Beta transcript').toContain(REVERSE_CROSS_REPLY)
  expect(reverseBetaHistory, 'R2 the held origin input stayed off the Beta transcript').not.toContain(REVERSE_HELD_INPUT)

  const reverseOriginIdleWhileBetaSettled = await settlesWithin(originAgent!.whenIdle(), 30_000)
  const reverseOriginHistoryWhileHeld = historyOf(originAgent!)
  expect(adapter.released, 'R3 origin gate remained closed through Beta settle').toBe(false)
  expect(reverseOriginIdleWhileBetaSettled, 'R3 origin did not settle while Beta completed').toBe(false)
  expect(turnsOf(originAgent!), 'R3 origin completed no turn while Beta settled').toBe(reverseOriginTurnsAtPark)
  expect(reverseOriginHistoryWhileHeld, 'R3 origin answer is absent before release').not.toContain(REVERSE_HELD_REPLY)
  console.log(`CONCURRENT_OVERLAP reverse-before-release heldIndex=${reverseHeldIndex}`
    + ` originSession=${originSessionId} betaSession=${String(betaSessionId)}`
    + ` originIdle=${String(reverseOriginIdleWhileBetaSettled)} betaSettled=${String(reverseBetaSettled)}`
    + ` originTurns=${reverseOriginTurnsAtPark}->${turnsOf(originAgent!)} betaTurns=${reverseBetaTurnsAtPark}->${turnsOf(betaAgent!)}`)

  adapter.release()
  const reverseOriginSettledAfterRelease = await settlesWithin(originAgent!.whenIdle(), 30_000)
  expect(reverseOriginSettledAfterRelease, 'R4 origin settled after release').toBe(true)
  expect(turnsOf(originAgent!), 'R4 origin completed its held turn after release').toBe(reverseOriginTurnsAtPark + 1)
  const reverseOriginHistory = historyOf(originAgent!)
  expect(reverseOriginHistory, 'R4 the origin answer landed on the origin transcript').toContain(REVERSE_HELD_REPLY)
  expect(reverseOriginHistory, 'R4 the Beta reverse marker stayed off origin').not.toContain(REVERSE_CROSS_INPUT)
  const reverseBetaHistoryAfterRelease = historyOf(betaAgent!)
  expect(reverseBetaHistoryAfterRelease, 'R4 the origin reverse marker stayed off Beta').not.toContain(REVERSE_HELD_INPUT)
  console.log(`CONCURRENT_OVERLAP reverse-after-release heldIndex=${reverseHeldIndex}`
    + ` originSettled=${String(reverseOriginSettledAfterRelease)}`
    + ` originTurns=${reverseOriginTurnsAtPark}->${turnsOf(originAgent!)} betaTurns=${reverseBetaTurnsAtPark}->${turnsOf(betaAgent!)}`)
  adapter.disarm()

  // Story 12: a real ordinary B turn fails in B Session, then A completes new work while B's diagnostic, Binding, and failure transcript remain.
  const story12BInput = `STORY12_B_FAIL_INPUT ${STORY12_FAILURE_DETAIL}`
  const story12AInput = STORY12_A_INPUT
  const story12BEventsBefore = betaAgent!.session.ownEvents().length
  const story12ATurnsBefore = turnsOf(originAgent!)
  const story12BBindingBefore = ledger.executionBindingOf(memberId, String(beta.id))
  const story12ABindingBefore = ledger.executionBindingOf(memberId, String(origin.id))
  expect(story12BBindingBefore?.currentSessionId, 'S12 B keeps its exact Session before failure').toBe(String(betaSessionId))
  expect(story12ABindingBefore?.currentSessionId, 'S12 A keeps its exact Session before failure').toBe(originSessionId)
  const story12Errors: { readonly agent: unknown; readonly message: string }[] = []
  const offStory12Error = scaffold.ctx.on('agent/error', ({ agent, error }) => {
    if (agent !== betaAgent) return
    story12Errors.push({ agent, message: error instanceof Error ? error.message : String(error) })
  })
  const story12RequestBaseline = adapter.requests.length
  try {
    await openAddressSession(page, BETA_NAME, HANDLE)
    await ask(page, story12BInput)
    await waitFor('S12 B failure turn to end', () => betaAgent!.session.ownEvents().slice(story12BEventsBefore)
      .some(event => event.type === 'turn/end'), 60_000)
    await betaAgent!.whenIdle()
    const story12BEvents = betaAgent!.session.ownEvents().slice(story12BEventsBefore)
    const story12BRequests = asksAt(String(betaSessionId), story12RequestBaseline)
    const story12BEnd = story12BEvents.findLast(event => event.type === 'turn/end')
    expect(story12BRequests.length, 'S12 ① exactly one ordinary B request reached the adapter').toBe(1)
    expect(String(story12BRequests[0]!.sessionId), 'S12 ① the failed request belongs to B Session').toBe(String(betaSessionId))
    expect(JSON.stringify(story12BRequests[0]!.messages), 'S12 ① the failed request carries the B input').toContain(STORY12_B_FAIL_INPUT)
    expect(story12Errors.some(error => error.message === STORY12_FAILURE_DETAIL), 'S12 ① the target B Agent emitted the real Adapter error').toBe(true)
    expect(story12BEnd?.data?.reason?.kind, 'S12 ① B turn ended with an error reason').toBe('error')
    expect(story12BEnd?.data?.reason?.error?.message, 'S12 ① B turn carries the Adapter failure detail').toBe(STORY12_FAILURE_DETAIL)
    expect(story12BEvents.filter(event => event.type === 'assistant/message'), 'S12 ① B produced no successful answer').toHaveLength(0)
    await shows(page, story12BInput)
    expect(await page.getByText(story12BInput, { exact: true }).count(), 'S12 ④ B failure input is rendered exactly once after failure').toBe(1)
    await expect.poll(() => page.locator('[data-chat-flow-kind="turn-error"]').count(), { timeout: 20_000 }).toBeGreaterThan(0)
    expect(await page.locator('[data-chat-flow-kind="turn-error"]').last().isVisible(), 'S12 ④ B failure is visible on the page').toBe(true)

    const story12BFailureStatus = statusAt(beta.id)?.execution
    expect(story12BFailureStatus?.presence, 'S12 ① B projects an error presence').toBe('error')
    expect(story12BFailureStatus?.diagnostic?.detail, 'S12 ① B projects the real Adapter diagnostic').toBe(STORY12_FAILURE_DETAIL)
    expect(story12BFailureStatus?.diagnostic?.class, 'S12 ① B diagnostic is runtime-scoped').toBe('runtime')

    const story12ARequestBaseline = adapter.requests.length
    await openAddressSession(page, ORIGIN_NAME, HANDLE)
    await ask(page, story12AInput)
    await waitFor('S12 A request to reach the adapter', () => asksAt(originSessionId, story12ARequestBaseline)
      .some(request => JSON.stringify(request.messages).includes(STORY12_A_INPUT)), 60_000)
    await originAgent!.whenIdle()
    const story12ARequests = asksAt(originSessionId, story12ARequestBaseline)
    const story12AHistory = historyOf(originAgent!)
    expect(story12ARequests.length, 'S12 ② exactly one ordinary A request reached the adapter').toBe(1)
    expect(JSON.stringify(story12ARequests[0]!.messages), 'S12 ② A request carries the A input').toContain(STORY12_A_INPUT)
    expect(String(story12ARequests[0]!.sessionId), 'S12 ② A request belongs to A Session').toBe(originSessionId)
    expect(turnsOf(originAgent!), 'S12 ② A completed one new Assistant turn').toBe(story12ATurnsBefore + 1)
    expect(story12AHistory, 'S12 ② A answer landed on A transcript').toContain(STORY12_A_REPLY)
    expect(story12AHistory, 'S12 ② A transcript excludes B failure marker').not.toContain(STORY12_B_FAIL_INPUT)
    expect(story12AHistory, 'S12 ② A transcript excludes B failure detail').not.toContain(STORY12_FAILURE_DETAIL)

    const story12BAfterAStatus = statusAt(beta.id)?.execution
    const story12BBindingAfterA = ledger.executionBindingOf(memberId, String(beta.id))
    const story12ABindingAfterA = ledger.executionBindingOf(memberId, String(origin.id))
    expect(story12BAfterAStatus?.presence, 'S12 ③ A success does not clear B error presence').toBe('error')
    expect(story12BAfterAStatus?.diagnostic?.detail, 'S12 ③ B diagnostic survives A success').toBe(STORY12_FAILURE_DETAIL)
    expect(story12BBindingAfterA, 'S12 ③ B Binding survives A success').toEqual(story12BBindingBefore)
    expect(story12ABindingAfterA, 'S12 ③ A Binding survives its own success').toEqual(story12ABindingBefore)

    await shows(page, story12AInput)
    await shows(page, STORY12_A_REPLY)
    expect(await page.getByText(STORY12_A_REPLY, { exact: true }).count(), 'S12 ④ A answer is rendered exactly once on A').toBe(1)
    expect(await page.getByText(story12BInput, { exact: true }).count(), 'S12 ④ A page does not show the B failure input').toBe(0)
    await openAddressSession(page, BETA_NAME, HANDLE)
    await shows(page, story12BInput)
    expect(await page.getByText(story12BInput, { exact: true }).count(), 'S12 ④ B failure input is rendered exactly once').toBe(1)
    await expect.poll(() => page.locator('[data-chat-flow-kind="turn-error"]').count(), { timeout: 20_000 }).toBeGreaterThan(0)
    expect(await page.locator('[data-chat-flow-kind="turn-error"]').last().isVisible(), 'S12 ④ B failure remains visible after returning to B').toBe(true)
    expect(await page.getByText(STORY12_A_REPLY, { exact: true }).count(), 'S12 ④ B page does not borrow A answer').toBe(0)
    expect(await page.getByText(story12AInput, { exact: true }).count(), 'S12 ④ B page does not borrow A input').toBe(0)
    const story12BHistory = historyOf(betaAgent!)
    expect(story12BHistory, 'S12 ③ B transcript keeps its failed input').toContain(STORY12_B_FAIL_INPUT)
    expect(story12BHistory, 'S12 ③ B transcript keeps no successful answer for the failed turn').not.toContain(STORY12_A_REPLY)
    console.log(`STORY12_ERROR_ISOLATION bRequest=${story12BRequests.length} bError=${String(story12Errors.some(error => error.message === STORY12_FAILURE_DETAIL))}`
      + ` bEnd=${String(story12BEnd?.data?.reason?.kind)} bPresence=${String(story12BAfterAStatus?.presence)}`
      + ` aRequest=${story12ARequests.length} aAnswer=${String(story12AHistory.includes(STORY12_A_REPLY))}`
      + ` bDiagnostic=${JSON.stringify(story12BAfterAStatus?.diagnostic)} bSession=${String(betaSessionId)} aSession=${originSessionId}`)
  } finally {
    offStory12Error()
  }
  adapter.disarm()

  const archiveOriginBindingBefore = ledger.executionBindingOf(memberId, String(origin.id))
  const archiveBetaBindingBefore = ledger.executionBindingOf(memberId, String(beta.id))
  const archiveOwners = (team as unknown as { executionOwners: { entries(memberId: string): readonly ExecutionOwnerEntry[] } }).executionOwners
  const archiveControllersBefore = sessionControllers()
  const archiveTurnStartsBefore = [turnStartsOf(originAgent!), turnStartsOf(betaAgent!)]
  await openAddressSession(page, BETA_NAME, HANDLE)
  expect(await page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).count(), 'S13 ① B has one open entry before archive').toBe(1)
  await openAddressSession(page, ORIGIN_NAME, HANDLE)
  expect(await page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).count(), 'S13 ① A has one open entry before archive').toBe(1)
  const originRow = page.locator('[data-agent-row]').filter({ hasText: HANDLE }).first()
  await originRow.hover()
  await page.getByRole('button', { name: `${HANDLE} 的操作`, exact: true }).click()
  await page.getByRole('menuitem', { name: '归档', exact: true }).click()
  const archiveDialog = page.getByRole('dialog', { name: `归档 Agent：${HANDLE}`, exact: true })
  await archiveDialog.waitFor()
  const archiveDialogText = await archiveDialog.textContent()
  expect(archiveDialogText, 'S13 ② dialog names the global archive action').toContain(`归档 Agent：${HANDLE}`)
  expect(archiveDialogText, 'S13 ② dialog states global archival').toContain(`将把 ${HANDLE} 从所有列表收起`)
  expect(archiveDialogText, 'S13 ② dialog names the other Workspace').toContain('同时从其他 1 个 Workspace 收起。')
  await archiveDialog.getByRole('button', { name: '归档', exact: true }).click()
  await expect.poll(() => page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).count(), { timeout: 30_000 }).toBe(0)

  const archivedOriginStatus = statusAt(origin.id)
  const archivedBetaStatus = statusAt(beta.id)
  const archivedOriginBinding = ledger.executionBindingOf(memberId, String(origin.id))
  const archivedBetaBinding = ledger.executionBindingOf(memberId, String(beta.id))
  expect(archivedOriginBinding, 'S13 ③ A Binding stays field-for-field equal after archive').toEqual(archiveOriginBindingBefore)
  expect(archivedBetaBinding, 'S13 ③ B Binding stays field-for-field equal after archive').toEqual(archiveBetaBindingBefore)
  expect(archiveOwners.entries(memberId), 'S13 ③ no execution owner remains at either address').toHaveLength(0)
  expect(archivedOriginStatus?.member.state, 'S13 ③ A Member is archived').toBe('archived')
  expect(archivedBetaStatus?.member.state, 'S13 ③ B Member is archived').toBe('archived')
  expect(archivedOriginStatus?.execution?.availability, 'S13 ③ A projects retired').toBe('retired')
  expect(archivedBetaStatus?.execution?.availability, 'S13 ③ B projects retired').toBe('retired')
  expect(archivedOriginStatus?.execution?.presence, 'S13 ③ A is unavailable').toBe('unavailable')
  expect(archivedBetaStatus?.execution?.presence, 'S13 ③ B is unavailable').toBe('unavailable')
  expect(sessionControllers(), 'S13 ⑤ ordinary Session controller count is unchanged').toBe(archiveControllersBefore)
  expect([turnStartsOf(originAgent!), turnStartsOf(betaAgent!)], 'S13 ⑤ A/B Agent turn starts are unchanged').toEqual(archiveTurnStartsBefore)

  const betaTrigger = page.getByRole('button', { name: `工作区，${ORIGIN_NAME}`, exact: true })
  await betaTrigger.click()
  await page.getByRole('menuitem', { name: BETA_NAME, exact: true }).click()
  await page.getByRole('button', { name: `工作区，${BETA_NAME}`, exact: true }).waitFor({ timeout: 20_000 })
  await expect.poll(() => page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).count(), { timeout: 30_000 }).toBe(0)
  expect(await page.locator('[data-agent-row]').filter({ hasText: HANDLE }).count(), 'S13 ④ B has no visible Member row after archive').toBe(0)
  const originTriggerAfter = page.getByRole('button', { name: `工作区，${BETA_NAME}`, exact: true })
  await originTriggerAfter.click()
  await page.getByRole('menuitem', { name: ORIGIN_NAME, exact: true }).click()
  await page.getByRole('button', { name: `工作区，${ORIGIN_NAME}`, exact: true }).waitFor({ timeout: 20_000 })
  await expect.poll(() => page.getByRole('button', { name: `打开 ${HANDLE} 的会话`, exact: true }).count(), { timeout: 30_000 }).toBe(0)
  expect(await page.locator('[data-agent-row]').filter({ hasText: HANDLE }).count(), 'S13 ④ A has no visible Member row after archive').toBe(0)
  console.log(`STORY13_GLOBAL_ARCHIVE originBinding=${JSON.stringify(archivedOriginBinding)} betaBinding=${JSON.stringify(archivedBetaBinding)}`
    + ` owners=${archiveOwners.entries(memberId).length} originAvailability=${String(archivedOriginStatus?.execution?.availability)}`
    + ` betaAvailability=${String(archivedBetaStatus?.execution?.availability)} aOpen=0 bOpen=0`)
}, 300_000)

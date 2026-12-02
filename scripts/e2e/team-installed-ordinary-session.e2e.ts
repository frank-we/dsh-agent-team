/**
 * N10 B1 delta: the ordinary Session's real request/tool evidence on the same
 * installed profile, plus the Team Member positive control on the same install
 * (the 2026-11-08 architecture ruling: a preset composition inventory is not a
 * substitute for the same ordinary Session's actual request/tool evidence).
 *
 * The scaffold ships a route-only adapter that fails loud on any stream, so
 * this lane registers its own deterministic adapter on a free provider route
 * and points the Session's selection at it. The routing landing point is the
 * only thing the fixture changes: the Host's composition inventory is asserted
 * identical before and after the registration.
 */
import { afterEach, it, expect } from 'vitest'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
import {
  CHROME, HOME, STAGED_BUNDLE, TEAM_ROOT,
  closeScenario, connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, watchConsole,
} from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'

let scaffold: WebScaffold | undefined
let browser: Browser | undefined

afterEach(async () => {
  await browser?.close(); browser = undefined
  await scaffold?.close(); scaffold = undefined
  await closeScenario()
})

interface AddressBindingRow { readonly currentSessionId: string; readonly state: string }
interface AddressLedgerFace { executionBindingOf(memberId: string, workspaceId: string): AddressBindingRow | undefined }
const addressBindingOf = (team: unknown, memberId: string, workspaceId: string): AddressBindingRow | undefined =>
  (team as { ledger: AddressLedgerFace }).ledger.executionBindingOf(memberId, workspaceId)
const addressSessionOf = (team: unknown, memberId: string, workspaceId: string): string => {
  const bound = addressBindingOf(team, memberId, workspaceId)
  if (bound === undefined) throw new Error(`Member '${memberId}' has no Binding in Workspace '${workspaceId}'`)
  return bound.currentSessionId
}
const PROVIDER = 'n10-deterministic'
const MODEL = 'n10-deterministic-model'
/** The overlay that points the default model selection at the deterministic route. */
const MODEL_OVERLAY = join(TEAM_ROOT, 'scripts/e2e/n10-deterministic-model.overlay.yml')

/** A minimal deterministic adapter: it records every request and answers from a scripted queue. */
class DeterministicAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly script: StreamChunk[][] = []

  enqueue(response: StreamChunk[]): void { this.script.push(response) }

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'N10 deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'N10 deterministic model', contextWindow: 128_000 }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    // Capacity rides resolveModel's nested context only: the Host's route
    // admission reads `context.contextWindow` and drops a top-level field.
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const next = this.script.shift()
    if (next === undefined) throw new Error('the deterministic adapter has no scripted response left')
    for (const chunk of next) yield chunk
  }
}

const toolCall = (id: string, name: string, args: object): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  { type: 'tool-call-delta', index: 0, id: id as never, name, argumentsDelta: JSON.stringify(args) },
  { type: 'block-end', index: 0, block: { type: 'tool-call', id: id as never, name, arguments: JSON.stringify(args) } },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
  { type: 'finish', reason: { kind: 'tool-calls' } },
]

const text = (body: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'text-delta', index: 0, text: body },
  { type: 'block-end', index: 0, block: { type: 'text', text: body } },
  { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } },
  { type: 'finish', reason: { kind: 'stop' } },
]

function toolNamesOf(request: GenerateOptions): string[] {
  const tools = (request as { tools?: ReadonlyArray<{ name?: string }> }).tools ?? []
  return tools.map(tool => tool.name ?? '')
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * Every durable Session JSONL of this scaffold, found by walking the scaffold's
 * own persistence root (the profile's session storage lives beside the
 * temporary home, not inside it).
 */
async function durableSessionFiles(): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = join(dir, entry.name)
      if (entry.isDirectory()) await walk(child)
      else found.push(child)
    }
  }
  await walk(scaffold!.persistenceRoot)
  return found
}

it('carries a real ordinary request and tool execution on the installed profile with no Team surface', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  const adapter = new DeterministicAdapter()

  // The fixture lands on a free route: the deterministic provider is not
  // routable before this registration, and the composition the Host reports is
  // identical before and after it — only the routing landing point changes.
  expect(scaffold.ctx.llm.listProviders().map(provider => provider.id),
    'the deterministic provider route is already taken').not.toContain(PROVIDER)
  const before = await readPluginInventory(scaffold.ctx)
  scaffold.ctx.llm.registerAdapter([PROVIDER], adapter)
  expect(scaffold.ctx.llm.listProviders().map(provider => provider.id),
    'the deterministic provider route was not registered').toContain(PROVIDER)
  const after = await readPluginInventory(scaffold.ctx)
  const shape = (snapshot: Awaited<ReturnType<typeof readPluginInventory>>): string => JSON.stringify([
    ...snapshot.entries.map(entry => [entry.entryId, entry.enabled, entry.fiberPhase]),
    ...(snapshot.agentPresets ?? []).map(group => [group.id, group.isDefault, group.rows.map(row => row.moduleName)]),
  ])
  expect(shape(after)).toBe(shape(before))

  // One explicit ordinary Session on this installed profile: the workspace's
  // own ordinary session, opened through the real Web surface. Its model
  // selection is the composition default the overlay points at the
  // deterministic route — recorded, never a selection call from the test (the
  // session's own seam refuses unidentifiable callers by design).
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  const consoleWatch = watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'n10-ordinary')
  const agent = scaffold.ctx.agents.list()[0]
  expect(agent, 'the ordinary Session has a live Agent').toBeDefined()
  const sessionId = agent!.session.id
  // The selection this installed composition declares on its own: the overlay
  // points the scaffold's default model row at the deterministic route. Read
  // from the composition, never set by a selection call from the test (the
  // session's own seam refuses unidentifiable callers by design).
  const compositionSelection = scaffold.ctx.agentDefaultModel.currentSelection()
  console.log('PROBE_ORDINARY_SELECTION', JSON.stringify(compositionSelection), 'session=', String(sessionId))
  expect(compositionSelection).toMatchObject({ provider: PROVIDER, model: MODEL })

  // The turn is a real user request through the shipped composer — the same
  // submission path a person uses, not a raw event append.
  adapter.enqueue(toolCall('n10-ordinary-call', 'bash', { command: 'echo n10-ordinary-tool' }))
  adapter.enqueue(text('the ordinary turn is done'))
  const composer = page.locator('[data-composer-input][contenteditable="true"]').last()
  await composer.waitFor()
  await composer.fill('Run the echo command and answer briefly.')
  await composer.press('Enter')
  // Wait for the request to actually reach the adapter before settling: an
  // idle poll alone can observe the pre-submission idle and prove nothing.
  await waitFor('the normal request to reach the deterministic adapter', () => adapter.requests.length >= 1)
  await agent!.whenIdle()
  expect(consoleWatch.pageErrors).toEqual([])

  // A real normal request reached the adapter: its final tools and messages
  // carry no Team tool, guidance or notice.
  expect(adapter.requests.length, 'the adapter received the normal request').toBeGreaterThanOrEqual(1)
  const request = adapter.requests[0]!
  const tools = toolNamesOf(request)
  console.log('PROBE_ORDINARY_TOOLS', JSON.stringify(tools))
  expect(tools.some(name => name.startsWith('team_')), `Team tools in an ordinary request: ${tools.join(', ')}`).toBe(false)
  expect(tools, 'the ordinary request carries ordinary tools').toContain('bash')
  const serialized = JSON.stringify(request)
  expect(serialized).not.toContain('You are an Agent Team Member')
  expect(serialized).not.toContain('Team Inbox has unread work')
  // Structural, not two known phrases: no Team package token and no Team tool
  // prefix may ride along anywhere in the final request — a generic persona
  // module carrying Team text would fail here too.
  expect(serialized).not.toContain('@contexera/dsh-agent-team')
  expect(tools.some(name => name.includes('team_')), `a Team tool token in the ordinary tools: ${tools.join(', ')}`).toBe(false)

  // The turn ran on the composition's own route, recorded durably in the
  // Session's model-selection projection — provider and model id both pinned.
  const sessionSelection = scaffold.ctx.sessionProjections.snapshot(agent!.session).values.modelSelection?.lastUsed
  console.log('PROBE_ORDINARY_SELECTION_USED', JSON.stringify(sessionSelection))
  expect(sessionSelection).toMatchObject({ provider: PROVIDER, model: MODEL })

  // The ordinary tool really executed, and the Session's own live records
  // carry it — with no Team notice ever spliced into this Session.
  const events = agent!.session.ownEvents() as unknown as ReadonlyArray<{ type: string; data?: unknown }>
  expect(events.some(event => event.type === 'tool/call'), 'the ordinary tool executed').toBe(true)
  // A Team notice is a splice whose content carries the Team notice summary —
  // the generic inbox splice itself is how an ordinary message queues, so the
  // event type alone says nothing about Team.
  const noticeSplices = events.filter(event => event.type === 'agent/inbox/spliced'
    && JSON.stringify(event.data ?? {}).includes('Team Inbox has unread work.'))
  expect(noticeSplices.length, 'a Team notice reached the ordinary Session').toBe(0)

  // The durable medium agrees: the flush is the real writer barrier, observed
  // with its live participants, and the Session's durable file exists with
  // bytes on disk. The tool record and the absence of any Team notice come
  // from the Session's own records above, which the flush persists.
  let flushParticipants = 0
  const offFlush = scaffold.ctx.on('session/flush', () => { flushParticipants += 1 })
  const flushed = await scaffold.ctx.sessions.flush(agent!.session)
  offFlush()
  expect(flushed, 'the ordinary Session flushed durably').toBe(true)
  expect(flushParticipants, 'the flush ran with real writer participants').toBeGreaterThan(0)
  const files = await durableSessionFiles()
  // The durable log is the session's compressed JSONL — not its lock file.
  const ordinaryLog = files.find(file => file.includes(String(sessionId)) && file.endsWith('.zstd'))
  expect(ordinaryLog, `the ordinary Session persisted durably: ${JSON.stringify(files)}`).toBeDefined()
  const { stat } = await import('node:fs/promises')
  const durableSize = (await stat(ordinaryLog!)).size
  expect(durableSize, 'the durable Session file carries bytes').toBeGreaterThan(0)
  console.log('PROBE_ORDINARY_DURABLE', ordinaryLog, durableSize, 'participants=', String(flushParticipants))
}, 240_000)

it('carries the Team Member identity and tools on the same installed profile', async () => {
  await installLocalBundle()
  scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  const adapter = new DeterministicAdapter()
  scaffold.ctx.llm.registerAdapter([PROVIDER], adapter)

  // The Member is created through the shipped Agent dialog — the path that
  // boots the Member's Session on this install.
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const memberPage = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  await memberPage.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(memberPage, scaffold.workspaceCwd, 'n10-member-workspace')
  await memberPage.getByRole('button', { name: '团队', exact: true }).click()
  const workspace = scaffold.ctx.workspaceRegistry.list()[0]!
  const projectDialog = memberPage.getByRole('dialog', { name: '新建项目' })
  await memberPage.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('n10 installed member')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = memberPage.getByRole('dialog', { name: '添加 Agent' })
  await memberPage.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill('n10-worker')
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  await memberPage.getByText('n10-worker', { exact: true }).waitFor({ timeout: 20_000 })

  const statuses = scaffold.ctx.agentTeam.members({ workspaceId: workspace.id })
  const member = statuses.find((status: { member: { handle: string } }) => status.member.handle === 'n10-worker')
  expect(member, 'the Members roster carries the created Member').toBeDefined()
  // The Member's Session boots a beat after its row renders: wait for the live
  // Agent instead of assuming the row implies the boot (the lifecycle lane hit
  // this same race first).
  await waitFor('the Member Session to go live', () => {
    const bound = addressBindingOf(scaffold.ctx.agentTeam, String(member!.member.memberId), String(workspace.id))
    return bound !== undefined && scaffold.ctx.agents.get(bound.currentSessionId as never) !== undefined
  })
  expect(scaffold.ctx.agents.get(addressSessionOf(scaffold.ctx.agentTeam, String(member!.member.memberId), String(workspace.id)) as never), 'the Member has a live Agent').toBeDefined()
  for (let index = 0; index < 4; index += 1) adapter.enqueue(text(`acknowledged ${index}`))

  // The mention arms the notice; the Member's Session is live, so the real
  // delivery path admits it — no raw append anywhere.
  const projects = scaffold.ctx.agentTeam.view({ workspaceId: workspace.id }).projects
  const memberProject = projects.find((project: { name: string }) => project.name === 'n10 installed member')
  expect(memberProject, 'the created project is on the board').toBeDefined()
  await scaffold.ctx.agentTeam.startThread({
    requestId: 'n10-member-thread' as never, workspaceId: workspace.id,
    projectRef: (memberProject as { projectRef: string }).projectRef, kind: 'discussion',
    body: '@n10-worker the installed-plane mention',
  })
  // The Member's Session is already live (the Agent dialog booted it): the
  // real delivery path admits the notice into it.
  const agent = scaffold.ctx.agents.get(addressSessionOf(scaffold.ctx.agentTeam, String(member!.member.memberId), String(workspace.id)) as never)
  expect(agent, 'the Member has a live Agent').toBeDefined()
  await waitFor('the notice admitted into the Member Session', () => (agent!.session.ownEvents() as unknown as ReadonlyArray<{ type: string }>)
    .some(event => event.type === 'user/message'), 90_000)
  await waitFor('the Member request to reach the deterministic adapter', () => adapter.requests.length >= 1)
  await agent!.whenIdle()
  await scaffold.ctx.sessions.flush(agent!.session)
  const memberSelection = scaffold.ctx.sessionProjections.snapshot(agent!.session).values.modelSelection?.lastUsed
  console.log('PROBE_MEMBER_SELECTION', JSON.stringify(memberSelection), 'memberSession=', String(agent!.session.id))
  expect(memberSelection).toMatchObject({ provider: PROVIDER, model: MODEL })

  // The positive control: at least one Member request carried the Team tools.
  const teamRequests = adapter.requests.filter(request => toolNamesOf(request).some(name => name.startsWith('team_')))
  console.log('PROBE_MEMBER_TOOLS', JSON.stringify(adapter.requests.map(request => toolNamesOf(request))))
  expect(teamRequests.length, 'no Member request carried the Team tools — the positive control failed').toBeGreaterThanOrEqual(1)

  // The isolated preset rows are active now that a real Member mounts them —
  // the rows the ordinary lane never composes.
  const inventory = await readPluginInventory(scaffold.ctx)
  for (const id of ['contexera-agent-team-preset-registry', 'contexera-agent-team-preset-team-member']) {
    const row = inventory.entries.find(entry => entry.entryId.includes(id))
    expect(row, `inventory row ${id}`).toBeDefined()
    expect(row!.fiberPhase, `row ${id} fiberPhase`).toBe('active')
  }
}, 240_000)

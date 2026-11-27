/**
 * M8: the installed journey for private memory. This is the one scenario that
 * proves the product wiring, not the module: nothing here imports
 * `private-memory-write-protection` or installs it by hand. The Member is
 * created through the shipped Agent dialog, its protection and its
 * `team_memory` tool come from the Host's own activation path, and every cell
 * reads the tool's answer beside the bytes on disk.
 *
 * The lane boots the installed bundle with the deterministic model overlay, so
 * a Member turn never reaches a network provider; the journey itself drives
 * `tools.execute` rather than the composer.
 */
import { afterAll, expect, it } from 'vitest'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import type { Browser, Page } from 'playwright'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import {
  BROWSER_ARTIFACTS, CHROME, HOME, STAGED_BUNDLE, TEAM_ROOT,
  connectFreshWorkspaceZh, installLocalBundle, launchWebScaffold, watchConsole,
} from './__external-agent-team-support.ts'
import type { WebScaffold } from './__external-agent-team-support.ts'
import type { Agent } from '@deepseek-ai/dsh-agent'

const SHOTS = join(BROWSER_ARTIFACTS, 'private-memory')
const PROVIDER = 'n10-deterministic'
const MODEL = 'n10-deterministic-model'
/** The overlay that points the composition's default selection at the deterministic route. */
const MODEL_OVERLAY = join(TEAM_ROOT, 'scripts/e2e/n10-deterministic-model.overlay.yml')

/** A deterministic route: it records requests and answers with plain text, never a network call. */
class ScriptedAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'M8 deterministic' } }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'M8 deterministic model', contextWindow: 128_000 }])
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'acknowledged' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'acknowledged' } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

interface Member {
  readonly memberId: string
  readonly path: string
  readonly agent: Agent
}

interface Journey {
  readonly scaffold: WebScaffold
  readonly browser: Browser
  readonly page: Page
  readonly workspaceId: string
  readonly ordinary: Agent
  readonly a: Member
  readonly b: Member
}

let journey: Journey | undefined

function live(): Journey {
  if (journey === undefined) throw new Error('the scenario has not booted')
  return journey
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 60_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

async function call(name: string, agent: Agent, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ isError?: boolean; content?: unknown }> {
  const { scaffold } = live()
  return await scaffold.ctx.tools.execute({
    agent, name, arguments: args,
    callId: ToolCallId(`m8-${name}-${Math.random().toString(36).slice(2)}`),
    signal: signal ?? new AbortController().signal,
  }) as { isError?: boolean; content?: unknown }
}

function textOf(result: { readonly content?: unknown }): string {
  return JSON.stringify(result.content)
}

/** The tool's rendered text: what the model actually reads back. */
function rendered(result: { readonly content?: unknown }): string {
  const parts = result.content as ReadonlyArray<{ readonly type?: string; readonly text?: string }> | undefined
  return (parts ?? []).map(part => part.text ?? '').join('\n')
}

async function bytes(member: Member): Promise<string> {
  return await readFile(join(member.path, 'memory.md'), 'utf8')
}

/** Create one Member through the shipped Agent dialog — the product's own creation path. */
async function addAgent(page: Page, handle: string): Promise<void> {
  await page.getByRole('button', { name: '添加 Agent' }).click()
  const dialog = page.getByRole('dialog', { name: '添加 Agent' })
  await dialog.getByLabel('名称').fill(handle)
  await dialog.getByRole('button', { name: '创建 Agent' }).click()
  await page.getByText(handle, { exact: true }).waitFor({ timeout: 30_000 })
}

async function memberOf(handle: string, scaffold = live().scaffold, workspaceId = live().workspaceId, deadlineMs = 60_000): Promise<Member> {
  const statuses = scaffold.ctx.agentTeam.members({ workspaceId }) as unknown as ReadonlyArray<{
    member: { memberId: string; handle: string; sessionId: string; privateMemoryPath: string }
  }>
  const row = statuses.find(status => status.member.handle === handle)
  if (row === undefined) throw new Error(`the roster carries no Member '${handle}'`)
  // The live Agent is whatever the Host's own identity lookup attributes to this Member: after a
  // resume the durable row's Session id is not necessarily the id the new generation runs under.
  const owns = (candidate: Agent): boolean => scaffold.ctx.agentTeam.memberForAgent(candidate)?.memberId === row.member.memberId
  await waitFor(`the Agent of ${handle}`, () => scaffold.ctx.agents.list().some(owns), deadlineMs)
  const agent = scaffold.ctx.agents.list().find(owns)!
  return { memberId: row.member.memberId, path: row.member.privateMemoryPath, agent }
}

async function boot(): Promise<Journey> {
  await installLocalBundle()
  const scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  scaffold.ctx.llm.registerAdapter([PROVIDER], new ScriptedAdapter())
  const browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  watchConsole(page)
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'm8-memory')
  // The ordinary Session this workspace opened on its own, captured before Team mode takes the page.
  const ordinary = scaffold.ctx.agents.list()[0]
  if (ordinary === undefined) throw new Error('the workspace opened no ordinary Session')
  await page.getByRole('button', { name: '团队', exact: true }).click()
  const workspace = scaffold.ctx.workspaceRegistry.list()[0]
  if (workspace === undefined) throw new Error('the Team page connected no workspace')
  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('m8 private memory')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  await addAgent(page, 'm8-a')
  await addAgent(page, 'm8-b')
  const a = await memberOf('m8-a', scaffold, workspace.id)
  const b = await memberOf('m8-b', scaffold, workspace.id)
  await mkdir(join(a.path, 'notes'), { recursive: true })
  await mkdir(join(b.path, 'notes'), { recursive: true })
  await writeFile(join(a.path, 'memory.md'), 'm8-before-a\n')
  await writeFile(join(b.path, 'memory.md'), 'm8-before-b\n')
  return { scaffold, browser, page, workspaceId: workspace.id, ordinary, a, b }
}

afterAll(async () => {
  const current = journey
  journey = undefined
  if (current === undefined) return
  await current.browser.close()
  await current.scaffold.close()
})

it('M8: the installed journey holds on one build product', async () => {
  const current = await boot()
  journey = current
  const { scaffold, page, a, b, ordinary } = current

  // ---- M8-5 first: every later cell needs the tool to be there ----
  const memberSchemas = scaffold.ctx.tools.schemas(a.agent).map(schema => schema.name)
  const ordinarySchemas = scaffold.ctx.tools.schemas(ordinary).map(schema => schema.name)
  console.log('PROBE_M8_5_SURFACE', JSON.stringify({
    member: memberSchemas.filter(name => name.startsWith('team_')),
    ordinary: ordinarySchemas.filter(name => name.startsWith('team_')),
  }))
  expect(memberSchemas, 'M8-5: the Member surface carries team_memory').toContain('team_memory')
  expect(ordinarySchemas, 'M8-5: the ordinary surface carries no Team tool').not.toContain('team_memory')
  expect(ordinarySchemas.filter(name => name.startsWith('team_')), 'M8-5: no Team tool at all in the ordinary surface').toEqual([])
  expect(scaffold.ctx.tools.get('team_memory', ordinary), 'M8-5: the ordinary scope resolves no team_memory').toBeUndefined()
  const ordinaryRead = await call('read', ordinary, { file_path: join(a.path, 'memory.md') })
  console.log('PROBE_M8_5_ORDINARY_READ', JSON.stringify({ isError: ordinaryRead.isError, text: textOf(ordinaryRead).slice(0, 120) }))
  expect(ordinaryRead.isError, 'M8-5: reading the canonical file with ordinary tools stays allowed').not.toBe(true)
  expect(textOf(ordinaryRead), 'M8-5: the ordinary read saw the disk bytes').toContain('m8-before-a')

  // ---- M8-1: a refused direct write, then a commit that really lands ----
  const before = await bytes(a)
  const direct = await call('write', a.agent, { file_path: join(a.path, 'memory.md'), content: 'm8-direct\n' })
  console.log('PROBE_M8_1_DIRECT', JSON.stringify({ isError: direct.isError, text: textOf(direct).slice(0, 160), bytes: await bytes(a) }))
  expect(direct.isError, 'M8-1: the Host-mounted protection refuses the direct write').toBe(true)
  // The refusal must be issue-37's own guard, not the observation policy that refuses any unread
  // file: both say "no", and only the named one proves the protection is installed.
  expect(rendered(direct), 'M8-1: the refusal names the Team-owned guard').toContain('Canonical private memory is Team-owned')
  expect(await bytes(a), 'M8-1: the refusal wrote nothing').toBe(before)

  const read = await call('team_memory', a.agent, { action: 'read', filePath: 'memory.md' })
  const revision = /at revision (\S+)\./.exec(rendered(read))?.[1]
  console.log('PROBE_M8_1_READ', JSON.stringify({ isError: read.isError, revision, text: textOf(read).slice(0, 200) }))
  expect(read.isError, 'M8-1: the tool read answers').not.toBe(true)
  expect(revision, 'M8-1: the read reports the revision it saw').toBeDefined()

  const commit = await call('team_memory', a.agent, { action: 'commit', filePath: 'memory.md', baseVersion: revision, content: 'm8-committed\n' })
  console.log('PROBE_M8_1_COMMIT', JSON.stringify({ isError: commit.isError, text: textOf(commit).slice(0, 200), bytes: await bytes(a) }))
  expect(commit.isError, 'M8-1: the commit reports success').not.toBe(true)
  expect(await bytes(a), 'M8-1: the bytes on disk are the committed bytes').toBe('m8-committed\n')

  // ---- M8-2: the stale revision and the copy journey ----
  const stale = await call('team_memory', a.agent, { action: 'commit', filePath: 'memory.md', baseVersion: revision, content: 'm8-stale\n' })
  console.log('PROBE_M8_2_STALE', JSON.stringify({ isError: stale.isError, text: textOf(stale).slice(0, 200), bytes: await bytes(a) }))
  expect(textOf(stale), 'M8-2: the stale revision is a conflict').toContain('Conflict')
  expect(await bytes(a), 'M8-2: the conflict wrote nothing').toBe('m8-committed\n')

  const checkout = await call('team_memory', a.agent, { action: 'checkout', filePath: 'memory.md' })
  const copyRef = /copyRef: (\S+)/.exec(rendered(checkout))?.[1]
  const copyPath = /copyPath: (.+)$/m.exec(rendered(checkout))?.[1]
  console.log('PROBE_M8_2_CHECKOUT', JSON.stringify({ isError: checkout.isError, copyRef, copyPath, text: textOf(checkout).slice(0, 240) }))
  expect(copyRef, 'M8-2: checkout returns a copyRef').toBeDefined()
  expect(copyPath, 'M8-2: checkout returns a copyPath').toBeDefined()
  await writeFile(copyPath!, 'm8-published\n')
  const publish = await call('team_memory', a.agent, { action: 'publish', copyRef })
  console.log('PROBE_M8_2_PUBLISH', JSON.stringify({ isError: publish.isError, text: textOf(publish).slice(0, 200), bytes: await bytes(a) }))
  expect(publish.isError, 'M8-2: publish reports success').not.toBe(true)
  expect(await bytes(a), 'M8-2: publish really reached canonical').toBe('m8-published\n')

  // ---- M8-3: exact owner ----
  const bRead = await call('team_memory', b.agent, { action: 'read', filePath: 'memory.md' })
  const bRevision = /at revision (\S+)\./.exec(rendered(bRead))?.[1]
  expect(bRevision, 'M8-3: the second Member reads its own file').toBeDefined()
  const crossCommit = await call('team_memory', b.agent, { action: 'commit', filePath: 'memory.md', baseVersion: revision, content: 'm8-cross\n' })
  const bOwn = await call('team_memory', b.agent, { action: 'commit', filePath: 'memory.md', baseVersion: bRevision, content: 'm8-b-own\n' })
  console.log('PROBE_M8_3_EXACT', JSON.stringify({
    crossCommit: textOf(crossCommit).slice(0, 160), bOwn: textOf(bOwn).slice(0, 120),
    aBytes: await bytes(a), bBytes: await bytes(b),
  }))
  expect(textOf(crossCommit), 'M8-3: the same filePath with another Member revision is not valid here').toContain('Conflict')
  expect(await bytes(a), 'M8-3: the other Member never wrote this Member file').toBe('m8-published\n')
  expect(await bytes(b), 'M8-3: the second Member wrote its own file').toBe('m8-b-own\n')

  const foreignPublish = await call('team_memory', b.agent, { action: 'publish', copyRef })
  console.log('PROBE_M8_3_FOREIGN_COPY', JSON.stringify({ isError: foreignPublish.isError, text: textOf(foreignPublish).slice(0, 200), bytes: await bytes(a) }))
  expect(textOf(foreignPublish), 'M8-3: another origin Agent cannot publish this working copy').toContain('Rejected')
  expect(await bytes(a), 'M8-3: the refused publish wrote nothing').toBe('m8-published\n')

  // ---- M8-4: the held publication window ----
  const fs = scaffold.ctx.fs as unknown as { internals: { inspectTemp?: (paths: { stagingDir: string; tempPath: string }) => void | Promise<void> } }
  const readRevision = async (): Promise<string | undefined> =>
    /at revision (\S+)\./.exec(rendered(await call('team_memory', a.agent, { action: 'read', filePath: 'memory.md' })))?.[1]
  /** Run one write into its publication window, cancel there, and report both sides of the outcome. */
  const heldWindow = async <T>(start: (signal: AbortSignal) => Promise<T>): Promise<{ outcome: T; during: string; after: string }> => {
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const previous = fs.internals.inspectTemp
    fs.internals.inspectTemp = async paths => {
      await previous?.(paths)
      entered.resolve()
      await resume.promise
    }
    const controller = new AbortController()
    try {
      const running = start(controller.signal)
      await entered.promise
      const during = await bytes(a)
      controller.abort()
      resume.resolve()
      return { outcome: await running, during, after: await bytes(a) }
    } finally {
      fs.internals.inspectTemp = previous
    }
  }

  // The layer that owns the code: the Host's own path reports the aborted write as a refusal.
  const hostRevision = await readRevision()
  const hostHeld = await heldWindow(signal => scaffold.ctx.agentTeam.memoryForAgent(a.agent,
    { action: 'commit', filePath: 'memory.md', baseRevision: { kind: 'present', version: hostRevision } as never, content: 'm8-held-host\n' },
    signal))
  console.log('PROBE_M8_4_HOST', JSON.stringify({ during: hostHeld.during, outcome: hostHeld.outcome, after: hostHeld.after }))
  expect((hostHeld.outcome as { kind: string }).kind, 'M8-4: the Host reports the cancelled write as a result').toBe('rejected')
  expect((hostHeld.outcome as { reason?: string }).reason, 'M8-4: the refusal carries the provider abort').toContain('write aborted')
  expect(hostHeld.during, 'M8-4: canonical is untouched while the window is held').toBe('m8-published\n')
  expect(hostHeld.after, 'M8-4: the cancelled write left zero bytes').toBe('m8-published\n')

  // The model-facing layer: the tool never claims a write that did not happen.
  const toolRevision = await readRevision()
  const toolHeld = await heldWindow(signal => call('team_memory', a.agent,
    { action: 'commit', filePath: 'memory.md', baseVersion: toolRevision, content: 'm8-held-tool\n' }, signal))
  console.log('PROBE_M8_4_TOOL', JSON.stringify({ during: toolHeld.during, isError: toolHeld.outcome.isError, text: rendered(toolHeld.outcome), after: toolHeld.after }))
  expect(toolHeld.outcome.isError, 'M8-4: the cancelled tool call is an error').toBe(true)
  expect(rendered(toolHeld.outcome), 'M8-4: it never claims a commit').not.toContain('Committed')
  expect(toolHeld.after, 'M8-4: the cancelled tool call left zero bytes').toBe('m8-published\n')

  const legal = await call('team_memory', a.agent, { action: 'commit', filePath: 'memory.md', baseVersion: await readRevision(), content: 'm8-after-hold\n' })
  console.log('PROBE_M8_4_CONTROL', JSON.stringify({ text: textOf(legal).slice(0, 160), bytes: await bytes(a) }))
  expect(legal.isError, 'M8-4: the control commit reports success').not.toBe(true)
  expect(await bytes(a), 'M8-4: an unheld writer still lands').toBe('m8-after-hold\n')

  // ---- M8-6: the lifecycle ----
  // Revocation is a real event here: suspending the Member retires its Agent, and the release the
  // Host performs on the way out is what the plugin reports afterwards. The protection is read on
  // the exact scope that still runs — the second Member — so a release that leaked into the other
  // Member's scope would show up as a lost refusal rather than as a passing control.
  const aDirect = await call('write', a.agent, { file_path: join(a.path, 'memory.md'), content: 'm8-suspended\n' })
  const bDirect = await call('write', b.agent, { file_path: join(b.path, 'memory.md'), content: 'm8-b-suspended\n' })
  expect(aDirect.isError, 'M8-6: the first Member is protected while it runs').toBe(true)
  expect(bDirect.isError, 'M8-6: the second Member is protected while it runs').toBe(true)

  await scaffold.ctx.agentTeam.suspendMember({ requestId: 'm8:suspend:a' as never, memberId: a.memberId as never })
  const retired = await scaffold.ctx.agentTeam.memoryForAgent(a.agent, { action: 'read', filePath: 'memory.md' }, new AbortController().signal)
  console.log('PROBE_M8_6_SUSPEND', JSON.stringify({ kind: retired.kind, reason: (retired as { reason?: string }).reason, bytes: await bytes(a) }))
  expect(retired.kind, 'M8-6: the retired Agent is refused as a result, not a throw').toBe('rejected')
  expect((retired as { reason?: string }).reason, 'M8-6: the refusal names the released installation')
    .toContain('no active memory installation')
  expect(await bytes(a), 'M8-6: the refusal wrote nothing').toBe('m8-after-hold\n')

  // The release is exact-scope: the other Member keeps both its tool and its refusal.
  const bStillReads = await call('team_memory', b.agent, { action: 'read', filePath: 'memory.md' })
  const bStillRefused = await call('write', b.agent, { file_path: join(b.path, 'memory.md'), content: 'm8-b-after-suspend\n' })
  console.log('PROBE_M8_6_SCOPE', JSON.stringify({ bRead: rendered(bStillReads).slice(0, 120), bRefused: bStillRefused.isError, bBytes: await bytes(b) }))
  expect(bStillReads.isError, 'M8-6: the other Member still reads through its tool').not.toBe(true)
  expect(bStillRefused.isError, 'M8-6: the other Member keeps its protection').toBe(true)
  expect(await bytes(b), 'M8-6: and its bytes are untouched').toBe('m8-b-own\n')

  // ---- the same boot renders, at both promised widths ----
  await mkdir(SHOTS, { recursive: true })
  await page.screenshot({ path: join(SHOTS, 'm8-journey-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: join(SHOTS, 'm8-journey-narrow.png') })
}, 600_000)

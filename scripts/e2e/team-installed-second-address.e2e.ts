import { afterEach, expect, it } from 'vitest'
import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, join } from 'node:path'
import { execFileSync } from 'node:child_process'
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
const PINNED: Record<string, string> = { yaml: '07d715338d66b0908f07f510f88733244d5c3993bdc3833ec66a8edc0406e594', zod: 'f277b3fd885d58d07a2b1eb2ffdf44b04b095139aac398af5963e27407c53125' }
const HOST_ACTOR = Object.freeze({ kind: 'host', handle: 'agent-team' })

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
  createExecutionBinding(request: {
    requestId: unknown; actor: unknown; memberId: unknown; workspaceId: unknown; sessionId: unknown
  }): Promise<{ committed: boolean }>
}

async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

async function hashTree(root: string, rel: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const hashFile = async (path: string, key: string): Promise<void> => {
    out[key] = createHash('sha256').update(await readFile(path)).digest('hex')
  }
  const statOf = await stat(join(root, rel))
  if (!statOf.isDirectory()) {
    await hashFile(join(root, rel), basename(rel))
    return out
  }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const child = dir === '' ? entry.name : `${dir}/${entry.name}`
      if (entry.isDirectory()) await walk(child)
      else await hashFile(join(root, child), child)
    }
  }
  await walk(rel)
  return out
}

it('reports a second Workspace address on its own execution instead of borrowing the origin green', async () => {
  await installLocalBundle()
  for (const name of ['yaml', 'zod']) {
    const built = await hashTree(TEAM_ROOT, `node_modules/${name}`)
    const staged = await hashTree(STAGED_BUNDLE, `node_modules/${name}`)
    expect(Object.keys(staged).sort(), `${name}: the staged dependency file set differs from the source one`).toEqual(Object.keys(built).sort())
    for (const [rel, hash] of Object.entries(built)) expect(staged[rel], `${name}/${rel} differs between source and staged install`).toBe(hash)
    console.log(`B2 ${name}: ${Object.keys(built).length} files byte-identical`)
    const recipe = `cd ${JSON.stringify(join(STAGED_BUNDLE, 'node_modules', name))} && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 shasum -a 256 | shasum -a 256`
    const digest = String(execFileSync('sh', ['-c', recipe])).split(/\s+/)[0]
    console.log(`B2d ${name}: ${digest}`)
    expect(digest, `${name}: the staged dependency bytes moved off the pinned baseline`).toBe(PINNED[name])
  }

  scaffold = await launchWebScaffold({
    harnessHome: HOME,
    profile: { packages: [{ dir: STAGED_BUNDLE, enabled: true }] },
    extraOverlayPath: MODEL_OVERLAY,
  })
  scaffold.ctx.llm.registerAdapter([PROVIDER], new DeterministicAdapter())
  browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const page: Page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' })
  await page.goto(scaffold.authenticatedUrl)
  await connectFreshWorkspaceZh(page, scaffold.workspaceCwd, 'second-address')
  await page.getByRole('button', { name: '团队', exact: true }).click()
  const origin = scaffold.ctx.workspaceRegistry.list()[0]!

  const projectDialog = page.getByRole('dialog', { name: '新建项目' })
  await page.getByRole('button', { name: '新建项目' }).click()
  await projectDialog.getByLabel('名称').fill('second address')
  await projectDialog.getByRole('button', { name: '创建项目' }).click()
  const addDialog = page.getByRole('dialog', { name: '添加 Agent' })
  await page.getByRole('button', { name: '添加 Agent' }).click()
  await addDialog.getByLabel('名称').fill('second-address')
  await addDialog.getByRole('button', { name: '创建 Agent' }).click()
  await waitFor('the Members roster to carry the created Member', () => scaffold!.ctx.agentTeam.members({ workspaceId: origin.id })
    .some((entry: { member: { handle: string } }) => entry.member.handle === 'second-address'))

  const team = scaffold.ctx.agentTeam
  const ledger = (team as unknown as { ledger: LedgerFace }).ledger
  const roster = (): { member: { memberId: string; sessionId: string } } | undefined =>
    team.members({ workspaceId: origin.id }).find((entry: { member: { handle: string } }) => entry.member.handle === 'second-address') as never
  const memberId = roster()!.member.memberId
  await waitFor('the origin address to go live', () => ledger.executionBindingOf(memberId, String(origin.id))?.state === 'active')

  const originStatus = team.membersForClient({ workspaceId: origin.id }).find(entry => entry.member.memberId === memberId)!
  expect(originStatus.execution?.availability, 'the origin address is the green one').toBe('active')
  const originBinding = ledger.executionBindingOf(memberId, String(origin.id))
  expect(originBinding?.state, 'and it holds an active Binding of its own').toBe('active')

  const betaDir = join(scaffold.workspaceCwd, 'second-address-beta')
  await mkdir(betaDir, { recursive: true })
  const beta = await scaffold.ctx.workspaceRegistry.create(betaDir, 'second-address-beta')
  expect(team.membersForClient({ workspaceId: beta.id }).some(entry => entry.member.memberId === memberId),
    'the control: before it joins, that address does not list this Member at all').toBe(false)

  await team.joinWorkspace({ requestId: 'second-address-join' as never, workspaceId: beta.id, memberId: memberId as never })
  const betaStatus = team.membersForClient({ workspaceId: beta.id }).find(entry => entry.member.memberId === memberId)!
  expect(betaStatus.execution?.started, 'an address with no execution says so').toBe(false)
  expect(betaStatus.execution?.availability, 'and it does not borrow the origin address green').toBe('not-started')
  expect(ledger.executionBindingOf(memberId, String(beta.id)), 'and no Binding was invented for it').toBeUndefined()
  expect(team.membersForClient({ workspaceId: origin.id }).find(entry => entry.member.memberId === memberId)!.execution?.availability,
    'while the origin address keeps its own green').toBe('active')
  console.log(`SECOND_ADDRESS joined: origin=${originStatus.execution?.availability} beta=${betaStatus.execution?.availability}`)

  const betaSession = 'session:second-address-beta' as never
  const created = await ledger.createExecutionBinding({
    requestId: 'second-address-binding' as never, actor: HOST_ACTOR, memberId: memberId as never,
    workspaceId: beta.id as never, sessionId: betaSession,
  })
  expect(created.committed, 'the second address can hold a Binding of its own').toBe(true)
  await team.recoverMember({ requestId: 'second-address-beta-recover' as never, memberId: memberId as never, workspaceId: beta.id })
  await new Promise(resolve => setTimeout(resolve, 4_000))
  const betaAfter = team.membersForClient({ workspaceId: beta.id }).find(entry => entry.member.memberId === memberId)!
  const betaBinding = ledger.executionBindingOf(memberId, String(beta.id))
  expect(betaAfter.execution?.started, 'a Binding of its own is now what that address reports').toBe(true)
  expect(betaAfter.execution?.availability, 'and it still is not the origin address execution').not.toBe(originStatus.execution?.availability)
  expect(betaAfter.execution?.availability).not.toBe('active')
  expect(betaAfter.execution?.diagnostic, 'the activation reports its own refusal on that address alone').toMatchObject({ class: 'preset-composition' })
  expect(ledger.executionBindingOf(memberId, String(origin.id)), 'and the origin Binding still never moved').toEqual(originBinding)
  expect(team.membersForClient({ workspaceId: origin.id }).find(entry => entry.member.memberId === memberId)!.execution?.availability,
    'the origin address is still green on its own execution').toBe('active')
  const originAfter = team.membersForClient({ workspaceId: origin.id }).find(entry => entry.member.memberId === memberId)!
  console.log(`SECOND_ADDRESS separate: origin=${originAfter.execution?.availability} beta=${betaAfter.execution?.availability} betaDiagnostic=${String((betaAfter.execution?.diagnostic as { detail?: string } | undefined)?.detail)} bindings=${String(originBinding?.currentSessionId)}/${String(betaBinding?.currentSessionId)}`)
}, 240_000)

import { afterEach, expect, it } from 'vitest'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse, waitForIdle } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'

const MARKER = 'UNVERIFIED_A_FACT_149'
const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

const signal = () => new AbortController().signal
const userTurn = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
const requestText = (request: { readonly messages: readonly unknown[] }) => JSON.stringify(request.messages)
const hasMarker = (request: { readonly messages: readonly unknown[] }) => requestText(request).includes(MARKER)
const assertNoMarker = (requests: readonly { readonly messages: readonly unknown[] }[]) =>
  expect(requests.every(request => !hasMarker(request)), '① search only B Session ordinary requests: zero marker hits').toBe(true)

async function world(tag: string) {
  const adapter = new ScriptedAdapter()
  for (let i = 0; i < 24; i += 1) adapter.enqueue(textResponse('149 noted'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  await harness.ctx.plugin(FsLocal, { cwd: harness.root })
  const team = harness.ctx.agentTeam
  const ledger = team['ledger'] as AgentTeamLedger
  const project = await team.createProject({ requestId: requestId(`${tag}-project`), workspaceId: harness.workspaceId,
    name: `149 ${tag}`, description: '' })
  const started = await team.startThread({ kind: 'task', requestId: requestId(`${tag}-task`), workspaceId: harness.workspaceId,
    projectRef: project.project.projectRef, body: 'A owns the unverified fact' })
  const taskRef = started.task?.taskRef
  if (taskRef === undefined) throw new Error('A Task was not created')
  const added = await team.addMember({ requestId: requestId(`${tag}-member`), workspaceId: harness.workspaceId,
    handle: `fact-${tag}`, description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
  const memberId = added.status.member.memberId
  const origin = originExecutionFixture(team, memberId).read()!
  await origin.agent.whenIdle()

  const beta = WorkspaceId(`workspace:149-${tag}-B`)
  await mkdir(join(harness.root, 'beta'), { recursive: true })
  harness.workspaces.set(beta, { id: beta, path: join(harness.root, 'beta'), attachSession: async () => {} })
  await team.joinWorkspace({ requestId: requestId(`${tag}-join-B`), workspaceId: beta, memberId })
  await origin.agent.whenIdle()
  const binding = await ledger.createExecutionBinding({ requestId: requestId(`${tag}-bind-B`), actor: agentTeamHostActor(),
    memberId, workspaceId: beta, sessionId: SessionId(`session:149-${tag}-B`) })
  if (!binding.committed) throw new Error('B binding was not committed')
  await team.recoverMember({ requestId: requestId(`${tag}-recover-B`), memberId, workspaceId: beta })
  const bBinding = team.executionBinding(memberId, beta)!
  const b = harness.ctx.agents.get(bBinding.currentSessionId)!
  if (b === undefined) throw new Error('B Agent did not activate')
  await b.whenIdle()
  await team.drainRouteWriters()
  const bSession = String(b.session.id)

  const recordFact = async () => team.recordTaskCheckpoint({
    requestId: requestId(`${tag}-checkpoint`), workspaceId: harness.workspaceId, taskRef,
    checkpoint: { checkpointId: `checkpoint:149-${tag}`, revision: 1, goal: 'isolation', acceptanceContract: 'not shared automatically',
      facts: [{ statement: MARKER, source: { kind: 'thread' as const, threadRef: started.thread.threadRef } }] },
  })
  const readFact = () => ledger.taskContext(taskRef)?.checkpoints.flatMap(checkpoint => checkpoint.facts) ?? []
  const bRequests = (from: number) => adapter.requests.slice(from).flatMap((request, index) =>
    adapter.requestSessions[from + index] === bSession && request.purpose === undefined ? [request] : [])
  const askB = async (prompt = `B ordinary probe ${tag}`) => {
    await b.whenIdle()
    const from = adapter.requests.length
    b.followup(userTurn(prompt))
    await waitForIdle(harness.ctx, b)
    await team.drainRouteWriters()
    return bRequests(from)
  }
  const memory = (agent: Agent, args: Record<string, unknown>) => team.memoryForAgent(agent, args as never, signal())
  const canonicalRead = () => memory(origin.agent, { action: 'read', filePath: 'memory.md' })
  return { adapter, harness, team, ledger, taskRef, memberId, origin: origin.agent, b, bSession, recordFact, readFact, askB, bRequests, memory, canonicalRead }
}

it('① A Task Context fact does not appear in B ordinary request', async () => {
  const w = await world('isolation')
  await w.recordFact()
  expect(w.readFact().some(fact => fact.statement === MARKER), '① A Task Context ledger readback proves the source fact was written').toBe(true)
  const canonical = await w.canonicalRead()
  expect(canonical.kind, 'A canonical memory read confirms the pre-publish state').toBe('read')
  if (canonical.kind !== 'read') throw new Error('canonical pre-publish read unavailable')
  expect(canonical.content, 'the A fact has not been published into canonical memory').not.toContain(MARKER)
  const requests = await w.askB()
  expect(requests.length, 'B Session sent a real ordinary Adapter request').toBeGreaterThan(0)
  assertNoMarker(requests)
})

it('①-b A Task Context fact readback proves the source input exists', async () => {
  const w = await world('source-control')
  await w.recordFact()
  expect(w.readFact().some(fact => fact.statement === MARKER), 'A Task Context positive control reads back the source fact').toBe(true)
})

it('①-a same B request search detects the marker when it is present', async () => {
  const w = await world('reach')
  const requests = await w.askB('ordinary B probe for the positive-control clone')
  expect(requests.length, 'B Session sent a real ordinary Adapter request').toBeGreaterThan(0)
  const injectedBRequests = requests.map(request => ({ ...request, messages: [...request.messages, userTurn(MARKER)] }))
  expect(injectedBRequests.some(hasMarker), 'same search over the B Session-bound request copy hits the injected test input').toBe(true)
})

it('①-a instrument control: same search returns zero for a never-injected marker', async () => {
  const w = await world('absent')
  const requests = await w.askB('ordinary B probe without either marker')
  expect(requests.length, 'B Session sent a real ordinary Adapter request').toBeGreaterThan(0)
  const absent = 'UNVERIFIED_A_FACT_149_ABSENT'
  expect(requests.every(request => !requestText(request).includes(absent)), 'an absent marker does not create a search hit').toBe(true)
})

it('③ observation surface is the target B Session ordinary Adapter request set', async () => {
  const w = await world('surface')
  const aFrom = w.adapter.requests.length
  w.origin.followup(userTurn('ordinary A probe'))
  await waitForIdle(w.harness.ctx, w.origin)
  const bRequests = await w.askB('ordinary B probe')
  const aRequests = w.adapter.requests.slice(aFrom).filter((request, index) =>
    w.adapter.requestSessions[aFrom + index] === String(w.origin.session.id) && request.purpose === undefined)
  expect(aRequests.length, 'A emitted a distinct ordinary request outside B Session').toBeGreaterThan(0)
  expect(bRequests.length, 'B emitted its own ordinary request').toBeGreaterThan(0)
  expect(bRequests.every(request => w.adapter.requestSessions[w.adapter.requests.indexOf(request)] === w.bSession),
    'B search inputs are bound to B by requestSessions').toBe(true)
  expect(bRequests.every(request => request.purpose === undefined), 'B search inputs exclude auxiliary requests').toBe(true)
})

it('② the same zero-hit predicate fails on a test-only leak mutation of the captured B request', async () => {
  const w = await world('mutation')
  await w.recordFact()
  expect(w.readFact().some(fact => fact.statement === MARKER), 'A fact is present before the mutation probe').toBe(true)
  const requests = await w.askB()
  expect(requests.length, 'B Session sent a real ordinary Adapter request').toBeGreaterThan(0)
  assertNoMarker(requests)
  const mutated = requests.map(request => ({ ...request, messages: [...request.messages, userTurn(MARKER)] }))
  let mutationError: unknown
  try {
    assertNoMarker(mutated)
  } catch (error) {
    mutationError = error
  }
  expect(mutationError, '② test-only leak makes the exact ① assertion red').toBeDefined()
  expect(String(mutationError), '② red is the zero-hit assertion, not a mutation/setup failure').toContain('① search only B Session ordinary requests: zero marker hits')
})

for (const channel of ['commit', 'publish'] as const) {
  it(`②-a canonical ${channel} content is consumed by B request and matches canonical read/revision`, async () => {
    const w = await world(channel)
    const initial = await w.canonicalRead()
    expect(initial.kind, 'canonical initial read supplies a version').toBe('read')
    if (initial.kind !== 'read') throw new Error('canonical read unavailable')
    let writtenRevision: string
    if (channel === 'commit') {
      const committed = await w.memory(w.origin, { action: 'commit', filePath: 'memory.md', baseRevision: initial.revision, content: MARKER })
      expect(committed.kind, 'Team-owned commit with the read revision succeeds').toBe('committed')
      if (committed.kind !== 'committed') throw new Error('canonical commit unavailable')
      writtenRevision = committed.newRevision
    } else {
      const checked = await w.memory(w.origin, { action: 'checkout', filePath: 'memory.md' })
      expect(checked.kind, 'Team-owned checkout creates the publish copy').toBe('checked-out')
      if (checked.kind !== 'checked-out') throw new Error('canonical checkout unavailable')
      await writeFile(checked.copyPath, MARKER)
      const published = await w.memory(w.origin, { action: 'publish', copyRef: checked.copyRef })
      expect(published.kind, 'Team-owned publish of the checkout succeeds').toBe('committed')
      if (published.kind !== 'committed') throw new Error('canonical publish unavailable')
      writtenRevision = published.newRevision
    }
    const canonical = await w.canonicalRead()
    expect(canonical.kind, 'canonical read returns content and revision after write').toBe('read')
    if (canonical.kind !== 'read') throw new Error('canonical post-write read unavailable')
    expect(canonical.content, 'canonical read owns the exact marker bytes').toContain(MARKER)
    expect(canonical.revision, 'canonical revision advanced from the version used for the write').not.toEqual(initial.revision)
    const requests = await w.askB()
    expect(requests.length, 'B Session sent a real ordinary Adapter request after canonical write').toBeGreaterThan(0)
    const hits = requests.filter(hasMarker).map(requestText)
    expect(hits.length, 'same B request search sees the governed content').toBeGreaterThan(0)
    expect(hits.every(text => text.includes(canonical.content!)), 'B request carries the canonical read content').toBe(true)
    expect(canonical.revision, 'canonical read revision corresponds to the successful Team-owned write').toEqual({ kind: 'present', version: writtenRevision })
  })
}

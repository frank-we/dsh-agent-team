/**
 * One installed-Host process per STORY2_ROLE: `seed` runs a marker turn in the origin
 * and a second Workspace then exits, `resume` replays both, `control` presses the thresholds.
 */
import { Context } from '@deepseek-ai/cordis'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'

const role = process.env.STORY2_ROLE ?? 'seed'
const world = {
  root: process.env.N10_B35_ROOT ?? '',
  home: process.env.N10_B35_HOME ?? '',
  workspace: process.env.N10_B35_WORKSPACE ?? '',
  sessions: process.env.N10_B35_SESSIONS ?? '',
  ledger: process.env.N10_B35_LEDGER ?? '',
}
const profile = process.env.N10_B35_PROFILE ?? 'n10-b35'
const PROVIDER = 'n10-b35-deterministic'
const MODEL = 'n10-b35-deterministic-model'
const HANDLE = 'story2-member'
const originMarker = process.env.STORY2_ORIGIN_MARKER ?? 'STORY2-ORIGIN-MARKER'
const betaMarker = process.env.STORY2_BETA_MARKER ?? 'STORY2-BETA-MARKER'

interface BindingRow { readonly currentSessionId: string; readonly state: string; readonly generation: number }

interface TeamFace {
  createProject(request: Record<string, unknown>): Promise<{ project: { projectRef: string } }>
  addMember(request: Record<string, unknown>): Promise<{ status: { member: { memberId: string } } }>
  joinWorkspace(request: Record<string, unknown>): Promise<unknown>
  recoverMember(request: Record<string, unknown>): Promise<unknown>
  view(request: Record<string, unknown>): { projects: ReadonlyArray<{ projectRef: string }> }
  members(request: Record<string, unknown>): ReadonlyArray<{ member: { memberId: string; handle: string } }>
  ledger: {
    executionBindingOf(memberId: string, workspaceId: string): BindingRow | undefined
    executionTransitionOf(memberId: string, workspaceId: string): Record<string, unknown> | undefined
    lastTransitionForMember(memberId: string): Record<string, unknown> | undefined
  }
}

class DeterministicAdapter extends LlmAdapter {
  requests = 0
  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'STORY2 deterministic' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'STORY2 deterministic model', contextWindow: 128_000 }])
  }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
  }
  override async *stream(): AsyncIterable<StreamChunk> {
    this.requests += 1
    const body = `ack-${this.requests}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: body }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: body } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function stage(label: string): void {
  process.stderr.write(`story2 stage: ${label}\n`)
}

async function markersOnDisk(sessionId: string, markers: readonly string[]): Promise<Record<string, unknown>> {
  const readerCtx = new Context()
  await readerCtx.plugin(JsonlPersistence, { root: world.sessions })
  const persistence = (readerCtx as unknown as {
    sessionPersistence: { open(id: unknown, access: 'read'): Promise<{ read(offset?: number): Promise<{ events: ReadonlyArray<{ type: string; data?: unknown }> }>; close(): Promise<void> }> }
  }).sessionPersistence
  const hits: Record<string, number> = {}
  let eventCount = -1
  let readError: string | undefined
  try {
    const handle = await persistence.open(SessionId(sessionId), 'read')
    const read = await handle.read(0)
    eventCount = read.events.length
    for (const marker of markers) {
      hits[marker] = read.events.filter(event => JSON.stringify(event.data ?? {}).includes(marker)).length
    }
    await handle.close()
  } catch (error) {
    readError = String(error)
  }
  await (readerCtx as unknown as { fiber: { dispose(): Promise<void> } }).fiber.dispose().catch(() => {})
  return { sessionId, eventCount, hits, readError }
}

function liveHits(session: { ownEvents(): ReadonlyArray<{ data?: unknown }> }, markers: readonly string[]): Record<string, number> {
  const events = session.ownEvents()
  const hits: Record<string, number> = {}
  for (const marker of markers) {
    hits[marker] = events.filter(event => JSON.stringify(event.data ?? {}).includes(marker)).length
  }
  return hits
}

async function teamScope(ctx: Awaited<ReturnType<typeof runProfile>>['ctx']): Promise<typeof ctx> {
  const hostEntry = ([...ctx.loader.entries()] as unknown as Array<{ id: string; ctx?: typeof ctx }>)
    .find(entry => entry.id.includes('contexera-agent-team-host'))
  if (hostEntry?.ctx === undefined) return ctx
  return new Promise<typeof ctx>(resolveInjected => {
    const fallback = setTimeout(() => resolveInjected(ctx), 15_000)
    void hostEntry.ctx!.inject(['agentTeam'], (injected: typeof ctx) => {
      clearTimeout(fallback)
      resolveInjected(injected)
      return () => {}
    })
  })
}

async function main(): Promise<void> {
  process.chdir(world.workspace)
  stage(`${role}-before-runProfile`)
  const { ctx } = await runProfile({ environment: loadLayeredEnv('dsh'), profile, patchFiles: [], args: [] })
  const adapter = new DeterministicAdapter()
  ctx.llm.registerAdapter([PROVIDER], adapter)
  const scope = await teamScope(ctx)
  const team = scope.get('agentTeam') as unknown as TeamFace | undefined
  if (team === undefined) {
    process.stdout.write(`${JSON.stringify({ role, ok: false, refused: 'the Team Host row did not mount' })}\n`)
    process.exit(1)
  }
  const agentPresets = scope.get('agentPresets') as unknown as { get?(id: string): unknown } | undefined
  for (let attempt = 0; attempt < 60 && agentPresets?.get?.('team-member') === undefined; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  const originWorkspaceId = process.env.STORY2_ORIGIN_WORKSPACE
    ?? String(ctx.workspaceRegistry.list()[0]?.id
      ?? (await ctx.workspaceRegistry.initializeDefault(async () => world.workspace))?.id)
  const markers = [originMarker, betaMarker]
  const report: Record<string, unknown> = { role, ok: true, originWorkspaceId, ledgerPath: world.ledger, sessionsPath: world.sessions }

  if (role === 'seed') {
    const project = await team.createProject({ requestId: 'story2-seed-project', workspaceId: originWorkspaceId, name: 'story2 two addresses', description: 'restart reading' })
    const projectRef = project.project.projectRef
    const added = await team.addMember({ requestId: 'story2-seed-member', workspaceId: originWorkspaceId, handle: HANDLE, description: '', presetId: 'team-member', projectRefs: [projectRef] })
    const memberId = added.status.member.memberId
    report.projectRef = projectRef
    report.memberId = memberId
    const betaDir = join(world.root, 'beta')
    await mkdir(betaDir, { recursive: true })
    const beta = await ctx.workspaceRegistry.create(betaDir)
    const betaWorkspaceId = String(beta.id)
    report.betaWorkspaceId = betaWorkspaceId
    await team.joinWorkspace({ requestId: 'story2-seed-join', workspaceId: betaWorkspaceId, memberId })
    const turns: Array<{ address: string; workspaceId: string; marker: string }> = [
      { address: 'origin', workspaceId: originWorkspaceId, marker: originMarker },
      { address: 'beta', workspaceId: betaWorkspaceId, marker: betaMarker },
    ]
    const ran: Record<string, unknown> = {}
    for (const turn of turns) {
      stage(`seed-activate-${turn.address}`)
      const recovery = await team.recoverMember({ requestId: `story2-seed-recover-${turn.address}`, memberId, workspaceId: turn.workspaceId })
      await new Promise(resolve => setTimeout(resolve, 250))
      const bound = team.ledger.executionBindingOf(memberId, turn.workspaceId)
      const sessionId = bound?.currentSessionId
      const statuses = team.members({ workspaceId: turn.workspaceId }) as ReadonlyArray<Record<string, unknown>>
      const diagnostic = statuses.map(status => (status as { diagnostic?: unknown }).diagnostic ?? null)
      if (sessionId === undefined) { ran[turn.address] = { activated: false, recovery: recovery ?? null, diagnostic }; continue }
      const agent = ctx.agents.get(sessionId as never)
      if (agent === undefined) { ran[turn.address] = { activated: false, sessionId, recovery: recovery ?? null, diagnostic }; continue }
      agent.followup(createUserMessage({ content: [{ type: 'text', text: turn.marker }], source: { kind: 'user' } }))
      await agent.whenIdle()
      await ctx.sessions.flush(agent.session)
      ran[turn.address] = {
        activated: true, sessionId,
        generation: bound?.generation,
        liveHits: liveHits(agent.session as never, markers),
        adapterRequests: adapter.requests,
      }
    }
    report.turns = ran
    process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(0))
    return
  }

  if (role === 'control') {
    const settings = scope.get('settings') as unknown as {
      mutate(namespace: string, ops: ReadonlyArray<{ op: 'set'; path: string[]; value: unknown }>): Promise<void>
      describe(): ReadonlyArray<{ ns: string; user?: unknown }>
    } | undefined
    if (settings === undefined) {
      process.stdout.write(`${JSON.stringify({ role, ok: false, refused: 'no settings service in this composition' })}\n`)
      process.exit(1)
    }
    const live = (team as unknown as { config: { wakeRecycle: { get(): unknown } } }).config.wakeRecycle
    await settings.mutate('contexera-agent-team-host', [{
      op: 'set', path: ['wakeRecycle'], value: { enabled: true, idleMs: 0, minContextTokens: 0 },
    }])
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (JSON.stringify(live.get()) === JSON.stringify({ enabled: true, idleMs: 0, minContextTokens: 0 })) break
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    const stored = (settings.describe().find(row => row.ns === 'contexera-agent-team-host')?.user ?? {}) as { wakeRecycle?: unknown }
    report.wakeRecycleStored = stored.wakeRecycle ?? null
    report.wakeRecycleLive = live.get()
    const controlStatuses = team.members({ workspaceId: originWorkspaceId })
    const controlMemberId = (controlStatuses.find(status => status.member.handle === HANDLE) ?? controlStatuses[0])?.member.memberId
    if (controlMemberId === undefined) {
      process.stdout.write(`${JSON.stringify({ role, ok: false, refused: 'the durable Member is missing' })}\n`)
      process.exit(1)
    }
    report.memberId = controlMemberId
    const controlProject = team.view({ workspaceId: originWorkspaceId }).projects[0]?.projectRef
    const bound = team.ledger.executionBindingOf(controlMemberId, originWorkspaceId)
    const liveOrigin = bound === undefined ? undefined : ctx.agents.get(bound.currentSessionId as never)
    const queues = liveOrigin === undefined ? null : {
      status: liveOrigin.status,
      nextTurn: liveOrigin.inbox.nextTurn.length,
      nextStep: liveOrigin.inbox.nextStep.length,
    }
    report.before = { sessionId: bound?.currentSessionId ?? null, generation: bound?.generation ?? null, queues }
    stage('control-wake-origin')
    await team.startThread({
      requestId: 'story2-control-fact', workspaceId: originWorkspaceId,
      projectRef: controlProject, kind: 'discussion', body: `@${HANDLE} the pressed-threshold wake fact`,
    })
    let transition: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 120; attempt += 1) {
      transition = team.ledger.executionTransitionOf(controlMemberId, originWorkspaceId)
      if (transition !== undefined) break
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    await new Promise(resolve => setTimeout(resolve, 500))
    const after = team.ledger.executionBindingOf(controlMemberId, originWorkspaceId)
    report.after = {
      sessionId: after?.currentSessionId ?? null,
      generation: after?.generation ?? null,
      transition: transition ?? null,
      live: after === undefined ? false : ctx.agents.get(after.currentSessionId as never) !== undefined,
    }
    report.adapterRequests = adapter.requests
    process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(0))
    return
  }

  stage('resume-read-bindings')
  const projects = team.view({ workspaceId: originWorkspaceId }).projects
  const projectRef = projects[0]?.projectRef
  const statuses = team.members({ workspaceId: originWorkspaceId })
  const memberId = (statuses.find(status => status.member.handle === HANDLE) ?? statuses[0])?.member.memberId
  if (projectRef === undefined || memberId === undefined) {
    process.stdout.write(`${JSON.stringify({ role, ok: false, refused: 'the durable Project or Member is missing' })}\n`)
    process.exit(1)
  }
  const betaWorkspaceId = String(process.env.STORY2_BETA_WORKSPACE ?? '')
  const addresses = [
    { address: 'origin', workspaceId: originWorkspaceId },
    { address: 'beta', workspaceId: betaWorkspaceId },
  ]
  report.projectRef = projectRef
  report.memberId = memberId
  report.betaWorkspaceId = betaWorkspaceId
  const before: Record<string, Record<string, unknown>> = {}
  for (const address of addresses) {
    const bound = team.ledger.executionBindingOf(memberId, address.workspaceId)
    const transition = team.ledger.executionTransitionOf(memberId, address.workspaceId)
    before[address.address] = {
      sessionId: bound?.currentSessionId ?? null,
      generation: bound?.generation ?? null,
      state: bound?.state ?? null,
      transition: transition ?? null,
      disk: bound === undefined ? null : await markersOnDisk(bound.currentSessionId, markers),
    }
  }
  report.beforeActivation = before
  report.lastTransitionForMember = team.ledger.lastTransitionForMember(memberId) ?? null
  const after: Record<string, Record<string, unknown>> = {}
  for (const address of addresses) {
    stage(`resume-activate-${address.address}`)
    await team.recoverMember({ requestId: `story2-resume-recover-${address.address}`, memberId, workspaceId: address.workspaceId })
    await new Promise(resolve => setTimeout(resolve, 250))
    const bound = team.ledger.executionBindingOf(memberId, address.workspaceId)
    const sessionId = bound?.currentSessionId
    const live = sessionId === undefined ? undefined : ctx.agents.get(sessionId as never)
    after[address.address] = {
      sessionId: sessionId ?? null,
      generation: bound?.generation ?? null,
      live: live !== undefined,
      liveHits: live === undefined ? null : liveHits(live.session as never, markers),
      transition: team.ledger.executionTransitionOf(memberId, address.workspaceId) ?? null,
    }
  }
  report.afterActivation = after
  report.adapterRequests = adapter.requests
  process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(0))
}

await main()

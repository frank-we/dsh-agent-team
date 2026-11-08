/**
 * N10 B3.5 installed artifact-process child: one process, one role.
 *
 * The composition is ar's dated ruling (issue 37 §B3.5): a lane-owned
 * `$DSH_HOME` holding the staged bundle as an installed profile package,
 * booted through the Harness's public profile boot
 * (`@deepseek-ai/dsh/profile-boot` — the same entry every `dsh` surface uses).
 * Both durable stores resolve by path under that home; producer and recovery
 * are separate OS processes inheriting the same home/cwd/profile, and the
 * observer reads the original stores without starting a Host at all.
 *
 * Roles (N10_B35_ROLE):
 * - `smoke`: boot and report what the installed composition mounted and where
 *   the two stores are, then hold.
 * - `producer`: drive a real Member journey to the requested fault window
 *   (N10_B35_MODE), report the phase barrier, then hold with NO cleanup path —
 *   no dispose, no extra flush, no store close. The parent's SIGKILL is the
 *   only exit; the boundary between barrier and kill is what recovery reads.
 * - `observer`: read ONLY the original SQLite + Session JSONL, refuse a missing
 *   store, record each file's identity, and exit. No Host activation, no logic
 *   writes, no seeding.
 * - `recovery`: boot a fresh installed Host with the same home/cwd/profile,
 *   read the original stores through the Host, deliver a NEW external fact and
 *   report the new suffix (exactly once, no duplicate of the settled batch).
 *
 * The first stdout line of every role is its JSON report; everything else is
 * stderr diagnostics.
 */
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot'
import { readFile, readdir, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
// The rendered child sits in the Harness checkout's apps/web/tests, so the
// shipped Session-format decoder is resolved by relative path: this package
// is a workspace source, not a linked bare dependency of that checkout.
import { scanLog } from '../../../packages/session/session-persistence-jsonl/src/format.ts'
import { scanZstdFrames } from '../../../packages/session/session-persistence-jsonl/src/zstd.ts'

const role = process.env.N10_B35_ROLE ?? 'smoke'
const mode = process.env.N10_B35_MODE ?? 'admitted'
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
const TEAM_NOTICE_SUMMARY = 'Team Inbox has unread work.'

/** A scripted adapter: text answers from the lane's script file, optionally holding one stream. */
class DeterministicAdapter extends LlmAdapter {
  requests = 0
  private readonly script: Array<{ text?: string; hold?: boolean }>
  constructor(script: Array<{ text?: string; hold?: boolean }>) { super(); this.script = script }
  override providerInfo(provider: string): LlmProviderInfo { return { id: provider, name: 'B35 deterministic' } }
  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return Promise.resolve([{ provider, id: MODEL, name: 'B35 deterministic model', contextWindow: 128_000 }])
  }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, contextWindow: 128_000 })
  }
  override async *stream(): AsyncIterable<StreamChunk> {
    this.requests += 1
    const next = this.script.shift()
    if (next === undefined) throw new Error('the B35 adapter has no scripted response left')
    if (next.hold === true) {
      const release = process.env.N10_B35_RELEASE
      for (;;) {
        if (release !== undefined && existsSync(release)) break
        await new Promise(resolve => setTimeout(resolve, 25))
      }
    }
    const body = next.text ?? 'acknowledged'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: body }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: body } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: body.length } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function size(path: string): Promise<number | undefined> {
  return (await stat(path).catch(() => undefined))?.size
}

async function fileIdentity(path: string): Promise<{ size: number; sha256: string } | undefined> {
  const raw = await readFile(path).catch(() => undefined)
  if (raw === undefined) return undefined
  return { size: raw.length, sha256: createHash('sha256').update(raw).digest('hex') }
}

async function walk(dir: string): Promise<string[]> {
  const found: string[] = []
  const visit = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true }).catch(() => [])) {
      const child = join(current, entry.name)
      if (entry.isDirectory()) await visit(child)
      else found.push(child)
    }
  }
  await visit(dir)
  return found
}

/** A stage marker: the parent sees where a child is if it ever hangs. */
function stage(label: string): void {
  process.stderr.write(`b35 stage: ${label}\n`)
}

/** Wait for a condition with a bounded deadline; never guess a fixed delay. */
async function waitFor(what: string, holds: () => boolean, deadlineMs = 30_000): Promise<void> {
  const deadline = Date.now() + deadlineMs
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

/**
 * The Team Host lives in the bundle's isolated group. A Remote call (the
 * shipped Client) runs its service method with the caller's shadow ctx, which
 * is how the isolated `team-member` preset resolves. Reproduce that through
 * the public `ctx.inject` seam on the Host row's own entry ctx — no
 * hand-mounted Host, preset, or synthesized definition.
 */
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

/** Read the original two stores without booting a Host. */
async function observe(): Promise<Record<string, unknown>> {
  const ledger = world.ledger
  const ledgerIdentity = await fileIdentity(ledger)
  if (ledgerIdentity === undefined) return { ok: false, reason: `missing original ledger: ${ledger}` }
  const walIdentity = await fileIdentity(`${ledger}-wal`)
  const sessionFiles = await walk(world.sessions)
  if (sessionFiles.length === 0) return { ok: false, reason: `missing original Session store: ${world.sessions}` }
  const records: Array<{ file: string; size: number; sha256: string; eventTypes: string[] }> = []
  for (const file of sessionFiles) {
    const identity = await fileIdentity(file)
    if (identity === undefined) continue
    let eventTypes: string[] = []
    if (file.endsWith('.zstd')) {
      // The shipped Session-format decoder, not a hand-rolled line split: it
      // understands the catalog encoding and a torn (SIGKILL) tail.
      const raw = await readFile(file)
      // A Session log is a sequence of independently compressed frames; one
      // zstdDecompressSync call would only read the header frame.
      try {
        const frames = scanZstdFrames(raw).frames
        const decoded = Buffer.concat(frames.map(({ start, end }) => zstdDecompressSync(raw.subarray(start, end))))
        eventTypes = scanLog(decoded).events.map(event => event.type)
      } catch (error) {
        eventTypes = [`scanLog: ${String(error)}`]
      }
    }
    records.push({ file, ...identity, eventTypes })
  }
  // The ledger's tables are read-only here: a fresh observer must not write
  // or activate anything. WAL is read from its own file identity.
  let tables: Record<string, number> = {}
  let sqliteRead: string = 'ok'
  try {
    const db = new DatabaseSync(ledger, { readOnly: true })
    const found = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    for (const table of found) {
      tables[table.name] = (db.prepare(`SELECT count(*) AS n FROM "${table.name}"`).get() as { n: number }).n
    }
    db.close()
  } catch (error) {
    // A SIGKILL can leave WAL state a read-only open cannot recover without
    // writing a -shm file. Record the limit rather than pretending the read.
    sqliteRead = `read-only open: ${String(error)}`
  }
  return {
    ok: true, role, sqliteRead,
    ledger: { path: ledger, ...ledgerIdentity, wal: walIdentity ?? null, tables },
    sessionStore: { root: world.sessions, files: records },
    durableEventTypes: [...new Set(records.flatMap(record => record.eventTypes))],
  }
}

async function main(): Promise<void> {
  const script: Array<{ text?: string; hold?: boolean }> = process.env.N10_B35_SCRIPT === undefined
    ? []
    : JSON.parse(await readFile(process.env.N10_B35_SCRIPT, 'utf8')) as Array<{ text?: string; hold?: boolean }>
  process.chdir(world.workspace)

  if (role === 'observer') {
    stage('observer-read-only')
    const report = await observe()
    // The parent waits for this process's exit as the "read finished" point.
    // Exit explicitly with the report line flushed: an observer owns no Host,
    // but imported modules can leave handles that would hold Node open.
    process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(report.ok === true ? 0 : 1))
    return
  }

  stage(`${role}-before-runProfile`)
  const { ctx } = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile,
    patchFiles: [],
    args: [],
  })
  const report: Record<string, unknown> = {
    role, mode, ok: true,
    home: world.home, sessions: world.sessions, ledger: world.ledger,
    ledgerSize: await size(world.ledger),
    sessionFiles: existsSync(world.sessions) ? (await walk(world.sessions)).length : -1,
    agentTeamMounted: ctx.get('agentTeam') !== undefined,
    teamRows: (await readPluginInventory(ctx)).entries
      .filter(entry => entry.entryId.includes('contexera-agent-team'))
      .map(entry => ({ id: entry.entryId, enabled: entry.enabled, phase: entry.fiberPhase })),
  }
  const adapter = new DeterministicAdapter(script)
  ctx.llm.registerAdapter([PROVIDER], adapter)

  if (role === 'smoke') {
    process.stdout.write(`${JSON.stringify(report)}\n`)
    await new Promise<void>(() => {})
    return
  }

  stage(`${role}-before-teamScope`)
  const scope = await teamScope(ctx)
  stage(`${role}-after-teamScope`)
  const workspaceId = ctx.workspaceRegistry.list()[0]?.id
    ?? (await ctx.workspaceRegistry.initializeDefault(async () => world.workspace))?.id
  report.workspaceId = String(workspaceId)

  const recovery = role === 'recovery'
  // A recovery Host must read the ORIGINAL ledger, not create a fresh one. It
  // resolves the producer's Project and Member from the durable ledger itself.
  // Only a producer creates them.
  let projectRef: string
  let sessionId: string
  if (recovery) {
    const projects = scope.agentTeam.view({ workspaceId: workspaceId as never }).projects as ReadonlyArray<{ projectRef: string }>
    const foundProject = projects[0]
    if (foundProject === undefined) throw new Error('the original Project is missing from the ledger')
    projectRef = foundProject.projectRef
    const statuses = scope.agentTeam.members({ workspaceId: workspaceId as never }) as ReadonlyArray<{
      member: { sessionId: string; memberId: string }; availability?: string
    }>
    const foundMember = statuses.find(status => status.member.sessionId !== undefined)
    if (foundMember === undefined) throw new Error('the original Member is missing from the ledger')
    sessionId = foundMember.member.sessionId
    report.reusedOriginalProject = projectRef
    report.reusedOriginalMember = String(sessionId)
    if (ctx.agents.get(sessionId as never) === undefined) {
      // A planned restart of the Member runtime reads the original durable
      // Session; the shipped recovery operation is invoked through the same
      // group scope the Client's Remote call uses.
      await scope.agentTeam.recoverMember({
        requestId: 'b35-recovery-recover' as never, memberId: foundMember.member.memberId as never,
        workspaceId: workspaceId as never,
      })
      report.memberRestarted = true
    }
  } else {
    const project = await scope.agentTeam.createProject({
      requestId: `${role}-${mode}-project` as never, workspaceId: workspaceId as never,
      name: `B35 ${role} ${mode}`, description: 'installed artifact-process lane',
    })
    projectRef = (project as { project: { projectRef: string } }).project.projectRef
    const member = await scope.agentTeam.addMember({
      requestId: `${role}-${mode}-member` as never, workspaceId: workspaceId as never,
      handle: 'b35-worker', description: `B35 ${role} ${mode} worker`, presetId: 'team-member',
    })
    sessionId = member.status.member.sessionId
  }
  const agent = ctx.agents.get(sessionId)
  report.memberSession = String(sessionId)
  report.memberSessionLive = agent !== undefined

  const events = (): ReadonlyArray<{ type: string; data?: unknown }> =>
    agent === undefined ? [] : agent.session.ownEvents() as unknown as ReadonlyArray<{ type: string; data?: unknown }>
  const noticeAdmissions = (): number => events().filter(event => event.type === 'user/message'
    && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).length

  if (recovery) {
    stage('recovery-before-view')
    // I06 negative: an unreadable stored Session must not be silently replaced
    // by a fresh history. The product's own answer is that no Member Session
    // resumed; report the refusal instead of driving a fabricated fresh turn.
    if (agent === undefined) {
      process.stdout.write(`${JSON.stringify({
        ...report, ok: false,
        reason: 'the fresh installed Host refused to rederive from an unreadable stored Session: no Member Session resumed',
        freshBatches: 0,
      })}\n`, () => process.exit(0))
      return
    }
    // A fresh Host re-derives the lane from the original stores. A NEW external
    // fact must produce exactly one fresh batch, with no duplicate presentation
    // of the producer's settled batch.
    stage('recovery-before-fresh-fact')
    const before = noticeAdmissions()
    await scope.agentTeam.startThread({
      requestId: 'b35-recovery-fact' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker the post-recovery external fact',
    })
    await waitFor('the fresh notice admitted after recovery', () => noticeAdmissions() > before)
    stage('recovery-fresh-notice-admitted')
    await agent!.whenIdle()
    report.admissionsBefore = before
    report.admissionsAfter = noticeAdmissions()
    report.freshBatches = noticeAdmissions() - before
    await ctx.sessions.flush(agent!.session)
    // A recovery Host owns long-lived handles (server, ledger, timers); the
    // report is the completion point, so exit with it flushed.
    process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(0))
    return
  }

  // Producer: one of the four fault windows, each with its own barrier.
  if (mode === 'commit') {
    // commit-before-enqueue: a real ledger commit (Thread/message) with NO
    // mention, so no notice is enqueued for this Member. The ledger owes the
    // durable fact; the notice lane never ran for it.
    const thread = await scope.agentTeam.startThread({
      requestId: 'b35-commit-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: 'a committed fact with no mention',
    })
    report.threadRef = (thread as { thread: { threadRef: string } }).thread.threadRef
    report.noticeAdmissions = noticeAdmissions()
    report.phase = 'commit-before-enqueue'
  } else if (mode === 'claimed') {
    // claimed-before-admission: hold the shipped `agent/pre-step` seam so the
    // notice leaves the durable queue (claimed) but never reaches request
    // input as a `user/message`.
    const gate = Promise.withResolvers<void>()
    let claimed = 0
    let preStepEntered = false
    scope.on('agent/inbox/claimed', ({ agent: subject }: { agent: unknown }) => {
      if (subject === agent) claimed += 1
    })
    scope.on('agent/pre-step', async ({ agent: subject }: { agent: unknown }, next: () => unknown) => {
      if (subject !== agent) return next()
      preStepEntered = true
      await gate.promise
      return next()
    })
    await scope.agentTeam.startThread({
      requestId: 'b35-claimed-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker the claimed window body',
    })
    await waitFor('the notice to be claimed but not admitted', () => claimed > 0 && preStepEntered)
    report.claimed = claimed
    report.preStepEntered = preStepEntered
    report.noticeAdmissions = noticeAdmissions()
    report.phase = 'claimed-before-admission'
    // The gate is never released: the fault boundary is a real held step.
  } else if (mode === 'append-cold') {
    // "the original store holds the input but the adapter has not started" —
    // the SECOND persistent-outcome contrast of §6 line 186, separate from the
    // held-request window. The gate is the shipped request-preparation seam:
    // hold `agent/request` before the loop prepares any call, so the durable
    // store carries the appended input while NO request exists. The gate is
    // armed before the mention so the hold is real, not a lucky race.
    let claimedCold = 0
    scope.on('agent/inbox/claimed', ({ agent: subject }: { agent: unknown }) => {
      if (subject === agent) claimedCold += 1
    })
    scope.on('agent/pre-step', async ({ agent: subject }: { agent: unknown }, next: () => unknown) => {
      if (subject !== agent) return next()
      // Stop before request preparation: the claim happened, the input is
      // durable, and the adapter stays cold until the kill.
      return { kind: 'reject' as const }
    })
    await scope.agentTeam.startThread({
      requestId: 'b35-append-cold-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker the append-cold window body',
    })
    // The pre-step reject means the notice never reaches request input, so
    // wait for the durable claim state instead of an admission that never
    // comes: the claimed event plus the adapter still cold is the barrier.
    await waitFor('the claimed notice with no request prepared', () => claimedCold > 0 && adapter.requests === 0)
    report.adapterRequests = adapter.requests
    report.claimed = claimedCold
    report.noticeAdmissions = noticeAdmissions()
    report.phase = 'append-no-adapter-start'
  } else if (mode === 'append') {
    // user append with no request / not persisted: the notice is appended as a
    // user message, the adapter's stream is held in flight, so no completed
    // request and no flush settle before the kill.
    await scope.agentTeam.startThread({
      requestId: 'b35-append-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker the append window body',
    })
    await waitFor('the appended user message with its request held in flight',
      () => adapter.requests > 0 && noticeAdmissions() > 0)
    report.adapterRequests = adapter.requests
    report.noticeAdmissions = noticeAdmissions()
    report.phase = 'user-append-no-request'
  } else {
    // admitted-unread: the real notice is admitted, the turn completes, and a
    // real writer flushes BEFORE the barrier — the trusted settled batch a
    // fresh recovery must not present again.
    await scope.agentTeam.startThread({
      requestId: 'b35-admitted-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker the admitted window body',
    })
    await waitFor('the notice admitted into the Member Session', () => noticeAdmissions() > 0)
    await agent!.whenIdle()
    report.noticeAdmissions = noticeAdmissions()
    report.completedTurnEnd = events().some(event => event.type === 'turn/end'
      && (event.data as { reason?: { kind?: string } } | undefined)?.reason?.kind === 'completed')
    let flushParticipants = 0
    const offFlush = ctx.on('session/flush', () => { flushParticipants += 1 })
    report.flushAllTrue = await ctx.sessions.flush(agent!.session)
    offFlush()
    report.flushParticipants = flushParticipants
    report.phase = 'trusted-admitted-unread'
  }

  report.ledgerSizeAfter = await size(world.ledger)
  report.sessionStoreFiles = (await walk(world.sessions)).length
  // The live suffix the process still holds, itemised for the parent's
  // durable-subset comparison: the recovery must learn what the kill kept
  // out of the original medium, read from both sides first-hand.
  const liveCounts: Record<string, number> = {}
  for (const event of events()) liveCounts[event.type] = (liveCounts[event.type] ?? 0) + 1
  report.liveEventTypes = [...new Set(events().map(event => event.type))]
  report.liveEventCounts = liveCounts
  process.stdout.write(`${JSON.stringify(report)}\n`)
  // The barrier is printed: nothing below may write, flush, or dispose.
  await new Promise<void>(() => {})
}

void main().catch((error: unknown) => {
  process.stderr.write(`b35 child failed: ${String(error)}\n`)
  process.exit(1)
})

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
import { readFile, readdir, stat, chmod } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
// The shipped Session-format zstd frame scanner is resolved by relative path:
// this package is a workspace source of the Harness checkout the rendered
// child sits in. The logical prefix itself comes from the shipped public
// reader (`@deepseek-ai/dsh-session-persistence-jsonl`).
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

/**
 * Deterministic lossless canonical JSON for event digests (n10 digest v1):
 * object keys sorted recursively, arrays in order, `undefined` fields
 * dropped. sha256 over this form is the per-event identity digest; both the
 * producer's live freeze and the observer's durable read use the same
 * function, so a digest equality proves the COMPLETE payload matched.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(entry => stableStringify(entry)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
}

/** sha256 over the event's complete envelope + payload in the n10 digest v1 form. */
function eventDigest(event: { type: string; seq?: number; time?: number; data?: unknown }): string {
  return createHash('sha256')
    .update(stableStringify({ type: event.type, seq: event.seq, time: event.time, data: event.data }))
    .digest('hex')
}

/** One frozen event identity: seq/type/time plus the complete-payload digest. */
interface FrozenEvent {
  readonly seq: number | undefined
  readonly type: string
  readonly time: number | undefined
  readonly digest: string
}

function freezeEvent(event: { type: string; seq?: number; time?: number; data?: unknown }): FrozenEvent {
  return { seq: event.seq, type: event.type, time: event.time, digest: eventDigest(event) }
}

interface SessionEventLike {
  readonly type: string
  readonly seq?: number
  readonly time?: number
  readonly data?: unknown
}

/** The physical frame facts of one session's current-generation log file. */
async function physicalFacts(sessionId: string): Promise<{ path: string | undefined; files: Array<{ file: string; size: number; sha256: string; frames: number; tornStart: number | undefined }> }> {
  const files: Array<{ file: string; size: number; sha256: string; frames: number; tornStart: number | undefined }> = []
  for (const file of await walk(world.sessions)) {
    if (!file.endsWith('.zstd')) continue
    const identity = await fileIdentity(file)
    if (identity === undefined) continue
    let frames = -1
    let tornStart: number | undefined
    try {
      const raw = await readFile(file)
      const scan = scanZstdFrames(raw)
      frames = scan.frames.length
      tornStart = scan.tornStart
    } catch (error) {
      tornStart = -1
      stage(`physical scan failed for ${file}: ${String(error)}`)
    }
    files.push({ file, ...identity, frames, tornStart })
  }
  const own = files.filter(file => file.file.includes(sessionId))
  return { path: own[0]?.file, files: own.length > 0 ? own : files }
}

/**
 * Read ONE stored Session's logical prefix through the SHIPPED public reader
 * (`@deepseek-ai/dsh-session-persistence-jsonl` open(read)+read), which
 * decodes complete frames AND recovers complete JSONL records from a torn
 * final frame — exactly the certified reader's semantics. Physical frame
 * facts are recorded separately. Read-only: no Host, no activation, no
 * logical writes; the reader's own physical actions stay single-file.
 */
async function readOriginalSession(sessionId: string, targetMarker: string | undefined): Promise<Record<string, unknown>> {
  const readerCtx = new Context()
  await readerCtx.plugin(JsonlPersistence, { root: world.sessions })
  // The reader's own physical actions (root encoding check, directory scans)
  // are the certified reader's normal behaviour, recorded separately below.
  const persistence = (readerCtx as unknown as {
    sessionPersistence: {
      open(id: unknown, access: 'read'): Promise<{ read(offset?: number): Promise<{ events: ReadonlyArray<SessionEventLike> }>; close(): Promise<void> }>
    }
  }).sessionPersistence
  let events: Array<FrozenEvent & { targetMarker: boolean }> = []
  let reason: string | undefined
  try {
    const handle = await persistence.open(SessionId(sessionId), 'read')
    const read = await handle.read(0)
    events = (read.events as ReadonlyArray<SessionEventLike>).map(event => ({
      ...freezeEvent(event),
      targetMarker: targetMarker !== undefined && JSON.stringify(event.data ?? {}).includes(targetMarker),
    }))
    await handle.close()
  } catch (error) {
    reason = String(error)
  }
  const physical = await physicalFacts(sessionId)
  try {
    await (readerCtx as unknown as { fiber: { dispose(): Promise<void> } }).fiber.dispose()
  } catch (error) {
    stage(`reader context dispose failed: ${String(error)}`)
  }
  return {
    ok: reason === undefined, reason,
    sessionId, path: physical.path,
    reader: '@deepseek-ai/dsh-session-persistence-jsonl open(read)+read(0) — shipped certified reader',
    digestSpec: 'sha256 over stable-json-v1 of {type,seq,time,data} (lossless, key-sorted)',
    // The target identity is the notice's OWN `user/message` event: the
    // rendered context projection can also carry the same Thread text, so a
    // raw marker count is reported for transparency while the notice-count is
    // the event the windows' assertions pin on.
    targetMarkerHits: events.filter(event => event.targetMarker).length,
    targetMarkerTypes: events.filter(event => event.targetMarker).map(event => event.type),
    targetNoticeHits: events.filter(event => event.targetMarker && event.type === 'user/message').length,
    logicalEvents: events,
    physical,
  }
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

/** Locate ONE stored Session's current-generation log file under the lane root. */
async function locateSessionLog(sessionId: string): Promise<string> {
  for (const file of await walk(world.sessions)) {
    if (file.endsWith('.zstd') && file.includes(sessionId)) return file
  }
  throw new Error(`the member Session log is not found under the lane root: ${world.sessions}`)
}

/** Freeze the target notice's `user/message` LIVE position and its notice identity. */
function captureTargetLiveIndex(events: readonly { readonly type: string; readonly seq?: number; readonly data?: unknown }[]): Record<string, unknown> {
  const marker = process.env.N10_B35_TARGET_MARKER
  if (marker === undefined) return { marker: false }
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!
    // The target input is the notice's OWN user/message (the admitted notice);
    // the same text also rides the inbox splice and the rendered context, so
    // the position freeze pins the notice event itself.
    if (event.type !== 'user/message') continue
    if (JSON.stringify(event.data ?? {}).includes(marker)) {
      return { marker: true, index, type: event.type, seq: event.seq,
        binding: (event.data as { source?: unknown } | undefined)?.source ?? null }
    }
  }
  return { marker: true, index: -1 }
}

/** Read the original two stores without booting a Host. */
async function observe(): Promise<Record<string, unknown>> {
  const ledger = world.ledger
  const ledgerIdentity = await fileIdentity(ledger)
  if (ledgerIdentity === undefined) return { ok: false, reason: `missing original ledger: ${ledger}` }
  const walIdentity = await fileIdentity(`${ledger}-wal`)
  const sessionFiles = await walk(world.sessions)
  if (sessionFiles.length === 0) return { ok: false, reason: `missing original Session store: ${world.sessions}` }
  const records: Array<{ file: string; size: number; sha256: string }> = []
  for (const file of sessionFiles) {
    const identity = await fileIdentity(file)
    if (identity === undefined) continue
    records.push({ file, ...identity })
  }
  // The member Session's logical prefix comes from the SHIPPED public reader
  // (complete frames plus any recoverable tail records of a torn final
  // frame); physical frame facts are recorded per file, separately.
  const memberSession = process.env.N10_B35_MEMBER_SESSION ?? ''
  const targetMarker = process.env.N10_B35_TARGET_MARKER
  const logical = memberSession === ''
    ? { ok: false, reason: 'no member session id was provided for the shipped-reader read' }
    : await readOriginalSession(memberSession, targetMarker)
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
    sessionStore: { root: world.sessions, files: records, logical },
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
    // I05 1a: the ORIGINAL store carries the same target `user/message` while
    // the adapter never received that target request. The pin is the
    // `llm/stream` waterfall registered here — later registration is INNER in
    // cordis (first registered is outermost), so by the time this listener
    // runs, the shipped checkpoint policy's own `ctx.sessions.flush(...)` has
    // settled and the intake is durable on the ORIGINAL medium; holding
    // without calling `next()` keeps the adapter dispatch from ever starting.
    // The barrier self-guard then re-reads the original Session log through
    // the shipped public reader and requires the target user/message there.
    // No manual flush anywhere: the durability is the shipped checkpoint's.
    let claimedCold = 0
    scope.on('agent/inbox/claimed', ({ agent: subject }: { agent: unknown }) => {
      if (subject === agent) claimedCold += 1
    })
    let checkpointHoldEntered = false
    const hold = Promise.withResolvers<void>()
    ctx.on('llm/stream', (options: unknown, next: () => AsyncIterable<unknown>) => {
      if (String((options as { sessionId?: string }).sessionId) !== String(sessionId)) return next()
      checkpointHoldEntered = true
      return (async function* (): AsyncGenerator<unknown> {
        await hold.promise
        yield* (next() as AsyncIterable<unknown>)
      })()
    })
    let checkpointFlushCompletions = 0
    let checkpointFlushFailures = 0
    ctx.on('session/flush', () => {
      checkpointFlushCompletions += 1
      return undefined
    })
    await scope.agentTeam.startThread({
      requestId: 'b35-append-cold-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: `@b35-worker the append-cold window body ${process.env.N10_B35_TARGET_MARKER ?? ''}`,
    })
    await waitFor('the checkpoint hold to be entered after the intake append', () => checkpointHoldEntered)
    report.adapterRequests = adapter.requests
    report.claimed = claimedCold
    report.noticeAdmissions = noticeAdmissions()
    report.checkpointHoldEntered = checkpointHoldEntered
    report.checkpointFlushCompletions = checkpointFlushCompletions
    report.checkpointFlushFailures = checkpointFlushFailures
    report.targetLiveIndex = captureTargetLiveIndex(events())
    report.phase = 'append-durable-adapter-cold'
    // Self-guard (dated ruling 4871): the ORIGINAL medium must already carry
    // the same target user/message before the barrier is reported.
    report.originalSession = await readOriginalSession(String(sessionId), process.env.N10_B35_TARGET_MARKER)
  } else if (mode === 'append-unflushed') {
    // I05 1b: the target input is appended live but never reaches the original
    // medium before the kill. The shipped checkpoint/writer stay intact; the
    // EXTERNAL fault is the member Session's own log turning read-only at a
    // disclosed moment, so the writer's next durable append fails with a real
    // EACCES and its designed drain-pause path retains the batch in memory,
    // while the fail-closed checkpoint keeps the adapter cold. The fault is
    // armed inside this listener — a later registration, so it runs after the
    // shipped policy's own pre-step flush, leaving that flush to persist the
    // turn boundary durably. The barrier self-guard re-reads the ORIGINAL
    // medium (read-only) and requires the target user/message ABSENT.
    let claimedCold = 0
    scope.on('agent/inbox/claimed', ({ agent: subject }: { agent: unknown }) => {
      if (subject === agent) claimedCold += 1
    })
    let checkpointFlushCompletions = 0
    ctx.on('session/flush', () => { checkpointFlushCompletions += 1; return undefined })
    scope.on('agent/pre-step', async ({ agent: subject }: { agent: unknown }, next: () => unknown) => {
      if (subject !== agent) return next()
      const log = await locateSessionLog(String(sessionId))
      await chmod(log, 0o444)
      report.fault = { kind: 'session-log-read-only', path: log, mode: '0o444',
        reason: 'external fault injection, disclosed: the shipped writer\'s next durable append fails with EACCES' }
      return next()
    })
    await scope.agentTeam.startThread({
      requestId: 'b35-append-unflushed-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: `@b35-worker the append-unflushed window body ${process.env.N10_B35_TARGET_MARKER ?? ''}`,
    })
    await waitFor('the target input appended live with the checkpoint flush failed', () =>
      claimedCold > 0 && noticeAdmissions() > 0 && adapter.requests === 0)
    report.adapterRequests = adapter.requests
    report.claimed = claimedCold
    report.noticeAdmissions = noticeAdmissions()
    report.checkpointFlushCompletions = checkpointFlushCompletions
    report.targetLiveIndex = captureTargetLiveIndex(events())
    report.phase = 'append-live-unpersisted'
    // Self-guard: the ORIGINAL readable prefix must NOT carry the target
    // user/message at the barrier.
    report.originalSession = await readOriginalSession(String(sessionId), process.env.N10_B35_TARGET_MARKER)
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
  // The live suffix the process still holds, itemised for the parent's exact
  // identity reconciliation: every live event frozen as (seq, type, time,
  // complete-payload digest) under the n10 digest v1 spec, so the observer's
  // durable decode can be reconciled item by item against the same triple.
  report.liveEvents = events().map(event => freezeEvent(event))
  process.stdout.write(`${JSON.stringify(report)}\n`)
  // The barrier is printed: nothing below may write, flush, or dispose.
  await new Promise<void>(() => {})
}

void main().catch((error: unknown) => {
  process.stderr.write(`b35 child failed: ${String(error)}\n`)
  process.exit(1)
})

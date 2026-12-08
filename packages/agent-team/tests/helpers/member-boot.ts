/**
 * Runner-neutral boot for the real Member harness.
 *
 * This is the one copy of the plugin assembly (a real Cordis Context, the real
 * agent loop, a real preset registry, a real Session store) over a throwaway
 * tree. It imports NO test runner: an ordinary Node ESM process and the vitest
 * thin wrapper (`./member-harness.ts`) both consume it.
 *
 * It deliberately owns no test lifecycle: it never registers teardown and never
 * deletes the medium on its own. Callers get an explicit `dispose()` and decide
 * when to run it (a vitest file's `afterEach`, or an independent entry after it
 * has reported its observation).
 */

import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'

import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Group from '@deepseek-ai/cordis-plugin-group'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresetPlugin from '@deepseek-ai/dsh-agent-preset'
import AgentPresetRegistry, { type AgentPreset, type PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import * as SessionCheckpointPolicy from '@deepseek-ai/dsh-session-checkpoint-policy'
import SessionTitle from '@deepseek-ai/dsh-session-title'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import AgentTeam from '../../src/index.ts'
import { installToolSourceObservation } from '../../src/tool-source-observation.ts'
import { SqliteStorageBackend } from '../../src/vendor/storage-sqlite/index.ts'
import type { AgentTeamMemberId, AgentTeamRequestId } from '../../src/types.ts'
import { MemoryStorageBackend } from './memory-backend.ts'
import { SeamPersistence } from './n02-seam.ts'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'

export const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId

/** The ENOENT shape the JSONL backend raises when a walk hits a win32 staging directory mid-rename. */
export const persistenceRaceError = (): Error =>
  Object.assign(new Error("scandir ENOENT: transient win32 staging directory raced the walk (test seam)"), { code: 'ENOENT' })

export class EmptyAdapter extends LlmAdapter {
  override resolveModel(provider: string, model: string) { return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 } }) }
  async * stream(_options: GenerateOptions): AsyncIterable<StreamChunk> { yield* [] }
}

export class ScriptedAdapter extends EmptyAdapter {
  readonly requests: GenerateOptions[] = []
  readonly requestSessions: Array<string | undefined> = []
  private readonly responses: StreamChunk[][] = []
  resolveModelWindow: (model: string) => number = () => 320_000

  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: this.resolveModelWindow(model) } })
  }

  enqueue(response: StreamChunk[]): void {
    this.responses.push(response)
  }

  failWith: unknown = undefined

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    this.requestSessions.push((options as { sessionId?: string }).sessionId)
    if (this.failWith !== undefined) throw this.failWith
    const response = this.responses.shift()
    if (response === undefined) throw new Error('ScriptedAdapter response queue is empty')
    for (const chunk of response) yield chunk
  }
}

export class GatedAdapter extends ScriptedAdapter {
  readonly started = Promise.withResolvers<void>()
  readonly release = Promise.withResolvers<void>()
  private calls = 0

  constructor(private readonly gateAt = 1) { super() }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.calls += 1
    if (this.calls !== this.gateAt) {
      yield* super.stream(options)
      return
    }
    this.requests.push(options)
    this.started.resolve()
    // Honor the abort contract every real adapter implements: disposal
    // cancels the phase signal, and the gate must end with it instead of
    // pinning the disposer on a promise nobody resolves.
    const aborted = new Promise<'abort'>(resolve => {
      const signal = options.signal
      if (signal === undefined) return
      if (signal.aborted) { resolve('abort'); return }
      signal.addEventListener('abort', () => resolve('abort'), { once: true })
    })
    const outcome = await Promise.race([this.release.promise.then(() => 'release' as const), aborted])
    if (outcome === 'abort') return
    for (const chunk of textResponse('Initial work finished.')) yield chunk
  }
}

export function toolCallResponse(rawCallId: string, name: string, args: object): StreamChunk[] {
  const id = rawCallId as never
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

export function textResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

export function waitForIdle(ctx: Context, agent: NonNullable<ReturnType<Context['agents']['get']>>): Promise<void> {
  if (agent.status === 'idle') return Promise.resolve()
  return new Promise(resolve => {
    const dispose = ctx.on('agent/status', ({ agent: subject, status }) => {
      if (subject !== agent || status !== 'idle') return
      dispose()
      resolve()
    })
  })
}

export type PersistenceBackend = 'jsonl'

export class TestablePresets extends AgentPresetRegistry {
  readonly orphaned = new WeakSet<Context>()
  failingMount = false
  /** When set, every `mount` awaits it first: a lifecycle operation can be held mid-activation. */
  holdMount: Promise<void> | undefined
  /** How many `mount` calls are currently parked on `holdMount`. */
  heldMounts = 0
  holdAcquire: Promise<void> | undefined
  heldAcquires = 0

  override composedPreset(agentCtx: Context): string | undefined {
    if (this.orphaned.has(agentCtx)) return undefined
    return super.composedPreset(agentCtx)
  }

  override async acquireScope(id?: string) {
    if (this.holdAcquire !== undefined) {
      this.heldAcquires += 1
      try { await this.holdAcquire } finally { this.heldAcquires -= 1 }
    }
    return super.acquireScope(id)
  }

  override async mount(agentCtx: Context, id?: string): Promise<AgentPreset> {
    if (this.holdMount !== undefined) {
      this.heldMounts += 1
      try {
        await this.holdMount
      } finally {
        this.heldMounts -= 1
      }
    }
    if (this.failingMount) throw new Error(`preset '${id ?? 'default'}' failed to load (test seam)`)
    return super.mount(agentCtx, id)
  }
}

export interface MemberBootResult {
  readonly ctx: Context
  readonly workspaceId: WorkspaceId
  readonly root: string
  readonly checkout: string
  readonly workspaces: Map<WorkspaceId, { id: WorkspaceId; path: string; attachSession: () => Promise<void> }>
  readonly teamFiber: Awaited<ReturnType<Context['plugin']>>
  readonly archived: readonly SessionId[]
  /** One-shot failures for the workspace archive side effect. */
  readonly archiveFailures: { remaining: number }
  readonly presets: TestablePresets
  /** Writable fake meter pressure; tests drive the thresholds through it. `realNodes` opts one Session into surface-aligned node pricing so the real compaction engine's range selection can read it. */
  readonly pressureState: { usageTokens: number; bySession: Map<string, number>; failFor: Set<string>; realNodes: Set<string> }
  /** Writable fake owned-jobs list; tests drive the rollover guard through it. */
  readonly jobsState: { jobs: Array<{ id: string; label: string; status: string; reported: boolean }> }
  /** Writable Host default route a `null` target inherits; tests move it mid-journey. */
  readonly hostDefaultState: { current: { readonly provider: string; readonly model: string } }
  /** The Team storage domain the composition consumes; a durable SQLite one when `storageBackend === 'sqlite'`. */
  readonly storageDomain: DomainFacility
  /** Absolute path of the SQLite ledger artifact when `storageBackend === 'sqlite'`, else `undefined`. */
  readonly ledgerSqlitePath: string | undefined
  /** The public test-owned persistence adapter, when `options.seamPersistence` is set. */
  readonly seam: SeamPersistence | undefined
  /** The independent Context that hosts the real JSONL backend behind the seam, when set. */
  readonly seamBackend: Context | undefined
  /** Disposable normal cleanup: dispose the fiber, close the facility, remove this run's tree. */
  readonly dispose: () => Promise<void>
}

/**
 * Boot the real Member composition over a throwaway tree.
 *
 * Runner-neutral: no vitest import, no automatic teardown, no medium deletion
 * until the caller invokes the returned `dispose()`.
 */
// A Workspace record survives a reboot of the same root: the real registry persists its
// records (dsh-workspace reloads them in `[Service.init]`), so a reopen must not make every
// non-default address look deleted to the leave sweep.
const workspaceRegistryByRoot = new Map<string, Map<string, { id: unknown; path: string; attachSession: () => Promise<void> }>>()

export async function bootMemberHarness(
  adapter: LlmAdapter = new EmptyAdapter(),
  persistenceBackend: PersistenceBackend = 'jsonl',
  reopen?: { readonly root: string },
  realCompaction = false,
  storageBackend: 'memory' | 'sqlite' = 'memory',
  options?: {
    readonly checkpointPolicy?: boolean
    readonly seamPersistence?: boolean
    /** The real token meter instead of the writable fake: the real compaction engine re-measures the surface and validates its range against that measurement, which the fake cannot drive. */
    readonly realMeter?: boolean
    /** Ordinary-lane clock override: a spec that tests delivery mechanics, not the shipped 5s/60s windows, collapses both to zero. */
    readonly ordinaryDelivery?: { readonly windowMs: number; readonly cooldownMs: number }
    /** Host default route a `null` target inherits; the harness default stays `mock/mock`. */
    readonly hostDefaultSelection?: { readonly provider: string; readonly model: string }
    /** Mirror `cordis.patch.yml`'s tool rows (fs/fs-search) so a catalog read sees the shipped shape; off by default. */
    readonly productionToolRows?: boolean
  },
): Promise<MemberBootResult> {
  const root = reopen?.root ?? await mkdtemp(join(tmpdir(), 'dsh-agent-team-member-'))
  const checkout = join(root, 'checkout')
  const persistence = join(root, 'sessions')
  if (reopen === undefined) await Promise.all([mkdir(checkout), mkdir(persistence)])
  process.env.DSH_HOME = join(root, 'dsh-home')
  // The preset's compaction row points at a real file with a file: URL, so
  // its health check and the `compaction` service are both genuine.
  const compactionStub = join(root, 'compaction-stub.mjs')
  await writeFile(compactionStub, realCompaction
    ? `export { default } from ${JSON.stringify(pathToFileURL(resolve(import.meta.dirname, '../../src/member-compaction-engine.ts')).href)}`
    : [
    "export const name = 'test-compaction'",
    "export function apply(scope) { scope.provide('compaction', { compactNow: async () => null, compactIfNeeded: async () => null }) }",
    '',
  ].join('\n'))
  // The team-member definition as one declarative row, the same shape the
  // shipped cordis.patch.yml declares; bare internal loader names resolve
  // through the self-linked node_modules.
  const teamMemberPlugins: PresetDefinition['plugins'] = [
    { id: 'member-context', name: '@contexera/dsh-agent-team/member-context' },
    { id: 'member-time-context', name: '@contexera/dsh-agent-team/member-time-context' },
    { id: 'team-tools', name: '@contexera/dsh-agent-team/tools' },
    ...(options?.productionToolRows === true ? [
      { id: 'tool-fs', name: '@deepseek-ai/dsh-tool-fs' },
      { id: 'tool-fs-search', name: '@deepseek-ai/dsh-tool-fs-search', config: { sampleOverCapGlobResults: false } },
      { id: 'tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } },
      // No production row mounts bare in this fixture (bash/pwsh need shell+shellEnv,
      // jobs needs attachController, skill needs skills, web needs web, fs needs fs),
      // so the non-declared row is this repository's own behavioural fixture.
      { id: 'extra-tool', name: pathToFileURL(join(import.meta.dirname, 'optional-row-fixture.mjs')).href },
    ] as PresetDefinition['plugins'] : []),
    { id: 'compaction', name: 'cordis:group', group: true, isolate: { compaction: true }, config: [
      { id: 'compaction-stub', name: pathToFileURL(compactionStub).href },
    ] },
  ]

  const ctx = new Context()
  // rc.1: preset health resolves package rows by walking node_modules above
  // ctx.baseUrl — point at this repository, where the harness and bundle
  // packages are linked, as a real profile install would.
  ctx.baseUrl = pathToFileURL(resolve(import.meta.dirname, '../../../')).href + '/'
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.group = Group
  provideWorkingDirectoryFixture(ctx)
  // The production fs rows declare `fs`/`subprocess` as host services; the opt-in
  // fixture mounts the same local providers the web bundle does.
  if (options?.productionToolRows === true) {
    await ctx.plugin(FsLocal, { cwd: root })
    await ctx.plugin(SubprocessLocal)
  }
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['mock'], adapter)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  // The shipped bundle installs the tool-source observation row FIRST in its
  // group (cordis.patch.yml), so every later registration carries its Loader
  // entry. The harness mirrors that order here: the catalog projector only
  // offers a global tool the observer proved.
  installToolSourceObservation(ctx)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const hostDefaultState = { current: options?.hostDefaultSelection ?? { provider: 'mock', model: 'mock' } }
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ ...hostDefaultState.current }) })
  const pressureState = { usageTokens: 0, bySession: new Map<string, number>(), failFor: new Set<string>(), realNodes: new Set<string>() }
  if (options?.realMeter === true) {
    // The real meter: `compactRegion` re-measures the surface itself and
    // validates its range against that measurement, so the one-node fake
    // cannot drive a migration.
    await ctx.plugin(TokenMeter)
  } else {
    ctx.provide('tokenMeter', { estimateMessage: () => 0, measure: (session: { id: string }): {
      totalTokens: number
      surfaceTokens: number
      logRevision: number
      baseline: { kind: 'estimated'; tokens: number }
      surfaceDeltaTokens: number
      nodes: { seq: number; tokens: number; heuristicTokens: number }[]
    } => {
      if (pressureState.failFor.has(session.id)) throw new Error('meter unavailable for this session')
      // One node at the head of the surface, so any retained prefix through an
      // anchor prices at the whole source's measured size - the shape the real
      // meter reports, and what the engine prices a return off. A Session opted
      // into `realNodes` prices every surface node instead: the real compaction
      // engine's range selection compares its priced surface against the
      // session's own, so it needs the aligned shape.
      const totalTokens = pressureState.bySession.get(session.id) ?? pressureState.usageTokens
      if (pressureState.realNodes.has(session.id)) {
        const surface = (session as unknown as { surface: { nodes: ReadonlyArray<number> } }).surface.nodes
        const perNode = surface.length === 0 ? 0 : Math.max(1, Math.floor(totalTokens / surface.length))
        return {
          logRevision: 0, baseline: { kind: 'estimated', tokens: totalTokens }, surfaceDeltaTokens: 0,
          totalTokens, surfaceTokens: perNode * surface.length,
          nodes: surface.map(seq => ({ seq, tokens: perNode, heuristicTokens: perNode })),
        }
      }
      return {
        logRevision: 0, baseline: { kind: 'estimated', tokens: totalTokens }, surfaceDeltaTokens: 0,
        totalTokens, surfaceTokens: totalTokens, nodes: [{ seq: 0, tokens: totalTokens, heuristicTokens: totalTokens }],
      }
    } })
  }
  // The generation swap's job guard reads the member-scoped jobs registry; a
  // writable fake keeps the service present.
  const jobsState: { jobs: Array<{ id: string; label: string; status: string; reported: boolean }> } = { jobs: [] }
  ctx.provide('jobs', { list: () => jobsState.jobs })
  // Persistence: either the shipped JSONL backend on the main Context (ordinary
  // journeys) or, for the M05/M06 unsaved-tail window, a public test-owned
  // adapter on the main Context over a REAL JSONL backend hosted in an
  // independent Context (see n02-seam.ts). Never both.
  let seam: SeamPersistence | undefined
  let seamBackend: Context | undefined
  if (persistenceBackend === 'jsonl') {
    if (options?.seamPersistence === true) {
      const backend = new Context()
      await backend.plugin(JsonlSessionPersistence, { root: persistence })
      seamBackend = backend
      const underlying = backend.sessionPersistence
      await ctx.plugin({
        name: 'n02-seam-persistence',
        apply(serviceCtx: Context) { seam = new SeamPersistence(serviceCtx, underlying) },
      })
    } else {
      await ctx.plugin(JsonlSessionPersistence, { root: persistence })
    }
  }
  // The real semantic request checkpoint (M04–M07): llm/stream awaits a full
  // `ctx.sessions.flush` before the downstream Adapter is constructed, and it
  // also flushes at `agent/pre-step`. Opt-in so ordinary journeys keep the bare
  // persistence behavior; a test may add its own gated/failing flush listener.
  if (options?.checkpointPolicy === true) await ctx.plugin(SessionCheckpointPolicy)
  await ctx.plugin(SessionTitle, { fallbackMaxWords: 5, fallbackMaxBytes: 40, maxTitleBytes: 80 })
  await ctx.plugin(TestablePresets, { default: 'team-member' })
  await ctx.plugin(AgentPresetPlugin, { id: 'team-member', plugins: teamMemberPlugins })
  await ctx.plugin(Storage)
  // A test-owned storageDomain seam: the programmatic Team mount consumes this
  // public facility, so a durable SQLite backend can replace the in-memory one
  // without touching Host routing or Harness internals. Only the ledger medium
  // changes; every other plugin is identical.
  const ledgerSqlitePath = storageBackend === 'sqlite' ? join(root, 'dsh-home', 'storages', 'agent_team.sqlite') : undefined
  if (ledgerSqlitePath === undefined) {
    ctx.storage.backend.register('memory', new MemoryStorageBackend())
  } else {
    await mkdir(dirname(ledgerSqlitePath), { recursive: true })
    ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: ledgerSqlitePath, journalMode: 'wal' }))
  }
  const facility = new DomainFacility(ctx, ledgerSqlitePath === undefined ? { backend: 'memory', routes: {} } : { backend: 'sqlite', routes: {} })
  ctx.storage.mount('domain', facility)
  ctx.provide('storageDomain', facility)
  const workspaceId = WorkspaceId('workspace:member-test')
  const archived: SessionId[] = []
  const archiveFailures = { remaining: 0 }
  const workspaces = (workspaceRegistryByRoot.get(root) ?? new Map([[workspaceId, { id: workspaceId, path: checkout, attachSession: async () => {} }]])) as Map<WorkspaceId, { id: WorkspaceId; path: string; attachSession: () => Promise<void> }>
  workspaceRegistryByRoot.set(root, workspaces as unknown as Map<string, { id: unknown; path: string; attachSession: () => Promise<void> }>)
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => workspaces.get(id),
    list: () => [...workspaces.values()],
    get archivedSessionIds(): readonly SessionId[] { return archived },
    archiveSession: async (sessionId: SessionId) => {
      if (archived.includes(sessionId)) return
      if (archiveFailures.remaining > 0) {
        archiveFailures.remaining -= 1
        throw new Error('workspace archive failed (test seam)')
      }
      archived.push(sessionId)
    },
  })
  const teamFiber = await ctx.plugin(AgentTeam,
    options?.ordinaryDelivery === undefined ? undefined : { ordinaryDelivery: options.ordinaryDelivery } as never)
  // Explicit, caller-owned normal cleanup. No automatic Vitest lifecycle or
  // medium deletion happens here; whoever boots decides when to dispose.
  const dispose = async () => {
    await ctx.fiber.dispose()
    // The seam's own write handles can be closed by disposing its backend
    // Context (the JSONL tracker's teardown closes every open handle).
    await seamBackend?.fiber.dispose()
    await facility.closeAll()
    await rm(root, { recursive: true, force: true })
  }
  return { ctx, workspaceId, root, checkout, workspaces, teamFiber, archived, archiveFailures, presets: ctx.agentPresets as TestablePresets, pressureState, jobsState, hostDefaultState, storageDomain: facility, ledgerSqlitePath, seam, seamBackend, dispose }
}

export async function waitFor<T>(probe: () => T | undefined, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined) return value
    if (Date.now() > deadline) throw new Error('waitFor: condition not met before the deadline')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

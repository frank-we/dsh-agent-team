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
interface AddressBindingRow { readonly currentSessionId: string; readonly state: string }
interface AddressLedgerFace { executionBindingOf(memberId: string, workspaceId: string): AddressBindingRow | undefined }
const addressBindingOf = (team: unknown, memberId: string, workspaceId: string): AddressBindingRow | undefined =>
  (team as { ledger: AddressLedgerFace }).ledger.executionBindingOf(memberId, workspaceId)
const addressSessionOf = (team: unknown, memberId: string, workspaceId: string): string => {
  const bound = addressBindingOf(team, memberId, workspaceId)
  if (bound === undefined) throw new Error(`Member '${memberId}' has no Binding in Workspace '${workspaceId}'`)
  return bound.currentSessionId
}
import { runProfile } from '@deepseek-ai/dsh/profile-boot'
import { loadLayeredEnv } from '@deepseek-ai/dsh-app-boot'
import { readFile, readdir, stat, chmod } from 'node:fs/promises'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { LlmModelInfo, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { readPluginInventory } from '@deepseek-ai/dsh-host-plugin-inventory'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session'
// N-1 narrow units, imported under the RENDERED sibling name (the parent's
// own convention for `__external-agent-team-n10-b35-support.ts`); the
// helpers' logic carries its own minimal unit test beside this file.
import { B35TargetCollector, errorBarrierHolds, recordAgentError, teamEntryIdentityHolds } from './__external-agent-team-n10-b35-error-capture.ts'
// The safe-stop oracle's raw ledger decode (dated 2026-11-12 replacement
// card): the child only collects rows and facts; the ONE judge lives beside
// the parent's import of the same module.
import { ROUTE_PAUSED_FRESH_FACT_REQUEST_ID } from './__external-agent-team-n10-b35-route-paused.ts'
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
/** The shipped crop marker a notice carries when a body exceeds its per-message budget (UTF-16 characters). */
const NOTIFICATION_TRUNCATION_MARKER = '[Message body truncated; use team_thread read for the full Message.]'
/** The shipped per-message notice body budget, in UTF-16 characters. */
const NOTIFICATION_BODY_MAX_CHARACTERS = 8 * 1024
/**
 * The two windows whose declared recovery outcome is the accurate safe stop,
 * a static branch by mode. `append-unflushed` is NOT one (issue 166): its
 * original medium proves zero effect, so its attempt closes as stopped.
 */
const PAUSED_WINDOWS: ReadonlySet<string> = new Set(['append', 'append-cold'])

/**
 * Read the ledger's operation rows read-only and decode each operation raw.
 * A read-only open cannot recover WAL state alone, so a failure is recorded
 * as a refusal, never as empty rows.
 */
function readLedgerOperations(path: string): { ok: true; rows: ReadonlyArray<unknown> } | { ok: false; reason: string } {
  try {
    const db = new DatabaseSync(path, { readOnly: true })
    const records = db.prepare('SELECT value FROM u_agent_team_operations ORDER BY rowid').all() as Array<{ value: string }>
    db.close()
    // R1: rows travel as RAW decoded operations; the ONE verifier does the only projection — this reader never flattens or drops fields.
    return { ok: true, rows: records.map(record => JSON.parse(record.value) as unknown) }
  } catch (error) {
    return { ok: false, reason: String(error) }
  }
}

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
    // Capacity rides resolveModel's nested context only: the Host's route
    // admission reads `context.contextWindow` and drops a top-level field.
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 128_000 } })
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

/**
 * N-I8-P2 (ar card message:403c6eea): the composition's Team rows are checked
 * PER ENTRY against the module the lane's patch DECLARES for that row, using
 * the Loader's ACTUAL current namespace — the staged public export each row
 * names, never the bundle's root entry standing in for every subpath. Rows
 * the patch declares as non-Team modules (the `cordis:group` scope builtin,
 * the Harness preset modules) are recorded but never demanded to be Team
 * modules. The verdict comes from the pure unit `teamEntryIdentityHolds`; a
 * refusal here hard-stops the child before any Member is created or driven.
 */
async function teamEntryCorrespondence(ctx: Awaited<ReturnType<typeof runProfile>>['ctx']): Promise<Record<string, unknown>> {
  const { readFile, realpath } = await import('node:fs/promises')
  const { pathToFileURL } = await import('node:url')
  const { createHash } = await import('node:crypto')
  const entries = [...ctx.loader.entries()] as unknown as Array<{
    id: string; moduleNamespace?: unknown
    options?: { name?: unknown }
  }>
  // N-I8-P2-2 (ar card message:a53b8f58): a Loader entry id is unique only
  // WITHIN its own EntryTree — the Harness base and the Team preset both
  // declare a row with id `compaction-basic`, so matching ids across trees
  // misattributed the Host's Harness row. The attribution comes from the
  // entry's OWN `options.name` (the module its own tree declares), never from
  // a same-named row in another tree.
  const TEAM_BUNDLE = '@contexera/dsh-agent-team'
  const stagedManifest = JSON.parse(readFileSync(join(
    process.env.N10_B35_ROOT ?? '', 'staged', TEAM_BUNDLE, 'package.json'), 'utf8')) as {
    exports?: Record<string, unknown>
  }
  // Structural row type matching the pure unit's TeamEntryIdentityRow — the
  // rendered sibling import stays a VALUE import only (the repo-side path
  // cannot typecheck from the worktree).
  const rows: Array<{
    entryId: unknown; declaredModule: unknown; isTeamRow: boolean; rowKind: string
    expectedUrl: unknown; actualUrl: unknown; namespaceMatches: unknown
    stagedFileSha256?: unknown; importReason?: unknown
  }> = []
  const stagedImport = async (declaredModule: string): Promise<{ url?: string; namespace?: unknown; sha256?: string; reason?: string }> => {
    // The staged public export the row names — resolved through the STAGED
    // bundle's own manifest, then imported by its REALPATH URL so the module
    // instance is the same one a staged load produces.
    const subpath = declaredModule === TEAM_BUNDLE ? '.'
      : `./${declaredModule.slice(TEAM_BUNDLE.length + 1)}`
    const declaration = stagedManifest.exports?.[subpath]
    const conditions = declaration !== null && typeof declaration === 'object' && !Array.isArray(declaration)
      ? declaration as { default?: unknown; import?: unknown } : undefined
    const target = typeof conditions?.default === 'string' ? conditions.default
      : typeof conditions?.import === 'string' ? conditions.import : undefined
    if (typeof target !== 'string') return { reason: `the staged manifest declares no runtime export for '${subpath}'` }
    const file = join(process.env.N10_B35_ROOT ?? '', 'staged', TEAM_BUNDLE, target)
    try {
      const realFile = await realpath(file)
      const url = pathToFileURL(realFile).href
      const namespace = await import(url)
      const sha256 = createHash('sha256').update(await readFile(realFile)).digest('hex')
      return { url, namespace, sha256 }
    } catch (error) {
      return { reason: String(error) }
    }
  }
  for (const entry of entries) {
    // The module THIS entry's own tree declares — a same-named id in another
    // tree is never its module.
    const declaredModule = typeof entry.options?.name === 'string' ? entry.options.name : undefined
    if (declaredModule === undefined) continue
    const isTeamRow = declaredModule === TEAM_BUNDLE || declaredModule.startsWith(`${TEAM_BUNDLE}/`)
    const record: {
      entryId: unknown; declaredModule: unknown; isTeamRow: boolean; rowKind: string
      expectedUrl: unknown; actualUrl: unknown; namespaceMatches: unknown
      stagedFileSha256?: unknown; importReason?: unknown
    } = {
      entryId: entry.id, declaredModule, isTeamRow,
      rowKind: isTeamRow ? 'team' : declaredModule === 'cordis:group' ? 'builtin'
        : declaredModule.startsWith('@deepseek-ai/') ? 'harness' : 'other',
      expectedUrl: undefined, actualUrl: undefined, namespaceMatches: undefined,
    }
    if (isTeamRow) {
      const loaded = await stagedImport(declaredModule)
      record.expectedUrl = loaded.url ?? null
      record.actualUrl = loaded.url ?? null
      record.stagedFileSha256 = loaded.sha256 ?? null
      record.namespaceMatches = loaded.namespace !== undefined && entry.moduleNamespace === loaded.namespace
      record.importReason = loaded.reason ?? null
    }
    rows.push(record)
  }
  stage('gate-rows-done')
  const verdict = teamEntryIdentityHolds(rows)
  // The Team preset's INTERNAL rows (inside the team-member preset tree) are
  // a SEPARATE evidence kind, read through the public registry API without
  // creating an Agent — they never substitute for Host-row identity above,
  // and Host rows never substitute for them. The registry is ISOLATED in the
  // team host group, so it is reached through the same public inject seam the
  // Client's Remote calls use — never by a cross-tree service fetch.
  let presetComposition: Record<string, unknown>
  // N-I8-P2-2 (ar card message:a53b8f58): the team-member preset's INTERNAL
  // composition is a SEPARATE evidence kind. At a PLAIN boot the isolated
  // registry's public read cannot be completed from this child: the inject
  // seam for the isolated `agentPresets` never invokes its callback (verified
  // through three seams — the group scope, the preset-registry entry ctx and
  // the team-host entry ctx — all block the process), and the declared-rows
  // API additionally awaits definition readiness unbounded. The gate records
  // this as an explicit, NON-HANGING unavailability evidence (never a
  // substitute for Host-row identity), and the mount-time composition read
  // stays pending ar's seam ruling.
  presetComposition = {
    ok: false,
    reasons: ['preset composition not read at plain boot: the isolated registry inject seam does not resolve from the child (see N-I8-P2-2 ruling follow-up)'],
    attempts: ['group-scope inject', 'preset-registry entry ctx inject', 'team-host entry ctx inject'],
  }
  // The GATE is the Host-row identity (and, in the caller, the JSONL
  // correspondence). The preset-composition evidence rides the report as its
  // own kind — its plain-boot unavailability never gates the run, and Host
  // rows never substitute for it.
  return {
    ok: verdict.ok,
    ...(verdict.ok ? { checked: verdict.checked, teamRows: verdict.teamRows } : { reasons: verdict.reasons }),
    rows,
    presetComposition,
  }
}

/**
 * N-I8 (ar card message:71f1f552): after the REAL Loader has imported the
 * composition, check that the `session-persistence-jsonl` entry's CURRENT
 * module namespace IS the official module this child imported
 * (`@deepseek-ai/dsh-session-persistence-jsonl`) — identity of the namespace
 * object itself, never inferred from a package directory's existence. A
 * mismatch means the running composition loaded a second copy (e.g. source
 * beside the built lib) and the window's writer evidence would not belong to
 * the imported reader's module family.
 */

/** The staged bundle manifest for the member-mount gate's base checks. */
function stagedManifestForGate(): { exports?: Record<string, unknown> } {
  return JSON.parse(readFileSync(join(
    process.env.N10_B35_ROOT ?? '', 'staged', '@contexera/dsh-agent-team', 'package.json'), 'utf8')) as {
    exports?: Record<string, unknown>
  }
}

function jsonlProviderCorrespondence(ctx: Awaited<ReturnType<typeof runProfile>>['ctx']): Record<string, unknown> {
  const entries = [...ctx.loader.entries()] as unknown as Array<{
    id: string; moduleNamespace?: unknown; disabled?: boolean
  }>
  const jsonlEntries = entries.filter(entry => entry.id.includes('session-persistence-jsonl'))
  const official = JsonlPersistence as unknown
  return {
    entryIds: jsonlEntries.map(entry => entry.id),
    officialModuleUrl: import.meta.resolve('@deepseek-ai/dsh-session-persistence-jsonl'),
    currentNamespaceCorresponds: jsonlEntries.length > 0
      && jsonlEntries.every(entry => entry.moduleNamespace === official),
    checked: jsonlEntries.length,
  }
}

/**
 * N-I8-P1 (ar card message:ff2da16b): the child's own artifact identity — the
 * public exports this child actually resolves, recorded as RESOLVED URLs with
 * the export realpath, the owning package name/version and the file digest,
 * each re-checked against the lane's own verbatim mapping records
 * (`N10_B35_ARTIFACT_MAP`). Resolution only: no Host, no Session, no store
 * access. The self-guard REFUSES: a non-file URL, any resolution that is not
 * exactly the mapped built runtime file (a source tree, a declaration surface
 * or a package root), an unreadable file, and a runtime package version
 * mismatch. Physical paths are decoded with `fileURLToPath`, never
 * `URL.pathname`.
 */
async function artifactIdentity(): Promise<Record<string, unknown>> {
  const { createHash } = await import('node:crypto')
  const { readFile } = await import('node:fs/promises')
  const { fileURLToPath } = await import('node:url')
  const mapRaw = process.env.N10_B35_ARTIFACT_MAP
  let map: { records?: Array<{ specifier?: unknown; packageName?: unknown; version?: unknown; file?: unknown; sha256?: unknown; staged?: unknown }> } = {}
  try {
    map = mapRaw === undefined ? {} : JSON.parse(mapRaw) as typeof map
  } catch (error) {
    return { ok: false, reason: `the lane artifact map is unreadable: ${String(error)}`, refusals: ['artifact map unreadable'] }
  }
  const records = Array.isArray(map.records) ? map.records : []
  const modules: Record<string, unknown> = {}
  const refusals: string[] = []
  for (const record of records) {
    const specifier = typeof record.specifier === 'string' ? record.specifier : undefined
    if (specifier === undefined) {
      refusals.push('a mapping record carries no specifier')
      continue
    }
    let resolved: string | undefined
    try {
      resolved = import.meta.resolve(specifier)
    } catch (error) {
      modules[specifier] = { resolved: false, reason: String(error) }
      refusals.push(`${specifier}: unresolved (${String(error)})`)
      continue
    }
    if (!resolved.startsWith('file:')) {
      modules[specifier] = { resolved: true, url: resolved, refusal: 'not a file URL' }
      refusals.push(`${specifier}: resolved to a non-file URL (${resolved})`)
      continue
    }
    const physical = fileURLToPath(resolved)
    const expected = typeof record.file === 'string' ? record.file : undefined
    const entry: Record<string, unknown> = {
      resolved: true, url: resolved, physical, expectedFile: expected,
      packageName: record.packageName, expectedVersion: record.version,
      staged: record.staged === true,
    }
    if (expected !== undefined && physical !== expected) {
      // A resolution that is not exactly the mapped built file — a source
      // tree, a declaration surface or a package root — is refused, whatever
      // its shape.
      entry.refusal = 'resolved away from the mapped built runtime file'
      refusals.push(`${specifier}: resolved to ${physical}, not the mapped built file ${expected}`)
    }
    try {
      const raw = await readFile(physical)
      entry.sha256 = createHash('sha256').update(raw).digest('hex')
      entry.size = raw.length
      if (typeof record.sha256 === 'string' && entry.sha256 !== record.sha256) {
        entry.refusal = 'the loaded file digest differs from the mapped record'
        refusals.push(`${specifier}: file digest ${String(entry.sha256)} differs from the mapped record ${String(record.sha256)}`)
      }
    } catch (error) {
      entry.refusal = 'the loaded file is unreadable'
      refusals.push(`${specifier}: mapped file unreadable (${String(error)})`)
    }
    if (typeof expected === 'string') {
      // The owning manifest is the NEAREST package.json above the mapped
      // file — for the staged Team bundle that is the staged root manifest,
      // for a Harness package its own package root.
      let manifestDir = physical
      let manifestPath: string | undefined
      for (;;) {
        const parent = manifestDir.replace(/\/[^/]+$/, '')
        if (parent === manifestDir) break
        const candidate = `${parent}/package.json`
        if (await readFile(candidate).then(() => true, () => false)) { manifestPath = candidate; break }
        manifestDir = parent
      }
      try {
        if (manifestPath === undefined) throw new Error('no owning package.json above the mapped file')
        const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { name?: unknown; version?: unknown }
        entry.owningManifest = manifestPath
        entry.loadedPackageName = manifest.name
        entry.loadedVersion = manifest.version
        if (manifest.name !== record.packageName || manifest.version !== record.version) {
          entry.refusal = 'the runtime package name/version differs from the mapped record'
          refusals.push(`${specifier}: runtime package ${String(manifest.name)}@${String(manifest.version)} differs from the mapped ${String(record.packageName)}@${String(record.version)}`)
        }
      } catch (error) {
        entry.refusal = 'the owning package manifest is unreadable'
        refusals.push(`${specifier}: owning package manifest unreadable (${String(error)})`)
      }
    }
    modules[specifier] = entry
  }
  // The shipped Session-format zstd frame scanner stays the ONE disclosed
  // source-only, pure physical-frames observer; the exact-key mapping above
  // must not make it a runtime backend dependency and must not widen that
  // exception. It is recorded for transparency only and is never evidence of
  // which backend the RUNNING composition loaded (that is this table's job).
  return {
    policy: { tsconfig: process.env.TSX_TSCONFIG_PATH ?? process.env.N10_B35_TSX_TSCONFIG ?? null, tsxImport: process.env.N10_B35_TSX_IMPORT ?? null },
    modules,
    scannerPurpose: 'source-only physical-frame observation; never the running backend, never widened by the mapping',
    ok: refusals.length === 0 && records.length > 0,
    refusals,
  }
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
  // N-I8-P2 (ar card message:403c6eea): the observer verifies its OWN reader
  // identity BEFORE touching the original stores — the shipped public reader
  // must resolve to the lane's mapped built file, or the read is refused
  // without any store access at all.
  const readerIdentity = await artifactIdentity()
  if (readerIdentity.ok !== true) {
    return {
      ok: false,
      reason: 'the observer refused to read the original stores: its reader identity is not qualified (see artifactIdentity)',
      artifactIdentity: readerIdentity,
    }
  }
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
  // or activate anything. WAL is read from its own file identity. The
  // safe-stop oracle needs the ORIGINAL rows as the observer saw them, so the
  // operation records are decoded read-only alongside the table counts.
  let tables: Record<string, number> = {}
  let operations: ReturnType<typeof readLedgerOperations> = { ok: false, reason: 'not read' }
  let sqliteRead: string = 'ok'
  try {
    const db = new DatabaseSync(ledger, { readOnly: true })
    const found = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
    for (const table of found) {
      tables[table.name] = (db.prepare(`SELECT count(*) AS n FROM "${table.name}"`).get() as { n: number }).n
    }
    db.close()
    operations = readLedgerOperations(ledger)
  } catch (error) {
    // A SIGKILL can leave WAL state a read-only open cannot recover without
    // writing a -shm file. Record the limit rather than pretending the read.
    sqliteRead = `read-only open: ${String(error)}`
    operations = { ok: false, reason: sqliteRead }
  }
  return {
    ok: true, role, sqliteRead,
    // N-I8-P2: the identity was already gated BEFORE any store access above;
    // the same verified facts ride the report (no second resolution).
    artifactIdentity: readerIdentity,
    ledger: { path: ledger, ...ledgerIdentity, wal: walIdentity ?? null, tables, operations },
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
  // N-I8-P2 (ar card message:403c6eea): the child's own artifact identity is a
  // real gate — an unusable artifact map, a source-tree resolution, an
  // unreadable file or a version mismatch REFUSES the run HERE, before any
  // Host/Session exists, with a non-zero exit. It is never a report-only
  // false.
  const identity = await artifactIdentity()
  if (identity.ok !== true) {
    process.stderr.write(`b35 source gate (pre-boot): the artifact identity is not qualified: ${JSON.stringify(identity)}\n`)
    process.stdout.write(`${JSON.stringify({ role, mode, ok: false, refused: 'pre-boot artifact identity', artifactIdentity: identity })}\n`)
    process.exit(1)
  }
  const { ctx } = await runProfile({
    environment: loadLayeredEnv('dsh'),
    profile,
    patchFiles: [],
    args: [],
  })
  // N-I8-P2: after the REAL Loader, the composition's own JSONL entry and
  // every Team staged row are identity-gated BEFORE any Member is created,
  // driven, or fault-injected. A refusal here exits non-zero — a source error
  // is never merely a false field inside an otherwise-green report. The Team
  // scope is derived ONCE here and shared with the later flow.
  const scope = await teamScope(ctx)
  stage('gate-scope-done')
  const jsonlCorr = jsonlProviderCorrespondence(ctx)
  const entryCorr = await teamEntryCorrespondence(ctx)
  stage('gate-entries-done')
  if (jsonlCorr.currentNamespaceCorresponds !== true || entryCorr.ok !== true) {
    process.stderr.write(`b35 source gate (post-Loader): jsonl=${JSON.stringify(jsonlCorr)} teamEntries=${JSON.stringify(entryCorr)}\n`)
    process.stdout.write(`${JSON.stringify({ role, mode, ok: false, refused: 'post-Loader module identity', jsonlProviderCorrespondence: jsonlCorr, teamEntryCorrespondence: entryCorr })}\n`)
    process.exit(1)
  }
  const report: Record<string, unknown> = {
    role, mode, ok: true,
    artifactIdentity: identity,
    // N-I8: the loaded composition's jsonl entry must BE the official module
    // this child imported — checked against the real Loader's namespace.
    jsonlProviderCorrespondence: jsonlCorr,
    // N-I8-P2: the composition's Team rows are identity-gated PER ENTRY, each
    // against its own staged public export.
    teamEntryCorrespondence: entryCorr,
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
  let memberId: string
  if (recovery) {
    const projects = scope.agentTeam.view({ workspaceId: workspaceId as never }).projects as ReadonlyArray<{ projectRef: string }>
    const foundProject = projects[0]
    if (foundProject === undefined) throw new Error('the original Project is missing from the ledger')
    projectRef = foundProject.projectRef
    const statuses = scope.agentTeam.members({ workspaceId: workspaceId as never }) as ReadonlyArray<{
      member: { memberId: string }; availability?: string
    }>
    const foundMember = statuses.find(status =>
      addressBindingOf(scope.agentTeam, String(status.member.memberId), String(workspaceId)) !== undefined)
    if (foundMember === undefined) throw new Error('the original Member is missing from the ledger')
    sessionId = addressSessionOf(scope.agentTeam, String(foundMember.member.memberId), String(workspaceId)) as never
    memberId = String(foundMember.member.memberId)
    report.reusedOriginalProject = projectRef
    report.reusedOriginalMember = String(sessionId)
    if (ctx.agents.get(sessionId as never) === undefined) {
      // A planned restart of the Member runtime reads the original durable
      // Session; the shipped recovery operation is invoked through the same
      // group scope the Client's Remote call uses.
      report.memberRestartStatus = await scope.agentTeam.recoverMember({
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
    sessionId = addressSessionOf(scope.agentTeam, String(member.status.member.memberId), String(workspaceId)) as never
    memberId = String(member.status.member.memberId)
  }
  const agent = ctx.agents.get(sessionId)
  report.memberSession = String(sessionId)
  report.memberId = memberId
  report.projectRef = String(projectRef)
  report.memberSessionLive = agent !== undefined

  // N-Final (ar card message:7de87964): the I06 refusal path must fire BEFORE
  // any Agent.ctx composition read — the exact I06 trigger is a corrupted
  // original Session that the public recoverMember did not resume, so no
  // Agent exists and reading `agent!.ctx` would crash the refusal branch with
  // a TypeError. The exit reuses the ORIGINAL report (home/sessions/original
  // Project/Member bindings), keeps ok=false with freshBatches=0, drives no
  // new fact or model, fabricates no history, and exits 0 after the stdout
  // flush. The public recoverMember's own return status rides the report for
  // refusal-causality review; nothing is invented. A producer without its
  // Agent still hard-fails below; a present Agent keeps the full composition
  // gate, and a genuinely unqualified registry/source/composition still exits
  // 1 — no gate refusal is laundered into an I06 pass.
  if (recovery && agent === undefined) {
    stage('recovery-no-agent-refused')
    process.stdout.write(`${JSON.stringify({
      ...report, ok: false,
      reason: 'the fresh installed Host refused to rederive from an unreadable stored Session: no Member Session resumed',
      freshBatches: 0,
    })}\n`, () => process.exit(0))
    return
  }

  // N-I8-P2-3 (ar card message:5c2c6c4c): the Team preset's ACTUAL
  // composition is read at its first verifiable point — after the REAL Member
  // mounted, before any ② target input or fault injection. The registry comes
  // from the Team Host entry's ACTIVE fiber ctx (`get('agentPresets')`, the
  // same isolate) — no new inject fiber, no root global registry, and the
  // sync reads (`composedPreset`, `inspectCompositions`) never await a
  // Context/Service object. Hard checks: the exact team-member revision is
  // non-empty, every Team-own module resolves per its reported base to THIS
  // world's staged build, and the revision leaked no services. Producer and
  // fresh recovery BOTH carry this result; a missing or wrong-scope read
  // stops the run before the fault input.
  const hostEntry = ([...ctx.loader.entries()] as unknown as Array<{
    id: string; fiber?: { ctx?: { get(name: string): unknown } }
  }>).find(entry => entry.id.includes('contexera-agent-team-host'))
  const registry = (hostEntry?.fiber?.ctx as unknown as
    { get(name: string): { composedPreset(ctx: unknown): string | undefined; inspectCompositions(ctx: unknown): Array<{ id: string; modules: ReadonlyArray<{ moduleName: string; baseUrl?: string; useHostBase: boolean }>; leakedServices: readonly string[] }> } | undefined } | undefined)
    ?.get('agentPresets')
  let memberPresetComposition: Record<string, unknown>
  if (registry === undefined) {
    memberPresetComposition = {
      ok: false,
      reasons: ["the Team Host entry's active fiber exposes no 'agentPresets' registry at member mount"],
    }
  } else {
    try {
      const revision = registry.composedPreset(agent!.ctx)
      const inspections = registry.inspectCompositions(agent!.ctx)
      const own = inspections.find(row => row.id === 'team-member')
      const teamModules = (own?.modules ?? []).filter(row =>
        row.moduleName === '@contexera/dsh-agent-team' || row.moduleName.startsWith('@contexera/dsh-agent-team/'))
      const stagedRoot = realpathSync(join(process.env.N10_B35_ROOT ?? '', 'staged', '@contexera/dsh-agent-team'))
      const resolutionReasons: string[] = []
      const worldRootReal = realpathSync(process.env.N10_B35_ROOT ?? '')
      for (const row of teamModules) {
        const subpath = row.moduleName === '@contexera/dsh-agent-team' ? '.'
          : `./${row.moduleName.slice('@contexera/dsh-agent-team/'.length)}`
        // The runtime file the STAGED manifest declares for this subpath.
        const declaration = stagedManifestForGate()?.exports?.[subpath]
        const conditions = declaration !== null && typeof declaration === 'object' && !Array.isArray(declaration)
          ? declaration as { default?: unknown; import?: unknown } : undefined
        const target = typeof conditions?.default === 'string' ? conditions.default
          : typeof conditions?.import === 'string' ? conditions.import : undefined
        if (typeof target !== 'string') {
          resolutionReasons.push(`${row.moduleName}: the staged manifest declares no runtime export for '${subpath}'`)
          continue
        }
        // N-I8-P2-4 (ar card message:b635e475): the base check verifies the
        // ACTUAL RESOLUTION, not a path-string containment — decode the
        // reported file-URL base, require it to belong to this world, resolve
        // the subpath export from THAT base through the public package
        // exports, take the realpath, and require it to EQUAL the staged
        // manifest's corresponding runtime file. The profile's bundle symlink
        // is evidence only through this per-export resolution, never by a
        // root-symlink shortcut.
        if (row.baseUrl === undefined) {
          resolutionReasons.push(`${row.moduleName}: no reported base to resolve from`)
          continue
        }
        let baseDir: string
        try {
          baseDir = fileURLToPath(row.baseUrl)
        } catch {
          resolutionReasons.push(`${row.moduleName}: its reported base ${row.baseUrl} is not a decodable file URL`)
          continue
        }
        let baseReal: string
        try {
          baseReal = realpathSync(baseDir)
        } catch {
          resolutionReasons.push(`${row.moduleName}: its reported base ${row.baseUrl} does not exist`)
          continue
        }
        if (baseReal !== worldRootReal && !baseReal.startsWith(worldRootReal + '/')) {
          resolutionReasons.push(`${row.moduleName}: its reported base ${row.baseUrl} is outside this world`)
          continue
        }
        try {
          const resolvedManifestPath = join(baseReal, 'node_modules', '@contexera/dsh-agent-team', 'package.json')
          const resolvedManifest = JSON.parse(readFileSync(resolvedManifestPath, 'utf8')) as { exports?: Record<string, unknown> }
          const resolvedDeclaration = resolvedManifest.exports?.[subpath]
          const resolvedConditions = resolvedDeclaration !== null && typeof resolvedDeclaration === 'object' && !Array.isArray(resolvedDeclaration)
            ? resolvedDeclaration as { default?: unknown; import?: unknown } : undefined
          const resolvedTarget = typeof resolvedConditions?.default === 'string' ? resolvedConditions.default
            : typeof resolvedConditions?.import === 'string' ? resolvedConditions.import : undefined
          if (typeof resolvedTarget !== 'string') {
            resolutionReasons.push(`${row.moduleName}: the manifest at its reported base declares no runtime export for '${subpath}'`)
            continue
          }
          const resolvedFile = realpathSync(join(baseReal, 'node_modules', '@contexera/dsh-agent-team', resolvedTarget))
          const stagedFile = realpathSync(join(stagedRoot, target))
          if (resolvedFile !== stagedFile) {
            resolutionReasons.push(`${row.moduleName}: resolved from its base to ${resolvedFile}, not this world's staged runtime file ${stagedFile}`)
          }
        } catch (error) {
          resolutionReasons.push(`${row.moduleName}: resolution from its reported base failed (${String(error)})`)
        }
      }
      const holds = revision === 'team-member' && own !== undefined
        && own.leakedServices.length === 0 && resolutionReasons.length === 0
      memberPresetComposition = {
        ok: holds,
        revision: revision ?? null,
        teamModuleCount: teamModules.length,
        teamModules: teamModules.map(row => ({ moduleName: row.moduleName, baseUrl: row.baseUrl ?? null, useHostBase: row.useHostBase })),
        leakedServices: own?.leakedServices ?? null,
        reasons: [
          ...(revision === 'team-member' ? [] : [`the Agent's exact revision is ${String(revision)}, not 'team-member'`]),
          ...(own === undefined ? ['no team-member inspection was retained at member mount'] : []),
          ...(own !== undefined && own.leakedServices.length > 0 ? [`the revision leaked ${own.leakedServices.length} service(s)`] : []),
          ...resolutionReasons,
        ],
      }
    } catch (error) {
      memberPresetComposition = { ok: false, reasons: [`the member-mount composition read failed: ${String(error)}`] }
    }
  }
  if (memberPresetComposition.ok !== true) {
    stage('gate-member-preset-refused')
    process.stderr.write(`b35 source gate (member mount): the preset composition is not qualified: ${JSON.stringify(memberPresetComposition)}\n`)
    process.stdout.write(`${JSON.stringify({
      role, mode, ok: false, refused: 'member-mount preset composition', memberPresetComposition,
    })}\n`)
    process.exit(1)
  }
  report.memberPresetComposition = memberPresetComposition

  const events = (): ReadonlyArray<{ type: string; data?: unknown }> =>
    agent === undefined ? [] : agent.session.ownEvents() as unknown as ReadonlyArray<{ type: string; data?: unknown }>
  const noticeAdmissions = (): number => events().filter(event => event.type === 'user/message'
    && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).length

  if (recovery) {
    stage('recovery-before-view')
    // (The I06 no-Agent refusal now fires before the composition gate above;
    // this block only runs with a live Member runtime.) The outcome is
    // declared per window by PAUSED_WINDOWS: the resumed windows wait for one
    // fresh batch; the two stopped windows wait for the accurate safe stop.
    stage('recovery-before-fresh-fact')
    const before = noticeAdmissions()
    const adapterBefore = adapter.requests
    // R4: the evidence boundary, frozen BEFORE the fresh fact.
    const boundarySeq = Math.max(-1, ...events().map(event => event.seq ?? -1))
    const freshFact = await scope.agentTeam.startThread({
      requestId: ROUTE_PAUSED_FRESH_FACT_REQUEST_ID as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker the post-recovery external fact',
    })
    if (PAUSED_WINDOWS.has(mode)) {
      // Safe-stop branch (R1–R6): ONE absolute deadline covers pause wait, idle,
      // Host drain and convergence; any timeout/refusal is a DEVICE FAILURE.
      const deadline = Date.now() + 30_000
      let deviceFailed: string | undefined
      let operations: ReturnType<typeof readLedgerOperations> = readLedgerOperations(world.ledger)
      const hasPauseRow = (read: ReturnType<typeof readLedgerOperations>): boolean => read.ok === true
        && read.rows.some(row => (row as { kind?: unknown }).kind === 'team/route-admission-paused')
      while (!hasPauseRow(operations)) {
        if (Date.now() > deadline) {
          deviceFailed = 'the durable route pause was not observable within the shared budget'
          break
        }
        await new Promise(resolve => setTimeout(resolve, 250))
        operations = readLedgerOperations(world.ledger)
      }
      // One helper: every remaining step races the SAME shared deadline; a hang is a device timeout.
      const bounded = async (what: string, step: () => Promise<void>): Promise<void> => {
        const remaining = deadline - Date.now()
        if (remaining <= 0) { deviceFailed = `${what} exceeded the shared budget`; return }
        let timer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            step(),
            new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} timed out`)), remaining) }),
          ])
        } catch (error) { deviceFailed = `${what} failed: ${String(error)}` }
        finally { if (timer !== undefined) clearTimeout(timer) }
      }
      if (deviceFailed === undefined) {
        stage('recovery-route-paused-observed')
        await bounded('the Agent idle wait', () => agent!.whenIdle())
        if (deviceFailed === undefined) {
            await bounded('the route writer drain', () =>
            (scope.agentTeam as unknown as { drainRouteWriters(): Promise<void> }).drainRouteWriters())
        }
        if (deviceFailed === undefined) {
              const sample = (): { admissions: number; adapter: number; ledgerRows: number } | string => {
            const current = readLedgerOperations(world.ledger)
            return current.ok === true
              ? { admissions: noticeAdmissions(), adapter: adapter.requests, ledgerRows: current.rows.length }
              : `the ledger read failed during convergence: ${current.reason}`
          }
          const firstSample = sample()
          if (typeof firstSample === 'string') deviceFailed = firstSample
          else {
            let previous = firstSample
            let stableSamples = 0
            while (stableSamples < 3 && deviceFailed === undefined) {
              if (Date.now() > deadline) {
                deviceFailed = 'the observation did not converge within the shared budget'
                break
              }
              await new Promise(resolve => setTimeout(resolve, 500))
              const current = sample()
              if (typeof current === 'string') { deviceFailed = current; break }
              stableSamples = current.admissions === previous.admissions
                && current.adapter === previous.adapter && current.ledgerRows === previous.ledgerRows
                ? stableSamples + 1 : 0
              previous = current
            }
          }
        }
      }
      const finalOperations = deviceFailed === undefined ? readLedgerOperations(world.ledger) : operations
      let routeApplication: unknown
      let memberDiagnostics: unknown
      let originalDebt: unknown
      let newFact: Record<string, unknown> | undefined
      let sessionEventsAfter: unknown
      let finalFlushBounded: unknown
      let convergence: Record<string, unknown> = { completed: false, reason: deviceFailed ?? 'not run' }
      if (deviceFailed === undefined) {
        routeApplication = (scope.agentTeam.memberModelTarget({
          memberId: memberId as never, workspaceId: workspaceId as never,
        }) as { application?: unknown }).application
        memberDiagnostics = (scope.agentTeam.members({ workspaceId: workspaceId as never }) as ReadonlyArray<{
          member: { memberId: string }; diagnostic?: unknown
        }>).map(entry => {
          const bound = addressBindingOf(scope.agentTeam, String(entry.member.memberId), String(workspaceId))
          return {
            ...(bound === undefined ? {} : { sessionId: bound.currentSessionId }),
            diagnostic: entry.diagnostic ?? null,
          }
        })
        const inbox = scope.agentTeam.inboxForAgent(agent!, { workspaceId: workspaceId as never }) as {
          items?: ReadonlyArray<{ thread?: { threadRef?: unknown }; unreadCount?: unknown }>
        }
        const frozenDebtThreadRef = process.env.N10_B35_DEBT_THREAD_REF ?? ''
        const debtItem = inbox.items?.find(item => frozenDebtThreadRef !== ''
          && item.thread?.threadRef === frozenDebtThreadRef)
        const factThreadRef = String((freshFact as { thread?: { threadRef?: string } }).thread?.threadRef ?? '')
        const factItem = inbox.items?.find(item => item.thread?.threadRef === factThreadRef)
        const debtAnchorRow = debtItem === undefined || operations.ok !== true ? undefined : operations.rows
          .find(row => (row as { kind?: unknown }).kind === 'team/thread-started'
            && (row as { data?: { thread?: { threadRef?: unknown } } }).data?.thread?.threadRef === debtItem.thread?.threadRef)
        const debtAnchorRef = debtAnchorRow === undefined ? ''
          : String((debtAnchorRow as { data?: { anchor?: { messageRef?: unknown } } }).data?.anchor?.messageRef ?? '')
        originalDebt = debtItem === undefined
          ? { found: false, threadRef: null, messageRef: null, unreadCount: 0 }
          : {
              found: true,
              threadRef: String(debtItem.thread?.threadRef ?? ''),
              messageRef: debtAnchorRef,
              unreadCount: debtItem.unreadCount,
            }
        newFact = {
          found: factItem !== undefined,
          threadRef: factThreadRef,
          messageRef: String((freshFact as { message?: { messageRef?: string } }).message?.messageRef ?? ''),
          unreadCount: factItem === undefined ? 0 : factItem.unreadCount,
          workspaceId: String(workspaceId),
          projectRef: String(projectRef),
          requestId: ROUTE_PAUSED_FRESH_FACT_REQUEST_ID,
        }
        const allEvents = events()
        sessionEventsAfter = allEvents
          .filter(event => (event.seq ?? 0) > boundarySeq)
          .map(event => ({ seq: event.seq ?? null, type: event.type }))
        convergence = { completed: true }
      }
      if (deviceFailed !== undefined) {
        stage('recovery-safe-stop-device-failed')
        process.stdout.write(`${JSON.stringify({
          ...report, ok: false,
          reason: deviceFailed,
          convergence,
          adapterRequestsBefore: adapterBefore, adapterRequestsAfter: adapter.requests,
          admissionsBefore: before, admissionsAfter: noticeAdmissions(),
          ledgerOperations: finalOperations,
        })}\n`, () => process.exit(0))
        return
      }
      // The tail flush: same deadline, BEFORE the final report, real return recorded.
      let flushReturnValue: unknown
      try {
        await bounded('the final evidence flush', async () => {
          flushReturnValue = await ctx.sessions.flush(agent!.session)
        })
      } catch (error) { finalFlushBounded = `failed: ${String(error)}` }
      if (deviceFailed === undefined) {
        finalFlushBounded = flushReturnValue === true || `the final flush returned ${String(flushReturnValue)}, not true`
        if (finalFlushBounded !== true) deviceFailed = String(finalFlushBounded)
      }
      if (deviceFailed !== undefined) {
        stage('recovery-safe-stop-device-failed')
        process.stdout.write(`${JSON.stringify({
          ...report, ok: false,
          reason: deviceFailed,
          convergence, finalFlushBounded,
          adapterRequestsBefore: adapterBefore, adapterRequestsAfter: adapter.requests,
          admissionsBefore: before, admissionsAfter: noticeAdmissions(),
          ledgerOperations: finalOperations,
        })}\n`, () => process.exit(0))
        return
      }
      const noticeAdmissionsFinal = noticeAdmissions()
      report.admissionsBefore = before
      report.admissionsAfter = noticeAdmissionsFinal
      report.outcome = 'route-paused'
      report.routePaused = {
        memberSession: String(sessionId), memberId,
        freshFactRef: newFact!.threadRef, freshFactMessageRef: newFact!.messageRef,
        freshFactWorkspaceId: newFact!.workspaceId, freshFactProjectRef: newFact!.projectRef,
        originalDebt,
        newFactUnread: newFact!.unreadCount,
        routeApplication, memberDiagnostics,
        adapterRequestsBefore: adapterBefore, adapterRequestsAfter: adapter.requests,
        admissionsBefore: before, admissionsAfter: noticeAdmissionsFinal,
        sessionEventsAfter,
        convergence, finalFlushBounded,
        ledgerPath: world.ledger, sessionsPath: world.sessions,
      }
      // R1: the rows travel as RAW operations; the verifier does the only decode. The report is the completion point.
      report.ledgerOperations = { ok: true, rows: (finalOperations as { rows: ReadonlyArray<unknown> }).rows }
      report.freshBatches = noticeAdmissionsFinal - before
      process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(0))
      return
    }
    await waitFor('the fresh notice admitted after recovery', () => noticeAdmissions() > before)
    stage('recovery-fresh-notice-admitted')
    await agent!.whenIdle()
    report.outcome = 'resumed'
    report.admissionsBefore = before
    report.admissionsAfter = noticeAdmissions()
    report.freshBatches = noticeAdmissions() - before
    if (mode === 'append-unflushed') {
      const freshNotices = events().filter(event => event.type === 'user/message'
        && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).slice(before)
      report.routeOperations = readLedgerOperations(world.ledger)
      report.freshFact = {
        threadRef: String((freshFact as { thread?: { threadRef?: unknown } }).thread?.threadRef ?? ''),
        messageRef: String((freshFact as { message?: { messageRef?: unknown } }).message?.messageRef ?? ''),
      }
      report.freshNotices = freshNotices.map((notice, index) => {
        const data = (notice.data ?? {}) as { source?: { teamFacts?: Record<string, unknown> } }
        const teamFacts = data.source?.teamFacts ?? {}
        const factRefs = Array.isArray(teamFacts.factRefs) ? (teamFacts.factRefs as ReadonlyArray<string>) : []

        const bodies = Array.isArray(teamFacts.messages)
          ? (teamFacts.messages as ReadonlyArray<{ messageRef?: string; bodyDigest?: string
            start?: number; end?: number; total?: number }>).map(message => ({
              messageRef: message.messageRef ?? '', bodyDigest: message.bodyDigest ?? '',
              start: message.start ?? null, end: message.end ?? null, total: message.total ?? null }))
          : []
        return { index, seq: notice.seq ?? null, lane: teamFacts.lane ?? null, batch: teamFacts.batch ?? null,
          factRefs, factRefCount: factRefs.length, bodies }
      })
    }
    // The recovery window's own activations, one binding each (re 5663: the
    // whole-Session admission count never substitutes for the per-window
    // bounded-hint rule). Debts that were never settled may lawfully come back
    // here; which refs were settled-rendered is decided by the parent against
    // the producer's per-notice factRefs.
    if (mode === 'omission') {
      const freshFactRef = String((freshFact as { message?: { messageRef?: string } }).message?.messageRef ?? '')
      const followedThreadRef = String((report.omissionThreads as { followedThreadRef?: string } | undefined)?.followedThreadRef ?? '\u0000')
      report.recoverySession = String(sessionId)
      report.freshNotices = events().filter(event => event.type === 'user/message'
        && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).slice(before).map((notice, index) => {
        const data = (notice.data ?? {}) as { content?: unknown; source?: { teamFacts?: Record<string, unknown> } }
        const teamFacts = data.source?.teamFacts ?? {}
        const text = Array.isArray(data.content)
          ? data.content.map(part => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text'
            ? String((part as { text?: string }).text ?? '') : '').join('')
          : String(data.content ?? '')
        const omissions = Array.isArray(teamFacts.omissions) ? (teamFacts.omissions as ReadonlyArray<string>) : []
        const factRefs = Array.isArray(teamFacts.factRefs) ? (teamFacts.factRefs as ReadonlyArray<string>) : []
        return {
          index, seq: notice.seq ?? null, time: notice.time ?? null,
          lane: teamFacts.lane ?? null, batch: teamFacts.batch ?? null, hintCutoff: teamFacts.hintCutoff ?? null,
          textDigest: teamFacts.textDigest ?? null,
          factRefCount: factRefs.length, factRefs, omissionCount: omissions.length, omissions,
          // The rendered-body bindings: the duplicate-delivery discriminator is
          // THIS set, not the ref list — a trusted ref may lawfully fold into a
          // new hint as an identity line (N09/F14), but re-delivering a body
          // already settled-rendered is a duplicate.
          messages: Array.isArray(teamFacts.messages)
            ? (teamFacts.messages as ReadonlyArray<{ messageRef?: string; bodyDigest?: string }>)
              .map(message => ({ messageRef: message.messageRef ?? null, bodyDigest: message.bodyDigest ?? null }))
            : [],
          // ar 5757: an EMPTY body binding never proves an identity fold — an
          // oversized body still renders its truncated text (marker included)
          // without a binding. Record the actual fragment type for the crop
          // readout instead of inferring it.
          cropObserved: text.includes(NOTIFICATION_TRUNCATION_MARKER),
          cropBodyStillLive: text.includes('CROP-MARKER-BODY'),
          mentionsFollowedDebt: factRefs.includes(String(report.omissionFollowedRef ?? '\u0000'))
            || text.includes(followedThreadRef),
          mentionsNewFact: factRefs.includes(freshFactRef) || text.includes('post-recovery external fact'),
          textLength: text.length,
        }
      })
      const newFactSplice = freshFactRef === '' ? undefined : events().find(event => event.type === 'agent/inbox/spliced'
        && JSON.stringify(event.data ?? {}).includes(freshFactRef))
      report.newFactSpliceSeq = newFactSplice?.seq ?? null
      // The same-window ownership chain (mi 5697): one timeline covering both
      // activations — the new-fact splice, each admitted notice and every turn
      // boundary between them — so ar/re can judge generation identity, each
      // turn's completion, pending state and surface residency directly.
      const timelineFrom = (report.newFactSpliceSeq ?? 1) - 6
      // The notice identity a payload carries, if any (bounded walk: the
      // shipped binding sits flat on teamFacts, deeper shapes are not ours to
      // guess at).
      const noticeIdentityIn = (value: unknown, depth = 0): { lane?: unknown; batch?: unknown; textDigest?: unknown } | undefined => {
        if (depth > 6 || value === null || typeof value !== 'object') return undefined
        const teamFacts = (value as { source?: { teamFacts?: Record<string, unknown> } }).source?.teamFacts
        if (teamFacts !== undefined && typeof teamFacts === 'object') return teamFacts
        for (const child of Object.values(value as Record<string, unknown>)) {
          const found = noticeIdentityIn(child, depth + 1)
          if (found !== undefined) return found
        }
        return undefined
      }
      report.recoveryTimeline = events().filter(event => (event.seq ?? 0) >= timelineFrom)
        .map(event => {
          const entry: Record<string, unknown> = { seq: event.seq, type: event.type, time: event.time,
            notice: event.type === 'user/message' && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY) }
          // The render-order premise (ar 20:33/20:37): a splice payload that
          // carries a notice identity binds the ENQUEUED notice to its later
          // admission — text frozen at generation time precedes both.
          if (event.type === 'agent/inbox/spliced') {
            const identity = noticeIdentityIn(event.data)
            entry.insertedNotice = identity === undefined ? null : {
              lane: identity.lane ?? null, batch: identity.batch ?? null, textDigest: identity.textDigest ?? null }
          }
          if (event.type === 'turn/end') entry.reason = (event.data as { reason?: unknown } | undefined)?.reason ?? null
          return entry
        })
      // The live-surface witness (re 5719's discriminant): the live surface
      // nodes after the turn, every notice node's shipped textDigest
      // re-validated over its derived text, and whether rec0's own notice is
      // still a node. The timeline shows no crop/compaction between rec0's
      // notice and rec1's render, so this post-turn surface decides the
      // rec1-render-time presence: still a node with an intact digest means
      // rec1 re-rendered full text for facts already on the surface.
      const session = agent!.session as unknown as {
        surface: { nodes: ReadonlyArray<number> }
        snapshotEvents(from: number, to: number): ReadonlyArray<{ seq?: number; type: string; data?: unknown }>
      }
      const nodes = [...session.surface.nodes]
      const surfaceEvents = nodes.length === 0 ? [] : session.snapshotEvents(Math.min(...nodes), Math.max(...nodes) + 1)
      const freshNoticeSeqs = ((report.freshNotices ?? []) as ReadonlyArray<{ seq?: number | null }>)
        .map(notice => notice.seq ?? null)
      report.surfaceAfterTurn = {
        nodeCount: nodes.length, nodes,
        freshNoticeSeqs,
        noticeNodes: surfaceEvents.filter(event => event.type === 'user/message'
          && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY)).map(notice => {
          const data = (notice.data ?? {}) as { content?: unknown; source?: { teamFacts?: Record<string, unknown> } }
          const teamFacts = data.source?.teamFacts ?? {}
          const text = Array.isArray(data.content)
            ? data.content.map(part => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text'
              ? String((part as { text?: string }).text ?? '') : '').join('')
            : String(data.content ?? '')
          return {
            seq: notice.seq ?? null, lane: teamFacts.lane ?? null, batch: teamFacts.batch ?? null,
            textDigest: teamFacts.textDigest ?? null,
            digestValid: String(teamFacts.textDigest ?? '') === createHash('sha256').update(text).digest('hex'),
            renderedBodyCount: Array.isArray(teamFacts.messages) ? (teamFacts.messages as ReadonlyArray<unknown>).length : 0,
          }
        }),
        rec0StillOnSurface: nodes.includes(Number(freshNoticeSeqs[0] ?? -1)),
        rec1StillOnSurface: nodes.includes(Number(freshNoticeSeqs[1] ?? -1)),
      }
    }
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
    const coldTarget = await scope.agentTeam.startThread({
      requestId: 'b35-append-cold-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: `@b35-worker the append-cold window body ${process.env.N10_B35_TARGET_MARKER ?? ''}`,
    })
    report.originalTarget = {
      threadRef: String((coldTarget as { thread?: { threadRef?: unknown } }).thread?.threadRef ?? ''),
      messageRef: String((coldTarget as { message?: { messageRef?: unknown } }).message?.messageRef ?? ''),
    }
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
    // N-1 (ar 6350): the public `agent/error` emit carries the failure
    // verbatim (`{ agent, turn, step, error }` — the loop's `throwError`
    // rethrows the thrown value itself, and the shipped flush rethrows the
    // writer's first listener failure, which the checkpoint policy awaits
    // before dispatch). Registered here, BEFORE the chmod and the send,
    // scoped to the exact target Agent. The observer only records: it never
    // throws, rewrites the error, or flushes. The capture copies the value's
    // OWN fields — an Error stringifies to `{}`, so `JSON.stringify` of it
    // would fabricate evidence, and fields the value does not carry stay
    // absent rather than being filled in. The pure units live in
    // `n10-b35-error-capture.ts` with their own narrow unit test.
    const memberErrors: Array<Record<string, unknown>> = []
    ctx.on('agent/error', (payload: { agent?: unknown; turn?: unknown; step?: unknown; error?: unknown }) => {
      recordAgentError(memberErrors, payload, agent)
      return undefined
    })
    // N-I1 (ar card message:c6008629): the public `session/event` surface
    // delivers every COMMITTED event with per-listener containment. Registered
    // here too, BEFORE the chmod and the send, scoped to the exact original
    // Session — the observer only records; it opens no Session, writes no
    // history, and performs no IO. The original `turn/start`, `step/start`
    // and the target `user/message` (with its original `MessageBase.id`) are
    // frozen from THIS stream, never from an `agent/error` payload or a
    // deprecated snapshot read.
    const memberEvents: Array<{ type?: unknown; seq?: unknown; data?: unknown }> = []
    // N-I4 (ar card message:3afdfe63): the ONE frozen collection instance for
    // this ② window — created BEFORE the chmod and the send, fed by the same
    // exact-Session observer. It freezes the target material on the FIRST
    // matching input and reports waiting/refusal/ambiguity afterwards; the
    // wait predicate and the report below consume THAT ONE result and never
    // re-sample. The exact-Session check stays here, outside the collector.
    const targetMarker = process.env.N10_B35_TARGET_MARKER
    const targetCollector = new B35TargetCollector(targetMarker, String(sessionId))
    // N-I5 (ar card message:4d4a2891): the observation window's START is the
    // original Session's CURRENT committed seq, read synchronously from the
    // public surface IMMEDIATELY before the observer registers — zero await
    // between the read and the registration.
    const observationStartSeq = agent === undefined ? undefined : (agent.session as { seq?: unknown }).seq
    ctx.on('session/event', (session: unknown, event: { type?: unknown; seq?: unknown; data?: unknown }) => {
      if (agent === undefined || session !== agent.session) return
      memberEvents.push(event)
      targetCollector.record(event)
      return undefined
    })
    scope.on('agent/pre-step', async ({ agent: subject }: { agent: unknown }, next: () => unknown) => {
      if (subject !== agent) return next()
      const log = await locateSessionLog(String(sessionId))
      await chmod(log, 0o444)
      report.fault = { kind: 'session-log-read-only', path: log, mode: '0o444',
        reason: 'external fault injection, disclosed: the shipped writer\'s next durable append fails with EACCES' }
      return next()
    })
    const unflushedTarget = await scope.agentTeam.startThread({
      requestId: 'b35-append-unflushed-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: `@b35-worker the append-unflushed window body ${process.env.N10_B35_TARGET_MARKER ?? ''}`,
    })
    report.originalTarget = {
      threadRef: String((unflushedTarget as { thread?: { threadRef?: unknown } }).thread?.threadRef ?? ''),
      messageRef: String((unflushedTarget as { message?: { messageRef?: unknown } }).message?.messageRef ?? ''),
    }
    // N-1 barrier (ar 6350) + N-I1 identity barrier + N-I2 (ar card
    // message:88919ba5): report only when the target live input exists, the
    // adapter stayed cold, the unique target user/message is observed, the
    // independent step observation is frozen, and a REAL captured error
    // matches that observation's turn AND step on the same entry. The
    // barrier's turn comes from the INDEPENDENT observation — the old
    // `currentTurn()` projection from the last arbitrary turn/start is gone;
    // with no valid observation the barrier cannot hold, and 缺证只等到既有
    // 有界截止（不提前发 phase report 等 parent 兜底）.
    await waitFor('the target turn real error returned with the input live and the adapter cold', () => {
      // N-I4: only the collector's FROZEN result feeds the barrier — a
      // waiting, refused or ambiguous collection can never satisfy it, and no
      // helper is re-run here on a later, larger stream.
      const frozen = targetCollector.read()
      if (frozen.state !== 'frozen' || frozen.outcome.ok !== true) return false
      const { observation, stepObservation } = frozen.outcome
      return errorBarrierHolds({
        claimed: claimedCold,
        noticeAdmissions: noticeAdmissions(),
        adapterRequests: adapter.requests,
        turn: (stepObservation.turnStart.data as { turn?: unknown }).turn,
        errors: memberErrors,
        targetObserved: true,
        stepObservation: {
          turn: (stepObservation.turnStart.data as { turn?: unknown }).turn,
          step: (stepObservation.stepStart.data as { step?: unknown }).step,
        },
        // observation is referenced through the destructure above; keep the
        // binding used by the report below identical to THIS frozen material.
        ...(observation === undefined ? {} : {}),
      })
    })
    report.adapterRequests = adapter.requests
    report.claimed = claimedCold
    report.noticeAdmissions = noticeAdmissions()
    report.checkpointFlushCompletions = checkpointFlushCompletions
    // N-I4: the report consumes the SAME frozen material the barrier used —
    // no re-sampling here. Before the ② output, re-read the ONE collector
    // state: a duplicate target arriving between the barrier and this output
    // is a persistent ambiguity → hard failure, never a re-pick of material.
    const frozen = targetCollector.read()
    if (frozen.state !== 'frozen' || frozen.outcome.ok !== true) {
      process.stdout.write(`${JSON.stringify({
        ...report, ok: false,
        reason: `the ② target collection is not a frozen success (${frozen.state})`,
        collection: frozen.state === 'ambiguous' || frozen.state === 'frozen' ? frozen : frozen.state,
      })}\n`, () => process.exit(0))
      return
    }
    // N-I5: the observation window's END is the original Session's committed
    // seq read in this same synchronous section (after the collector's final
    // uniqueness check above — NO await may occur between that check, this
    // read, and the material below).
    const observationEndSeqExclusive = (agent as { session: { seq?: unknown } }).session.seq
    const targetObservationLog = targetCollector.observationLog(
      observationStartSeq, observationEndSeqExclusive, targetMarker)
    const { observation: targetObserved, stepObservation: stepObserved } = frozen.outcome
    report.targetLiveIndex = targetObserved
    report.targetStepObservation = stepObserved
    report.targetObservationLog = targetObservationLog
    report.targetMarker = targetMarker
    report.phase = 'append-live-unpersisted'
    // N-1 association: the captured error(s) verbatim plus the identities
    // they must match — the target Agent/Session, the target turn (from the
    // live `turn/start`), and the target `user/message`'s own position and
    // notice binding (lane/batch/hintCutoff/factRefs/messageRef via
    // targetLiveIndex). Fields the error value does not carry are absent
    // from the capture, never filled in.
    const starts = events().filter(event => event.type === 'turn/start')
    report.targetError = {
      agentSessionId: String(sessionId),
      capturedCount: memberErrors.length,
      errors: memberErrors,
      // N-I1/N-I4: the expected turn/step are the FROZEN independent
      // observation's own projection — never an error value, never a later
      // start, and never a re-sampled result.
      targetTurn: (stepObserved.turnStart.data as { turn?: unknown }).turn,
      targetStep: (stepObserved.stepStart.data as { step?: unknown }).step,
      turnStartEventCount: starts.length,
      targetUserMessage: report.targetLiveIndex,
      adapterRequests: adapter.requests,
      targetObservationLog: report.targetObservationLog,
      targetMarker,
    }
    // Self-guard: the ORIGINAL readable prefix must NOT carry the target
    // user/message at the barrier.
    report.originalSession = await readOriginalSession(String(sessionId), process.env.N10_B35_TARGET_MARKER)
  } else if (mode === 'omission') {
    // I04/I05 omission debt, lane coverage and the persisted body crop, on the
    // installed composition. Two Threads carry more direct mentions than one
    // notice can expand (the shipped per-notice detail budget), so the
    // delivered notice's own binding records omissions across BOTH Threads;
    // one Thread also carries a body longer than the shipped per-message
    // notice budget, so the persisted notice carries the shipped crop marker.
    // A followed Thread carries the ordinary lane's own unread. The batches
    // settle and a real writer flush runs before the barrier, so the fresh
    // recovery must keep the debt discoverable and must not present the
    // cropped text as the whole fact.
    const refsByThread: { first: string[]; second: string[] } = { first: [], second: [] }
    const cropBody = `CROP-MARKER-BODY ${'x'.repeat(NOTIFICATION_BODY_MAX_CHARACTERS + 64)}`
    const first = await scope.agentTeam.startThread({
      requestId: 'b35-omission-thread-a' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: `@b35-worker ${cropBody}`,
    })
    const second = await scope.agentTeam.startThread({
      requestId: 'b35-omission-thread-b' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: '@b35-worker sibling body 0',
    })
    refsByThread.first.push(String((first as { message: { messageRef: string } }).message.messageRef))
    refsByThread.second.push(String((second as { message: { messageRef: string } }).message.messageRef))
    let revisionA = (first as { thread: { revision: number } }).thread.revision
    let revisionB = (second as { thread: { revision: number } }).thread.revision
    for (let index = 0; index < 12; index += 1) {
      const reply = await scope.agentTeam.reply({
        requestId: `b35-omission-a-${index}` as never, workspaceId: workspaceId as never,
        threadRef: (first as { thread: { threadRef: string } }).thread.threadRef as never,
        body: `@b35-worker batch body ${index}`, baseRevision: revisionA,
      })
      if ((reply as { kind?: string }).kind !== 'committed') throw new Error(`omission reply A${index} did not commit`)
      revisionA = (reply as { thread: { revision: number } }).thread.revision
      refsByThread.first.push(String((reply as { message: { messageRef: string } }).message.messageRef))
    }
    for (let index = 0; index < 12; index += 1) {
      const reply = await scope.agentTeam.reply({
        requestId: `b35-omission-b-${index}` as never, workspaceId: workspaceId as never,
        threadRef: (second as { thread: { threadRef: string } }).thread.threadRef as never,
        body: `@b35-worker sibling body ${index + 1}`, baseRevision: revisionB,
      })
      if ((reply as { kind?: string }).kind !== 'committed') throw new Error(`omission reply B${index} did not commit`)
      revisionB = (reply as { thread: { revision: number } }).thread.revision
      refsByThread.second.push(String((reply as { message: { messageRef: string } }).message.messageRef))
    }
    // The ordinary lane's own debt: a Thread the Member follows with a reply it
    // has never read; presenting a notice never consumes unread.
    const followed = await scope.agentTeam.startThread({
      requestId: 'b35-omission-followed' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: 'The followed Thread opens.',
    })
    // The shipped Agent-only entry: it derives the Member actor from the Agent
    // itself. Building the actor by hand was wrong here — `agent.id` is the
    // Member's SESSION id (`agent-team-<uuid>`), not its `member:` ref, and the
    // ledger refuses an unknown Member ref.
    if (agent === undefined) throw new Error('the Member runtime is not live for the follow action')
    await scope.agentTeam.changeAttentionForAgent(agent, {
      requestId: 'b35-omission-follow' as never, workspaceId: workspaceId as never,
      threadRef: (followed as { thread: { threadRef: string } }).thread.threadRef as never,
      action: 'follow',
    })
    const ordinaryReply = await scope.agentTeam.reply({
      requestId: 'b35-omission-ordinary' as never, workspaceId: workspaceId as never,
      threadRef: (followed as { thread: { threadRef: string } }).thread.threadRef as never,
      body: 'An ordinary update the follower has not seen.', baseRevision: (followed as { thread: { revision: number } }).thread.revision,
    })
    if ((ordinaryReply as { kind?: string }).kind !== 'committed') throw new Error('the ordinary reply did not commit')
    report.omissionFollowedRef = String((ordinaryReply as { message: { messageRef: string } }).message.messageRef)
    await agent!.whenIdle()
    let omissionFlushParticipants = 0
    const offOmissionFlush = ctx.on('session/flush', () => { omissionFlushParticipants += 1 })
    const omissionFlushAllTrue = await ctx.sessions.flush(agent!.session)
    offOmissionFlush()
    // The notices' OWN bindings, read from the live admissions they produced.
    // The shipped `teamMessageSurface` binds lane/batch/hintCutoff/factRefs/
    // omissions FLAT on `teamFacts` (surface-visibility.ts:58-65) — there is no
    // inner `.source` layer. Per the card contract each lane delivers its own
    // notice, so EVERY notice is dumped with its identity; the parent pins the
    // TARGET timely notice (the one carrying the oversized direct body) instead
    // of the last arbitrary one.
    const notices = events().filter(event => event.type === 'user/message'
      && JSON.stringify(event.data ?? {}).includes(TEAM_NOTICE_SUMMARY))
    report.noticeAdmissions = notices.length
    report.notices = notices.map((notice, index) => {
      const data = (notice.data ?? {}) as { content?: unknown; source?: { teamFacts?: Record<string, unknown> } }
      const teamFacts = data.source?.teamFacts ?? {}
      const text = Array.isArray(data.content)
        ? data.content.map(part => typeof part === 'object' && part !== null && (part as { type?: string }).type === 'text'
          ? String((part as { text?: string }).text ?? '') : '').join('')
        : String(data.content ?? '')
      const omissions = Array.isArray(teamFacts.omissions) ? (teamFacts.omissions as ReadonlyArray<string>) : []
      const factRefs = Array.isArray(teamFacts.factRefs) ? (teamFacts.factRefs as ReadonlyArray<string>) : []
      return {
        index, seq: notice.seq ?? null, time: notice.time ?? null,
        lane: teamFacts.lane ?? null, batch: teamFacts.batch ?? null, hintCutoff: teamFacts.hintCutoff ?? null,
        textDigest: teamFacts.textDigest ?? null, textLength: text.length,
        factRefCount: factRefs.length, factRefs,
        omissionCount: omissions.length, omissions,
        // The rendered-body bindings: a recovery batch that re-delivers one of
        // these (same messageRef, same bodyDigest) is a duplicate; a ref that
        // folds into a later hint as an identity line only is lawful (N09/F14).
        messages: Array.isArray(teamFacts.messages)
          ? (teamFacts.messages as ReadonlyArray<{ messageRef?: string; bodyDigest?: string }>)
            .map(message => ({ messageRef: message.messageRef ?? null, bodyDigest: message.bodyDigest ?? null }))
          : [],
        firstThreadOmissions: omissions.filter(ref => refsByThread.first.includes(String(ref))).length,
        secondThreadOmissions: omissions.filter(ref => refsByThread.second.includes(String(ref))).length,
        unattributed: omissions.filter(ref => !refsByThread.first.includes(String(ref))
          && !refsByThread.second.includes(String(ref))).length,
        cropObserved: text.includes(NOTIFICATION_TRUNCATION_MARKER),
        cropBodyStillLive: text.includes('CROP-MARKER-BODY'),
      }
    })
    report.omissionFlushAllTrue = omissionFlushAllTrue
    report.omissionFlushParticipants = omissionFlushParticipants
    report.omissionThreads = { first: refsByThread.first.length, second: refsByThread.second.length,
      followedThreadRef: String((followed as { thread: { threadRef: string } }).thread.threadRef) }
    report.omissionThreadRefs = { first: refsByThread.first, second: refsByThread.second }
    report.phase = 'admitted-omission-crop'
  } else if (mode === 'append') {
    // user append with no request / not persisted: the notice is appended as a
    // user message, the adapter's stream is held in flight, so no completed
    // request and no flush settle before the kill.
    const target = await scope.agentTeam.startThread({
      requestId: 'b35-append-thread' as never, workspaceId: workspaceId as never,
      projectRef, kind: 'discussion', body: `@b35-worker the append window body ${process.env.N10_B35_TARGET_MARKER ?? ''}`,
    })
    report.originalTarget = {
      threadRef: String((target as { thread?: { threadRef?: unknown } }).thread?.threadRef ?? ''),
      messageRef: String((target as { message?: { messageRef?: unknown } }).message?.messageRef ?? ''),
    }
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
      projectRef, kind: 'discussion', body: `@b35-worker the admitted window body ${process.env.N10_B35_TARGET_MARKER ?? ''}`,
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

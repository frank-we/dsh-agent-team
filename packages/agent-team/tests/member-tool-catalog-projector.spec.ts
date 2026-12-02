import { storedMember } from '../src/types/entities.ts'
/**
 * Catalog projector verification for M3b.2a: one read-only projection of the
 * C0 contract from real runtime and source facts. The selectable branches run
 * against a real pool generation and a real Loader row; the observer's absent,
 * unobserved and entry-id-missing states are driven through the real observer
 * seam. Corrupt rows use an explicitly repair-shaped input only — the ledger's
 * strict decode never yields one, and this card owns no storage repair.
 */
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import { MemberOptionalTools } from '../src/member-optional-tools.ts'
import { installToolSourceObservation, observerFor } from '../src/tool-source-observation.ts'
import { ToolSourcePool, type ToolSourceRow } from '../src/tool-source-pool.ts'
import type {
  AgentTeamAgentMember,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolOptionsResult,
  AgentTeamSavedToolSelection,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionVersion,
  AgentTeamUnifiedToolGrant,
} from '../src/types.ts'

const harnesses: MemberBootResult[] = []
const roots: Context[] = []
const files: string[] = []
let fixtureSeq = 0

afterEach(async () => {
  for (const harness of harnesses.splice(0)) await harness.dispose()
  for (const root of roots.splice(0)) await root.fiber.dispose()
  for (const file of files.splice(0)) await rm(file, { force: true })
  vi.restoreAllMocks()
})

const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
const ref = (value: string): AgentTeamToolGrantRef => value as AgentTeamToolGrantRef
const todoRow = (): ToolSourceRow => ({ id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } })
const baseIdentity = (rowId: string) => ({ kind: 'pool' as const, rowId })

/** The exact declaration digest the projector reads off a definition. */
const digestOf = (definition: { name: string; description: string; parameters: unknown; output: { schema: unknown }; timeoutMs?: number }): string =>
  createHash('sha256').update(JSON.stringify({ name: definition.name, description: definition.description,
    parameters: definition.parameters, output: definition.output.schema, timeoutMs: definition.timeoutMs })).digest('hex')

/** A real Loader row the observation seam attributes to its entry id at the global layer. */
async function writeRowFixture(name: string): Promise<string> {
  const file = join(import.meta.dirname, `.m3b2a-catalog-${name}-${++fixtureSeq}.fixture.generated.mjs`)
  files.push(file)
  await writeFile(file, [
    "import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'",
    'export const name = ' + JSON.stringify(`fixture-${name}`),
    "export const inject = ['tools']",
    'export function apply(ctx) {',
    '  ctx.tools.register(defineContentToolFixture({',
    `    name: ${JSON.stringify(name)},`,
    "    description: 'A real Loader row registration',",
    '    parameters: {},',
    "    execute: async () => [{ type: 'text', text: 'row ok' }],",
    '  }))',
    '}',
    '',
  ].join('\n'))
  return pathToFileURL(file).href
}

interface Booted {
  readonly harness: MemberBootResult
  readonly pool: ToolSourcePool
  readonly member: AgentTeamAgentMember
  /** Project one saved selection through a projector bound to the real pool and host context. */
  readonly project: (saved?: AgentTeamSavedToolSelection, forbidden?: ReadonlySet<string>) => AgentTeamMemberToolOptionsContract
  readonly options: (saved?: AgentTeamSavedToolSelection, forbidden?: ReadonlySet<string>) => AgentTeamMemberToolOptionsResult
}

async function boot(): Promise<Booted> {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 4; index++) adapter.enqueue(textResponse('done'))
  const harness = await bootMemberHarness(adapter)
  harnesses.push(harness)
  const added = await harness.ctx.agentTeam.addMember({ requestId: requestId('catalog-member'), workspaceId: harness.workspaceId,
    handle: 'catalog-member', description: '', presetId: 'team-member', projectRefs: [] })
  const member = harness.ctx.agentTeam.members().find(status => status.member.memberId === added.status.member.memberId)!.member
  const pool = (harness.ctx.agentTeam as unknown as { toolSourcePool: ToolSourcePool }).toolSourcePool
  const build = () => new MemberOptionalTools({ ctx: harness.ctx, member: () => undefined, agent: () => undefined, executionOwner: () => undefined,
    accepting: () => false, forbidden: () => new Set(), changed: () => {}, pool: () => pool })
  const saved = (value: AgentTeamSavedToolSelection | undefined) => value === undefined ? member : { ...member, toolSelection: value }
  return { harness, pool, member,
    project: (value, forbidden = new Set(['working_directory'])) => build().catalog(saved(value), forbidden),
    options: (value, forbidden = new Set(['working_directory'])) => build().options(saved(value)!, forbidden) }
}

const selectable = (contract: AgentTeamMemberToolOptionsContract, name: string) => {
  const row = contract.options.find(option => option.name === name)
  if (row?.kind !== 'selectable') throw new Error(`no selectable row for '${name}'`)
  return row
}

/**
 * A real Cordis root with the real Loader and tools service and this module
 * graph's own observation seam. The full Host harness loads the built bundle,
 * whose `tool-source-observation` instance is distinct from `src`, so the
 * observer's three states are driven here where the projector under test
 * actually reads them.
 */
async function bootRoot(install = true): Promise<Context> {
  const ctx = new Context()
  roots.push(ctx)
  // SystemPrompt first: ToolRuntime's tools service only lands with it loaded.
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Loader)
  await ctx.plugin(ToolRuntime)
  if (install) installToolSourceObservation(ctx)
  return ctx
}

const rootProjector = (ctx: Context): MemberOptionalTools =>
  new MemberOptionalTools({ ctx, member: () => undefined, agent: () => undefined, executionOwner: () => undefined,
    accepting: () => false, forbidden: () => new Set(), changed: () => {} })

const rootMember = storedMember({ memberId: 'member:catalog-root' as never,
  workspaceId: 'workspace:catalog-root' as never, handle: 'catalog-root', description: '', presetId: 'team-member',
  privateMemoryPath: '/test/catalog-root', state: 'enabled' as const }, 'session:catalog-root' as never) satisfies AgentTeamAgentMember

describe('Member tool catalog projector', () => {
  it('carries tokens on a current pool candidate and an observer-proven global row only', async () => {
    const { harness, pool, project } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const contract = project()
    const poolRow = selectable(contract, 'todo_write')
    expect(poolRow.sourceIdentity).toEqual({ kind: 'pool', rowId: 'official-tool-todo' })
    expect(poolRow.candidateRef).toMatch(/^pool-tool:/)
    expect(poolRow.token).toBeTruthy()
    expect(poolRow.baselineDefault).toBe(false)
    expect(poolRow.savedGrantRef).toBeUndefined()
    expect(project().catalogRevision).not.toBe(contract.catalogRevision)
    // The observer-proven global branch over a real Loader row; the full Host
    // harness bundles its own observation instance, so it runs on a bare root.
    const root = await bootRoot()
    const rowUrl = await writeRowFixture('catalog_row_probe')
    await root.loader.create({ id: 'catalog-row', name: rowUrl } as never)
    await root.loader.await()
    root.tools.register(defineContentToolFixture({ name: 'plain_probe', description: 'A plain-context registration',
      parameters: {}, execute: async () => [{ type: 'text', text: 'plain ok' }] }))
    const rooted = rootProjector(root).catalog(rootMember, new Set(['working_directory']))
    const globalRow = selectable(rooted, 'catalog_row_probe')
    expect(globalRow.sourceIdentity).toEqual({ kind: 'global', pluginEntryId: 'catalog-row' })
    expect(globalRow.candidateRef).toMatch(/^global-tool:/)
    // Entry id missing and a reserved baseline name are never authorizable rows.
    expect(rooted.options.some(option => option.name === 'plain_probe')).toBe(false)
    expect(rooted.options.some(option => option.name === 'working_directory' && option.kind === 'selectable')).toBe(false)
    expect(rooted.options.find(option => option.name === 'working_directory')?.kind).toBe('required')
    expect(rooted.options.filter(option => option.kind !== 'selectable').every(option => !('token' in option))).toBe(true)
  })

  it('projects no authorizable row for an unobserved registration or an absent observer', async () => {
    const root = await bootRoot()
    const rowUrl = await writeRowFixture('catalog_row_unobserved')
    await root.loader.create({ id: 'catalog-row-unobserved', name: rowUrl } as never)
    await root.loader.await()
    const observer = observerFor()!
    vi.spyOn(observer, 'sourceOf').mockReturnValue(undefined)
    expect(rootProjector(root).catalog(rootMember, new Set()).options.some(option => option.kind === 'selectable')).toBe(false)
    // A fresh module graph never installed the seam: nothing is attributed, so
    // no row may claim a `global` identity the observer never proved.
    vi.resetModules()
    const fresh = await import('../src/member-optional-tools.ts')
    expect((await import('../src/tool-source-observation.ts')).observerFor()).toBeUndefined()
    const absent = new fresh.MemberOptionalTools({ ctx: root, member: () => undefined, agent: () => undefined, executionOwner: () => undefined,
      accepting: () => false, forbidden: () => new Set(), changed: () => {} }).catalog(rootMember, new Set())
    expect(absent.options.some(option => option.kind === 'selectable')).toBe(false)
  })

  it('links a saved grant only on exact name, identity and digest, and keeps the legacy line separate', async () => {
    const { pool, project } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const definition = pool.current()!.definitions.get('todo_write')!
    const digest = digestOf(definition)
    const exact: AgentTeamUnifiedToolGrant = { grantRef: ref('tool-grant:exact'), name: 'todo_write', declarationDigest: digest,
      sourceIdentity: baseIdentity('official-tool-todo') }
    const unified = (grants: readonly AgentTeamUnifiedToolGrant[], legacyGrants: AgentTeamSavedToolSelection['grants'] = []) =>
      ({ authority: 'unified' as const, version: version(1), grants, legacyGrants }) as AgentTeamSavedToolSelection
    const exactRow = selectable(project(unified([exact])), 'todo_write')
    expect(exactRow.savedGrantRef).toBe('tool-grant:exact')
    // A same-name saved grant under another identity never links, and a drifted
    // digest on the right identity asks for confirmation instead of re-binding.
    const elsewhere = { ...exact, grantRef: ref('tool-grant:elsewhere'), sourceIdentity: baseIdentity('other-row') }
    const absent = project(unified([elsewhere])).options.find(option => option.kind === 'saved-unavailable')
    expect(absent).toMatchObject({ kind: 'saved-unavailable', name: 'todo_write', reason: 'source-missing' })
    expect(selectable(project(unified([elsewhere])), 'todo_write').savedGrantRef).toBeUndefined()
    const drifted = { ...exact, grantRef: ref('tool-grant:drifted'), declarationDigest: 'f'.repeat(64) }
    expect(project(unified([drifted])).options.find(option => option.kind === 'saved-unavailable'))
      .toMatchObject({ kind: 'saved-unavailable', reason: 'confirmation-required', sourceIdentity: baseIdentity('official-tool-todo') })
    // Adopted pre-unified intent is its own zero-token row, even beside the live name.
    const adopted = { grantRef: ref('tool-grant:adopted'), name: 'todo_write', declarationDigest: 'a'.repeat(64) }
    const mixed = project(unified([exact], [adopted]))
    expect(mixed.options.filter(option => option.kind === 'legacy')).toEqual([
      { kind: 'legacy', name: 'todo_write', description: '', grantRef: 'tool-grant:adopted' }])
    expect(selectable(mixed, 'todo_write').savedGrantRef).toBe('tool-grant:exact')
    // A pre-unified saved selection decodes as legacy rows and keeps its grants.
    const legacy = project({ version: version(2), grants: [adopted] } as AgentTeamSavedToolSelection)
    expect(legacy.saved).toEqual({ version: 2, grants: [adopted] })
    expect(legacy.options.find(option => option.kind === 'legacy')).toMatchObject({ kind: 'legacy', grantRef: 'tool-grant:adopted' })
  })

  it('projects a proven duplicate as an incompatible row and its saved grant as source-incompatible', async () => {
    const { pool, project } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const forbidden = new Set(['todo_write', 'working_directory'])
    const contract = project(undefined, forbidden)
    const duplicate = contract.options.find(option => option.kind === 'incompatible')
    expect(duplicate).toMatchObject({ name: 'todo_write', observedSource: { kind: 'pool', rowId: 'official-tool-todo' },
      reason: { code: 'duplicate-name' } })
    expect((duplicate as { reason: { detail: string } }).reason.detail.length).toBeGreaterThan(0)
    expect(contract.options.some(option => option.kind === 'selectable' && option.name === 'todo_write')).toBe(false)
    const saved = { authority: 'unified' as const, version: version(1), legacyGrants: [], grants: [{ grantRef: ref('tool-grant:duplicate'),
      name: 'todo_write', declarationDigest: digestOf(pool.current()!.definitions.get('todo_write')!),
      sourceIdentity: baseIdentity('official-tool-todo') }] } as AgentTeamSavedToolSelection
    expect(project(saved, forbidden).options.find(option => option.kind === 'saved-unavailable'))
      .toMatchObject({ kind: 'saved-unavailable', reason: 'source-incompatible' })
  })

  it('keeps the top-level saved, effective and application facts separate from row availability', async () => {
    const { member, pool, project } = await boot()
    await pool.publish(await pool.prepare([todoRow()]))
    const saved = { authority: 'unified' as const, version: version(3), legacyGrants: [], grants: [{ grantRef: ref('tool-grant:unproven'),
      name: 'todo_write', declarationDigest: 'c'.repeat(64), sourceIdentity: baseIdentity('official-tool-todo') }] } as AgentTeamSavedToolSelection
    const contract = project(saved)
    expect(contract.saved).toEqual(saved)
    expect(contract.effective).toEqual({ kind: 'no-live-session' })
    // The grant's digest matches nothing the pool serves, so the row waits for
    // confirmation while unrelated rows stay selectable; both facts stand alone.
    expect(contract.application).toEqual({ kind: 'confirmation-required' })
    expect(contract.options.some(option => option.kind === 'saved-unavailable')).toBe(true)
    expect(contract.options.some(option => option.kind === 'selectable')).toBe(true)
    // Creation now mints the unified authority (M3b.3b): a Member made through
    // the Remote starts at version 1 with an empty grant set, so the projection
    // reads a unified selection instead of the legacy absence this case used to
    // assert. The read itself still writes nothing — the durable row is the one
    // creation minted, unchanged by the projection.
    expect(member.toolSelection).toEqual({ authority: 'unified', version: 1, grants: [], legacyGrants: [] })
  })

  it('projects damaged unified history as a removable corrupt row without minting identity', async () => {
    const { project } = await boot()
    // Repair-shaped input only: the strict ledger decode cannot produce this,
    // and no storage repair is wired to the projector yet.
    const damaged = { authority: 'unified', version: version(1), legacyGrants: [],
      grants: [{ grantRef: ref('tool-grant:damaged'), name: 'lost_tool', declarationDigest: 'd'.repeat(64) }] }
    const contract = project(damaged as unknown as AgentTeamSavedToolSelection)
    expect(contract.options.find(option => option.name === 'lost_tool'))
      .toMatchObject({ kind: 'corrupt-unavailable', grantRef: 'tool-grant:damaged', reason: 'unified-source-identity-missing' })
    expect(contract.options.every(option => !('token' in option) || option.kind === 'selectable')).toBe(true)
  })
})

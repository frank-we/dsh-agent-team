/**
 * #70 Host side: two candidates under one tool name are two rows, not one
 * refused row. Every case here drives the real observation seam over real
 * Loader rows and a real pool generation — nothing is stubbed into the catalog
 * itself — because the decision under test is "which current source facts exist
 * and what may the directory do with them", not the shape of a hand-built list.
 *
 * Two shapes cannot be produced by today's producers and are therefore injected
 * as explicit fixtures, stated as such where they appear: an *indistinguishable*
 * same-name pair (two facts with the same `sourceIdentity` **and** the same
 * `description`) and a saved grant of a name that a required row already carries.
 * Neither is a claim that production emits them; they are the inputs the
 * classifier must answer honestly if it ever sees them.
 */
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import ToolRuntime, { defineContentToolFixture, defineTool } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { MemberOptionalTools } from '../src/member-optional-tools.ts'
import { installToolSourceObservation } from '../src/tool-source-observation.ts'
import { ToolSourcePool, type ToolSourceRow } from '../src/tool-source-pool.ts'
import type {
  AgentTeamAgentMember,
  AgentTeamBaselineToolGrant,
  AgentTeamMemberToolOptionsContract,
  AgentTeamSelectableToolOption,
  AgentTeamToolGrantRef,
  AgentTeamToolSourceIdentity,
} from '../src/types.ts'

const roots: Context[] = []
const files: string[] = []
let fixtureSeq = 0

afterEach(async () => {
  for (const root of roots.splice(0)) await root.fiber.dispose()
  for (const file of files.splice(0)) await rm(file, { force: true })
})

const todoRow = (): ToolSourceRow =>
  ({ id: 'official-tool-todo', name: '@deepseek-ai/dsh-tool-todo', config: { allowParallelInProgress: false } })

/** The exact declaration digest the projector mints a grant with. */
const digestOf = (definition: { name: string; description: string; parameters: unknown; output: { schema: unknown }; timeoutMs?: number }): string =>
  createHash('sha256').update(JSON.stringify({ name: definition.name, description: definition.description,
    parameters: definition.parameters, output: definition.output.schema, timeoutMs: definition.timeoutMs })).digest('hex')

const member = (suffix: string): AgentTeamAgentMember => ({
  memberId: `member:same-name-${suffix}` as never, sessionId: `session:same-name-${suffix}` as never,
  workspaceId: 'workspace:same-name' as never, handle: `same-name-${suffix}`, description: '',
  presetId: 'team-member', privateMemoryPath: `/test/same-name-${suffix}`, state: 'enabled',
})

/** A real Loader row registering one tool, so the observer can attribute an entry id to it. */
async function writeRowFixture(entryId: string, name: string, description: string, label: string): Promise<string> {
  const file = join(import.meta.dirname, `.same-name-${label}-${++fixtureSeq}.fixture.generated.mjs`)
  files.push(file)
  await writeFile(file, [
    "import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'",
    'export const name = ' + JSON.stringify(`same-name-fixture-${label}`),
    "export const inject = ['tools']",
    'export function apply(ctx) {',
    '  ctx.tools.register(defineContentToolFixture({',
    `    name: ${JSON.stringify(name)},`,
    `    description: ${JSON.stringify(description)},`,
    '    parameters: {},',
    `    execute: async () => [{ type: 'text', text: ${JSON.stringify(label)} }],`,
    '  }))',
    '}',
    '',
  ].join('\n'))
  return pathToFileURL(file).href
}

interface Root {
  readonly ctx: Context
  readonly pool: ToolSourcePool
}

/** A real Cordis root with the Loader, the tools service and this module graph's own observation seam. */
async function bootRoot(): Promise<Root> {
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Loader)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(ToolRuntime)
  installToolSourceObservation(ctx)
  // A pool reads `loader` through its owning fiber's own inject.
  const owner = await ctx.plugin({ name: 'same-name-pool-owner', inject: ['loader', 'tools'], apply() {} })
  return { ctx, pool: new ToolSourcePool({ ctx: owner.ctx }) }
}

/** One projector over the real root; `baseline` stands in for the Host's preset producer. */
const projector = (ctx: Context, options: {
  readonly pool?: ToolSourcePool
  readonly baseline?: () => readonly (AgentTeamBaselineToolGrant & { readonly definition: ReturnType<typeof defineTool> })[]
} = {}): MemberOptionalTools => new MemberOptionalTools({ ctx, member: () => undefined, agent: () => undefined,
  executionOwner: () => undefined,
  accepting: () => false, forbidden: () => new Set(), changed: () => {},
  ...(options.pool === undefined ? {} : { pool: () => options.pool }),
  ...(options.baseline === undefined ? {} : { baseline: options.baseline }) })

const rowsNamed = (contract: AgentTeamMemberToolOptionsContract, name: string) =>
  contract.options.filter(option => option.name === name)

const selectableRows = (contract: AgentTeamMemberToolOptionsContract, name: string): AgentTeamSelectableToolOption[] =>
  rowsNamed(contract, name).filter((option): option is AgentTeamSelectableToolOption => option.kind === 'selectable')

/**
 * The same-name pair production can really make: one observer-proven global
 * registration plus one current pool candidate, both serving `todo_write`. Their
 * `sourceIdentity` differs (global vs pool) and so does their description, so
 * this is the *distinguishable* class.
 */
async function bootDistinguishable(): Promise<Root & { rowUrl: string }> {
  const root = await bootRoot()
  const rowUrl = await writeRowFixture('same-name-global-todo', 'todo_write',
    'A global registration that also serves todo_write', 'global-todo')
  await root.ctx.loader.create({ id: 'same-name-global-todo', name: rowUrl } as never)
  await root.ctx.loader.await()
  await root.pool.publish(await root.pool.prepare([todoRow()]))
  return { ...root, rowUrl }
}

describe('#70 same-name tool definitions', () => {
  it('offers two distinguishable same-name candidates as two selectable rows with their own refs and tokens', async () => {
    const { ctx, pool } = await bootDistinguishable()
    const contract = projector(ctx, { pool }).catalog(member('two-rows'), new Set(['working_directory']))
    const rows = selectableRows(contract, 'todo_write')
    expect(rows).toHaveLength(2)
    expect(rows.map(row => row.sourceIdentity)).toEqual(expect.arrayContaining([
      { kind: 'global', pluginEntryId: 'same-name-global-todo' }, { kind: 'pool', rowId: 'official-tool-todo' }]))
    // Each row is its own authorizable object: no shared ref, no shared token.
    expect(new Set(rows.map(row => row.candidateRef)).size).toBe(2)
    expect(new Set(rows.map(row => row.token)).size).toBe(2)
    // Neither row may claim the name is taken: that sentence belongs to branch A.
    expect(rowsNamed(contract, 'todo_write').some(option => option.kind === 'incompatible')).toBe(false)
  })

  it('keeps each same-name row\'s candidateRef and token across reads of the same registration', async () => {
    const { ctx, pool } = await bootDistinguishable()
    const tools = projector(ctx, { pool })
    const first = selectableRows(tools.catalog(member('stable'), new Set(['working_directory'])), 'todo_write')
    const second = selectableRows(tools.catalog(member('stable'), new Set(['working_directory'])), 'todo_write')
    expect(first).toHaveLength(2)
    // §3.5: the same live registration answers the same ref, read after read.
    for (const row of first) {
      const again = second.find(candidate => candidate.sourceIdentity.kind === row.sourceIdentity.kind)
      expect(again?.candidateRef).toBe(row.candidateRef)
      // Token reuse is pre-existing behaviour this card must not disturb: a
      // re-minted token every read would break the existing selection-expired
      // grid, so it is asserted here as a regression guard, not a new demand.
      expect(again?.token).toBe(row.token)
    }
    // A fresh Member has its own ref table; nothing here is process-global.
    expect(selectableRows(tools.catalog(member('stable-other'), new Set(['working_directory'])), 'todo_write')).toHaveLength(2)
  })

  it('replaces a row\'s candidateRef when its registration is reloaded, and rejects the old ref\'s token', async () => {
    const { ctx, pool } = await bootDistinguishable()
    const tools = projector(ctx, { pool })
    const before = selectableRows(tools.catalog(member('reload'), new Set(['working_directory'])), 'todo_write')
    const globalRow = before.find(row => row.sourceIdentity.kind === 'global')!
    const poolRow = before.find(row => row.sourceIdentity.kind === 'pool')!
    // Reloading under the same Loader entry id is a *new registration*: the
    // object changes, so the ref must change with it (§3.5).
    await ctx.loader.remove('same-name-global-todo')
    await ctx.loader.await()
    const rowUrl = await writeRowFixture('same-name-global-todo', 'todo_write',
      'A global registration that also serves todo_write, reloaded', 'global-todo-reloaded')
    await ctx.loader.create({ id: 'same-name-global-todo', name: rowUrl } as never)
    await ctx.loader.await()
    const after = selectableRows(tools.catalog(member('reload'), new Set(['working_directory'])), 'todo_write')
    const reloaded = after.find(row => row.sourceIdentity.kind === 'global')!
    expect(reloaded.candidateRef).not.toBe(globalRow.candidateRef)
    // The untouched source keeps its ref: the change is per registration, not per read.
    expect(after.find(row => row.sourceIdentity.kind === 'pool')?.candidateRef).toBe(poolRow.candidateRef)
    // The old ref no longer names anything the directory offers …
    expect(after.every(row => row.candidateRef !== globalRow.candidateRef)).toBe(true)
    // … and spending its token answers "expired", never a grant.
    const resolution = tools.resolveSubmission(Symbol('reload'), member('reload'),
      { intent: { kind: 'replace', selected: [{ kind: 'grant', token: globalRow.token }] } })
    expect(resolution).toEqual({ kind: 'rejected', reason: 'selection-expired' })
  })

  it('projects an indistinguishable pair as definition-conflict rows, never as a taken name', async () => {
    // Fixture shape: today's producers key their definitions by name, so no real
    // generation can emit two facts with the same identity *and* description.
    // The classifier must still answer honestly, and the sentence the user reads
    // is what tells the two refusal classes apart.
    const root = await bootRoot()
    const one = defineTool({ name: 'ambiguous_probe', description: 'Two sources, one visible description',
      parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => 'one' })
    const two = defineTool({ name: 'ambiguous_probe', description: 'Two sources, one visible description',
      parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => 'two' })
    const identity: AgentTeamToolSourceIdentity = { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-ambiguous' }
    const fact = (definition: typeof one, suffix: string): AgentTeamBaselineToolGrant & { definition: typeof one } => ({
      grantRef: `tool-grant:ambiguous-${suffix}` as AgentTeamToolGrantRef, name: 'ambiguous_probe',
      declarationDigest: digestOf(definition), sourceIdentity: identity, definition })
    const contract = projector(root.ctx, { baseline: () => [fact(one, 'a'), fact(two, 'b')] })
      .catalog(member('ambiguous'), new Set(['working_directory']))
    const rows = rowsNamed(contract, 'ambiguous_probe')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row.kind).toBe('incompatible')
      // §3.3: the widened vocabulary is what the row answers with …
      expect(row.kind === 'incompatible' ? row.reason.code : undefined).toBe('definition-conflict')
      expect(row.kind === 'incompatible' ? row.reason.detail.length : 0).toBeGreaterThan(0)
      // … and no row may mint a credential for a choice the user cannot make.
      expect('token' in row).toBe(false)
    }
    // §3.2/§6: the sentence must not claim the name belongs to something else.
    expect(rows.some(row => row.kind === 'incompatible' && /duplicates a name this Member already carries/.test(row.reason.detail))).toBe(false)
  })

  it('keeps a name this Member already carries on the untouched duplicate-name branch', async () => {
    const { ctx, pool } = await bootDistinguishable()
    const contract = projector(ctx, { pool }).catalog(member('taken'), new Set(['todo_write', 'working_directory']))
    // Branch A: the required row already speaks for the name, so the directory
    // adds no second authorizable row and keeps its original sentence.
    expect(selectableRows(contract, 'todo_write')).toHaveLength(0)
    const refused = rowsNamed(contract, 'todo_write').filter(option => option.kind === 'incompatible')
    expect(refused).toHaveLength(1)
    expect(refused[0]).toMatchObject({ kind: 'incompatible', reason: { code: 'duplicate-name' } })
    expect(contract.options.find(option => option.kind === 'required' && option.name === 'todo_write')).toBeDefined()
  })

  it('resolves the earlier-writer row\'s identity when that row is the one chosen', async () => {
    // 判据 2 must assert choosing *each* row once: picking only the later writer
    // (the pool row) stays green even under the old name-bucketed proof table,
    // because that overwrite happens to favour it. This case picks the earlier
    // writer (the global row), where the collapsed bucket loses the very proof
    // its token was minted against.
    const { ctx, pool } = await bootDistinguishable()
    const tools = projector(ctx, { pool })
    const rows = selectableRows(tools.catalog(member('chosen-global'), new Set(['working_directory'])), 'todo_write')
    const chosen = rows.find(row => row.sourceIdentity.kind === 'global')!
    const other = rows.find(row => row.sourceIdentity.kind === 'pool')!
    const resolution = tools.resolveSubmission(Symbol('chosen-global'), member('chosen-global'),
      { intent: { kind: 'replace', selected: [{ kind: 'grant', token: chosen.token }] } })
    expect(resolution.kind).toBe('resolved')
    if (resolution.kind !== 'resolved') throw new Error('the chosen row did not resolve')
    expect(resolution.grants).toHaveLength(1)
    expect(resolution.grants[0]!.sourceIdentity).toEqual(chosen.sourceIdentity)
    expect(resolution.grants.some(grant => JSON.stringify(grant.sourceIdentity) === JSON.stringify(other.sourceIdentity))).toBe(false)
  })

  it('resolves only the chosen row\'s identity when one of two same-name rows is granted', async () => {
    const { ctx, pool } = await bootDistinguishable()
    const tools = projector(ctx, { pool })
    const rows = selectableRows(tools.catalog(member('chosen'), new Set(['working_directory'])), 'todo_write')
    const chosen = rows.find(row => row.sourceIdentity.kind === 'pool')!
    const other = rows.find(row => row.sourceIdentity.kind === 'global')!
    const resolution = tools.resolveSubmission(Symbol('chosen'), member('chosen'),
      { intent: { kind: 'replace', selected: [{ kind: 'grant', token: chosen.token }] } })
    expect(resolution.kind).toBe('resolved')
    if (resolution.kind !== 'resolved') throw new Error('the chosen row did not resolve')
    expect(resolution.grants).toHaveLength(1)
    // §3.6: one name, one definition — the other row's identity is nowhere in the grant set.
    expect(resolution.grants[0]!.sourceIdentity).toEqual(chosen.sourceIdentity)
    expect(resolution.grants.some(grant => JSON.stringify(grant.sourceIdentity) === JSON.stringify(other.sourceIdentity))).toBe(false)
  })
})

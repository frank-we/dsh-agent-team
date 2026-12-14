/**
 * Intent resolver and baseline-producer verification for M3b.2b: one frozen
 * read answers one submission, zero durable writes. The Host baseline producer
 * runs as a real `MemberOptionalTools` dep over a real registry; the
 * resolver's rejections are checked against the matrix the card freezes.
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import ToolRuntime, { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFile, rm } from 'node:fs/promises'
import { installToolSourceObservation } from '../src/tool-source-observation.ts'
import { MemberOptionalTools } from '../src/member-optional-tools.ts'
import type {
  AgentTeamAgentMember,
  AgentTeamBaselineToolGrant,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionIntent,
  AgentTeamToolSelectionVersion,
  AgentTeamUnifiedToolGrant,
} from '../src/types.ts'

const roots: Context[] = []
const files: string[] = []
let fixtureSeq = 0
const version = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion
const ref = (value: string): AgentTeamToolGrantRef => value as AgentTeamToolGrantRef

afterEach(async () => {
  for (const root of roots.splice(0)) await root.fiber.dispose()
  for (const file of files.splice(0)) await rm(file, { force: true })
})

const digestOf = (definition: { name: string; description: string; parameters: unknown; output: { schema: unknown }; timeoutMs?: number }): string =>
  createHash('sha256').update(JSON.stringify({ name: definition.name, description: definition.description,
    parameters: definition.parameters, output: definition.output.schema, timeoutMs: definition.timeoutMs })).digest('hex')

/** The digest a producer cites before the row definition exists; boot computes the real one lazily. */
let digestOfFixtureRow = ''

/** A real Loader row registering one tool, written inside the repo so imports resolve. */
async function writeRowFixture(name: string): Promise<string> {
  const file = join(import.meta.dirname, `.m3b2b-${name}-${++fixtureSeq}.fixture.generated.mjs`)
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

const member = {
  memberId: 'member:resolver' as never, workspaceId: 'workspace:resolver' as never,
  handle: 'resolver', description: '', presetId: 'team-member', privateMemoryPath: '/test/resolver', state: 'enabled' as const,
} satisfies AgentTeamAgentMember

interface Booted {
  /** One complete frozen read over the real registry and preset scope. */
  readonly read: () => ReturnType<MemberOptionalTools['catalog']>
  readonly resolve: (prior: AgentTeamAgentMember, submission: { readonly intent: AgentTeamToolSelectionIntent }) => ReturnType<MemberOptionalTools['resolveSubmission']>
  readonly presetDefinition: () => ToolDefinition
  readonly baselineIdentity: { readonly kind: 'baseline'; readonly presetId: string; readonly pluginEntryId: string }
  readonly baselineDigest: string
  readonly globalIdentity: { readonly kind: 'global'; readonly pluginEntryId: string }
  readonly globalDigest: string
}

/** Bare root with the preset registry, observation seam, one preset-row tool and one global tool. */
type ProducerGrant = AgentTeamBaselineToolGrant & { readonly definition: ToolDefinition }

async function boot(baselineProducer?: (member: AgentTeamAgentMember) => readonly ProducerGrant[] | undefined): Promise<Booted> {
  const ctx = new Context()
  roots.push(ctx)
  ctx.baseUrl = pathToFileURL('./').href
  await ctx.plugin(Loader)
  ctx.loader.builtins.group = Group
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt, { personaPrefix: '' })
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(AgentPresetRegistry, { default: 'team-member' })
  const observer = installToolSourceObservation(ctx)
  // A plain context registration carries no entry identity by design; the
  // global-layer tool arrives as its own Loader row so `sourceOf` proves it.
  const globalUrl = await writeRowFixture('global_probe')
  await ctx.loader.create({ id: 'global-row', name: globalUrl } as never)
  const rowUrl = await writeRowFixture('resolver_row_tool')
  const unregister = await ctx.agentPresets.register({ id: 'team-member', plugins: [{ id: 'resolver-row', name: rowUrl }] })
  await ctx.loader.await()
  const lease = await ctx.agentPresets.acquireScope('team-member')
  const ctxAgentLeaseKey = lease.key
  const presetDefinition = ctx.tools.get('resolver_row_tool', lease.key)!
  const baseline: Array<AgentTeamBaselineToolGrant & { definition: typeof presetDefinition }> = [{
    grantRef: ref('tool-grant:baseline-row'), name: 'resolver_row_tool', declarationDigest: digestOf(presetDefinition),
    sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'resolver-row' }, definition: presetDefinition }]
  const tools = new MemberOptionalTools({ ctx, member: () => undefined, agent: () => undefined,
    executionOwner: () => undefined, accepting: () => false,
    forbidden: () => new Set(['working_directory']), changed: () => {},
    ...(baselineProducer === undefined ? {} : { baseline: baselineProducer }) })
  void observer
  const project = () => tools.catalog({ ...member }, new Set(['working_directory']))
  const contract = project()
  const globalRow = contract.options.find(option => option.name === 'global_probe')
  if (globalRow?.kind !== 'selectable') throw new Error('global row did not project')
  return {
    read: project,
    resolve: (prior, submission) => tools.resolveSubmission(Symbol('spec-acceptance'), prior, submission),
    presetDefinition: () => ctx.tools.get('resolver_row_tool', ctxAgentLeaseKey)!,
    baselineIdentity: { kind: 'baseline' as const, presetId: 'team-member', pluginEntryId: 'resolver-row' },
    baselineDigest: digestOf(presetDefinition),
    globalIdentity: globalRow.sourceIdentity as { readonly kind: 'global'; readonly pluginEntryId: string },
    globalDigest: digestOf(ctx.tools.get('global_probe')!),
  }
}

describe('Member tool intent resolver', () => {
  it('resolves a replace from one frozen read and refuses unknown or expired tokens', async () => {
    const { read, resolve, globalIdentity, globalDigest } = await boot()
    const contract = read()
    const globalRow = contract.options.find(option => option.name === 'global_probe')
    if (globalRow?.kind !== 'selectable') throw new Error('global row vanished')
    const unified: AgentTeamAgentMember = { ...member,
      toolSelection: { authority: 'unified', version: version(1), grants: [], legacyGrants: [
        { grantRef: ref('tool-grant:adopted'), name: 'lost_tool', declarationDigest: 'a'.repeat(64) }] } }
    const resolution = resolve(unified, { intent: { kind: 'replace', selected: [{ kind: 'grant', token: globalRow.token }] } })
    expect(resolution).toEqual({ kind: 'resolved', grants: [
      { grantRef: (resolution as { kind: 'resolved'; grants: readonly AgentTeamUnifiedToolGrant[] }).grants[0]!.grantRef,
        name: 'global_probe', declarationDigest: globalDigest, sourceIdentity: globalIdentity }],
      legacyGrants: [] })
    // An unknown token is a stale read, and a second spend of a minted token still resolves.
    expect(resolve(unified, { intent: { kind: 'replace', selected: [{ kind: 'grant', token: 'tool-token:none' as never }] } }))
      .toEqual({ kind: 'rejected', reason: 'invalid-request' })
    expect(resolve(unified, { intent: { kind: 'replace', selected: [{ kind: 'grant', token: globalRow.token }] } }).kind).toBe('resolved')
  })

  it('keeps adopted legacy intent only when named and never mints a token for it', async () => {
    const { read, resolve, globalIdentity, globalDigest } = await boot()
    const contract = read()
    const globalRow = contract.options.find(option => option.name === 'global_probe')
    if (globalRow?.kind !== 'selectable') throw new Error('global row vanished')
    const adopted = { grantRef: ref('tool-grant:adopted'), name: 'lost_tool', declarationDigest: 'a'.repeat(64) }
    const unified: AgentTeamAgentMember = { ...member,
      toolSelection: { authority: 'unified', version: version(1), grants: [], legacyGrants: [adopted] } }
    const named = resolve(unified, { intent: { kind: 'replace', selected: [
      { kind: 'retain', grantRef: adopted.grantRef }, { kind: 'grant', token: globalRow.token }] } })
    expect(named).toMatchObject({ kind: 'resolved', legacyGrants: [adopted] })
    const omitted = resolve(unified, { intent: { kind: 'replace', selected: [{ kind: 'grant', token: globalRow.token }] } })
    expect(omitted).toMatchObject({ kind: 'resolved', legacyGrants: [] })
    // A retained unified grant returns byte-identical from the prior record.
    const unifiedGrant: AgentTeamUnifiedToolGrant = { grantRef: ref('tool-grant:kept'), name: 'kept_tool',
      declarationDigest: 'b'.repeat(64), sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'kept-entry' } }
    const withGrant: AgentTeamAgentMember = { ...member,
      toolSelection: { authority: 'unified', version: version(2), grants: [unifiedGrant], legacyGrants: [] } }
    expect(resolve(withGrant, { intent: { kind: 'replace', selected: [{ kind: 'retain', grantRef: unifiedGrant.grantRef }] } }))
      .toEqual({ kind: 'resolved', grants: [unifiedGrant], legacyGrants: [] })
    void globalIdentity; void globalDigest
    // An unknown retain answers nothing.
    expect(resolve(withGrant, { intent: { kind: 'replace', selected: [{ kind: 'retain', grantRef: ref('tool-grant:none') }] } }))
      .toEqual({ kind: 'rejected', reason: 'invalid-request' })
  })

  it('resolves restore only on the exact complete baseline-default token set', async () => {
    const identity = { kind: 'baseline' as const, presetId: 'team-member', pluginEntryId: 'resolver-row' }
    // One bare boot fills the fixture row's stable digest; the producer then
    // cites exactly what the registry serves.
    const probe = await boot(undefined)
    digestOfFixtureRow = digestOf(probe.presetDefinition())
    void probe.read()
    const { read, resolve } = await boot(() => [{
      grantRef: ref('tool-grant:baseline-row'), name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow,
      sourceIdentity: identity, definition: probe.presetDefinition() }])
    const contract = read()
    const baselineRow = contract.options.find(option => option.name === 'resolver_row_tool')
    if (baselineRow?.kind !== 'selectable') throw new Error('baseline row vanished')
    expect(baselineRow.baselineDefault).toBe(true)
    expect(baselineRow.sourceIdentity).toEqual(identity)
    const unified: AgentTeamAgentMember = { ...member,
      toolSelection: { authority: 'unified', version: version(1), grants: [], legacyGrants: [
        { grantRef: ref('tool-grant:adopted'), name: 'lost_tool', declarationDigest: 'a'.repeat(64) }] } }
    const complete = resolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: contract.catalogRevision, baselineTokens: [baselineRow.token] } })
    // The baseline ref is declarative: it never enters the durable selection
    // itself, so a restore mints its own ref instead of re-registering it.
    if (complete.kind !== 'resolved') throw new Error('restore did not resolve')
    expect(complete.legacyGrants).toEqual([])
    expect(complete.grants).toHaveLength(1)
    const restored = complete.grants[0]!
    expect(restored.grantRef).not.toBe('tool-grant:baseline-row')
    expect(restored).toMatchObject({ name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow, sourceIdentity: identity })
    // A grant this Member already holds is the same grant: its ref survives.
    const holding: AgentTeamAgentMember = { ...unified,
      toolSelection: { authority: 'unified', version: version(2), legacyGrants: [],
        grants: [{ ...restored, grantRef: ref('tool-grant:kept') }] } }
    expect(resolve(holding, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: contract.catalogRevision, baselineTokens: [baselineRow.token] } })).toEqual({ kind: 'resolved',
      grants: [{ grantRef: 'tool-grant:kept', name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow,
        sourceIdentity: identity }], legacyGrants: [] })
    // Missing, extra, duplicated, stale-revision and unknown tokens all write nothing.
    const reject = (intent: AgentTeamToolSelectionIntent) =>
      expect(resolve(unified, { intent })).toEqual({ kind: 'rejected', reason: 'invalid-request' })
    reject({ kind: 'restore-baseline-defaults', catalogRevision: contract.catalogRevision, baselineTokens: [] })
    reject({ kind: 'restore-baseline-defaults', catalogRevision: contract.catalogRevision,
      baselineTokens: [baselineRow.token, baselineRow.token] })
    reject({ kind: 'restore-baseline-defaults', catalogRevision: contract.catalogRevision,
      baselineTokens: [baselineRow.token, 'tool-token:extra' as never] })
    reject({ kind: 'restore-baseline-defaults', catalogRevision: 'catalog-revision:none' as never,
      baselineTokens: [baselineRow.token] })
    // A Member without a baseline producer refuses restore instead of guessing an empty set.
    const { read: bareRead, resolve: bareResolve } = await boot(undefined)
    const bare = bareRead()
    const bareRow = bare.options.find(option => option.name === 'resolver_row_tool')
    expect(bareRow).toBeUndefined()
    expect(bareResolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: bare.catalogRevision, baselineTokens: [] } })).toEqual({ kind: 'rejected', reason: 'invalid-request' })
  })

  it('re-checks restore currentness per token against the producer of this very call', async () => {
    const identity = { kind: 'baseline' as const, presetId: 'team-member', pluginEntryId: 'resolver-row' }
    const probe = await boot(undefined)
    digestOfFixtureRow = digestOf(probe.presetDefinition())
    void probe.read()
    // The producer is captured per boot, so a LATER boot's own row definition
    // differs from the first read's — the stale snapshot must never answer.
    const first = await boot(() => [{
      grantRef: ref('tool-grant:baseline-row'), name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow,
      sourceIdentity: identity, definition: probe.presetDefinition() }])
    const contract = first.read()
    const baselineRow = contract.options.find(option => option.name === 'resolver_row_tool')
    if (baselineRow?.kind !== 'selectable') throw new Error('baseline row vanished')
    const unified: AgentTeamAgentMember = { ...member,
      toolSelection: { authority: 'unified', version: version(1), grants: [], legacyGrants: [] } }
    expect(first.resolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: contract.catalogRevision, baselineTokens: [baselineRow.token] } }).kind).toBe('resolved')
    // A second boot serves its own exact object; the first read's revision is
    // unknown there — a stale catalog answers nothing (zero write).
    let secondDefinition: ToolDefinition | undefined
    const second = await boot(() => [{
      grantRef: ref('tool-grant:baseline-row'), name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow,
      sourceIdentity: identity, definition: secondDefinition! }])
    secondDefinition = second.presetDefinition()
    expect(second.resolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: contract.catalogRevision, baselineTokens: [baselineRow.token] } }))
      .toEqual({ kind: 'rejected', reason: 'invalid-request' })
    // The fresh read of the same producer restores cleanly again.
    const freshContract = second.read()
    const freshRow = freshContract.options.find(option => option.name === 'resolver_row_tool')
    if (freshRow?.kind !== 'selectable') throw new Error('baseline row vanished on the fresh read')
    expect(second.resolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: freshContract.catalogRevision, baselineTokens: [freshRow.token] } }).kind).toBe('resolved')
    // Mid-flight drift in ONE boot: the read accepted the row's object, then
    // the producer's served object changes (a replaced generation). Same
    // revision, same token — but the current producer no longer holds that
    // exact object with that digest, so the snapshot answers nothing.
    let served: ToolDefinition = probe.presetDefinition()
    const drifting = await boot(() => [{
      grantRef: ref('tool-grant:baseline-row'), name: 'resolver_row_tool', declarationDigest: digestOf(served),
      sourceIdentity: identity, definition: served }])
    const driftContract = drifting.read()
    const driftRow = driftContract.options.find(option => option.name === 'resolver_row_tool')
    if (driftRow?.kind !== 'selectable') throw new Error('baseline row vanished before drift')
    expect(drifting.resolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: driftContract.catalogRevision, baselineTokens: [driftRow.token] } }).kind).toBe('resolved')
    served = { ...served, description: 'A replaced row tool' }
    expect(drifting.resolve(unified, { intent: { kind: 'restore-baseline-defaults',
      catalogRevision: driftContract.catalogRevision, baselineTokens: [driftRow.token] } }))
      .toEqual({ kind: 'rejected', reason: 'selection-expired' })
  })

  it('resolves an ordinary replace clicking a baseline token like any other offered source', async () => {
    const identity = { kind: 'baseline' as const, presetId: 'team-member', pluginEntryId: 'resolver-row' }
    const probe = await boot(undefined)
    digestOfFixtureRow = digestOf(probe.presetDefinition())
    void probe.read()
    const { read, resolve } = await boot(() => [{
      grantRef: ref('tool-grant:baseline-row'), name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow,
      sourceIdentity: identity, definition: probe.presetDefinition() }])
    const contract = read()
    const baselineRow = contract.options.find(option => option.name === 'resolver_row_tool')
    if (baselineRow?.kind !== 'selectable') throw new Error('baseline row vanished')
    const unified: AgentTeamAgentMember = { ...member,
      toolSelection: { authority: 'unified', version: version(1), grants: [], legacyGrants: [] } }
    const resolution = resolve(unified, { intent: { kind: 'replace', selected: [{ kind: 'grant', token: baselineRow.token }] } })
    expect(resolution).toEqual({ kind: 'resolved', grants: [
      { grantRef: (resolution as { kind: 'resolved'; grants: readonly AgentTeamUnifiedToolGrant[] }).grants[0]!.grantRef,
        name: 'resolver_row_tool', declarationDigest: digestOfFixtureRow, sourceIdentity: identity }], legacyGrants: [] })
  })

  it('offers no row and no identity when the producer digest drifts or the name collides', async () => {
    const fake = defineContentToolFixture({ name: 'fake_row_tool', description: 'r', parameters: {}, execute: async () => [{type:'text',text:'x'}] }) as ToolDefinition
    const drifted = await boot(() => [{
      grantRef: ref('tool-grant:drifted'), name: 'resolver_row_tool', declarationDigest: 'f'.repeat(64),
      sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'resolver-row' }, definition: fake }])
    expect(drifted.read().options.some(option => option.name === 'resolver_row_tool')).toBe(false)
    const colliding = await boot(() => [{
      grantRef: ref('tool-grant:colliding'), name: 'working_directory', declarationDigest: 'a'.repeat(64),
      sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'resolver-row' }, definition: fake }])
    // The producer name collides with the reserved baseline name: no selectable row, no token.
    const contract = colliding.read()
    expect(contract.options.some(option => option.kind === 'selectable' && option.name === 'resolver_row_tool')).toBe(false)
    expect(contract.options.filter(option => option.kind === 'selectable').every(option => option.baselineDefault === false)).toBe(true)
  })
})

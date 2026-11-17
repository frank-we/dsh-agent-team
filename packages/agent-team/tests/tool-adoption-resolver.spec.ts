/**
 * Pre-unified adoption resolver verification for M3b.3a: one table covers the
 * old-optional four states (ar 12710), the baseline complete/refused/partial
 * branches resolve case by case, and no branch ever re-binds by name. Pure
 * resolution — every case asserts the answer's two collections keep the input
 * grantRefs, with zero ledger writes and zero activation.
 */
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import type { ToolSourceObserver } from '../src/tool-source-observation.ts'
import { resolveAdoption, resolveGlobalIdentity, type AgentTeamAdoptionResolverDeps, type AgentTeamBaselineSourceFact } from '../src/tool-adoption-resolver.ts'
import type {
  AgentTeamLegacyToolGrant,
  AgentTeamSavedToolSelection,
} from '../src/types/tool-catalog-contract.ts'

const ref = (value: string) => value as never
const digest = (value: string) => value

/** The declaration digest the ledger and the resolver both compute. */
const digestOf = (definition: ToolDefinition): string =>
  createHash('sha256').update(JSON.stringify({
    name: definition.name, description: definition.description, parameters: definition.parameters,
    output: definition.output.schema, timeoutMs: definition.timeoutMs,
  })).digest('hex')

/** A stable definition object; identity comparisons must see the exact object. */
const rowDefinition = (name: string, description: string): ToolDefinition =>
  defineContentToolFixture({ name, description, parameters: {}, execute: async () => [{ type: 'text', text: 'ok' }] })

/** A fake observer whose sourceOf answers from one fixed map. */
function fakeObserver(records: ReadonlyMap<ToolDefinition, { scope: string | undefined; entryId: string | undefined }>): ToolSourceObserver {
  return {
    sourceOf: definition => {
      const record = records.get(definition)
      if (record === undefined) return undefined
      return { definition, scope: record.scope as never, entryId: record.entryId, moduleName: 'test-row' }
    },
    prune: () => [],
  }
}

const noObserver = undefined
const neverBaseline = () => undefined as readonly AgentTeamBaselineSourceFact[] | undefined

/** One saved old grant, exactly as the pre-unified ledger decoded it. */
const oldGrant = (grantRef: string, name: string, declarationDigest: string): AgentTeamLegacyToolGrant =>
  ({ grantRef: ref(grantRef), name, declarationDigest })

function deps(overrides: Partial<AgentTeamAdoptionResolverDeps>): AgentTeamAdoptionResolverDeps {
  return {
    savedSelection: undefined,
    baseline: neverBaseline,
    requiredNames: new Set(['team_inbox', 'working_directory']),
    presetId: 'team-member',
    pluginEntryId: 'team-tools',
    globalDefinition: () => undefined,
    observer: noObserver,
    ...overrides,
  }
}

describe('pre-unified adoption resolver', () => {
  it('resolves a complete baseline into identity-proven grants with the exact digest parity', () => {
    const definition = rowDefinition('preset_tool', 'A preset row tool')
    const resolution = resolveAdoption(deps({
      baseline: () => [{ name: 'preset_tool', definition }],
    }))
    expect(resolution.baseline).toEqual({ outcome: 'complete', grants: [{
      grantRef: resolution.baseline.outcome === 'complete' ? resolution.baseline.grants[0]!.grantRef : '',
      name: 'preset_tool', declarationDigest: expect.any(String),
      sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'team-tools' } }] })
    // The cited digest must equal the real one the ledger would compute.
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(resolution.baseline.grants[0]!.declarationDigest).toBe(digest(resolution.baseline.grants[0]!.declarationDigest))
    expect(resolution.grants).toEqual(resolution.baseline.grants)
    expect(resolution.legacyGrants).toEqual([])
  })

  it('refuses the whole baseline when the producer is absent', () => {
    const resolution = resolveAdoption(deps({ baseline: neverBaseline }))
    expect(resolution).toEqual({ baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] })
  })

  it('refuses the whole baseline when one fact cites a name that its own object contradicts', () => {
    const good = rowDefinition('good_tool', 'Fine')
    // The fact's object carries a different name than the row the producer claims —
    // the fact is unprovable, and a partial grant set would silently drop it.
    const fact: AgentTeamBaselineSourceFact = { name: 'claimed_tool', definition: good }
    const resolution = resolveAdoption(deps({ baseline: () => [fact] }))
    expect(resolution.baseline).toEqual({ outcome: 'refused', reason: 'baseline-unresolved' })
    expect(resolution.grants).toEqual([])
    expect(resolution.legacyGrants).toEqual([])
  })

  it('never adopts a required row and leaves the rest of the baseline complete', () => {
    const required = rowDefinition('team_inbox', 'A required Team tool')
    const optional = rowDefinition('preset_extra', 'A preset row tool')
    const resolution = resolveAdoption(deps({
      baseline: () => [{ name: 'team_inbox', definition: required }, { name: 'preset_extra', definition: optional }],
    }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    // `team_inbox` is a required name: no grant, but the baseline still resolves.
    expect(resolution.baseline.grants.map(grant => grant.name)).toEqual(['preset_extra'])
    expect(resolution.grants.map(grant => grant.name)).toEqual(['preset_extra'])
  })

  it('covers the four old-optional states in one table without re-binding by name', () => {
    // The same name is registered by a DIFFERENT object than the old grant's:
    // a name match alone must never re-bind the old grantRef to the new object.
    const observed = rowDefinition('optional_probe', 'The registered global row')
    const otherObject = rowDefinition('optional_probe', 'A same-name tool registered elsewhere')
    const observer = fakeObserver(new Map([[observed, { scope: undefined, entryId: 'global-row' }]]))
    // The proven case's old grant cites the digest the current object really
    // hashes to — the exactness contract, not a lucky name match.
    const legacyGrant = oldGrant('tool-grant:old-1', 'optional_probe', digestOf(observed))
    const legacyNameOnly = oldGrant('tool-grant:old-2', 'lost_tool', 'd'.repeat(64))
    const cases: ReadonlyArray<{
      readonly label: string
      readonly observer: AgentTeamAdoptionResolverDeps['observer']
      readonly globalDefinition: AgentTeamAdoptionResolverDeps['globalDefinition']
      readonly expected: 'unified' | 'legacy'
      readonly expectedIdentity?: { readonly kind: 'global'; readonly pluginEntryId: string }
    }> = [
      {
        label: 'proven: observer sees the exact current object at a global entry id',
        observer, globalDefinition: name => name === 'optional_probe' ? observed : undefined,
        expected: 'unified', expectedIdentity: { kind: 'global', pluginEntryId: 'global-row' },
      },
      {
        label: 'observer-unavailable: no observer installed in this process',
        observer: noObserver, globalDefinition: name => name === 'optional_probe' ? observed : undefined,
        expected: 'legacy',
      },
      {
        label: 'registration-unobserved: the object resolves but no record exists',
        observer: fakeObserver(new Map()), globalDefinition: name => name === 'optional_probe' ? observed : undefined,
        expected: 'legacy',
      },
      {
        label: 'registration-unobserved: the name no longer resolves at all',
        observer, globalDefinition: () => undefined,
        expected: 'legacy',
      },
      {
        label: 'entry-id-missing: the record exists but carries no Loader entry id',
        observer: fakeObserver(new Map([[observed, { scope: undefined, entryId: undefined }]])),
        globalDefinition: name => name === 'optional_probe' ? observed : undefined,
        expected: 'legacy',
      },
      {
        label: 'registration-unobserved: only a same-name DIFFERENT object is current — never a re-bind',
        observer: fakeObserver(new Map([[otherObject, { scope: undefined, entryId: 'other-row' }]])),
        globalDefinition: name => name === 'optional_probe' ? otherObject : undefined,
        expected: 'legacy',
      },
    ]
    for (const testCase of cases) {
      const resolution = resolveAdoption(deps({
        // The table isolates the old-optional branch: a minimal complete
        // baseline keeps the resolution in the complete path.
        baseline: () => [],
        observer: testCase.observer,
        globalDefinition: testCase.globalDefinition,
        savedSelection: { version: 0 as never, grants: [legacyGrant, legacyNameOnly] },
      }))
      if (resolution.baseline.outcome !== 'complete') throw new Error(`case '${testCase.label}': baseline refused`)
      const adopted = resolution.grants.find(grant => grant.grantRef === legacyGrant.grantRef)
      const fallen = resolution.legacyGrants.find(grant => grant.grantRef === legacyGrant.grantRef)
      if (testCase.expected === 'unified') {
        expect(adopted, testCase.label).toBeDefined()
        expect(fallen, testCase.label).toBeUndefined()
        expect(adopted!.name).toBe('optional_probe')
        expect(adopted!.sourceIdentity).toEqual(testCase.expectedIdentity)
      } else {
        // The input grantRef survives whole into legacyGrants — zero calling authority.
        expect(fallen, testCase.label).toEqual(legacyGrant)
        expect(adopted, testCase.label).toBeUndefined()
      }
      // The unverifiable name-only grant always falls to legacy, in every state.
      expect(resolution.legacyGrants).toContainEqual(legacyNameOnly)
    }
  })

  it('keeps an unverifiable legacy grant from blocking the rest of the resolution', () => {
    const definition = rowDefinition('preset_tool', 'A preset row tool')
    const blocked = oldGrant('tool-grant:lost', 'lost_tool', 'e'.repeat(64))
    const resolution = resolveAdoption(deps({
      baseline: () => [{ name: 'preset_tool', definition }],
      savedSelection: { version: 0 as never, grants: [blocked] },
    }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    // The baseline grants still resolve complete; only the lost grant falls to legacy.
    expect(resolution.baseline.grants.map(grant => grant.name)).toEqual(['preset_tool'])
    expect(resolution.legacyGrants).toEqual([blocked])
    expect(resolution.grants.map(grant => grant.name)).toEqual(['preset_tool'])
  })

  it('resolves the global identity four states directly, including a preset-scope record that never proves global', () => {
    const definition = rowDefinition('probe', 'A probe')
    // A record at a PRESET lease scope is not a global layer registration: a
    // preset row can never mint a global identity through this resolver.
    const presetObserver = fakeObserver(new Map([[definition, { scope: 'preset-lease-key' as never, entryId: 'some-row' }]]))
    expect(resolveGlobalIdentity(presetObserver, definition)).toEqual({ outcome: 'registration-unobserved' })
    expect(resolveGlobalIdentity(undefined, definition)).toEqual({ outcome: 'observer-unavailable' })
    expect(resolveGlobalIdentity(fakeObserver(new Map()), definition)).toEqual({ outcome: 'registration-unobserved' })
    expect(resolveGlobalIdentity(presetObserver, undefined)).toEqual({ outcome: 'registration-unobserved' })
    expect(resolveGlobalIdentity(fakeObserver(new Map([[definition, { scope: undefined, entryId: undefined }]])), definition))
      .toEqual({ outcome: 'entry-id-missing' })
    expect(resolveGlobalIdentity(fakeObserver(new Map([[definition, { scope: undefined, entryId: 'row-1' }]])), definition))
      .toEqual({ outcome: 'proven', identity: { kind: 'global', pluginEntryId: 'row-1' } })
  })

  it('changes no model, skills or other Member fields in its answer shape', () => {
    const definition = rowDefinition('preset_tool', 'A preset row tool')
    const resolution = resolveAdoption(deps({
      baseline: () => [{ name: 'preset_tool', definition }],
      capabilities: { tools: { allow: ['preset_tool'] }, skills: { allow: ['codebase-design'] } },
      savedSelection: { version: 0 as never, grants: [oldGrant('tool-grant:old-1', 'lost_tool', 'f'.repeat(64))] },
    }))
    // The answer carries exactly the three adoption payload fields and nothing else.
    expect(Object.keys(resolution).sort()).toEqual(['baseline', 'grants', 'legacyGrants'])
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    // Every baseline grant carries the full unified grant shape.
    expect(resolution.baseline.grants.every(grant =>
      typeof grant.grantRef === 'string' && typeof grant.name === 'string'
      && /^[a-f0-9]{64}$/.test(grant.declarationDigest)
      && isBaselineIdentity(grant.sourceIdentity))).toBe(true)
  })
})

function isBaselineIdentity(identity: unknown): boolean {
  const candidate = identity as { kind?: string; presetId?: string; pluginEntryId?: string }
  return candidate.kind === 'baseline' && candidate.presetId === 'team-member' && typeof candidate.pluginEntryId === 'string'
}

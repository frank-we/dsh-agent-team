/**
 * Pre-unified adoption resolver verification for M3b.3a (iteration 1): one
 * table covers the old-optional four states (ar 12710) with the exact-object
 * proof, the baseline complete/refused branches resolve case by case, and the
 * three ar-mandated counterexamples (allow intersection, same name＋same
 * digest different object, per-row baseline identity) are explicit. Pure
 * resolution — every case asserts the answer's two collections keep the input
 * grantRefs, with zero ledger writes and zero activation.
 */
import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tools'
import type { ToolSourceObserver } from '../src/tool-source-observation.ts'
import { resolveAdoption, resolveLegacyGrant, type AgentTeamAdoptionResolverDeps, type AgentTeamBaselineSourceFact, type AgentTeamLegacyGrantProof } from '../src/tool-adoption-resolver.ts'
import type {
  AgentTeamBaselineToolGrant,
  AgentTeamLegacyToolGrant,
} from '../src/types/tool-catalog-contract.ts'

const ref = (value: string) => value as never

/** The declaration digest the ledger and the resolver both compute. */
const digestOf = (definition: ToolDefinition): string =>
  createHash('sha256').update(JSON.stringify({
    name: definition.name, description: definition.description, parameters: definition.parameters,
    output: definition.output.schema, timeoutMs: definition.timeoutMs,
  })).digest('hex')

/** A stable definition object; identity comparisons must see the exact object. */
const rowDefinition = (name: string, description: string): ToolDefinition =>
  defineContentToolFixture({ name, description, parameters: {}, execute: async () => [{ type: 'text', text: 'ok' }], })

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

/** One per-row verified baseline fact, exactly as the producer hands it over. */
const baselineFact = (grantRef: string, definition: ToolDefinition, entryId: string,
  presetId = 'team-member'): AgentTeamBaselineSourceFact =>
  ({ grantRef: ref(grantRef), name: definition.name, declarationDigest: digestOf(definition),
    sourceIdentity: { kind: 'baseline', presetId, pluginEntryId: entryId }, definition })

function deps(overrides: Partial<AgentTeamAdoptionResolverDeps>): AgentTeamAdoptionResolverDeps {
  return {
    savedSelection: undefined,
    baseline: neverBaseline,
    requiredNames: new Set(['team_inbox', 'working_directory']),
    expectedPresetId: 'team-member',
    globalDefinition: () => undefined,
    observer: noObserver,
    ...overrides,
  }
}

describe('pre-unified adoption resolver', () => {
  it('resolves a complete baseline keeping every fact its own grantRef, digest and row identity', () => {
    // Two Loader rows: each fact keeps ITS OWN ref, digest and entryId — a
    // uniform top-level identity across rows is exactly the fabrication the
    // contract refuses.
    const rowA = baselineFact('tool-grant:row-a', rowDefinition('preset_tool_a', 'First preset row'), 'entry-a')
    const rowB = baselineFact('tool-grant:row-b', rowDefinition('preset_tool_b', 'Second preset row'), 'entry-b')
    const resolution = resolveAdoption(deps({ baseline: () => [rowA, rowB] }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(resolution.baseline.grants).toEqual([
      { grantRef: ref('tool-grant:row-a'), name: 'preset_tool_a', declarationDigest: rowA.declarationDigest,
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-a' } },
      { grantRef: ref('tool-grant:row-b'), name: 'preset_tool_b', declarationDigest: rowB.declarationDigest,
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-b' } },
    ])
    expect(resolution.grants).toEqual(resolution.baseline.grants)
    expect(resolution.legacyGrants).toEqual([])
  })

  it('refuses the whole baseline when the producer is absent', () => {
    const resolution = resolveAdoption(deps({ baseline: neverBaseline }))
    expect(resolution).toEqual({ baseline: { outcome: 'refused', reason: 'baseline-unresolved' }, grants: [], legacyGrants: [] })
  })

  it('refuses the whole baseline when one fact contradicts its own object or lacks its identity', () => {
    const good = rowDefinition('good_tool', 'Fine')
    // The fact's object carries a different name than the row claims — the
    // fact is unprovable, and a partial grant set would silently drop it.
    const contradictory: AgentTeamBaselineSourceFact =
      { ...baselineFact('tool-grant:claimed', good, 'entry-a'), name: 'claimed_tool' }
    expect(resolveAdoption(deps({ baseline: () => [contradictory] })).baseline)
      .toEqual({ outcome: 'refused', reason: 'baseline-unresolved' })
    // A fact whose identity lacks its stable entryId is unusable: refuse whole.
    const noEntry: AgentTeamBaselineSourceFact =
      { ...baselineFact('tool-grant:no-entry', good, ''), definition: good }
    expect(resolveAdoption(deps({ baseline: () => [noEntry] })).baseline)
      .toEqual({ outcome: 'refused', reason: 'baseline-unresolved' })
  })

  it('narrows the baseline to the explicit allow intersection and never widens authority', () => {
    // The ar Critical 1 counterexample: the user allowed only `a`; the real
    // preset baseline serves [a, b]. Adoption must grant [a] — writing `b`
    // into the unified authority would widen what the user allowed.
    const a = baselineFact('tool-grant:a', rowDefinition('allowed_tool', 'Allowed'), 'entry-a')
    const b = baselineFact('tool-grant:b', rowDefinition('not_allowed_tool', 'Not allowed'), 'entry-b')
    const resolution = resolveAdoption(deps({
      baseline: () => [a, b],
      capabilities: { tools: { allow: ['allowed_tool'] } },
    }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(resolution.baseline.grants.map(grant => grant.name)).toEqual(['allowed_tool'])
    expect(resolution.grants.map(grant => grant.name)).toEqual(['allowed_tool'])
    // `undefined` capability intent takes the full set.
    const full = resolveAdoption(deps({ baseline: () => [a, b] }))
    if (full.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(full.baseline.grants.map(grant => grant.name)).toEqual(['allowed_tool', 'not_allowed_tool'])
  })

  it('never adopts a required row and leaves the rest of the baseline complete', () => {
    const required = baselineFact('tool-grant:req', rowDefinition('team_inbox', 'A required Team tool'), 'entry-team')
    const optional = baselineFact('tool-grant:opt', rowDefinition('preset_extra', 'A preset row tool'), 'entry-opt')
    const resolution = resolveAdoption(deps({ baseline: () => [required, optional] }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(resolution.baseline.grants.map(grant => grant.name)).toEqual(['preset_extra'])
    expect(resolution.grants.map(grant => grant.name)).toEqual(['preset_extra'])
  })

  it('covers the four old-optional states in one table, binding only the exact proof object', () => {
    // The proven case's object, and a same-name replacement with the SAME
    // declaration digest (only execute differs — the ar Critical 2 shape).
    const observed = rowDefinition('optional_probe', 'The registered global row')
    const sameDeclaration = defineContentToolFixture({
      name: 'optional_probe', description: 'The registered global row', parameters: {},
      execute: async () => [{ type: 'text', text: 'REPLACED BODY' }],
    })
    expect(digestOf(sameDeclaration)).toBe(digestOf(observed))
    const observer = fakeObserver(new Map([[observed, { scope: undefined, entryId: 'global-row' }]]))
    const legacyGrant = oldGrant('tool-grant:old-1', 'optional_probe', digestOf(observed))
    const legacyNameOnly = oldGrant('tool-grant:old-2', 'lost_tool', 'd'.repeat(64))
    const proof: AgentTeamLegacyGrantProof = { definition: observed, declarationDigest: digestOf(observed) }
    const cases: ReadonlyArray<{
      readonly label: string
      readonly observer: AgentTeamAdoptionResolverDeps['observer']
      readonly globalDefinition: AgentTeamAdoptionResolverDeps['globalDefinition']
      readonly proof: AgentTeamLegacyGrantProof | undefined
      readonly expected: 'unified' | 'legacy'
      readonly expectedIdentity?: { readonly kind: 'global'; readonly pluginEntryId: string }
    }> = [
      {
        label: 'proven: the current object IS the proof object, observed at a global entry id',
        observer, globalDefinition: name => name === 'optional_probe' ? observed : undefined, proof,
        expected: 'unified', expectedIdentity: { kind: 'global', pluginEntryId: 'global-row' },
      },
      {
        label: 'proof-missing: no exact proof decoded for this grantRef',
        observer, globalDefinition: name => name === 'optional_probe' ? observed : undefined, proof: undefined,
        expected: 'legacy',
      },
      {
        label: 'observer-unavailable: no observer installed in this process',
        observer: noObserver, globalDefinition: name => name === 'optional_probe' ? observed : undefined, proof,
        expected: 'legacy',
      },
      {
        label: 'registration-unobserved: the object resolves but no record exists',
        observer: fakeObserver(new Map()), globalDefinition: name => name === 'optional_probe' ? observed : undefined, proof,
        expected: 'legacy',
      },
      {
        label: 'object-replaced: the name no longer resolves at all',
        observer, globalDefinition: () => undefined, proof,
        expected: 'legacy',
      },
      {
        label: 'entry-id-missing: the record exists but carries no Loader entry id',
        observer: fakeObserver(new Map([[observed, { scope: undefined, entryId: undefined }]])),
        globalDefinition: name => name === 'optional_probe' ? observed : undefined, proof,
        expected: 'legacy',
      },
      {
        label: 'object-replaced: a same-name SAME-DIGEST different object is current — never a re-bind',
        observer: fakeObserver(new Map([[sameDeclaration, { scope: undefined, entryId: 'replacement-row' }]])),
        globalDefinition: name => name === 'optional_probe' ? sameDeclaration : undefined, proof,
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
        legacyProofs: new Map([[legacyGrant.grantRef, testCase.proof]]),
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
    const definition = baselineFact('tool-grant:opt', rowDefinition('preset_tool', 'A preset row tool'), 'entry-opt')
    const blocked = oldGrant('tool-grant:lost', 'lost_tool', 'e'.repeat(64))
    const resolution = resolveAdoption(deps({
      baseline: () => [definition],
      savedSelection: { version: 0 as never, grants: [blocked] },
    }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(resolution.baseline.grants.map(grant => grant.name)).toEqual(['preset_tool'])
    expect(resolution.legacyGrants).toEqual([blocked])
    expect(resolution.grants.map(grant => grant.name)).toEqual(['preset_tool'])
  })

  it('sends a same-object but digest-drifted saved grant to legacy instead of reviving it', () => {
    // The ar 12780 Major 1 counterexample: the object is still the exact proof
    // object and the observer proves it, but the saved grant's decoded digest
    // has drifted (or cites the proof's stale digest). The four conditions are
    // conjunctive — digest drift alone sends the grantRef to legacy whole.
    const observed = rowDefinition('optional_probe', 'The registered global row')
    const observer = fakeObserver(new Map([[observed, { scope: undefined, entryId: 'global-row' }]]))
    const driftedGrant = oldGrant('tool-grant:old-1', 'optional_probe', 'f'.repeat(64))
    const proof: AgentTeamLegacyGrantProof = { definition: observed, declarationDigest: digestOf(observed) }
    const resolution = resolveAdoption(deps({
      baseline: () => [],
      observer,
      globalDefinition: name => name === 'optional_probe' ? observed : undefined,
      legacyProofs: new Map([[driftedGrant.grantRef, proof]]),
      savedSelection: { version: 0 as never, grants: [driftedGrant] },
    }))
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    expect(resolution.legacyGrants).toEqual([driftedGrant])
    expect(resolution.grants).toEqual([])
    // A proof whose own cited digest disagrees with the saved grant is equally stale.
    const mismatchedProof: AgentTeamLegacyGrantProof = { definition: observed, declarationDigest: 'e'.repeat(64) }
    const resolution2 = resolveAdoption(deps({
      baseline: () => [],
      observer,
      globalDefinition: name => name === 'optional_probe' ? observed : undefined,
      legacyProofs: new Map([[driftedGrant.grantRef, mismatchedProof]]),
      savedSelection: { version: 0 as never, grants: [driftedGrant] },
    }))
    expect(resolution2.legacyGrants).toEqual([driftedGrant])
    expect(resolution2.grants).toEqual([])
  })

  it('refuses the whole baseline for a foreign presetId or a digest that its object contradicts', () => {
    // The ar 12780 Major 2 counterexample: the fact's identity must name THIS
    // Member's preset and cite the digest its exact object really hashes to.
    const good = rowDefinition('good_tool', 'Fine')
    const foreign = baselineFact('tool-grant:foreign', good, 'entry-a', 'other-preset')
    expect(resolveAdoption(deps({ baseline: () => [foreign] })).baseline)
      .toEqual({ outcome: 'refused', reason: 'baseline-unresolved' })
    // A wrong-but-nonempty cited digest is exactly as unusable.
    const wrongDigest: AgentTeamBaselineSourceFact =
      { ...baselineFact('tool-grant:drift', good, 'entry-a'), declarationDigest: 'c'.repeat(64) }
    expect(resolveAdoption(deps({ baseline: () => [wrongDigest] })).baseline)
      .toEqual({ outcome: 'refused', reason: 'baseline-unresolved' })
  })

  it('resolves the exact-object proof four states directly, including preset-scope records that never prove global', () => {
    const definition = rowDefinition('probe', 'A probe')
    // A record at a preset lease scope is a preset-row registration, not a
    // global layer registration: a preset row can never mint a global identity.
    const presetObserver = fakeObserver(new Map([[definition, { scope: 'preset-lease-key' as never, entryId: 'some-row' }]]))
    const proof: AgentTeamLegacyGrantProof = { definition, declarationDigest: digestOf(definition) }
    expect(resolveLegacyGrant(presetObserver, proof, definition)).toEqual({ outcome: 'registration-unobserved' })
    // Object identity first: a replacement is object-replaced even with an observer.
    const replacement = rowDefinition('probe', 'A probe')
    expect(resolveLegacyGrant(presetObserver, proof, replacement)).toEqual({ outcome: 'object-replaced' })
    expect(resolveLegacyGrant(presetObserver, undefined, definition)).toEqual({ outcome: 'proof-missing' })
    expect(resolveLegacyGrant(undefined, proof, definition)).toEqual({ outcome: 'observer-unavailable' })
    expect(resolveLegacyGrant(fakeObserver(new Map()), proof, definition)).toEqual({ outcome: 'registration-unobserved' })
    expect(resolveLegacyGrant(fakeObserver(new Map([[definition, { scope: undefined, entryId: undefined }]])), proof, definition))
      .toEqual({ outcome: 'entry-id-missing' })
    expect(resolveLegacyGrant(fakeObserver(new Map([[definition, { scope: undefined, entryId: 'row-1' }]])), proof, definition))
      .toEqual({ outcome: 'proven', identity: { kind: 'global', pluginEntryId: 'row-1' } })
  })

  it('changes no model, skills or other Member fields in its answer shape', () => {
    const fact = baselineFact('tool-grant:opt', rowDefinition('preset_tool', 'A preset row tool'), 'entry-opt')
    const resolution = resolveAdoption(deps({
      baseline: () => [fact],
      capabilities: { tools: { allow: ['preset_tool'] }, skills: { allow: ['codebase-design'] } },
      savedSelection: { version: 0 as never, grants: [oldGrant('tool-grant:old-1', 'lost_tool', 'f'.repeat(64))] },
    }))
    expect(Object.keys(resolution).sort()).toEqual(['baseline', 'grants', 'legacyGrants'])
    if (resolution.baseline.outcome !== 'complete') throw new Error('baseline refused')
    // Every baseline grant carries the fact's own proven fields — nothing minted.
    expect(resolution.baseline.grants.every(grant =>
      typeof grant.grantRef === 'string' && typeof grant.name === 'string'
      && /^[a-f0-9]{64}$/.test(grant.declarationDigest)
      && grant.sourceIdentity.kind === 'baseline' && grant.sourceIdentity.pluginEntryId === 'entry-opt')).toBe(true)
  })
})

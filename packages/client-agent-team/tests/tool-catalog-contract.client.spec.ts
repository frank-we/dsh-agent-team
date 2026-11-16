import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type {
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamSavedToolSelection,
  AgentTeamToolCatalogOption,
  AgentTeamToolSelectionIntent,
  AgentTeamToolSelectionToken,
} from '@contexera/dsh-agent-team/types'

/** Shared DTO fixture with the Host-side contract spec: one complete options read, every class present. */
const options: AgentTeamMemberToolOptionsContract = {
  catalogRevision: 'catalog:r1' as AgentTeamMemberToolOptionsContract['catalogRevision'],
  saved: {
    authority: 'unified',
    version: 3 as AgentTeamSavedToolSelection['version'],
    grants: [
      { grantRef: 'tool-grant:1' as AgentTeamSavedToolSelection['grants'][number]['grantRef'],
        name: 'bash', declarationDigest: 'a'.repeat(64),
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' } },
      { grantRef: 'tool-grant:3' as AgentTeamSavedToolSelection['grants'][number]['grantRef'], name: 'todo_write', declarationDigest: 'c'.repeat(64),
        sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' } },
    ],
    legacyGrants: [
      { grantRef: 'tool-grant:lost' as Extract<AgentTeamSavedToolSelection, { readonly authority: 'unified' }>['legacyGrants'][number]['grantRef'], name: 'lost_tool', declarationDigest: 'd'.repeat(64) },
    ],
  },
  effective: { kind: 'unknown' },
  application: { kind: 'pending' },
  options: [
    { kind: 'required', name: 'bash', description: 'Always carried' },
    { kind: 'selectable', name: 'todo_write', description: 'A pool candidate',
      sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' }, sourceEvidence: {},
      candidateRef: 'candidate:todo' as AgentTeamToolCatalogOption extends { kind: 'selectable'; candidateRef: infer C } ? C : never,
      token: 'token:todo' as AgentTeamToolSelectionToken, baselineDefault: true },
    { kind: 'selectable', name: 'timer_agent', description: 'Evidence unknown, still selectable',
      sourceIdentity: { kind: 'global', pluginEntryId: 'entry-timer' },
      candidateRef: 'candidate:timer' as AgentTeamToolCatalogOption extends { kind: 'selectable'; candidateRef: infer C } ? C : never,
      token: 'token:timer' as AgentTeamToolSelectionToken, baselineDefault: false },
    { kind: 'incompatible', name: 'heavy_probe', description: 'Observed but unusable', observedSource: { kind: 'unknown' }, reason: 'source-incompatible' },
    { kind: 'legacy', name: 'lost_tool', description: 'Adopted intent', grantRef: 'tool-grant:lost' as AgentTeamToolCatalogOption extends { kind: 'legacy'; grantRef: infer R } ? R : never },
    { kind: 'saved-unavailable', name: 'old_probe', description: 'Saved but gone', grantRef: 'tool-grant:old' as AgentTeamToolCatalogOption extends { kind: 'saved-unavailable'; grantRef: infer R } ? R : never,
      sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' }, reason: 'source-missing' },
    { kind: 'corrupt-unavailable', name: 'damaged_grant', description: 'Damaged history',
      grantRef: 'tool-grant:broken' as AgentTeamToolCatalogOption extends { kind: 'corrupt-unavailable'; grantRef: infer R } ? R : never,
      reason: 'unified-source-identity-missing' },
  ],
}

/** Consumer-side exhaustiveness: every class narrows through its own branch, no fallback. */
function optionSummary(option: AgentTeamToolCatalogOption): string {
  switch (option.kind) {
    case 'required': return `required:${option.name}`
    case 'selectable': return `selectable:${option.name}:${option.baselineDefault}`
    case 'incompatible': return `incompatible:${option.reason}`
    case 'legacy': return `legacy:${option.grantRef}`
    case 'saved-unavailable': return `saved-unavailable:${option.reason}`
    case 'corrupt-unavailable': return `corrupt-unavailable:${option.grantRef}`
  }
}

/** Retain/remove rows are listed from both collections; only `grants` may bind. */
function retainableRefs(selection: AgentTeamSavedToolSelection): readonly string[] {
  if (selection.authority === 'unified') {
    return [...selection.grants, ...selection.legacyGrants].map(grant => grant.grantRef)
  }
  return selection.grants.map(grant => grant.grantRef)
}

/** Only a narrowed `selectable` row carries a grant token. */
function grantedToken(option: AgentTeamToolCatalogOption): AgentTeamToolSelectionToken | undefined {
  if (option.kind === 'selectable') return option.token
  return undefined
}

/** Both intents flow through one discriminated submission shape. */
function intentOf(submission: AgentTeamMemberToolSelectionSubmission): string {
  const { intent } = submission
  if (intent.kind === 'replace') return `replace:${intent.selected.length}`
  return `restore-defaults:${intent.catalogRevision}:${intent.baselineTokens.length}`
}

const replaceSubmission: AgentTeamMemberToolSelectionSubmission = {
  requestId: 'request:tools-1' as AgentTeamMemberToolSelectionSubmission['requestId'],
  memberId: 'member:tools' as AgentTeamMemberToolSelectionSubmission['memberId'],
  expectedSelectionVersion: 3 as AgentTeamMemberToolSelectionSubmission['expectedSelectionVersion'],
  intent: { kind: 'replace', selected: [] },
}

const restoreSubmission: AgentTeamMemberToolSelectionSubmission = {
  requestId: 'request:tools-2' as AgentTeamMemberToolSelectionSubmission['requestId'],
  memberId: 'member:tools' as AgentTeamMemberToolSelectionSubmission['memberId'],
  expectedSelectionVersion: 3 as AgentTeamMemberToolSelectionSubmission['expectedSelectionVersion'],
  intent: { kind: 'restore-baseline-defaults', catalogRevision: options.catalogRevision, baselineTokens: [grantedToken(options.options[1]!)!] },
}

describe('C0 tool catalog client contract', () => {
  it('renders every option class exhaustively and grants tokens on selectable rows only', () => {
    const summaries = options.options.map(optionSummary)
    expect(summaries).toEqual([
      'required:bash',
      'selectable:todo_write:true',
      'selectable:timer_agent:false',
      'incompatible:source-incompatible',
      'legacy:tool-grant:lost',
      'saved-unavailable:source-missing',
      'corrupt-unavailable:tool-grant:broken',
    ])
    expect(new Set(options.options.map(option => option.kind)).size).toBe(6)
    expect(options.options.filter(option => grantedToken(option) !== undefined).map(option => option.name)).toEqual(['todo_write', 'timer_agent'])
  })

  it('consumes the unified double collection and the legacy selection through one authority discriminator', () => {
    expect(retainableRefs(options.saved)).toEqual(['tool-grant:1', 'tool-grant:3', 'tool-grant:lost'])
    const legacySaved: AgentTeamSavedToolSelection = {
      version: 1 as AgentTeamSavedToolSelection['version'],
      grants: [{ grantRef: 'tool-grant:old' as AgentTeamSavedToolSelection['grants'][number]['grantRef'], name: 'old_probe', declarationDigest: 'e'.repeat(64) }],
    }
    expect(retainableRefs(legacySaved)).toEqual(['tool-grant:old'])
  })

  it('reads both intents from the same submission shape, revision on restore-default only', () => {
    expect(intentOf(replaceSubmission)).toBe('replace:0')
    expect(intentOf(restoreSubmission)).toBe(`restore-defaults:${options.catalogRevision}:1`)
  })

  it('keeps the fixture free of loose token probes and escape hatches', () => {
    const source = readFileSync(new URL(import.meta.url), 'utf8')
    const escape = ` as ` + 'never'
    const loose = ` as ` + 'any'
    expect(source).not.toContain(escape)
    expect(source).not.toContain(loose)
    expect(source).not.toContain(`'token` + `' in `)
  })
})

// Compile-only negative fixtures: each `@ts-expect-error` marks a shape the contract forbids.

// @ts-expect-error -- ordinary `replace` defends with expectedSelectionVersion, not a catalog revision
const badReplace: AgentTeamToolSelectionIntent = { kind: 'replace', selected: [], catalogRevision: options.catalogRevision }
void badReplace

// A saved-unavailable row must carry the saved technical identity, here too.
const badSavedUnavailable = {
  kind: 'saved-unavailable', name: 'old_probe', description: 'Saved but gone', grantRef: options.saved,
  reason: 'source-missing',
} as const
// @ts-expect-error -- the object lacks the mandatory saved technical identity
const checkedSavedUnavailable: AgentTeamToolCatalogOption = badSavedUnavailable
void checkedSavedUnavailable

// Un-narrowed token access is a compile error, so no loose probing can creep back in.
// @ts-expect-error -- only a narrowed `selectable` row carries a token
const looseToken: AgentTeamToolSelectionToken = options.options[3]!.token
void looseToken

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type {
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamRequestId,
  AgentTeamSavedToolSelection,
  AgentTeamToolCandidateRef,
  AgentTeamToolCatalogChangeResult,
  AgentTeamToolCatalogChangeScope,
  AgentTeamToolCatalogOption,
  AgentTeamToolGrantRef,
  AgentTeamToolSelectionIntent,
  AgentTeamToolSelectionToken,
  AgentTeamToolSelectionVersion,
  AgentTeamToolSourceEvidence,
} from '@contexera/dsh-agent-team/types'

const candidateRef = (value: string): AgentTeamToolCandidateRef => value as AgentTeamToolCandidateRef
const grantRef = (value: string): AgentTeamToolGrantRef => value as AgentTeamToolGrantRef
const memberId = (value: string): AgentTeamMemberId => value as AgentTeamMemberId
const requestId = (value: string): AgentTeamRequestId => value as AgentTeamRequestId
const token = (value: string): AgentTeamToolSelectionToken => value as AgentTeamToolSelectionToken
const selectionVersion = (value: number): AgentTeamToolSelectionVersion => value as AgentTeamToolSelectionVersion

/** Shared DTO fixture with the Host-side contract spec: one complete options read, every class present. */
const options: AgentTeamMemberToolOptionsContract = {
  catalogRevision: 'catalog:r1' as AgentTeamMemberToolOptionsContract['catalogRevision'],
  saved: {
    authority: 'unified',
    version: selectionVersion(3),
    grants: [
      { grantRef: grantRef('tool-grant:1'), name: 'bash', declarationDigest: 'a'.repeat(64),
        sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' } },
      { grantRef: grantRef('tool-grant:3'), name: 'todo_write', declarationDigest: 'c'.repeat(64),
        sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' } },
    ],
    legacyGrants: [
      { grantRef: grantRef('tool-grant:lost'), name: 'lost_tool', declarationDigest: 'd'.repeat(64) },
    ],
  },
  effective: { kind: 'unknown' },
  application: { kind: 'pending' },
  options: [
    { kind: 'required', name: 'bash', description: 'Always carried' },
    { kind: 'selectable', name: 'todo_write', description: 'A pool candidate',
      sourceIdentity: { kind: 'pool', rowId: 'official-tool-todo' }, sourceEvidence: { pluginName: 'dsh-core' },
      candidateRef: candidateRef('candidate:todo'), token: token('token:todo'), baselineDefault: true },
    { kind: 'selectable', name: 'timer_agent', description: 'Evidence unknown, still selectable',
      sourceIdentity: { kind: 'global', pluginEntryId: 'entry-timer' },
      candidateRef: candidateRef('candidate:timer'), token: token('token:timer'), baselineDefault: false },
    { kind: 'incompatible', name: 'heavy_probe', description: 'Observed but unusable',
      observedSource: { kind: 'global', pluginEntryId: 'entry-timer' },
      reason: { code: 'required-service-missing', detail: 'observed global registration entry-timer runs no tool-only surface' } },
    { kind: 'legacy', name: 'lost_tool', description: 'Adopted intent', grantRef: grantRef('tool-grant:lost') },
    { kind: 'saved-unavailable', name: 'old_probe', description: 'Saved but gone', grantRef: grantRef('tool-grant:old'),
      sourceIdentity: { kind: 'baseline', presetId: 'team-member', pluginEntryId: 'entry-bash' }, reason: 'source-missing' },
    { kind: 'corrupt-unavailable', name: 'damaged_grant', description: 'Damaged history',
      grantRef: grantRef('tool-grant:broken'), reason: 'unified-source-identity-missing' },
  ],
}

/** Consumer-side exhaustiveness: every class narrows through its own branch, no fallback. */
function optionSummary(option: AgentTeamToolCatalogOption): string {
  switch (option.kind) {
    case 'required': return `required:${option.name}`
    case 'selectable': return `selectable:${option.name}:${option.baselineDefault}`
    case 'incompatible': return `incompatible:${option.reason.code}`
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
  requestId: requestId('request:tools-1'),
  memberId: memberId('member:tools'),
  expectedSelectionVersion: selectionVersion(3),
  intent: { kind: 'replace', selected: [] },
}

const restoreSubmission: AgentTeamMemberToolSelectionSubmission = {
  requestId: requestId('request:tools-2'),
  memberId: memberId('member:tools'),
  expectedSelectionVersion: selectionVersion(3),
  intent: { kind: 'restore-baseline-defaults', catalogRevision: options.catalogRevision, baselineTokens: [token('token:todo')] },
}

describe('C0 tool catalog client contract', () => {
  it('renders every option class exhaustively and grants tokens on selectable rows only', () => {
    const summaries = options.options.map(optionSummary)
    expect(summaries).toEqual([
      'required:bash',
      'selectable:todo_write:true',
      'selectable:timer_agent:false',
      'incompatible:required-service-missing',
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
      version: selectionVersion(1),
      grants: [{ grantRef: grantRef('tool-grant:old'), name: 'old_probe', declarationDigest: 'e'.repeat(64) }],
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
    expect(source).not.toContain(`? C : n` + 'ever')
  })
})

// Compile-only negative fixtures: each `@ts-expect-error` marks a shape the contract forbids.

// @ts-expect-error -- ordinary `replace` defends with expectedSelectionVersion, not a catalog revision
const badReplace: AgentTeamToolSelectionIntent = { kind: 'replace', selected: [], catalogRevision: options.catalogRevision }
void badReplace

// A saved-unavailable row must carry the saved technical identity; the grantRef itself is legal,
// so the directive below is consumed by the missing `sourceIdentity` only.
// @ts-expect-error -- only a valid unified grant can project this row, so identity is mandatory
const badSavedUnavailable: AgentTeamToolCatalogOption = {
  kind: 'saved-unavailable', name: 'old_probe', description: 'Saved but gone', grantRef: grantRef('tool-grant:old'),
  reason: 'source-missing',
}
void badSavedUnavailable

// @ts-expect-error -- an evidence object with no proven fact matches neither union member; omit the field instead
const badEvidence: AgentTeamToolSourceEvidence = {}
void badEvidence

// The tool-catalog subscription scope carries no caller-supplied epoch.
// @ts-expect-error -- the epoch is Host-owned state; a subscriber sends the pure kind only
const badScope: AgentTeamToolCatalogChangeScope = { kind: 'tool-catalog', toolCatalogEpoch: 4 }
void badScope

// The Host-owned result shape is the only place an epoch travels.
const catalogChange: AgentTeamToolCatalogChangeResult = { kind: 'tool-catalog', toolCatalogEpoch: 4 }
void catalogChange

// Un-narrowed token access is a compile error, so no loose probing can creep back in.
// @ts-expect-error -- only a narrowed `selectable` row carries a token
const looseToken: AgentTeamToolSelectionToken = options.options[3]!.token
void looseToken

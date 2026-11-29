/**
 * Profile authoring: where every value in a submission comes from.
 *
 * The seam under test is provenance, not shape. A request's fence is a number the Host reported; an edit carries
 * the untouched fields forward from the revision it was derived from; a refusal is read from the closed vocabulary
 * rather than from its wording. Each of those fails silently in production — the save succeeds, and the field
 * nobody mentioned has quietly changed — so each is asserted against the Host's own revision here.
 */
import { describe, expect, it } from 'vitest'
import type {
  AgentTeamAgentProfile,
  AgentTeamAgentProfileConfig,
  AgentTeamMemberDesiredProfileRejection,
  AgentTeamMemberProfileRejection,
  AgentTeamProfileRevision,
  AgentTeamRequestId,
} from '@contexera/dsh-agent-team/types'
import {
  agentProfileRequest,
  configInputFor,
  desiredProfileRequest,
  desiredRecoveryOf,
  draftOf,
  fenceOf,
  memberProfileRequest,
  outcomeOf,
  recoveryOf,
  type ProfileAuthoringKey,
  type ProfileDraftBase,
} from '../src/client/profile/profile-authoring.ts'
import { en, zh, type TeamKey } from '../src/client/locales.ts'

const requestId = 'r-1' as AgentTeamRequestId

const config = (overrides: Partial<AgentTeamAgentProfileConfig> = {}): AgentTeamAgentProfileConfig => ({
  persona: 'the first persona',
  preset: 'team-member',
  model: { kind: 'inherit-host-default' },
  skills: { kind: 'unrestricted' },
  tools: { kind: 'limited', allow: ['read', 'write'] },
  permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'set', value: 'granted' }, network: { kind: 'unset' } },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'set', value: 2 } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'set', value: 3 } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'set', value: true } },
  ...overrides,
})

const revision = (overrides: Partial<AgentTeamProfileRevision> = {}): AgentTeamProfileRevision => ({
  revisionId: 'rev-7' as never,
  profileId: 'profile-1' as never,
  version: 4,
  name: 'Reviewer',
  config: config(),
  origin: { kind: 'authored' },
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
  ...overrides,
})

const profile = (overrides: Partial<AgentTeamAgentProfile> = {}): AgentTeamAgentProfile => ({
  profileId: 'profile-1' as never,
  name: 'Reviewer',
  headRevisionId: 'rev-7' as never,
  headVersion: 4,
  createdAt: '2026-11-29T00:00:00.000Z',
  createdBy: 'human',
  ...overrides,
})

/**
 * The draft being edited is an *older* revision than the head: an edit fences on the head the Host reported, and a
 * fixture whose two versions agree could not tell that fence apart from the revision's own version.
 */
const olderRevision = revision({ version: 3 })
const editBase: ProfileDraftBase = { kind: 'revision', profile: profile(), revision: olderRevision }

describe('a draft reads the revision the Host froze', () => {
  it('takes every edited field from that revision, not from the profile name alone', () => {
    const draft = draftOf(editBase)
    const frozen = revision()
    expect(draft).toEqual({
      name: frozen.name,
      persona: frozen.config.persona,
      preset: frozen.config.preset,
      model: frozen.config.model,
    })
  })

  it('starts a new profile on an inherited model rather than on a minted one', () => {
    expect(draftOf({ kind: 'new' }).model).toEqual({ kind: 'inherit-host-default' })
  })
})

describe('an edit carries the untouched fields forward from the revision', () => {
  it('changes only the field the Human edited', () => {
    const draft = { ...draftOf(editBase), persona: 'a different persona' }
    const before = configInputFor(editBase, draftOf(editBase))
    const after = configInputFor(editBase, draft)
    const read = (input: object, key: string): string => JSON.stringify((input as unknown as Record<string, unknown>)[key])
    const differing = Object.keys(after).filter(key => read(before, key) !== read(after, key))
    expect(differing).toEqual(['persona'])
    expect(after.persona).toBe('a different persona')
  })

  it('keeps an unrestricted skill list unrestricted instead of narrowing it into an empty allow-list', () => {
    const input = configInputFor(editBase, { ...draftOf(editBase), persona: 'x' })
    expect('skills' in input).toBe(false)
    expect(input.tools).toEqual(['read', 'write'])
  })

  it('keeps every policy the draft does not edit, value for value', () => {
    const input = configInputFor(editBase, draftOf(editBase))
    expect(input.permissions).toEqual(revision().config.permissions)
    expect(input.budget).toEqual(revision().config.budget)
    expect(input.memoryPolicy).toEqual(revision().config.memoryPolicy)
    expect(input.concurrency).toEqual(revision().config.concurrency)
  })
})

describe('a new profile states what it means instead of omitting it', () => {
  it('sends explicit empty allow-lists, because the Host reads an omitted list as unrestricted', () => {
    const input = configInputFor({ kind: 'new' }, { name: 'n', persona: 'p', preset: 'team-member', model: { kind: 'inherit-host-default' } })
    expect(input.skills).toEqual([])
    expect(input.tools).toEqual([])
    expect(input.permissions).toEqual({ shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } })
  })
})

describe('every fence is a number the Host reported', () => {
  it('fences a create on zero, which is what the Host compares against a profile that does not exist', () => {
    const request = agentProfileRequest({ kind: 'new' }, { name: 'n', persona: 'p', preset: 'team-member', model: { kind: 'inherit-host-default' } }, requestId)
    expect(request.expectedVersion).toBe(0)
    expect('profileId' in request).toBe(false)
  })

  it('fences an edit on the head version the read reported', () => {
    const request = agentProfileRequest(editBase, draftOf(editBase), requestId)
    expect(request.profileId).toBe('profile-1')
    expect(request.expectedVersion).toBe(4)
    expect(olderRevision.version).toBe(3)
  })

  it('sends no fence at all when the Host reported no desired version', () => {
    expect(fenceOf({ source: 'legacy-synthesis', revisionId: 'rev-7' as never })).toBeUndefined()
    expect(fenceOf({ source: 'durable', revisionId: 'rev-7' as never, version: 3 })).toBe(3)
  })

  it('submits only the Member difference the Host turns into a revision', () => {
    const request = memberProfileRequest({
      requestId, memberId: 'm-1' as never, expectedVersion: 2,
      sourceRevisionId: 'rev-7' as never, draft: { name: 'Local', persona: 'local persona', preset: 'team-member', model: { kind: 'inherit-host-default' } },
    })
    expect(request.persona).toBe('local persona')
    expect(request.name).toBe('Local')
    expect(request.expectedVersion).toBe(2)
    expect(Object.keys(request).sort()).toEqual(['expectedVersion', 'memberId', 'name', 'persona', 'requestId', 'sourceRevisionId'])
  })

  it('fences a selection on the desired version the read reported', () => {
    const request = desiredProfileRequest({ requestId, memberId: 'm-1' as never, revisionId: 'rev-7' as never, expectedDesiredVersion: 5 })
    expect(request.expectedDesiredVersion).toBe(5)
  })
})

describe('an outcome is read from the Host answer', () => {
  it('installs the profile and revision the Host returned, not the ones that were asked for', () => {
    const answered = revision({ revisionId: 'rev-9' as never, version: 5 })
    const outcome = outcomeOf({ kind: 'accepted', profile: profile({ headVersion: 5 }), revision: answered, receipt: { operationId: 'op' } as never })
    expect(outcome.kind).toBe('accepted')
    if (outcome.kind !== 'accepted') return
    expect(outcome.revision.revisionId).toBe('rev-9')
    expect(outcome.profile.headVersion).toBe(5)
  })

  it('keeps a conflict to the head the Host reported', () => {
    const outcome = outcomeOf({ kind: 'conflict', profile: null, headVersion: 6 })
    expect(outcome).toEqual({ kind: 'conflict', headVersion: 6 })
  })

  it('never turns any outcome into an applied state', () => {
    const accepted = outcomeOf({ kind: 'accepted', profile: profile(), revision: revision(), receipt: { operationId: 'op' } as never })
    const unchanged = outcomeOf({ kind: 'unchanged', profile: profile(), revision: revision() })
    expect(JSON.stringify(accepted)).not.toContain('applied')
    expect(JSON.stringify(unchanged)).not.toContain('applied')
  })
})

describe('a refusal maps to a next action, and two codes never share one', () => {
  const SUBMISSION_REFUSALS: readonly AgentTeamMemberProfileRejection[] = [
    'unauthorized', 'host-not-ready', 'invalid-request', 'profile-unavailable',
    'preset-unavailable', 'reserved-profile', 'member-unavailable', 'revision-unavailable',
  ]
  const DESIRED_REFUSALS: readonly AgentTeamMemberDesiredProfileRejection[] = [
    'unauthorized', 'host-not-ready', 'invalid-request', 'member-unavailable', 'revision-unavailable',
  ]

  it('gives every submission refusal its own key', () => {
    const keys = SUBMISSION_REFUSALS.map(reason => recoveryOf({ kind: 'rejected', reason }))
    expect(new Set(keys).size).toBe(SUBMISSION_REFUSALS.length)
    for (const key of keys) expect(key).toBeDefined()
  })

  it('gives every desired refusal its own key', () => {
    const keys = DESIRED_REFUSALS.map(reason => desiredRecoveryOf({ kind: 'rejected', reason }))
    expect(new Set(keys).size).toBe(DESIRED_REFUSALS.length)
    for (const key of keys) expect(key).toBeDefined()
  })

  it('asks for a re-read on a conflict and a retry on a carrier failure', () => {
    expect(recoveryOf({ kind: 'conflict', headVersion: 1 })).toBe('profileRecoveryConflict')
    expect(recoveryOf({ kind: 'failed', detail: 'closed' })).toBe('profileRecoveryFailed')
  })

  it('owes no recovery sentence for an answer that needs none', () => {
    expect(recoveryOf({ kind: 'unchanged', profile: profile(), revision: revision() })).toBeUndefined()
  })

  it('lands every key it can select in both locales', () => {
    const keys: readonly ProfileAuthoringKey[] = [
      ...SUBMISSION_REFUSALS.map(reason => recoveryOf({ kind: 'rejected', reason }) as ProfileAuthoringKey),
      ...DESIRED_REFUSALS.map(reason => desiredRecoveryOf({ kind: 'rejected', reason }) as ProfileAuthoringKey),
      'profileRecoveryConflict', 'profileRecoveryFailed',
    ]
    for (const key of keys) {
      expect(zh[key].length, `zh ${key}`).toBeGreaterThan(0)
      expect(en[key as TeamKey].length, `en ${key}`).toBeGreaterThan(0)
      expect(zh[key as TeamKey]).not.toBe(en[key as TeamKey])
    }
  })
})
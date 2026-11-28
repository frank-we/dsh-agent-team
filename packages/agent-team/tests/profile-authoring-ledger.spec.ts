/**
 * Card 78 — the ledger behaviour face of Profile authoring.
 *
 * These cells read the SPEC (#76 §10.1), not the implementation: each one names
 * a fact the ledger must produce and asserts it through the durable reads
 * (`agentProfiles` / `agentProfileRevisionsOf` / `profileRevisionOf` /
 * `desiredProfileOf`) plus the record count that proves "no write happened".
 *
 * Two must-red items of #76 §10.1 are deliberately NOT cells here — both are
 * unreachable rather than untested, and the difference has to stay on the record:
 * an absent cell means "no cell", never "verified".
 *
 * `Member 直接编辑` is refused by the request type (`actor: AgentTeamHumanActor`),
 * so a ledger cell could only reach it through a cast — the green would be the
 * cast's, not a caller's. `空或未注册的 preset` beyond the empty string needs the
 * preset registry, which lives on the Host surface, not the ledger.
 *
 * The ledger's own `hasHumanAuthority` guard is two conjuncts, and only one of
 * them is dead: `actor.kind === 'human'` cannot fail because every write request
 * types its actor as `AgentTeamHumanActor`, while `actor.memberId === the
 * recorded Human` is live — a plain `{ kind: 'human', memberId: 'member:other' }`
 * passes the type and is refused at runtime, so that half is a cell (below).
 * A knife that deletes the whole guard cannot tell the halves apart: it reds the
 * cell, but it never shows which conjunct was carrying the weight. Delete one
 * conjunct at a time.
 */
import { describe, expect, it } from 'vitest'
import { addLedgerMember, agentTeamHumanActor, harness, ledgerAtBoot, requestId } from './helpers/host-harness.ts'
import type { TeamHarness } from './helpers/host-harness.ts'
import type { AgentTeamMemberId } from '../src/types.ts'
import type { AgentTeamAgentProfileConfigInput } from '../src/types/profile.ts'

const configA: AgentTeamAgentProfileConfigInput = {
  persona: '',
  preset: 'team-member',
  permissions: {
    shell: { kind: 'unset' },
    fileWrite: { kind: 'unset' },
    network: { kind: 'unset' },
  },
  delegation: { kind: 'unset' },
  concurrency: { maxParallelAttempts: { kind: 'unset' } },
  budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
  memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
}

const configB: AgentTeamAgentProfileConfigInput = { ...configA, persona: 'reviewer', preset: 'team-member-reviewer' }

const boot = async (): Promise<{ test: TeamHarness; ledger: ReturnType<typeof ledgerAtBoot>; memberId: AgentTeamMemberId }> => {
  const test = await harness(undefined, [])
  const ledger = ledgerAtBoot(test)
  const { member } = await addLedgerMember(ledger, undefined, 'member:p78' as AgentTeamMemberId)
  return { test, ledger, memberId: member.memberId }
}

const cleanup = async (test: TeamHarness): Promise<void> => {
  await test.fiber.dispose()
  await test.facility.closeAll()
}

const writes = (ledger: ReturnType<typeof ledgerAtBoot>): number => ledger.status().operationCount

describe('Agent Profile authoring', () => {
  it('creates r1, edits r2, and keeps r1 unchanged', async () => {
    const { test, ledger } = await boot()
    try {
      const r1 = await ledger.submitAgentProfile({ requestId: requestId('r1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Reviewer', config: configA })
      expect(r1.value.kind).toBe('accepted')
      if (r1.value.kind !== 'accepted') return
      const frozenPreset = r1.value.revision.config.preset
      const profileId = r1.value.profile.profileId

      const r2 = await ledger.submitAgentProfile({ requestId: requestId('r2'), actor: agentTeamHumanActor(), profileId, expectedVersion: 1, name: 'Reviewer', config: configB })
      expect(r2.value.kind).toBe('accepted')
      if (r2.value.kind !== 'accepted') return

      expect(r2.value.profile.headVersion).toBe(2)
      expect(r2.value.revision.version).toBe(2)
      expect(r2.value.revision.config.preset).toBe('team-member-reviewer')
      expect(ledger.profileRevisionOf(r1.value.revision.revisionId)?.config.preset).toBe(frozenPreset)
      expect(ledger.profileRevisionOf(r1.value.revision.revisionId)?.config.persona).toBe('')
      expect(r1.value.revision.revisionId).not.toBe(r2.value.revision.revisionId)
      expect(ledger.agentProfileRevisionsOf(profileId).map(revision => revision.version)).toStrictEqual([1, 2])
      expect(ledger.profileOf(profileId)?.headRevisionId).toBe(r2.value.revision.revisionId)
    } finally { await cleanup(test) }
  })

  it('answers unchanged for the same content and mints no second revision', async () => {
    const { test, ledger } = await boot()
    try {
      const r1 = await ledger.submitAgentProfile({ requestId: requestId('u1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Reviewer', config: configA })
      expect(r1.value.kind).toBe('accepted')
      if (r1.value.kind !== 'accepted') return
      const profileId = r1.value.profile.profileId
      const before = writes(ledger)

      const again = await ledger.submitAgentProfile({ requestId: requestId('u2'), actor: agentTeamHumanActor(), profileId, expectedVersion: 1, name: 'Reviewer', config: configA })
      expect(again.value.kind).toBe('unchanged')
      if (again.value.kind !== 'unchanged') return
      expect(again.value.revision.revisionId).toBe(r1.value.revision.revisionId)
      expect(again.value.profile.headVersion).toBe(1)
      expect(ledger.agentProfileRevisionsOf(profileId)).toHaveLength(1)
      expect(writes(ledger)).toBe(before)

      const renamed = await ledger.submitAgentProfile({ requestId: requestId('u3'), actor: agentTeamHumanActor(), profileId, expectedVersion: 1, name: 'Reviewer II', config: configA })
      expect(renamed.value.kind).toBe('accepted')
      if (renamed.value.kind !== 'accepted') return
      expect(renamed.value.profile.headVersion).toBe(2)
      expect(renamed.value.revision.name).toBe('Reviewer II')
      expect(ledger.agentProfileRevisionsOf(profileId)).toHaveLength(2)
    } finally { await cleanup(test) }
  })

  it('replays one requestId without minting a second revision', async () => {
    const { test, ledger } = await boot()
    try {
      const first = await ledger.submitAgentProfile({ requestId: requestId('same'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'N', config: configA })
      expect(first.value.kind).toBe('accepted')
      if (first.value.kind !== 'accepted') return
      const afterFirst = writes(ledger)

      const replay = await ledger.submitAgentProfile({ requestId: requestId('same'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'N', config: configA })
      expect(replay.value.kind).toBe('accepted')
      if (replay.value.kind !== 'accepted') return
      expect(replay.value.receipt).toStrictEqual(first.value.receipt)
      expect(ledger.agentProfiles().map(profile => profile.profileId)).toStrictEqual([first.value.profile.profileId])
      expect(writes(ledger)).toBe(afterFirst)

      const reused = await ledger.submitAgentProfile({ requestId: requestId('same'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Other', config: configA })
      expect(reused.value.kind).toBe('conflict')
      expect(writes(ledger)).toBe(afterFirst)
      expect(ledger.agentProfiles().map(profile => profile.profileId)).toStrictEqual([first.value.profile.profileId])
    } finally { await cleanup(test) }
  })

  it('refuses a stale fence with zero writes and the current head', async () => {
    const { test, ledger } = await boot()
    try {
      const r1 = await ledger.submitAgentProfile({ requestId: requestId('f1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Reviewer', config: configA })
      expect(r1.value.kind).toBe('accepted')
      if (r1.value.kind !== 'accepted') return
      const profileId = r1.value.profile.profileId

      const edit = await ledger.submitAgentProfile({ requestId: requestId('f2'), actor: agentTeamHumanActor(), profileId, expectedVersion: 1, name: 'Reviewer', config: configB })
      expect(edit.value.kind).toBe('accepted')
      const before = writes(ledger)

      const stale = await ledger.submitAgentProfile({ requestId: requestId('f3'), actor: agentTeamHumanActor(), profileId, expectedVersion: 1, name: 'Reviewer', config: configA })
      expect(stale.value.kind).toBe('conflict')
      if (stale.value.kind !== 'conflict') return
      expect(stale.value.headVersion).toBe(2)
      expect(ledger.profileOf(profileId)?.headVersion).toBe(2)
      expect(ledger.profileRevisionOf(ledger.profileOf(profileId)!.headRevisionId)?.config.preset).toBe('team-member-reviewer')
      expect(writes(ledger)).toBe(before)
    } finally { await cleanup(test) }
  })

  it('refuses an empty preset with zero writes', async () => {
    const { test, ledger } = await boot()
    try {
      const before = writes(ledger)
      const emptyPreset = await ledger.submitAgentProfile({ requestId: requestId('f4'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'X', config: { ...configA, preset: '  ' } })
      expect(emptyPreset.value.kind).toBe('rejected')
      if (emptyPreset.value.kind !== 'rejected') return
      expect(emptyPreset.value.reason).toBe('preset-unavailable')
      expect(writes(ledger)).toBe(before)
      expect(ledger.agentProfiles()).toHaveLength(0)
    } finally { await cleanup(test) }
  })

  it('refuses a reserved Member profile id with zero writes', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const before = writes(ledger)
      const reserved = await ledger.submitAgentProfile({ requestId: requestId('f5'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'X', config: configA, profileId: `profile:${memberId}` as never })
      expect(reserved.value.kind).toBe('rejected')
      if (reserved.value.kind !== 'rejected') return
      expect(reserved.value.reason).toBe('reserved-profile')
      expect(writes(ledger)).toBe(before)
      expect(ledger.agentProfiles()).toHaveLength(0)
    } finally { await cleanup(test) }
  })

  it('adopts one legacy Member in the same operation that sets the first desired', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const shared = await ledger.submitAgentProfile({ requestId: requestId('d1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return
      const personalId = `profile:${memberId}` as never
      const before = writes(ledger)
      expect(ledger.agentProfileRevisionsOf(personalId)).toHaveLength(0)

      const accepted = await ledger.setMemberDesiredProfile({
        requestId: requestId('first-desired'), actor: agentTeamHumanActor(), memberId,
        revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
      })
      expect(accepted.value.kind).toBe('accepted')
      if (accepted.value.kind !== 'accepted') return
      expect(writes(ledger) - before).toBe(1)
      expect(accepted.value.desired).toMatchObject({ revisionId: shared.value.revision.revisionId, version: 1 })

      const adopted = ledger.agentProfileRevisionsOf(personalId)
      expect(adopted).toHaveLength(1)
      const only = adopted[0]!
      expect(only.origin).toMatchObject({ kind: 'adopted-legacy' })
      expect(only.config.permissions.shell).toStrictEqual({ kind: 'unset' })
      expect(ledger.profileRevisionOf(only.revisionId)?.version).toBe(1)
      expect(ledger.profileRevisionOf(only.revisionId)?.config.preset).toBe('team-member')
      expect(ledger.desiredProfileOf(memberId)?.revisionId).toBe(shared.value.revision.revisionId)

      const cold = ledgerAtBoot(test)
      expect(cold.status().operationCount).toBe(writes(ledger))
      expect(cold.agentProfileRevisionsOf(personalId).map(revision => revision.version)).toStrictEqual([1])
    } finally { await cleanup(test) }
  })

  it('leaves no adoption behind when the first desired is refused', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const shared = await ledger.submitAgentProfile({ requestId: requestId('n1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return
      const personalId = `profile:${memberId}` as never

      const illegal = await ledger.setMemberDesiredProfile({
        requestId: requestId('illegal'), actor: agentTeamHumanActor(), memberId,
        revisionId: 'profile-revision:missing' as never, expectedDesiredVersion: 0,
      })
      expect(illegal.value.kind).toBe('rejected')
      if (illegal.value.kind !== 'rejected') return
      expect(illegal.value.reason).toBe('revision-unavailable')
      expect(ledger.agentProfileRevisionsOf(personalId)).toHaveLength(0)
      expect(ledger.profileOf(personalId)).toBeUndefined()

      const before = writes(ledger)
      const first = await ledger.setMemberDesiredProfile({
        requestId: requestId('first'), actor: agentTeamHumanActor(), memberId,
        revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
      })
      expect(first.value.kind).toBe('accepted')
      if (first.value.kind !== 'accepted') return
      const afterFirst = writes(ledger)
      expect(afterFirst - before).toBe(1)

      const replay = await ledger.setMemberDesiredProfile({
        requestId: requestId('first'), actor: agentTeamHumanActor(), memberId,
        revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
      })
      expect(replay.value.kind).toBe('accepted')
      if (replay.value.kind !== 'accepted') return
      expect(replay.value.receipt).toStrictEqual(first.value.receipt)
      expect(writes(ledger)).toBe(afterFirst)
      expect(ledger.agentProfileRevisionsOf(personalId)).toHaveLength(1)

      const stale = await ledger.setMemberDesiredProfile({
        requestId: requestId('stale'), actor: agentTeamHumanActor(), memberId,
        revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
      })
      expect(stale.value.kind).toBe('conflict')
      expect(writes(ledger)).toBe(afterFirst)

      const cold = ledgerAtBoot(test)
      expect(cold.status().operationCount).toBe(writes(ledger))
      expect(cold.agentProfileRevisionsOf(personalId).map(revision => revision.version)).toStrictEqual([1])
    } finally { await cleanup(test) }
  })

  it('keeps the same one-operation invariant on the first personalization', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const shared = await ledger.submitAgentProfile({ requestId: requestId('p0'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return
      const personalId = `profile:${memberId}` as never
      const before = writes(ledger)

      const badSource = await ledger.submitMemberProfile({
        requestId: requestId('bad-source'), actor: agentTeamHumanActor(), memberId, expectedVersion: 0,
        sourceRevisionId: 'profile-revision:missing' as never, diff: { persona: 'x' },
      })
      expect(badSource.value.kind).toBe('rejected')
      if (badSource.value.kind !== 'rejected') return
      expect(badSource.value.reason).toBe('revision-unavailable')
      expect(writes(ledger)).toBe(before)
      expect(ledger.agentProfileRevisionsOf(personalId)).toHaveLength(0)

      const stale = await ledger.submitMemberProfile({
        requestId: requestId('stale-personal'), actor: agentTeamHumanActor(), memberId, expectedVersion: 3,
        sourceRevisionId: shared.value.revision.revisionId, diff: { persona: 'x' },
      })
      expect(stale.value.kind).toBe('conflict')
      expect(writes(ledger)).toBe(before)

      const personal = await ledger.submitMemberProfile({
        requestId: requestId('first-personal'), actor: agentTeamHumanActor(), memberId, expectedVersion: 0,
        sourceRevisionId: shared.value.revision.revisionId, diff: { persona: 'x' },
      })
      expect(personal.value.kind).toBe('accepted')
      if (personal.value.kind !== 'accepted') return
      expect(writes(ledger) - before).toBe(1)

      const revisions = ledger.agentProfileRevisionsOf(personalId)
      expect(revisions.map(revision => revision.version)).toStrictEqual(revisions.map((_, index) => index + 1))
      expect(personal.value.profile.headVersion).toBe(revisions.length)

      const cold = ledgerAtBoot(test)
      expect(cold.status().operationCount).toBe(writes(ledger))
      expect(cold.agentProfileRevisionsOf(personalId).map(revision => revision.version)).toStrictEqual([1, 2])
    } finally { await cleanup(test) }
  })

  it('refuses a human actor that is not the recorded Human, on every write port', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const shared = await ledger.submitAgentProfile({ requestId: requestId('w0'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return
      const before = writes(ledger)
      const impostor = { kind: 'human', memberId: 'member:not-the-recorded-human' as AgentTeamMemberId, handle: 'not-the-recorded-human' } as const

      const authored = await ledger.submitAgentProfile({ requestId: requestId('w1'), actor: impostor, expectedVersion: 0, name: 'Planted', config: configA })
      expect(authored.value.kind).toBe('rejected')
      if (authored.value.kind !== 'rejected') return
      expect(authored.value.reason).toBe('unauthorized')

      const personalized = await ledger.submitMemberProfile({
        requestId: requestId('w2'), actor: impostor, memberId, expectedVersion: 0,
        sourceRevisionId: shared.value.revision.revisionId, diff: { persona: 'planted' },
      })
      expect(personalized.value.kind).toBe('rejected')
      if (personalized.value.kind !== 'rejected') return
      expect(personalized.value.reason).toBe('unauthorized')

      const desired = await ledger.setMemberDesiredProfile({
        requestId: requestId('w3'), actor: impostor, memberId,
        revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
      })
      expect(desired.value.kind).toBe('rejected')
      if (desired.value.kind !== 'rejected') return
      expect(desired.value.reason).toBe('unauthorized')

      expect(writes(ledger)).toBe(before)
      expect(ledger.agentProfiles().map(profile => profile.name)).toStrictEqual(['Shared'])
      expect(ledger.desiredProfileOf(memberId)).toBeUndefined()
      expect(ledger.agentProfileRevisionsOf(`profile:${memberId}` as never)).toHaveLength(0)
    } finally { await cleanup(test) }
  })

  it('submits one Member personalization against a shared source and leaves the shared profile untouched', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const shared = await ledger.submitAgentProfile({ requestId: requestId('s1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return
      const sharedFrozen = structuredClone(shared.value.revision.config)

      const personal = await ledger.submitMemberProfile({
        requestId: requestId('p1'), actor: agentTeamHumanActor(), memberId, expectedVersion: 0,
        sourceRevisionId: shared.value.revision.revisionId, diff: { persona: 'personal reviewer' },
      })
      expect(personal.value.kind).toBe('accepted')
      if (personal.value.kind !== 'accepted') return

      expect(personal.value.revision.config.persona).toBe('personal reviewer')
      expect(personal.value.revision.config.preset).toBe(configA.preset)
      expect(personal.value.revision.origin).toMatchObject({
        kind: 'member-local', memberId, sourceRevisionId: shared.value.revision.revisionId, diff: { persona: 'personal reviewer' },
      })
      expect(ledger.profileRevisionOf(shared.value.revision.revisionId)?.config).toStrictEqual(sharedFrozen)
      expect(ledger.profileOf(shared.value.profile.profileId)?.headVersion).toBe(1)
    } finally { await cleanup(test) }
  })

  it('rejects a personalization whose source is another Member personalization', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const { member: second } = await addLedgerMember(ledger, undefined, 'member:p78-other' as AgentTeamMemberId)
      const shared = await ledger.submitAgentProfile({ requestId: requestId('x1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return

      const firstPersonal = await ledger.submitMemberProfile({
        requestId: requestId('x2'), actor: agentTeamHumanActor(), memberId, expectedVersion: 0,
        sourceRevisionId: shared.value.revision.revisionId, diff: { persona: 'first' },
      })
      expect(firstPersonal.value.kind).toBe('accepted')
      if (firstPersonal.value.kind !== 'accepted') return

      const before = writes(ledger)
      const crossed = await ledger.submitMemberProfile({
        requestId: requestId('x3'), actor: agentTeamHumanActor(), memberId: second.memberId, expectedVersion: 0,
        sourceRevisionId: firstPersonal.value.revision.revisionId, diff: { persona: 'second' },
      })
      expect(crossed.value.kind).toBe('rejected')
      if (crossed.value.kind !== 'rejected') return
      expect(crossed.value.reason).toBe('revision-unavailable')
      expect(writes(ledger)).toBe(before)
      expect(ledger.agentProfileRevisionsOf(`profile:${second.memberId}` as never)).toHaveLength(0)
    } finally { await cleanup(test) }
  })

  it('reads the adopted profile back from the ledger, with legacy policy axes unset', async () => {
    const { test, ledger, memberId } = await boot()
    try {
      const shared = await ledger.submitAgentProfile({ requestId: requestId('c1'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Shared', config: configA })
      expect(shared.value.kind).toBe('accepted')
      if (shared.value.kind !== 'accepted') return
      await ledger.setMemberDesiredProfile({
        requestId: requestId('c2'), actor: agentTeamHumanActor(), memberId,
        revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
      })

      const cold = ledgerAtBoot(test)
      const personalId = `profile:${memberId}` as never
      const adopted = cold.agentProfileRevisionsOf(personalId)
      expect(adopted).toHaveLength(1)
      const only = adopted[0]!
      expect(only.origin).toMatchObject({ kind: 'adopted-legacy' })
      expect(only.config).toMatchObject({
        persona: '',
        permissions: { shell: { kind: 'unset' }, fileWrite: { kind: 'unset' }, network: { kind: 'unset' } },
        delegation: { kind: 'unset' },
        concurrency: { maxParallelAttempts: { kind: 'unset' } },
        budget: { maxTokensPerAttempt: { kind: 'unset' }, maxAttemptsPerTask: { kind: 'unset' } },
        memoryPolicy: { autoPublish: { kind: 'unset' }, requireConfirmation: { kind: 'unset' } },
      })
      expect(cold.desiredProfileOf(memberId)).toMatchObject({ revisionId: shared.value.revision.revisionId, version: 1 })
      expect(cold.profileOf(personalId)?.headRevisionId).toBe(only.revisionId)
    } finally { await cleanup(test) }
  })
})

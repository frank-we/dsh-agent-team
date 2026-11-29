/**
 * Capture tool for the card 91 replay fixture: boots the Team over memory storage, performs the two
 * writes the fixture must contain, and rewrites `desired-profile-ledger.ts` from the operation table.
 *
 * Run it BEFORE changing the desired-profile fold. A capture taken after the change records the new
 * behaviour, so the fixture would then prove nothing about operations written before it. The header
 * it writes names the commit it captured on; replaying that fixture must keep producing the values
 * this script observed, which is what card 91's replay-stability cell asserts.
 *
 *   node --import tsx packages/agent-team/tests/fixtures/capture-desired-profile-ledger.ts
 *
 * The dump is the pool's stored `operations` entries, not re-encoded domain values: replay fills
 * defaults into the latter, so a re-encoded table would not be the records this build committed.
 */
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentTeamOperation, AgentTeamOperationId } from '../../src/types.ts'
import type { AgentTeamAgentProfileConfigInput } from '../../src/types/profile.ts'
import { addLedgerMember, agentTeamHumanActor, harness, ledgerAtBoot, requestId } from '../helpers/host-harness.ts'

const config: AgentTeamAgentProfileConfigInput = {
  persona: 'captured',
  preset: 'team-member',
  // The Profile carries a model and a skill allow-list that differ from the Member's own model
  // target below. A replay that projects the Profile onto the Member row therefore produces a
  // distinguishable value instead of a coincidence, which is what the replay cell measures.
  model: { provider: 'profile', model: 'profile-large' },
  skills: ['alpha'],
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

const target = join(dirname(fileURLToPath(import.meta.url)), 'desired-profile-ledger.ts')

const head = (): string => execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()

async function main(): Promise<void> {
  const test = await harness(undefined, [])
  const ledger = ledgerAtBoot(test)
  try {
    // A Member id has to carry a uuid: the personal Profile it adopts is `profile:member:<uuid>`, and
    // the operation schema refuses any other shape, so a capture with a readable handle cannot load.
    const { member } = await addLedgerMember(ledger, undefined, `member:${crypto.randomUUID()}` as never, 'Captured', 'captured')
    const shared = await ledger.submitAgentProfile({
      requestId: requestId('p91-shared'), actor: agentTeamHumanActor(), expectedVersion: 0, name: 'Captured', config,
    })
    if (shared.value.kind !== 'accepted') throw new Error('the profile write was not accepted: ' + JSON.stringify(shared.value))
    // The model target lands BEFORE the desired write, so the desired fold is the last word on the
    // Member row. Captured the other way round, a later explicit target would overwrite whatever a
    // projection wrote, and the replay cell could not see a projection at all.
    const model = await ledger.submitMemberModelTarget({
      requestId: requestId('p91-model'), actor: agentTeamHumanActor(), memberId: member.memberId,
      model: { provider: 'captured', model: 'captured-large' }, expectedTargetVersion: 0 as never,
    })
    if (model.value.kind !== 'accepted') throw new Error(`the model-target write was not accepted: ${model.value.kind}`)
    const desired = await ledger.setMemberDesiredProfile({
      requestId: requestId('p91-desired'), actor: agentTeamHumanActor(), memberId: member.memberId,
      revisionId: shared.value.revision.revisionId, expectedDesiredVersion: 0,
    })
    if (desired.value.kind !== 'accepted') throw new Error(`the desired write was not accepted: ${desired.value.kind}`)

    const table = test.facility.get('agent_team')!.table('operations') as unknown as {
      entries(): IterableIterator<[AgentTeamOperationId, AgentTeamOperation]>
    }
    const records = [...table.entries()].map(([key, record]) => [key, record] as const)
    const kinds = records.map(([, record]) => record.kind)
    // The two kinds card 91's replay cell must be able to see; a capture without either proves nothing.
    for (const required of ['team/member-desired-profile-set', 'team/member-model-target-submitted']) {
      if (!kinds.includes(required as never)) throw new Error(`the capture holds no ${required} operation`)
    }

    const body = JSON.parse(JSON.stringify({
      capturedOn: head(),
      memberId: member.memberId,
      desiredRevisionId: desired.value.desired.revisionId,
      modelTarget: { provider: 'captured', model: 'captured-large' },
      modelTargetVersion: model.value.targetVersion,
      records,
    }))
    const header = `/**
 * A captured operation table for card 91's replay-stability cell, written by the build at
 * \`${body.capturedOn}\` **before** the desired-profile fold changed. It holds one
 * \`team/member-desired-profile-set\` and one \`team/member-model-target-submitted\` operation, so a
 * replay can check both the desired write and the (version, receipt) pair. Regenerate only by
 * re-running \`capture-desired-profile-ledger.ts\` on a build that still predates the fold change;
 * a capture taken after it records the new behaviour and would assert nothing.
 */
export interface DesiredProfileLedger {
  readonly capturedOn: string
  readonly memberId: string
  readonly desiredRevisionId: string
  readonly modelTarget: { readonly provider: string; readonly model: string }
  readonly modelTargetVersion: number
  readonly records: Array<[string, unknown]>
}

export const desiredProfileLedger = JSON.parse(${JSON.stringify(JSON.stringify(body))}) as DesiredProfileLedger
`
    await writeFile(target, header, 'utf8')
    process.stdout.write(`captured ${records.length} operations on ${body.capturedOn} → ${target}\n`)
  } finally {
    await test.fiber.dispose()
    await test.facility.closeAll()
  }
}

await main()

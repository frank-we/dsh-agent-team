/**
 * Capture tool for card 92's legacy-ledger replay fixture: boots the Team over memory storage on a
 * build that still predates the address-scoped lifecycle operation, writes the shortest state vector
 * the replay cell needs, and rewrites `lifecycle-scope-ledger.ts` from the operation table.
 *
 * Run it BEFORE adding `team/member-binding-suspended`. A capture taken after the change records the
 * new behaviour, so the fixture would then prove nothing about the operations written before it. The
 * header it writes names the commit it captured on; replaying that fixture must keep producing the
 * values this script observed, which is what card 92's replay-stability cell asserts.
 *
 *   node --import tsx packages/agent-team/tests/fixtures/capture-lifecycle-scope-ledger.ts
 *
 * The dump is the pool's stored `operations` entries, not re-encoded domain values.
 */
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import { agentTeamHostActor, agentTeamHumanActor } from '../../src/ledger.ts'
import type { AgentTeamLedger } from '../../src/ledger.ts'
import type { AgentTeamOperation, AgentTeamOperationId } from '../../src/types.ts'
import { addLedgerMember, alpha, beta, committed, harness, ledgerAtBoot, requestId } from '../helpers/host-harness.ts'

const target = join(dirname(fileURLToPath(import.meta.url)), 'lifecycle-scope-ledger.ts')

const head = (): string => execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim()

async function main(): Promise<void> {
  // Two Workspaces, so the captured vector holds an origin address and a joined one.
  const test = await harness(undefined, [alpha, beta])
  const ledger = ledgerAtBoot(test)
  try {
    const { member } = await addLedgerMember(ledger, undefined, `member:${crypto.randomUUID()}` as never, 'Captured', 'captured')
    // The join is committed or the capture proves nothing: a replay fixture without a second
    // address could not show that a retired address and an active one are both projected.
    const joined = await ledger.joinWorkspace({
      requestId: requestId('p92-join'), actor: agentTeamHumanActor(), memberId: member.memberId, workspaceId: beta,
    })
    if (!joined.committed) throw new Error('the join was refused')
    const created = await ledger.createExecutionBinding({
      requestId: requestId('p92-create'), actor: agentTeamHostActor(), memberId: member.memberId,
      workspaceId: alpha, sessionId: SessionId('session:captured-origin'),
    })
    if (!created.committed) throw new Error('the origin Binding was refused')
    const first = created.value.binding
    // One recycle, so the captured generation is not the initial 1: a replay that dropped the
    // recycled branch would still produce "a Binding", but not this one.
    const recycled = await ledger.recycleExecutionBinding({
      requestId: requestId('p92-recycle'), actor: agentTeamHostActor(), memberId: member.memberId,
      workspaceId: alpha, expectedSessionId: first.currentSessionId, expectedGeneration: first.generation,
      sessionId: SessionId('session:captured-origin-2'),
    })
    if (!recycled.committed) throw new Error('the recycle was refused')
    const second = recycled.value.binding
    // A Binding in the joined Workspace first, then retired: the captured state vector must hold an
    // active address and a retired one, or a replay that collapsed them would still look right.
    const betaCreated = await ledger.createExecutionBinding({
      requestId: requestId('p92-create-beta'), actor: agentTeamHostActor(), memberId: member.memberId,
      workspaceId: beta, sessionId: SessionId('session:captured-beta'),
    })
    if (!betaCreated.committed) throw new Error('the joined Binding was refused')
    const retired = await ledger.retireExecutionBinding({
      requestId: requestId('p92-retire'), actor: agentTeamHostActor(), memberId: member.memberId,
      workspaceId: beta, expectedSessionId: betaCreated.value.binding.currentSessionId,
      expectedGeneration: betaCreated.value.binding.generation,
    })
    if (!retired.committed) throw new Error('the retire was refused')

    const table = test.facility.get('agent_team')!.table('operations') as unknown as {
      entries(): IterableIterator<[AgentTeamOperationId, AgentTeamOperation]>
    }
    const records = [...table.entries()].map(([key, record]) => [key, record] as const)
    const kinds = records.map(([, record]) => record.kind)
    for (const required of ['team/member-binding-created', 'team/member-binding-recycled', 'team/member-binding-retired']) {
      if (!kinds.includes(required as never)) throw new Error(`the capture holds no ${required} operation`)
    }

    const body = JSON.parse(JSON.stringify({
      capturedOn: head(),
      memberId: member.memberId,
      operationCount: records.length,
      bindings: [
        { workspaceId: String(alpha), state: 'active', generation: second.generation, currentSessionId: String(second.currentSessionId) },
        { workspaceId: String(beta), state: 'retired', generation: 1, currentSessionId: 'session:captured-beta' },
      ],
      records,
    }))
    const header = `/**
 * A captured operation table for card 92's replay-stability cell, written by the build at
 * \`${body.capturedOn}\` **before** the address-scoped lifecycle operation existed. It holds a created,
 * a recycled and a retired Binding, so a replay can compare a state vector that is not all-active.
 * Regenerate only by re-running \`capture-lifecycle-scope-ledger.ts\` on a build that still predates
 * that operation; a capture taken after it records the new behaviour and would assert nothing.
 */
export interface LifecycleScopeLedger {
  readonly capturedOn: string
  readonly memberId: string
  readonly operationCount: number
  readonly bindings: ReadonlyArray<{
    readonly workspaceId: string
    readonly state: string
    readonly generation: number
    readonly currentSessionId: string
  }>
  readonly records: Array<[string, unknown]>
}

export const lifecycleScopeLedger = JSON.parse(${JSON.stringify(JSON.stringify(body))}) as LifecycleScopeLedger
`
    await writeFile(target, header, 'utf8')
    process.stdout.write(`captured ${records.length} operations on ${body.capturedOn} → ${target}\n`)
  } finally {
    await test.fiber.dispose()
    await test.facility.closeAll()
  }
}

await main()

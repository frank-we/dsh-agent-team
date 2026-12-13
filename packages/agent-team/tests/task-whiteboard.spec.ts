import { describe, expect, it, vi } from 'vitest'
// Every case boots a Host over a throwaway tree; a cold replay is the slow half of
// each one, and the window lane has already stretched a replay past vitest's
// default timeout.
vi.setConfig({ testTimeout: 30_000 })
import { AGENT_TEAM_HUMAN_MEMBER_ID } from '../src/index.ts'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { addLedgerMember, alpha, committed, harness, ledgerAtBoot, makeOwner, requestId, withTask } from './helpers/host-harness.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberActor, AgentTeamTaskWhiteboard } from '../src/types.ts'

/** The live service ledger: every write has to reach the running instance, not a boot snapshot. */
const serviceLedger = (test: Awaited<ReturnType<typeof harness>>): AgentTeamLedger =>
  (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger

/** One Project, one Task the Human dispatched, and that dispatch's revision. */
async function seedTask() {
  const test = await harness()
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId('whiteboard-project'), workspaceId: alpha, name: 'whiteboard', description: 'Whiteboard work' })
  const started = withTask(committed(await test.ctx.agentTeam.startThread({ kind: 'task', requestId: requestId('whiteboard-start'), workspaceId: alpha,
    projectRef: project.project.projectRef, body: 'Ship the whiteboard' })))
  return { test, project, taskRef: started.task.taskRef, threadRef: started.thread.threadRef, revision: started.thread.revision }
}

const DEFINE = { kind: 'define' as const, goal: 'Ship the whiteboard', gates: ['the rail shows the goal', 'the acceptor can tick a row'] }

async function defined(seed: Awaited<ReturnType<typeof seedTask>>) {
  const result = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-define'), workspaceId: alpha,
    taskRef: seed.taskRef, baseRevision: seed.revision, write: DEFINE })
  if (result.kind !== 'committed') throw new Error(`define did not commit, received ${result.kind}`)
  return result
}

async function read(seed: Awaited<ReturnType<typeof seedTask>>): Promise<AgentTeamTaskWhiteboard | undefined> {
  const result = await seed.test.ctx.agentTeam.readThread({ requestId: requestId(`whiteboard-read-${crypto.randomUUID()}`), workspaceId: alpha, taskRef: seed.taskRef })
  return result.whiteboard
}

describe('Task whiteboard writes', () => {
  it('lands the dispatcher draft in one write and a Human signature as the acceptor, and replays both', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    expect(written.whiteboard.goal).toMatchObject({ text: DEFINE.goal, author: AGENT_TEAM_HUMAN_MEMBER_ID })
    expect(written.whiteboard.goal?.at.length).toBeGreaterThan(0)
    expect(written.whiteboard.gates.map(gate => gate.label)).toEqual([...DEFINE.gates])
    expect(written.whiteboard.gates.every(gate => gate.signedBy === undefined)).toBe(true)

    const ticked = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-tick'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-2', checked: true } })
    if (ticked.kind !== 'committed') throw new Error(`tick did not commit, received ${ticked.kind}`)
    // The signature carries both halves: a name without an instant is not a signature on screen.
    expect(ticked.whiteboard.gates[1]).toMatchObject({ gateId: 'gate-2', label: DEFINE.gates[1], signedBy: AGENT_TEAM_HUMAN_MEMBER_ID })
    expect(ticked.whiteboard.gates[1]?.signedAt?.length).toBeGreaterThan(0)
    expect(ticked.whiteboard.gates[0]?.signedBy).toBeUndefined()

    const unticked = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-untick'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: ticked.thread.revision, write: { kind: 'tick', gateId: 'gate-2', checked: false } })
    if (unticked.kind !== 'committed') throw new Error(`untick did not commit, received ${unticked.kind}`)
    expect(unticked.whiteboard.gates[1]?.signedBy).toBeUndefined()
    expect(unticked.whiteboard.goal).toEqual(written.whiteboard.goal)

    // The read carries the cells; the replay rebuilds them and validates the whole ledger.
    expect(await read(seed)).toEqual(unticked.whiteboard)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('refuses a second draft once someone has claimed the Task, and appends nothing', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const ledger = serviceLedger(seed.test)
    const member = await addLedgerMember(ledger, seed.project.project.projectRef)
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('whiteboard-claim'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'claim', direction: 'hold the rail', baseRevision: written.thread.revision, actor: member.actor })).value)
    expect(claimed.task.status).toBe('in_progress')
    // The Claim itself is unread for the Human, so the read comes first; the stage fence is what
    // the second write then meets.
    await read(seed)
    // A claimed Task is past the draft: a second define must not silently move the target under the claim.
    const refused = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-late-define'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: claimed.thread.revision, write: { kind: 'define', goal: 'A different promise', gates: [] } })
    expect(refused).toEqual({ kind: 'rejected', reason: 'whiteboard-timing' })
    expect(ledgerAtBoot(seed.test).operationCommittedBy(requestId('whiteboard-late-define'))).toBeUndefined()
    expect((await read(seed))?.goal?.text).toBe(DEFINE.goal)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('refuses a draft rewrite after a Claim was finished, not only while one is active', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const ledger = serviceLedger(seed.test)
    const member = await addLedgerMember(ledger, seed.project.project.projectRef)
    const claimed = committed((await ledger.changeClaim({ requestId: requestId('whiteboard-claim-done'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'claim', direction: 'hold the rail', baseRevision: written.thread.revision, actor: member.actor })).value)
    const done = committed((await ledger.changeClaim({ requestId: requestId('whiteboard-claim-finish'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'done', baseRevision: claimed.thread.revision, actor: member.actor, claimRef: claimed.claim.claimRef })).value)
    expect(done.task.status).toBe('in_review')
    await read(seed)
    // A finished Claim is still 「接手」: the draft was worked against, so it is not a draft any more.
    const refused = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-after-done'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: done.thread.revision, write: { kind: 'define', goal: 'A different promise', gates: [] } })
    expect(refused).toEqual({ kind: 'rejected', reason: 'whiteboard-timing' })
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('refuses a writer who is not the accountable, and a draft rewrite that would drop a signature', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const ledger = serviceLedger(seed.test)
    const member = await addLedgerMember(ledger, seed.project.project.projectRef)
    await makeOwner(ledger, seed.project.project.projectRef, member.actor.memberId)
    const foreign = await ledger.writeTaskWhiteboard({ requestId: requestId('whiteboard-foreign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'define', goal: 'Mine now', gates: [] }, actor: member.actor })
    expect(foreign.value).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })

    const ticked = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-sign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true } })
    if (ticked.kind !== 'committed') throw new Error(`tick did not commit, received ${ticked.kind}`)
    // A signature is the acceptor's own act: the draft below may not drop it on the way in.
    const rewrite = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-rewrite'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: ticked.thread.revision, write: { kind: 'define', goal: 'Ship it differently', gates: ['one'] } })
    expect(rewrite).toEqual({ kind: 'rejected', reason: 'whiteboard-timing' })
    expect((await read(seed))?.gates[0]?.signedBy).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
  })

  it('answers a stale revision with the current one, keeps the old cell, and replays a repeated request', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const stale = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-stale'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: seed.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true } })
    expect(stale.kind).toBe('stale_revision')
    expect(stale.kind === 'stale_revision' && stale.revision).toBe(written.thread.revision)
    expect((await read(seed))?.gates[0]?.signedBy).toBeUndefined()

    const before = ledgerAtBoot(seed.test).operationCommittedBy(requestId('whiteboard-replay'))
    expect(before).toBeUndefined()
    const first = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-replay'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true } })
    if (first.kind !== 'committed') throw new Error(`first signature did not commit, received ${first.kind}`)
    const second = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-replay'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true } })
    // A retry after a lost answer resolves the stored record instead of signing twice.
    expect(second.kind === 'committed' && second.receipt).toEqual(first.receipt)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('refuses shapes that are not a promise, a row set, or a signature', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const cases = [
      { kind: 'define' as const, goal: '   ', gates: ['a row'] },
      { kind: 'define' as const, goal: 'Ship it', gates: ['same row', 'same row'] },
      { kind: 'tick' as const, gateId: 'gate-9', checked: true },
    ]
    for (const [index, write] of cases.entries()) {
      const refused = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId(`whiteboard-shape-${index}`), workspaceId: alpha,
        taskRef: seed.taskRef, baseRevision: written.thread.revision, write })
      expect(refused).toEqual({ kind: 'rejected', reason: 'whiteboard-shape' })
      expect(ledgerAtBoot(seed.test).operationCommittedBy(requestId(`whiteboard-shape-${index}`))).toBeUndefined()
    }
    // An empty row set is legal: a dispatcher may hand out a goal with no gate yet.
    const bare = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-bare'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'define', goal: 'Ship it', gates: [] } })
    expect(bare.kind).toBe('committed')
  })

  it('closes every whiteboard write once the Task resolves, and only the acceptor signs', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const ledger = serviceLedger(seed.test)
    const outsider = await addLedgerMember(ledger, seed.project.project.projectRef)
    // An enabled member with no acceptance standing is not an acceptor, even to draw a tick.
    const foreignTick = await ledger.writeTaskWhiteboard({ requestId: requestId('whiteboard-foreign-tick'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true }, actor: outsider.actor })
    expect(foreignTick.value).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })

    const accepted = await seed.test.ctx.agentTeam.changeTask({ requestId: requestId('whiteboard-accept'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'accept', baseRevision: written.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`accept did not commit, received ${accepted.kind}`)
    const after = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-after'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: accepted.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true } })
    expect(after).toEqual({ kind: 'rejected', reason: 'whiteboard-timing' })
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('never derives a cell from facts: a Task with no whiteboard read answers without one', async () => {
    const seed = await seedTask()
    expect(await read(seed)).toBeUndefined()
  })
})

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
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-2', checked: true, version: 1 } })
    if (ticked.kind !== 'committed') throw new Error(`tick did not commit, received ${ticked.kind}`)
    // The signature carries both halves: a name without an instant is not a signature on screen.
    expect(ticked.whiteboard.gates[1]).toMatchObject({ gateId: 'gate-2', label: DEFINE.gates[1], signedBy: AGENT_TEAM_HUMAN_MEMBER_ID })
    expect(ticked.whiteboard.gates[1]?.signedAt?.length).toBeGreaterThan(0)
    expect(ticked.whiteboard.gates[0]?.signedBy).toBeUndefined()

    const unticked = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-untick'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: ticked.thread.revision, write: { kind: 'tick', gateId: 'gate-2', checked: false, version: 1 } })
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

  it('refuses a writer who is not the accountable, and keeps a signed row as the recheck of a rewrite', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const ledger = serviceLedger(seed.test)
    const member = await addLedgerMember(ledger, seed.project.project.projectRef)
    await makeOwner(ledger, seed.project.project.projectRef, member.actor.memberId)
    const foreign = await ledger.writeTaskWhiteboard({ requestId: requestId('whiteboard-foreign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'define', goal: 'Mine now', gates: [] }, actor: member.actor })
    expect(foreign.value).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })

    const ticked = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-sign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } })
    if (ticked.kind !== 'committed') throw new Error(`tick did not commit, received ${ticked.kind}`)
    // A signature is the acceptor's own act: the draft below may not drop it on the way in, so the row keeps it
    // as the recheck the new goal requires instead of showing the row as signed.
    const rewrite = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-rewrite'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: ticked.thread.revision, write: { kind: 'define', goal: 'Ship it differently', gates: ['one'] } }))
    expect(rewrite.whiteboard.version).toBe(2)
    expect(rewrite.whiteboard.gates[0]).toMatchObject({ recheckOf: { signedBy: AGENT_TEAM_HUMAN_MEMBER_ID, version: 1 } })
    expect((await read(seed))?.gates[0]?.signedBy).toBeUndefined()
  })

  it('answers a stale revision with the current one, keeps the old cell, and replays a repeated request', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const stale = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-stale'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: seed.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } })
    expect(stale.kind).toBe('stale_revision')
    expect(stale.kind === 'stale_revision' && stale.revision).toBe(written.thread.revision)
    expect((await read(seed))?.gates[0]?.signedBy).toBeUndefined()

    const before = ledgerAtBoot(seed.test).operationCommittedBy(requestId('whiteboard-replay'))
    expect(before).toBeUndefined()
    const first = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-replay'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } })
    if (first.kind !== 'committed') throw new Error(`first signature did not commit, received ${first.kind}`)
    const second = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-replay'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } })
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
      { kind: 'tick' as const, gateId: 'gate-9', checked: true, version: 1 },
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
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 }, actor: outsider.actor })
    expect(foreignTick.value).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })

    const accepted = await seed.test.ctx.agentTeam.changeTask({ requestId: requestId('whiteboard-accept'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'accept', baseRevision: written.thread.revision })
    if (accepted.kind !== 'committed') throw new Error(`accept did not commit, received ${accepted.kind}`)
    const after = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('whiteboard-after'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: accepted.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } })
    expect(after).toEqual({ kind: 'rejected', reason: 'whiteboard-timing' })
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('never derives a cell from facts: a Task with no whiteboard read answers without one', async () => {
    const seed = await seedTask()
    expect(await read(seed)).toBeUndefined()
  })
})

describe('Task attempt lines', () => {
  /** One Member holding the Task, plus the ledger that refuses everyone else. */
  async function held(seed: Awaited<ReturnType<typeof seedTask>>, baseRevision = seed.revision, direction = 'write the rail') {
    const ledger = serviceLedger(seed.test)
    const member = await addLedgerMember(ledger, seed.project.project.projectRef)
    const claim = committed((await ledger.changeClaim({ requestId: requestId(`attempt-claim-${crypto.randomUUID()}`), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'claim', direction, baseRevision, actor: member.actor })).value)
    return { ledger, member, claim }
  }

  it('appends one line for the Member holding an active Claim and keeps every earlier line intact', async () => {
    const seed = await seedTask()
    const { ledger, member, claim } = await held(seed)
    const first = committed((await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-1'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: claim.thread.revision, write: { kind: 'appendAttempt', text: '  shipped the rail  ' }, actor: member.actor })).value)
    // The line is filed under the actor the Host proved, trimmed, with its own instant.
    expect(first.whiteboard.attempts).toHaveLength(1)
    expect(first.whiteboard.attempts?.[0]).toMatchObject({ text: 'shipped the rail', author: member.actor.memberId })
    expect(first.whiteboard.attempts?.[0]?.at.length).toBeGreaterThan(0)

    const second = committed((await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-2'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: first.thread.revision, write: { kind: 'appendAttempt', text: '更正：第一行少了 390 那一屏' }, actor: member.actor })).value)
    expect(second.whiteboard.attempts?.map(attempt => attempt.text)).toEqual(['shipped the rail', '更正：第一行少了 390 那一屏'])
    expect(await read(seed)).toEqual(second.whiteboard)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('refuses a finished Claim, a Member with no Claim, and a line that is not a line', async () => {
    const seed = await seedTask()
    const { ledger, member, claim } = await held(seed)
    const appended = committed((await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-keep'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: claim.thread.revision, write: { kind: 'appendAttempt', text: 'one line' }, actor: member.actor })).value)
    const done = committed((await ledger.changeClaim({ requestId: requestId('attempt-done'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'done', baseRevision: appended.thread.revision, actor: member.actor, claimRef: claim.claim.claimRef })).value)

    // 「接手」 is authorization here, not history: a done Claim no longer holds the write.
    const afterDone = await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-after-done'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: done.thread.revision, write: { kind: 'appendAttempt', text: 'late line' }, actor: member.actor })
    expect(afterDone.value).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })

    const outsider = await addLedgerMember(ledger, seed.project.project.projectRef)
    const foreign = await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-foreign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: done.thread.revision, write: { kind: 'appendAttempt', text: 'not mine' }, actor: outsider.actor })
    expect(foreign.value).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })

    // A blank line is refused for shape once the same Member takes the Task again.
    const again = committed((await ledger.changeClaim({ requestId: requestId('attempt-reclaim'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'claim', direction: 'second pass', baseRevision: done.thread.revision, actor: member.actor })).value)
    const bare = await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-blank'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: again.thread.revision, write: { kind: 'appendAttempt', text: '   ' }, actor: member.actor })
    expect(bare.value).toEqual({ kind: 'rejected', reason: 'whiteboard-shape' })
    expect(await read(seed)).toEqual(appended.whiteboard)
    expect(ledgerAtBoot(seed.test).operationCommittedBy(requestId('attempt-after-done'))).toBeUndefined()
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('keeps earlier lines when another owner signs a gate, and stops once the Task resolves', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const { ledger, member, claim } = await held(seed, written.thread.revision)
    const appended = committed((await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-before-tick'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: claim.thread.revision, write: { kind: 'appendAttempt', text: 'one line' }, actor: member.actor })).value)
    const owner = await addLedgerMember(ledger, seed.project.project.projectRef)
    await makeOwner(ledger, seed.project.project.projectRef, owner.actor.memberId)
    const ticked = committed((await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-tick'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: appended.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 }, actor: owner.actor })).value)
    // A signature redraws the gate list, never the attempt lines below it.
    expect(ticked.whiteboard.gates[0]?.signedBy).toBe(owner.actor.memberId)
    expect(ticked.whiteboard.attempts).toEqual(appended.whiteboard.attempts)

    await read(seed)
    const accepted = committed(await seed.test.ctx.agentTeam.changeTask({ requestId: requestId('attempt-accept'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'accept', baseRevision: ticked.thread.revision }))
    // The acceptance names the holder, so the holder's own unread is drained before the fence is read.
    await ledger.readThread({ requestId: requestId('attempt-member-read'), workspaceId: alpha, taskRef: seed.taskRef, actor: member.actor })
    const late = await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-after-accept'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: accepted.thread.revision, write: { kind: 'appendAttempt', text: 'too late' }, actor: member.actor })
    expect(late.value).toEqual({ kind: 'rejected', reason: 'whiteboard-timing' })
    expect((await read(seed))?.attempts).toEqual(appended.whiteboard.attempts)
    expect(written.whiteboard.goal?.text).toBe(DEFINE.goal)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('answers a stale revision with the current one and a repeated request with the kept receipt', async () => {
    const seed = await seedTask()
    const { ledger, member, claim } = await held(seed)
    const stale = await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-stale'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: seed.revision, write: { kind: 'appendAttempt', text: 'a line' }, actor: member.actor })
    expect(stale.value.kind).toBe('stale_revision')
    expect(stale.value.kind === 'stale_revision' && stale.value.revision).toBe(claim.thread.revision)

    const first = committed((await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-replay'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: claim.thread.revision, write: { kind: 'appendAttempt', text: 'a line' }, actor: member.actor })).value)
    const replay = await ledger.writeTaskWhiteboard({ requestId: requestId('attempt-replay'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: claim.thread.revision, write: { kind: 'appendAttempt', text: 'a line' }, actor: member.actor })
    // A retry after a lost answer returns the stored receipt instead of appending twice.
    expect(replay.value.kind === 'committed' && replay.value.receipt).toEqual(first.receipt)
    expect((await read(seed))?.attempts).toHaveLength(1)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })
it('rewrites the goal as the next board version and turns every signature into a recheck', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const first = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-sign-1'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } }))
    const second = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-sign-2'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: first.thread.revision, write: { kind: 'tick', gateId: 'gate-2', checked: true, version: 1 } }))
    expect(second.whiteboard.version).toBe(1)

    // The signatures above were the reason a rewrite used to be refused outright; now it moves the board and
    // keeps both as the recheck each row must clear under the new goal.
    const rewritten = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-rewrite'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: second.thread.revision, write: { kind: 'define', goal: 'Ship it to the next class', gates: ['still one rail', 'still one tick'] } }))
    expect(rewritten.whiteboard.version).toBe(2)
    expect(rewritten.whiteboard.gates.map(gate => gate.signedBy)).toEqual([undefined, undefined])
    expect(rewritten.whiteboard.gates.map(gate => gate.recheckOf)).toEqual([
      { signedBy: AGENT_TEAM_HUMAN_MEMBER_ID, signedAt: second.whiteboard.gates[0]?.signedAt, version: 1 },
      { signedBy: AGENT_TEAM_HUMAN_MEMBER_ID, signedAt: second.whiteboard.gates[1]?.signedAt, version: 1 },
    ])
    expect(await read(seed)).toEqual(rewritten.whiteboard)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('refuses a tick that names another board version, or none at all, and appends nothing', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const stale = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-stale'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 7 } })
    expect(stale).toMatchObject({ kind: 'rejected', reason: 'whiteboard-version' })
    const silent = await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-silent'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true } })
    expect(silent).toMatchObject({ kind: 'rejected', reason: 'whiteboard-version' })
    expect(ledgerAtBoot(seed.test).operationCommittedBy(requestId('version-stale'))).toBeUndefined()
    expect(ledgerAtBoot(seed.test).operationCommittedBy(requestId('version-silent'))).toBeUndefined()
    expect((await read(seed))?.gates[0]?.signedBy).toBeUndefined()
  })

  it('clears the recheck of the row that signs again under the new version, and only that row', async () => {
    const seed = await seedTask()
    const written = await defined(seed)
    const signed = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-sign-old'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } }))
    const both = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-sign-old-2'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: signed.thread.revision, write: { kind: 'tick', gateId: 'gate-2', checked: true, version: 1 } }))
    const rewritten = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-rewrite-2'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: both.thread.revision, write: { kind: 'define', goal: 'Same promise, new wording', gates: ['the rail shows the goal', 'the acceptor can tick a row'] } }))
    const resigned = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('version-sign-new'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: rewritten.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 2 } }))
    expect(resigned.whiteboard.version).toBe(2)
    expect(resigned.whiteboard.gates[0]).toMatchObject({ signedBy: AGENT_TEAM_HUMAN_MEMBER_ID })
    expect(resigned.whiteboard.gates[0]?.recheckOf).toBeUndefined()
    expect(resigned.whiteboard.gates[1]?.recheckOf).toMatchObject({ version: 1 })
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })
it('records every rewrite as its own Thread Activity, and a cold replay reads the same facts', async () => {
    const seed = await seedTask()
    const reader = await addLedgerMember(serviceLedger(seed.test), seed.project.project.projectRef)
    const replayReader = await addLedgerMember(serviceLedger(seed.test), seed.project.project.projectRef)
    for (const [id, member] of [['activity-follow', reader], ['activity-follow-replay', replayReader]] as const) {
      await serviceLedger(seed.test).changeAttention({ requestId: requestId(id), workspaceId: alpha,
        taskRef: seed.taskRef, action: 'follow', actor: member.actor })
    }
    const written = await defined(seed)
    const signed = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('activity-sign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } }))
    const rewritten = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('activity-rewrite'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: signed.thread.revision, write: { kind: 'define', goal: 'Ship it to the next class', gates: ['still one rail', 'still one tick'] } }))
    const live = (await serviceLedger(seed.test).readThread({ requestId: requestId('activity-read'), workspaceId: alpha,
      taskRef: seed.taskRef, actor: reader.actor })).value.facts
      .flatMap(entry => entry.fact.kind === 'activity' ? [entry.fact.activity] : [])
      .filter(candidate => candidate.kind === 'whiteboard')
    // An empty Task's first definition is 0 -> 1 and the rewrite is 1 -> 2; a tick adds no such Activity.
    expect(live.map(candidate => [candidate.version, candidate.previousVersion])).toEqual([[1, 0], [2, 1]])
    expect(live.at(-1)).toMatchObject({ actor: AGENT_TEAM_HUMAN_MEMBER_ID, sequence: rewritten.receipt.sequence,
      goalChanged: true, gatesChanged: true })
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
    // Cold replay answers the same two facts to a reader who never read them live.
    const cold = (await ledgerAtBoot(seed.test).readThread({ requestId: requestId('activity-read-cold'), workspaceId: alpha,
      taskRef: seed.taskRef, actor: replayReader.actor })).value.facts
      .flatMap(entry => entry.fact.kind === 'activity' ? [entry.fact.activity] : [])
      .filter(candidate => candidate.kind === 'whiteboard')
    expect(cold).toEqual(live)
  })

  it('says a gates-only rewrite changed the gates and not the goal', async () => {
    const seed = await seedTask()
    const reader = await addLedgerMember(serviceLedger(seed.test), seed.project.project.projectRef)
    await serviceLedger(seed.test).changeAttention({ requestId: requestId('activity-follow-2'), workspaceId: alpha,
      taskRef: seed.taskRef, action: 'follow', actor: reader.actor })
    const written = await defined(seed)
    const rewritten = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('activity-gates'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'define', goal: DEFINE.goal, gates: ['the rail shows the goal'] } }))
    const activity = (await serviceLedger(seed.test).readThread({ requestId: requestId('activity-read-2'), workspaceId: alpha,
      taskRef: seed.taskRef, actor: reader.actor })).value.facts
      .flatMap(entry => entry.fact.kind === 'activity' ? [entry.fact.activity] : [])
      .filter(candidate => candidate.kind === 'whiteboard').at(-1)
    expect(activity).toMatchObject({ version: 2, previousVersion: 1, goalChanged: false, gatesChanged: true })
    expect(rewritten.whiteboard.version).toBe(2)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

  it('answers a re-saved identical definition with no new version, no cleared signature and no Activity', async () => {
    const seed = await seedTask()
    const reader = await addLedgerMember(serviceLedger(seed.test), seed.project.project.projectRef)
    const afterReader = await addLedgerMember(serviceLedger(seed.test), seed.project.project.projectRef)
    for (const [id, member] of [['noop-follow', reader], ['noop-follow-after', afterReader]] as const) {
      await serviceLedger(seed.test).changeAttention({ requestId: requestId(id), workspaceId: alpha,
        taskRef: seed.taskRef, action: 'follow', actor: member.actor })
    }
    const written = await defined(seed)
    const signed = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('noop-sign'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: written.thread.revision, write: { kind: 'tick', gateId: 'gate-1', checked: true, version: 1 } }))
    const before = (await serviceLedger(seed.test).readThread({ requestId: requestId('noop-read-before'), workspaceId: alpha,
      taskRef: seed.taskRef, actor: reader.actor })).value.facts
      .flatMap(entry => entry.fact.kind === 'activity' ? [entry.fact.activity] : [])
      .filter(candidate => candidate.kind === 'whiteboard')
    // Same promise, only whitespace differs: the board must not move, and nobody has to sign again.
    const resaved = committed(await seed.test.ctx.agentTeam.writeTaskWhiteboard({ requestId: requestId('noop-resave'), workspaceId: alpha,
      taskRef: seed.taskRef, baseRevision: signed.thread.revision,
      write: { kind: 'define', goal: `  ${DEFINE.goal}  `, gates: DEFINE.gates.map(label => `${label} `) } }))
    expect(resaved.whiteboard.version).toBe(1)
    expect(resaved.whiteboard.gates[0]?.signedBy).toBe(AGENT_TEAM_HUMAN_MEMBER_ID)
    expect(resaved.whiteboard.gates[0]?.recheckOf).toBeUndefined()
    const after = (await serviceLedger(seed.test).readThread({ requestId: requestId('noop-read-after'), workspaceId: alpha,
      taskRef: seed.taskRef, actor: afterReader.actor })).value.facts
      .flatMap(entry => entry.fact.kind === 'activity' ? [entry.fact.activity] : [])
      .filter(candidate => candidate.kind === 'whiteboard')
    expect(after).toEqual(before)
    expect(() => ledgerAtBoot(seed.test).validate()).not.toThrow()
  })

})



import { describe, expect, it, vi } from 'vitest'
// Each case boots a Host over a throwaway tree, and a cold replay is the slow half.
vi.setConfig({ testTimeout: 30_000 })
import { addLedgerMember, agentTeamHumanActor, alpha, committed, harness, ledgerAtBoot, makeOwner, requestId, withTask } from './helpers/host-harness.ts'
import type { AgentTeamAuthorizedPromoteThreadRequest, AgentTeamAuthorizedStartThreadRequest, AgentTeamLedger } from '../src/ledger.ts'
import type { AgentTeamMemberActor, AgentTeamThreadReadResult } from '../src/types.ts'

const human = agentTeamHumanActor()

/** The live service ledger: a write has to reach the running instance, not a boot snapshot. */
const serviceLedger = (test: Awaited<ReturnType<typeof harness>>): AgentTeamLedger =>
  (test.ctx.agentTeam as unknown as { ledger: AgentTeamLedger }).ledger

/** One Project whose owner is an Agent, so every creation below goes through the Agent path. */
async function seed() {
  const test = await harness()
  const project = await test.ctx.agentTeam.createProject({ requestId: requestId('creation-project'), workspaceId: alpha,
    name: 'creation', description: 'Task creation' })
  const ledger = serviceLedger(test)
  const owner = await addLedgerMember(ledger, project.project.projectRef, 'member:owner', 'Owns', 'owner')
  await makeOwner(ledger, project.project.projectRef, owner.member.memberId)
  return { test, ledger, projectRef: project.project.projectRef, owner }
}

type Seeded = Awaited<ReturnType<typeof seed>>
const start = (team: Seeded, request: Omit<AgentTeamAuthorizedStartThreadRequest, 'workspaceId' | 'projectRef'>) =>
  team.ledger.startThread({ ...request, workspaceId: alpha, projectRef: team.projectRef })
const promote = (team: Seeded, request: Omit<AgentTeamAuthorizedPromoteThreadRequest, 'workspaceId'>) =>
  team.ledger.promoteThread({ ...request, workspaceId: alpha })
const readTask = async (team: Seeded, requestIdValue: string, taskRef: string): Promise<AgentTeamThreadReadResult> =>
  (await team.ledger.readThread({ requestId: requestId(requestIdValue), actor: team.owner.actor, workspaceId: alpha,
    taskRef: taskRef as never })).value

/** A refused creation must not have touched the ledger at all. */
function committedNothing(ledger: AgentTeamLedger, requestIdValue: string): void {
  expect(ledger.operationCommittedBy(requestIdValue as never)).toBeUndefined()
}

describe('an Agent creates a Task with its goal and gates in the same commit', () => {
  it('refuses a Task start that carries neither, and appends nothing', async () => {
    const team = await seed()
    const before = team.ledger.view({ workspaceId: alpha }).threads.length
    await expect(start(team, { requestId: requestId('no-targets'), actor: team.owner.actor, kind: 'task', body: 'Ship it' }))
      .rejects.toThrow(/task_goal_required/)
    committedNothing(team.ledger, 'no-targets')
    // A refusal is not a half-written card: no Thread, no Task, no whiteboard.
    expect(team.ledger.view({ workspaceId: alpha }).threads.length).toBe(before)
    expect(team.ledger.taskBoard(human, { workspaceId: alpha }).open).toEqual([])
    expect(() => ledgerAtBoot(team.test).validate()).not.toThrow()
  })

  it('refuses a pair with no admissible shape, naming the fault', async () => {
    const team = await seed()
    await expect(start(team, { requestId: requestId('blank-goal'), actor: team.owner.actor, kind: 'task', body: 'Ship it',
      goal: '   ', gates: ['it ships'] })).rejects.toThrow(/task_goal_required/)
    await expect(start(team, { requestId: requestId('repeated-gate'), actor: team.owner.actor, kind: 'task', body: 'Ship it',
      goal: 'Ship it', gates: ['the same row', 'the same row'] })).rejects.toThrow(/task_goal_shape.*gate 2 repeats an earlier gate/s)
    committedNothing(team.ledger, 'blank-goal')
    committedNothing(team.ledger, 'repeated-gate')
  })

  it('lands the Task and its two cells in one operation, and a cold read still sees both', async () => {
    const team = await seed()
    const started = withTask(committed((await start(team, { requestId: requestId('with-targets'), actor: team.owner.actor,
      kind: 'task', body: 'Ship it', goal: 'Ship the importer', gates: ['it imports', 'a reviewer signed'] })).value))
    // One operation carried the Thread, the Task and the whiteboard; there is no second step to lose.
    expect(started.whiteboard?.goal).toMatchObject({ text: 'Ship the importer', author: team.owner.member.memberId })
    expect(started.whiteboard?.gates.map(gate => gate.label)).toEqual(['it imports', 'a reviewer signed'])
    expect(started.whiteboard?.gates.every(gate => gate.signedBy === undefined)).toBe(true)
    expect((await readTask(team, 'read-after-start', started.task.taskRef)).whiteboard).toEqual(started.whiteboard)
    // A fresh ledger over the same records re-derives the same cells.
    const booted = ledgerAtBoot(team.test)
    expect(() => booted.validate()).not.toThrow()
    expect((await booted.readThread({ requestId: requestId('cold-read'), actor: team.owner.actor, workspaceId: alpha,
      taskRef: started.task.taskRef })).value.whiteboard).toEqual(started.whiteboard)
  })

  it('never fills the cells from the Message, a checkpoint or a Claim', async () => {
    const team = await seed()
    // The body says what the goal is; that is prose, not a commitment.
    await expect(start(team, { requestId: requestId('body-only'), actor: team.owner.actor, kind: 'task',
      body: 'Goal: ship the importer\nGates: it imports' })).rejects.toThrow(/task_goal_required/)
    // Carrying both, the recorded cells are the parameters — not the body's lines.
    const started = withTask(committed((await start(team, { requestId: requestId('body-plus-pair'), actor: team.owner.actor,
      kind: 'task', body: 'Goal: something else entirely', goal: 'ship the importer', gates: ['it imports'] })).value))
    expect(started.whiteboard?.goal?.text).toBe('ship the importer')
    expect(started.whiteboard?.gates.map(gate => gate.label)).toEqual(['it imports'])
  })
})

describe('an Agent promotes a Thread under the same rule', () => {
  it('refuses a promotion that carries neither, and leaves the discussion taskless', async () => {
    const team = await seed()
    const discussion = committed((await start(team, { requestId: requestId('discussion'), actor: team.owner.actor,
      kind: 'discussion', body: 'Should we ship the importer?' })).value)
    await expect(promote(team, { requestId: requestId('promote-blank'), actor: team.owner.actor,
      threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision })).rejects.toThrow(/task_goal_required/)
    committedNothing(team.ledger, 'promote-blank')
    const stillDiscussion = await team.ledger.readThread({ requestId: requestId('after-refusal'), actor: team.owner.actor,
      workspaceId: alpha, threadRef: discussion.thread.threadRef })
    expect(stillDiscussion.value.thread.taskRef).toBeUndefined()
    expect(() => ledgerAtBoot(team.test).validate()).not.toThrow()
  })

  it('applies one shape rule to both entrances: the same bad goal is refused by start and promote', async () => {
    const team = await seed()
    const discussion = committed((await start(team, { requestId: requestId('shape-discussion'), actor: team.owner.actor,
      kind: 'discussion', body: 'Shape check' })).value)
    const bad = { goal: 'x'.repeat(601), gates: ['one row'] }
    await expect(start(team, { requestId: requestId('shape-start'), actor: team.owner.actor, kind: 'task', body: 'Shape check', ...bad }))
      .rejects.toThrow(/task_goal_shape.*the goal is 601 characters/s)
    await expect(promote(team, { requestId: requestId('shape-promote'), actor: team.owner.actor,
      threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision, ...bad }))
      .rejects.toThrow(/task_goal_shape.*the goal is 601 characters/s)
  })

  it('lands the promoted Task and its cells together, and a cold read still sees both', async () => {
    const team = await seed()
    const discussion = committed((await start(team, { requestId: requestId('promote-discussion'), actor: team.owner.actor,
      kind: 'discussion', body: 'Promote me' })).value)
    const promoted = committed((await promote(team, { requestId: requestId('promote-with-targets'), actor: team.owner.actor,
      threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision,
      goal: 'the decision is recorded', gates: ['the Thread names the decision'] })).value)
    expect(promoted.whiteboard?.goal).toMatchObject({ text: 'the decision is recorded', author: team.owner.member.memberId })
    const booted = ledgerAtBoot(team.test)
    expect(() => booted.validate()).not.toThrow()
    expect((await booted.readThread({ requestId: requestId('cold-promote-read'), actor: team.owner.actor, workspaceId: alpha,
      taskRef: promoted.task.taskRef })).value.whiteboard).toEqual(promoted.whiteboard)
  })
})

describe('the Human paths are untouched', () => {
  it('still starts a Task with both cells empty, exactly as before', async () => {
    const team = await seed()
    const started = withTask(committed((await start(team, { requestId: requestId('human-start'), actor: human,
      kind: 'task', body: 'Human dispatch' })).value))
    expect(started.whiteboard).toBeUndefined()
    expect((await team.ledger.readThread({ requestId: requestId('human-read'), actor: human, workspaceId: alpha,
      taskRef: started.task.taskRef })).value.whiteboard).toBeUndefined()
  })

  it('still promotes a Thread into an empty card, exactly as before', async () => {
    const team = await seed()
    const discussion = committed((await start(team, { requestId: requestId('human-discussion'), actor: human,
      kind: 'discussion', body: 'Human discussion' })).value)
    const promoted = committed((await promote(team, { requestId: requestId('human-promote'), actor: human,
      threadRef: discussion.thread.threadRef, baseRevision: discussion.thread.revision })).value)
    expect(promoted.whiteboard).toBeUndefined()
    expect(promoted.task.accountable).toBe('member:human' as never)
    // An Agent owner still sees the card; the empty cells are the card's old shape, not a refusal.
    expect(team.ledger.getTask(promoted.task.taskRef)?.accountable).toBe('member:human' as never)
  })

  it('keeps the dispatch port rules unchanged: a Task is still written by whoever dispatched it', async () => {
    const team = await seed()
    const started = withTask(committed((await start(team, { requestId: requestId('redraft-start'), actor: team.owner.actor,
      kind: 'task', body: 'Ship it', goal: 'ship the importer', gates: ['it imports'] })).value))
    // An Agent dispatched this card, so the Human's port answers what it always answered: not its write.
    const refused = (await team.ledger.writeTaskWhiteboard({ requestId: requestId('redraft-agent-card'), actor: human,
      workspaceId: alpha, taskRef: started.task.taskRef, baseRevision: started.thread.revision,
      write: { kind: 'define', goal: 'ship the importer faster', gates: ['it imports'] } })).value
    expect(refused).toEqual({ kind: 'rejected', reason: 'whiteboard-writer' })
    // The port still writes the card the Human itself dispatched, unchanged by the Agent path.
    const own = withTask(committed((await start(team, { requestId: requestId('human-dispatch'), actor: human,
      kind: 'task', body: 'Human dispatch' })).value))
    const written = (await team.ledger.writeTaskWhiteboard({ requestId: requestId('human-define'), actor: human, workspaceId: alpha,
      taskRef: own.task.taskRef, baseRevision: own.thread.revision,
      write: { kind: 'define', goal: 'a human goal', gates: ['a human gate'] } })).value
    expect(written.kind).toBe('committed')
    if (written.kind !== 'committed') throw new Error('human define did not commit')
    expect(written.whiteboard.goal?.text).toBe('a human goal')
  })

  it('refuses a discussion that carries a whiteboard instead of dropping it', async () => {
    const team = await seed()
    await expect(start(team, { requestId: requestId('discussion-with-pair'), actor: team.owner.actor, kind: 'discussion',
      body: 'Talk first', goal: 'ship it', gates: ['it ships'] })).rejects.toThrow(/task_goal_shape/)
    committedNothing(team.ledger, 'discussion-with-pair')
  })
})

describe('a replayed creation request keeps its answer', () => {
  it('answers the same request id with the recorded card rather than a second one', async () => {
    const team = await seed()
    const request = { requestId: requestId('retry-start'), actor: team.owner.actor as AgentTeamMemberActor, kind: 'task' as const,
      body: 'Ship it', goal: 'ship the importer', gates: ['it imports'] }
    const first = withTask(committed((await start(team, request)).value))
    const again = withTask(committed((await start(team, request)).value))
    expect(again.thread.threadRef).toBe(first.thread.threadRef)
    expect(again.whiteboard).toEqual(first.whiteboard)
    // A second identity under the same request id is a collision, not a new card.
    await expect(start(team, { ...request, goal: 'a different promise' })).rejects.toThrow(/reused with a different operation or payload/)
  })
})

/**
 * A retired Member keeps its identity and stops taking new work.
 *
 * The roster read is not only a roster: the Client resolves historical mentions, member chips, message authors and
 * claim rows from the same rows. Filtering archived Members out of it therefore does not clean a list, it deletes the
 * identity directory — a Member that sent Messages would render as an unknown name, and a body that named it would
 * lose its chip. So archival keeps the row and marks it unworkable, and every cell below is a regression cell over
 * that decision rather than a feature built here.
 *
 * Cells, and the change each one forbids (one mechanism per change; ①b is bitten by the roster filter as a
 * precondition while keeping its own). The two ①c cells read the same rows through the Client's resolvers and live in
 * `client-agent-team/tests/member-retirement-resolvers.spec.ts`, where those modules compile with JSX enabled:
 *
 *   ①a        keep the archived row in `members`             ← adding a state filter to the roster read
 *   ①b        pin the archived/retired availability values    ← reporting a retired row as workable
 *   ②i        edit refuses, naming the state                  ← dropping `updateMember`'s archived branch
 *   ②ii       join-address refuses, naming the state          ← dropping `joinWorkspace`'s archived branch
 *   ②iii      address lifecycle refuses, naming the state     ← dropping the binding transition's archived branch
 *   ②iv       a hand-typed retired handle stays prose          ← letting archived handles into the mention candidates
 *   ③         the Task it took part in still reads its attempt ← clearing task contexts on the archival branch
 *
 * The ①c cells deliberately read the roster the Host returns rather than a hand-built fixture: a fixture would prove
 * the resolver depends on *some* row while leaving the cell blind to the filter this card forbids.
 */
import { afterEach, describe, expect, it } from 'vitest'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { EmptyAdapter, cleanups, realHarness, requestId } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

/** One live Member in one Project, plus the reads every cell starts from. */
async function world() {
  const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
  const project = await ctx.agentTeam.createProject({
    requestId: requestId('retirement-project'), workspaceId, name: 'Retirement', description: 'Retirement roster',
  })
  const projectRef = project.project.projectRef
  const handle = 'retiring'
  const added = await ctx.agentTeam.addMember({
    requestId: requestId('retirement-member'), workspaceId, handle,
    description: 'Leaves the roster surface', presetId: 'team-member', projectRefs: [projectRef],
  })
  const memberId = added.status.member.memberId
  const rows = () => ctx.agentTeam.membersForClient({ workspaceId })
  const rowOf = () => rows().find(status => status.member.memberId === memberId)
  const retire = () => ctx.agentTeam.archiveMember({ requestId: requestId('retirement-archive'), memberId })
  const ledger = () => (ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
  return { ctx, workspaceId, projectRef, memberId, handle, rows, rowOf, retire, ledger }
}

describe('a retired Member keeps its row and stops accepting work', () => {
  it('keeps the archived Member in the roster read the Client resolves identities from', async () => {
    const { memberId, rowOf, retire } = await world()
    const before = rowOf()
    expect(before?.member.memberId).toBe(memberId)
    expect(before?.member.state).toBe('enabled')
    await retire()
    const after = rowOf()
    expect(after).toBeDefined()
    expect(after?.member.memberId).toBe(memberId)
    expect(after?.member.state).toBe('archived')
    // The handle is the key every historical resolver reads; losing it turns a retired author into an unknown name.
    expect(after?.member.handle).toBe(before?.member.handle)
  })

  it('reports a retired row as archived and its address as retired, never as workable', async () => {
    const { rowOf, retire } = await world()
    // The control: this same read is workable one archival earlier, so neither assertion below holds for every state.
    expect(rowOf()?.availability).toBe('active')
    await retire()
    const after = rowOf()
    expect(after?.availability).toBe('archived')
    expect(after?.execution?.availability).toBe('retired')
  })

  it('refuses an edit of a retired Member with a message that names the state', async () => {
    const { ctx, memberId, handle, retire } = await world()
    await retire()
    await expect(ctx.agentTeam.updateMember({
      requestId: requestId('retirement-edit'), memberId, handle: `${handle}-renamed`, description: 'Renamed after retirement',
    })).rejects.toThrow(/is archived and can no longer be edited/)
  })

  it('refuses a join-address for a retired Member with a message that names the state', async () => {
    const { ctx, workspaceId, memberId, retire } = await world()
    await retire()
    await expect(ctx.agentTeam.joinWorkspace({ requestId: requestId('retirement-join'), workspaceId, memberId }))
      .rejects.toThrow(/is archived and cannot join a Workspace/)
  })

  it('refuses an address lifecycle change for a retired Member with a message that names the state', async () => {
    const { workspaceId, memberId, retire, ledger } = await world()
    await retire()
    await expect(ledger().suspendExecutionBinding({
      requestId: requestId('retirement-suspend'), actor: agentTeamHostActor(), memberId, workspaceId,
      expectedSessionId: 'session:retirement-unused' as SessionId, expectedGeneration: 1,
    })).rejects.toThrow(/is archived: no address of it can change lifecycle state/)
  })

  it('treats a hand-typed retired handle as prose rather than a mention', async () => {
    const { ctx, workspaceId, projectRef, memberId, handle, retire } = await world()
    const body = `@${handle} please confirm the roster`
    // The control: the same body addresses the Member while it is active, so the empty result below is not the
    // signature of a mention that never parsed for another reason.
    const active = await ctx.agentTeam.postMainMessage({
      requestId: requestId('retirement-prose-active'), workspaceId, projectRef, body,
    })
    if (active.kind !== 'committed') throw new Error('setup failed: the control post did not commit')
    expect(active.markers.map(marker => marker.memberId)).toEqual([memberId])
    await retire()
    const retired = await ctx.agentTeam.postMainMessage({
      requestId: requestId('retirement-prose-retired'), workspaceId, projectRef, body,
    })
    if (retired.kind !== 'committed') throw new Error('the retired handle must not fail the send')
    expect(retired.markers).toEqual([])
  })

  it('keeps the retired Member evidence readable through the Task it took part in', async () => {
    const { ctx, workspaceId } = await realHarness(new EmptyAdapter())
    const team = ctx.agentTeam as unknown as {
      createProject(request: unknown): Promise<{ project: { projectRef: string } }>
      startThread(request: unknown): Promise<{ task?: { taskRef: unknown }; thread: { threadRef: string } }>
      addMember(request: unknown): Promise<{ status: { member: { memberId: AgentTeamMemberId } }; sessions: ReadonlyArray<{ sessionId: SessionId }> }>
      ledger: AgentTeamLedger
    }
    const ledger = team.ledger
    const project = await team.createProject({ requestId: requestId('retirement-evidence-project'), workspaceId, name: 'Evidence', description: 'Evidence' })
    const started = await team.startThread({ kind: 'task', requestId: requestId('retirement-evidence-start'), workspaceId, projectRef: project.project.projectRef, body: 'Evidence' })
    const taskRef = started.task?.taskRef as never
    if (taskRef === undefined) throw new Error('startThread produced no Task')
    await ledger.recordTaskCheckpoint({ requestId: requestId('retirement-evidence-checkpoint'), workspaceId, taskRef, actor: { kind: 'host', handle: 'agent-team' },
      checkpoint: { checkpointId: 'checkpoint:retirement', revision: 1, goal: 'keep evidence after retirement', acceptanceContract: 'the attempt outlives the Member',
        facts: [{ statement: 'started from a Thread', source: { kind: 'thread', threadRef: started.thread.threadRef } }] as never } })
    const implementer = await team.addMember({ requestId: requestId('retirement-evidence-implementer'), workspaceId, handle: 'evidence-implementer', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
    const temporary = await team.addMember({ requestId: requestId('retirement-evidence-temporary'), workspaceId, handle: 'evidence-temporary', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef],
      fork: { sourceSessionId: implementer.sessions[0]!.sessionId, throughSeq: 0 },
      attempt: { taskRef, checkpointId: 'checkpoint:retirement', profileRevisionId: 'profile:0', kind: 'implementation', candidateRevision: 1 } })
    const retiredMemberId = temporary.status.member.memberId
    const evidence = () => ledger.taskContext(taskRef)
    expect(evidence()?.attempts.map(entry => entry.memberId)).toEqual([retiredMemberId])
    expect(evidence()?.checkpoints).toHaveLength(1)
    await ctx.agentTeam.archiveMember({ requestId: requestId('retirement-evidence-archive'), memberId: retiredMemberId })
    // ③: the Member left the working surface but its evidence is still read through the Task it took part in.
    expect(evidence()?.attempts.map(entry => entry.memberId)).toEqual([retiredMemberId])
    expect(evidence()?.checkpoints).toHaveLength(1)
  })
})
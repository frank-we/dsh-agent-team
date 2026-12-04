/**
 * Card 137: one real Member, two addresses A and B, both activated by the shipped Host
 * entry (add → join → Binding → recover), each reading and committing the same private
 * memory.md. Nothing here installs an owner or the memory plugin by hand: if the
 * production activation does not install the entrance, the read is rejected and the cell
 * says so. P ≠ "B exists"; R ≠ "both read"; A ≠ "A wrote".
 */
import { afterEach, expect, it } from 'vitest'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentTeamHostActor } from '../src/ledger.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'
import { HostMemoryQualification } from '../src/memory-host/qualification.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'

const boots: MemberBootResult[] = []
afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
}, 120_000)

function signal(): AbortSignal {
  return new AbortController().signal
}

it('reads and commits one shared memory.md from both live addresses of the same Member', async () => {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 20; index += 1) adapter.enqueue(textResponse('memory address noted'))
  const h = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'sqlite',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(h)
  try {
    await h.ctx.plugin(FsLocal, { cwd: h.root })
    const team = h.ctx.agentTeam
    const added = await team.addMember({
      requestId: requestId('137-add'), workspaceId: h.workspaceId,
      handle: 'memory-live-137', description: '', presetId: 'team-member', projectRefs: [],
    })
    const memberId = added.status.member.memberId
    const aBinding = team.executionBinding(memberId, h.workspaceId)!
    const a = h.ctx.agents.get(aBinding.currentSessionId)!
    await a.whenIdle()
    await team.drainRouteWriters()

    const beta = WorkspaceId('workspace:memory-live-137-b')
    await mkdir(join(h.root, 'beta'), { recursive: true })
    h.workspaces.set(beta, { id: beta, path: join(h.root, 'beta'), attachSession: async () => {} })
    await team.joinWorkspace({ requestId: requestId('137-join'), memberId, workspaceId: beta })
    await a.whenIdle()
    await team.drainRouteWriters()

    const ledger = team['ledger'] as AgentTeamLedger
    await ledger.createExecutionBinding({
      requestId: requestId('137-bind'), actor: agentTeamHostActor(),
      memberId, workspaceId: beta, sessionId: SessionId('session:memory-live-137-b'),
    })
    await team.recoverMember({ requestId: requestId('137-start'), memberId, workspaceId: beta })
    const bBinding = team.executionBinding(memberId, beta)!
    const b = h.ctx.agents.get(bBinding.currentSessionId)!
    expect(b, 'P: the recovered second address holds a live Agent').toBeDefined()
    expect(b, 'P: it is a different Agent from the origin address').not.toBe(a)
    await b.whenIdle()
    await team.drainRouteWriters()
    console.log(`137-P agentA=${a.id} agentB=${b.id} sessionA=${String(aBinding.currentSessionId)} sessionB=${String(bBinding.currentSessionId)}`)

    const port = new HostMemoryQualification(h.ctx, { submissionTool: 'team_memory' })
    const rootA = port.qualify(a)?.canonicalRoot
    const rootB = port.qualify(b)?.canonicalRoot
    expect(rootA, 'R: the origin address qualifies for private memory').toBeDefined()
    expect(rootB, 'R: the second address qualifies for the same canonical root').toBe(rootA)

    const read = (agent: Agent) => team.memoryForAgent(agent, { action: 'read', filePath: 'memory.md' }, signal())
    const ra = await read(a)
    const rb = await read(b)
    expect(ra.kind, 'R: the origin address reads').toBe('read')
    expect(rb.kind, 'R: the second address reads').toBe('read')
    if (ra.kind !== 'read' || rb.kind !== 'read') throw new Error('137 read premise unavailable')
    expect(ra.content, 'R: the first-run scaffold is on disk, so a content comparison is not vacuous').toBeDefined()
    expect(rb.content, 'R: both addresses see the same bytes').toBe(ra.content)
    console.log(`137-R rootA=${String(rootA)} rootB=${String(rootB)} contentA=${JSON.stringify(ra.content?.slice(0, 40))} contentB=${JSON.stringify(rb.content?.slice(0, 40))}`)

    const ca = await team.memoryForAgent(a, {
      action: 'commit', filePath: 'memory.md',
      baseRevision: ra.revision, content: 'MEMORY_A_137',
    }, signal())
    expect(ca.kind, 'A: the origin address commits through the same entrance').toBe('committed')
    const freshB = await read(b)
    expect(freshB.kind, 'A: the second address still reads after the commit').toBe('read')
    if (freshB.kind !== 'read') throw new Error('137 B read unavailable')
    expect(freshB.content, 'A: B sees the bytes A committed').toBe('MEMORY_A_137')

    const cb = await team.memoryForAgent(b, {
      action: 'commit', filePath: 'memory.md',
      baseRevision: freshB.revision, content: 'MEMORY_B_137',
    }, signal())
    expect(cb.kind, 'B: the second address commits on its own read revision').toBe('committed')
    const freshA = await read(a)
    expect(freshA.kind === 'read' ? freshA.content : undefined, 'B: A sees the bytes B committed').toBe('MEMORY_B_137')
    expect(await h.ctx.fs.readText(await h.ctx.fs.resolve(join(rootA!, 'memory.md'))),
      'B: the canonical file holds B bytes').toBe('MEMORY_B_137')
    expect(team.executionBinding(memberId, h.workspaceId), 'B: the origin Binding never moved').toEqual(aBinding)
    expect(team.executionBinding(memberId, beta), 'B: the second Binding never moved').toEqual(bBinding)
    console.log(`137-A ca=${ca.kind} freshB=${JSON.stringify(freshB.content)} 137-B cb=${cb.kind} freshA=${JSON.stringify(freshA.kind === 'read' ? freshA.content : undefined)}`)
  } finally {
    await h.dispose()
  }
}, 120_000)

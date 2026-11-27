import { afterEach, describe, expect, it } from 'vitest'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { AgentTeamMemberId } from '../src/types.ts'
import { WorkspaceExecutionOwners } from '../src/workspace-execution-owners.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'
import { bootMemberHarness, ScriptedAdapter } from './helpers/member-harness.ts'
import type { MemberBootResult } from './helpers/member-harness.ts'

const boots: MemberBootResult[] = []
const handles: AgentHandle[] = []
afterEach(async () => {
  for (const handle of handles.splice(0).reverse()) await handle.dispose()
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

// No ledger row and no Binding is ever created for these ids: the store files
// handles it is handed, and qualification is somebody else's question.
const MEMBER = 'member:owners-test' as AgentTeamMemberId
const OTHER = 'member:owners-other' as AgentTeamMemberId

interface Scene {
  readonly harness: MemberBootResult
  readonly owners: WorkspaceExecutionOwners
  readonly keyA: WorkspaceExecutionKey
  readonly keyB: WorkspaceExecutionKey
}

const scene = async (): Promise<Scene> => {
  const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
  boots.push(harness)
  return {
    harness,
    owners: new WorkspaceExecutionOwners(),
    keyA: { memberId: MEMBER, workspaceId: harness.workspaceId },
    keyB: { memberId: MEMBER, workspaceId: WorkspaceId('workspace:owners-second') },
  }
}

const create = async (s: Scene, sessionId: string): Promise<AgentHandle> => {
  const handle = await s.harness.ctx.agents.create({ sessionId: SessionId(sessionId) })
  handles.push(handle)
  return handle
}

/** The same real Session under a different Agent object: a generation swap's shape. */
const shapedOn = (agent: Agent): AgentHandle => ({
  agent: { id: agent.id, session: agent.session } as unknown as Agent,
  dispose: async () => {},
})

describe('workspace execution owners: the one live handle store', () => {
  it('files, finds, and enumerates exact entries for one Member across two Workspaces', async () => {
    const s = await scene()
    const a = await create(s, 'session:owners-a')
    const b = await create(s, 'session:owners-b')

    s.owners.install(s.keyA, a)
    s.owners.install(s.keyB, b)

    const snapshot = s.owners.entries(MEMBER)
    const whole = s.owners.entries()
    // A snapshot a caller cannot mutate is part of the promise, not only its stability.
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(whole)).toBe(true)
    expect(snapshot.map(entry => entry.key)).toEqual([s.keyA, s.keyB])
    expect(s.owners.lookup(s.keyA)?.handle === a).toBe(true)
    expect(s.owners.lookup(s.keyB)?.handle === b).toBe(true)
    expect(s.owners.forAgent(a.agent)?.key).toEqual(s.keyA)
    expect(s.owners.forAgent(b.agent)?.key).toEqual(s.keyB)

    // A handle that is not the filed one releases nothing, and says so.
    expect(s.owners.removeExact(s.keyA, b)).toBe(false)
    expect(s.owners.lookup(s.keyA)?.handle === a).toBe(true)
    expect(s.owners.entries(MEMBER)).toHaveLength(2)

    // A second handle for a key already occupied is refused and changes nothing.
    expect(() => s.owners.install(s.keyA, b)).toThrow(/already installed/)
    expect(s.owners.lookup(s.keyA)?.handle === a).toBe(true)
    expect(s.owners.lookup(s.keyB)?.handle === b).toBe(true)

    expect(s.owners.removeExact(s.keyA, a)).toBe(true)
    expect(s.owners.lookup(s.keyA)).toBeUndefined()
    expect(s.owners.lookup(s.keyB)?.handle === b).toBe(true)
    expect(s.owners.forAgent(a.agent)).toBeUndefined()
    expect(s.owners.entries(MEMBER).map(entry => entry.key)).toEqual([s.keyB])
    // Both snapshots predate the removal and are still the caller's lists: a drain
    // that already read them keeps every entry it is responsible for releasing.
    expect(snapshot).toHaveLength(2)
    expect(whole).toHaveLength(2)
    expect(whole.map(entry => entry.key)).toEqual([s.keyA, s.keyB])
  })

  it('accepts a repeat install of the same handle and refuses one Agent under two keys', async () => {
    const s = await scene()
    const a = await create(s, 'session:owners-idem')

    s.owners.install(s.keyA, a)
    expect(() => s.owners.install(s.keyA, a)).not.toThrow()
    expect(s.owners.entries(MEMBER)).toHaveLength(1)
    // The repeat install left the original entry readable, not merely uncounted.
    expect(s.owners.lookup(s.keyA)?.handle === a).toBe(true)

    expect(() => s.owners.install(s.keyB, a)).toThrow(/another key/)
    expect(s.owners.lookup(s.keyB)).toBeUndefined()
    expect(s.owners.entries(MEMBER).map(entry => entry.key)).toEqual([s.keyA])
    expect(s.owners.forAgent(a.agent)?.key).toEqual(s.keyA)
  })

  it('keeps a successor Agent on the same Session distinct, and Members independent', async () => {
    const s = await scene()
    const a = await create(s, 'session:owners-shared')
    const b = await create(s, 'session:owners-other-member')
    const successor = shapedOn(a.agent)

    s.owners.install(s.keyA, a)
    // A different Agent object on the very same Session is not the filed one. Asked
    // before the successor is installed, because install's own cross-key conflict
    // would otherwise answer first and hide a forAgent that matched by Session.
    expect(s.owners.forAgent(shapedOn(a.agent).agent) === undefined).toBe(true)
    s.owners.install(s.keyB, successor)
    expect(String(s.owners.lookup(s.keyB)?.handle.agent.session.id)).toBe(String(a.agent.session.id))
    expect(s.owners.lookup(s.keyB)?.handle === successor).toBe(true)
    expect(s.owners.lookup(s.keyA)?.handle === a).toBe(true)
    expect(s.owners.forAgent(successor.agent)?.key).toEqual(s.keyB)
    expect(s.owners.forAgent(a.agent)?.key).toEqual(s.keyA)

    const otherKey = { memberId: OTHER, workspaceId: s.harness.workspaceId }
    s.owners.install(otherKey, b)
    expect(s.owners.entries().map(entry => entry.key)).toEqual([s.keyA, s.keyB, otherKey])
    expect(s.owners.entries(MEMBER).map(entry => entry.key)).toEqual([s.keyA, s.keyB])
    expect(s.owners.entries(OTHER).map(entry => entry.key)).toEqual([otherKey])

    // Retiring the first generation leaves the successor filed where it is.
    expect(s.owners.removeExact(s.keyA, a)).toBe(true)
    expect(s.owners.lookup(s.keyB)?.handle === successor).toBe(true)
    expect(s.owners.forAgent(a.agent)).toBeUndefined()
    expect(s.owners.forAgent(successor.agent)?.key).toEqual(s.keyB)
  })
})

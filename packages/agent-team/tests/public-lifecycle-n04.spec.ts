/**
 * N04 — public lifecycle risk verification (real Loader generation / reload / unload).
 *
 * Test-only over the real public composition (Loader, AgentLoop, Session, Team
 * preset, deterministic Adapter). It reuses N01's real turn boundary, N02's real
 * SQLite / JSONL medium and runner-neutral boot/reader, and N03's revocable wait.
 * It proves only what the PUBLIC lifecycle Interface can express; it does NOT
 * implement production suppression / recovery strategy and never fakes a
 * generation with a counter, a controller dispose, or a "composition lost" flag.
 *
 * Matrix (ticket §2): L01 exact same-id generation, L02 Host/composition reload
 * (three late windows), L03 full unload, L04 ordinary Session retention, L05
 * trusted recovery, L06 single-Member failure isolation, L07 full re-check.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  bootMemberHarness,
  ScriptedAdapter,
  textResponse,
  requestId,
  waitFor,
} from './helpers/member-boot.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

function userMessage(text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
}

type Boot = Awaited<ReturnType<typeof bootMemberHarness>>

/** Create one Project + enabled team-member and return its idle agent + session id. */
async function addIdleMember(boot: Boot, handle: string) {
  const project = await boot.ctx.agentTeam.createProject({
    requestId: requestId(`${handle}-project`), workspaceId: boot.workspaceId, name: `N04 ${handle}`, description: 'lifecycle',
  })
  const member = await boot.ctx.agentTeam.addMember({
    requestId: requestId(`${handle}-member`), workspaceId: boot.workspaceId, handle, description: 'n04',
    presetId: 'team-member', projectRefs: [project.project.projectRef],
  })
  const sessionId = member.status.member.sessionId
  const agent = await waitFor(() => boot.ctx.agents.get(sessionId))
  await agent.whenIdle()
  return { agent, sessionId }
}

describe('N04 L01 — exact same-id generation across a real unload + reopen', () => {
  it('replaces the exact Agent/Session objects, re-establishes the preset, rejects the stale reference, and the new instance completes its own work on the same durable id', async () => {
    const adapter1 = new ScriptedAdapter()
    const boot1 = await bootMemberHarness(adapter1, 'jsonl', undefined, false, 'sqlite')
    // The durable medium lives under `root`; a fiber-only dispose keeps it on disk.
    const root = boot1.root

    const { agent: oldAgent, sessionId } = await addIdleMember(boot1, 'gen-worker')
    const oldSession = oldAgent.session

    // Real completed work on the old generation: the durable Session gains a real
    // user/message and assistant turn that a later resume must carry forward.
    adapter1.enqueue(textResponse('old generation done'))
    oldAgent.followup(userMessage('L01 old generation work'))
    await oldAgent.whenIdle()
    expect(JSON.stringify(adapter1.requests)).toContain('L01 old generation work')

    // The old agent is the exact live object registered on this owner.
    expect(boot1.ctx.agents.get(sessionId)).toBe(oldAgent)

    // REAL unload: dispose the whole owning fiber (the real Loader root). The
    // durable medium stays on disk; only the live objects are torn down, so the
    // owner's `agents` service (and the exact object it held) is unregistered.
    await boot1.ctx.fiber.dispose()
    let agentsGone = false
    try { agentsGone = boot1.ctx.get('agents') === undefined } catch { agentsGone = true }
    expect(agentsGone).toBe(true)

    // REAL reload from the same durable root. The Team composition re-activates
    // the enabled member, resuming its persisted Session into a NEW exact agent.
    const adapter2 = new ScriptedAdapter()
    const boot2 = await bootMemberHarness(adapter2, 'jsonl', { root }, false, 'sqlite')
    cleanups.push(() => boot2.dispose())
    const newAgent = await waitFor(() => boot2.ctx.agents.get(sessionId))

    // Exact objects replaced; the id is preserved as a value only.
    expect(newAgent).not.toBe(oldAgent)
    expect(newAgent.session).not.toBe(oldSession)
    expect(newAgent.session.id).toBe(oldSession.id)
    // The preset is re-established on the fresh agent scope.
    expect(boot2.presets.composedPreset(newAgent.ctx)).toBe('team-member')

    // The resumed Session still carries the old generation's real work.
    expect(JSON.stringify(newAgent.session.ownEvents())).toContain('L01 old generation work')

    // The new instance runs its OWN legitimate work for real on the same id.
    await newAgent.whenIdle()
    adapter2.enqueue(textResponse('new generation done'))
    newAgent.followup(userMessage('L01 new generation work'))
    await newAgent.whenIdle()
    expect(JSON.stringify(adapter2.requests)).toContain('L01 new generation work')

    // The stale old reference is rejected: driving it never reaches the new
    // adapter or the new Session.
    try { oldAgent.followup(userMessage('L01 stale old ref')) } catch { /* disposed handle: rejecting is the contract */ }
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(JSON.stringify(adapter2.requests)).not.toContain('L01 stale old ref')
    expect(JSON.stringify(newAgent.session.ownEvents())).not.toContain('L01 stale old ref')
  })
})

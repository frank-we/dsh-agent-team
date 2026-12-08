/**
 * #39 A1/A5 — the rendered-body fold on a REAL notice, and the ledger it must
 * never move.
 *
 * A1 is read off the notice the Member Session actually admitted: the Thread
 * direct body and the Main direct body each appear once as a body binding and,
 * on the collapsed notice, only as an identity line. A5 reads the ledger's own
 * `notificationSnapshot` and `status()` before and after the collapse: no ack,
 * no read, no unread deleted, no operation appended.
 */

import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_TEAM_PLUGIN_ID } from '../src/context-source.ts'
import { TEAM_INBOX_NOTICE_SUMMARY } from '../src/context-projection.ts'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { bodyDigestOf, renderedBodyKey } from '../src/surface-visibility.ts'

import { cleanups, realHarness, requestId, ScriptedAdapter, textResponse, waitFor, waitForIdle } from './helpers/member-harness.ts'
import { originSessionFor } from './helpers/member-session.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

interface Rendered {
  readonly text: string
  readonly bodies: ReadonlyArray<{ readonly messageRef: string; readonly bodyDigest: string }>
  readonly factRefs: readonly string[]
  readonly omissions: readonly string[]
}

/** Every Team notice the Session admitted, in admission order, with its own rendered bindings. */
function admitted(agent: { session: { deriveMessages(): readonly unknown[] } }): Rendered[] {
  const messages = agent.session.deriveMessages() as ReadonlyArray<{
    role?: string
    source?: { kind?: string; form?: string; summary?: string; teamFacts?: { messages?: unknown; factRefs?: unknown; omissions?: unknown } }
    content: ReadonlyArray<{ type?: string; text?: string }>
  }>
  return messages.filter(message => message.role === 'user' && message.source?.kind === AGENT_TEAM_PLUGIN_ID
    && message.source.form === 'notice' && message.source.summary === TEAM_INBOX_NOTICE_SUMMARY)
    .map(message => {
      const facts = message.source?.teamFacts ?? {}
      return {
        text: message.content.flatMap(part => part.type === 'text' ? [part.text ?? ''] : []).join('\n'),
        bodies: Array.isArray(facts.messages) ? facts.messages as ReadonlyArray<{ messageRef: string; bodyDigest: string }> : [],
        factRefs: Array.isArray(facts.factRefs) ? facts.factRefs as readonly string[] : [],
        omissions: Array.isArray(facts.omissions) ? facts.omissions as readonly string[] : [],
      }
    })
}

describe('#39 rendered-body identity on a real admitted notice', () => {
  it('A1/A5: a presented Thread body is identity-only, a presented Main body is identity-only, an unpresented body keeps its binding, and the ledger does not move', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('proj'), workspaceId,
      name: 'Rendered', description: '' })
    const member = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'reader', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
    const memberId = member.status.member.memberId
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, member.status.member))!
    const ledger = ctx.agentTeam['ledger']!

    // Two real owed bodies, seeded straight into the ledger so nothing wakes yet.
    const threadBody = 'Thread body owed to the reader.'
    const mainBody = 'Main stream body owed to the reader.'
    const threadStarted = await ctx.agentTeam.startThread({ requestId: requestId('t'), workspaceId,
      projectRef: project.project.projectRef, kind: 'discussion', body: `@reader ${threadBody}` })
    if (threadStarted.kind !== 'committed') throw new Error('setup failed')
    const threadMessageRef = String(threadStarted.message.messageRef)

    // The Main stream direct mention: a Project-level Message with a direct mention.
    const mainPosted = await ctx.agentTeam.postMainMessage({ requestId: requestId('m'), workspaceId,
      projectRef: project.project.projectRef, body: `@reader ${mainBody}` })
    if ((mainPosted as { kind?: string }).kind !== 'committed') throw new Error('main post failed')
    const mainMessageRef = String((mainPosted as { message: { messageRef: string } }).message.messageRef)

    // Let the Member receive ONE notice and settle it. The Main body has no
    // surface entry of its own afterwards, which is the point: the live surface
    // can attest the Thread body, and only the presented set can attest Main.
    adapter.enqueue(textResponse('Noted the Thread body.'))
    await waitFor(() => admitted(agent).length > 0 ? true : undefined)
    await waitForIdle(ctx, agent)
    // #40 mutex: the Thread body rides exactly one notice — a later same-lane
    // notice may be deferred, so the carrier is chosen by the pair, not by order.
    const carriers = admitted(agent).filter(notice => notice.bodies.some(body => body.messageRef === threadMessageRef))
    expect(carriers.length, 'exactly one notice binds the Thread body').toBe(1)

    // The ledger BEFORE the collapse: this is the authority that must not move.
    const ledgerBefore = JSON.stringify(ledger.notificationSnapshot(memberId, { workspaceId }))
    const operationsBefore = ledger.status().operationCount

    // The renderer with the evidence a recovery read attests: exactly the pairs
    // the first notice presented, in the one duplicate key the Module uses.
    const key = { memberId, workspaceId }
    const presented = new Set([
      renderedBodyKey(threadMessageRef, bodyDigestOf(threadBody)),
      renderedBodyKey(mainMessageRef, bodyDigestOf(mainBody)),
    ])
    const lanes = ctx.agentTeam['notificationMaterialFor'](key as never)
    const timely = lanes.threads
    const mainFacts = lanes.main
    const rendered = ctx.agentTeam['notificationText'](agent, timely, memberId, mainFacts, undefined, '', 'timely', presented) as {
      messages: ReadonlyArray<{ messageRef: string }>
      text: string
    }
    const bodyRefs = rendered.messages.map(message => message.messageRef)
    expect(bodyRefs, 'the presented Thread body must not be re-delivered as a body').not.toContain(threadMessageRef)
    expect(bodyRefs, 'the presented Main body must not be re-delivered as a body').not.toContain(mainMessageRef)
    expect(rendered.text, 'the collapsed Thread mention must still be discoverable by its message ref')
      .toContain(threadMessageRef)
    expect(rendered.text, 'the collapsed Main mention must still be discoverable by its message ref')
      .toContain(mainMessageRef)
    expect(rendered.text, 'the identity line must say the fact is already in context')
      .toContain('already in current context; still unread')

    // A5: the collapse is a rendering decision, not a ledger write.
    expect(JSON.stringify(ledger.notificationSnapshot(memberId, { workspaceId })),
      'the collapse changed the durable notification debt').toBe(ledgerBefore)
    expect(ledger.status().operationCount, 'the collapse appended an operation').toBe(operationsBefore)

    // The control that CAN discriminate: a third fact the Member never received a
    // notice for. It is absent from both the live surface and the presented set,
    // so it must keep its body binding — proof the collapse above is selective.
    const owedStarted = await ctx.agentTeam.startThread({ requestId: requestId('owed'), workspaceId,
      projectRef: project.project.projectRef, kind: 'discussion', body: '@reader A body never presented.' })
    if (owedStarted.kind !== 'committed') throw new Error('owed setup failed')
    const owedRef = String(owedStarted.message.messageRef)
    const owedLanes = ctx.agentTeam['notificationMaterialFor'](key as never)
    const owedRendered = ctx.agentTeam['notificationText'](agent, owedLanes.threads, memberId, owedLanes.main,
      undefined, '', 'timely', presented) as { messages: ReadonlyArray<{ messageRef: string }> }
    expect(owedRendered.messages.map(message => message.messageRef),
      'an unpresented body lost its binding under the presented set').toContain(owedRef)
  })
})

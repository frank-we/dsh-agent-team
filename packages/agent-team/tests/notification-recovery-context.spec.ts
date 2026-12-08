import { originSessionFor } from './helpers/member-session.ts'
import { afterEach, describe, expect, it } from 'vitest'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { bodyDigestOf, renderedBodyKey } from '../src/surface-visibility.ts'
import { foldNotificationRecovery } from '../src/notification-recovery.ts'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { cleanups, GatedAdapter, ScriptedAdapter, realHarness, requestId, textResponse, waitFor } from './helpers/member-harness.ts'

afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

describe('recovery notifications retain unread work within the whole-output budget', () => {
  it('does not let an omitted notice attest after the original full Message leaves the surface', async () => {
    const adapter = new ScriptedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId,
      name: 'Packaging', description: 'Release verification' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'builder', description: 'Checks releases', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    const first = await ctx.agentTeam.postMainMessage({ requestId: requestId('first'), workspaceId, projectRef, body: '@builder first full check' })
    if (first.kind !== 'committed') throw new Error('first post failed')
    adapter.enqueue(textResponse('Noted first check.'))
    await agent.whenIdle()
    const original = agent.session.surface.nodes.slice(1)
    adapter.enqueue(textResponse('Noted second check.'))
    await ctx.agentTeam.postMainMessage({ requestId: requestId('second'), workspaceId, projectRef, body: '@builder second full check' })
    await waitFor(() => adapter.requests.length === 2 ? true : undefined)
    await agent.whenIdle()
    const notice = agent.session.deriveMessages().filter(message => message.role === 'user'
      && message.source.kind === '@contexera/dsh-agent-team' && message.source['form'] === 'notice').at(-1)!
      .content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    expect(notice).not.toContain('first full check')
    expect(notice).toContain(first.message.messageRef)
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Earlier context removed.' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(original[0]!), endSeq: SessionSeq(original.at(-1)!) }, sourceEventSeqs: [...original],
    })
    const attempted = await ctx.agentTeam.postMainMessageForAgent(agent, { requestId: requestId('attempt'), workspaceId, projectRef,
      body: 'Checks complete.' })
    expect(attempted.kind).toBe('main_unread_required')
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 2, directCount: 2 })
  })

  it.each([70, 491, 570])('restores direct facts after compaction within the whole budget (%i body repeats)', async repeats => {
    const adapter = new GatedAdapter()
    const { ctx, workspaceId } = await realHarness(adapter)
    const project = await ctx.agentTeam.createProject({ requestId: requestId('project'), workspaceId,
      name: 'Packaging', description: 'Release verification' })
    const projectRef = project.project.projectRef
    const added = await ctx.agentTeam.addMember({ requestId: requestId('member'), workspaceId,
      handle: 'builder', description: 'Checks releases', presetId: 'team-member', projectRefs: [projectRef] })
    const agent = ctx.agents.get(originSessionFor(ctx.agentTeam, added.status.member))!
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Work on the package.' }], source: { kind: 'user' } }))
    await adapter.started.promise
    for (let index = 0; index < 24; index += 1) {
      const result = await ctx.agentTeam.postMainMessage({ requestId: requestId(`post-${index}`), workspaceId, projectRef,
        body: `@builder Check ${index}: ${'signed package '.repeat(repeats)} END-${index}` })
      if (result.kind !== 'committed') throw new Error('setup post failed')
    }
    // The pending notices drive the turn's next step, which is a real ordinary
    // request too: answer it before releasing the gate, because a dry queue is a
    // real provider failure and §17.3 stops the Session over one.
    adapter.enqueue(textResponse('Noted the pending packages.'))
    adapter.release.resolve()
    await agent.whenIdle()
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 24, directCount: 24 })
    if (repeats === 491) {
      const ordinaryNotice = agent.session.deriveMessages().filter(message => message.role === 'user'
        && message.source.kind === '@contexera/dsh-agent-team' && message.source['form'] === 'notice').at(-1)!
        .content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
      expect(ordinaryNotice).toContain('END-20')
    }
    const nodes = agent.session.surface.nodes.slice(1)
    agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Summary: package verification remains.' }], source: { kind: 'user' } }), {
      surfaceOp: { op: 'replace', startSeq: SessionSeq(nodes[0]!), endSeq: SessionSeq(nodes.at(-1)!) }, sourceEventSeqs: [...nodes],
    })
    const before = adapter.requests.length
    adapter.enqueue(textResponse('I will check the pending packages.'))
    await ctx.agentTeam.recoverMember({ requestId: requestId('recover'), workspaceId, memberId: added.status.member.memberId })
    await waitFor(() => adapter.requests.length > before ? true : undefined)
    await agent.whenIdle()
    // N09: the recovery continuation carries the instruction alone, and the
    // durable facts rederive through the bounded per-lane delivery — the
    // timely lane's notice carries the direct facts within the whole-output
    // budget, and the ordinary lane its routes.
    type TeamNoticeMessage = { readonly role: string; readonly source: { readonly kind: string; readonly form?: string; readonly summary?: string; readonly teamFacts?: { readonly lane?: string } }; readonly content: ReadonlyArray<{ readonly type: string; readonly text?: string }> }
    const notices = (agent.session.deriveMessages() as unknown as ReadonlyArray<TeamNoticeMessage>).filter(message => message.role === 'user'
      && message.source.kind === '@contexera/dsh-agent-team' && message.source['form'] === 'notice')
    const instruction = notices.filter(message => message.source.summary === 'Recovery: continue your interrupted work.')
      .map(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')).join('\n')
    const timely = notices.filter(message => message.source.teamFacts?.lane === 'timely')
      .map(message => message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')).at(-1)!
    expect(instruction).toContain('The operator asked you to resume')
    expect(timely.length).toBeLessThanOrEqual(32 * 1024)
    // The presented-body contract, judged on the SHIPPED fold over this Session's
    // own prefix UP TO the notice under test: a pair an earlier admission already
    // presented may appear as an identity line, never as its body again.
    const allNotices = (agent.session.deriveMessages() as unknown as ReadonlyArray<{
      role: string; source: { kind: string; form?: string; summary?: string
        teamFacts?: { lane?: string; messages?: ReadonlyArray<{ messageRef: string; bodyDigest: string }>
          factRefs?: readonly string[]; omissions?: readonly string[] } }
      content: ReadonlyArray<{ type: string; text?: string }>
      id?: string
    }>).filter(message => message.role === 'user' && message.source.kind === '@contexera/dsh-agent-team'
      && message.source['form'] === 'notice' && message.source.teamFacts?.lane === 'timely')
    const latest = allNotices.at(-1)!
    expect(latest, 'the compaction path admitted no timely notice to check').toBeDefined()
    const latestText = latest.content.flatMap(part => part.type === 'text' ? [part.text ?? ''] : []).join('\n')
    const events = agent.session.ownEvents()
    const latestSeq = events.findLast(event => event.type === 'user/message'
      && (event.data as { id?: string } | undefined)?.id === latest.id)?.seq ?? events.at(-1)!.seq ?? 0
    const fold = foldNotificationRecovery(events.filter(event => event.seq < latestSeq) as never)
    const presented = [...fold.timely.presentedBodies, ...fold.ordinary.presentedBodies]
      .map(body => renderedBodyKey(body.messageRef, body.bodyDigest))
    const redelivered = (latest.source.teamFacts?.messages ?? [])
      .map(body => renderedBodyKey(body.messageRef, body.bodyDigest)).filter(key => presented.includes(key))
    expect(redelivered, 'a body the Session already presented was re-delivered as a body').toEqual([])
    const check23 = ctx.agentTeam['ledger']!.notificationSnapshot(added.status.member.memberId, { workspaceId }).main
      .flatMap(scope => scope.entries).find(entry => entry.kind === 'message' && entry.message.body.includes('END-23'))
    expect(check23, 'the owed Check 23 fact is not in the ledger').toBeDefined()
    const check23Ref = (check23 as { kind: 'message'; message: { messageRef: string } }).message.messageRef
    const check23Presented = presented.includes(renderedBodyKey(check23Ref,
      bodyDigestOf((check23 as { kind: 'message'; message: { body: string } }).message.body)))
    if (check23Presented) {
      // The body must not come back. Its identity must stay discoverable, but the
      // 32K/20-fact budget may lawfully carry it as an omission record instead of
      // a rendered line — both are the SAME accounting, not a silent drop.
      expect(timely, 'the presented Check 23 body must not be re-delivered as a body').not.toContain('END-23')
      const accounted = timely.includes(check23Ref)
        || (latest.source.teamFacts?.factRefs ?? []).includes(check23Ref)
        || (latest.source.teamFacts?.omissions ?? []).includes(check23Ref)
      expect(accounted, 'the presented Check 23 is neither rendered as identity nor recorded as an omission').toBe(true)
    }
    if (repeats === 570) expect(timely).toContain('Message body truncated')
    expect(timely).toMatch(/direct.*not expanded/i)
    expect(timely).toContain('team_inbox')
    expect(ctx.agentTeam.mainStreamHistoryForAgent(agent, { workspaceId, projectRef }).standing)
      .toMatchObject({ unreadCount: 24, directCount: 24 })
  })
})

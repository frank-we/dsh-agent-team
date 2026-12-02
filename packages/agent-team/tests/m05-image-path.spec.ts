import { originSessionFor } from './helpers/member-session.ts'
import { Context } from '@deepseek-ai/cordis'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import { createUserMessage, type ImageBlock } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { bootMemberHarness, ScriptedAdapter, textResponse, requestId, type MemberBootResult } from './helpers/member-boot.ts'
import type { AgentTeamLedger } from '../src/ledger.ts'

const boots: MemberBootResult[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const boot of boots.splice(0)) await boot.dispose()
})

class ImageAdapter extends ScriptedAdapter {
  constructor(readonly imageCapable = true) { super() }
  override resolveModel(provider: string, model: string) {
    return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 320_000 }, inputModalities: this.imageCapable ? ['text', 'image'] as const : ['text'] as const })
  }
}

async function admittedImage(home: string): Promise<ImageBlock> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(LocalAttachmentStore, { dshHome: home })
  // A real lossless raster fixture, admitted by the real normalization and durable attachment writer.
  const data = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNgaPgPQhAKACX2Bf2gcp/LAAAAAElFTkSuQmCC', 'base64')
  const ref = await ctx.attachments.saveImage({ data, mediaType: 'image/png', name: 's12-one-pixel.png' })
  const stored = await ctx.attachments.readImage(ref)
  expect(stored).toBeDefined()
  console.log('REAL_ADMITTED_IMAGE', JSON.stringify(ref))
  return { type: 'image', attachment: ref }
}

async function setup(imageCapable = true, realCompaction = false) {
  const adapter = new ImageAdapter(imageCapable)
  const boot = await bootMemberHarness(adapter, 'jsonl', undefined, realCompaction, 'sqlite', realCompaction ? { realMeter: true } : undefined)
  boots.push(boot)
  const added = await boot.ctx.agentTeam.addMember({ requestId: requestId('image-member'), workspaceId: boot.workspaceId, handle: 'image-probe', description: 'Image path evidence', presetId: 'team-member', projectRefs: [] })
  const agent = boot.ctx.agents.get(originSessionFor(boot.ctx.agentTeam, added.status.member))
  if (agent === undefined) throw new Error(JSON.stringify(added.status))
  return { adapter, boot, agent, memberId: added.status.member.memberId }
}

const imageCount = (blocks: readonly { type: string }[]) => blocks.filter(block => block.type === 'image').length

describe('ImageBlock owns its durable reference before followup', () => {
  it('preserves a real admitted image through inbox and Session with no attachment service in Member boot', async () => {
    const { adapter, boot, agent } = await setup()
    expect(boot.ctx.get('attachments')).toBeUndefined()
    const image = await admittedImage(join(boot.root, 'dsh-home'))
    const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Inspect the raster.' }, image] })
    expect(imageCount(input.content)).toBe(1)
    adapter.enqueue(textResponse('raster noted'))
    agent.followup(input)
    await agent.whenIdle()
    const events = agent.session.snapshotEvents()
    const queued = events.find(event => event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => message.id === input.id))
    const user = events.find(event => event.type === 'user/message' && event.data.id === input.id)
    expect(queued?.type).toBe('agent/inbox/spliced')
    expect(user?.type).toBe('user/message')
    if (queued?.type !== 'agent/inbox/spliced' || user?.type !== 'user/message') throw new Error('image input not admitted')
    expect(queued.data.inserted.find(message => message.id === input.id)?.content).toEqual(input.content)
    expect(user.data.content).toEqual(input.content)
    expect(agent.session.deriveMessages().some(message => message.id === input.id && imageCount(message.content) === 1)).toBe(true)
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]!.messages.some(message => imageCount(message.content) === 1)).toBe(true)
    expect(await boot.ctx.sessions.flush(agent.session)).toBe(true)
    const h = await boot.ctx.sessionPersistence.open(agent.session.id, 'read')
    try {
      const cold = (await h.read()).events.find(event => event.type === 'user/message' && event.data.id === input.id)
      expect(cold?.type === 'user/message' && imageCount(cold.data.content)).toBe(1)
    } finally { await h.close() }
    console.log('IMAGE_RETAINED_WITHOUT_MEMBER_ATTACHMENT_SERVICE', JSON.stringify({ inputId: input.id, queuedSeq: queued.seq, userSeq: user.seq, memberAttachmentService: boot.ctx.get('attachments') !== undefined, inputImages: imageCount(input.content), surfaceImages: imageCount(user.data.content), requestImages: adapter.requests[0]!.messages.flatMap(message => message.content).filter(block => block.type === 'image').length }))
  })

  it('keeps the image in durable history while a text-only route receives a text placeholder', async () => {
    const { adapter, boot, agent } = await setup(false)
    const image = await admittedImage(join(boot.root, 'dsh-home'))
    const input = createUserMessage({ source: { kind: 'user' }, content: [image] })
    adapter.enqueue(textResponse('placeholder noted'))
    agent.followup(input)
    await agent.whenIdle()
    const user = agent.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === input.id)
    expect(user?.type === 'user/message' && imageCount(user.data.content)).toBe(1)
    expect(adapter.requests).toHaveLength(1)
    expect(adapter.requests[0]!.messages.flatMap(message => message.content).some(block => block.type === 'image')).toBe(false)
    expect(adapter.requests[0]!.messages.flatMap(message => message.content).some(block => block.type === 'text' && block.text.includes('image omitted because this model accepts text only'))).toBe(true)
    console.log('IMAGE_TEXT_ONLY_PROJECTION', JSON.stringify({ userSeq: user?.seq, durableImages: user?.type === 'user/message' ? imageCount(user.data.content) : null, requestImages: 0, attachmentId: image.attachment.attachmentId }))
  })

  it('drives a real image history through real route migration and refuses both unpriced candidates before summary send', async () => {
    const { adapter, boot, agent, memberId } = await setup(true, true)
    const image = await admittedImage(join(boot.root, 'dsh-home'))
    for (let n = 0; n < 4; n++) {
      adapter.enqueue(textResponse('seed accepted ' + n))
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Seed history ' + n + ' ' + 'e'.repeat(24_000) }, ...(n === 0 ? [image] : [])] }))
      await agent.whenIdle()
    }
    expect(agent.session.deriveMessages().some(message => imageCount(message.content) === 1)).toBe(true)
    expect(adapter.requests).toHaveLength(4)
    const saved = await boot.ctx.agentTeam.submitMemberModelTarget({ requestId: requestId('image-target'), memberId, model: { provider: 'mock', model: 'pinned' }, expectedTargetVersion: 0 as never })
    expect(saved.kind).toBe('accepted')
    adapter.enqueue(textResponse('unused summary'))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Now use the pinned route.' }] }))
    await agent.whenIdle()
    const projection = boot.ctx.agentTeam.memberModelTarget({ memberId, workspaceId: boot.workspaceId })
    expect(adapter.requests.filter(request => request.purpose === 'compaction')).toHaveLength(0)
    expect(adapter.requests).toHaveLength(4)
    expect(projection.application).toMatchObject({ kind: 'paused', detail: expect.stringContaining('request pricing is unknown') })
    const ledger = (boot.ctx.agentTeam as unknown as { requireLedger(): AgentTeamLedger }).requireLedger()
    const paused = [...ledger.routeAttemptStates().values()].filter(view => view.status === 'paused')
    expect(paused).toHaveLength(1)
    expect(paused[0]!.stage).toBe('summary-failed')
    expect(await boot.ctx.sessions.flush(agent.session)).toBe(true)
    const child = spawnSync(process.execPath, [join(import.meta.dirname, 'm05-image-cold-reader.mjs'), join(boot.root, 'sessions'), agent.session.id, boot.ledgerSqlitePath!, image.attachment.attachmentId], { encoding: 'utf8', timeout: 30_000 })
    console.log('IMAGE_INDEPENDENT_COLD_READER', child.stdout.trim())
    expect(child.status, child.stderr).toBe(0)
    const cold = JSON.parse(child.stdout.trim())
    expect(cold.pid).not.toBe(process.pid)
    expect(cold.paused[0].attempt).toEqual(paused[0]!.attempt)
    console.log('REAL_IMAGE_MIGRATION_REFUSED', JSON.stringify({ summaryRequests: 0, normalRequests: 4, projection, paused }))
  })
})

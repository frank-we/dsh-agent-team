/**
 * #39 — the presented-body context reaches ONLY the exact execution that
 * presented it, and only for a still-current recovery read.
 *
 * A6 (address / Agent / epoch) and the delivery-side half of A4 live here. The
 * world is real: A is the Member's origin execution with its real Agent, and a
 * recovery read is minted by the record's OWN `beginVerification` ticket, so
 * no authorizable DTO is built by hand.
 */

import { afterEach, expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { agentTeamHumanActor } from '../src/ledger.ts'
import { splitInboxLanes } from '../src/notification-lanes.ts'
import { teamMessageSurface } from '../src/surface-visibility.ts'
import { bootMemberHarness, requestId, ScriptedAdapter, textResponse } from './helpers/member-boot.ts'
import type { MemberBootResult } from './helpers/member-boot.ts'
import { originExecutionFixture } from './helpers/origin-execution-fixture.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const boots: MemberBootResult[] = []

afterEach(async () => {
  for (const harness of boots.splice(0).reverse()) await harness.dispose()
})

interface Ticket {
  readonly sequence: number
  readResult(read: unknown): unknown
  current(): boolean
  confirm(): boolean
  fail(detail: unknown): boolean
  end(): void
}

interface Module {
  presentedBodies(key: WorkspaceExecutionKey, agent: Agent | undefined): ReadonlySet<string>
  beginVerification(owner: Owner, stage: 'flush' | 'recovery-read', lane?: 'timely' | 'ordinary'): Ticket | undefined
  restore(owner: Owner, read: unknown, mode: 'startup' | 'operator', lanes?: unknown): boolean
  releaseExact(key: WorkspaceExecutionKey, agent: Agent): boolean
  install(key: WorkspaceExecutionKey, agent: Agent): void
}

interface Owner {
  readonly key: WorkspaceExecutionKey
  readonly agent: Agent
  readonly binding: unknown
  current(): boolean
}

function moduleOf(team: unknown): Module {
  const module = (team as Record<string, unknown>)['notifications']
  if (module === undefined) throw new Error('待入口: no ExecutionNotifications module')
  return module as Module
}

function ownerFor(team: unknown, key: WorkspaceExecutionKey, agent: unknown): Owner {
  const capture = (team as Record<string, unknown>)['notificationOwnerFor']
  if (capture === undefined) throw new Error('待入口: no notificationOwnerFor')
  return (capture as (k: WorkspaceExecutionKey, a?: unknown) => Owner).call(team, key, agent)
}

/** One Member with one real origin address; `awaiting` turns the ordinary lane off so nothing releases on its own. */
async function oneAddress() {
  const adapter = new ScriptedAdapter()
  for (let index = 0; index < 6; index += 1) adapter.enqueue(textResponse('Noted.'))
  const harness = await bootMemberHarness(adapter, 'jsonl', undefined, false, 'memory',
    { ordinaryDelivery: { windowMs: 0, cooldownMs: 0 } })
  boots.push(harness)
  const team = harness.ctx.agentTeam
  const project = await team.createProject({ requestId: requestId('alpha'), workspaceId: harness.workspaceId, name: 'Alpha', description: '' })
  const added = await team.addMember({ requestId: requestId('reader'), workspaceId: harness.workspaceId,
    handle: 'reader', description: '', presetId: 'team-member', projectRefs: [project.project.projectRef] })
  const memberId = added.status.member.memberId
  const key = originExecutionFixture(team, memberId).key
  const agent = originExecutionFixture(team, memberId).read()!.agent
  await team['ledger']!.startThread({ requestId: requestId('seed'), workspaceId: harness.workspaceId,
    projectRef: project.project.projectRef, kind: 'discussion', body: '@reader keep this', actor: agentTeamHumanActor() })
  const lanes = splitInboxLanes(team['notificationMaterialFor'](key))
  return { harness, team, memberId, key, agent, lanes, owner: ownerFor(team, key, agent) }
}

/**
 * Mint one trusted recovery read through the real ticket, exactly as the Host
 * does: `beginVerification('recovery-read')` → `readResult` → `restore`.
 * `foldBodies` is the pair set the fold reported, taken from a real notice
 * surface so the digest values are the shipped ones.
 */
function mintRead(w: Awaited<ReturnType<typeof oneAddress>>,
  bodies: ReadonlyArray<{ lane: 'timely' | 'ordinary'; messageRef: string; body: string }>,
  settledBatches = true): { read: unknown; ticket: Ticket } {
  const notifications = moduleOf(w.team)
  const laneShape = (lane: 'timely' | 'ordinary') => {
    const own = bodies.filter(body => body.lane === lane)
    return { batch: `batch-${lane}`, presented: own.length > 0, settled: true,
      admitted: own.map((body, index) => ({ messageId: `notice-${lane}-${index}`,
        binding: { lane, batch: `batch-${lane}`, hintCutoff: 4, factRefs: own.map(item => item.messageRef), omissions: [] },
        bodies: own.map(item => ({ messageRef: item.messageRef,
          bodyDigest: (teamMessageSurface('x', [{ threadRef: 'thread:t' as never, messageRef: item.messageRef as never, body: item.body }])
            .messages[0] as { bodyDigest: string }).bodyDigest })) })),
      presentedBodies: own.map(item => ({ messageRef: item.messageRef,
        bodyDigest: (teamMessageSurface('x', [{ threadRef: 'thread:t' as never, messageRef: item.messageRef as never, body: item.body }])
          .messages[0] as { bodyDigest: string }).bodyDigest })),
      pending: [], claimed: [], lastWakeMs: 1_000,
      source: { lane, batch: `batch-${lane}`, hintCutoff: 4, factRefs: own.map(item => item.messageRef), omissions: [] } }
  }
  const ticket = notifications.beginVerification(w.owner, 'recovery-read')!
  const read = ticket.readResult({ kind: 'confirmed', epoch: ticket.sequence, sessionId: w.agent.session.id,
    prefixEventCount: 1, inheritedEventCount: 0, storedSessionId: w.agent.session.id, storedParentSession: undefined,
    persistedOn: 'jsonl',
    batches: settledBatches ? { timely: 'batch-timely', ordinary: 'batch-ordinary' } : {},
    sources: { timely: laneShape('timely').source, ordinary: laneShape('ordinary').source },
    fold: { timely: laneShape('timely'), ordinary: laneShape('ordinary') } })
  return { read, ticket }
}

const PRESENTED = { lane: 'timely' as const, messageRef: 'message:old', body: 'already-presented' }

it('A6: a trusted read lands presented bodies on its own exact address', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  // Positive control: before any read the address holds no evidence.
  expect([...notifications.presentedBodies(w.key, w.agent)]).toEqual([])
  const { read, ticket } = mintRead(w, [PRESENTED])
  ticket.end()
  expect(notifications.restore(w.owner, read, 'startup')).toBe(true)
  const keys = [...notifications.presentedBodies(w.key, w.agent)]
  expect(keys).toHaveLength(1)
  expect(keys[0]!.startsWith('message:old\u0000')).toBe(true)
})

it('A6: a replaced Agent never consumes the presented bodies of the old generation', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const { read, ticket } = mintRead(w, [PRESENTED])
  ticket.end()
  expect(notifications.restore(w.owner, read, 'startup')).toBe(true)
  expect([...notifications.presentedBodies(w.key, w.agent)]).toHaveLength(1)
  // The same address, a DIFFERENT Agent generation: the record is torn down and
  // the successor must not inherit the predecessor's evidence.
  const successor = {} as Agent
  expect(notifications.releaseExact(w.key, w.agent)).toBe(true)
  notifications.install(w.key, successor)
  expect([...notifications.presentedBodies(w.key, successor)]).toEqual([])
  // And the old generation is gone: its own read no longer answers anything.
  expect([...notifications.presentedBodies(w.key, w.agent)]).toEqual([])
})

it('A6: a read whose ticket was superseded never lands, so no evidence is written', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const { read, ticket } = mintRead(w, [PRESENTED])
  // A newer recovery read supersedes the first ticket before it applies.
  const newer = notifications.beginVerification(w.owner, 'recovery-read')!
  ticket.end()
  expect(notifications.restore(w.owner, read, 'startup'),
    'a superseded recovery read still wrote presented bodies').toBe(false)
  expect([...notifications.presentedBodies(w.key, w.agent)]).toEqual([])
  newer.end()
})

it('A4 (delivery side): a read that attests only queued or claimed notices presents no bodies', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  // The fold's own gate is what the Host forwards; here the delivery side must
  // not invent evidence for a lane the fold reported as unadmitted.
  const { read, ticket } = mintRead(w, [])
  ticket.end()
  expect(notifications.restore(w.owner, read, 'startup')).toBe(true)
  expect([...notifications.presentedBodies(w.key, w.agent)]).toEqual([])
})

it('A6: a restore that returns false consumes no presented-body evidence', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  // `operator` mode without lanes is refused. The mode check must run BEFORE
  // the presented set is written, so a refused read leaves no evidence behind.
  const { read, ticket } = mintRead(w, [PRESENTED])
  ticket.end()
  expect(notifications.restore(w.owner, read, 'operator'),
    'a refused operator restore still reported success').toBe(false)
  expect([...notifications.presentedBodies(w.key, w.agent)],
    'a refused restore consumed presented-body evidence').toEqual([])
})

it('A6: a startup restore with no settled batch consumes no presented-body evidence', async () => {
  const w = await oneAddress()
  const notifications = moduleOf(w.team)
  const { read, ticket } = mintRead(w, [PRESENTED], false)
  ticket.end()
  expect(notifications.restore(w.owner, read, 'startup'),
    'a startup restore without a settled batch still reported success').toBe(false)
  expect([...notifications.presentedBodies(w.key, w.agent)],
    'a batchless startup restore consumed presented-body evidence').toEqual([])
})

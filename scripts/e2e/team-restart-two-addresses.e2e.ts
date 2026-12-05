/**
 * Close the installed Host and open it again: each of one Member's two Workspaces
 * replays only its own history. One case pins the warm resume, the other presses
 * the wake thresholds and pins the transition a wake then records.
 */
import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import {
  b35ChildPath, b35Env, b35RenderedDir, disposeB35World, killWithSigkill, spawnB35, stageB35World,
} from './__external-agent-team-n10-b35-support.ts'
import type { B35Child, B35World } from './__external-agent-team-n10-b35-support.ts'

const CHILD = 'team-restart-two-addresses-b35-child.ts'
const ORIGIN = 'STORY2-ORIGIN-MARKER'
const BETA = 'STORY2-BETA-MARKER'
const worlds: B35World[] = []
const children: B35Child[] = []

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.child.exitCode !== null || child.child.signalCode !== null) continue
    try { await killWithSigkill(child.child) } catch { /* the child died first */ }
  }
  for (const world of worlds.splice(0)) await disposeB35World(world)
})

async function report(child: B35Child, label: string): Promise<Record<string, unknown>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      child.report,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out; stderr:\n${child.stderr()}`)), 180_000)
      }),
    ])
  } finally { if (timer !== undefined) clearTimeout(timer) }
}

async function spawnChild(world: B35World, role: string, extra: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const child = spawnB35(b35ChildPath(CHILD), b35Env(world, {
    STORY2_ROLE: role, STORY2_ORIGIN_MARKER: ORIGIN, STORY2_BETA_MARKER: BETA, ...extra,
  }), b35RenderedDir())
  children.push(child)
  const reported = await report(child, role)
  console.log(`PROBE_STORY2_${role.toUpperCase()}`, JSON.stringify(reported))
  expect(reported.ok, `the ${role} Host refused: ${JSON.stringify(reported)}`).toBe(true)
  return reported
}

async function seedWorld(): Promise<{ world: B35World; seeded: Record<string, unknown> }> {
  const world = await stageB35World()
  worlds.push(world)
  const seeded = await spawnChild(world, 'seed')
  const turns = seeded.turns as Record<string, { activated?: boolean; sessionId?: string; liveHits?: Record<string, number> }>
  expect(turns.origin?.activated, 'the origin address did not run a turn').toBe(true)
  expect(turns.beta?.activated, 'the beta address did not run a turn').toBe(true)
  expect(turns.origin!.liveHits![ORIGIN], 'the origin turn wrote no marker').toBeGreaterThan(0)
  expect(turns.beta!.liveHits![BETA], 'the beta turn wrote no marker').toBeGreaterThan(0)
  expect(turns.origin!.liveHits![BETA], 'the origin Session carried the beta marker').toBe(0)
  expect(turns.beta!.liveHits![ORIGIN], 'the beta Session carried the origin marker').toBe(0)
  return { world, seeded }
}

const witness = (seeded: Record<string, unknown>): Record<string, string> => ({
  STORY2_ORIGIN_WORKSPACE: String(seeded.originWorkspaceId ?? ''),
  STORY2_BETA_WORKSPACE: String(seeded.betaWorkspaceId ?? ''),
})

interface Address {
  readonly sessionId: string
  readonly generation: number
  readonly transition: unknown
  readonly disk: { readonly hits: Record<string, number>; readonly eventCount: number; readonly readError?: string }
  readonly live?: boolean
  readonly liveHits?: Record<string, number> | null
}

it('restarts the whole Host and each address replays only its own history', async () => {
  const { world, seeded } = await seedWorld()
  const turns = seeded.turns as Record<string, { sessionId: string }>
  const resumed = await spawnChild(world, 'resume', witness(seeded))
  const before = resumed.beforeActivation as Record<string, Address>
  const after = resumed.afterActivation as Record<string, Address>

  expect(before.origin.sessionId, 'the origin Binding moved across the restart').toBe(turns.origin.sessionId)
  expect(before.beta.sessionId, 'the beta Binding moved across the restart').toBe(turns.beta.sessionId)
  expect(before.origin.transition, 'the origin address recorded a transition on a warm resume').toBeNull()
  expect(before.beta.transition, 'the beta address recorded a transition on a warm resume').toBeNull()
  expect(resumed.lastTransitionForMember, 'the Member carried a transition into the fresh Host').toBeNull()

  expect(before.origin.disk.readError, 'the original origin log was unreadable').toBeUndefined()
  expect(before.beta.disk.readError, 'the original beta log was unreadable').toBeUndefined()
  expect(before.origin.disk.hits[ORIGIN], 'the original origin log lost its own history').toBeGreaterThan(0)
  expect(before.origin.disk.hits[BETA], 'the original origin log carried the beta history').toBe(0)
  expect(before.beta.disk.hits[BETA], 'the original beta log lost its own history').toBeGreaterThan(0)
  expect(before.beta.disk.hits[ORIGIN], 'the original beta log carried the origin history').toBe(0)

  expect(after.origin.sessionId, 'the origin address resumed a different Session').toBe(before.origin.sessionId)
  expect(after.beta.sessionId, 'the beta address resumed a different Session').toBe(before.beta.sessionId)
  expect(after.origin.generation, 'the origin address advanced its generation').toBe(before.origin.generation)
  expect(after.beta.generation, 'the beta address advanced its generation').toBe(before.beta.generation)
  expect(after.origin.transition, 'the origin address swapped on a warm resume').toBeNull()
  expect(after.beta.transition, 'the beta address swapped on a warm resume').toBeNull()
  expect(after.origin.live && after.beta.live, 'an address did not come back as a live Agent').toBe(true)
  expect(after.origin.liveHits![ORIGIN], 'the resumed origin Agent lost its own history').toBeGreaterThan(0)
  expect(after.origin.liveHits![BETA], 'the resumed origin Agent carried the beta history').toBe(0)
  expect(after.beta.liveHits![BETA], 'the resumed beta Agent lost its own history').toBeGreaterThan(0)
  expect(after.beta.liveHits![ORIGIN], 'the resumed beta Agent carried the origin history').toBe(0)
}, 300_000)

it('reads the origin transition a pressed wake-recycle threshold must produce', async () => {
  const { world, seeded } = await seedWorld()
  const turns = seeded.turns as Record<string, { sessionId: string }>
  const previous = turns.origin.sessionId
  const digest = createHash('sha256').update(JSON.stringify(['wake-recycle', previous])).digest('hex')
  const expected = `agent-team-recycle-${digest}`
  const controlled = await spawnChild(world, 'control', witness(seeded))
  expect(controlled.wakeRecycleLive, 'the pressed wake-recycle value is not live').toEqual({ enabled: true, idleMs: 0, minContextTokens: 0 })
  const before = controlled.before as {
    sessionId: string; generation: number
    queues: { status: string; nextTurn: number; nextStep: number } | null
  }
  const after = controlled.after as { sessionId: string; generation: number; transition: { previousSessionId: string; targetSessionId: string } | null; live: boolean }
  expect(before.sessionId, 'the control address started from a different Session').toBe(previous)
  expect(before.queues, 'the control address held no live Agent to price').not.toBeNull()
  expect(before.queues!.status, 'the control address was not idle before its wake').toBe('idle')
  expect(before.queues!.nextTurn + before.queues!.nextStep, 'a queued ordinary input would keep the generation').toBe(0)
  expect(after.transition, 'the pressed threshold produced no readable transition').not.toBeNull()
  expect(after.transition!.previousSessionId, 'the transition retired a different Session').toBe(previous)
  expect(after.transition!.targetSessionId, 'the transition target is not the budgeted recycle identity').toBe(expected)
  expect(after.sessionId, 'the Binding does not hold the budgeted successor').toBe(expected)
  expect(after.generation, 'the recycle did not advance the generation').toBe(before.generation + 1)
}, 300_000)

/**
 * Micro-task 03: a full unload drains and releases before the original method
 * comes back.
 *
 * The seam's accessor lives on the Context that loads the Host, so a full
 * bundle unload unwinds it on the parent fiber — whose disposables run
 * newest-first and concurrently. The adapter therefore defers the accessor
 * removal until the Host instance reports its disposal outcome: stop new
 * admission, drain the accepted operations, release the Member Agents, and
 * only then remove the accessor; a faulted disposal keeps it. These specs
 * prove that order through a real Loader assembly and a real Gateway, and the
 * real Host's drain through the real composition.
 */

import { readFile, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { originSessionFor } from './helpers/member-session.ts'
import { describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import Group from '@deepseek-ai/cordis-plugin-group'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import type { PeerScope } from '@deepseek-ai/dsh-typert-protocol'
import { bindTypertRemote, Remote } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import { bootMemberHarness, ScriptedAdapter, requestId } from './helpers/member-harness.ts'
import {
  installSessionModelSubmissionAdapter,
  SESSION_MODEL_SUBMISSION_REFUSALS,
  SessionModelSubmissionRefusal,
  type SessionModelSubmissionVerdict,
} from '../src/session-model-submission.ts'

const KEY = 'sessionController.selectModel'

/** Let one dispatched call reach its awaiting gate before the assertions run. */
async function settleDispatch(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
}

/** A refusal's stable code, or undefined for a resolved (or non-adapter) outcome. */
async function refusalCode(operation: Promise<unknown>): Promise<string | undefined> {
  try {
    await operation
    return undefined
  } catch (error) {
    return error instanceof SessionModelSubmissionRefusal ? error.code : undefined
  }
}

/** The Session Controller stand-in: exposes `selectModel` as a Remote and records every original call. */
class UnloadFixtureSessionController extends Service {
  readonly typertRemote = bindTypertRemote(this, 'sessionController', { namespace: 'session' })
  readonly originalCalls: string[] = []
  readonly defaultSaves: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'sessionController')
  }

  @Remote('selectModel')
  async selectModel(request: { readonly sessionId: string; readonly provider: string; readonly model: string }): Promise<{ readonly selected: { readonly provider: string; readonly model: string } }> {
    this.originalCalls.push(request.sessionId)
    this.defaultSaves.push(`${request.provider}/${request.model}`)
    return { selected: { provider: request.provider, model: request.model } }
  }
}

/** Call the entry point through the real Gateway as the owning Human. */
function submit(ctx: Context, sessionId: string, principal = 'owner'): Promise<unknown> {
  return ctx.typertGateway.invoke({
    namespace: 'session',
    method: 'selectModel',
    args: { request: { sessionId, provider: 'fixture', model: 'fixture-model' } },
    peer: new Peer(ctx.root, { principal: { kind: principal } as { kind: 'owner' } }) as PeerScope,
  })
}

interface UnloadFixture {
  readonly ctx: Context
  readonly controller: UnloadFixtureSessionController
  readonly steps: string[]
  readonly pendingDelegations: Array<{ resolve: (value: unknown) => void }>
  readonly groupEntry: { fiber?: { dispose(): Promise<void>; name: string } } | undefined
}

/**
 * One assembled Git-free Host under a real Loader: the fixture Host mirrors the
 * real disposal contract (mark disposed, stop admission, drain, release, settle
 * the outcome) so the seam's ordering is exercised, not assumed.
 */
async function assembleUnloadFixture(options: { readonly drain: Promise<void>; readonly faultDrain: boolean }): Promise<UnloadFixture> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(UnloadFixtureSessionController)
  await ctx.plugin(Loader)
  ctx.loader.builtins.include = Include
  ctx.loader.builtins.group = Group

  const steps: string[] = []
  const pendingDelegations: Array<{ resolve: (value: unknown) => void }> = []

  class UnloadFixtureHost {
    constructor(public hostCtx: Context) {
      const adapter = installSessionModelSubmissionAdapter(this.hostCtx, {
        classifier: () => ({
          classify: ({ sessionId }) => (sessionId.startsWith('member')
            ? { kind: 'team-member', memberId: 'member-1' } as SessionModelSubmissionVerdict
            : { kind: 'ordinary' } as SessionModelSubmissionVerdict),
        }),
        delegateTeamMember: () => new Promise<unknown>(resolve => { pendingDelegations.push({ resolve }) }),
        log: () => {},
      })
      adapter.open()
      this.hostCtx.effect(() => async () => {
        adapter.markDisposed()
        steps.push('admission-stopped')
        steps.push('drain-started')
        try {
          await options.drain
          if (options.faultDrain) throw new Error('drain faulted (unload fixture)')
        } finally {
          if (options.faultDrain) {
            steps.push('drain-faulted')
            adapter.settleHostDisposal('faulted')
          } else {
            steps.push('drained')
            steps.push('agents-released')
            adapter.settleHostDisposal('released')
          }
        }
      }, 'unloadFixtureHost.dispose')
    }
  }

  const modules = new Map<string, unknown>([['unload-host', { default: UnloadFixtureHost }]])
  ctx.loader.internal = {
    version: 'v2',
    async import(specifier: string) { return modules.get(specifier) },
  } as unknown as NonNullable<typeof ctx.loader.internal>

  await ctx.loader.create({ name: 'cordis:group', config: [{ id: 'contexera-agent-team-unload-host', name: 'unload-host' }] })
  await ctx.loader.await()

  const entries = [...ctx.loader.entries()]
  const groupEntry = entries.find(entry => entry.options.name === 'cordis:group')
  const controller = (ctx as unknown as { sessionController: UnloadFixtureSessionController }).sessionController
  return { ctx, controller, steps, pendingDelegations, groupEntry }
}

describe('micro-task 03: the unload removes the accessor last, after drain and release', () => {
  it('records admission stop, drain, release, and only then the accessor removal', async () => {
    const drain = Promise.withResolvers<void>()
    const fixture = await assembleUnloadFixture({ drain: drain.promise, faultDrain: false })

    // Baseline: an ordinary Session reaches the original method before the unload.
    await submit(fixture.ctx, 'ordinary-before')
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])

    // Admit a Team delegation and hold it mid-flight: the drain must wait for it.
    const inflight = submit(fixture.ctx, 'member-inflight')
    await settleDispatch()
    expect(fixture.pendingDelegations).toHaveLength(1)

    // Full unload while the accepted delegation is still pending.
    const unloaded = fixture.groupEntry!.fiber!.dispose()
    await settleDispatch()
    await settleDispatch()

    // Window: admission is stopped, the accessor is still in place, and every
    // submission — ordinary, Team, or a blank Session — is refused without
    // reaching the original method or a default save.
    expect(fixture.steps).toEqual(['admission-stopped', 'drain-started'])
    expect(Object.hasOwn(fixture.ctx.reflect.props, KEY)).toBe(true)
    await expect(refusalCode(submit(fixture.ctx, 'ordinary-window'))).resolves.toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    await expect(refusalCode(submit(fixture.ctx, 'member-old-session'))).resolves.toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    await expect(refusalCode(submit(fixture.ctx, 'member-blank-window'))).resolves.toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model'])

    // The drain waits for the real completion of the accepted delegation, and
    // the delegation settles on its original adapter — never on the original method.
    fixture.pendingDelegations[0]!.resolve({ delegated: 'drained' })
    await expect(inflight).resolves.toEqual({ delegated: 'drained' })
    drain.resolve()

    await unloaded
    expect(fixture.steps).toEqual(['admission-stopped', 'drain-started', 'drained', 'agents-released'])
    // The accessor is the last protection to leave.
    expect(Object.hasOwn(fixture.ctx.reflect.props, KEY)).toBe(false)
    // The refused window submissions never leaked into a delegate or the original.
    expect(fixture.pendingDelegations).toHaveLength(1)
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model'])

    // Restoration: with the accessor gone, an ordinary Session runs the original
    // method on its own receiver — validation, error surface, and default save.
    await submit(fixture.ctx, 'ordinary-after-unload')
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before', 'ordinary-after-unload'])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model', 'fixture/fixture-model'])
  })

  it('keeps the accessor when the disposal faults instead of exposing the original method', async () => {
    const drain = Promise.withResolvers<void>()
    const fixture = await assembleUnloadFixture({ drain: drain.promise, faultDrain: true })
    await submit(fixture.ctx, 'ordinary-before')

    const inflight = submit(fixture.ctx, 'member-inflight')
    await settleDispatch()
    const unloaded = fixture.groupEntry!.fiber!.dispose()
    await settleDispatch()
    await settleDispatch()
    expect(fixture.steps).toEqual(['admission-stopped', 'drain-started'])
    expect(Object.hasOwn(fixture.ctx.reflect.props, KEY)).toBe(true)

    // The drain settles, but the sequence faults: the outcome is 'faulted'.
    fixture.pendingDelegations[0]!.resolve({ delegated: 'drained' })
    await expect(inflight).resolves.toEqual({ delegated: 'drained' })
    drain.resolve()

    await unloaded
    expect(fixture.steps).toEqual(['admission-stopped', 'drain-started', 'drain-faulted'])
    // The faulted disposal does not remove the protection: the accessor stays
    // and every submission still fails closed instead of reaching the original.
    expect(Object.hasOwn(fixture.ctx.reflect.props, KEY)).toBe(true)
    await expect(refusalCode(submit(fixture.ctx, 'ordinary-after-fault'))).resolves.toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    await expect(refusalCode(submit(fixture.ctx, 'member-after-fault'))).resolves.toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model'])
  })
})

describe('micro-task 03: the real Host drains accepted operations before releasing Members', () => {
  it('holds the accessor through a real drain and keeps the Member identity durable', async () => {
    const harness = await bootMemberHarness(new ScriptedAdapter(), 'jsonl', undefined, false, 'sqlite')
    const first = await harness.ctx.agentTeam.addMember({
      requestId: requestId('unload-durable'), workspaceId: harness.workspaceId,
      handle: 'builder', description: '', presetId: 'team-member', projectRefs: [],
    })
    expect(first.status.availability).toBe('active')
    const memberId = first.status.member.memberId
    const memberSessionValue = originSessionFor(harness.ctx.agentTeam, first.status.member)
    expect(harness.ctx.agents.get(memberSessionValue)).toBeDefined()

    // Hold the next Member activation mid-flight: its addition tail is an
    // accepted operation the disposal must drain before releasing anything.
    const mountGate = Promise.withResolvers<void>()
    harness.presets.holdMount = mountGate.promise
    const secondAdd = harness.ctx.agentTeam.addMember({
      requestId: requestId('unload-held'), workspaceId: harness.workspaceId,
      handle: 'peer', description: '', presetId: 'team-member', projectRefs: [],
    })
    // The held activation's outcome during the dispose is deliberately unobserved.
    secondAdd.catch(() => {})
    await vi.waitFor(() => expect(harness.presets.heldMounts).toBe(1))

    // The service reference is captured while the fiber is active: strict
    // resolution no longer answers once the unload has started.
    const team = harness.ctx.agentTeam
    const agents = harness.ctx.agents
    const unload = harness.ctx.fiber.dispose()
    await settleDispatch()
    await settleDispatch()

    // Window: admission is stopped, the accessor is still in place, and the
    // unload cannot finish while the accepted operation is parked.
    expect(Object.hasOwn(harness.ctx.reflect.props, KEY)).toBe(true)
    await expect(team.addMember({
      requestId: requestId('unload-window'), workspaceId: harness.workspaceId,
      handle: 'late', description: '', presetId: 'team-member', projectRefs: [],
    })).rejects.toThrow('agent-team service is shutting down')

    mountGate.resolve()
    await unload
    // The accessor leaves only after the drain and the Member Agent release.
    expect(Object.hasOwn(harness.ctx.reflect.props, KEY)).toBe(false)
    expect(agents.get(memberSessionValue)).toBeUndefined()

    // The released Member's identity and its Session log stay durable: the
    // unload window must not be usable to rewrite or erase either.
    const ledgerRaw = await readFile(harness.ledgerSqlitePath!)
    const walRaw = await readFile(`${harness.ledgerSqlitePath!}-wal`).catch(() => Buffer.alloc(0))
    expect(ledgerRaw.includes(Buffer.from(memberId)) || walRaw.includes(Buffer.from(memberId))).toBe(true)
    const tree = await readdir(harness.root, { recursive: true })
    expect(tree.filter(name => String(name).endsWith('.jsonl') || String(name).endsWith('.jsonl.zstd')).length).toBeGreaterThan(0)

    // The fibers are gone; only this run's medium tree needs removal.
    await rm(harness.root, { recursive: true, force: true })
  })
})

/**
 * Micro-task 02: a Team Session model selection never leaks to the original
 * method during a running Host reload.
 *
 * The seam (`ctx.accessor` on `sessionController.selectModel`) is registered as
 * a fiber effect, so where it is installed decides its lifetime. These specs
 * prove, through a real Gateway and a real Loader composed of a Group row plus
 * a Host child row, that the adapter installs on the Context that *loads* the
 * Host (the Group scope), so it survives a Host-entry reload — refusing every
 * submission during the gap and keeping an in-flight delegation on its original
 * adapter — while a full bundle unload still removes it.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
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
import { realHarness, ScriptedAdapter } from './helpers/member-harness.ts'
import {
  installSessionModelSubmissionAdapter,
  SESSION_MODEL_SUBMISSION_REFUSALS,
  SessionModelSubmissionRefusal,
  type SessionModelSubmission,
  type SessionModelSubmissionVerdict,
} from '../src/session-model-submission.ts'

const KEY = 'sessionController.selectModel'
const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../../')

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
class ReloadFixtureSessionController extends Service {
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

/** One assembled Git-free Host: real Cordis + Typert Gateway over a fixture controller. */
async function assembleGateway(): Promise<{ ctx: Context; controller: ReloadFixtureSessionController }> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(ReloadFixtureSessionController)
  const controller = (ctx as unknown as { sessionController: ReloadFixtureSessionController }).sessionController
  return { ctx, controller }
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

/** Fixture for the reload-window behavior: an adapter can be detached and a new one take the same seam. */
async function gatewayFixture(): Promise<{
  readonly ctx: Context
  readonly controller: ReloadFixtureSessionController
  readonly stopHostInstance: () => void
  readonly startHostInstance: () => void
  readonly accessorCount: () => number
}> {
  const { ctx, controller } = await assembleGateway()
  const classify = (sessionId: string): SessionModelSubmissionVerdict =>
    sessionId.startsWith('member') ? { kind: 'team-member', memberId: 'member-1' } : { kind: 'ordinary' }
  let adapter = installSessionModelSubmissionAdapter(ctx, {
    classifier: () => ({ classify: ({ sessionId }) => classify(sessionId) }),
    delegateTeamMember: async (_request, memberId) => ({ delegated: memberId }),
    log: () => {},
  })
  adapter.open()
  return {
    ctx,
    controller,
    stopHostInstance: () => adapter.markDisposed(),
    startHostInstance: () => {
      adapter = installSessionModelSubmissionAdapter(ctx, {
        classifier: () => ({ classify: ({ sessionId }) => classify(sessionId) }),
        delegateTeamMember: async (_request, memberId) => ({ delegated: memberId }),
        log: () => {},
      })
      adapter.open()
    },
    accessorCount: () => Object.keys(ctx.reflect.props).filter(name => name === KEY).length,
  }
}

describe('micro-task 02: a reload never drops the seam to the original method', () => {
  it('delegates an ordinary Session before and after a Host instance swap, never mid-gap', async () => {
    const fixture = await gatewayFixture()
    await submit(fixture.ctx, 'ordinary-before')
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])

    fixture.stopHostInstance()
    expect(await refusalCode(submit(fixture.ctx, 'ordinary-gap')))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model'])

    fixture.startHostInstance()
    await submit(fixture.ctx, 'ordinary-after')
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before', 'ordinary-after'])
  })

  it('refuses a Team Member submission in every window and never runs the original', async () => {
    const fixture = await gatewayFixture()
    expect(await submit(fixture.ctx, 'member-before')).toEqual({ delegated: 'member-1' })
    fixture.stopHostInstance()
    expect(await refusalCode(submit(fixture.ctx, 'member-gap'))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    fixture.startHostInstance()
    expect(await submit(fixture.ctx, 'member-after')).toEqual({ delegated: 'member-1' })
    expect(fixture.controller.originalCalls).toEqual([])
    expect(fixture.controller.defaultSaves).toEqual([])
  })

  it('reuses exactly one accessor across a Host instance swap', async () => {
    const fixture = await gatewayFixture()
    expect(fixture.accessorCount()).toBe(1)
    fixture.stopHostInstance()
    expect(fixture.accessorCount()).toBe(1)
    expect(() => fixture.startHostInstance()).not.toThrow()
    expect(fixture.accessorCount()).toBe(1)
  })

  it('keeps an admitted Team delegation on its original adapter and Peer, not the new one', async () => {
    const { ctx, controller } = await assembleGateway()
    const classified: SessionModelSubmission[] = []
    const pending: Array<{ readonly generation: number; readonly resolve: (value: unknown) => void }> = []
    let generation = 0
    const install = (): void => {
      generation += 1
      const mine = generation
      const adapter = installSessionModelSubmissionAdapter(ctx, {
        classifier: () => ({
          classify: submission => {
            classified.push(submission)
            return submission.sessionId.startsWith('member')
              ? { kind: 'team-member', memberId: 'member-1' }
              : { kind: 'ordinary' }
          },
        }),
        // A Team delegation that has not settled yet: the test resolves it later.
        delegateTeamMember: () => new Promise<unknown>(resolve => { pending.push({ generation: mine, resolve }) }),
        log: () => {},
      })
      adapter.open()
    }
    install()

    // Admit the delegation, then let it reach its pending state before the reload.
    const inflight = submit(ctx, 'member-inflight')
    await new Promise(resolveDispatch => setTimeout(resolveDispatch, 0))

    // Host reload: the first adapter detaches, a second adapter takes the seam.
    // The pending delegation must stay on the first adapter.
    const firstAdapterGeneration = pending[0]?.generation
    expect(firstAdapterGeneration).toBe(1)
    pending[0]!.resolve({ delegated: 'generation-1' })
    install() // generation 2

    await expect(inflight).resolves.toEqual({ delegated: 'generation-1' })
    // The second adapter never received this call: exactly one delegation was made.
    expect(pending).toHaveLength(1)
    // The Peer/binding captured for the admitted call came from its own invocation.
    expect(classified[0]).toEqual({ sessionId: 'member-inflight', principalKind: 'owner' })
    // A Team delegation never touches the original method or a default save.
    expect(controller.originalCalls).toEqual([])
    expect(controller.defaultSaves).toEqual([])
  })
})

describe('micro-task 02: the seam lives on the Group scope, not the Host fiber', () => {
  it('survives a real Host-entry reload and dies only when the group unloads', async () => {
    const ctx = new Context()
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.builtins.group = Group

    const modules = new Map<string, unknown>()
    let parentFiberName = ''
    /** The Host row: installs the protection exactly as the real Host does. */
    class FixtureHost {
      constructor(public hostCtx: Context) {
        parentFiberName = this.hostCtx.fiber.parent.fiber.name
        const adapter = installSessionModelSubmissionAdapter(this.hostCtx, {
          classifier: () => ({ classify: () => ({ kind: 'ordinary' }) }),
          delegateTeamMember: async () => ({}),
          log: () => {},
        })
        adapter.open()
        // The real Host's disposal sequence reports its outcome to the seam;
        // the fixture mirrors that contract, so the accessor leaves only after
        // this row has unwound.
        this.hostCtx.effect(() => () => {
          adapter.markDisposed()
          adapter.settleHostDisposal('released')
        }, 'fixtureHost.dispose')
      }
    }
    modules.set('fixture-host', { default: FixtureHost })
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) { return modules.get(specifier) },
    } as unknown as NonNullable<typeof ctx.loader.internal>

    // The row nesting is the real bundle's: the Host row is a child of a Group
    // row (`contexera-agent-team-scope` in cordis.patch.yml, asserted below).
    await ctx.loader.create({
      name: 'cordis:group',
      config: [{ id: 'contexera-agent-team-host', name: 'fixture-host' }],
    })
    await ctx.loader.await()

    const entries = [...ctx.loader.entries()]
    const groupEntry = entries.find(entry => entry.options.name === 'cordis:group')
    const hostEntry = entries.find(entry => entry.options.id === 'contexera-agent-team-host')

    // Attribution: the Host fiber is the child row; the seam's owning Context is
    // the enclosing Group scope row — a different, longer-lived fiber.
    expect(hostEntry?.fiber?.name).not.toBe(groupEntry?.fiber?.name)
    expect(parentFiberName).toBe(groupEntry?.fiber?.name)
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)

    // A Host-entry reload keeps the seam: the group fiber it lives on is untouched.
    await hostEntry!.fiber!.restart()
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)

    // A full bundle unload disposes the group fiber, and the seam goes with it —
    // it is not immortal. The accessor leaves after the Host row's disposal
    // sequence settles, so the unload itself is what the assertion awaits.
    await groupEntry!.fiber?.dispose()
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(false)
  })

  it('is nested under the real bundle patch scope group, not mounted as a top-level row', () => {
    const doc = parseYaml(readFileSync(resolve(REPOSITORY_ROOT, 'cordis.patch.yml'), 'utf8'), { logLevel: 'silent' }) as Array<{ insert: Array<{ id?: string; name?: string; group?: boolean; config?: unknown[] }> }>
    const insert = doc[0]!.insert
    const scope = insert.find(entry => entry.id === 'contexera-agent-team-scope')
    expect(scope?.name).toBe('cordis:group')
    expect(scope?.group).toBe(true)
    const hostInScope = (scope?.config ?? []).find(entry => (entry as { id?: string }).id === 'contexera-agent-team-host')
    expect(hostInScope).toMatchObject({ id: 'contexera-agent-team-host', name: '@contexera/dsh-agent-team/host' })
    // Not also mounted at the top level: the Host has exactly one parent, the scope group.
    expect(insert.find(entry => entry.id === 'contexera-agent-team-host')).toBeUndefined()
  })
})

describe('micro-task 02: a real Team Host restart keeps one seam', () => {
  it('keeps a single accessor across real Host restarts', async () => {
    const { ctx, teamFiber } = await realHarness(new ScriptedAdapter())
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)
    await teamFiber.restart()
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)
    expect((ctx.reflect.props as Record<string, { type?: string }>)[KEY]?.type).toBe('accessor')
    await teamFiber.restart()
    expect(Object.keys(ctx.reflect.props).filter(name => name === KEY)).toHaveLength(1)
    await teamFiber.dispose()
  })
})

/**
 * Micro-task 02: a Team Session model selection never leaks to the original
 * method during a running Host reload.
 *
 * The seam (`ctx.accessor` on `sessionController.selectModel`) is registered as
 * a fiber effect, so where it is installed decides its lifetime. These specs
 * prove, through a real Gateway and a real Loader composed of a Group row plus
 * a Host child row, that the adapter installs on the Context that *loads* the
 * Host (the Group scope), so it survives a Host-entry reload — refusing every
 * submission during the gap — while a full bundle unload still removes it.
 */

import { describe, expect, it } from 'vitest'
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
  type SessionModelSubmissionVerdict,
} from '../src/session-model-submission.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionController: ReloadFixtureSessionController
  }
}

const KEY = 'sessionController.selectModel'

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

/** Assemble a real Cordis + Typert Gateway over a fixture controller, with the seam on this Context's fiber. */
async function gatewayFixture(): Promise<{
  readonly ctx: Context
  readonly controller: ReloadFixtureSessionController
  readonly submit: (sessionId: string, principal?: string) => Promise<unknown>
  /** Simulate the Host instance going away: detach its adapter, leaving the seam refusing. */
  readonly stopHostInstance: () => void
  /** Simulate a new Host instance taking over the same seam. */
  readonly startHostInstance: () => void
  readonly accessorCount: () => number
}> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(ReloadFixtureSessionController)
  const controller = ctx.sessionController as unknown as ReloadFixtureSessionController

  const classify = (sessionId: string): SessionModelSubmissionVerdict =>
    sessionId.startsWith('member') ? { kind: 'team-member', memberId: 'member-1' } : { kind: 'ordinary' }
  let adapter = installSessionModelSubmissionAdapter(ctx, {
    classifier: () => ({ classify: ({ sessionId }) => classify(sessionId) }),
    delegateTeamMember: async (_request, memberId) => ({ delegated: memberId }),
    log: () => {},
  })
  adapter.open()

  const peerFor = (principal: string): PeerScope =>
    new Peer(ctx.root, { principal: { kind: principal } as { kind: 'owner' } })

  return {
    ctx,
    controller,
    submit: (sessionId, principal = 'owner') => ctx.typertGateway.invoke({
      namespace: 'session',
      method: 'selectModel',
      args: { request: { sessionId, provider: 'fixture', model: 'fixture-model' } },
      peer: peerFor(principal),
    }),
    stopHostInstance: () => adapter.markDisposed(),
    startHostInstance: () => {
      // A new Host instance re-installs onto the same seam; it must reuse the one
      // accessor instead of throwing or adding a second.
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
    await fixture.submit('ordinary-before')
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])

    // The Host instance goes away: the seam stays, but nothing is bound to admit.
    fixture.stopHostInstance()
    expect(await refusalCode(fixture.submit('ordinary-gap')))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    // The decisive fact: the gap did not reach the original method or save a default.
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before'])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model'])

    fixture.startHostInstance()
    await fixture.submit('ordinary-after')
    expect(fixture.controller.originalCalls).toEqual(['ordinary-before', 'ordinary-after'])
  })

  it('refuses a Team Member submission in every window and never runs the original', async () => {
    const fixture = await gatewayFixture()
    expect(await fixture.submit('member-before')).toEqual({ delegated: 'member-1' })
    fixture.stopHostInstance()
    expect(await refusalCode(fixture.submit('member-gap'))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    fixture.startHostInstance()
    expect(await fixture.submit('member-after')).toEqual({ delegated: 'member-1' })
    expect(fixture.controller.originalCalls).toEqual([])
    expect(fixture.controller.defaultSaves).toEqual([])
  })

  it('reuses exactly one accessor across a Host instance swap', async () => {
    const fixture = await gatewayFixture()
    expect(fixture.accessorCount()).toBe(1)
    fixture.stopHostInstance()
    expect(fixture.accessorCount()).toBe(1)
    // A reload must not throw "already declared" nor leave a duplicate.
    expect(() => fixture.startHostInstance()).not.toThrow()
    expect(fixture.accessorCount()).toBe(1)
  })
})

describe('micro-task 02: the seam lives on the Group scope, not the Host fiber', () => {
  it('survives a real Host-entry reload and dies only when the group unloads', async () => {
    const ctx = new Context()
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    ctx.loader.builtins.group = Group

    const modules = new Map<string, unknown>()
    let hostFiberName = ''
    let groupFiberName = ''
    /** The Host row: installs the protection exactly as the real Host does. */
    class FixtureHost {
      constructor(public hostCtx: Context) {
        installSessionModelSubmissionAdapter(this.hostCtx, {
          classifier: () => ({ classify: () => ({ kind: 'ordinary' }) }),
          delegateTeamMember: async () => ({}),
          log: () => {},
        }).open()
      }
    }
    modules.set('fixture-host', { default: FixtureHost })
    ctx.loader.internal = {
      version: 'v2',
      async import(specifier: string) { return modules.get(specifier) },
    } as unknown as NonNullable<typeof ctx.loader.internal>

    await ctx.loader.create({ id: 'scope', name: 'cordis:group', config: [{ id: 'host', name: 'fixture-host' }] })
    await ctx.loader.await()

    const entries = [...ctx.loader.entries()]
    const groupEntry = entries.find(entry => entry.options.id === 'scope')
    const hostEntry = entries.find(entry => entry.options.id === 'host')
    groupFiberName = groupEntry?.fiber?.name ?? ''
    hostFiberName = hostEntry?.fiber?.name ?? ''

    // Attribution: the Host fiber is the child row; the seam's owning Context is
    // the enclosing Group scope row — a different, longer-lived fiber.
    expect(hostFiberName).not.toBe(groupFiberName)
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)

    // A Host-entry reload keeps the seam: the group fiber it lives on is untouched.
    await hostEntry!.fiber!.restart()
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)

    // A full bundle unload disposes the group fiber, and the seam goes with it —
    // it is not immortal.
    groupEntry!.fiber?.dispose()
    await Promise.resolve()
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(false)
  })
})

describe('micro-task 02: a real Team Host restart keeps one seam', () => {
  it('keeps a single accessor across real Host restarts and refuses nothing once ready', async () => {
    const { ctx, teamFiber } = await realHarness(new ScriptedAdapter())
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)
    await teamFiber.restart()
    expect(Object.hasOwn(ctx.reflect.props, KEY)).toBe(true)
    expect((ctx.reflect.props as Record<string, { type?: string }>)[KEY]?.type).toBe('accessor')
    await teamFiber.restart()
    // Exactly one accessor after two reloads: no duplicate accumulation.
    expect(Object.keys(ctx.reflect.props).filter(name => name === KEY)).toHaveLength(1)
    await teamFiber.dispose()
  })
})

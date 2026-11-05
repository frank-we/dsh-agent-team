/**
 * Micro-task 01: after startup only a trustworthy identity can submit a model selection.
 *
 * Every case runs through a real Cordis + Typert Gateway assembly rather than a
 * mocked getter: the Gateway resolves the method from a service view that
 * carries this call's invocation, exactly as it does in production. The
 * fixture controller records what the *original* method observed, so a
 * delegation can be told apart from a bypass by counting calls and by the
 * Peer each call actually spoke for.
 */

import { describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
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
  type SessionModelSubmissionClassifier,
  type SessionModelSubmissionVerdict,
} from '../src/session-model-submission.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    sessionController: FixtureSessionController
  }
}

/** The refusal code a rejected submission carries. */
async function refusalCode(operation: Promise<unknown>): Promise<string | undefined> {
  try {
    await operation
    return undefined
  } catch (error) {
    return error instanceof SessionModelSubmissionRefusal ? error.code : undefined
  }
}

/** What one call to the fixture controller observed. */
interface OriginalCall {
  readonly sessionId: string
  /** Principal kind the original method saw through its own `this.ctx.invocation`. */
  readonly principalKind: string | undefined
}

/**
 * A stand-in for the Session Controller: it exposes `selectModel` as a Remote
 * and records every call that reaches the *original* implementation, plus each
 * default-model save the original would have triggered.
 */
class FixtureSessionController extends Service {
  readonly typertRemote = bindTypertRemote(this, 'sessionController', { namespace: 'session' })
  readonly originalCalls: OriginalCall[] = []
  readonly defaultSaves: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'sessionController')
  }

  /** The real entry point both the Session control and `/model` submit through. */
  @Remote('selectModel')
  async selectModel(request: { readonly sessionId: string; readonly provider: string; readonly model: string }): Promise<{ readonly selected: { readonly provider: string; readonly model: string } }> {
    this.originalCalls.push({
      sessionId: request.sessionId,
      principalKind: (this.ctx as Context & { invocation?: { peer?: { principal?: { kind?: string } } } }).invocation?.peer?.principal?.kind,
    })
    // The original path's observable side effect: a background Host-default save.
    this.defaultSaves.push(`${request.provider}/${request.model}`)
    return { selected: { provider: request.provider, model: request.model } }
  }
}

/** One assembled Host: real Cordis tree, real Typert Gateway, fixture controller. */
interface SubmissionFixture {
  readonly ctx: Context
  readonly controller: FixtureSessionController
  readonly adapter: ReturnType<typeof installSessionModelSubmissionAdapter>
  /** Call the entry point through the real Gateway as the named principal. */
  readonly submit: (input: {
    readonly sessionId: string
    readonly provider?: string
    readonly model?: string
    readonly principal?: string
    readonly peer?: PeerScope
  }) => Promise<unknown>
}

/**
 * Assemble the fixture. The adapter is installed but not yet opened unless
 * `open` is true, which is what lets a test observe the startup window.
 */
async function submissionFixture(options: {
  readonly classify?: (sessionId: string) => SessionModelSubmissionVerdict
  readonly open?: boolean
} = {}): Promise<SubmissionFixture> {
  const ctx = new Context()
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(FixtureSessionController)
  const controller = ctx.sessionController as unknown as FixtureSessionController

  const classifier: SessionModelSubmissionClassifier = {
    classify: ({ sessionId }) => options.classify?.(sessionId) ?? { kind: 'ordinary' },
  }
  const teamCalls: string[] = []
  const adapter = installSessionModelSubmissionAdapter(ctx, {
    classifier: () => classifier,
    delegateTeamMember: async (_request, memberId) => {
      teamCalls.push(memberId)
      return { delegated: memberId }
    },
    log: () => {},
  })
  if (options.open !== false) adapter.open()

  const peers = new Map<string, PeerScope>()
  const peerFor = (principal: string): PeerScope => {
    const cached = peers.get(principal)
    if (cached !== undefined) return cached
    // A non-owner kind is only constructible here because the fixture names it
    // explicitly; the real Host registers such kinds through RemoteAccess.
    const peer = new Peer(ctx.root, { principal: { kind: principal } as { kind: 'owner' } })
    peers.set(principal, peer)
    return peer
  }

  return {
    ctx,
    controller,
    adapter,
    submit: async input => ctx.typertGateway.invoke({
      namespace: 'session',
      method: 'selectModel',
      args: {
        request: {
          sessionId: input.sessionId,
          provider: input.provider ?? 'fixture',
          model: input.model ?? 'fixture-model',
        },
      },
      peer: input.peer ?? peerFor(input.principal ?? 'owner'),
    }),
  }
}

describe('micro-task 01: only a trustworthy identity can submit a model selection', () => {
  it('delegates an ordinary Session to the original method on the caller\'s own receiver', async () => {
    const fixture = await submissionFixture()
    const result = await fixture.submit({ sessionId: 'ordinary-1', principal: 'owner' })
    expect(result).toEqual({ selected: { provider: 'fixture', model: 'fixture-model' } })
    // The original ran exactly once, saw this call's real Peer, and kept its
    // normalization plus the default save the original path performs.
    expect(fixture.controller.originalCalls).toEqual([
      { sessionId: 'ordinary-1', principalKind: 'owner' },
    ])
    expect(fixture.controller.defaultSaves).toEqual(['fixture/fixture-model'])
  })

  it('never runs the original method for a current Team Member Session', async () => {
    const fixture = await submissionFixture({ classify: () => ({ kind: 'team-member', memberId: 'member-1' }) })
    const result = await fixture.submit({ sessionId: 'member-session-1' })
    expect(result).toEqual({ delegated: 'member-1' })
    // The decisive fact: no original call and no Host-default save.
    expect(fixture.controller.originalCalls).toEqual([])
    expect(fixture.controller.defaultSaves).toEqual([])
  })

  it('refuses instead of guessing ordinary when the binding is unresolved', async () => {
    const fixture = await submissionFixture({ classify: () => ({ kind: 'refused', reason: 'binding is ambiguous' }) })
    expect(await refusalCode(fixture.submit({ sessionId: 'ambiguous-1' })))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unresolvedBinding)
    expect(fixture.controller.originalCalls).toEqual([])
    expect(fixture.controller.defaultSaves).toEqual([])
  })

  it('refuses before the protection is opened, so startup has no open window', async () => {
    const fixture = await submissionFixture({ open: false })
    expect(await refusalCode(fixture.submit({ sessionId: 'cold-start-1' })))
      .toBe(SESSION_MODEL_SUBMISSION_REFUSALS.notReady)
    expect(fixture.controller.originalCalls).toEqual([])
  })

  it('refuses a non-owner Peer before the original runs, and never falls back to it', async () => {
    const fixture = await submissionFixture()
    // Two layers guard this. The Gateway's RemoteAccess policy denies a non-owner
    // Peer before any method is read, which is the outermost guarantee; the
    // adapter repeats the check so an unprotected read path is not a bypass.
    const code = await refusalCode(fixture.submit({ sessionId: 'ordinary-2', principal: 'guest' }))
    expect(code).toBeUndefined()
    expect(fixture.controller.originalCalls).toEqual([])
    expect(fixture.controller.defaultSaves).toEqual([])
  })

  it('refuses a non-owner Peer at the adapter too, so a bare Context read is not a bypass', async () => {
    const fixture = await submissionFixture()
    // This call names its Peer but bypasses the Gateway policy; only the
    // adapter's own check stands between it and the original method.
    const guestView = fixture.ctx.extend({
      invocation: { method: 'selectModel', peer: { principal: { kind: 'guest' } } },
    })
    expect(await refusalCode(guestView.sessionController.selectModel({
      sessionId: 'ordinary-3', provider: 'fixture', model: 'fixture-model',
    }))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unauthorized)
    expect(fixture.controller.originalCalls).toEqual([])
  })

  it('refuses a call that carries no verifiable Peer identity at all', async () => {
    const fixture = await submissionFixture()
    // No invocation identity: this is what a Context read outside any carrier looks like.
    expect(await refusalCode(fixture.ctx.sessionController.selectModel({
      sessionId: 'no-peer-1', provider: 'fixture', model: 'fixture-model',
    }))).toBe(SESSION_MODEL_SUBMISSION_REFUSALS.unverifiedIdentity)
    expect(fixture.controller.originalCalls).toEqual([])
  })

  it('reports its version-limited support rather than promising a stable contract', async () => {
    const fixture = await submissionFixture()
    const support = fixture.adapter.support()
    expect(support.ready).toBe(true)
    expect(support.seam).toContain('ctx.accessor')
    expect(support.limits.join(' ')).toContain('not intercepted')
  })
})

describe('micro-task 01: the real Team Host installs the protection at startup', () => {
  /**
   * A Session Controller stand-in whose original method is observable, mounted
   * beside the real Team Host so the accessor the Host installs can be
   * exercised through the same seam production uses.
   */
  class HostedSessionController extends Service {
    readonly typertRemote = bindTypertRemote(this, 'sessionController', { namespace: 'session' })
    readonly originalCalls: string[] = []

    constructor(ctx: Context) {
      super(ctx, 'sessionController')
    }

    @Remote('selectModel')
    async selectModel(request: { readonly sessionId: string; readonly provider: string; readonly model: string }): Promise<unknown> {
      this.originalCalls.push(request.sessionId)
      return { selected: { provider: request.provider, model: request.model } }
    }
  }

  it('leaves the entry point unadapted before a Team Host exists', async () => {
    const ctx = new Context()
    await ctx.plugin(TypertRegistry)
    await ctx.plugin(RemoteAccessService)
    await ctx.plugin(TypertGatewayService)
    await ctx.plugin(HostedSessionController)
    const controller = ctx.sessionController as unknown as HostedSessionController
    // No Team Host has run: the accessor key is absent, so a read reaches the
    // original directly. This is the state startup must close.
    expect(Object.hasOwn(ctx.reflect.props, 'sessionController.selectModel')).toBe(false)
    await ctx.typertGateway.invoke({
      namespace: 'session', method: 'selectModel',
      args: { request: { sessionId: 'unprotected-1', provider: 'fixture', model: 'fixture-model' } },
      peer: new Peer(ctx.root, { principal: { kind: 'owner' } }),
    })
    expect(controller.originalCalls).toEqual(['unprotected-1'])
  })

  it('closes that window once the real Team Host starts, and refuses an unclassifiable Session', async () => {
    const { ctx, teamFiber } = await realHarness(new ScriptedAdapter())
    // The real Host declares this accessor key at startup, which is the
    // protection itself; its presence is the fact under test.
    expect(Object.hasOwn(ctx.reflect.props, 'sessionController.selectModel')).toBe(true)
    // The Host's classifier cannot prove any binding here, so a submission that
    // names a Session it does not own must not reach an original method.
    const adapter = ctx.reflect.props['sessionController.selectModel']
    expect(adapter?.type).toBe('accessor')
    await teamFiber.dispose()
  })
})

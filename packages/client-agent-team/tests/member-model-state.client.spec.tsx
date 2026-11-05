// @vitest-environment jsdom
/**
 * M04 model target state expression — ft stub tests (v1.0 frozen).
 *
 * 替身开发仅在 ft 自己测试内，不进生产路径；汇合后换 be2 真集成。
 * Frozen version: `.scratch/active/member-model-unification/m04-contract-draft.md`
 *
 * 断言口径：状态模块只做「状态 → 生产文案键」的选择（文案归 locale 系，集成时落
 * locales.ts），所以这里断言**选中了哪个生产键**与严重级别，而不是断言测试自造字符串。
 * locale fixture 用键名 marker，期望值来自冻结契约的词表事实，非同义反复。
 *
 * 覆盖：echo 三态（含 failed code+detail）、application 五态（preparing/paused 防御性
 * 渲染，不 assert 不可能）、封闭拒绝五枚举、提交四分支（accepted/unchanged/conflict/
 * rejected）、幂等（同 requestId 同意图→unchanged、异意图→conflict）、版本栅栏、
 * null=清除、changes workspace-scope 失效→重读、键表无碰撞。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup } from '@testing-library/react'
import type { AgentTeamMemberModelApplicationState, AgentTeamMemberModelEchoState, AgentTeamMemberModelSubmitRejection, AgentTeamSubmitMemberModelTargetResult } from './helpers/m04-stub.ts'
import { M04_LOCALE_KEYS, echoLocaleKey, applicationLocaleKey, rejectionLocaleKey, submitFeedback, type M04LocaleKey } from './helpers/m04-state.ts'
import { en, zh } from '../src/client/locales.ts'
import { runtimeWithTeam } from './harness.tsx'

afterEach(cleanup)

/** 合成 locale 表：键 → 键名 marker。断言的是「选中哪个生产键」，不是文案。 */
const localeFixture = (key: M04LocaleKey): string => M04_LOCALE_KEYS[key]

// — 键表自检 —
describe('M04 locale key table', () => {
  it('has no duplicate keys (a collapse would merge distinct states in the UI)', () => {
    const values = Object.values(M04_LOCALE_KEYS)
    expect(new Set(values).size).toBe(values.length)
  })
  it('covers the frozen vocabulary: 3 echo + 5 application + 3 feedback + 5 rejection keys', () => {
    expect(Object.keys(M04_LOCALE_KEYS)).toHaveLength(16)
  })
  // 这一组把替身的键表钉在**生产词表**上：键名漂移或漏翻译会直接失败（缺键连 typecheck 都过不去）。
  it('lands every frozen key in both production locales with its own copy', () => {
    for (const key of Object.values(M04_LOCALE_KEYS)) {
      expect(zh[key].length).toBeGreaterThan(0)
      expect(en[key].length).toBeGreaterThan(0)
      expect(zh[key]).not.toBe(en[key])
    }
  })
  it('renders each state through the production copy of the key it selects', () => {
    const landed = (key: M04LocaleKey): string => zh[M04_LOCALE_KEYS[key]]
    expect(landed(echoLocaleKey({ kind: 'confirmed' }))).toBe(zh.targetEchoConfirmed)
    expect(landed(echoLocaleKey({ kind: 'pending' }))).toBe(zh.targetEchoPending)
    expect(landed(echoLocaleKey({ kind: 'failed', code: 'ledger-write-failed' }))).toBe(zh.targetEchoFailed)
    expect(landed(applicationLocaleKey({ kind: 'idle' }))).toBe(zh.targetAppIdle)
    expect(landed(applicationLocaleKey({ kind: 'pending' }))).toBe(zh.targetAppPending)
    expect(landed(applicationLocaleKey({ kind: 'applied' }))).toBe(zh.targetAppApplied)
    expect(landed(applicationLocaleKey({ kind: 'preparing' }))).toBe(zh.targetAppPreparing)
    expect(landed(applicationLocaleKey({ kind: 'paused', code: 'admission-refused' }))).toBe(zh.targetAppPaused)
    expect(landed(submitFeedback({ kind: 'accepted', target: null, targetVersion: '1' as never, receipt: 'receipt:1' as never }).key)).toBe(zh.targetSaved)
    expect(landed(submitFeedback({ kind: 'unchanged', target: null, targetVersion: '1' as never }).key)).toBe(zh.targetUnchanged)
    expect(landed(submitFeedback({ kind: 'conflict', currentTarget: null, currentTargetVersion: '2' as never }).key)).toBe(zh.targetConflict)
    expect(landed(submitFeedback({ kind: 'rejected', reason: 'host-not-ready' }).key)).toBe(zh.rejectionHostNotReady)
  })
})

// — Echo（§2.2）—
describe('echoLocaleKey', () => {
  it('confirmed → targetEchoConfirmed', () => {
    const echo: AgentTeamMemberModelEchoState = { kind: 'confirmed' }
    expect(echoLocaleKey(echo)).toBe('echoConfirmed')
    expect(localeFixture(echoLocaleKey(echo))).toBe('targetEchoConfirmed')
  })
  it('pending → targetEchoPending', () => {
    expect(echoLocaleKey({ kind: 'pending' })).toBe('echoPending')
  })
  it('failed keeps code+detail for diagnostics but maps every closed code to the generic failed key', () => {
    for (const code of ['ledger-write-failed', 'session-echo-failed', 'unknown'] as const) {
      const echo: AgentTeamMemberModelEchoState = { kind: 'failed', code, detail: 'disk full' }
      expect(echoLocaleKey(echo)).toBe('echoFailed')
      expect(echo.detail).toBe('disk full') // detail 保留供排障，不作展示源
    }
  })
  it('unknown discriminator falls to the generic failed key, never crashes', () => {
    expect(echoLocaleKey({ kind: 'unknown-value' } as never)).toBe('echoFailed')
  })
})

// — Application（§2.3）—
describe('applicationLocaleKey', () => {
  it('idle / pending / applied map to their own keys', () => {
    expect(applicationLocaleKey({ kind: 'idle' })).toBe('appIdle')
    expect(applicationLocaleKey({ kind: 'pending' })).toBe('appPending')
    expect(applicationLocaleKey({ kind: 'applied' })).toBe('appApplied')
  })
  it('preparing renders its real key — M04 unreachable but never asserted impossible', () => {
    expect(applicationLocaleKey({ kind: 'preparing' })).toBe('appPreparing')
  })
  it('paused renders its real key with closed codes; detail stays diagnostic-only', () => {
    for (const code of ['admission-refused', 'runtime-error', 'unknown'] as const) {
      const app: AgentTeamMemberModelApplicationState = { kind: 'paused', code, detail: 'quota exceeded' }
      expect(applicationLocaleKey(app)).toBe('appPaused')
      expect(app.detail).toBe('quota exceeded')
    }
  })
  it('unknown discriminator falls to the idle key, never crashes', () => {
    expect(applicationLocaleKey({ kind: 'unknown-value' } as never)).toBe('appIdle')
  })
})

// — 结构化拒绝（§2.4，裁决 4③）—
describe('rejectionLocaleKey', () => {
  it('maps every closed rejection to its own key', () => {
    expect(rejectionLocaleKey('unauthorized')).toBe('rejectionUnauthorized')
    expect(rejectionLocaleKey('binding-unresolved')).toBe('rejectionBindingUnresolved')
    expect(rejectionLocaleKey('host-not-ready')).toBe('rejectionHostNotReady')
    expect(rejectionLocaleKey('member-not-enabled')).toBe('rejectionMemberNotEnabled')
    expect(rejectionLocaleKey('invalid-request')).toBe('rejectionInvalidRequest')
  })
  it('unknown rejection does not invent a wider fallback word', () => {
    expect(rejectionLocaleKey('some-unknown-code' as AgentTeamMemberModelSubmitRejection)).toBe('rejectionInvalidRequest')
  })
})

// — 提交反馈（§2.1，裁决 3／5）—
describe('submitFeedback', () => {
  const accepted: AgentTeamSubmitMemberModelTargetResult = { kind: 'accepted', target: { provider: 'p', model: 'm' }, targetVersion: '2' as never, receipt: 'receipt:1' as never }
  const unchanged: AgentTeamSubmitMemberModelTargetResult = { kind: 'unchanged', target: { provider: 'p', model: 'm' }, targetVersion: '1' as never }
  const conflict: AgentTeamSubmitMemberModelTargetResult = { kind: 'conflict', currentTarget: { provider: 'p', model: 'other' }, currentTargetVersion: '3' as never }

  it('accepted → saved, success', () => {
    expect(submitFeedback(accepted)).toEqual({ key: 'saved', severity: 'success' })
  })
  it('unchanged → unchanged, success (成功结局，不是拒绝)', () => {
    expect(submitFeedback(unchanged)).toEqual({ key: 'unchanged', severity: 'success' })
  })
  it('conflict → conflict severity and carries the current accepted target+version for rendering', () => {
    const feedback = submitFeedback(conflict)
    expect(feedback.key).toBe('conflict')
    expect(feedback.severity).toBe('conflict')
    expect(feedback.currentTarget).toEqual({ provider: 'p', model: 'other' })
    expect(feedback.currentTargetVersion).toBe('3')
  })
  it('rejected → structured rejection key per closed enum', () => {
    expect(submitFeedback({ kind: 'rejected', reason: 'unauthorized' })).toEqual({ key: 'rejectionUnauthorized', severity: 'rejection' })
    expect(submitFeedback({ kind: 'rejected', reason: 'binding-unresolved' })).toEqual({ key: 'rejectionBindingUnresolved', severity: 'rejection' })
    expect(submitFeedback({ kind: 'rejected', reason: 'host-not-ready' })).toEqual({ key: 'rejectionHostNotReady', severity: 'rejection' })
    expect(submitFeedback({ kind: 'rejected', reason: 'member-not-enabled' })).toEqual({ key: 'rejectionMemberNotEnabled', severity: 'rejection' })
    expect(submitFeedback({ kind: 'rejected', reason: 'invalid-request' })).toEqual({ key: 'rejectionInvalidRequest', severity: 'rejection' })
  })
})

// — Harness M04 doubles（memberModelTarget + submitMemberModelTarget 替身）—
describe('M04 harness doubles', () => {
  interface ModelTargetValue {
    readonly target: unknown
    readonly targetVersion: string
    readonly echo: { readonly kind: string; readonly code?: string; readonly detail?: string }
    readonly application: { readonly kind: string; readonly code?: string; readonly detail?: string }
    readonly lastActual: unknown
  }
  interface SubmitValue {
    readonly kind: string
    readonly target?: unknown
    readonly targetVersion?: string
    readonly receipt?: string
    readonly currentTarget?: unknown
    readonly currentTargetVersion?: string
    readonly reason?: string
  }
  interface M04Bench {
    readonly seedModelProjection: (seed: Record<string, unknown>) => void
    readonly failModelTarget: (message?: string) => void
    readonly failModelSubmit: (message?: string) => void
    readonly memberModelTarget: (request: { memberId: string; workspaceId: string }) => Promise<{ ok: boolean; value: ModelTargetValue; error?: { message: string } }>
    readonly submitMemberModelTarget: (request: { requestId: string; memberId: string; model: unknown; expectedTargetVersion: string }) => Promise<{ ok: boolean; value: SubmitValue; error?: { message: string } }>
    readonly disposeWorkspace: () => void
  }
  const m04 = (bench: unknown): M04Bench => bench as unknown as M04Bench

  it('seeds each echo kind and the projection answers it', async () => {
    const bench = m04(await runtimeWithTeam())
    for (const [echo, code, detail] of [['pending'], ['confirmed'], ['failed', 'ledger-write-failed', 'disk full']] as const) {
      bench.seedModelProjection({ echo, ...(code === undefined ? {} : { echoCode: code, echoDetail: detail }) })
      const result = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
      expect(result.ok).toBe(true)
      expect(result.value.echo.kind).toBe(echo)
      if (code !== undefined) {
        expect(result.value.echo.code).toBe(code)
        expect(result.value.echo.detail).toBe(detail)
      }
    }
  })

  it('seeds application idle/pending/applied and answers them', async () => {
    const bench = m04(await runtimeWithTeam())
    for (const application of ['idle', 'pending', 'applied'] as const) {
      bench.seedModelProjection({ application })
      const result = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
      expect(result.value.application.kind).toBe(application)
    }
  })

  it('seeds paused (M04 unreachable, not asserted impossible) with closed code', async () => {
    const bench = m04(await runtimeWithTeam())
    bench.seedModelProjection({ application: 'paused', appCode: 'admission-refused', appDetail: 'quota exceeded' })
    const result = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(result.value.application.kind).toBe('paused')
    expect(result.value.application.code).toBe('admission-refused')
    expect(result.value.application.detail).toBe('quota exceeded')
  })

  it('bumps targetVersion only when target changes', async () => {
    const bench = m04(await runtimeWithTeam())
    bench.seedModelProjection({ target: { provider: 'deepseek-official', model: 'deepseek-chat' } })
    const r1 = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(r1.value.targetVersion).toBe('1')
    bench.seedModelProjection({ target: { provider: 'deepseek-official', model: 'deepseek-reasoner' } })
    const r2 = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(r2.value.targetVersion).toBe('2')
  })

  it('accepted updates the projection: target, version, echo confirmed, application pending', async () => {
    const bench = m04(await runtimeWithTeam())
    const init = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    const initialVersion = init.value.targetVersion
    const result = await bench.submitMemberModelTarget({
      requestId: 'req-1', memberId: 'member:1',
      model: { provider: 'deepseek-official', model: 'deepseek-chat' },
      expectedTargetVersion: initialVersion,
    })
    expect(result.ok).toBe(true)
    expect(result.value.kind).toBe('accepted')
    expect(result.value.receipt).toMatch(/^receipt:/)
    const after = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(after.value.target).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect(parseInt(after.value.targetVersion)).toBeGreaterThan(parseInt(initialVersion))
    expect(after.value.echo.kind).toBe('confirmed')
    expect(after.value.application.kind).toBe('pending')
  })

  it('same requestId same intent replays unchanged without a version bump (裁决 4②：身份核验先于版本栅栏)', async () => {
    const bench = m04(await runtimeWithTeam())
    const init = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    const v = init.value.targetVersion
    const model = { provider: 'deepseek-official', model: 'deepseek-chat' }
    const first = await bench.submitMemberModelTarget({ requestId: 'req-1', memberId: 'member:1', model, expectedTargetVersion: v })
    expect(first.value.kind).toBe('accepted')
    const second = await bench.submitMemberModelTarget({ requestId: 'req-1', memberId: 'member:1', model, expectedTargetVersion: v })
    expect(second.value.kind).toBe('unchanged')
    expect(second.value.targetVersion).toBe(first.value.targetVersion)
  })

  it('same requestId different intent returns conflict carrying the current accepted target (裁决 3)', async () => {
    const bench = m04(await runtimeWithTeam())
    const init = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    const v = init.value.targetVersion
    const first = await bench.submitMemberModelTarget({ requestId: 'req-1', memberId: 'member:1', model: { provider: 'deepseek-official', model: 'deepseek-chat' }, expectedTargetVersion: v })
    expect(first.value.kind).toBe('accepted')
    const second = await bench.submitMemberModelTarget({ requestId: 'req-1', memberId: 'member:1', model: { provider: 'deepseek-official', model: 'deepseek-reasoner' }, expectedTargetVersion: v })
    expect(second.value.kind).toBe('conflict')
    expect(second.value.currentTarget).toEqual({ provider: 'deepseek-official', model: 'deepseek-chat' })
    expect(second.value.currentTargetVersion).toBe(first.value.targetVersion)
  })

  it('stale expectedTargetVersion hits the version barrier and returns the current target', async () => {
    const bench = m04(await runtimeWithTeam())
    const init = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    const v = init.value.targetVersion
    const result = await bench.submitMemberModelTarget({ requestId: 'req-2', memberId: 'member:1', model: { provider: 'deepseek-official', model: 'deepseek-chat' }, expectedTargetVersion: '999' })
    expect(result.value.kind).toBe('conflict')
    expect(result.value.currentTargetVersion).toBe(v)
  })

  it('null model clears the target and follows default inheritance (issue 19 M04 half)', async () => {
    const bench = m04(await runtimeWithTeam())
    bench.seedModelProjection({ target: { provider: 'deepseek-official', model: 'deepseek-chat' } })
    const before = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    const result = await bench.submitMemberModelTarget({ requestId: 'req-4', memberId: 'member:1', model: null, expectedTargetVersion: before.value.targetVersion })
    expect(result.value.kind).toBe('accepted')
    expect(result.value.target).toBeNull()
    const after = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(after.value.target).toBeNull()
  })

  it('transport-level failures stay branded errors, separate from business rejections (裁决 4③)', async () => {
    const bench = m04(await runtimeWithTeam())
    bench.failModelTarget('transport down')
    const read = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(read.ok).toBe(false)
    expect(read.error!.message).toBe('transport down')
    bench.failModelSubmit('submit transport down')
    const write = await bench.submitMemberModelTarget({ requestId: 'req-3', memberId: 'member:1', model: null, expectedTargetVersion: '0' })
    expect(write.ok).toBe(false)
    expect(write.error!.message).toBe('submit transport down')
  })

  it('echo transitions reach a re-read through the changes workspace wake (裁决 5 传导：invalidation-only)', async () => {
    const bench = m04(await runtimeWithTeam()) as M04Bench & {
      readonly changes: (request: { scope?: { kind: 'workspace'; workspaceId: string } }, signal?: AbortSignal) => AsyncGenerator<{ version: number }, void, unknown>
      readonly changeSubscriptionsReady: () => Promise<void>
      readonly publishWorkspaceUpdate: () => void
    }
    const controller = new AbortController()
    const iterator = bench.changes({ scope: { kind: 'workspace', workspaceId: 'w1' } }, controller.signal)
    const baseline = await iterator.next()
    expect(baseline.done).toBe(false)
    const nextPromise = iterator.next()
    await bench.changeSubscriptionsReady()
    bench.seedModelProjection({ echo: 'confirmed' })
    bench.publishWorkspaceUpdate()
    const woken = await nextPromise
    expect(woken.done).toBe(false)
    controller.abort()
    // 失效不带载荷；重读才是 pending 翻 confirmed 的唯一通道。
    const result = await bench.memberModelTarget({ memberId: 'member:1', workspaceId: 'w1' })
    expect(result.value.echo.kind).toBe('confirmed')
  })
})

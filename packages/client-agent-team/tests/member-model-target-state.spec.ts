/**
 * M04 model target state expression against the real declaration.
 *
 * The seam asserted here is the **selection**: which production copy key a Host
 * state resolves to, and that the key is landed in both locales. Expected values
 * are the frozen vocabulary's names, not sentences this test wrote itself.
 */
import { describe, expect, it } from 'vitest'
import type {
  AgentTeamMemberModelApplicationState,
  AgentTeamMemberModelEchoState,
  AgentTeamMemberModelSubmitRejection,
  AgentTeamSubmitMemberModelTargetResult,
  AgentTeamTargetVersion,
} from '@contexera/dsh-agent-team/types'
import {
  applicationLocaleKey,
  echoLocaleKey,
  pausedRouteKey,
  rejectionLocaleKey,
  submitFeedback,
  type MemberModelTargetKey,
} from '../src/client/member-model-target-state.ts'
import { en, zh } from '../src/client/locales.ts'

const version = (value: number): AgentTeamTargetVersion => value as AgentTeamTargetVersion

describe('member model target copy keys', () => {
  const everyKey: readonly MemberModelTargetKey[] = [
    'targetSaved', 'targetUnchanged', 'targetConflict',
    'targetEchoConfirmed', 'targetEchoPending', 'targetEchoFailed',
    'targetAppIdle', 'targetAppPending', 'targetAppApplied', 'targetAppPreparing',
    'targetAppPausedUndetermined', 'targetAppPausedUnapplied', 'targetAppPausedUncertain',
    'targetAppPausedReason', 'targetAppPausedRouteUsableModel', 'targetAppPausedRouteVerify',
    'rejectionUnauthorized', 'rejectionBindingUnresolved', 'rejectionHostNotReady', 'rejectionMemberNotEnabled', 'rejectionInvalidRequest',
  ]

  it('lands all sixteen keys in both locales with their own copy', () => {
    for (const key of everyKey) {
      expect(zh[key].length).toBeGreaterThan(0)
      expect(en[key].length).toBeGreaterThan(0)
      expect(zh[key]).not.toBe(en[key])
    }
  })
})

describe('echoLocaleKey', () => {
  it('keeps the three echo states apart', () => {
    expect(echoLocaleKey({ kind: 'confirmed' })).toBe('targetEchoConfirmed')
    expect(echoLocaleKey({ kind: 'pending' })).toBe('targetEchoPending')
    expect(echoLocaleKey({ kind: 'failed', code: 'selection-echo-refused' })).toBe('targetEchoFailed')
  })

  it('keeps the failure detail as diagnostics, out of the display source', () => {
    const echo: AgentTeamMemberModelEchoState = { kind: 'failed', code: 'selection-echo-refused', detail: 'disk full' }
    expect(echoLocaleKey(echo)).toBe('targetEchoFailed')
    expect(echo.detail).toBe('disk full')
  })

  it('falls back to the generic failed key for a code this build does not know', () => {
    expect(echoLocaleKey({ kind: 'failed', code: 'widened-later' } as never)).toBe('targetEchoFailed')
    expect(echoLocaleKey({ kind: 'widened-later' } as never)).toBe('targetEchoFailed')
  })
})

describe('applicationLocaleKey', () => {
  it('renders each application state through its own key', () => {
    expect(applicationLocaleKey({ kind: 'idle' })).toBe('targetAppIdle')
    expect(applicationLocaleKey({ kind: 'pending' })).toBe('targetAppPending')
    expect(applicationLocaleKey({ kind: 'applied' })).toBe('targetAppApplied')
  })

  it('renders preparing through its real key (M04 unreachable, never asserted impossible)', () => {
    expect(applicationLocaleKey({ kind: 'preparing' })).toBe('targetAppPreparing')
  })

  it('keeps the three pause verdicts on three keys, selected by the effect state', () => {
    const paused = (effectState?: 'unverified' | 'none' | 'unknown'): AgentTeamMemberModelApplicationState =>
      ({ kind: 'paused', code: 'commit-uncertain', detail: 'quota', effectState }) as AgentTeamMemberModelApplicationState
    expect(applicationLocaleKey(paused('unverified'))).toBe('targetAppPausedUndetermined')
    expect(applicationLocaleKey(paused('none'))).toBe('targetAppPausedUnapplied')
    expect(applicationLocaleKey(paused('unknown'))).toBe('targetAppPausedUncertain')
  })

  it('treats an absent effect state and an explicit undefined alike: both are unknown, never unverified', () => {
    const absent: AgentTeamMemberModelApplicationState = { kind: 'paused', code: 'preparation-failed' } as never
    const explicit: AgentTeamMemberModelApplicationState = { kind: 'paused', code: 'preparation-failed', effectState: undefined } as never
    expect(applicationLocaleKey(absent)).toBe('targetAppPausedUncertain')
    expect(applicationLocaleKey(explicit)).toBe('targetAppPausedUncertain')
    expect(pausedRouteKey(absent)).toBe('targetAppPausedRouteVerify')
    expect(pausedRouteKey(explicit)).toBe('targetAppPausedRouteVerify')
  })

  it('answers the conservative verdict when the field or the code is one this build does not know', () => {
    expect(applicationLocaleKey({ kind: 'paused', code: 'commit-uncertain', detail: 'quota', stage: 'ROUTE_ADMISSION_PAUSED' })).toBe('targetAppPausedUncertain')
    expect(applicationLocaleKey({ kind: 'paused', code: 'widened-later', effectState: 'none' } as never)).toBe('targetAppPausedUncertain')
  })

  it('hands each verdict the recovery line it earns, and none to the unverified one', () => {
    const paused = (effectState?: 'unverified' | 'none' | 'unknown'): AgentTeamMemberModelApplicationState =>
      ({ kind: 'paused', code: 'preparation-failed', effectState }) as AgentTeamMemberModelApplicationState
    expect(pausedRouteKey(paused('unverified'))).toBeUndefined()
    expect(pausedRouteKey(paused('none'))).toBe('targetAppPausedRouteUsableModel')
    expect(pausedRouteKey(paused('unknown'))).toBe('targetAppPausedRouteVerify')
    expect(pausedRouteKey({ kind: 'pending' })).toBeUndefined()
    expect(pausedRouteKey({ kind: 'applied' })).toBeUndefined()
  })

  it('carries the Host detail verbatim into the reason line, never into the verdict', () => {
    const detail = 'pi-ai provider "magpie" has no configured model "group/glm-5.3-flash"'
    const paused: AgentTeamMemberModelApplicationState = { kind: 'paused', code: 'preparation-failed', detail, effectState: 'none' } as never
    expect(applicationLocaleKey(paused)).toBe('targetAppPausedUnapplied')
    expect(zh.targetAppPausedReason).toContain('{detail}')
    expect(zh.targetAppPausedReason.replace('{detail}', detail)).toContain(detail)
  })

  it('falls back to idle for a state this build does not know', () => {
    expect(applicationLocaleKey({ kind: 'widened-later' } as never)).toBe('targetAppIdle')
  })
})

describe('paused copy constraints', () => {
  const pausedKeys = ['targetAppPausedUndetermined', 'targetAppPausedUnapplied', 'targetAppPausedUncertain'] as const

  it('drops the sentence that promised a recovery action nobody can take', () => {
    for (const table of [zh, en]) {
      expect(Object.values(table).some(value => /等待人工恢复|awaiting manual recovery/.test(value))).toBe(false)
    }
  })

  it('never promises a pause fixes itself or succeeds next turn', () => {
    for (const key of pausedKeys) {
      for (const table of [zh, en]) {
        const sentence = table[key]
        expect(sentence).not.toMatch(/会自动好|下一回合|自动恢复|next turn (?:will|succeeds)/i)
      }
    }
  })

  it('claims only what an unverified pause carries: no verdict this time, never a lifecycle fact', () => {
    // `unverified` means "this read had no live gate" — an activated Member whose gate is not mounted lands here too,
    // so the sentence may not say the Agent was never activated.
    for (const table of [zh, en]) {
      expect(table.targetAppPausedUndetermined).not.toMatch(/尚未激活|尚未激活过|not been activated|never activated/)
      expect(table.targetAppPausedUndetermined).toMatch(/没有拿到判定|got no verdict/)
    }
  })

  it('never tells the reader that archiving and recreating restores the member', () => {
    expect(zh.targetAppPausedRouteVerify).not.toMatch(/重建就恢复|重建即恢复|即可恢复/)
    expect(en.targetAppPausedRouteVerify).not.toMatch(/recreat\w* (?:restores|recovers)/i)
    expect(zh.targetAppPausedRouteUsableModel).not.toMatch(/归档|重建/)
  })

  it('keeps the two usable-model and verification lines as different sentences', () => {
    expect(zh.targetAppPausedRouteUsableModel).not.toBe(zh.targetAppPausedRouteVerify)
    expect(en.targetAppPausedRouteUsableModel).not.toBe(en.targetAppPausedRouteVerify)
  })
})

describe('rejectionLocaleKey', () => {
  it('maps every closed rejection to its own key', () => {
    expect(rejectionLocaleKey('unauthorized')).toBe('rejectionUnauthorized')
    expect(rejectionLocaleKey('binding-unresolved')).toBe('rejectionBindingUnresolved')
    expect(rejectionLocaleKey('host-not-ready')).toBe('rejectionHostNotReady')
    expect(rejectionLocaleKey('member-not-enabled')).toBe('rejectionMemberNotEnabled')
    expect(rejectionLocaleKey('invalid-request')).toBe('rejectionInvalidRequest')
  })

  it('does not invent a wider word for an unknown rejection', () => {
    expect(rejectionLocaleKey('widened-later' as AgentTeamMemberModelSubmitRejection)).toBe('rejectionInvalidRequest')
  })
})

describe('submitFeedback', () => {
  it('treats accepted and unchanged as success outcomes', () => {
    const accepted: AgentTeamSubmitMemberModelTargetResult = {
      kind: 'accepted', target: { provider: 'deepseek-official', model: 'deepseek-chat' }, targetVersion: version(2), receipt: 'receipt:1' as never,
    }
    const unchanged: AgentTeamSubmitMemberModelTargetResult = {
      kind: 'unchanged', target: null, targetVersion: version(1),
    }
    expect(submitFeedback(accepted)).toEqual({ key: 'targetSaved', severity: 'success' })
    expect(submitFeedback(unchanged)).toEqual({ key: 'targetUnchanged', severity: 'success' })
  })

  it('carries the currently accepted target and version on conflict', () => {
    const feedback = submitFeedback({
      kind: 'conflict',
      currentTarget: { provider: 'deepseek-official', model: 'deepseek-reasoner' },
      currentTargetVersion: version(3),
    })
    expect(feedback.key).toBe('targetConflict')
    expect(feedback.severity).toBe('conflict')
    expect(feedback.currentTarget).toEqual({ provider: 'deepseek-official', model: 'deepseek-reasoner' })
    expect(feedback.currentTargetVersion).toBe(3)
  })

  it('routes every rejected branch through the closed vocabulary', () => {
    for (const [reason, key] of [
      ['unauthorized', 'rejectionUnauthorized'],
      ['binding-unresolved', 'rejectionBindingUnresolved'],
      ['host-not-ready', 'rejectionHostNotReady'],
      ['member-not-enabled', 'rejectionMemberNotEnabled'],
      ['invalid-request', 'rejectionInvalidRequest'],
    ] as const) {
      expect(submitFeedback({ kind: 'rejected', reason })).toEqual({ key, severity: 'rejection' })
    }
  })
})

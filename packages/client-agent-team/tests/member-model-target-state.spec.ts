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
    'targetAppIdle', 'targetAppPending', 'targetAppApplied', 'targetAppPreparing', 'targetAppPaused',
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

  it('renders preparing and paused through their real keys (M04 unreachable, never asserted impossible)', () => {
    expect(applicationLocaleKey({ kind: 'preparing' })).toBe('targetAppPreparing')
    for (const code of ['preparation-failed', 'commit-uncertain'] as const) {
      const paused: AgentTeamMemberModelApplicationState = { kind: 'paused', code, detail: 'quota' }
      expect(applicationLocaleKey(paused)).toBe('targetAppPaused')
      expect(paused.detail).toBe('quota')
    }
  })

  it('falls back to idle for a state this build does not know', () => {
    expect(applicationLocaleKey({ kind: 'widened-later' } as never)).toBe('targetAppIdle')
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

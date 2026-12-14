import { describe, expect, it } from 'vitest'
import { MemberRouteAdmissionStop, routePauseCode, derivePausedFact } from '../src/member-route-admission.ts'
import type { MemberRouteAttemptView } from '../src/member-route-admission.ts'

/**
 * The token a stopped admission reports: a closed vocabulary the Client maps to a
 * sentence of its own, so the page never has to print a mechanism phrase and the
 * Client never has to parse one back out of `detail`.
 */
describe('a stopped admission reports one stable token', () => {
  it('maps every pause stage to its own token, and answers the generic one for a stage it does not know', () => {
    expect(routePauseCode('capacity-unknown')).toBe('CAPACITY_UNKNOWN')
    expect(routePauseCode('commit-unknown')).toBe('COMMIT_UNKNOWN')
    expect(routePauseCode('summary-failed')).toBe('SUMMARY_FAILED')
    expect(routePauseCode('normal-capacity')).toBe('NORMAL_CAPACITY')
    expect(routePauseCode('target-changed')).toBe('TARGET_CHANGED')
    expect(routePauseCode('retired')).toBe('MEMBER_RETIRED')
    // A stage this build does not know never turns into a token of its own.
    expect(routePauseCode('something-new')).toBe('ROUTE_ADMISSION_PAUSED')
  })

  it('carries the token instead of the mechanism sentence the page used to show', () => {
    const paused = new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail: 'the capacity is unknown', code: 'CAPACITY_UNKNOWN' })
    expect(paused.message).toBe('CAPACITY_UNKNOWN')
    expect(paused.message).not.toContain('route admission stopped')
    // Without the pause's own code the kind still answers a token, never a sentence.
    expect(new MemberRouteAdmissionStop({ kind: 'migration-unsafe', detail: 'x' }).message).toBe('MIGRATION_UNSAFE')
    expect(new MemberRouteAdmissionStop({ kind: 'member-retired' }).message).toBe('MEMBER_RETIRED')
  })

  it('hands the projection the stage the durable pause record holds, so the row can name the same token', () => {
    const attempts = [{
      attempt: { attemptId: 'attempt:paused' }, status: 'paused', phase: 'first', sessionCutoffSeq: 1, turn: 1, step: 1,
      stage: 'capacity-unknown', detail: 'the frozen route\'s context capacity is unknown', pausedSequence: 7,
    }] as unknown as readonly MemberRouteAttemptView[]
    const fact = derivePausedFact(attempts)
    expect(fact?.stage).toBe('capacity-unknown')
    expect(routePauseCode(fact!.stage!)).toBe('CAPACITY_UNKNOWN')
  })
})

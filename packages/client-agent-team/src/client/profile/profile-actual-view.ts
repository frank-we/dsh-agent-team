/**
 * The bridge from the Host's applied-profile answer to the display rules the Profile surface already selects.
 *
 * It carries facts and nothing else: which field reported which state, which address answered. The words come from
 * `profile-surface.ts` and its landed copy, so this module can never invent a second wording for "pending".
 */
import type { AgentTeamProfileActual, AgentTeamProfileFieldActual } from '@contexera/dsh-agent-team/types'
import type { ProfileAxisState, ProfileSubmissionState } from '../profile-surface.ts'
import type { ProfileOutcome } from './profile-authoring.ts'

/** One field's state as the surface renders it. `detail` is the Host's own text; it is never the reason we show. */
function axisOf(field: AgentTeamProfileFieldActual): ProfileAxisState {
  switch (field.state) {
    case 'applied': return { kind: 'applied' }
    case 'pending': return { kind: 'pending', reason: field.detail ?? '' }
    case 'failed': return { kind: 'failed', code: field.detail ?? '' }
    case 'not-enforced': return { kind: 'not-enforced' }
    case 'unconfigured': return { kind: 'unconfigured' }
    default: return { kind: 'applied' }
  }
}

/** Every field the Host reported, in its own order. An address that reported none renders the "unreported" line. */
export function axesOf(actual: AgentTeamProfileActual): readonly ProfileAxisState[] {
  return actual.fields.map(axisOf)
}

/**
 * A submission's own outcome as the surface renders it. A carrier failure has no submission key on purpose: it is
 * not a save of any kind, and the recovery copy is what tells the Human what to do next.
 */
export function submissionOf(outcome: ProfileOutcome): ProfileSubmissionState | undefined {
  switch (outcome.kind) {
    case 'accepted': return { kind: 'saved' }
    case 'unchanged': return { kind: 'unchanged' }
    case 'conflict': return { kind: 'conflict' }
    case 'rejected': return { kind: 'rejected', code: outcome.reason }
    case 'failed': return undefined
  }
}

/**
 * The bridge from the Host's applied-profile answer to the display rules the Profile surface already selects.
 *
 * It carries facts and nothing else: which field reported which state, which revision the application record names,
 * which address answered. The words come from `profile-surface.ts` and its landed copy, so this module can never
 * invent a second wording for "pending".
 */
import type {
  AgentTeamProfileActual,
  AgentTeamProfileApplicationState,
  AgentTeamProfileFieldActual,
  AgentTeamProfileFieldName,
  AgentTeamProfileRevision,
} from '@contexera/dsh-agent-team/types'
import type {
  ProfileApplicationState,
  ProfileAxis,
  ProfileAxisState,
  ProfileSubmissionState,
  ProfileSurfaceKey,
} from '../profile-surface.ts'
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

/** Each Host field name has its own label; a field the surface cannot name is not silently left unnamed. */
const FIELD_KEYS: Record<AgentTeamProfileFieldName, ProfileSurfaceKey> = {
  model: 'profileFieldModel',
  skills: 'profileFieldSkills',
  tools: 'profileFieldTools',
  preset: 'profileFieldPreset',
  persona: 'profileFieldPersona',
  permissions: 'profileFieldPermissions',
  concurrency: 'profileFieldConcurrency',
  budget: 'profileFieldBudget',
  memoryPolicy: 'profileFieldMemoryPolicy',
  delegation: 'profileFieldDelegation',
}

/** Every field the Host reported, in its own order, named by the copy key its label reads. */
export function axesOf(actual: AgentTeamProfileActual): readonly ProfileAxis[] {
  return actual.fields.map(field => ({ label: FIELD_KEYS[field.field], state: axisOf(field) }))
}

/** A loaded revision's number by id; a surface without that list prints no version rather than guessing one. */
export function versionOfRevision(
  revisions: readonly AgentTeamProfileRevision[],
): (revisionId: string) => number | undefined {
  const byId = new Map(revisions.map(revision => [String(revision.revisionId), revision.version]))
  return revisionId => byId.get(revisionId)
}

/**
 * The record this address applied, as the surface states it. The revision comes from the record itself, never from the
 * desired row: an application that names an older revision is that older revision, whatever the Human selected.
 */
export function applicationOf(actual: AgentTeamProfileActual): ProfileApplicationState {
  const application: AgentTeamProfileApplicationState = actual.application
  return { kind: application.kind, revisionId: application.revisionId }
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

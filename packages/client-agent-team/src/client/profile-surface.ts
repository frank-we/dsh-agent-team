/**
 * Profile surface expression: the one place that turns what the Client knows about a Profile into the copy
 * key it renders.
 *
 * Three rules this module exists to keep, all of them display rules rather than shape rules:
 *
 * - A saved submission and an applied configuration are different facts. Nothing here can render a save as
 *   an application, and a pending application never borrows the applied key.
 * - An address may only report itself. The caller passes the address it is rendering and the address the
 *   facts describe; when they differ the answer is "other address", never a green borrowed from elsewhere.
 * - `not-enforced` and `unconfigured` are answers of their own. They are never collapsed into "applied",
 *   because a field nobody enforced reading as effective is the exact failure this surface exists to prevent.
 *
 * The facts are the Client's own view model. They are not the Host's request or result types, which stay in
 * the generated Remote declaration.
 */

/** Copy keys this module can select; all of them are landed in both locales. */
export type ProfileSurfaceKey =
  | 'profileSavedNotApplied'
  | 'profileUnchanged'
  | 'profileConflict'
  | 'profileRejected'
  | 'profileAxisApplied'
  | 'profileAxisPending'
  | 'profileAxisNotEnforced'
  | 'profileAxisUnconfigured'
  | 'profileAxisFailed'
  | 'profileAxisUnreported'
  | 'profileThisAddress'
  | 'profileOtherAddress'

/** What one axis of an execution address reports. `unreported` is absence of an answer, not an answer. */
export type ProfileAxisState =
  | { readonly kind: 'applied' }
  | { readonly kind: 'pending'; readonly reason: string }
  | { readonly kind: 'not-enforced' }
  | { readonly kind: 'unconfigured' }
  | { readonly kind: 'failed'; readonly code: string }

/** A submission's own outcome, before any application question is asked. */
export type ProfileSubmissionState =
  | { readonly kind: 'saved' }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'rejected'; readonly code: string }

const AXIS_KEYS: Record<ProfileAxisState['kind'], ProfileSurfaceKey> = {
  applied: 'profileAxisApplied',
  pending: 'profileAxisPending',
  'not-enforced': 'profileAxisNotEnforced',
  unconfigured: 'profileAxisUnconfigured',
  failed: 'profileAxisFailed',
}

/** An axis the Host did not answer for renders its own "unreported" key rather than a defaulted one. */
export function axisKey(state: ProfileAxisState | undefined): ProfileSurfaceKey {
  return state === undefined ? 'profileAxisUnreported' : AXIS_KEYS[state.kind]
}

/** A save is never an application: the accepted branch has its own key and says so. */
export function submissionKey(state: ProfileSubmissionState): ProfileSurfaceKey {
  switch (state.kind) {
    case 'saved': return 'profileSavedNotApplied'
    case 'unchanged': return 'profileUnchanged'
    case 'conflict': return 'profileConflict'
    case 'rejected': return 'profileRejected'
    default: return 'profileRejected'
  }
}

/**
 * Which address a surface is allowed to describe. Facts about another Workspace's execution address are
 * never rendered as this one's: the green on a different address is exactly what must not travel.
 */
export function addressKey(renderedWorkspaceId: string, describedWorkspaceId: string): ProfileSurfaceKey {
  return renderedWorkspaceId === describedWorkspaceId ? 'profileThisAddress' : 'profileOtherAddress'
}

/**
 * Whether an address may show an applied banner: only when it is the rendered address and every reported axis
 * is applied. An address that reported no axis at all has not been applied — `every` on an empty list would
 * answer yes, which is the vacuous truth this line exists to refuse.
 */
export function mayShowApplied(renderedWorkspaceId: string, describedWorkspaceId: string, axes: readonly ProfileAxisState[]): boolean {
  if (addressKey(renderedWorkspaceId, describedWorkspaceId) !== 'profileThisAddress') return false
  if (axes.length === 0) return false
  return axes.every(axis => axis.kind === 'applied')
}

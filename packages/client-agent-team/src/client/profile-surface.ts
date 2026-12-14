/**
 * Profile surface expression: the one place that turns what the Client knows about a Profile into the copy
 * key it renders.
 *
 * Four rules this module exists to keep, all of them display rules rather than shape rules:
 *
 * - A saved submission and an applied configuration are different facts. Nothing here can render a save as
 *   an application, and a pending application never borrows the applied key.
 * - An address may only report itself. The caller passes the address it is rendering and the address the
 *   facts describe; when they differ the answer is "other address", never a green borrowed from elsewhere.
 * - `not-enforced` and `unconfigured` are answers of their own. They are never collapsed into "applied",
 *   because a field nobody enforced reading as effective is the exact failure this surface exists to prevent.
 * - The Host's application record decides what was applied. Its revision is never filled in from the desired
 *   row, and the field list never adds up to a claim about the whole Profile.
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
  | 'profileTargetApplied'
  | 'profileTargetCompare'
  | 'profileActualNoRecord'
  | 'profilePersonaNotApplied'
  | 'profileTargetIncomplete'
  | 'profileIncompleteNeutral'
  | 'profileActualApplied'
  | 'profileActualPending'
  | 'profileActualFailed'
  | 'profileFieldModel'
  | 'profileFieldSkills'
  | 'profileFieldTools'
  | 'profileFieldPreset'
  | 'profileFieldPersona'
  | 'profileFieldPermissions'
  | 'profileFieldConcurrency'
  | 'profileFieldBudget'
  | 'profileFieldMemoryPolicy'
  | 'profileFieldDelegation'
  | 'profileOverviewPartial'
  | 'profileOverviewPartialNeutral'

/** What one axis of an execution address reports. `unreported` is absence of an answer, not an answer. */
export type ProfileAxisState =
  | { readonly kind: 'applied' }
  | { readonly kind: 'pending'; readonly reason: string }
  | { readonly kind: 'not-enforced' }
  | { readonly kind: 'unconfigured' }
  | { readonly kind: 'failed'; readonly code: string }

/** One field the Host reported, named so its line can say which field it is about. */
export interface ProfileAxis {
  readonly label: ProfileSurfaceKey
  readonly state: ProfileAxisState
}

/**
 * The record this address applied, with the revision it names. Only the revision is carried: the failure code and
 * the Host's detail text are not what this surface displays.
 */
export type ProfileApplicationState =
  | { readonly kind: 'applied'; readonly revisionId: string }
  | { readonly kind: 'pending'; readonly revisionId: string }
  | { readonly kind: 'failed'; readonly revisionId: string }

/** A submission's own outcome, before any application question is asked. */
export type ProfileSubmissionState =
  | { readonly kind: 'saved' }
  | { readonly kind: 'unchanged' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'rejected'; readonly code: string }

/** The desired revision this address is being asked to reach; a `legacy-synthesis` one is not a saved target. */
export interface ProfileTargetState {
  readonly revisionId: string
  readonly source: 'durable' | 'legacy-synthesis'
}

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

/** The version line's label. A failed or pending record is not "applied", so each kind names its own line. */
export function applicationKey(application: ProfileApplicationState): ProfileSurfaceKey {
  switch (application.kind) {
    case 'applied': return 'profileActualApplied'
    case 'pending': return 'profileActualPending'
    case 'failed': return 'profileActualFailed'
  }
}

/**
 * What the address's own application record says about the target the Human picked. Success needs that record to be
 * `applied` at the target revision itself: an older applied revision is not this target, and no sum of field states
 * can stand in for the record. A failed record, or a pending one that already reported fields, is incomplete; a
 * pending record with no reported field is not, and the axis list says "unreported" instead.
 *
 * A `legacy-synthesis` target never borrows the saved sentence — that reading saved nothing — so its incomplete state
 * is stated neutrally.
 */
export function applicationSummary(
  target: ProfileTargetState,
  application: ProfileApplicationState,
  reportedFields: number,
): ProfileSurfaceKey | undefined {
  if (application.kind === 'applied' && application.revisionId === target.revisionId) return 'profileTargetApplied'
  if (application.kind === 'failed' || (application.kind === 'pending' && reportedFields > 0)) {
    return target.source === 'durable' ? 'profileTargetIncomplete' : 'profileIncompleteNeutral'
  }
  return undefined
}

export function recordNote(application: ProfileApplicationState, reportedFields: number): ProfileSurfaceKey | undefined {
  return application.kind === 'pending' && reportedFields === 0 ? 'profileActualNoRecord' : undefined
}

export function targetCompareKey(
  target: ProfileTargetState,
  application: ProfileApplicationState,
  targetVersion: number | undefined,
  actualVersion: number | undefined,
): ProfileSurfaceKey | undefined {
  if (application.kind === 'applied' && application.revisionId === target.revisionId) return undefined
  // A pending record may already name the target revision: that is not the target in effect, and two equal numbers
  // would read as a comparison that changed nothing.
  if (application.revisionId === target.revisionId) return undefined
  return targetVersion === undefined || actualVersion === undefined ? undefined : 'profileTargetCompare'
}

export function personaNoteKey(axes: readonly ProfileAxis[]): ProfileSurfaceKey | undefined {
  return axes.some(axis => axis.label === 'profileFieldPersona' && axis.state.kind === 'not-enforced')
    ? 'profilePersonaNotApplied'
    : undefined
}

/**
 * Which address a surface is allowed to describe. Facts about another Workspace's execution address are
 * never rendered as this one's: the green on a different address is exactly what must not travel.
 */
export function addressKey(renderedWorkspaceId: string, describedWorkspaceId: string): ProfileSurfaceKey {
  return renderedWorkspaceId === describedWorkspaceId ? 'profileThisAddress' : 'profileOtherAddress'
}

/** The address one overview row answers for; the Workspace id itself is the label the Human reads. */
export interface ProfileOverviewAddress {
  readonly memberId: string
  readonly workspaceId: string
}

/**
 * One participating address in the overview: either the record the Host reported there, or the read that did not
 * answer. A read failure is its own row fact — it is never filled in as a pending or failed application.
 */
export type ProfileOverviewRecord =
  | {
    readonly kind: 'record'
    readonly key: ProfileOverviewAddress
    readonly application: ProfileApplicationState
    readonly axes: readonly ProfileAxis[]
  }
  | {
    readonly kind: 'read-failure'
    readonly key: ProfileOverviewAddress
    readonly detail: string
  }

/**
 * Whether this record is a known miss of the target the Human picked: applied somewhere older than the target, a
 * failed application, or a pending one that already reported fields. A pending record with no reported field has
 * nothing to report yet, and a read that failed proves nothing, so neither counts.
 */
export function recordMissesTarget(
  target: ProfileTargetState,
  application: ProfileApplicationState,
  reportedFields: number,
): boolean {
  switch (application.kind) {
    case 'applied': return application.revisionId !== target.revisionId
    case 'failed': return true
    case 'pending': return reportedFields > 0
  }
}

/**
 * The sentence the overview may state about the whole participating set. Only a known miss earns it: a set of rows
 * that are all applied at the target says nothing here (the per-address records speak for themselves), and rows that
 * could not be read leave the question open rather than answered either way. Nothing in this surface can say the
 * whole Profile is applied at every address, because no read here proves that.
 */
export function overviewSummary(
  target: ProfileTargetState,
  records: readonly ProfileOverviewRecord[],
): ProfileSurfaceKey | undefined {
  const missed = records.some(record =>
    record.kind === 'record' && recordMissesTarget(target, record.application, record.axes.length))
  if (!missed) return undefined
  return target.source === 'durable' ? 'profileOverviewPartial' : 'profileOverviewPartialNeutral'
}

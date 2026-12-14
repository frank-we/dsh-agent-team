/**
 * #435 slice 1 — the read-only route-pause stage projection.
 *
 * The Client cannot branch on the durable pause stage while the Remote contract
 * exposes only `code`/`detail`/`effectState`: `detail` is the Host's English
 * diagnostic and parsing it is forbidden, and `code` folds every route pause into
 * `preparation-failed`. This spec pins the projection that closes that gap:
 * `application.paused.stage` carries the ledger's closed stage set, and a pause
 * whose stage the fold cannot supply reads as the `ROUTE_ADMISSION_PAUSED`
 * fallback — a value, never an inference.
 *
 * These cells are structural, exactly like `execution-models-ownership`: the fold
 * views and a stub admission are supplied directly, so each cell reads one
 * derivation with no live gate, no ledger and no Agent lifecycle. The real gate's
 * journeys live in the route regression spec.
 */
import { expect, it } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { ExecutionModels } from '../src/execution-models.ts'
import type { MemberRouteAdmissionState, MemberRouteAttemptView } from '../src/member-route-admission.ts'
import type { AgentTeamMemberId, AgentTeamModelSelection, AgentTeamTargetVersion } from '../src/types.ts'
import type { WorkspaceExecutionKey } from '../src/workspace-execution-owners.ts'

const MEMBER = 'member:4375' as AgentTeamMemberId
const WORKSPACE = 'workspace:435' as WorkspaceExecutionKey['workspaceId']
const SESSION = 'session:435' as SessionId
/** The address the stub Agent owns; the Agent itself is only an identity token here. */
const AGENT = { id: 'stage-projection-agent' } as unknown as Agent
const KEY: WorkspaceExecutionKey = { memberId: MEMBER, workspaceId: WORKSPACE }
const ROUTE: AgentTeamModelSelection = { provider: 'mock', model: 'pinned' }

const attemptView = (overrides: Partial<MemberRouteAttemptView> = {}): MemberRouteAttemptView => ({
  attempt: {
    attemptId: 'attempt:435', sessionId: SESSION, targetVersion: 1, route: ROUTE, intent: ROUTE,
  },
  status: 'paused', phase: 'first', sessionCutoffSeq: 10, turn: 1, step: 1,
  detail: "the route admission 'attempt:435' was prepared and never closed, so the Session stays stopped for explicit recovery",
  stage: 'commit-unknown',
  dispatched: undefined,
  ...overrides,
})

/** A stub admission whose pause answers exactly what this cell hands it. */
const admissionWithPause = (paused: MemberRouteAdmissionState['paused']): MemberRouteAdmissionState => ({
  preparing: () => false,
  paused,
  lastActual: () => null,
  appliedVersion: () => undefined,
  reconcile: async () => {},
  refreshPause: async () => {},
}) as MemberRouteAdmissionState

const project = (
  admission: MemberRouteAdmissionState | undefined,
  attempts: readonly MemberRouteAttemptView[],
  currentSessionId: SessionId | undefined = undefined,
) => {
  const models = new ExecutionModels()
  // No install is the cold reader: no live gate, so the pause is re-derived from the fold.
  if (admission !== undefined) models.install(KEY, AGENT, { admission })
  const application = models.project(KEY, {
    target: ROUTE, targetVersion: 1 as AgentTeamTargetVersion, targetAcceptedSequence: undefined,
    actualAgent: AGENT, currentSessionId, attempts,
  }).application
  models.disposeAll()
  return application
}

it('projects the durable stage a live pause carries', () => {
  // The venue's own shape: the ledger held `commit-unknown`, and the Client has no other way to learn it.
  const application = project(admissionWithPause(() => ({ detail: 'prepared and never closed', stage: 'commit-unknown', effectState: 'unknown' })), [])
  expect(application).toMatchObject({ kind: 'paused', stage: 'commit-unknown' })
})

it('projects each capacity stage the fold can hold', () => {
  // The three stages the closure table gives a real recovery entry: each must reach the Client under its own name.
  for (const stage of ['capacity-unknown', 'summary-failed', 'normal-capacity'] as const) {
    expect.soft(project(admissionWithPause(() => ({ detail: 'x', stage, effectState: 'unverified' })), []), stage)
      .toMatchObject({ kind: 'paused', stage })
  }
})

it('reports the fallback when the live pause carries no stage', () => {
  // A latched Session pause has no durable record; the fallback says so instead of guessing.
  const application = project(admissionWithPause(() => ({ detail: 'latched', effectState: 'unknown' })), [])
  expect(application).toMatchObject({ kind: 'paused', stage: 'ROUTE_ADMISSION_PAUSED' })
})

it('reports the fallback when the fold holds a stage outside the closed set', () => {
  // The fold's stage is a raw string: a value the closed set does not name is unreadable, not a stage to pass on.
  const application = project(admissionWithPause(() => ({ detail: 'x', stage: 'not-a-stage', effectState: 'unverified' })), [])
  expect(application).toMatchObject({ kind: 'paused', stage: 'ROUTE_ADMISSION_PAUSED' })
})

it('projects the stage a cold reader derives from the fold', () => {
  // No live gate: the projection re-derives the pause from the ledger's own views.
  const application = project(undefined, [attemptView({ stage: 'summary-failed' })])
  expect(application).toMatchObject({ kind: 'paused', code: 'preparation-failed', stage: 'summary-failed', effectState: 'unverified' })
})

it('reports the fallback for an unresolved migration, which holds no pause record', () => {
  // A prepared-but-never-closed attempt on this Session: the commit outcome is unproven, and no stage was recorded for it.
  const application = project(admissionWithPause(() => undefined), [
    attemptView({ status: 'prepared', phase: 'migration', detail: undefined, stage: undefined }),
  ], SESSION)
  expect(application).toMatchObject({ kind: 'paused', code: 'commit-uncertain', stage: 'ROUTE_ADMISSION_PAUSED' })
})

it('leaves every application state that is not a pause without a stage', () => {
  // The projection speaks only on pauses: an unrelated state may not gain a stage-looking field.
  expect(project(admissionWithPause(() => undefined), [])).toMatchObject({ kind: 'pending' })
  const applied = project({
    preparing: () => false,
    paused: () => undefined,
    lastActual: () => ROUTE,
    appliedVersion: () => 1,
    reconcile: async () => {},
    refreshPause: async () => {},
  } as MemberRouteAdmissionState, [])
  expect(applied).toMatchObject({ kind: 'applied' })
})
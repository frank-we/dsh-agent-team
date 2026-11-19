/**
 * In-flight Member departures (archive, or withdraw from one Workspace) outlive the row that started them.
 *
 * The archive dialog lives inside one Agent row, and the panel keyed by Workspace id remounts on every Workspace
 * switch. A request still in flight when that happens has no owner left: nothing under the Client bounds these two
 * Remotes (neither declares a cancellation `signal`, and the transport settles only on a response, a socket failure,
 * or a mount abort), so a fresh row would answer a second confirm with a second request for the same Member. Nothing
 * here cancels or rolls back — the original call keeps settling; this only keeps *one* call per departure alive and
 * hands its outcome to whoever is looking at the row now.
 *
 * The coordinator belongs to the Client instance (one per `ctx`), never to a row and never to module state: a
 * reload must not inherit a request identity from an earlier page. It owns **only unsettled flights**: once a call
 * settles, the identity belongs to the confirmation window that made it, so a later confirmation is a new intent
 * rather than a replay of an older one.
 */
import type {
  AgentTeamArchiveMemberRequest,
  AgentTeamLeaveWorkspaceRequest,
  AgentTeamRequestId,
} from '@contexera/dsh-agent-team/types'

/** The request shape both departure Remotes share: an idempotency key and the Member it acts on. */
type DepartureRequest = AgentTeamArchiveMemberRequest | AgentTeamLeaveWorkspaceRequest

/** One departure that has not settled yet, with the identity it was submitted under. */
export interface DepartureFlight {
  readonly requestId: AgentTeamRequestId
  readonly startedAt: number
  readonly promise: Promise<unknown>
}

/** One Client instance's departures, keyed so two Members — or one Member in two Workspaces — never share a slot. */export interface DepartureCoordinator {
  /**
   * Join the flight already running under `key`, or start one.
   * @param key - departure identity: the kind plus the Member (and Workspace, for a withdraw).
   * @param requestId - the caller's idempotency key, used only when no flight or retry key is already held.
   * @param start - issues the Remote call for the given request id.
   * @returns the promise of the one call now responsible for this departure.
   */
  depart<Res>(key: string, requestId: AgentTeamRequestId, start: (requestId: AgentTeamRequestId) => Promise<Res>): Promise<Res>
  /** The unsettled flight under `key`, for a row that mounts after the one which submitted it. */
  flight(key: string): DepartureFlight | undefined
}

const COORDINATORS = new WeakMap<object, DepartureCoordinator>()
const WRAPPER_COORDINATORS = new WeakMap<object, DepartureCoordinator>()

/**
 * The Client instance's coordinator. Both seats build their own props object, so memoising by `ctx` keeps one
 * coordinator across them instead of one per props build.
 * @param owner - the Client context that outlives every row, dialog, and panel remount.
 * @returns the coordinator for that instance.
 */
export function departureCoordinator(owner: object): DepartureCoordinator {
  const known = COORDINATORS.get(owner)
  if (known !== undefined) return known
  const coordinator = createDepartureCoordinator()
  COORDINATORS.set(owner, coordinator)
  return coordinator
}

/** @returns a coordinator holding only this instance's unsettled flights. */
function createDepartureCoordinator(): DepartureCoordinator {
  const flights = new Map<string, DepartureFlight>()
  return {
    depart<Res>(key: string, requestId: AgentTeamRequestId, start: (requestId: AgentTeamRequestId) => Promise<Res>): Promise<Res> {
      const running = flights.get(key)
      if (running !== undefined) return running.promise as Promise<Res>
      // A synchronous throw leaves the same evidence an async rejection would: one settled flight, no orphan lock.
      let promise: Promise<Res>
      try {
        promise = start(requestId)
      } catch (error) {
        promise = Promise.reject(error)
      }
      const flight: DepartureFlight = { requestId, startedAt: Date.now(), promise }
      flights.set(key, flight)
      // Only this exact flight is removed, so a successor started from its own settlement survives.
      const settle = (): void => { if (flights.get(key) === flight) flights.delete(key) }
      void promise.then(settle, settle)
      return promise
    },
    flight(key) {
      return flights.get(key)
    },
  }
}

/**
 * Wrap a departure Remote so every caller for the same Member shares the one call in flight.
 *
 * A request that arrives while a flight is running joins it and its own `requestId` is ignored for that duration; a
 * request that arrives with no flight starts a new call under **its own** identity. The wrapped function is
 * registered so a row can recover the coordinator without a new prop.
 * @param owner - the Client context owning the coordinator.
 * @param call - the Remote call to wrap.
 * @param keyOf - the departure identity of one request.
 * @returns the wrapped call, with the same signature.
 */
export function withDepartures<Req extends DepartureRequest, Res extends { readonly ok: boolean }>(
  owner: object,
  call: (request: Req) => Promise<Res>,
  keyOf: (request: Req) => string,
): (request: Req) => Promise<Res> {
  const coordinator = departureCoordinator(owner)
  const wrapped = (request: Req): Promise<Res> =>
    coordinator.depart(keyOf(request), request.requestId, requestId => call({ ...request, requestId }))
  WRAPPER_COORDINATORS.set(wrapped, coordinator)
  return wrapped
}

/**
 * The coordinator behind a wrapped departure call.
 * @param call - one of the props the panel received.
 * @returns its coordinator, or `undefined` for a call this module did not wrap.
 */
export function departuresOf(call: (request: never) => Promise<unknown>): DepartureCoordinator | undefined {
  return WRAPPER_COORDINATORS.get(call)
}

/** @param request - an archive request. @returns the identity of that Member's global departure. */
export const archiveKey = (request: { readonly memberId: string }): string => `archive:${request.memberId}`

/** @param request - a withdraw request. @returns the identity of that Member's departure from one Workspace. */
export const withdrawKey = (request: { readonly workspaceId: string; readonly memberId: string }): string =>
  `withdraw:${request.workspaceId}:${request.memberId}`
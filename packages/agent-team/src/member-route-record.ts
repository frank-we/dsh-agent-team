/**
 * Durable facts for one Member's route-migration safety state: the session log
 * as the store. The admission gate records its committed migrations and its
 * pauses as log-only session events (the `sandbox/mode` precedent: durable and
 * replayable, never in the model transcript), and every activation derives the
 * gate's initial state by folding those events — a restart or generation swap
 * re-derives instead of resuming on memory, and a crash between steps reads as
 * the conservative state the log supports.
 *
 * The three-way association lives in two durable places that cannot drift: the
 * accepted target receipt and version in the Team ledger, the migration's
 * compaction and its commit in the session's own `compaction/*` and
 * `agent-team/route-migration` events, and the ordinary actual route in the
 * session's `request/header` events. No in-memory flag participates.
 *
 * @module @contexera/dsh-agent-team/member-route-record
 */

import type { Session } from '@deepseek-ai/dsh-session'
import type { AgentTeamModelSelection } from './types.ts'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * A route migration's summary compaction committed durably for the named
     * accepted target version: the summary ran `fromRoute` → `toRoute` and the
     * session log (compaction/end included) reached durable storage after this
     * event was appended. Log-only, replayable, never a surface event.
     */
    'agent-team/route-migration': {
      readonly targetVersion: number
      readonly fromRoute: AgentTeamModelSelection
      readonly toRoute: AgentTeamModelSelection
      readonly compactionId: string
    }
    /**
     * The Member's new normal paused for explicit recovery with its
     * diagnostic. Log-only; the LAST pause event wins, and no M05 path appends
     * a resume — explicit recovery is M06's surface.
     */
    'agent-team/route-pause': {
      readonly detail: string
    }
  }
}

/** The durable facts one committed migration associates. */
export interface RouteMigrationCommitFacts {
  readonly targetVersion: number
  readonly fromRoute: AgentTeamModelSelection
  readonly toRoute: AgentTeamModelSelection
  readonly compactionId: string
}

/** Record one committed migration on the session it belongs to. */
export function recordRouteMigrationCommit(session: Session, facts: RouteMigrationCommitFacts): void {
  session.append('agent-team/route-migration', facts)
}

/**
 * The accepted target version whose migration committed durably, derived from
 * the session log: the last recorded commit wins, and a session with none has
 * committed nothing. Cold replay re-derives the same answer.
 */
export function durableRouteMigrationVersion(session: Session): number | undefined {
  const events = session.ownEvents().toReversed()
  const commit = events.find(event => event.type === 'agent-team/route-migration')
  if (commit === undefined) return undefined
  return (commit.data as { readonly targetVersion: number }).targetVersion
}

/** Record the paused state on the member's session; the fold reads the last one. */
export function recordRoutePause(session: Session, detail: string): void {
  session.append('agent-team/route-pause', { detail })
}

/**
 * The pause diagnostic the session's log supports, or `undefined` when the
 * session is not durably paused: the last pause event wins, and nothing in M05
 * clears one — explicit recovery is a later package's surface.
 */
export function durableRoutePauseDetail(session: Session): string | undefined {
  const events = session.ownEvents().toReversed()
  const pause = events.find(event => event.type === 'agent-team/route-pause')
  if (pause === undefined) return undefined
  return (pause.data as { readonly detail: string }).detail
}

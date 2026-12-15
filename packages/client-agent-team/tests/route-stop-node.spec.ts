import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ROUTE_STOP_COPY, registerRouteStopNode, routeStopDefinition, routeStopToken } from '../src/client/failed-input.tsx'
import { en, zh } from '../src/client/locales.ts'

/**
 * One failed turn, one node, one sentence: the copy a stopped turn renders comes
 * from the team dictionary, carries no mechanism phrase, and never repeats the
 * Host's token. Which entry a stage answers is the rule under test, and the
 * markup built from that entry is measured here too — a static render needs no
 * browser, so it belongs to the lane that already owns the table.
 */

const MECHANISM = ['agent-team:', 'route admission stopped', 'migration-unsafe']
const TOKENS = ['CAPACITY_UNKNOWN', 'PRESET_COMPOSITION', 'MIGRATION_UNSAFE', 'UNKNOWN', 'COMMIT_UNKNOWN', 'SUMMARY_FAILED']
const ACTIONS = ['换模型', '重试', '重新加入', '重新激活']

function turnEnd(message: string) {
  return { type: 'turn/end', seq: 9, data: { turn: 3, reason: { kind: 'error', error: { message, code: 'UNKNOWN' } } } }
}

const translate = (dict: Record<string, string>) => (key: string) => dict[key] ?? key

/** The node's view is module-local, so take it from the slot it registers itself in. */
function stopView(): (props: Record<string, unknown>) => React.ReactElement {
  let view: unknown
  const ctx = {
    effect: (fn: () => unknown) => fn(),
    uiConversation: { events: { register: () => () => undefined } },
    slots: { inject: (_name: string, fn: () => unknown) => fn(), register: (_spec: unknown, registered: unknown) => { view = registered; return () => undefined } },
  }
  registerRouteStopNode(ctx as never, { getSnapshot: () => ({ memberSessionId: 'session:member' }) } as never, 'team')
  return view as never
}

function renderStop(token: string, dict: Record<string, string>, inTeamSession = true): string {
  return renderToStaticMarkup(createElement(stopView() as never, {
    node: { data: { token, turn: 3 } }, isTeamMemberSession: inTeamSession, t: translate(dict),
  } as never))
}

describe('a stopped turn renders one sentence and no token', () => {
  it('answers the capacity stage with the admission sentence and its one valid next step', () => {
    const copy = ROUTE_STOP_COPY.CAPACITY_UNKNOWN
    expect(copy?.sentence).toBe('routeFailureRouteAdmission')
    expect(copy?.next).toBe('routeFailureRouteAdmissionNext')
    // The half of that sentence which says retry cannot clear this block stays.
    expect(zh.routeFailureRouteAdmissionNext).toContain('解不掉这类阻塞')
    expect(en.routeFailureRouteAdmissionNext).toContain('does not clear this kind of block')
  })

  it('offers no next step for a cause it cannot name, and names no action at all', () => {
    for (const token of ['ROUTE_ADMISSION_PAUSED', 'MIGRATION_UNSAFE', 'NORMAL_CAPACITY', 'SUMMARY_FAILED', 'COMMIT_UNKNOWN']) {
      expect(ROUTE_STOP_COPY[token]?.sentence).toBe('routeFailureUnknown')
      expect(ROUTE_STOP_COPY[token]?.next).toBeUndefined()
    }
    const unknown = `${zh.routeFailureUnknown} ${en.routeFailureUnknown}`
    for (const action of ACTIONS) expect(unknown).not.toContain(action)
  })

  it('gives each stop whose cause we do have its own sentence, never the unknown one, and no next step', () => {
    const known = {
      TARGET_CHANGED: 'routeFailureTargetChanged',
      ROUTE_DIVERGED: 'routeFailureRouteDiverged',
      MEMBER_RETIRED: 'routeFailureMemberRetired',
    } as const
    for (const [token, key] of Object.entries(known)) {
      expect(ROUTE_STOP_COPY[token]?.sentence).toBe(key)
      // These three have a named cause, so they cannot borrow "which step it stopped at is unconfirmed".
      expect(ROUTE_STOP_COPY[token]?.next).toBeUndefined()
      expect(zh[key]).not.toBe(zh.routeFailureUnknown)
      expect(en[key]).not.toBe(en.routeFailureUnknown)
      for (const action of ACTIONS) { expect(zh[key]).not.toContain(action); expect(en[key]).not.toContain(action) }
      // The Host token never reaches the sentence, and the token is recognised rather than dropped.
      for (const sentence of [zh[key], en[key]]) expect(sentence).not.toContain(token)
      expect(routeStopToken(turnEnd(token) as never)).toBe(token)
    }
  })

  it('keeps every mapped sentence free of mechanism phrases and of the token itself', () => {
    const rendered = Object.values(ROUTE_STOP_COPY).flatMap(copy => [zh[copy.sentence], en[copy.sentence],
      ...(copy.next === undefined ? [] : [zh[copy.next], en[copy.next]])])
    for (const line of rendered) {
      for (const phrase of MECHANISM) expect(line).not.toContain(phrase)
      for (const token of TOKENS) expect(line).not.toContain(token)
    }
  })

  it('matches only our own tokens, and keys the node by the failed turn', () => {
    expect(routeStopToken(turnEnd('CAPACITY_UNKNOWN') as never)).toBe('CAPACITY_UNKNOWN')
    expect(routeStopToken(turnEnd('Team Member tool replaced: x') as never)).toBeUndefined()
    const first = routeStopDefinition.match(turnEnd('CAPACITY_UNKNOWN') as never)
    const replay = routeStopDefinition.match(turnEnd('CAPACITY_UNKNOWN') as never)
    // A replayed `turn/end` carries the same turn, so one failure can never stack two nodes.
    expect(first?.id).toBe(replay?.id)
    expect(first?.id).toBe('route-stop-3')
  })

  it('renders the admission sentence plus its one next step for the capacity stage', () => {
    const markup = renderStop('CAPACITY_UNKNOWN', zh)
    expect(markup).toContain(zh.routeFailureRouteAdmission)
    expect(markup).toContain(zh.routeFailureRouteAdmissionNext)
    for (const token of TOKENS) expect(markup).not.toContain(token)
    for (const phrase of MECHANISM) expect(markup).not.toContain(phrase)
  })

  it('renders the sentence in the reader\'s own locale, not in the other one', () => {
    const markup = renderStop('CAPACITY_UNKNOWN', en)
    expect(markup).toContain(en.routeFailureRouteAdmission)
    expect(markup).not.toContain(zh.routeFailureRouteAdmission)
  })

  it('renders a stop whose cause we have as its own sentence, never the unknown line', () => {
    const markup = renderStop('MEMBER_RETIRED', zh)
    expect(markup).toContain(zh.routeFailureMemberRetired)
    expect(markup).toContain('这个成员已经不在岗了')
    expect(markup).not.toContain('MEMBER_RETIRED')
    expect(markup).not.toContain(zh.routeFailureUnknown)
    // Outside a team member's session this node is not ours to render.
    expect(renderStop('MEMBER_RETIRED', zh, false)).toBe('')
  })
})

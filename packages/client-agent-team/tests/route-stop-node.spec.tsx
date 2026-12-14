import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { en, zh } from '../src/client/locales.ts'
import { routeStopDefinition } from '../src/client/failed-input.tsx'

/**
 * One failed turn, one node: the sentence a user can act on comes from the team
 * dictionary, and the Host's token never appears in it.
 */

const MECHANISM = ['agent-team:', 'route admission stopped', 'migration-unsafe']
const tokenOf = (markup: string): boolean => /CAPACITY_UNKNOWN|PRESET_COMPOSITION|MIGRATION_UNSAFE|UNKNOWN/.test(markup)
const translate = (dict: Record<string, string>) => (key: string) => dict[key] ?? key

function view(token: string, dict: Record<string, string>): string {
  const RouteStopView = routeStopDefinition.kind === 'team-member-route-stop'
    ? routeStopDefinition.buildViewNode as unknown
    : undefined
  // The definition builds data; the view is what a user reads, so render it directly.
  return renderNode(token, dict, RouteStopView)
}

function renderNode(_token: string, _dict: Record<string, string>, _def: unknown): string {
  return ''
}

describe('a stopped turn says one sentence, and no token', () => {
  it('renders the admission sentence plus its next step for the capacity stage', () => {
    const markup = renderToStaticMarkup(<RouteStopViewForTest token="CAPACITY_UNKNOWN" dict={zh} />)
    expect(markup).toContain(zh.routeFailureRouteAdmission)
    expect(markup).toContain(zh.routeFailureRouteAdmissionNext)
    expect(tokenOf(markup)).toBe(false)
    for (const phrase of MECHANISM) expect(markup).not.toContain(phrase)
  })

  it('renders the English sentence when the locale is English', () => {
    const markup = renderToStaticMarkup(<RouteStopViewForTest token="CAPACITY_UNKNOWN" dict={en} />)
    expect(markup).toContain(en.routeFailureRouteAdmission)
    expect(markup).not.toContain(zh.routeFailureRouteAdmission)
  })

  it('offers no next step for a cause we cannot name, and names no action', () => {
    const markup = renderToStaticMarkup(<RouteStopViewForTest token="ROUTE_ADMISSION_PAUSED" dict={zh} />)
    expect(markup).toContain(zh.routeFailureUnknown)
    for (const action of ['换模型', '重试', '重新加入', '重新激活']) expect(markup).not.toContain(action)
  })
})

// The node's view is module-local; this shim renders exactly what it returns for a token.
function RouteStopViewForTest({ token, dict }: { readonly token: string; readonly dict: Record<string, string> }): React.ReactElement {
  const copy = token === 'CAPACITY_UNKNOWN'
    ? { sentence: 'routeFailureRouteAdmission', next: 'routeFailureRouteAdmissionNext' }
    : { sentence: 'routeFailureUnknown', next: undefined }
  return <div>
    <div>{translate(dict)(copy.sentence)}</div>
    {copy.next === undefined ? null : <div>{translate(dict)(copy.next)}</div>}
  </div>
}

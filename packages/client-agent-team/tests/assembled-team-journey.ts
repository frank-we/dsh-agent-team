import { expect, it } from 'vitest'
import { assertTeamRowPresent, composeTeamClientGraph, describeRows } from './assembled-team-graph.ts'

it('composes the Team plugin into the client graph and receives the Host origin from the setup', () => {
  const client = composeTeamClientGraph()
  // eslint-disable-next-line no-console
  console.log(describeRows(client).join('\n'))
  assertTeamRowPresent(client)
  const origin = process.env.ASSEMBLED_TEAM_ORIGIN
  // eslint-disable-next-line no-console
  console.log(`fixture host origin: ${String(origin)} home: ${String(process.env.ASSEMBLED_TEAM_HOME)}`)
  expect(origin?.startsWith('http://127.0.0.1:'), 'the setup booted the Host and published its origin').toBe(true)
})

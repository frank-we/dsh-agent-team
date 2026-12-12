import { afterAll, expect, it } from 'vitest'
import { assertTeamRowPresent, composeTeamClientGraph, describeRows } from './assembled-team-graph.ts'
import { startFixtureHost, type FixtureHost } from './assembled-team-host.ts'

let host: FixtureHost | undefined
afterAll(async () => { await host?.close() })

it('boots the shipped web profile in-process and composes the Team plugin into the client graph', async () => {
  const client = composeTeamClientGraph()
  // eslint-disable-next-line no-console
  console.log(describeRows(client).join('\n'))
  assertTeamRowPresent(client)
  host = await startFixtureHost()
  // eslint-disable-next-line no-console
  console.log(`REFUSED/OK host origin: ${host.origin}`)
  expect(host.origin.startsWith('http://127.0.0.1:'), 'the Host bound a loopback origin').toBe(true)
})

import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SqliteStorageBackend } from '../lib/vendor/storage-sqlite/index.js'
import { AgentTeamLedger } from '../lib/ledger.js'
import { agentTeamDomainSpec } from '../lib/spec.js'

const [sessionRoot, rawSessionId, sqlitePath, imageId] = process.argv.slice(2)
const ctx = new Context()
let handle
let facility
try {
  await ctx.plugin(Storage)
  ctx.storage.backend.register('sqlite', new SqliteStorageBackend({ path: sqlitePath, journalMode: 'wal' }))
  facility = new DomainFacility(ctx, { backend: 'sqlite', routes: {} })
  ctx.storage.mount('domain', facility)
  const domain = await facility.open(agentTeamDomainSpec)
  const ledger = new AgentTeamLedger(domain.table('operations'))
  ledger.validate()
  const paused = [...ledger.routeAttemptStates().values()].filter(view => view.status === 'paused')
  assert.equal(paused.length, 1)
  assert.equal(paused[0].stage, 'summary-failed')
  assert.ok(paused[0].detail.includes('request pricing is unknown'))
  await ctx.plugin(Jsonl, { root: sessionRoot })
  handle = await ctx.sessionPersistence.open(SessionId(rawSessionId), 'read')
  const { events } = await handle.read()
  const imageEvents = events.filter(event => event.type === 'user/message' && event.data.content.some(block => block.type === 'image' && block.attachment.attachmentId === imageId))
  assert.equal(imageEvents.length, 1)
  assert.equal(events.filter(event => event.type === 'compaction/summary').length, 0)
  console.log(JSON.stringify({ pid: process.pid, sessionId: rawSessionId, validatedLedger: true, paused, imageEvents: imageEvents.map(event => ({ seq: event.seq, id: event.data.id, content: event.data.content.map(block => block.type === 'image' ? block : { type: block.type }) })), successfulSummaries: 0 }))
} finally {
  if (handle) await handle.close()
  if (facility) await facility.closeAll()
  await ctx.fiber.dispose()
}

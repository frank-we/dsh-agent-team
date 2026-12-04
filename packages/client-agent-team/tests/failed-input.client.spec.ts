import { describe, expect, it } from 'vitest'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionEventLikeEntry } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  ConversationEventDefinitions, ConversationNodeDefinition, ConversationViewDefinition, ConversationViewNode,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { ConversationNodeAssembler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionSeq, SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import { MessageId } from '@deepseek-ai/dsh-llm/brand'
import { failedInputDefinition, inboxFoldDefinition } from '../src/client/failed-input.tsx'

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'agent/inbox/spliced': {
      target: 'next-step' | 'next-turn'
      start: number
      removedCount?: number
      inserted: UserMessage[]
      outcome?: 'canceled'
    }
  }
}

class EventDefinitions implements ConversationEventDefinitions {
  constructor(private readonly definitions: readonly ConversationNodeDefinition[]) {}
  entries(): readonly ConversationNodeDefinition[] { return this.definitions }
  fallbackEntry(): ConversationNodeDefinition | undefined { return undefined }
}

function input(seq: number, type: string, data: unknown): SessionEventLikeEntry {
  return {
    type: 'event',
    event: { seq: seq as SessionSeq, time: 1_700_000_000_000 + seq, type, data } as SessionEvent,
  }
}

function humanMessage(id: string, text: string): UserMessage {
  return {
    id: MessageId(id),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function eventFor(question: UserMessage): SessionEventLikeEntry[] {
  return [
    input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [question] }),
    input(2, 'turn/start', { turn: 1 }),
    input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
  ]
}

function viewDefinition(): ConversationViewDefinition<ConversationViewNode, readonly ConversationViewNode[]> {
  return {
    target: 'chat',
    create: () => {
      let nodes: readonly ConversationViewNode[] = []
      return {
        empty: nodes,
        replace: ({ nodes: next }) => { nodes = next; return nodes },
        apply: ({ upserts }) => {
          const byKey = new Map(nodes.map(node => [node.key, node]))
          for (const node of upserts) byKey.set(node.key, node)
          nodes = [...byKey.values()]
          return nodes
        },
      }
    },
  }
}

function assemble(events: readonly SessionEventLikeEntry[]): readonly ConversationViewNode[] {
  const views = { entries: () => [viewDefinition()] }
  const assembler = new ConversationNodeAssembler(
    new EventDefinitions([inboxFoldDefinition, failedInputDefinition]),
    views,
  )
  assembler.replaceWindow(events, false)
  assembler.activateTarget('chat')
  assembler.flush()
  return assembler.snapshot('chat') as readonly ConversationViewNode[]
}

describe('Team Member failed input projection', () => {
  it('shows exactly the claimed, not-admitted question on a Team tool guard failure', () => {
    const question = humanMessage('failed-question', 'PROFILE_BUSINESS_B_145 请调用 team_view')
    const failedEntry = input(4, 'turn/end', { turn: 1, reason: { kind: 'error', error: {
      code: 'UNKNOWN', message: 'Team Member tool replaced: team_view',
    } } })
    const nodes = assemble([
      ...eventFor(question),
      failedEntry,
    ])

    const failed = nodes.filter(node => node.kind === 'team-member-failed-input')
    expect(failed).toHaveLength(1)
    expect(failedEntry.event.type).toBe('turn/end')
    expect(failed[0]?.data).toMatchObject({ turn: 1, messages: [{ id: question.id, content: question.content }] })
  })

  it('does not duplicate an admitted input when the same turn later fails', () => {
    const question = humanMessage('admitted-question', 'already in transcript')
    const nodes = assemble([
      ...eventFor(question),
      input(4, 'user/message', question),
      input(5, 'turn/end', { turn: 1, reason: { kind: 'error', error: {
        code: 'UNKNOWN', message: 'Team Member tool replaced: team_view',
      } } }),
    ])

    expect(nodes.some(node => node.kind === 'team-member-failed-input')).toBe(false)
  })

  it('does not restore a canceled claim or an ordinary error', () => {
    const question = humanMessage('canceled-question', 'not submitted to the Agent')
    const canceled = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [question] }),
      input(2, 'turn/start', { turn: 1 }),
      input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }),
      input(4, 'turn/end', { turn: 1, reason: { kind: 'error', error: {
        code: 'UNKNOWN', message: 'Team Member tool replaced: team_view',
      } } }),
    ])
    const ordinaryError = assemble([
      ...eventFor(question),
      input(4, 'turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'provider failed' } } }),
    ])

    expect(canceled.some(node => node.kind === 'team-member-failed-input')).toBe(false)
    expect(ordinaryError.some(node => node.kind === 'team-member-failed-input')).toBe(false)
  })

  it('keeps each Session assembler isolated', () => {
    const question = humanMessage('beta-question', 'only B')
    const beta = assemble([
      ...eventFor(question),
      input(4, 'turn/end', { turn: 1, reason: { kind: 'error', error: {
        code: 'UNKNOWN', message: 'Team Member tool replaced: team_view',
      } } }),
    ])
    const alpha: readonly ConversationViewNode[] = []

    expect(beta.some(node => node.kind === 'team-member-failed-input')).toBe(true)
    expect(alpha.some(node => node.kind === 'team-member-failed-input')).toBe(false)
  })
})

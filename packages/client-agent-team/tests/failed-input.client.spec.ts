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
import type { TeamMemberFailedInputData } from '../src/client/failed-input.tsx'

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

function failedNodes(nodes: readonly ConversationViewNode[]): { data: TeamMemberFailedInputData }[] {
  return nodes.filter(node => node.kind === 'team-member-failed-input') as { data: TeamMemberFailedInputData }[]
}

function guardFailure(turn: number, seq: number): SessionEventLikeEntry {
  return input(seq, 'turn/end', { turn, reason: { kind: 'error', error: {
    code: 'UNKNOWN', message: 'Team Member tool replaced: team_view',
  } } })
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
  it('does not duplicate an admitted input when the same turn later fails', () => {
    const question = humanMessage('admitted-question', 'already in transcript')
    const nodes = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [question] }),
      input(2, 'turn/start', { turn: 1 }),
      input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
      input(4, 'user/message', question),
      guardFailure(1, 5),
    ])

    expect(nodes.some(node => node.kind === 'team-member-failed-input')).toBe(false)
  })

  it('does not restore a canceled claim or an ordinary error', () => {
    const question = humanMessage('canceled-question', 'not submitted to the Agent')
    const canceled = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [question] }),
      input(2, 'turn/start', { turn: 1 }),
      input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [], outcome: 'canceled' }),
      guardFailure(1, 4),
    ])
    const ordinaryError = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [question] }),
      input(2, 'turn/start', { turn: 1 }),
      input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
      input(4, 'turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'provider failed' } } }),
    ])

    expect(canceled.some(node => node.kind === 'team-member-failed-input')).toBe(false)
    expect(ordinaryError.some(node => node.kind === 'team-member-failed-input')).toBe(false)
  })

  it('shows only the claimed input when a pending next-turn message precedes it', () => {
    const pending = humanMessage('pending-question', 'still queued')
    const claimed = humanMessage('claimed-question', 'claimed input')
    const nodes = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [pending] }),
      input(2, 'agent/inbox/spliced', { target: 'next-turn', start: 1, inserted: [claimed] }),
      input(3, 'turn/start', { turn: 1 }),
      input(4, 'agent/inbox/spliced', { target: 'next-turn', start: 1, removedCount: 1, inserted: [] }),
      guardFailure(1, 5),
    ])
    const failed = failedNodes(nodes)

    expect(failed).toHaveLength(1)
    expect(failed[0]?.data).toMatchObject({ turn: 1, messages: [{ id: claimed.id, content: claimed.content }] })
  })

  it('excludes unclaimed pending messages across every failed row and claims next-step input', () => {
    const claimedNextTurn = humanMessage('claimed-next-turn', 'claimed next-turn input')
    const claimedSecond = humanMessage('claimed-second', 'second claimed input')
    const claimedNextStep = humanMessage('claimed-next-step', 'claimed next-step input')
    const pending = humanMessage('unclaimed-pending', 'must stay queued')
    const pendingWorld = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [claimedNextTurn] }),
      input(2, 'agent/inbox/spliced', { target: 'next-turn', start: 1, inserted: [pending] }),
      input(3, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [claimedNextStep] }),
      input(4, 'turn/start', { turn: 1 }),
      input(5, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] }),
      input(6, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
      guardFailure(1, 7),
      input(8, 'agent/inbox/spliced', { target: 'next-turn', start: 1, inserted: [claimedSecond] }),
      input(9, 'turn/start', { turn: 2 }),
      input(10, 'agent/inbox/spliced', { target: 'next-turn', start: 1, removedCount: 1, inserted: [] }),
      guardFailure(2, 11),
    ])
    const allFailedMessages = failedNodes(pendingWorld).flatMap(node => node.data.messages)

    expect(allFailedMessages.some(message => message.id === claimedNextTurn.id && message.content === claimedNextTurn.content)).toBe(true)
    expect(allFailedMessages.some(message => message.id === claimedNextStep.id && message.content === claimedNextStep.content)).toBe(true)
    expect(allFailedMessages.some(message => message.id === claimedSecond.id && message.content === claimedSecond.content)).toBe(true)
    expect(allFailedMessages.some(message => message.id === pending.id || message.content === pending.content)).toBe(false)

    const nextStep = humanMessage('next-step-question', 'claimed from next-step')
    const nextStepWorld = assemble([
      input(1, 'agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [nextStep] }),
      input(2, 'turn/start', { turn: 3 }),
      input(3, 'agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] }),
      guardFailure(3, 4),
    ])
    const nextStepFailed = failedNodes(nextStepWorld)

    expect(nextStepFailed).toHaveLength(1)
    expect(nextStepFailed[0]?.data).toMatchObject({ turn: 3, messages: [{ id: nextStep.id, content: nextStep.content }] })
  })

  it('keeps each Session assembler isolated with positive controls on both sides', () => {
    const alphaMessage = humanMessage('alpha-question', 'only alpha')
    const betaMessage = humanMessage('beta-question', 'only beta')
    const alpha = new ConversationNodeAssembler(
      new EventDefinitions([inboxFoldDefinition, failedInputDefinition]),
      { entries: () => [viewDefinition()] },
    )
    const beta = new ConversationNodeAssembler(
      new EventDefinitions([inboxFoldDefinition, failedInputDefinition]),
      { entries: () => [viewDefinition()] },
    )
    alpha.replaceWindow([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [alphaMessage] }),
      input(2, 'turn/start', { turn: 1 }),
      input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
      guardFailure(1, 4),
    ], false)
    beta.replaceWindow([
      input(1, 'agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [betaMessage] }),
      input(2, 'turn/start', { turn: 1 }),
      input(3, 'agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] }),
      guardFailure(1, 4),
    ], false)
    alpha.activateTarget('chat')
    beta.activateTarget('chat')
    alpha.flush()
    beta.flush()
    const alphaNodes = alpha.snapshot('chat') as readonly ConversationViewNode[]
    const betaNodes = beta.snapshot('chat') as readonly ConversationViewNode[]
    const alphaFailed = failedNodes(alphaNodes)
    const betaFailed = failedNodes(betaNodes)

    expect(JSON.stringify(alphaNodes)).not.toContain(String(betaMessage.id))
    expect(JSON.stringify(betaNodes)).not.toContain(String(alphaMessage.id))
    expect(betaFailed).toHaveLength(1)
    expect(betaFailed[0]?.data.messages).toMatchObject([{ id: betaMessage.id, content: betaMessage.content }])
    expect(alphaFailed).toHaveLength(1)
    expect(alphaFailed[0]?.data.messages).toMatchObject([{ id: alphaMessage.id, content: alphaMessage.content }])
  })
})

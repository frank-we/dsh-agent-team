import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { TeamNavigationSource } from './slots.ts'
import type { SessionEventLike } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {
  ChatNode, ChatNodeDataMap, ChatNodeViewProps, UserContentData, UserContentInput,
} from '@deepseek-ai/dsh-client-ui-chat/client'
import type { SessionId, SessionEvent } from '@deepseek-ai/dsh-session/types'
import type { UserMessage } from '@deepseek-ai/dsh-llm/types'
import { memo } from 'react'
import css from './conversation.module.css'

const INBOX_FOLD_KIND = 'team-member-inbox-fold'
const FAILED_INPUT_KIND = 'team-member-failed-input'

const TEAM_TOOL_GUARD_PREFIX = 'Team Member tool replaced:'
type InboxTarget = 'next-step' | 'next-turn'

type InboxQueues = Readonly<Record<InboxTarget, readonly UserMessage[]>>

interface MemberInboxFoldState {
  readonly queues: InboxQueues
  readonly turn: number | undefined
  readonly claimed: readonly UserMessage[]
  readonly admitted: ReadonlySet<string>
}

const EMPTY_QUEUES: InboxQueues = { 'next-step': [], 'next-turn': [] }
const EMPTY_STATE: MemberInboxFoldState = {
  queues: EMPTY_QUEUES,
  turn: undefined,
  claimed: [],
  admitted: new Set(),
}

export interface TeamMemberFailedInputData {
  readonly turn: number
  readonly messages: readonly UserMessage[]
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    'team-member-failed-input': TeamMemberFailedInputData
  }
}

function isTeamGuardFailure(event: SessionEventLike): event is SessionEvent<'turn/end'> {
  if (event.type !== 'turn/end' || event.data.reason.kind !== 'error') return false
  return event.data.reason.error.message.startsWith(TEAM_TOOL_GUARD_PREFIX)
}

function foldInbox(previous: MemberInboxFoldState | undefined, event: SessionEventLike): MemberInboxFoldState {
  const state = previous ?? EMPTY_STATE
  if (event.type === 'turn/start') {
    return { ...state, turn: event.data.turn, claimed: [], admitted: new Set() }
  }
  if (event.type === 'turn/end') return state
  if (event.type === 'agent/inbox/spliced') {
    const queue = [...state.queues[event.data.target]]
    const inserted = event.data.inserted
    const removed = queue.splice(event.data.start, event.data.removedCount ?? 0, ...inserted)
    const queues = { ...state.queues, [event.data.target]: queue }
    if ((event.data.removedCount ?? 0) > 0 && event.data.outcome !== 'canceled') {
      const claimed = [...state.claimed, ...removed.filter(message => message.source.kind === 'user')]
      const admitted = new Set([...state.admitted].filter(id => !inserted.some(message => message.id === id)))
      if (event.data.target === 'next-turn') {
        const nextStep = [...state.queues['next-step']]
        claimed.push(...nextStep.splice(0).filter(message => message.source.kind === 'user'))
      }
      return { ...state, queues, claimed, admitted }
    }
    return { ...state, queues }
  }
  if (event.type === 'user/message' && event.data.source.kind === 'user'
    && state.claimed.some(message => message.id === event.data.id)) {
    return { ...state, admitted: new Set([...state.admitted, event.data.id]) }
  }
  return state
}

export const inboxFoldDefinition: ConversationNodeDefinition<MemberInboxFoldState> = {
  kind: INBOX_FOLD_KIND,
  match: event => event.type === 'agent/inbox/spliced' || event.type === 'turn/start' || event.type === 'user/message'
    ? { id: String(event.seq), role: 'start' } : null,
  start: (_context, match, reader) => {
    const prior = reader.previous<MemberInboxFoldState>(INBOX_FOLD_KIND)?.state
    return foldInbox(prior, match.event)
  },
  update: (context, match) => foldInbox(context.state, match.event),
  publication: () => 'none',
}

export const failedInputDefinition: ConversationNodeDefinition<TeamMemberFailedInputData> = {
  kind: FAILED_INPUT_KIND,
  target: 'chat',
  match: event => isTeamGuardFailure(event) ? { id: String(event.data.turn), role: 'start' } : null,
  start: (_context, match, reader) => {
    if (!isTeamGuardFailure(match.event)) return { turn: 0, messages: [] }
    const fold = reader.previous<MemberInboxFoldState>(INBOX_FOLD_KIND)?.state
    if (fold?.turn !== match.event.data.turn) return { turn: match.event.data.turn, messages: [] }
    return {
      turn: match.event.data.turn,
      messages: fold.claimed.filter(message => !fold.admitted.has(message.id)),
    }
  },
  update: context => context.state,
  buildViewNode: context => {
    const state = context.state
    const failed = context.start?.event
    if (state === undefined || state.messages.length === 0 || failed === undefined || !isTeamGuardFailure(failed)) return null
    return {
      key: context.key,
      kind: FAILED_INPUT_KIND,
      id: context.id,
      target: 'chat',
      anchorSeq: failed.seq - 0.1,
      location: context.start?.location ?? { kind: 'unresolved' },
      visibility: 'visible',
      groupTree: 'input',
      data: state,
    } satisfies ChatNode<'team-member-failed-input'>
  },
}

function userContent(message: UserMessage): UserContentData {
  const texts: string[] = []
  const attachments: UserContentData['attachments'][number][] = []
  const extraBlocks: unknown[] = []
  for (const block of message.content) {
    if (block.type === 'text') texts.push(block.text)
    else if (block.type === 'image') attachments.push({ type: 'image', image: { attachment: block.attachment } })
    else if (block.type === 'file') attachments.push({ type: 'file', file: block.attachment })
    else extraBlocks.push(block)
  }
  return { text: texts.join(''), attachments, extraBlocks }
}

interface FailedInputViewProps extends ChatNodeViewProps<'team-member-failed-input'> {
  readonly isTeamMemberSession: boolean
}

const FailedInputView = memo(function FailedInputView({ node, renderFactorySlot, loadImage, isTeamMemberSession }: FailedInputViewProps) {
  if (!isTeamMemberSession) return null
  const inputs = node.data.messages.map(message => ({ message, content: userContent(message) }))
  return <>
    {inputs.map(({ message, content }) => {
      const input: UserContentInput = { content, loadImage, facts: {}, interactive: false, ellipsis: false }
      return <div key={message.id} className={css.failedInput} data-team-failed-input="">
        {renderFactorySlot('conversation.chat.user.content', input)}
      </div>
    })}
  </>
})

/** Register the Session-log fold and the Team-only renderer for guard-rejected user input. */
export function registerFailedMemberInput(ctx: ClientContext, navigation: TeamNavigationSource): void {
  ctx.effect(() => ctx.uiConversation.events.register(inboxFoldDefinition), 'agent-team: failed input inbox fold')
  ctx.effect(() => ctx.uiConversation.events.register(failedInputDefinition), 'agent-team: failed input Chat node')
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: FAILED_INPUT_KIND,
    locale: 'chat',
    inject: (sessionId: SessionId) => ({
      isTeamMemberSession: navigation.getSnapshot().memberSessionId === sessionId,
    }),
  } as never, FailedInputView as never))
}

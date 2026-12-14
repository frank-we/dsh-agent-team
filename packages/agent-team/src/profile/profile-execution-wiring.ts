import type { Agent } from '@deepseek-ai/dsh-agent'
import type { PreToolDecision } from '@deepseek-ai/dsh-tools'
import type { AgentTeamProfilePermissionAxis } from '../types/effective-profile.ts'
import type { AgentTeamProfileRevision } from '../types/profile.ts'
import { resolveEffectiveProfile } from './effective-profile.ts'
import {
  admitDispatch,
  type AgentTeamProfileCeilingFacts,
  type AgentTeamProfileDispatchAxis,
} from './profile-application.ts'

const AXES: readonly AgentTeamProfilePermissionAxis[] = ['shell', 'fileWrite', 'network']

const AXIS_BY_TOOL_NAME: Readonly<Record<string, AgentTeamProfileDispatchAxis>> = Object.freeze({
  bash: 'shell',
  pwsh: 'shell',
  run_code: 'shell',
  write: 'fileWrite',
  edit: 'fileWrite',
  web_fetch: 'network',
  web_search: 'network',
})

export function profileDispatchAxisOf(toolName: string): AgentTeamProfileDispatchAxis | undefined {
  return AXIS_BY_TOOL_NAME[toolName]
}

export interface AgentTeamProfileCeilingSources {
  readonly memberEnabled: () => boolean
  readonly participating: () => boolean
  readonly bindingCurrent: () => boolean
  readonly revision: () => AgentTeamProfileRevision | undefined
}

export function profileCeilingFacts(sources: AgentTeamProfileCeilingSources): AgentTeamProfileCeilingFacts {
  const revoked: Record<AgentTeamProfilePermissionAxis, boolean> = { shell: false, fileWrite: false, network: false }
  const enforceable: Record<AgentTeamProfilePermissionAxis, boolean> = { shell: true, fileWrite: true, network: true }
  const revision = sources.revision()
  if (revision !== undefined) {
    const effective = resolveEffectiveProfile({
      revision: { revisionId: revision.revisionId, config: revision.config },
      policies: { host: {} },
    })
    if (effective.kind === 'resolved') {
      for (const axis of AXES) {
        const value = effective.config.permissions[axis]
        revoked[axis] = value.kind === 'set' && value.value === 'revoked'
      }
    } else {
      for (const axis of AXES) {
        revoked[axis] = true
        enforceable[axis] = false
      }
    }
  }
  return Object.freeze({
    memberEnabled: sources.memberEnabled(),
    participating: sources.participating(),
    bindingCurrent: sources.bindingCurrent(),
    revoked: Object.freeze({ ...revoked }),
    enforceable: Object.freeze({ ...enforceable }),
  })
}

export interface AgentTeamProfileApplicationPorts {
  readonly applyForTurn: () => Promise<void>
  readonly onFailure?: (error: unknown) => void
  readonly onFinished?: () => void
}

export function installProfileApplication(
  agent: Agent,
  ports: AgentTeamProfileApplicationPorts,
): () => void {
  let openTurn: number | undefined
  let appliedTurn: number | undefined
  let inFlight: Promise<void> | undefined

  const startForTurn = (turn: number): void => {
    if (appliedTurn === turn) return
    appliedTurn = turn
    const finished = (): void => {
      if (ports.onFinished === undefined) return
      try {
        ports.onFinished()
      } catch {
        return
      }
    }
    inFlight = ports.applyForTurn().then(() => finished(), (error: unknown) => {
      finished()
      if (ports.onFailure === undefined) return
      try {
        ports.onFailure(error)
      } catch {
        return
      }
    })
  }

  const offEvent = agent.ctx.on('session/event', (session, event) => {
    if (session !== agent.session) return
    if (event.type === 'turn/start') {
      openTurn = event.data.turn
      startForTurn(event.data.turn)
      return
    }
    if (event.type === 'turn/end' && event.data.turn === openTurn) openTurn = undefined
  })

  const offAssemble = agent.ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
    const pending = inFlight
    inFlight = undefined
    if (pending !== undefined) await pending
    return await next()
  }, { prepend: true })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    offEvent()
    offAssemble()
    openTurn = undefined
    appliedTurn = undefined
    inFlight = undefined
  }
}

export interface AgentTeamProfileDispatchCeilingPorts {
  readonly ceiling: () => AgentTeamProfileCeilingFacts
}

export function installProfileDispatchCeiling(
  agent: Agent,
  ports: AgentTeamProfileDispatchCeilingPorts,
): () => void {
  const off = agent.ctx.on('tools/pre-execute', async (execution, next): Promise<PreToolDecision> => {
    const axis = profileDispatchAxisOf(execution.name)
    const verdict = admitDispatch(ports.ceiling(), axis === undefined
      ? { startedBeforeCeiling: false }
      : { axis, startedBeforeCeiling: false })
    return verdict.kind === 'admitted' ? await next() : { kind: 'deny', reason: verdict.detail }
  })
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    off()
  }
}

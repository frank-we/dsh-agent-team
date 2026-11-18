/**
 * The real owner seam for unified tool-selection specs: `memberToolOptions` and
 * `submitMemberToolSelection` only answer a Human owner invocation, so these
 * specs reach them the way the shipped Client does — through the Typert
 * gateway with an authenticated browser `Peer` whose principal is `owner`.
 * A direct `ctx.agentTeam` call carries no invocation peer and is refused.
 */
import type { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import type {
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamToolCatalogOption,
  AgentTeamToolSelectionVersion,
} from '../../src/types.ts'

export interface OwnerToolGateway {
  read(memberId: AgentTeamMemberId): Promise<AgentTeamMemberToolOptionsContract>
  submit(request: AgentTeamMemberToolSelectionSubmission): Promise<AgentTeamSubmitMemberToolSelectionResult>
}

export async function installOwnerToolGateway(ctx: Context): Promise<OwnerToolGateway> {
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  const browserPeer = new Peer(ctx.root, { principal: { kind: 'owner' } })
  // These Host fixtures have no HTTP Connection service. This is its real
  // authenticated-browser owner Peer, not ctx.extend({ invocation }).
  ctx.provide('connection', { browserPeer } as never)
  const invoke = <T>(method: string, request: unknown): Promise<T> =>
    ctx.typertGateway.invoke({
      peer: ctx.connection.browserPeer,
      namespace: 'agentTeam',
      method,
      args: { request },
    }) as Promise<T>
  return {
    read: memberId => invoke('memberToolOptions', { memberId }),
    submit: request => invoke('submitMemberToolSelection', request),
  }
}

/** The one selectable row a read must offer; absence is the caller's failure, not a silent undefined. */
export function selectable(read: AgentTeamMemberToolOptionsContract, name: string) {
  const row = read.options.find((value): value is Extract<AgentTeamToolCatalogOption, { kind: 'selectable' }> =>
    value.kind === 'selectable' && value.name === name)
  if (row === undefined) throw new Error(`expected selectable ${name}`)
  return row
}

/**
 * One `replace` intent from names the read offered. A row still linked to a
 * saved grant retains it (the Human keeps what they see saved); `forceGrant`
 * names the rows that must submit their current token instead, which is what
 * a cold reread's reconfirmation does.
 */
export function replaceNames(
  read: AgentTeamMemberToolOptionsContract,
  names: readonly string[],
  forceGrant: ReadonlySet<string> = new Set(),
): AgentTeamMemberToolSelectionSubmission['intent'] {
  return {
    kind: 'replace',
    selected: names.map(name => {
      const row = selectable(read, name)
      return row.savedGrantRef !== undefined && !forceGrant.has(name)
        ? { kind: 'retain' as const, grantRef: row.savedGrantRef }
        : { kind: 'grant' as const, token: row.token }
    }),
  }
}

export const version = (value: number): AgentTeamToolSelectionVersion =>
  value as AgentTeamToolSelectionVersion

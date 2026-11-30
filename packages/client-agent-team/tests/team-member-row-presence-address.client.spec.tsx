// @vitest-environment jsdom
/**
 * A Member row draws the presence of the address the reader stands in, not the Member's origin aggregate.
 *
 * `TeamMemberRow` is the middle layer of the avatar's presence channel: `TeamMemberIdentity` and `TeamMemberAvatar`
 * both accept the facts to draw, and the row passed neither, so every surface that draws a row — the Project owner
 * seat and the import list — was stuck reading the aggregate. The two owner surfaces are handed the reading
 * address's projection. The import surface is handed the aggregate on purpose: a Member offered for import is by
 * definition not in this address, so it has no projection here, and an address-scoped read would draw every row as
 * unavailable. That third case is a protection, not a red-first cell: it is green today and a knife has to break it.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, waitFor } from '@testing-library/react'
import type {
  AgentTeamClientExecutionStatus,
  AgentTeamClientMemberStatus,
  AgentTeamMemberDiagnostic,
  AgentTeamProject,
  AgentTeamProjectOwnerResult,
} from '@contexera/dsh-agent-team/types'
import { zh, type TeamKey } from '../src/client/locales.ts'
import type { TeamSidebarProps } from '../src/client/slots.ts'
import type { TeamHumanIdentitySource } from '../src/client/human-identity.ts'
import { TeamProjectOwners } from '../src/client/TeamProjectOwners.tsx'
import { TeamAgentImport } from '../src/client/TeamAgentImport.tsx'

afterEach(cleanup)

type Workspace = AgentTeamClientMemberStatus['member']['workspaceId']
type OwnersProps = Parameters<typeof TeamProjectOwners>[0]
type ImportProps = Parameters<typeof TeamAgentImport>[0]

const READING = 'w1' as Workspace
const ORIGIN = 'w2' as Workspace
const ORIGIN_FAILURE: AgentTeamMemberDiagnostic = { class: 'runtime', detail: 'origin-address-failure' }
const READING_FAILURE: AgentTeamMemberDiagnostic = { class: 'runtime', detail: 'reading-address-failure' }

/** The real dictionary, so a label assertion reads the words a User reads rather than the key behind them. */
const t = ((key: TeamKey, params?: Record<string, string | number>) => {
  const template = String(zh[key])
  return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_match, name: string) => String(params[name] ?? ''))
}) as unknown as TeamSidebarProps['t']

const HUMAN = { status: 'ready' as const, name: 'Human' }

/** One frozen snapshot: `useSyncExternalStore` compares by identity, so a fresh object per read re-renders forever. */
const humanIdentity: TeamHumanIdentitySource = {
  getSnapshot: () => HUMAN,
  subscribe: () => () => {},
}

const project: AgentTeamProject = {
  projectRef: 'project:engineering' as AgentTeamProject['projectRef'],
  workspaceId: READING,
  name: 'engineering',
  description: '',
  createdAtSequence: 1,
  state: 'active',
}

/**
 * One roster row as an addressed read answers it: the aggregate belongs to the address the Member originates in, and
 * `execution` belongs to the reading one. The origin is failing and the reading address is whatever the cell needs,
 * so the two ends never agree — a row whose ends agree cannot tell the two reads apart at all.
 */
function row(options: { readonly memberId: string; readonly handle: string; readonly projection?: AgentTeamClientExecutionStatus }): AgentTeamClientMemberStatus {
  const memberId = options.memberId as AgentTeamClientMemberStatus['member']['memberId']
  return {
    member: {
      memberId,
      workspaceId: ORIGIN,
      handle: options.handle,
      description: `${options.handle} description`,
      presetId: 'team-member',
      state: 'enabled',
      sessionId: `session:${options.handle}` as AgentTeamClientMemberStatus['member']['sessionId'],
    },
    availability: 'unavailable',
    presence: 'error',
    diagnostic: ORIGIN_FAILURE,
    capabilityState: 'applied',
    workspaceIds: [ORIGIN, READING],
    sessions: [{ workspaceId: ORIGIN, sessionId: `session:${options.handle}` as AgentTeamClientMemberStatus['member']['sessionId'], state: 'active', started: true }],
    ...(options.projection === undefined ? {} : { execution: options.projection }),
  }
}

const healthyHere: AgentTeamClientExecutionStatus = { workspaceId: READING, started: true, availability: 'active', presence: 'available' }
const failingHere: AgentTeamClientExecutionStatus = { workspaceId: READING, started: true, availability: 'unavailable', presence: 'error', diagnostic: READING_FAILURE }

/** The avatar's own words for one row — the one surface a Member row and a presence dot share. */
function rowLabel(container: HTMLElement, handle: string): string | null {
  const row = [...container.querySelectorAll('[data-team-member-row]')].find(element => (element.textContent ?? '').includes(handle))
  return row?.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null
}

function renderOwners(members: readonly AgentTeamClientMemberStatus[], ownerIds: readonly string[]): HTMLElement {
  const commit = (async () => ({
    ok: true,
    value: {
      receipt: {
        operationId: 'op:1' as AgentTeamProjectOwnerResult['receipt']['operationId'],
        requestId: 'req:1' as AgentTeamProjectOwnerResult['receipt']['requestId'],
        sequence: 1,
        occurredAt: '2026-11-30T00:00:00.000Z',
      },
      projectRef: project.projectRef,
      ownerIds: [],
    },
  })) as unknown as OwnersProps['addProjectOwner']
  return render(
    <TeamProjectOwners
      project={project}
      members={members}
      ownerIds={new Set(ownerIds.map(id => id as AgentTeamClientMemberStatus['member']['memberId']))}
      addProjectOwner={commit}
      removeProjectOwner={commit}
      humanIdentity={humanIdentity}
      onCommitted={() => {}}
      t={t}
    />,
  ).container
}

/**
 * The owner set has no `workspaceIds` filter (`TeamProjectOwners` takes the owners as given), so it may hold a Member
 * that does not participate in this address at all. Such a row reads `unavailable` — the reading address has no answer
 * for it — and that is the intended reading, not a regression to be repaired by falling back to the aggregate. The
 * address-scoped read is what makes the absence visible instead of filling it with another address's words.
 */
describe('a Project owner row reads the address the reader stands in', () => {
  it('shows the reading address as available, and never borrows the origin failure', () => {
    const container = renderOwners([row({ memberId: 'member:owner', handle: 'owner', projection: healthyHere })], ['member:owner'])
    const label = rowLabel(container, 'owner')
    expect(label).toBe('可用')
    expect(label).not.toContain('origin-address-failure')
  })

  it('borrows this address own diagnostic when this address is the one failing', () => {
    const container = renderOwners([row({ memberId: 'member:owner', handle: 'owner', projection: failingHere })], ['member:owner'])
    expect(rowLabel(container, 'owner')).toBe('错误: reading-address-failure')
  })
})

describe('an addable Project owner row reads the same address', () => {
  it('shows the reading address as available, and never borrows the origin failure', () => {
    const container = renderOwners([row({ memberId: 'member:candidate', handle: 'candidate', projection: healthyHere })], [])
    const label = rowLabel(container, 'candidate')
    expect(label).toBe('可用')
    expect(label).not.toContain('origin-address-failure')
  })

  it('borrows this address own diagnostic when this address is the one failing', () => {
    const container = renderOwners([row({ memberId: 'member:candidate', handle: 'candidate', projection: failingHere })], [])
    expect(rowLabel(container, 'candidate')).toBe('错误: reading-address-failure')
  })
})

describe('the import list keeps the aggregate, because those Members are not in this address', () => {
  it('draws the catalog row in its own words instead of reporting unavailable here', async () => {
    // Offered for import means its workspaces exclude this one (`!workspaceIds.includes(workspaceId)`), so this
    // address holds no projection for it at all — the catalog read carries the aggregate and nothing else.
    const catalog: AgentTeamClientMemberStatus = {
      ...row({ memberId: 'member:catalog', handle: 'catalog' }),
      workspaceIds: [ORIGIN],
      sessions: [{ workspaceId: ORIGIN, sessionId: 'session:catalog' as AgentTeamClientMemberStatus['member']['sessionId'], state: 'active', started: true }],
    }
    const neverCalled = (async () => { throw new Error('the import list must not write on mount') }) as unknown as ImportProps['joinWorkspace']
    const container = render(
      <TeamAgentImport
        workspaceId={READING}
        loadMembers={async () => ({ ok: true, value: [catalog] })}
        joinWorkspace={neverCalled}
        onJoined={async () => {}}
        onPending={() => {}}
        t={t}
      />,
    ).container
    await waitFor(() => expect(rowLabel(container, 'catalog')).not.toBeNull())
    expect(rowLabel(container, 'catalog')).toBe('错误: origin-address-failure')
  })
})
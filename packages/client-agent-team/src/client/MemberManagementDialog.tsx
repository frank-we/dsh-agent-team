import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamClientMemberStatus } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { ManagementField, useMemberManagement } from './TeamMemberManagement.tsx'
import type { TeamSidebarProps } from './slots.ts'

/** Who this Member may reconfigure, opened on its own rather than inside the member editor. */
export function MemberManagementDialog({ status, members, workspaceId, managementGrants, grantMemberManagement, revokeMemberManagement, subscribeChanges, onCommitted, onClose, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly members: readonly AgentTeamClientMemberStatus[]
  readonly workspaceId: WorkspaceId
  readonly managementGrants: TeamSidebarProps['managementGrants']
  readonly grantMemberManagement: TeamSidebarProps['grantMemberManagement']
  readonly revokeMemberManagement: TeamSidebarProps['revokeMemberManagement']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly onCommitted: () => Promise<void> | void
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const management = useMemberManagement({
    memberId: status.member.memberId, workspaceId, managementGrants, grantMemberManagement,
    revokeMemberManagement, subscribeChanges, onCommitted,
  })
  return <Modal open onClose={onClose} title={t('managementTitle')} description={`@${status.member.handle}`} closeLabel={t('close')}>
    <ManagementField status={status} members={members} projection={management.projection}
      feedback={management.feedback} busy={management.busy} grant={management.grant} revoke={management.revoke}
      retry={management.retry} t={t} />
  </Modal>
}

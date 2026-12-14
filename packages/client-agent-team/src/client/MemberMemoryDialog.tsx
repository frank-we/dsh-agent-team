import { Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { AgentTeamMemberId } from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { MemberMemoryTree } from './MemberMemoryTree.tsx'
import type { TeamSidebarProps } from './slots.ts'
import css from './sidebar.module.css'

/** One Member's private memory, opened on its own: the editor no longer carries this tree beside its fields. */
export function MemberMemoryDialog({ workspaceId, memberId, handle, memberMemory, memberMemoryFile, onClose, t }: {
  readonly workspaceId: WorkspaceId
  readonly memberId: AgentTeamMemberId
  readonly handle: string
  readonly memberMemory: TeamSidebarProps['memberMemory']
  readonly memberMemoryFile: TeamSidebarProps['memberMemoryFile']
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  return <Modal open onClose={onClose} title={t('memberMemorySection')} description={`@${handle}`} closeLabel={t('close')}>
    <MemberMemoryTree workspaceId={workspaceId} memberId={memberId} memberMemory={memberMemory} memberMemoryFile={memberMemoryFile} t={t} />
    <p className={css.editHint}>{t('memberMemoryReadOnlyNote')}</p>
  </Modal>
}

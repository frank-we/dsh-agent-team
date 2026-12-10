import { useState } from 'react'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamCreateProjectRequest,
  AgentTeamMemberId,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import type { TeamCreationPending } from './TeamAgentsPanel.tsx'
import { memberExecutionView } from './memberExecution.ts'
import { MultiMenuField } from './multi-menu-field.tsx'
import { mintRequestId } from './requests.ts'
import { TeamPresenceDot } from './TeamPresenceDot.tsx'
import createCss from './create.module.css'

/**
 * The one project-creation form, hosted by whichever surface asked for it: the sidebar's header button and the
 * first screen's 「新建团队项目」 entry. Both call the same createProject Remote and the same `onCreated` refresh, so
 * the form is not duplicated; the host owns only "is it open" and where focus returns.
 */
export function TeamProjectCreateDialog({ open, onClose, workspaceId, members, creatingAgents, createProject, onCreated, membersFailure, t }: {
  readonly open: boolean
  readonly onClose: () => void
  readonly workspaceId: WorkspaceId
  readonly members: readonly AgentTeamClientMemberStatus[]
  readonly creatingAgents: readonly TeamCreationPending[]
  readonly createProject: TeamSidebarProps['createProject']
  readonly onCreated: () => Promise<void> | void
  /** Set when the host could not read the roster: the empty picker then gets a reason instead of a false "no Agents". */
  readonly membersFailure?: string
  readonly t: TeamSidebarProps['t']
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<AgentTeamMemberId>>(new Set())
  const [mutating, setMutating] = useState(false)
  const [pendingCreate, setPendingCreate] = useState<AgentTeamCreateProjectRequest>()
  const [error, setError] = useState<string>()
  const visible = members.filter(status => status.member.state !== 'inactive' && status.member.state !== 'archived')

  const close = (): void => {
    if (mutating) return
    setError(undefined)
    onClose()
  }

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (mutating || name.trim() === '') return
    const payload = { workspaceId, name: name.trim(), description: description.trim(), memberIds: [...selected] }
    const samePending = pendingCreate !== undefined && pendingCreate.workspaceId === payload.workspaceId
      && pendingCreate.name === payload.name && pendingCreate.description === payload.description
      && JSON.stringify(pendingCreate.memberIds) === JSON.stringify(payload.memberIds)
    const request: AgentTeamCreateProjectRequest = samePending ? pendingCreate : {
      requestId: mintRequestId(), ...payload,
    }
    setPendingCreate(request)
    setMutating(true)
    setError(undefined)
    try {
      const result = await createProject(request)
      if (result.ok) {
        setPendingCreate(undefined)
        setName('')
        setDescription('')
        setSelected(new Set())
        await onCreated()
        onClose()
      } else {
        setError(result.error.message)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setMutating(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('addProject')}
      closeLabel={t('close')}
      contentClassName={createCss.dialogContent!}
      footer={<><Button variant="outline" disabled={mutating} onClick={close}>{t('cancel')}</Button><Button type="submit" form="team-project-create-form" variant="primary" disabled={mutating || name.trim() === ''}>{mutating ? t('creatingProject') : t('createProject')}</Button></>}
    >
      <form id="team-project-create-form" className={createCss.form} onSubmit={event => { void submit(event) }}>
        <label className={createCss.field}><span>{t('projectName')}</span><Input className={createCss.input!} value={name} disabled={mutating} autoFocus onChange={event => { setName(event.target.value); setPendingCreate(undefined) }} /></label>
        <label className={createCss.field}><span>{t('projectDescription')}{t('optionalSuffix')}</span><Input className={createCss.input!} value={description} placeholder={t('agentDescriptionPlaceholder')} disabled={mutating} onChange={event => { setDescription(event.target.value); setPendingCreate(undefined) }} /></label>
        <MultiMenuField label={t('initialMembers')} disabled={mutating}
          options={[
            ...creatingAgents.map(request => ({ id: request.requestId, label: request.handle, disabled: true, hint: t('memberCreatingReason') })),
            ...visible.map(status => {
              const view = memberExecutionView(status, workspaceId)
              return {
                id: status.member.memberId,
                label: status.member.handle,
                ...(view.presence === 'unavailable' ? { disabled: true, hint: t('memberUnavailableReason') } : {}),
                icon: <TeamPresenceDot status={view} t={t} />,
              }
            }),
          ]}
          selected={[...selected]}
          onToggle={id => {
            setSelected(current => {
              const next = new Set(current)
              if (next.has(id)) next.delete(id); else next.add(id)
              return next
            })
            setPendingCreate(undefined)
          }}
          triggerEmptyLabel={t('membersPickerEmpty')}
          formatCount={count => t('membersPickerCount', { count })} />
        {visible.length === 0 && creatingAgents.length === 0 && (membersFailure === undefined
          ? <p className={createCss.notice}>{t('projectNoAgentsHint')}</p>
          : <p className={createCss.notice} role="status">{membersFailure}</p>)}
        {error !== undefined && <p className={createCss.error} role="alert">{error}</p>}
      </form>
    </Modal>
  )
}

import { useCallback, useEffect, useState } from 'react'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamManagementField,
  AgentTeamManagementGrant,
  AgentTeamMemberId,
} from '@contexera/dsh-agent-team/types'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { TeamSidebarProps } from './slots.ts'
import { mintRequestId } from './requests.ts'
import css from './sidebar.module.css'
import createCss from './create.module.css'

/** The grants this Member holds: still reading, the read facts, or the read's own failure. */
export type ManagementProjection =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly grants: readonly AgentTeamManagementGrant[] }
  | { readonly kind: 'failed'; readonly message: string }

/** What one grant or revoke answer left on screen; a refusal keeps its own sentence. */
export type ManagementFeedbackKey = 'managementGranted' | 'managementRevoked' | 'managementGrantRefused' | 'managementRevokeRefused'

export interface ManagementFeedback {
  readonly severity: 'success' | 'refusal'
  readonly key: ManagementFeedbackKey
  /** The Host's closed rejection code, shown as-is: a refusal is not a retry hint. */
  readonly reason?: string | undefined
}

/**
 * The Human's grant surface for one Member. Reads are re-reads, never optimistically
 * patched: the dialog shows what the Host last answered, so a concurrent revoke cannot be
 * displayed as still granted.
 */
export function useMemberManagement(options: {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly managementGrants: TeamSidebarProps['managementGrants']
  readonly grantMemberManagement: TeamSidebarProps['grantMemberManagement']
  readonly revokeMemberManagement: TeamSidebarProps['revokeMemberManagement']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly onCommitted: () => Promise<void> | void
}) {
  const { memberId, workspaceId, managementGrants, grantMemberManagement, revokeMemberManagement, subscribeChanges, onCommitted } = options
  const [projection, setProjection] = useState<ManagementProjection>({ kind: 'loading' })
  const [feedback, setFeedback] = useState<ManagementFeedback>()
  const [busy, setBusy] = useState(false)

  const read = useCallback(async (): Promise<void> => {
    try {
      const result = await managementGrants({ memberId, workspaceId } as { memberId: AgentTeamMemberId; workspaceId: WorkspaceId })
      setProjection(result.ok ? { kind: 'ready', grants: result.value.grants } : { kind: 'failed', message: result.error.message })
    } catch (cause) {
      // A rejected read is the same retryable failure as an answered one: the surface must not
      // sit on "loading", and the dialog must not offer a grant write it cannot verify.
      setProjection({ kind: 'failed', message: cause instanceof Error ? cause.message : String(cause) })
    }
  }, [managementGrants, memberId, workspaceId])
  useEffect(() => { void read() }, [read])
  // A grant commit moves with the Workspace-scope invalidation stream and carries no payload,
  // so a wake means re-read; the write path never patches the list itself.
  useEffect(() => subscribeChanges({ kind: 'workspace', workspaceId }, update => {
    if (update.type === 'failed') return
    void read()
  }), [read, subscribeChanges, workspaceId])

  const grant = async (targets: readonly AgentTeamMemberId[], fields: readonly AgentTeamManagementField[]): Promise<void> => {
    if (busy || projection.kind !== 'ready') return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result: RemoteResult<unknown> = await grantMemberManagement({ requestId: mintRequestId(), managerId: memberId, updateTargets: targets, updateFields: fields })
      if (!result.ok) {
        setFeedback({ severity: 'refusal', key: 'managementGrantRefused', reason: result.error.message })
      } else {
        const value = result.value as { readonly kind: string; readonly reason?: string }
        setFeedback(value.kind === 'rejected'
          ? { severity: 'refusal', key: 'managementGrantRefused', reason: value.reason }
          : { severity: 'success', key: 'managementGranted' })
      }
    } finally {
      setBusy(false)
      await read()
      await onCommitted()
    }
  }

  const revoke = async (grantRef: AgentTeamManagementGrant['grantRef']): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFeedback(undefined)
    try {
      const result: RemoteResult<unknown> = await revokeMemberManagement({ requestId: mintRequestId(), grantRef })
      if (!result.ok) {
        setFeedback({ severity: 'refusal', key: 'managementRevokeRefused', reason: result.error.message })
      } else {
        const value = result.value as { readonly kind: string; readonly reason?: string }
        setFeedback(value.kind === 'rejected'
          ? { severity: 'refusal', key: 'managementRevokeRefused', reason: value.reason }
          : { severity: 'success', key: 'managementRevoked' })
      }
    } finally {
      setBusy(false)
      await read()
      await onCommitted()
    }
  }

  return { projection, feedback, busy, grant, revoke, retry: read }
}

export function ManagementField({ status, members, projection, feedback, busy, grant, revoke, retry, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly members: readonly AgentTeamClientMemberStatus[]
  readonly projection: ManagementProjection
  readonly feedback: ManagementFeedback | undefined
  readonly busy: boolean
  readonly grant: (targets: readonly AgentTeamMemberId[], fields: readonly AgentTeamManagementField[]) => Promise<void>
  readonly revoke: (grantRef: AgentTeamManagementGrant['grantRef']) => Promise<void>
  readonly retry: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const [targets, setTargets] = useState<readonly AgentTeamMemberId[]>([])
  const [fields, setFields] = useState<readonly AgentTeamManagementField[]>(['model'])
  // Only Members a grant may cover at all: the Human and the manager itself are refused by the
  // Host, so offering them would be a button whose click always fails.
  const candidates = members.filter(member => member.member.memberId !== status.member.memberId
    && member.member.memberId !== 'member:human')
  const toggleTarget = (memberId: AgentTeamMemberId): void => {
    setTargets(current => current.includes(memberId) ? current.filter(id => id !== memberId) : [...current, memberId])
  }
  const toggleField = (field: AgentTeamManagementField): void => {
    setFields(current => current.includes(field) ? current.filter(item => item !== field) : [...current, field])
  }
  const disabled = busy || projection.kind !== 'ready'
  return <div className={createCss.field} data-team-member-management>
    <span>{t('managementTitle')}</span>
    <small className={css.editHint}>{t('managementHint')}</small>
    {projection.kind === 'loading' && <small className={css.editHint}>{t('managementLoading')}</small>}
    {projection.kind === 'failed' && (
      <p className={css.editHint}>
        <span role="alert">{t('managementLoadFailed', { message: projection.message })}</span>
        {' '}
        <Button size="sm" variant="outline" disabled={busy} onClick={retry}>{t('retry')}</Button>
      </p>
    )}
    {projection.kind === 'ready' && projection.grants.length === 0 && (
      <small className={css.editHint}>{t('managementEmpty')}</small>
    )}
    {projection.kind === 'ready' && projection.grants.map(grantEntry => (
      <p key={grantEntry.grantRef} className={css.editHint} data-team-management-grant>
        {t('managementTargetsLabel', { targets: grantEntry.updateTargets
          .map(memberId => members.find(member => member.member.memberId === memberId)?.member.handle ?? memberId).join(', ') })}
        {' · '}
        {t('managementFieldsLabel', { fields: grantEntry.updateFields.map(field => field === 'model'
          ? t('managementFieldModel') : t('managementFieldEffort')).join(', ') })}
        {' '}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => { void revoke(grantEntry.grantRef) }}>
          {busy ? t('managementRevoking') : t('managementRevoke')}
        </Button>
      </p>
    ))}
    {projection.kind === 'ready' && <>
      <small className={css.editHint}>{t('managementTargets')}</small>
      {candidates.length === 0 && <small className={css.editHint}>{t('managementNoCandidates')}</small>}
      {candidates.map(candidate => (
        <label key={candidate.member.memberId} className={css.editHint}>
          <input type="checkbox" checked={targets.includes(candidate.member.memberId)}
            onChange={() => { toggleTarget(candidate.member.memberId) }} disabled={disabled} />
          {` ${candidate.member.handle}`}
        </label>
      ))}
      <small className={css.editHint}>{t('managementFields')}</small>
      {(['model', 'reasoningEffort'] as const).map(field => (
        <label key={field} className={css.editHint}>
          <input type="checkbox" checked={fields.includes(field)} onChange={() => { toggleField(field) }} disabled={disabled} />
          {` ${field === 'model' ? t('managementFieldModel') : t('managementFieldEffort')}`}
        </label>
      ))}
      <Button size="sm" variant="outline" className={createCss.fieldAction} disabled={disabled || targets.length === 0 || fields.length === 0}
        onClick={() => { void grant(targets, fields) }}>
        {busy ? t('managementGranting') : t('managementGrant')}
      </Button>
    </>}
    {feedback !== undefined && (feedback.severity === 'success'
      ? <p role="status" className={css.editHint}>{t(feedback.key)}</p>
      : <p role="alert" className={createCss.error}>{t(feedback.key, { reason: feedback.reason ?? 'refused' })}</p>)}
  </div>
}

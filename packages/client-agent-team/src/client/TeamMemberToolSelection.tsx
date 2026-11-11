import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsResult,
  AgentTeamSubmitMemberToolSelectionRequest,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamToolChoice,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import {
  effectiveLocale,
  toolApplicationKey,
  toolAvailabilityKey,
  toolSubmitFeedback,
  type ToolSubmitFeedback,
} from './member-tool-selection-state.ts'
import { mintRequestId } from './requests.ts'
import { useEditDialogSave } from './team-dialog-save.ts'
import createCss from './create.module.css'
import css from './sidebar.module.css'

/** The tools projection the dialog holds: still reading, the read facts, or the read's own failure. */
export type ToolSelectionProjection =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: AgentTeamMemberToolOptionsResult }
  | { readonly kind: 'failed'; readonly message: string }

const savedNames = (value: AgentTeamMemberToolOptionsResult): readonly string[] => value.saved.grants.map(grant => grant.name)

/** Checked names vs the saved grant names, order-insensitive: the draft is a set, not a sequence. */
export function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && [...left].sort().join('\u0000') === [...right].sort().join('\u0000')
}

/**
 * The optional-tools half of the edit-Agent dialog: one read of the Host's tool directory, a draft checkbox set, and
 * the narrow submission built from it. Three facts never merge here — what the Human saved (`saved`), what the current
 * Agent is known to carry (`effective`), and whether the saved selection has been applied (`application`); `unknown`
 * and `no-live-session` render as their own sentences, never as an empty applied set.
 */
export function useMemberToolSelection({ memberId, workspaceId, memberToolOptions, submitMemberToolSelection, subscribeChanges, onCommitted }: {
  readonly memberId: AgentTeamMemberId
  readonly workspaceId: WorkspaceId
  readonly memberToolOptions: TeamSidebarProps['memberToolOptions']
  readonly submitMemberToolSelection: TeamSidebarProps['submitMemberToolSelection']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly onCommitted: () => Promise<void> | void
}) {
  const [projection, setProjection] = useState<ToolSelectionProjection>({ kind: 'loading' })
  const [checked, setChecked] = useState<readonly string[]>([])
  const [touched, setTouched] = useState(false)
  const [feedback, setFeedback] = useState<ToolSubmitFeedback>()
  const lastOutcome = useRef<AgentTeamSubmitMemberToolSelectionResult>()
  /** The outcome the wrapped submission last recorded. Read through a call: the ref is written inside that callback. */
  const settledOutcome = (): AgentTeamSubmitMemberToolSelectionResult | undefined => lastOutcome.current

  const read = useCallback(async (): Promise<void> => {
    try {
      const result = await memberToolOptions({ memberId })
      setProjection(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', message: result.error.message })
    } catch (cause) {
      // A rejected read (a transport that died mid-call) is the same retryable failure as an answered one: the field
      // must not stay on "loading" for either, and the version it never read is what the save button waits for.
      setProjection({ kind: 'failed', message: cause instanceof Error ? cause.message : String(cause) })
    }
  }, [memberToolOptions, memberId])
  useEffect(() => { void read() }, [read])
  // The directory, saved intent, and application states move with the Workspace-scope invalidation stream and carry no
  // payload, so a wake means re-read. An unreadable stream is the dialog's shared notice, not this field's.
  useEffect(() => subscribeChanges({ kind: 'workspace', workspaceId }, update => {
    if (update.type !== 'failed') void read()
  }), [subscribeChanges, read, workspaceId])
  // Only a read retires a draft: the checkboxes follow the saved selection until the Human edits them, and follow
  // again after every completed submission — never an optimistic guess about what the Host accepted.
  useEffect(() => {
    if (!touched && projection.kind === 'ready') setChecked(savedNames(projection.value))
  }, [projection, touched])

  const readyValue = projection.kind === 'ready' ? projection.value : undefined
  const dirty = touched && readyValue !== undefined && !sameSelection(checked, savedNames(readyValue))
  /**
   * The narrow payload's `selected`: a saved name retains its grant (keeping intent even when the object is currently
   * unverifiable), a new or re-confirmed name grants through this read's selection token, and an omitted saved name is
   * dropped — an empty set restores the tool defaults. `undefined` means no submittable payload exists yet.
   */
  const buildChoices = (): readonly AgentTeamToolChoice[] | undefined => {
    if (readyValue === undefined) return undefined
    const choices: AgentTeamToolChoice[] = []
    for (const name of checked) {
      const savedGrant = readyValue.saved.grants.find(grant => grant.name === name)
      if (savedGrant !== undefined) {
        choices.push({ kind: 'retain', grantRef: savedGrant.grantRef })
        continue
      }
      const option = readyValue.options.find(candidate => candidate.name === name)
      if (option === undefined || option.availability.kind !== 'available') return undefined
      choices.push({ kind: 'grant', token: option.availability.token })
    }
    return choices
  }

  const toolSave = useEditDialogSave<AgentTeamSubmitMemberToolSelectionRequest>({
    save: async request => {
      const result = await submitMemberToolSelection(request)
      lastOutcome.current = result.ok ? result.value : undefined
      // A business refusal rides the result variant, so it is feedback; only a thrown error reaches the hook's own
      // transport-error line. The accepted answer is not the applied answer: the re-read below brings the projection.
      setFeedback(result.ok ? toolSubmitFeedback(result.value) : undefined)
      setTouched(false)
      await read()
      return result
    },
    onCommitted,
  })

  const toggle = (name: string, next: boolean): void => {
    setTouched(true)
    setChecked(previous => next ? (previous.includes(name) ? previous : [...previous, name]) : previous.filter(value => value !== name))
  }

  return {
    projection,
    checked,
    toggle,
    dirty,
    ready: projection.kind === 'ready',
    savedVersion: readyValue?.saved.version,
    buildChoices,
    settledOutcome,
    toolSave,
    feedback,
    invalidate: toolSave.invalidate,
    retry: () => { void read() },
  }
}

/** The optional-tools rows and their three facts; the states above them belong to the dialog's shared region. */
export function ToolSelectionField({ projection, checked, toggle, disabled, feedback, retry, t }: {
  readonly projection: ToolSelectionProjection
  readonly checked: readonly string[]
  readonly toggle: (name: string, next: boolean) => void
  readonly disabled: boolean
  readonly feedback: ToolSubmitFeedback | undefined
  readonly retry: () => void
  readonly t: TeamSidebarProps['t']
}) {
  return (
    <div className={createCss.field} data-team-tool-selection>
      <span>{t('memberTools')}</span>
      {projection.kind === 'loading' && <small className={css.editHint}>{t('toolsLoading')}</small>}
      {projection.kind === 'failed' && (
        <p className={css.editHint}>
          <span role="alert">{t('toolsLoadFailed', { message: projection.message })}</span>
          {' '}
          <Button size="sm" variant="outline" disabled={disabled} onClick={retry}>{t('retry')}</Button>
        </p>
      )}
      {projection.kind === 'ready' && (() => {
        const value = projection.value
        const effective = effectiveLocale(value.effective)
        const application = toolApplicationKey(value.application)
        return <>
          {value.options.length === 0 && value.saved.grants.length === 0 && <small className={css.editHint}>{t('toolsEmpty')}</small>}
          <div className={createCss.toolPicker!} role="group" aria-label={t('memberTools')}>
            {value.options.map(option => {
              const reasonKey = toolAvailabilityKey(option.availability)
              return (
                <label key={option.name} className={createCss.toolOption!}>
                  <input
                    type="checkbox"
                    checked={checked.includes(option.name)}
                    disabled={disabled}
                    aria-label={option.name}
                    onChange={event => { toggle(option.name, event.currentTarget.checked) }}
                  />
                  <span>
                    {option.name}
                    <small>{option.description === '' ? t('toolNoDescription') : option.description}</small>
                    <small>{`${t('toolSourceUnknown')} · ${t('toolVerificationUnverified')}`}</small>
                    {reasonKey !== undefined && <small>{t(reasonKey)}</small>}
                  </span>
                </label>
              )
            })}
          </div>
          <small className={css.editHint}>{t(value.saved.grants.length === 0 ? 'toolsSavedNone' : 'toolsSavedCount', { count: value.saved.grants.length })}</small>
          <small className={css.editHint}>{t(effective.key, effective.count === undefined ? {} : { count: effective.count })}</small>
          <small className={css.editHint}>{t(application.key, application.detail === undefined ? {} : { detail: application.detail })}</small>
        </>
      })()}
      {feedback !== undefined && feedback.severity === 'success' && <p role="status" className={css.editHint}>{t(feedback.key)}</p>}
      {feedback !== undefined && feedback.severity === 'conflict' && <>
        <p role="status" className={css.editHint}>{t(feedback.key)}</p>
        <p className={css.editHint}>{t('toolsConflictCurrent', {
          names: (feedback.currentNames ?? []).join(', ') === '' ? t('toolsSavedNone') : (feedback.currentNames ?? []).join(', '),
          version: String(feedback.currentVersion ?? ''),
        })}</p>
      </>}
      {feedback !== undefined && feedback.severity === 'rejection' && <p role="alert" className={createCss.error}>{t(feedback.key)}</p>}
    </div>
  )
}

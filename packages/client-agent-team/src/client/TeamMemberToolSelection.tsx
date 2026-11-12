import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsResult,
  AgentTeamToolSelectionToken,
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
  /** Explicit re-authorization draft: name → the token the Human saw when they clicked re-confirm. Dialog-local only. */
  const [reconfirmations, setReconfirmations] = useState<ReadonlyMap<string, AgentTeamToolSelectionToken>>(new Map())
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
  // payload, so a wake means re-read. Tool invalidation itself rides the presence scope (a proof failure emits
  // `reportChanged` through the presence epoch, never a workspace commit), so the same re-read also follows a
  // presence wake — an uninstall must reach an open dialog instead of waiting for the next reopen. An unreadable
  // stream is the dialog's shared notice, not this field's.
  useEffect(() => subscribeChanges({ kind: 'workspace', workspaceId }, update => {
    if (update.type !== 'failed') void read()
  }), [subscribeChanges, read, workspaceId])
  useEffect(() => subscribeChanges({ kind: 'presence', workspaceId }, update => {
    if (update.type !== 'failed') void read()
  }), [subscribeChanges, read, workspaceId])
  // Only a read retires a draft: the checkboxes follow the saved selection until the Human edits them, and follow
  // again after every completed submission — never an optimistic guess about what the Host accepted.
  useEffect(() => {
    if (!touched && projection.kind === 'ready') {
      setChecked(savedNames(projection.value))
      setReconfirmations(previous => previous.size === 0 ? previous : new Map())
    }
  }, [projection, touched])

  const readyValue = projection.kind === 'ready' ? projection.value : undefined
  /** Checked names that are neither saved nor currently in the directory: grantable nothing. The draft keeps them
   * visible instead of silently dropping them, and the dialog holds the save while any of them is checked. */
  const unavailableChecked = readyValue === undefined ? [] : checked.filter(name =>
    !readyValue.saved.grants.some(grant => grant.name === name)
    && !readyValue.options.some(option => option.name === name && option.availability.kind === 'available'))
  const dirty = touched && readyValue !== undefined
    && (!sameSelection(checked, savedNames(readyValue)) || reconfirmations.size > 0)
  /**
   * The narrow payload's `selected`: a saved name retains its grant (keeping intent even when the object is currently
   * unverifiable), a new or re-confirmed name grants through this read's selection token, and an omitted saved name is
   * dropped — an empty set restores the tool defaults. `undefined` means no submittable payload exists yet.
   */
  const buildChoices = (): readonly AgentTeamToolChoice[] | undefined => {
    if (readyValue === undefined) return undefined
    const choices: AgentTeamToolChoice[] = []
    for (const name of checked) {
      // A name the Human explicitly re-confirmed grants the token they saw at click time — even if a later read
      // minted a different one. Swapping silently would authorize an object the Human never viewed; a stale token
      // is the Host's `selection-expired` refusal, after which the Human looks again and re-confirms.
      const reconfirmToken = reconfirmations.get(name)
      if (reconfirmToken !== undefined) {
        choices.push({ kind: 'grant', token: reconfirmToken })
        continue
      }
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
      // Clear first: a throw after a previous accepted answer must not leave that outcome readable as this one's.
      lastOutcome.current = undefined
      const result = await submitMemberToolSelection(request)
      if (!result.ok) return result
      lastOutcome.current = result.value
      setFeedback(toolSubmitFeedback(result.value))
      // Only an accepted or unchanged answer retires the draft: a refusal or conflict keeps the checkboxes and the
      // recorded re-confirmation tokens so the Human can retry what they saw. The re-read below brings the Host's
      // own projection — the accepted answer is not the applied answer.
      if (result.value.kind === 'accepted' || result.value.kind === 'unchanged') {
        setTouched(false)
        setReconfirmations(new Map())
      }
      await read()
      return result
    },
    onCommitted,
  })

  const toggle = (name: string, next: boolean): void => {
    setTouched(true)
    if (!next) setReconfirmations(previous => {
      if (!previous.has(name)) return previous
      const next = new Map(previous)
      next.delete(name)
      return next
    })
    setChecked(previous => next ? (previous.includes(name) ? previous : [...previous, name]) : previous.filter(value => value !== name))
  }

  /**
   * The explicit re-confirmation action: record every checked name that is saved AND currently available, with the
   * token this directory view carries right now. Missing, conflicted, or unavailable checked items are never
   * recorded — they stay on retain (or are removed); the Human does not re-authorize an object they cannot see.
   */
  const reconfirmSelected = (): void => {
    if (readyValue === undefined) return
    const recorded: Array<readonly [string, AgentTeamToolSelectionToken]> = []
    for (const name of checked) {
      const option = readyValue.options.find(candidate => candidate.name === name)
      if (option === undefined || option.availability.kind !== 'available') continue
      if (!readyValue.saved.grants.some(grant => grant.name === name)) continue
      recorded.push([name, option.availability.token])
    }
    if (recorded.length === 0) return
    setTouched(true)
    setReconfirmations(previous => new Map([...previous, ...recorded]))
  }

  /** Whether the re-confirm action has anything to act on: at least one checked saved name is currently available. */
  const reconfirmAvailable = readyValue !== undefined && checked.some(name => {
    const option = readyValue.options.find(candidate => candidate.name === name)
    return option !== undefined && option.availability.kind === 'available'
      && readyValue.saved.grants.some(grant => grant.name === name)
  })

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
    reconfirmSelected,
    reconfirmAvailable,
    reconfirmPending: reconfirmations.size > 0,
    unavailableChecked,
  }
}

/** The optional-tools rows and their three facts; the states above them belong to the dialog's shared region. */
export function ToolSelectionField({ projection, checked, toggle, disabled, feedback, retry, onReconfirm, reconfirmAvailable, reconfirmPending, unavailableChecked, t }: {
  readonly projection: ToolSelectionProjection
  readonly checked: readonly string[]
  readonly toggle: (name: string, next: boolean) => void
  readonly disabled: boolean
  readonly feedback: ToolSubmitFeedback | undefined
  readonly retry: () => void
  /** The explicit re-confirmation action; the original save button still submits what it prepares. */
  readonly onReconfirm: () => void
  readonly reconfirmAvailable: boolean
  readonly reconfirmPending: boolean
  /** Checked names the current directory can no longer grant; each renders its own row and sentence. */
  readonly unavailableChecked: readonly string[]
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
            {unavailableChecked.map(name => (
              <label key={`unavailable:${name}`} className={createCss.toolOption!}>
                <input
                  type="checkbox"
                  checked
                  disabled={disabled}
                  aria-label={name}
                  onChange={event => { toggle(name, event.currentTarget.checked) }}
                />
                <span>
                  {name}
                  <small>{t('toolsCheckedMissing', { name })}</small>
                </span>
              </label>
            ))}
          </div>
          <small className={css.editHint}>{t(value.saved.grants.length === 0 ? 'toolsSavedNone' : 'toolsSavedCount', { count: value.saved.grants.length })}</small>
          <small className={css.editHint}>{t(effective.key, effective.count === undefined ? {} : { count: effective.count })}</small>
          <small className={css.editHint}>{t(application.key, application.detail === undefined ? {} : { detail: application.detail })}</small>
          {/* The explicit re-authorization action: it only records what the Human just viewed; the original save
              button submits it. The checkbox set never has to change to re-confirm. */}
          <div className={createCss.failure!}>
            <Button size="sm" variant="outline" disabled={disabled || !reconfirmAvailable} onClick={onReconfirm}>{t('toolsReconfirm')}</Button>
            {reconfirmPending && <small className={css.editHint}>{t('toolsReconfirmPending')}</small>}
          </div>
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

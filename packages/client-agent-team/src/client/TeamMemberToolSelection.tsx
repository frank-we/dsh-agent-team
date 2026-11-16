import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamSavedToolSelection,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamToolCatalogOption,
  AgentTeamToolGrantRef,
  AgentTeamToolChoice,
  AgentTeamToolSelectionIntent,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamSidebarProps } from './slots.ts'
import { mintRequestId } from './requests.ts'
import {
  effectiveLocale,
  toolApplicationKey,
  toolRowEvidence,
  toolRowKey,
  toolSubmitFeedback,
  type ToolSubmitFeedback,
} from './member-tool-selection-state.ts'
import { useEditDialogSave } from './team-dialog-save.ts'
import createCss from './create.module.css'
import css from './sidebar.module.css'

/** The tool surface the dialog holds: still reading, the read facts, or the read's own failure. */
export type ToolSelectionProjection =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: AgentTeamMemberToolOptionsContract }
  | { readonly kind: 'failed'; readonly message: string }

/** Every saved name the unified selection carries — proven grants and adopted legacy intent alike. */
const savedNames = (saved: AgentTeamSavedToolSelection): readonly string[] =>
  [...saved.grants.map(grant => grant.name), ...('legacyGrants' in saved ? saved.legacyGrants.map(grant => grant.name) : [])]

/** The rows a Human keeps: they still exist and they are not the never-retainable damaged record. */
const retainable = (option: AgentTeamToolCatalogOption): option is Extract<AgentTeamToolCatalogOption, { kind: 'legacy' | 'saved-unavailable' }> =>
  option.kind === 'legacy' || option.kind === 'saved-unavailable'

/** Checked names vs the saved names, order-insensitive: the draft is a set, not a sequence. */
export function sameSelection(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && [...left].sort().join('\u0000') === [...right].sort().join('\u0000')
}

/** The saved grant name → grant ref map the draft retains through: proven grants first, then adopted legacy intent. */
const savedGrantRefs = (saved: AgentTeamSavedToolSelection): ReadonlyMap<string, AgentTeamToolGrantRef> => new Map([
  ...saved.grants.map(grant => [grant.name, grant.grantRef] as const),
  ...('legacyGrants' in saved ? saved.legacyGrants.map(grant => [grant.name, grant.grantRef] as const) : []),
])

/**
 * The unified tool area of the edit-Agent dialog: one read of the Host's catalog, one draft set, and the narrow
 * submission built from it under the C0 contract. Three facts never merge here — what the Human saved (`saved`,
 * proven grants and adopted legacy intent), what the current Agent is known to carry (`effective`), and whether the
 * saved selection has been applied (`application`); `unknown` and `no-live-session` render as their own sentences,
 * never as an empty applied set.
 *
 * Only `selectable` rows can be newly granted; `legacy`, `saved-unavailable` and `required` rows never mint a token
 * here, and a `corrupt-unavailable` record is offered for removal only. The rows the Human keeps are submitted as a
 * `replace` intent, which is also how an omitted row is removed; "restore the current baseline defaults" is a
 * separate explicit action with its own intent, never the meaning of an empty selection.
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
  // The catalog, saved intent, and application states move with the Workspace-scope invalidation stream and carry no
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
    if (!touched && projection.kind === 'ready') setChecked(savedNames(projection.value.saved))
  }, [projection, touched])

  const readyValue = projection.kind === 'ready' ? projection.value : undefined
  /** The row a checked name stands for in the read the Human is looking at. */
  const rowFor = (name: string): AgentTeamToolCatalogOption | undefined =>
    readyValue?.options.find(option => option.name === name)
  /** Checked names that are neither saved nor currently grantable: grantable nothing. The draft keeps them visible
   * instead of silently dropping them, and the dialog holds the save while any of them is checked. */
  const unavailableChecked = readyValue === undefined ? [] : checked.filter(name => {
    const row = rowFor(name)
    if (row === undefined) return true
    return row.kind !== 'selectable' && !retainable(row)
  })
  const dirty = touched && readyValue !== undefined && !sameSelection(checked, savedNames(readyValue.saved))
  /**
   * The narrow payload's intent: every checked row the Human stands behind becomes a `retain` of the grant it already
   * holds or a `grant` through the token this read carries. A `required` row is never written (it is not a revocable
   * choice), an omitted row is removed by omission, and an empty selection is an explicit clear of the manageable
   * grants — never a hidden "restore the defaults". `undefined` means no submittable intent exists yet.
   */
  const buildIntent = (): AgentTeamToolSelectionIntent | undefined => {
    if (readyValue === undefined) return undefined
    const refs = savedGrantRefs(readyValue.saved)
    const selected: AgentTeamToolChoice[] = []
    for (const name of checked) {
      const row = rowFor(name)
      if (row === undefined || row.kind === 'required' || row.kind === 'incompatible' || row.kind === 'corrupt-unavailable') return undefined
      if (retainable(row)) {
        selected.push({ kind: 'retain', grantRef: row.grantRef })
        continue
      }
      // A selectable row whose name the selection already holds keeps that grant: checking it means "keep", and only a
      // row without a saved grant authorizes its current object through this read's token.
      const held = refs.get(row.name)
      if (held !== undefined) {
        selected.push({ kind: 'retain', grantRef: held })
        continue
      }
      selected.push({ kind: 'grant', token: row.token })
    }
    return { kind: 'replace', selected }
  }

  /** The baseline-defaults intent: this read's revision plus every baseline token it carries, nothing else. */
  const baselineIntent = (value: AgentTeamMemberToolOptionsContract): AgentTeamToolSelectionIntent => ({
    kind: 'restore-baseline-defaults',
    catalogRevision: value.catalogRevision,
    baselineTokens: value.options
      .filter((option): option is Extract<AgentTeamToolCatalogOption, { kind: 'selectable' }> =>
        option.kind === 'selectable' && option.baselineDefault)
      .map(option => option.token),
  })

  const toolSave = useEditDialogSave<AgentTeamMemberToolSelectionSubmission>({
    save: async request => {
      // Clear first: a throw after a previous accepted answer must not leave that outcome readable as this one's.
      lastOutcome.current = undefined
      const result = await submitMemberToolSelection(request)
      if (!result.ok) return result
      lastOutcome.current = result.value
      // The restore action keeps its own success sentence: it is a different intent from the checkbox save, and the
      // feedback must not read as if the Human's draft had been saved.
      setFeedback(request.intent.kind === 'restore-baseline-defaults' && (result.value.kind === 'accepted' || result.value.kind === 'unchanged')
        ? { key: 'toolsRestoreSaved', severity: 'success' }
        : toolSubmitFeedback(result.value))
      // Only an accepted or unchanged answer retires the draft: a refusal or conflict keeps the checkboxes so the
      // Human can retry what they saw. The re-read below brings the Host's own projection — the accepted answer is not
      // the applied answer.
      if (result.value.kind === 'accepted' || result.value.kind === 'unchanged') {
        setTouched(false)
      }
      await read()
      return result
    },
    onCommitted,
  })

  const toggle = (name: string, next: boolean): void => {
    setTouched(true)
    setChecked(previous => next ? (previous.includes(name) ? previous : [...previous, name]) : previous.filter(value => value !== name))
  }

  /** The restore action is its own submission: it never rides the checkbox draft, so it cannot read as that draft's save.
   * A retry of the same restore against the same read reuses the pending request, so an idempotent Host sees one intent. */
  const restoreDefaults = (): void => {
    if (readyValue === undefined) return
    const intent = baselineIntent(readyValue)
    const expectedSelectionVersion = readyValue.saved.version
    void toolSave.save(previous => previous !== undefined && previous.memberId === memberId
      && previous.expectedSelectionVersion === expectedSelectionVersion
      && JSON.stringify(previous.intent) === JSON.stringify(intent) ? previous : {
      requestId: mintRequestId(),
      memberId,
      expectedSelectionVersion,
      intent,
    })
  }

  return {
    projection,
    checked,
    toggle,
    dirty,
    ready: projection.kind === 'ready',
    savedVersion: readyValue?.saved.version,
    buildIntent,
    settledOutcome,
    toolSave,
    feedback,
    invalidate: toolSave.invalidate,
    retry: () => { void read() },
    restoreDefaults,
    /** Restoring is offered only against a read that carries the complete baseline set it would send back. */
    restoreAvailable: readyValue !== undefined,
    unavailableChecked,
  }
}

/** One catalog row's label: the checkbox the Human toggles, or the fixed statement a token-less row makes. */
function CatalogRow({ option, checked, toggle, disabled, t }: {
  readonly option: AgentTeamToolCatalogOption
  readonly checked: boolean
  readonly toggle: (name: string, next: boolean) => void
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const fixed = option.kind === 'required' || option.kind === 'incompatible' || option.kind === 'corrupt-unavailable'
  const reason = option.kind === 'incompatible' ? option.reason.detail : undefined
  // Display evidence is optional by contract: what the running source did not prove renders as its own unknown
  // sentence, never as `"unknown"` dressed up as a name or a version.
  const evidence = toolRowEvidence(option)
  return (
    <label className={createCss.toolOption!}>
      <input
        type="checkbox"
        checked={fixed ? option.kind === 'required' : checked}
        disabled={disabled || fixed}
        aria-label={option.name}
        onChange={event => { toggle(option.name, event.currentTarget.checked) }}
      />
      <span>
        {option.name}
        <small>{option.description === '' ? t('toolNoDescription') : option.description}</small>
        <small>{t(toolRowKey(option), reason === undefined ? {} : { detail: reason })}</small>
        <small>{`${evidence.pluginName ?? t('toolSourceUnknown')} · ${evidence.pluginVersion ?? t('toolVersionUnknown')}`}</small>
      </span>
    </label>
  )
}

/** The unified tool area, its six row classes, and its four facts; the states above them belong to the dialog's shared region. */
export function ToolSelectionField({ projection, checked, toggle, disabled, feedback, retry, restoreAvailable, onRestoreDefaults, unavailableChecked, t }: {
  readonly projection: ToolSelectionProjection
  readonly checked: readonly string[]
  readonly toggle: (name: string, next: boolean) => void
  readonly disabled: boolean
  readonly feedback: ToolSubmitFeedback | undefined
  readonly retry: () => void
  /** Whether the read this field shows can send back a complete baseline-defaults intent. */
  readonly restoreAvailable: boolean
  /** The explicit, separately-submitted restore action; it never rides the checkbox draft above. */
  readonly onRestoreDefaults: () => void
  /** Checked names the current catalog can no longer grant; each renders its own row and sentence. */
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
        const saved = savedNames(value.saved)
        return <>
          {value.options.length === 0 && saved.length === 0 && <small className={css.editHint}>{t('toolsEmpty')}</small>}
          <div className={createCss.toolPicker!} role="group" aria-label={t('memberTools')}>
            {value.options.map(option => (
              <CatalogRow key={`${option.kind}:${option.name}`} option={option} checked={checked.includes(option.name)} toggle={toggle} disabled={disabled} t={t} />
            ))}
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
          <small className={css.editHint}>{t(saved.length === 0 ? 'toolsSavedNone' : 'toolsSavedCount', { count: saved.length })}</small>
          <small className={css.editHint}>{t('toolsEmptyClears')}</small>
          <small className={css.editHint}>{t(effective.key, effective.count === undefined ? {} : { count: effective.count })}</small>
          <small className={css.editHint}>{t(application.key, application.detail === undefined ? {} : { detail: application.detail })}</small>
          {/* Restoring the current baseline defaults is an explicit action with its own submission intent: the
              checkbox set never has to change, and an empty checkbox set never means this. */}
          <div className={createCss.failure!}>
            <Button size="sm" variant="outline" disabled={disabled || !restoreAvailable} onClick={onRestoreDefaults}>{t('toolsRestore')}</Button>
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

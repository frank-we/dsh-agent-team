import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  AgentTeamMemberId,
  AgentTeamMemberToolOptionsContract,
  AgentTeamMemberToolSelectionSubmission,
  AgentTeamSavedToolSelection,
  AgentTeamSubmitMemberToolSelectionResult,
  AgentTeamToolCandidateRef,
  AgentTeamToolCatalogOption,
  AgentTeamToolGrantRef,
  AgentTeamToolChoice,
  AgentTeamToolSelectionIntent,
  AgentTeamToolSelectionToken,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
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
import { toolDescription } from './tool-description.ts'
import { useEditDialogSave } from './team-dialog-save.ts'
import createCss from './create.module.css'
import css from './sidebar.module.css'

/** The tool surface the dialog holds: still reading, the read facts, or the read's own failure. */
export type ToolSelectionProjection =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: AgentTeamMemberToolOptionsContract }
  | { readonly kind: 'failed'; readonly message: string }

/** One newly authorized current object in the draft: identity is the candidate, and the token is the one the Human saw. */
export interface DraftToolGrant {
  readonly candidateRef: AgentTeamToolCandidateRef
  readonly token: AgentTeamToolSelectionToken
  readonly name: string
}

/**
 * The draft is keyed by **identity**, never by name: a kept grant is its `grantRef`, a newly authorized object is its
 * `candidateRef` plus the token the Human clicked, and an explicitly dropped damaged record is its `grantRef`. Names
 * only describe rows and decide same-name mutual exclusion, so two rows that share a name can never share one
 * checkbox state or be served by whichever row happened to come first.
 */
export interface ToolDraft {
  readonly touched: boolean
  readonly retains: readonly AgentTeamToolGrantRef[]
  readonly grants: readonly DraftToolGrant[]
  /** Damaged records the Human marked for removal; they are never retainable, so this only ever removes. */
  readonly removals: readonly AgentTeamToolGrantRef[]
}

const emptyDraft = (retains: readonly AgentTeamToolGrantRef[]): ToolDraft => ({ touched: false, retains, grants: [], removals: [] })

const savedGrants = (saved: AgentTeamSavedToolSelection): readonly { readonly grantRef: AgentTeamToolGrantRef; readonly name: string }[] =>
  [...saved.grants, ...('legacyGrants' in saved ? saved.legacyGrants : [])]

const rowRef = (option: AgentTeamToolCatalogOption): AgentTeamToolGrantRef | undefined =>
  option.kind === 'legacy' || option.kind === 'saved-unavailable' || option.kind === 'corrupt-unavailable' ? option.grantRef : undefined

/** The identity a row is keyed by. A row that carries an identity of its own is keyed by it — a candidate by its
 * `candidateRef`, a token-less row by its `grantRef` — never by the name it displays, because the directory may hold
 * two candidates under one name and they must stay two rows. The two classes without either identity (`required`,
 * `incompatible`) are described only by name plus the source the Host observed, so that is what keys them. */
const rowIdentity = (option: AgentTeamToolCatalogOption): string => {
  switch (option.kind) {
    case 'selectable': return `candidate:${option.candidateRef}`
    case 'legacy':
    case 'saved-unavailable':
    case 'corrupt-unavailable': return `grant:${option.grantRef}`
    case 'required': return `required:${option.name}`
    case 'incompatible': {
      const source = option.observedSource
      const origin = source.kind === 'baseline'
        ? `baseline:${source.presetId}:${source.pluginEntryId}`
        : source.kind === 'global' ? `global:${source.pluginEntryId}` : `pool:${source.rowId}`
      return `incompatible:${option.name}:${origin}`
    }
  }
}

/** Row keys for one read, disambiguated by occurrence: two rows identical in every field the Host proved are
 * interchangeable, so their arrival order is the only difference React could ever need to tell them apart — and a
 * collision here would silently merge two rows' state, which is exactly what a same-name directory must not do. Keyed
 * over the whole read, not over the filtered view, so a keyword change never re-keys a surviving row. */
const rowKeys = (options: readonly AgentTeamToolCatalogOption[]): ReadonlyMap<AgentTeamToolCatalogOption, string> => {
  const seen = new Map<string, number>()
  const keys = new Map<AgentTeamToolCatalogOption, string>()
  for (const option of options) {
    const identity = rowIdentity(option)
    const occurrence = seen.get(identity) ?? 0
    seen.set(identity, occurrence + 1)
    keys.set(option, occurrence === 0 ? identity : `${identity}#${occurrence}`)
  }
  return keys
}

/** The grants a Human keeps by identity: every saved grant, damaged records included — their fate is decided only by
 * the explicit removal action, never by a pre-filter that would let an unrelated edit clear them. */
const baselineRetains = (value: AgentTeamMemberToolOptionsContract): readonly AgentTeamToolGrantRef[] =>
  savedGrants(value.saved).map(grant => grant.grantRef)

/** The damaged records this read projects; the C0 replace cannot retain one, so each must be explicitly decided. */
const corruptRefsOf = (value: AgentTeamMemberToolOptionsContract): readonly AgentTeamToolGrantRef[] =>
  value.options.flatMap(option => option.kind === 'corrupt-unavailable' ? [option.grantRef] : [])

/** The saved grants this read projects as rows: a token-less row by its own `grantRef`, and a `selectable` row by the
 * Host's explicit link on that row. Both are grants the Human can see, so a same-name displacement may touch them; a
 * saved grant with no projecting row at all is invisible here and is never controlled through a same-named candidate. */
const projectedRetainRefs = (value: AgentTeamMemberToolOptionsContract): ReadonlySet<AgentTeamToolGrantRef> =>
  new Set(value.options.flatMap(option => option.kind === 'legacy' || option.kind === 'saved-unavailable'
    ? [option.grantRef]
    : option.kind === 'selectable' && option.savedGrantRef !== undefined ? [option.savedGrantRef] : []))

/** A `selectable` row stands for a saved grant only when the Host links it on the row itself. The Client never guesses
 * that binding from the top-level saved set: an unprojected saved grant is a Host-side (M3b) gap, not a Client guess. */
const heldRefFor = (option: Extract<AgentTeamToolCatalogOption, { kind: 'selectable' }>): AgentTeamToolGrantRef | undefined =>
  option.savedGrantRef

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && [...left].sort().join('\u0000') === [...right].sort().join('\u0000')

/**
 * The unified tool area of the edit-Agent dialog: one read of the Host's catalog, one identity-keyed draft, and the
 * narrow submission built from it under the C0 contract. Three facts never merge here — what the Human saved (`saved`,
 * proven grants and adopted legacy intent), what the current Agent is known to carry (`effective`), and whether the
 * saved selection has been applied (`application`).
 *
 * Only `selectable` rows can be newly granted; `legacy` and `saved-unavailable` rows keep or drop the grant they
 * already hold, `required` rows are never a revocable choice, and a `corrupt-unavailable` record carries an explicit
 * removal action instead of a checkbox. Keeping rows are submitted as a `replace` intent, which is also how an omitted
 * row is removed; "restore the current baseline defaults" is a separate explicit action with its own intent.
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
  const [draft, setDraft] = useState<ToolDraft>(() => emptyDraft([]))
  const [feedback, setFeedback] = useState<ToolSubmitFeedback>()
  const lastOutcome = useRef<AgentTeamSubmitMemberToolSelectionResult>()
  /** The outcome the wrapped submission last recorded. Read through a call: the ref is written inside that callback. */
  const settledOutcome = (): AgentTeamSubmitMemberToolSelectionResult | undefined => lastOutcome.current

  /**
   * The read freshness controller (4b.1a): reads are grouped by a **reader epoch** and ordered by a monotone
   * **generation** inside it. The epoch advances only when the dialog's reader identity truly changes — a different
   * Member, Workspace, or options loader — never on an unrelated render, whose `reader.current` stays value-equal; a
   * save's own feedback/draft/saving rerenders must not retire the authoritative re-read they trigger. Only the
   * latest-issued generation of the current epoch may land its outcome, success and failure alike, so an out-of-order
   * older answer is dropped whole. The epoch's cleanup retires it explicitly — unmount or a real identity switch ends
   * every outstanding generation of the departing reader, rather than relying on React ignoring the setState — and a
   * Member switch restarts from the loading face, so one Member's catalog is never shown for another. The draft keeps
   * the token the Human clicked: no read, stale or fresh, rewrites it.
   */
  const readGeneration = useRef(0)
  const readerEpoch = useRef(0)
  const reader = useRef({ memberId, workspaceId, memberToolOptions })
  if (reader.current.memberId !== memberId || reader.current.workspaceId !== workspaceId || reader.current.memberToolOptions !== memberToolOptions) {
    // A real identity switch retires the departing reader's epoch; every generation it still owes is dead on landing.
    readGeneration.current += 1
    readerEpoch.current += 1
    reader.current = { memberId, workspaceId, memberToolOptions }
  }
  const read = useCallback((): Promise<void> => {
    const generation = (readGeneration.current += 1)
    const epoch = readerEpoch.current
    const issuer = reader.current
    return (async () => {
      try {
        const result = await issuer.memberToolOptions({ memberId: issuer.memberId })
        if (readerEpoch.current !== epoch || readGeneration.current !== generation) return
        setProjection(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', message: result.error.message })
      } catch (cause) {
        if (readerEpoch.current !== epoch || readGeneration.current !== generation) return
        // A rejected read (a transport that died mid-call) is the same retryable failure as an answered one: the field
        // must not stay on "loading" for either, and the version it never read is what the save button waits for.
        setProjection({ kind: 'failed', message: cause instanceof Error ? cause.message : String(cause) })
      }
    })()
  }, [])
  // The epoch's own lifecycle: an identity switch retires the departing reader's outstanding generations and restarts
  // from the loading face (the stale draft rides untouched until this Member's first read retires it — it is never
  // shown, because the loading face replaces the rows); unmount retires too, so no landing can even race a live render.
  const mountedReader = useRef(false)
  useEffect(() => {
    if (mountedReader.current) {
      readGeneration.current += 1
      readerEpoch.current += 1
      setProjection({ kind: 'loading' })
    }
    mountedReader.current = true
    read()
    return () => {
      readGeneration.current += 1
      readerEpoch.current += 1
    }
  }, [memberId, workspaceId, memberToolOptions, read])
  // The Host's real catalog invalidation channel (M4b.1b): pool publish, removal, and definition invalidation advance
  // the Host-owned `toolCatalogEpoch` and wake exactly the `{ kind: 'tool-catalog' }` scope — carrying no payload, so
  // a wake means re-read. The workspace and presence scopes are other domains' channels and never move this field's
  // catalog again: a tool invalidation is Host-atomic and needs no proxy wake. A failed stream is kept honest the way
  // any other read failure is — it becomes this field's failed face through the read's own error, never a silent
  // assumption that the open catalog is still current.
  useEffect(() => subscribeChanges({ kind: 'tool-catalog' }, () => {
    // Both arms of a failed stream re-read: the baseline of the recovered stream answers the wake the failure
    // swallowed, and a failed dispatch is an invalidation the dialog must not ride silently — the read itself
    // decides what the dialog faces, and its failure lands as the field's own failed face, not a stale catalog.
    void read()
  }), [subscribeChanges, read])
  // Only a read retires a draft: the rows follow the saved selection until the Human edits them, and follow again
  // after every completed submission — never an optimistic guess about what the Host accepted. A read never rewrites a
  // token the Human already clicked: the draft keeps the credential it was built from and lets the Host refuse it.
  useEffect(() => {
    if (projection.kind !== 'ready') return
    const value = projection.value
    setDraft(previous => previous.touched ? previous : emptyDraft(baselineRetains(value)))
  }, [projection])

  const readyValue = projection.kind === 'ready' ? projection.value : undefined
  const grantsByCandidate = new Map(draft.grants.map(grant => [grant.candidateRef, grant] as const))
  /** A `selectable` row's standing link to a saved grant, keyed by the row's own candidate identity. */
  const heldRefs = new Map<AgentTeamToolCandidateRef, AgentTeamToolGrantRef>()
  if (readyValue !== undefined) for (const option of readyValue.options) {
    if (option.kind !== 'selectable') continue
    const held = heldRefFor(option)
    if (held !== undefined) heldRefs.set(option.candidateRef, held)
  }
  /** Draft grants whose candidate the current catalog no longer carries: kept visible and removable, never silently saved. */
  const vanishedGrants = readyValue === undefined ? [] : draft.grants.filter(grant =>
    !readyValue.options.some(option => option.kind === 'selectable' && option.candidateRef === grant.candidateRef))
  /** Saved grants of one name that no visible token-less row projects: a candidate row cannot bind to them, so a
 * same-name payload that kept one while granting the other would only be refused by the Host. */
const unlinkedSameNameRefs = (value: AgentTeamMemberToolOptionsContract, name: string): readonly AgentTeamToolGrantRef[] => {
  const visible = projectedRetainRefs(value)
  return savedGrants(value.saved).filter(grant => grant.name === name && !visible.has(grant.grantRef)).map(grant => grant.grantRef)
}

/** Damaged records the Human has not explicitly decided: a C0 `replace` cannot retain one, so until each carries an
   * explicit removal no submission may leave this dialog — an unrelated edit must never clear them as a side effect. */
  const corruptHoldsSave = readyValue === undefined
    ? []
    : corruptRefsOf(readyValue).filter(ref => !draft.removals.includes(ref))
  /** Clicked candidates whose name still carries a saved grant no visible row projects: the click keeps its token, but
   * the dialog explains the missing Host link and holds the submission instead of shipping a doomed same-name payload. */
  const blockedGrants = readyValue === undefined ? [] : draft.grants.filter(grant => {
    const row = readyValue.options.find(option => option.kind === 'selectable' && option.candidateRef === grant.candidateRef)
    if (row === undefined || row.kind !== 'selectable' || row.savedGrantRef !== undefined) return false
    // A same-name grant the Human is explicitly removing in this very submission leaves no conflict behind.
    const undecided = unlinkedSameNameRefs(readyValue, row.name).filter(ref => !draft.removals.includes(ref))
    return undecided.length > 0
  })
  const blockedCandidates = new Set(blockedGrants.map(grant => grant.candidateRef))
  const dirty = draft.touched && readyValue !== undefined && (
    !sameSet(draft.retains, baselineRetains(readyValue)) || draft.grants.length > 0 || draft.removals.length > 0)

  /**
   * The narrow payload's intent. Every kept grant is a `retain` of its own `grantRef`; every newly authorized object is
   * a `grant` with the token the Human clicked; an omitted row is removed by omission, and an empty selection is an
   * explicit clear of the manageable grants — never a hidden "restore the defaults". `undefined` means no submittable
   * intent exists yet: a draft grant whose candidate left the catalog holds the whole save.
   */
  const buildIntent = (): AgentTeamToolSelectionIntent | undefined => {
    if (readyValue === undefined || vanishedGrants.length > 0 || corruptHoldsSave.length > 0 || blockedGrants.length > 0) return undefined
    const removed = new Set<string>(draft.removals)
    const damaged = new Set(corruptRefsOf(readyValue))
    // A clicked candidate whose row now carries the Host's explicit link REPLACES that same grant: the clicked token
    // goes out, and the linked ref is left out of the retains. Deriving this from the row's own link — never from a
    // name — is what keeps a same-name payload from carrying both and being refused by the Host.
    const replacedByLink = new Set<string>(readyValue.options.flatMap(option =>
      option.kind === 'selectable' && option.savedGrantRef !== undefined && grantsByCandidate.has(option.candidateRef)
        ? [option.savedGrantRef]
        : []))
    const selected: AgentTeamToolChoice[] = [
      // A damaged record is never retained (the contract forbids it); it reaches the payload only as an omission,
      // and that path is reachable solely after the Human marked its explicit removal above.
      ...draft.retains.filter(ref => !removed.has(ref) && !damaged.has(ref) && !replacedByLink.has(ref)).map(ref => ({ kind: 'retain', grantRef: ref }) as const),
      ...draft.grants.map(grant => ({ kind: 'grant', token: grant.token }) as const),
    ]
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
      // Only an accepted or unchanged answer retires the draft: a refusal or conflict keeps the rows so the Human can
      // retry what they saw. The re-read below brings the Host's own projection — the accepted answer is not the
      // applied answer.
      if (result.value.kind === 'accepted' || result.value.kind === 'unchanged') {
        setDraft(previous => ({ ...previous, touched: false }))
      }
      // The save's authoritative re-read: awaited, so the dialog's save lifecycle stays ordered behind the read that
      // brings the Host's own projection — the accepted answer is not the applied answer.
      await read()
      return result
    },
    onCommitted,
  })

  /** Checking a `selectable` row authorizes **that** row's current object with the token on screen. One name may carry
   * only one definition (the ledger refuses two), so a check also clears every other same-named intent the Human can
   * see — the kept token-less grant and the other same-named candidate's click alike. Unchecking clears only this row:
   * dropping one row is never a reason to drop a neighbour's choice. */
  const toggleSelectable = (option: Extract<AgentTeamToolCatalogOption, { kind: 'selectable' }>, held: AgentTeamToolGrantRef | undefined, next: boolean): void => {
    // Identity decides the draft, and the name decides only which same-named intents this click displaces: a kept grant
    // is its `grantRef`, the newly authorized object is this row's `candidateRef` with the token on screen.
    const sameName = readyValue === undefined ? [] : savedGrants(readyValue.saved).filter(grant => grant.name === option.name).map(grant => grant.grantRef)
    // Only intents the Human can see as rows may be displaced by this click: a saved grant with no projecting row is
    // invisible here and is never controlled through a same-named candidate. A row carrying the Host's own link is one
    // of those visible rows, so the "other same-named row already checked" case is covered by the same set.
    const visible = readyValue === undefined ? new Set<string>() : projectedRetainRefs(readyValue)
    // A check displaces the row's own link plus every visible same-named intent; an uncheck displaces only its own link.
    const ownLink = held === undefined ? [] : [held]
    const displaced = new Set<string>(next ? [...ownLink, ...sameName.filter(ref => visible.has(ref))] : ownLink)
    setDraft(previous => {
      const alreadyGranted = previous.grants.some(grant => grant.candidateRef === option.candidateRef)
      if (!next) {
        return alreadyGranted
          ? { ...previous, touched: true, grants: previous.grants.filter(grant => grant.candidateRef !== option.candidateRef) }
          : { ...previous, touched: true, retains: previous.retains.filter(ref => !displaced.has(ref)) }
      }
      return {
        ...previous,
        touched: true,
        retains: previous.retains.filter(ref => !displaced.has(ref)),
        // A second same-named candidate click is the Human changing their mind, not asking for two grants: the other
        // same-named clicks leave the draft here, before the payload could carry a pair the Host refuses as invalid.
        grants: [...previous.grants.filter(grant => grant.candidateRef !== option.candidateRef && grant.name !== option.name),
          { candidateRef: option.candidateRef, token: option.token, name: option.name }],
      }
    })
  }

  /** Keeping or dropping the grant a token-less row already holds — by its own `grantRef`, never by name. */
  const toggleRetainRow = (option: Extract<AgentTeamToolCatalogOption, { kind: 'legacy' | 'saved-unavailable' }>, next: boolean): void => {
    setDraft(previous => ({
      ...previous,
      touched: true,
      retains: next
        ? (previous.retains.includes(option.grantRef) ? previous.retains : [...previous.retains, option.grantRef])
        : previous.retains.filter(ref => ref !== option.grantRef),
    }))
  }

  /** The explicit removal of a damaged record: opening the dialog writes nothing, and only this click makes the draft
   * dirty — no unrelated edit may clear the record as a side effect. */
  const toggleCorruptRemoval = (option: Extract<AgentTeamToolCatalogOption, { kind: 'corrupt-unavailable' }>, pending: boolean): void => {
    setDraft(previous => ({
      ...previous,
      touched: true,
      removals: pending
        ? (previous.removals.includes(option.grantRef) ? previous.removals : [...previous.removals, option.grantRef])
        : previous.removals.filter(ref => ref !== option.grantRef),
    }))
  }

  /** Dropping a clicked candidate whose catalog row has since vanished: the draft row stays visible until the Human
   * removes it here — nothing clears it as a side effect of an unrelated edit. */
  const dropDraftGrant = (candidate: AgentTeamToolCandidateRef): void => {
    setDraft(previous => ({
      ...previous,
      touched: true,
      grants: previous.grants.filter(grant => grant.candidateRef !== candidate),
    }))
  }

  /** The restore action is its own submission: it never rides the checkbox draft, so it cannot read as that draft's save.
   * A retry of the same restore against the same read reuses the pending request, so an idempotent Host sees one intent. */
  const restoreDefaults = (): void => {
    if (readyValue === undefined || corruptHoldsSave.length > 0) return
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
    draft,
    heldRefs,
    grantsByCandidate,
    toggleSelectable,
    toggleRetainRow,
    toggleCorruptRemoval,
    dropDraftGrant,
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
    /** Restoring is offered only against a read that carries the complete baseline set it would send back, with every
     * damaged record already decided — a restore replaces the whole set and must not decide one for the Human. */
    restoreAvailable: readyValue !== undefined && corruptHoldsSave.length === 0,
    corruptHoldsSave,
    /** Clicked candidates held for a missing Host row link; the dialog holds the save while any of them stands. */
    blockedCandidates,
    /** Draft grants the current catalog can no longer authorize; the dialog holds the save while any of them stands. */
    vanishedGrants,
  }
}

/** One catalog row: its class sentence, its proven evidence, and the control its class actually supports. */
function CatalogRow({ option, checked, held, blocked, pendingRemoval, toggle, removeCorrupt, disabled, t }: {
  readonly option: AgentTeamToolCatalogOption
  readonly checked: boolean
  /** The saved grant this selectable row currently stands for, when it stands for one. */
  readonly held: AgentTeamToolGrantRef | undefined
  /** Whether this clicked row is held for a missing Host link instead of being submitted. */
  readonly blocked: boolean
  readonly pendingRemoval: boolean
  readonly toggle: (next: boolean) => void
  readonly removeCorrupt: (pending: boolean) => void
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const fixed = option.kind === 'required' || option.kind === 'incompatible'
  const reason = option.kind === 'incompatible' ? option.reason.detail : undefined
  // Display evidence is optional by contract: what the running source did not prove renders as its own unknown
  // sentence, never as `"unknown"` dressed up as a name or a version.
  const evidence = toolRowEvidence(option)
  return (
    <div className={createCss.toolOption!} data-tool-row={option.kind}>
      {option.kind === 'corrupt-unavailable'
        ? <span aria-hidden="true" className={css.editHint!}>{'—'}</span>
        : <input
            type="checkbox"
            checked={fixed ? option.kind === 'required' : checked}
            disabled={disabled || fixed}
            aria-label={option.name}
            onChange={event => { toggle(event.currentTarget.checked) }}
          />}
      <span className={createCss.toolText!}>
        <span className={createCss.toolName!}>{option.name}</span>
        <small>{toolDescription(option, t)}</small>
        <small>{t(toolRowKey(option), reason === undefined ? {} : { detail: reason })}</small>
        <small>{`${evidence.pluginName ?? t('toolSourceUnknown')} · ${evidence.pluginVersion ?? t('toolVersionUnknown')}`}</small>
        {held !== undefined && checked && <small>{t('toolsRetainedGrant')}</small>}
        {blocked && <small>{t('toolsNeedsHostLink')}</small>}
        {option.kind === 'corrupt-unavailable' && <>
          <small>{pendingRemoval ? t('toolsCorruptPending') : t('toolsCorruptIdle')}</small>
          {!pendingRemoval && <small>{t('toolsCorruptBlocksSave')}</small>}
          {/* Removal is an explicit, grantRef-located action: the checkbox this class cannot have is replaced by the
              one thing a damaged record does support. */}
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => { removeCorrupt(!pendingRemoval) }}
          >
            {pendingRemoval ? t('toolsRemoveCorruptUndo', { name: option.name }) : t('toolsRemoveCorrupt', { name: option.name })}
          </Button>
        </>}
      </span>
    </div>
  )
}

const tagOrigin = (option: AgentTeamToolCatalogOption | undefined, t: TeamSidebarProps['t']): string | undefined => {
  const identity = option === undefined || option.kind === 'corrupt-unavailable' || option.kind === 'incompatible'
    ? undefined
    : option.sourceIdentity
  if (identity === undefined) return undefined
  switch (identity.kind) {
    case 'baseline': return identity.presetId
    case 'pool': return identity.rowId
    case 'global': return t('toolTagGlobal')
  }
}

/** The unified tool area, its six row classes, and its facts; the states above them belong to the dialog's shared region. */
export function ToolSelectionField({ projection, draft, heldRefs, grantsByCandidate, toggleSelectable, toggleRetainRow, toggleCorruptRemoval, dropDraftGrant, blockedCandidates, disabled, feedback, retry, restoreAvailable, onRestoreDefaults, vanishedGrants, t }: {
  readonly projection: ToolSelectionProjection
  readonly draft: ToolDraft
  readonly heldRefs: ReadonlyMap<AgentTeamToolCandidateRef, AgentTeamToolGrantRef>
  readonly grantsByCandidate: ReadonlyMap<AgentTeamToolCandidateRef, DraftToolGrant>
  readonly toggleSelectable: (option: Extract<AgentTeamToolCatalogOption, { kind: 'selectable' }>, held: AgentTeamToolGrantRef | undefined, next: boolean) => void
  readonly toggleRetainRow: (option: Extract<AgentTeamToolCatalogOption, { kind: 'legacy' | 'saved-unavailable' }>, next: boolean) => void
  readonly toggleCorruptRemoval: (option: Extract<AgentTeamToolCatalogOption, { kind: 'corrupt-unavailable' }>, pending: boolean) => void
  /** Removing a clicked candidate whose catalog row vanished from the current read. */
  readonly dropDraftGrant: (candidate: AgentTeamToolCandidateRef) => void
  readonly disabled: boolean
  readonly feedback: ToolSubmitFeedback | undefined
  readonly retry: () => void
  /** Whether the read this field shows can send back a complete baseline-defaults intent. */
  readonly restoreAvailable: boolean
  /** The explicit, separately-submitted restore action; it never rides the checkbox draft above. */
  readonly onRestoreDefaults: () => void
  /** Clicked candidates held for a missing Host row link; each renders the actionable sentence on its own row. */
  readonly blockedCandidates: ReadonlySet<AgentTeamToolCandidateRef>
  /** Draft grants the current catalog can no longer authorize; each renders its own row and sentence. */
  readonly vanishedGrants: readonly DraftToolGrant[]
  readonly t: TeamSidebarProps['t']
}) {
  // The directory keyword filter (dialog-local); its state lives at the component top, never a conditional branch, so the hook order cannot depend on a read's outcome.
  const [search, setSearch] = useState('')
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
        const saved = savedGrants(value.saved)
        const needle = search.trim().toLowerCase()
        // The keyword matches the sentence on screen — the same translator the row renders, never the raw declaration
        // underneath it, so a Chinese reader cannot see a row whose description they cannot then find.
        const matches = (option: AgentTeamToolCatalogOption): boolean => needle === ''
          || option.name.toLowerCase().includes(needle)
          || toolDescription(option, t).toLowerCase().includes(needle)
        const matchesName = (name: string): boolean => needle === '' || name.toLowerCase().includes(needle)
        // Row keys come from the whole read, not the filtered view: a keyword change must not re-key a row that survives it.
        const keys = rowKeys(value.options)
        const visibleOptions = value.options.filter(matches)
        // Whether the keyword is active yet matches nothing: the readable state is the sentence, never a bare list.
        const noMatches = needle !== ''
          && visibleOptions.length === 0
          && !vanishedGrants.some(grant => matchesName(grant.name))
        return <>
          {value.options.length === 0 && saved.length === 0 && <small className={css.editHint}>{t('toolsEmpty')}</small>}
          {(draft.retains.length > 0 || draft.grants.length > 0 || draft.removals.length > 0) && (() => {
            const retainRows = draft.retains.flatMap(ref => {
              const row = value.options.find(option => option.kind === 'legacy' || option.kind === 'saved-unavailable' ? option.grantRef === ref : option.kind === 'selectable' && option.savedGrantRef === ref)
              const name = row === undefined ? saved.find(grant => grant.grantRef === ref)?.name ?? ref : row.name
              return [{ ref, name, origin: tagOrigin(row, t) }]
            })
            const grantRows = draft.grants.map(grant => {
              const row = value.options.find(option => option.kind === 'selectable' && option.candidateRef === grant.candidateRef)
              return { ref: grant.candidateRef, name: grant.name, origin: tagOrigin(row, t) }
            })
            const removalRows = draft.removals.flatMap(ref => {
              const row = value.options.find(option => option.kind === 'corrupt-unavailable' ? option.grantRef === ref : option.kind === 'selectable' && option.savedGrantRef === ref)
              const name = row === undefined ? saved.find(grant => grant.grantRef === ref)?.name ?? ref : row.name
              return [{ ref, name, origin: tagOrigin(row, t) }]
            })
            return (
              <div className={createCss.toolTags!} role="list" aria-label={t('toolsSelectedTags')}>
                {[...retainRows, ...grantRows, ...removalRows].map(row => {
                  const text = row.origin === undefined ? row.name : `【${row.name} | ${row.origin}】`
                  return (
                    <span key={String(row.ref)} className={createCss.toolTag!} role="listitem">
                      <span className={createCss.toolTagText!}>{text}</span>
                      <button
                        type="button"
                        className={createCss.toolTagRemove!}
                        aria-label={t('toolsTagRemove', { name: text })}
                        disabled={disabled}
                        onClick={() => {
                          if (draft.removals.includes(row.ref as AgentTeamToolGrantRef)) {
                            const corruptRow = value.options.find(option => option.kind === 'corrupt-unavailable' && option.grantRef === row.ref)
                            if (corruptRow !== undefined && corruptRow.kind === 'corrupt-unavailable') toggleCorruptRemoval(corruptRow, false)
                            return
                          }
                          if (draft.grants.some(grant => grant.candidateRef === row.ref)) { dropDraftGrant(row.ref as AgentTeamToolCandidateRef); return }
                          const retainRow = value.options.find(option =>
                            (option.kind === 'legacy' || option.kind === 'saved-unavailable') && option.grantRef === row.ref)
                          if (retainRow !== undefined && (retainRow.kind === 'legacy' || retainRow.kind === 'saved-unavailable')) toggleRetainRow(retainRow, false)
                          else {
                            const selectableRow = value.options.find(option => option.kind === 'selectable' && option.savedGrantRef === row.ref)
                            if (selectableRow !== undefined && selectableRow.kind === 'selectable') toggleSelectable(selectableRow, row.ref as AgentTeamToolGrantRef, false)
                          }
                        }}
                      >×</button>
                    </span>
                  )
                })}
              </div>
            )
          })()}
          <div className={createCss.toolSearch!}>
            <Input
              type="search"
              className={createCss.input!}
              aria-label={t('toolSearchPlaceholder')}
              placeholder={t('toolSearchPlaceholder')}
              value={search}
              disabled={disabled}
              onChange={event => { setSearch(event.currentTarget.value) }}
            />
          </div>
          {noMatches && <small className={css.editHint}>{t('toolsNoMatch')}</small>}
          <div className={createCss.toolPicker!} role="group" aria-label={t('memberTools')}>
            {visibleOptions.map(option => {
              const held = option.kind === 'selectable' ? heldRefs.get(option.candidateRef) : undefined
              const blocked = option.kind === 'selectable' && blockedCandidates.has(option.candidateRef)
              const checked = option.kind === 'selectable'
                ? grantsByCandidate.has(option.candidateRef) || (held !== undefined && draft.retains.includes(held))
                : option.kind === 'legacy' || option.kind === 'saved-unavailable'
                  ? draft.retains.includes(option.grantRef)
                  : false
              return (
                <CatalogRow
                  key={keys.get(option)}
                  option={option}
                  checked={checked}
                  held={held}
                  blocked={blocked}
                  pendingRemoval={option.kind === 'corrupt-unavailable' && draft.removals.includes(option.grantRef)}
                  toggle={next => {
                    if (option.kind === 'selectable') toggleSelectable(option, held, next)
                    else if (option.kind === 'legacy' || option.kind === 'saved-unavailable') toggleRetainRow(option, next)
                  }}
                  removeCorrupt={pending => { if (option.kind === 'corrupt-unavailable') toggleCorruptRemoval(option, pending) }}
                  disabled={disabled}
                  t={t}
                />
              )
            })}
            {vanishedGrants.filter(grant => matchesName(grant.name)).map(grant => (
              <label key={`vanished:${grant.candidateRef}`} className={createCss.toolOption!} data-tool-row="vanished">
                <input
                  type="checkbox"
                  checked
                  disabled={disabled}
                  aria-label={grant.name}
                  onChange={() => { dropDraftGrant(grant.candidateRef) }}
                />
                <span className={createCss.toolText!}>
                  <span className={createCss.toolName!}>{grant.name}</span>
                  <small>{t('toolsCheckedMissing', { name: grant.name })}</small>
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

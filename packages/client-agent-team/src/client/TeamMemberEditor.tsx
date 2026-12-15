import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type {
  AgentTeamClientMemberStatus,
  AgentTeamMemberAdoptedPersonaResult,
  AgentTeamMemberModelApplicationState,
  AgentTeamMemberModelTargetResult,
  AgentTeamModelSelection,
  AgentTeamSubmitMemberModelTargetRequest,
  AgentTeamSubmitMemberModelTargetResult,
} from '@contexera/dsh-agent-team/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { TeamModelCatalog, TeamModelEffortOption, TeamModelProviderGroup, TeamSidebarProps } from './slots.ts'
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import { applicationLocaleKey, echoLocaleKey, pausedRouteKey, submitFeedback, type SubmitFeedback } from './member-model-target-state.ts'
import { ToolSelectionField, useMemberToolSelection } from './TeamMemberToolSelection.tsx'
import { MemberProfileSection } from './profile/MemberProfileSection.tsx'
import { ProfileFieldHelp } from './profile/ProfileModelFields.tsx'
import { SingleMenuField } from './single-menu-field.tsx'
import { mintRequestId } from './requests.ts'
import { useEditDialogSave } from './team-dialog-save.ts'
import createCss from './create.module.css'
import css from './sidebar.module.css'

function modelKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`
}

/** Shared Host catalog: one in-flight read while pending, last good value afterwards; a loader that starts throwing keeps serving that value. */
interface ModelCatalogCache {
  inflight?: Promise<RemoteResult<TeamModelCatalog>>
  value?: TeamModelCatalog
}

const modelCatalogCaches = new WeakMap<TeamSidebarProps['loadModels'], ModelCatalogCache>()

export function peekCatalogGroups(loadModels: TeamSidebarProps['loadModels']): readonly TeamModelProviderGroup[] | undefined {
  return modelCatalogCaches.get(loadModels)?.value?.groups
}

export function sharedCatalog(loadModels: TeamSidebarProps['loadModels']): Promise<RemoteResult<TeamModelCatalog>> {
  const cached = modelCatalogCaches.get(loadModels)
  if (cached?.inflight !== undefined) return cached.inflight
  const next = loadModels()
  const entry = cached ?? {}
  entry.inflight = next
  modelCatalogCaches.set(loadModels, entry)
  const forget = (result: RemoteResult<TeamModelCatalog> | undefined): void => {
    if (modelCatalogCaches.get(loadModels) === entry && entry.inflight === next) {
      delete entry.inflight
      if (result !== undefined && result.ok) entry.value = result.value
    }
  }
  next.then(
    (result) => { forget(result) },
    () => { forget(undefined) },
  )
  return next
}

/** Best-effort warm so pickers open with rows; failures belong to the picker's own error surface. */
export function warmModelCatalog(loadModels: TeamSidebarProps['loadModels']): void {
  try {
    void sharedCatalog(loadModels).catch(() => {
      // The picker that later reads surfaces the failure with its retry entry.
    })
  } catch {
    // Same: a synchronously refused warm leaves no trace; the picker reports it.
  }
}

/**
 * Shared provider/model dropdown for the create and edit forms. Mounts open with the warmed value and revalidate behind it;
 * a refused or failed read with no warmed value renders a retryable error rather than stranding the field on "loading".
 */
/**
 * One pause is three separate lines: the verdict, the Host's own reason, and the
 * recovery line that verdict earns. They stay apart so the page can be asserted on
 * "this cell carries no recovery line" instead of on a sentence nobody split.
 */
function applicationHint(application: AgentTeamMemberModelApplicationState, t: TeamSidebarProps['t']): JSX.Element {
  const route = pausedRouteKey(application)
  const detail = application.kind === 'paused' ? application.detail : undefined
  return (
    <>
      <small className={css.editHint}>{t(applicationLocaleKey(application))}</small>
      {detail === undefined ? null : <small className={css.editHint}>{t('targetAppPausedReason', { detail })}</small>}
      {route === undefined ? null : <small className={css.editHint}>{t(route)}</small>}
    </>
  )
}

export function ModelPickerField({ model, onModelChange, loadModels, disabled, t }: {
  readonly model: AgentTeamModelSelection | undefined
  readonly onModelChange: (choice: AgentTeamModelSelection | undefined) => void
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly disabled: boolean
  readonly t: TeamSidebarProps['t']
}) {
  const [groups, setGroups] = useState<readonly TeamModelProviderGroup[] | undefined>(() => peekCatalogGroups(loadModels))
  const [modelsError, setModelsError] = useState<string>()
  const [reloadToken, setReloadToken] = useState(0)
  useEffect(() => {
    let mounted = true
    let pending: Promise<RemoteResult<TeamModelCatalog>>
    try {
      pending = sharedCatalog(loadModels)
    } catch (error) {
      // A synchronously refused read (an undeclared remote, a dead scope) surfaces as the same retryable failure; last good rows stay rendered.
      setModelsError(error instanceof Error ? error.message : String(error))
      return
    }
    void pending.then(
      (result) => {
        if (!mounted) return
        if (result.ok) {
          setGroups(result.value.groups)
          setModelsError(undefined)
        } else {
          setModelsError(result.error.message)
        }
      },
      (error: unknown) => {
        // A rejected read (a transport that died mid-call) retries like any other failure.
        if (!mounted) return
        setModelsError(error instanceof Error ? error.message : String(error))
      },
    )
    return () => { mounted = false }
  }, [loadModels, reloadToken])

  const items: MenuEntry[] = [{ id: '', label: t('modelFollowDefault') }]
  const byKey = new Map<string, { provider: string; id: string; name: string; efforts: readonly TeamModelEffortOption[] }>()
  for (const group of groups ?? []) {
    items.push({ type: 'label', id: `model-group:${group.id}`, text: group.name })
    for (const entry of group.models) {
      const key = modelKey(group.id, entry.id)
      byKey.set(key, { provider: group.id, id: entry.id, name: entry.name, efforts: entry.reasoning?.efforts ?? [] })
      items.push({ id: key, label: entry.name })
    }
  }
  const selectedModelKey = model === undefined ? '' : modelKey(model.provider, model.model)
  const triggerLabel = model === undefined
    ? t('modelFollowDefault')
    : byKey.get(selectedModelKey)?.name ?? `${model.provider} / ${model.model}`
  // The effort sub-row only makes sense for a pinned model with adapter-exposed
  // efforts; following the Host default inherits the operator's whole selection.
  const efforts = model === undefined ? [] : byKey.get(selectedModelKey)?.efforts ?? []
  const effortItems: MenuEntry[] = [{ id: '', label: t('effortFollowDefault') }, ...efforts.map(effort => ({ id: effort.id, label: effort.name }))]
  const selectedEffort = model?.reasoningEffort ?? ''
  const effortTriggerLabel = model === undefined || selectedEffort === ''
    ? t('effortFollowDefault')
    : efforts.find(effort => effort.id === selectedEffort)?.name ?? selectedEffort

  const modelsStatus = modelsError !== undefined
    ? <p className={css.editHint}>
      <span role="alert">{t('modelsLoadFailed', { message: modelsError })}</span>
      {' '}
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() => { setModelsError(undefined); setReloadToken(token => token + 1) }}
      >
        {t('retry')}
      </Button>
    </p>
    : groups === undefined ? <small className={css.editHint}>{t('modelsLoading')}</small> : undefined

  if (groups === undefined) {
    return <div className={createCss.field}>
      <span>{t('memberModel')}</span>
      {modelsStatus}
    </div>
  }
  return <>
    {modelsStatus !== undefined && <div className={createCss.field}>{modelsStatus}</div>}
    <div className={createCss.modelRow} data-model-row="">
      <SingleMenuField
        label={t('memberModel')}
        items={items}
        selectedId={selectedModelKey}
        valueLabel={triggerLabel}
        disabled={disabled}
        onSelect={key => {
          const choice = byKey.get(key)
          onModelChange(choice === undefined ? undefined : { provider: choice.provider, model: choice.id })
        }}
      />
      {model !== undefined && efforts.length > 0 && <div className={createCss.effortCell}>
        <SingleMenuField
          label={t('reasoningEffort')}
          items={effortItems}
          selectedId={selectedEffort}
          valueLabel={effortTriggerLabel}
          disabled={disabled}
          onSelect={key => {
            onModelChange(key === ''
              ? { provider: model.provider, model: model.model }
              : { provider: model.provider, model: model.model, reasoningEffort: key as NonNullable<AgentTeamModelSelection['reasoningEffort']> })
          }}
        />
      </div>}
    </div>
  </>
}

/** The target projection the open dialog holds: still reading, the accepted facts, or the read's own failure. */
type TargetProjection =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: AgentTeamMemberModelTargetResult }
  | { readonly kind: 'failed'; readonly message: string }

export function AgentEditorDialog({ status, workspaceId, workspaceNameOf, updateMember, memberModelTarget, submitMemberModelTarget, memberProfiles, memberToolOptions, submitMemberToolSelection, memberAdoptedPersona, subscribeChanges, loadModels, onCommitted, onClose, t }: {
  readonly status: AgentTeamClientMemberStatus
  readonly workspaceId: WorkspaceId
  readonly updateMember: TeamSidebarProps['updateMember']
  readonly memberModelTarget: TeamSidebarProps['memberModelTarget']
  readonly submitMemberModelTarget: TeamSidebarProps['submitMemberModelTarget']
  readonly memberProfiles: TeamSidebarProps['memberProfiles']
  readonly workspaceNameOf?: (workspaceId: string) => string | undefined
  readonly memberToolOptions: TeamSidebarProps['memberToolOptions']
  readonly submitMemberToolSelection: TeamSidebarProps['submitMemberToolSelection']
  readonly memberAdoptedPersona: TeamSidebarProps['memberAdoptedPersona']
  readonly subscribeChanges: TeamSidebarProps['subscribeChanges']
  readonly loadModels: TeamSidebarProps['loadModels']
  readonly onCommitted: () => Promise<void> | void
  readonly onClose: () => void
  readonly t: TeamSidebarProps['t']
}) {
  const memberId = status.member.memberId
  const helpId = useId()
  const [handle, setHandle] = useState(status.member.handle)
  const [description, setDescription] = useState(status.member.description)
  const personaBoxRef = useRef<HTMLTextAreaElement | null>(null)
  const [model, setModel] = useState<AgentTeamModelSelection | undefined>(status.member.model)
  /** Whether the Human has taken the model field over; until then it follows the accepted target. */
  const [modelTouched, setModelTouched] = useState(false)
  const [projection, setProjection] = useState<TargetProjection>({ kind: 'loading' })
  const [feedback, setFeedback] = useState<SubmitFeedback>()
  const [notice, setNotice] = useState<string>()
  const lastOutcome = useRef<AgentTeamSubmitMemberModelTargetResult>()
  /** The outcome the wrapped submission last recorded. Read through a call: the ref is written inside that callback, which this flow cannot see. */
  const settledOutcome = (): AgentTeamSubmitMemberModelTargetResult | undefined => lastOutcome.current

  const readTarget = useCallback(async (): Promise<void> => {
    try {
      const result = await memberModelTarget({ memberId, workspaceId })
      setProjection(result.ok ? { kind: 'ready', value: result.value } : { kind: 'failed', message: result.error.message })
    } catch (cause) {
      // A rejected read (a transport that died mid-call) is the same retryable failure as an answered one: the field
      // must not stay on "loading" for either, and the version it never read is what the save button waits for.
      setProjection({ kind: 'failed', message: cause instanceof Error ? cause.message : String(cause) })
    }
  }, [memberModelTarget, memberId, workspaceId])
  useEffect(() => { void readTarget() }, [readTarget])
  // The caption compares the paragraph in this box with the persona the adopted Profile records; a missing or failed
  // answer renders nothing rather than guessing where the text came from.
  const [adoptedPersona, setAdoptedPersona] = useState<AgentTeamMemberAdoptedPersonaResult>()
  useEffect(() => {
    let live = true
    void memberAdoptedPersona({ workspaceId, memberId }).then(result => {
      if (live && result.ok) setAdoptedPersona(result.value)
    }, () => { /* A failed read leaves the caption absent; the box still shows the effective description. */ })
    return () => { live = false }
  }, [memberAdoptedPersona, memberId, workspaceId])
  const personaSource = adoptedPersona === undefined || adoptedPersona.kind !== 'found'
    ? undefined
    : description.trim() !== adoptedPersona.persona.trim()
      ? t('memberPersonaSourceEdited')
      : adoptedPersona.version === undefined
        ? t('memberPersonaSourceProfileNoVersion', { name: adoptedPersona.profileName })
        : t('memberPersonaSourceProfile', { name: adoptedPersona.profileName, version: String(adoptedPersona.version) })
  // The echo and the application state move with the Workspace-scope invalidation stream and carry no payload, so a
  // wake means re-read: no other channel can turn a pending echo into a confirmed one.
  useEffect(() => subscribeChanges({ kind: 'workspace', workspaceId }, update => {
    if (update.type === 'failed') {
      setNotice(update.message)
      return
    }
    setNotice(undefined)
    void readTarget()
  }), [subscribeChanges, readTarget, workspaceId])
  // Only a read retires an echo: the field follows the accepted target until the Human edits it, and follows again
  // after every completed submission (so a later accepted target is shown, never an optimistic guess).
  useEffect(() => {
    if (!modelTouched && projection.kind === 'ready') setModel(projection.value.target ?? undefined)
  }, [projection, modelTouched])

  /** Whether this submission wrote a target; a submission that did keeps the dialog open on the target's own states. */
  const targetWritten = useRef(false)
  /** Same for a tool selection: its saved/effective/application states are the point, so the dialog stays open on them. */
  const toolsWritten = useRef(false)
  const fieldSave = useEditDialogSave({
    save: updateMember,
    onCommitted,
    onClose: () => { if (!targetWritten.current && !toolsWritten.current) onClose() },
  })
  const targetSave = useEditDialogSave<AgentTeamSubmitMemberModelTargetRequest>({
    save: async request => {
      const result = await submitMemberModelTarget(request)
      lastOutcome.current = result.ok ? result.value : undefined
      // A business refusal rides the result variant, so it is feedback; only a thrown error reaches the hook's own
      // transport-error line. Neither branch is optimistic: what the projection says next is what the dialog shows.
      setFeedback(result.ok ? submitFeedback(result.value) : undefined)
      setModelTouched(false)
      await readTarget()
      return result
    },
    onCommitted,
  })

  const baselineModel = projection.kind === 'ready' ? projection.value.target ?? undefined : status.member.model
  const fieldsDirty = handle.trim() !== status.member.handle || description.trim() !== status.member.description
  const modelDirty = !sameModel(model, baselineModel)
  const tools = useMemberToolSelection({
    memberId,
    workspaceId,
    memberToolOptions,
    submitMemberToolSelection,
    subscribeChanges,
    onCommitted,
  })
  const saving = fieldSave.saving || targetSave.saving || tools.toolSave.saving
  // A model change with no readable version has nothing to fence with, so it is not submittable while the read stands failed.
  const targetUnavailable = modelDirty && projection.kind !== 'ready'
  // Same for a tool draft: the narrow submission fences on `saved.version` and needs this read's tokens.
  // A clicked candidate the catalog can no longer authorize holds the whole tools submission: the button stays off
  // and the row says why, instead of an enabled button whose click does nothing. An undecided damaged record holds
  // the save only while a tool `replace` would actually leave this dialog — a field-only write never touches the
  // selection, so it must not be hijacked into deciding the record's fate.
  const toolsUnavailable = (tools.dirty && (!tools.ready || tools.corruptHoldsSave.length > 0)) || tools.vanishedGrants.length > 0
    || tools.blockedCandidates.size > 0
  const dirty = fieldsDirty || modelDirty || tools.dirty
  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const normalizedHandle = handle.trim()
    const normalizedDescription = description.trim()
    if (saving || !dirty || normalizedHandle.length === 0 || targetUnavailable || toolsUnavailable) return
    targetWritten.current = false
    toolsWritten.current = false
    if (tools.dirty && tools.ready) {
      const intent = tools.buildIntent()
      const expectedSelectionVersion = tools.savedVersion
      if (intent === undefined || intent.kind !== 'replace' || expectedSelectionVersion === undefined) return
      toolsWritten.current = true
      await tools.toolSave.save(previous => previous !== undefined && previous.memberId === memberId
        && previous.expectedSelectionVersion === expectedSelectionVersion
        && JSON.stringify(previous.intent) === JSON.stringify(intent) ? previous : {
        requestId: mintRequestId(),
        memberId,
        expectedSelectionVersion,
        intent,
      })
      // A refused or conflicted selection holds the whole submission: the dialog stays on the tools' own feedback.
      const outcome = tools.settledOutcome()
      if (outcome === undefined || outcome.kind === 'conflict' || outcome.kind === 'rejected') return
    }
    if (modelDirty && projection.kind === 'ready') {
      const expectedTargetVersion = projection.value.targetVersion
      targetWritten.current = true
      lastOutcome.current = undefined
      await targetSave.save(previous => previous !== undefined && previous.memberId === memberId
        && sameModel(previous.model, model)
        && previous.expectedTargetVersion === expectedTargetVersion ? previous : {
        requestId: mintRequestId(),
        memberId,
        // The narrow interface carries the target and the version it was read at — never a handle or description.
        // Following the Host default is a target too, so it says `null` rather than omitting the field.
        model: model ?? null,
        expectedTargetVersion,
      })
      // A refused or conflicted target keeps the dialog on its own feedback; the other fields wait for that to settle.
      const outcome = settledOutcome()
      if (outcome === undefined || outcome.kind === 'conflict' || outcome.kind === 'rejected') return
    }
    if (!fieldsDirty) return
    await fieldSave.save(previous => previous !== undefined && previous.memberId === memberId
      && previous.handle === normalizedHandle && previous.description === normalizedDescription ? previous : {
      requestId: mintRequestId(),
      memberId,
      handle: normalizedHandle,
      description: normalizedDescription,
      // The target is written only through the narrow submission above, so this payload never carries a model;
      // capabilities stay absent so a Remote-written override is left alone.
    })
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`${t('memberDetailTitle')} · @${status.member.handle}`}
      closeLabel={t('close')}
      className={createCss.editorDialog!}
      contentClassName={createCss.dialogContent!}
      footer={<><Button variant="outline" disabled={saving} onClick={onClose}>{t('cancel')}</Button><Button type="submit" form="team-agent-edit-form" variant="primary" disabled={saving || !dirty || handle.trim().length === 0 || targetUnavailable || toolsUnavailable}>{saving ? t('editSaving') : t('editSave')}</Button></>}
    >
      <form id="team-agent-edit-form" className={createCss.editorGrid} onSubmit={event => { void submit(event) }}>
      <div className={createCss.editorPane} data-editor-pane="left">
          <label className={createCss.field}>
            <span>{t('agentName')}</span>
            <Input className={createCss.input!} value={handle} onChange={event => { setHandle(event.target.value); fieldSave.invalidate(); targetSave.invalidate() }} disabled={saving} data-modal-autofocus />
          </label>
          <label className={createCss.field}>
            <span>{t('agentDescription')}{t('optionalSuffix')}</span>
            <textarea className={createCss.personaField} ref={personaBoxRef} value={description} placeholder={t('agentDescriptionPlaceholder')} onChange={event => { setDescription(event.target.value); fieldSave.invalidate(); targetSave.invalidate() }} disabled={saving} />
          </label>
          <p className={css.editHint}>{t('agentPersonaHint')}<ProfileFieldHelp help={t('agentPersonaHelp')} id={`${helpId}-persona-help`} /></p>
          {personaSource !== undefined && <small className={css.editHint} data-persona-source="">{personaSource}</small>}
          <ModelPickerField model={model} onModelChange={choice => { fieldSave.invalidate(); targetSave.invalidate(); setModelTouched(true); setModel(choice) }} loadModels={loadModels} disabled={saving} t={t} />
          {fieldSave.error !== undefined && <p className={createCss.error} role="alert">{fieldSave.error}</p>}
          {targetSave.error !== undefined && <p className={createCss.error} role="alert">{targetSave.error}</p>}
          <ToolSelectionField projection={tools.projection} draft={tools.draft} heldRefs={tools.heldRefs} grantsByCandidate={tools.grantsByCandidate} toggleSelectable={tools.toggleSelectable} toggleRetainRow={tools.toggleRetainRow} toggleCorruptRemoval={tools.toggleCorruptRemoval} dropDraftGrant={tools.dropDraftGrant} blockedCandidates={tools.blockedCandidates} disabled={saving} feedback={tools.feedback} retry={tools.retry} restoreAvailable={tools.restoreAvailable} onRestoreDefaults={tools.restoreDefaults} vanishedGrants={tools.vanishedGrants} t={t} />
          {tools.toolSave.error !== undefined && <p className={createCss.error} role="alert">{tools.toolSave.error}</p>}
        </div>
        <div className={createCss.editorPane} data-editor-pane="right">
          <div className={createCss.field} data-team-model-target>
            {projection.kind === 'loading' && <small className={css.editHint}>{t('targetLoading')}</small>}
            {projection.kind === 'failed' && (
              <p className={css.editHint}>
                <span role="alert">{t('targetLoadFailed', { message: projection.message })}</span>
                {' '}
                <Button size="sm" variant="outline" disabled={saving} onClick={() => { void readTarget() }}>{t('retry')}</Button>
              </p>
            )}
            {projection.kind === 'ready' && <>
              {applicationHint(projection.value.application, t)}
              <small className={css.editHint}>{t(echoLocaleKey(projection.value.echo))}</small>
            </>}
            {feedback !== undefined && feedback.severity === 'success' && <p role="status" className={css.editHint}>{t(feedback.key)}</p>}
            {feedback !== undefined && feedback.severity === 'conflict' && <>
              <p role="status" className={css.editHint}>{t(feedback.key)}</p>
              <p className={css.editHint}>{t('targetConflictCurrent', {
                target: feedback.currentTarget === null || feedback.currentTarget === undefined
                  ? t('modelFollowDefault')
                  : `${feedback.currentTarget.provider} / ${feedback.currentTarget.model}`,
                version: String(feedback.currentTargetVersion ?? ''),
              })}</p>
            </>}
            {feedback !== undefined && feedback.severity === 'rejection' && <p role="alert" className={createCss.error}>{t(feedback.key)}</p>}
            {notice !== undefined && <p role="alert" className={createCss.error}>{notice}</p>}
          </div>
          <MemberProfileSection service={memberProfiles} memberId={memberId} workspaceId={workspaceId} loadModels={loadModels} subscribeChanges={subscribeChanges} onEditPersona={() => { personaBoxRef.current?.focus() }} {...(workspaceNameOf === undefined ? {} : { workspaceNameOf })} t={t} />
        </div>
      </form>
    </Modal>
  )
}

export function sameModel(left: AgentTeamModelSelection | null | undefined, right: AgentTeamModelSelection | null | undefined): boolean {
  // `null` and an absent field both mean "no override", so they are the same
  // state even though the update request distinguishes them.
  if (left === undefined || left === null) return right === undefined || right === null
  if (right === undefined || right === null) return false
  return left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort
}

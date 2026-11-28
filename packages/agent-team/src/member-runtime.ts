/**
 * Per-Member runtime state split out of the Host service: the maps and methods that must dispose together across activation, edit, suspend, and removal (tool-policy restriction, private skill mounts, capability warnings, private-memory provisioning). Host-side by design: the turn-boundary wait subscribes to Host-level agent events. The service keeps orchestration (ledger, handles, notifications, recovery).
 * @module @contexera/dsh-agent-team/member-runtime
 */

import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import type {
  AgentTeamAgentMember,
  AgentTeamCapabilityWarning,
  AgentTeamMemberCapabilities,
  AgentTeamMemberId,
} from './types.ts'
import * as memberSkills from './member-skills.ts'
import type { MemberSkillProviderMount } from './member-skills.ts'
import { declarationDigestOf } from './tool-adoption-resolver.ts'
import type { WorkspaceExecutionKey } from './workspace-execution-owners.ts'
import { synthesizeProfile } from './profile/profile-synthesis.ts'
import type { AgentTeamProfileRevision } from './types/profile.ts'

/** Result of waiting for a turn boundary: `waited` if a running turn had to finish first, `idle` if the Member was already between turns. */
export type TurnBoundary = 'waited' | 'idle'

/** Read-only core skills shipped beside the preset (meta skill first: its description routes skill-management work to itself), resolved from this module's emitted location so it follows the installed plugin. */
const BUNDLED_SKILLS_DIRECTORY = resolve(dirname(fileURLToPath(import.meta.url)), '../core-skills')

/** Model-facing capabilities every Team-enabled preset must publish. */
export const AGENT_TEAM_TOOL_NAMES = Object.freeze([
  'team_inbox',
  'team_thread',
  'team_attention',
  'team_message',
  'team_dm',
  'team_task',
  'team_view',
  'team_member_manage',
  'team_memory',
] as const)

/** Copy a Remote-supplied capability overlay into owned frozen storage. */
export function deepCopyCapabilities(capabilities: AgentTeamMemberCapabilities): AgentTeamMemberCapabilities {
  const copyAllow = (allow: readonly string[] | undefined): { allow?: readonly string[] } =>
    allow === undefined ? {} : { allow: [...allow] }
  return {
    ...(capabilities.tools === undefined ? {} : { tools: copyAllow(capabilities.tools.allow) }),
    ...(capabilities.skills === undefined ? {} : { skills: copyAllow(capabilities.skills.allow) }),
  }
}

/** Directory segment for a Member's private memory. The `member:<uuid>` ref must never appear in a path: Windows rejects `:` in a path segment (NTFS reads it as an Alternate Data Stream separator). */
export function memberMemoryDirectoryName(memberId: AgentTeamMemberId): string {
  return memberId.replaceAll(':', '-')
}

/** The sanitized absolute private-memory path for one Member, regardless of what the ledger recorded. */
export function memberMemoryDirectoryPath(member: Pick<AgentTeamAgentMember, 'memberId' | 'privateMemoryPath'>): string {
  // Only the recorded final segment can carry the ledger's member-identity colon, so only it is rewritten. A Windows drive-letter colon is not an identity and must survive: a colon-free final segment keeps the recorded path verbatim.
  const separator = Math.max(member.privateMemoryPath.lastIndexOf('/'), member.privateMemoryPath.lastIndexOf('\\'))
  const finalSegment = separator === -1 ? member.privateMemoryPath : member.privateMemoryPath.slice(separator + 1)
  if (!finalSegment.includes(':')) return member.privateMemoryPath
  const prefix = separator === -1 ? '' : member.privateMemoryPath.slice(0, separator + 1)
  return prefix + memberMemoryDirectoryName(member.memberId)
}

/** Everything the runtime needs from its owning Host service. */
export interface MemberRuntimeDeps {
  /** Host context for agent events, tool schemas, and the workspace registry. */
  readonly ctx: Context
  /** Explicit optional definitions; absence keeps the baseline-only policy. */
  readonly optionalDefinitions?: (memberId: AgentTeamMemberId, scope: ScopeKey) => ReadonlyMap<string, ToolDefinition>
  readonly savedGrants?: (memberId: AgentTeamMemberId) => readonly { readonly name: string; readonly declarationDigest: string }[]
  readonly selectionInstalled?: (memberId: AgentTeamMemberId, scope: ScopeKey) => boolean
  /** Agent ids with a turn in flight; shared by reference with the service. */
  readonly runningAgents: ReadonlySet<SessionId>
}

/** Everything one execution address owns. The guard and prompt closures capture this record, so a successor scope's allow-list never reaches the previous scope's decisions. */
interface OwnedCapabilities {
  readonly memberId: AgentTeamMemberId
  readonly scope: ScopeKey | undefined
  readonly bindings: ReadonlyMap<string, ToolDefinition>
  restriction?: () => void
  guards?: Array<() => void>
  /** The allow-list enforced behind `restriction`: the rollback source when a swap fails, so a failed apply never leaves the address less restricted. */
  allow?: readonly string[]
  /** Capability intent the live surface is known to reflect: presence is the proof, and a stored `undefined` means applied with no capabilities. Never persisted; absent when unprovable, so an unknown surface re-applies. */
  applied?: { readonly capabilities: AgentTeamMemberCapabilities | undefined }
  /** Capability warnings, recomputed at every activation and never persisted: stored ones would lie after a Host restart or a Harness upgrade that renames tools. */
  warnings?: readonly AgentTeamCapabilityWarning[]
  skillMount?: MemberSkillProviderMount
}

/** Index key for one address: the two values that name an execution, never an object identity — a caller's same-value copy is the same address. */
const addressOf = (key: WorkspaceExecutionKey): string => JSON.stringify([key.memberId, key.workspaceId])

export class MemberRuntime {
  /** Capability state per execution address, released with its Member; the Member id rides in the record so a global exit can enumerate its addresses without decoding a key. */
  private readonly capabilities = new Map<string, OwnedCapabilities>()
  private readonly profileRevisions = new Map<AgentTeamMemberId, AgentTeamProfileRevision>()

  constructor(private readonly deps: MemberRuntimeDeps) {}

  profileRevisionFor(memberId: AgentTeamMemberId): AgentTeamProfileRevision | undefined {
    return this.profileRevisions.get(memberId)
  }

  refreshProfileRevision(member: AgentTeamAgentMember): AgentTeamProfileRevision {
    const revision = synthesizeProfile({
      memberId: member.memberId, presetId: member.presetId,
      ...(member.model === undefined ? {} : { model: member.model }),
      ...(member.capabilities === undefined ? {} : { capabilities: member.capabilities }),
    })
    this.profileRevisions.set(member.memberId, revision)
    return revision
  }

  /** One address's live capability warnings, if any; runtime-derived, never persisted. */
  capabilityWarningsFor(key: WorkspaceExecutionKey): readonly AgentTeamCapabilityWarning[] | undefined {
    return this.capabilities.get(addressOf(key))?.warnings
  }

  /** Restrict every Member to its preset tools; a stored allow-list can only narrow them, retaining Team tools and `working_directory`. Returns the scope the live registration now describes, which is the identity a caller must present to have that registration cleaned up. */
  applyMemberToolPolicy(agentCtx: Context, member: AgentTeamAgentMember, key: WorkspaceExecutionKey): ScopeKey | undefined {
    this.refreshProfileRevision(member)
    const scope = scopeOf(agentCtx)
    // The cached bindings are a description of the surface of the scope that built them, and the execution guard and prompt filter are registered on that scope alone: bindings that outlived their own Agent (an activation that failed or rolled back after mounting them) must never be adopted by the next Agent, whose own scope would otherwise keep none of the Team's guards.
    const cached = this.capabilities.get(addressOf(key))
    const owned = cached !== undefined && scope !== undefined && cached.scope === scope
      ? cached
      : this.installCapabilities(agentCtx, key)
    const configured = member.capabilities?.tools?.allow
    // Drop unknown names instead of failing activation: a Harness upgrade renaming a tool must not make the Member unavailable. The warning carries the known-name digest for diagnosing drift.
    const known = [...owned.bindings.keys()]
    const knownSet = new Set(known)
    const preUnified = member.toolSelection?.authority !== 'unified'
    const dropped = preUnified ? (configured ?? []).filter(name => !knownSet.has(name)) : []
    this.setCapabilityWarnings(owned, dropped.map(name => ({ name, knownNames: known })))
    // The old allow-list is authoritative only before adoption: a unified Member's revocable rows arrive
    // through optionalDefinitions, while fixed Team/directory tools stay here.
    const allow = [...new Set([
      ...preUnified ? (configured ?? known).filter(name => knownSet.has(name)) : [],
      ...AGENT_TEAM_TOOL_NAMES,
      // An allow-list narrows capability, not the checkout the Member works in, so `working_directory` survives like the Team tools.
      ...knownSet.has('working_directory') ? ['working_directory'] : [],
    ])]
    // `tools.restrict()` requires a scoped context and rejects names outside the inherited surface; either error fails only this Member's activation.
    const dispose = agentCtx.tools.restrict({ allow })
    owned.restriction = dispose
    owned.allow = Object.freeze([...allow])
    return scope
  }

  private memberToolBindingsOf(agentCtx: Context): ReadonlyMap<string, ToolDefinition> {
    const scope = scopeOf(agentCtx)
    const presetScope = scope === undefined ? undefined : scopeParentOf(scope)
    if (presetScope === undefined) throw new Error('Member tool policy requires a mounted preset scope')
    const tools = this.deps.ctx.tools
    const bindings = new Map<string, ToolDefinition>()
    for (const { name } of tools.schemas(presetScope)) {
      const definition = tools.get(name, presetScope)
      // The preset view also inherits Host tools. Only its own definitions and
      // the explicitly shared directory tool belong to the Member's baseline.
      if (definition !== undefined && (name === 'working_directory' || definition !== tools.get(name))) {
        bindings.set(name, definition)
      }
    }
    return bindings
  }

  private installCapabilities(agentCtx: Context, key: WorkspaceExecutionKey): OwnedCapabilities {
    const owned: OwnedCapabilities = { memberId: key.memberId, scope: scopeOf(agentCtx), bindings: this.memberToolBindingsOf(agentCtx) }
    this.registerToolGuards(agentCtx, owned)
    this.capabilities.set(addressOf(key), owned)
    return owned
  }

  private registerToolGuards(agentCtx: Context, owned: OwnedCapabilities): void {
    const tools = this.deps.ctx.tools
    const scope = owned.scope
    const bindings = owned.bindings
    const memberId = owned.memberId
    const guards: Array<() => void> = []
    try {
      guards.push(agentCtx.tools.guard(execution => {
        if (execution.agent !== scope) return undefined
        const optional = execution.agent === undefined ? undefined : this.deps.optionalDefinitions?.(memberId, execution.agent)
        const definition = owned.allow?.includes(execution.name)
          ? bindings.get(execution.name) : optional?.get(execution.name)
        if (definition === undefined) return `Tool "${execution.name}" is not declared for this Team Member`
        if (tools.get(execution.name, scope) !== definition) return `Team Member tool replaced: ${execution.name}`
        return undefined
      }))
      guards.push(agentCtx.on('system-prompt/assemble', async (_assembly, context, next) => {
      if (context.scope !== scope) return next()
      const assembly = await next()
      const allow = new Set(owned.allow)
      for (const name of allow) {
        if (tools.get(name, scope) !== bindings.get(name)) throw new Error(`Team Member tool replaced: ${name}`)
      }
      const optional = scope === undefined ? undefined : this.deps.optionalDefinitions?.(memberId, scope)
      for (const [name, definition] of optional ?? []) {
        if (tools.get(name, scope) !== definition) throw new Error(`Team Member optional tool replaced: ${name}`)
        allow.add(name)
      }
      // Reports replaced on declaration-digest mismatch; same-declaration
      // implementation swaps and pending intents are not replacements.
      const installed = scope === undefined || (this.deps.selectionInstalled?.(memberId, scope) ?? true)
      for (const grant of this.deps.savedGrants?.(memberId) ?? []) {
        if (allow.has(grant.name)) continue
        const live = tools.get(grant.name, scope)
        if (live === undefined || !installed || declarationDigestOf(live) === grant.declarationDigest) continue
        throw new Error(`Team Member tool replaced: ${grant.name}`)
      }
      const schemas = new Map(tools.schemas(scope).map(schema => [schema.name, schema]))
      return {
        ...assembly,
        tools: assembly.tools.filter(schema => allow.has(schema.name)).map(schema => {
          const declared = schemas.get(schema.name)
          if (declared === undefined) throw new Error(`Team Member tool unavailable: ${schema.name}`)
          return declared
        }),
      }
      }))
    } catch (error) {
      // Only what this attempt acquired: a failed registration must not leave a guard behind.
      for (const dispose of guards) dispose()
      throw error
    }
    owned.guards = guards
  }

  /** Original preset names reserved against optional-tool replacement. */
  baselineNames(key: WorkspaceExecutionKey): ReadonlySet<string> {
    return new Set([...(this.capabilities.get(addressOf(key))?.bindings.keys() ?? []), ...AGENT_TEAM_TOOL_NAMES, 'working_directory', 'run_code'])
  }

  /** Whether the live surface is known to reflect exactly this capability intent; an absent record never matches. */
  appliedCapabilitiesMatch(key: WorkspaceExecutionKey, capabilities: AgentTeamMemberCapabilities | undefined): boolean {
    const applied = this.capabilities.get(addressOf(key))?.applied
    if (applied === undefined) return false
    return isDeepStrictEqual(applied.capabilities, capabilities)
  }

  /** Record the capability intent the live surface now reflects; callers invoke it only after every effect of the apply succeeded. The input is copied into this address's own record, so a caller mutating its object cannot rewrite what was applied. */
  recordAppliedCapabilities(key: WorkspaceExecutionKey, capabilities: AgentTeamMemberCapabilities | undefined): void {
    this.ownCapabilities(key, undefined).applied = {
      capabilities: capabilities === undefined ? undefined : deepCopyCapabilities(capabilities),
    }
  }

  /** Swaps a live Member's tool policy at a turn boundary: disposes the old restriction, applies the new one, and on failure restores the previous allow-list before rethrowing. The context is the one the caller captured with its handle: looking a live one up after an await would apply the edit to whichever generation holds the address by then. */
  reapplyMemberToolPolicy(member: AgentTeamAgentMember, key: WorkspaceExecutionKey, agentCtx: Context): void {
    const previousAllow = this.capabilities.get(addressOf(key))?.allow
    this.releaseMemberToolPolicy(key)
    try {
      this.applyMemberToolPolicy(agentCtx, member, key)
    } catch (error) {
      if (previousAllow !== undefined) this.restoreEnforcedToolAllow(key, agentCtx, previousAllow)
      throw error
    }
  }

  /** Puts the previous allow-list back after a failed swap. Warnings are deliberately not restored: they describe the stored configuration's divergence, and the accepted edit is stored even though its apply failed. If the failure precedes derivation (schemas throws), warnings stay empty; the next apply or activation re-derives them. */
  private restoreEnforcedToolAllow(key: WorkspaceExecutionKey, agentCtx: Context, previousAllow: readonly string[]): void {
    try {
      const dispose = agentCtx.tools.restrict({ allow: [...previousAllow] })
      const owned = this.capabilities.get(addressOf(key))
      if (owned === undefined) {
        dispose()
        return
      }
      owned.restriction = dispose
      owned.allow = previousAllow
    } catch (restore) {
      this.deps.ctx.logger.warn(`agent-team: failed to restore the previous tool restriction for member '${key.memberId}' after a failed apply: ${restore instanceof Error ? restore.message : String(restore)}`)
    }
  }

  /** Release one address's restriction disposer and recorded facts; the record stays so an exact cleanup can still compare the scope it installed into. Safe to call twice. */
  private releaseMemberToolPolicy(key: WorkspaceExecutionKey): void {
    const owned = this.capabilities.get(addressOf(key))
    if (owned !== undefined) this.releaseOwned(owned)
  }

  private releaseOwned(owned: OwnedCapabilities): void {
    const dispose = owned.restriction
    if (dispose !== undefined) {
      delete owned.restriction
      dispose()
    }
    delete owned.allow
    delete owned.warnings
    delete owned.applied
  }

  private setCapabilityWarnings(owned: OwnedCapabilities, warnings: readonly AgentTeamCapabilityWarning[]): void {
    if (warnings.length === 0) delete owned.warnings
    else owned.warnings = Object.freeze([...warnings])
  }

  /** Outstanding boundary waits, held so Host shutdown can release them all. */
  private readonly turnWaitResolvers = new Set<() => void>()

  /** Waits until a live Member's current turn ends or its Session is disposed; returns whether a running turn had to be awaited. The running turn keeps its schemas and catalog; the swap happens once idle so the next step sees the new restriction and skill selection on the same Session. Suspend/remove resolves the wait (the disposed handle already released the restriction); Host shutdown resolves every wait through `releaseTurnWaits`. */
  async awaitTurnBoundary(active: AgentHandle): Promise<TurnBoundary> {
    if (!this.deps.runningAgents.has(active.agent.id)) return 'idle'
    await new Promise<void>(resolve => {
      const disposers: Array<() => void> = []
      const settle = (): void => {
        this.turnWaitResolvers.delete(settle)
        for (const dispose of disposers.splice(0)) dispose()
        resolve()
      }
      this.turnWaitResolvers.add(settle)
      disposers.push(
        this.deps.ctx.on('agent/status', (payload: { agent: Agent; status: string }) => {
          if (payload.agent !== active.agent) return
          // A turn ending, cleanly or by error, is the boundary.
          if (payload.status !== 'running') settle()
        }),
        // Disposal resolves the wait: the restriction went with the disposed scope, leaving only the ledger intent for the next activation.
        this.deps.ctx.on('session/disposed', (session: { id: SessionId }) => {
          if (session.id === active.agent.session.id) settle()
        }),
      )
    })
    return 'waited'
  }

  /** Host-shutdown exit: resolves every boundary wait so the Member's lifecycle chain drains; `settle` removes each wait's listeners, so nothing survives shutdown. */
  releaseTurnWaits(): void {
    // Snapshot: every `settle` removes its own entry from the set.
    for (const settle of Array.from(this.turnWaitResolvers)) settle()
  }

  /** Registers the Member-private skill provider on the created agent's exact scope layer (the traceable-service seam, like the tool restriction): bundled core skills plus the Member's private directory. Without a skill registry nothing is registered. The sanitized directory is authoritative; activateMember migrates any legacy colon directory onto it first. */
  mountMemberSkillProvider(
    member: AgentTeamAgentMember,
    agentCtx: Context,
    initialSelection: readonly string[] | undefined,
    key: WorkspaceExecutionKey,
  ): void {
    const mount = memberSkills.mountMemberSkillProvider(agentCtx, {
      skillsDirectory: join(memberMemoryDirectoryPath(member), 'skills'),
      bundledSkillsDirectory: BUNDLED_SKILLS_DIRECTORY,
      initialSelection,
    })
    if (mount === undefined) return
    this.ownCapabilities(key, scopeOf(agentCtx)).skillMount = mount
  }

  /** Live-apply a capability edit to a mounted provider; a no-op when this address has none. */
  swapSkillSelection(key: WorkspaceExecutionKey, allow: readonly string[] | undefined): void {
    this.capabilities.get(addressOf(key))?.skillMount?.swap(allow)
  }

  /**
   * Provisions a Member's private memory namespace: notes/, skills/, and a first-run memory.md scaffold. The per-Member skill provider scans exactly this root.
   *
   * `privateMemoryPath` is a durable Member fact that cannot be rewritten, so a legacy colon directory recorded in the ledger is renamed onto the sanitized path once (same-parent, atomic) rather than orphaning existing memory. A recorded path in a different DSH home is never acted on (see `migrateLegacyMemoryDirectory`).
   *
   * A colon-form twin directory is merged too: the branded `member:<uuid>` ref shown by every Team tool result leads Members to hand-assemble colon paths, which Linux accepts silently (two directories for one Member) and Windows rejects. `memory.md` cannot merge, so the sanitized copy wins and twin-only notes/skills move in without overwriting.
   */
  async initializePrivateMemory(path: string, legacyPath?: string): Promise<void> {
    if (legacyPath !== undefined && legacyPath !== path) {
      const migration = await migrateLegacyMemoryDirectory(legacyPath, path)
            // A refusal means the record names a directory in another DSH home: provision fresh here rather than take that directory out of its home.
      if (migration === 'refused-foreign-home') this.deps.ctx.logger.warn(`agent-team: refused to migrate the recorded Member private memory '${legacyPath}' into '${path}': they are not in the same directory, so the recorded directory names a different DSH home and is left untouched`)
    }
    const twinPath = twinMemoryDirectoryPath(path)
    if (twinPath !== undefined) await mergeTwinMemoryDirectory(twinPath, path)
    await mkdir(join(path, 'notes'), { recursive: true })
    await mkdir(join(path, 'skills'), { recursive: true })
    try {
      await writeFile(join(path, 'memory.md'), '# Member memory\n\nBounded routing index. Writing, compaction, and demotion rules: the bundled `member-memory-manager` skill.\n\n## Identity and role\n- <scope>\n\n## Durable rules\n- <rule>\n\n## In hand\n- <work in hand>\n\n## Notes index\n- <cluster>: `notes/<cluster>/README.md`\n', { flag: 'wx' })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }

  /** Irreversibly remove one Member: archive its Session and delete its private namespace. */
  async cleanupRemovedMember(member: AgentTeamAgentMember): Promise<void> {
        // The ledger path may still name the legacy colon directory: remove both spellings (rm tolerates the missing one). Every target must sit inside this process's members root: the recorded path is a durable absolute fact, and a process resolving another DSH home would otherwise delete the real Member's private memory.
    const sanitized = memberMemoryDirectoryPath(member)
    const targets = sanitized === member.privateMemoryPath ? [sanitized] : [sanitized, member.privateMemoryPath]
    const owned = targets.filter(target => isInsideMembersRoot(target))
    const refused = targets.filter(target => !isInsideMembersRoot(target))
    if (refused.length > 0) this.deps.ctx.logger.warn(`agent-team: refused to delete recorded Member private memory outside this DSH home: ${refused.map(target => `'${target}'`).join(', ')}`)
    const results = await Promise.allSettled([
      this.deps.ctx.workspaceRegistry.archiveSession(member.sessionId),
      ...owned.map(target => rm(target, { recursive: true, force: true })),
    ])
    const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw new AggregateError(failures, `failed to clean up removed Member '${member.memberId}'`)
  }

  /** Forget one address's tool-policy registration, but only when that registration was installed into this very scope: a successor that already published its own registration on another scope keeps it. Called by an activation cleaning up after itself, so a later Agent never finds the identity of an earlier, disposed one. */
  forgetToolPolicyInstalledIn(key: WorkspaceExecutionKey, scope: ScopeKey | undefined): void {
    if (scope === undefined) return
    const address = addressOf(key)
    const owned = this.capabilities.get(address)
    if (owned === undefined || owned.scope !== scope) return
    this.forgetCapabilities(address, owned)
  }

  /** Drop every capability address one Member owns after its handles are gone; safe to call twice. */
  forgetMember(memberId: AgentTeamMemberId): void {
    for (const [address, owned] of [...this.capabilities]) {
      if (owned.memberId === memberId) this.forgetCapabilities(address, owned)
    }
  }

  /** One record's own exit: release its real seams first, then drop the record so no index entry outlives them. */
  private forgetCapabilities(address: string, owned: OwnedCapabilities): void {
    // A record that leaves the index stops answering for a surface its successor owns, so its guard and
    // prompt go with it; a re-apply on the same scope only resets facts and keeps them.
    for (const dispose of owned.guards ?? []) dispose()
    delete owned.guards
    const mount = owned.skillMount
    if (mount !== undefined) {
      delete owned.skillMount
      mount.dispose()
    }
    this.releaseOwned(owned)
    this.capabilities.delete(address)
  }

  private ownCapabilities(key: WorkspaceExecutionKey, scope: ScopeKey | undefined): OwnedCapabilities {
    const address = addressOf(key)
    const existing = this.capabilities.get(address)
    if (existing !== undefined) return existing
    const created: OwnedCapabilities = { memberId: key.memberId, scope, bindings: new Map() }
    this.capabilities.set(address, created)
    return created
  }

  /** Dispose every registered per-address seam; service shutdown only. */
  disposeAll(): void {
    for (const [address, owned] of [...this.capabilities]) this.forgetCapabilities(address, owned)
  }
}

/**
 * One-time in-place migration of a colon-named private memory directory onto its sanitized path. An existing sanitized target wins (idempotent across restarts); a missing legacy source is the fresh-install case.
 *
 * The rename is confined to one parent directory: a process resolving a different DSH home (isolated test home, second instance) holds a sanitized target in its own tree while the record names the real one, and renaming across trees would silently take a Member's private memory out of its home. Such a source is left in place and only that refusal is reported.
 */
async function migrateLegacyMemoryDirectory(legacyPath: string, path: string): Promise<'refused-foreign-home' | undefined> {
  let legacy: Awaited<ReturnType<typeof stat>>
  try {
    legacy = await stat(legacyPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  if (!legacy.isDirectory()) throw new Error(`legacy Member memory path '${legacyPath}' exists but is not a directory`)
  if (dirname(legacyPath) !== dirname(path)) return 'refused-foreign-home'
  try {
    await stat(path)
    return undefined // Sanitized directory already present: migration already done or a new install.
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await rename(legacyPath, path)
  return undefined
}

/** Whether an absolute path names a Member directory inside this process's members root; only such a path is this process's to delete. */
function isInsideMembersRoot(candidate: string): boolean {
  const fromRoot = relative(dshHomePath('agent-team', 'members'), resolve(candidate))
  // '' is the members root itself and '..' escapes it: only a real descendant is authorized.
  return fromRoot.length > 0 && !fromRoot.startsWith('..') && !isAbsolute(fromRoot)
}

/** The colon-form twin path of one sanitized Member memory directory, when the segment form admits one. */
function twinMemoryDirectoryPath(sanitizedPath: string): string | undefined {
  const separator = Math.max(sanitizedPath.lastIndexOf('/'), sanitizedPath.lastIndexOf('\\'))
  const prefix = separator === -1 ? '' : sanitizedPath.slice(0, separator + 1)
  const finalSegment = separator === -1 ? sanitizedPath : sanitizedPath.slice(separator + 1)
    // Only the exact sanitized identity segment (`member-<uuid>`) has a colon twin (`member:<uuid>`).
  if (!/^member-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(finalSegment)) return undefined
  return `${prefix}member:${finalSegment.slice('member-'.length)}`
}

/** The colon-twin trace name for one conflicting file: `note.md` → `note.colon-twin.md`. */
function colonTwinTraceName(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? `${name}.colon-twin` : `${name.slice(0, dot)}.colon-twin${name.slice(dot)}`
}

/** Merges a hand-created colon-form twin into the sanitized Member memory directory. Unlike the legacy migration this is a merge: the sanitized directory is the live root, so on conflict its copy wins and the twin's copy is kept beside it under a `.colon-twin` name. Twin-only files move in under their own names, then the emptied twin is removed. */
async function mergeTwinMemoryDirectory(twinPath: string, path: string): Promise<void> {
  let twin: Awaited<ReturnType<typeof stat>>
  try {
    twin = await stat(twinPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return
  }
  if (!twin.isDirectory()) return
  await mergeDirectoryContents(twinPath, path)
  await rm(twinPath, { recursive: true, force: true })
}

/** Recursively move every twin file into the live root; an existing live file wins, its twin copy traced beside it. */
async function mergeDirectoryContents(source: string, target: string): Promise<void> {
  await mkdir(target, { recursive: true })
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name)
    const targetPath = join(target, entry.name)
    if (entry.isDirectory()) {
      await mergeDirectoryContents(sourcePath, targetPath)
    } else if (entry.isFile()) {
            // rename(2) silently replaces an existing target on POSIX (EEXIST exists only on Windows, where the twin cannot exist), so probe first. Activation is the single serialized writer, so the probe-to-rename window has no race.
      let liveFilePresent = true
      try {
        await stat(targetPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        liveFilePresent = false
      }
            // The live root stays authoritative; the twin's losing copy stays traceable beside it.
      await rename(sourcePath, liveFilePresent ? join(target, colonTwinTraceName(entry.name)) : targetPath)
    }
  }
}

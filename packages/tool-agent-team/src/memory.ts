import { markAgentTeamPreset } from '@contexera/dsh-agent-team/host'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { service } from './host-access.ts'

/**
 * Private memory is decided by the calling Agent's own Member, so this tool carries no `memberId`,
 * `canonicalRoot` or `workspace` parameter at all: accepting one and ignoring it would be a shape the
 * next reader could mistake for a permission input.
 */
const REFUSED_KEYS = ['memberId', 'canonicalRoot', 'workspace'] as const

const ALLOWED_KEYS = new Set(['action', 'filePath', 'baseVersion', 'content', 'copyRef'])

type MemoryAction = 'read' | 'commit' | 'checkout' | 'publish'

interface MemoryFileRevision {
  readonly kind: 'present'
  readonly version: string
}

type MemoryBaseRevision = MemoryFileRevision | { readonly kind: 'absent' }

/** The version string a present revision carries, or nothing when the file does not exist yet. */
function baseRevisionOf(baseVersion: unknown): MemoryBaseRevision {
  return typeof baseVersion === 'string' && baseVersion !== ''
    ? { kind: 'present', version: baseVersion }
    : { kind: 'absent' }
}

function presentVersion(revision: unknown): string | undefined {
  const record = revision as { readonly kind?: string; readonly version?: string } | undefined
  return record?.kind === 'present' ? record.version : undefined
}

const teamMemory = markAgentTeamPreset(defineTool({
  name: 'team_memory',
  description: 'Read and change your own private memory — the Member-scoped memory.md and its notes — through the Team Host instead of writing the file directly, which the Host refuses. Four actions: read returns the current revision and content; commit writes content against the baseVersion you read and reports a conflict when the file moved on; checkout stages a private working copy and returns its copyRef and copyPath; publish commits that working copy back to the canonical file. A conflict means re-read and retry; a failed result means the write may already have landed, so re-read before retrying. There is no member parameter: the target Member is always the one this Agent belongs to.',
  parameters: {
    action: { type: 'string', required: true, enum: ['read', 'commit', 'checkout', 'publish'], description: 'read needs filePath; commit needs filePath, baseVersion and content; checkout needs filePath; publish needs copyRef.' },
    filePath: { type: 'string', description: 'Path inside your own private memory, such as memory.md or notes/a-note.md. Required by read, commit and checkout.' },
    baseVersion: { type: 'string', description: 'The revision returned by the read this commit is based on. Omit it only when creating a file that does not exist yet. Required by commit.' },
    content: { type: 'string', description: 'The full new file content. Required by commit.' },
    copyRef: { type: 'string', description: 'The copyRef returned by checkout. Required by publish.' },
  },
  output: {
    schema: { type: 'object', additionalProperties: false, properties: {
      kind: { type: 'string', required: true },
      filePath: { type: 'string' },
      revision: { type: 'string' },
      content: { type: 'string' },
      copyRef: { type: 'string' },
      copyPath: { type: 'string' },
      baseVersion: { type: 'string' },
      newRevision: { type: 'string' },
      code: { type: 'string' },
      effect: { type: 'string' },
      reason: { type: 'string' },
    } },
    render: (rawArgs, value) => {
      const args = rawArgs as { readonly copyRef?: unknown }
      const requestedRef = typeof args.copyRef === 'string' && args.copyRef !== '' ? args.copyRef : undefined
      // A publish is the only result that names a copy rather than a file: the Host answers committed
      // and conflict with the version alone, so the request's own copyRef identifies the object touched.
      const publishSubject = requestedRef === undefined
        ? 'the private-memory file'
        : `the canonical private-memory file for working copy ${requestedRef}`
      if (value.kind === 'read') {
        const header = value.revision === undefined
          ? `Read ${value.filePath} — it does not exist yet.`
          : `Read ${value.filePath} at revision ${value.revision}.`
        return [{ type: 'text', text: value.content === undefined ? header : `${header}\n\n${value.content}` }]
      }
      if (value.kind === 'checked-out') {
        return [{ type: 'text', text: [
          `Checked out ${value.filePath} into a private working copy.`,
          `copyRef: ${value.copyRef}`,
          `copyPath: ${value.copyPath}`,
          'Edit the copy, then publish it with this copyRef.',
          'This Session-private working copy is not durable memory. Edits do not change canonical private memory until you explicitly publish it.',
        ].join('\n') }]
      }
      if (value.kind === 'committed') {
        return [{ type: 'text', text: `Committed ${value.filePath ?? publishSubject}${value.newRevision === undefined ? '' : ` at revision ${value.newRevision}`}.` }]
      }
      if (value.kind === 'conflict') {
        return [{ type: 'text', text: [
          `Conflict — ${value.filePath ?? publishSubject} changed ${value.filePath === undefined ? 'since checkout' : 'since the base revision you read'}. Nothing was written.`,
          'Re-read the file, merge your change into the current content, and commit again with the new revision.',
        ].join('\n') }]
      }
      if (value.kind === 'failed') {
        return [{ type: 'text', text: [
          `Failed — ${value.filePath ?? 'the write'}${value.code === undefined ? '' : ` (${value.code})`}.`,
          'Effect unknown: the write may already have landed. Re-read the file before retrying, and do not assume the change was lost.',
        ].join('\n') }]
      }
      return [{ type: 'text', text: `Rejected — no file effect${value.reason === undefined ? '.' : `: ${value.reason}`}` }]
    },
  },
  async execute(rawArgs, exec) {
    const args = rawArgs as Record<string, unknown>
    const agent = exec.agent
    if (agent === undefined) throw new Error('team_memory requires an Agent session')

    // Hand-written because the harness compiles a parameter table to `{type, properties, required}`
    // with no `additionalProperties`, so no schema can refuse an unnamed key. `team_dm` carries the
    // same guard for the same reason. Not redundant.
    const stray = Object.keys(args).filter(key => !ALLOWED_KEYS.has(key))
    if (stray.length > 0) {
      const refused = stray.filter(key => (REFUSED_KEYS as readonly string[]).includes(key))
      if (refused.length > 0) {
        throw new Error(`team_memory does not accept ${refused.join(', ')}: private memory is always the calling Agent's own Member, so naming one is refused rather than ignored.`)
      }
      throw new Error(`team_memory does not accept ${stray.join(', ')}; it takes action, filePath, baseVersion, content and copyRef only.`)
    }

    const action = args.action
    if (typeof action !== 'string' || !['read', 'commit', 'checkout', 'publish'].includes(action)) {
      throw new Error(`team_memory needs an action of read, commit, checkout or publish; got ${action === undefined ? 'nothing' : `'${String(action)}'`}.`)
    }
    const host = service(agent)
    const signal = exec.signal

    if (action === 'read' || action === 'checkout') {
      const filePath = args.filePath
      if (typeof filePath !== 'string' || filePath === '') throw new Error(`team_memory ${action} needs the private-memory path in filePath, such as memory.md.`)
      const result = await host.memoryForAgent(agent, { action, filePath }, signal)
      return memoryResultView(result, filePath)
    }
    if (action === 'commit') {
      const filePath = args.filePath
      const content = args.content
      if (typeof filePath !== 'string' || filePath === '') throw new Error('team_memory commit needs the private-memory path in filePath, such as memory.md.')
      if (typeof content !== 'string') throw new Error('team_memory commit needs the full new file content in content; an empty file is the empty string.')
      const result = await host.memoryForAgent(agent, { action, filePath, baseRevision: baseRevisionOf(args.baseVersion), content }, signal)
      return memoryResultView(result, filePath)
    }
    const copyRef = args.copyRef
    if (typeof copyRef !== 'string' || copyRef === '') throw new Error('team_memory publish needs the copyRef that checkout returned.')
    const result = await host.memoryForAgent(agent, { action: 'publish', copyRef }, signal)
    return memoryResultView(result)
  },
}))

interface MemoryToolResult {
  readonly kind: string
  readonly filePath?: string
  readonly revision?: string
  readonly content?: string
  readonly copyRef?: string
  readonly copyPath?: string
  readonly baseVersion?: string
  readonly newRevision?: string
  readonly code?: string
  readonly effect?: string
  readonly reason?: string
}

/** One place turns the Host's result union into the tool's flat view, so no branch can quietly drop a field. */
function memoryResultView(result: { readonly kind: string } & Record<string, unknown>, requestedPath?: string): MemoryToolResult {
  const optional = <K extends string, V>(key: K, value: V | undefined): Record<K, V> | Record<string, never> =>
    value === undefined ? {} : { [key]: value } as Record<K, V>
  if (result.kind === 'read') {
    return { kind: 'read', filePath: result.filePath as string,
      ...optional('revision', presentVersion(result.revision)),
      ...optional('content', result.content as string | undefined) }
  }
  if (result.kind === 'checked-out') {
    return { kind: 'checked-out', filePath: result.filePath as string, copyRef: result.copyRef as string,
      copyPath: result.copyPath as string, ...optional('baseVersion', presentVersion(result.baseRevision)) }
  }
  // A commit outcome names no file: the Host answers `committed`/`conflict` with the version alone, so
  // the path the caller asked for is the only one the rendered sentence can carry.
  const written = (result.filePath as string | undefined) ?? requestedPath
  if (result.kind === 'committed') return { kind: 'committed', ...optional('filePath', written), ...optional('newRevision', result.newRevision as string | undefined) }
  if (result.kind === 'conflict') return { kind: 'conflict', ...optional('filePath', written), ...optional('code', result.code as string | undefined) }
  if (result.kind === 'failed') {
    return { kind: 'failed', ...optional('code', result.code as string | undefined),
      ...optional('effect', result.effect as string | undefined),
      ...optional('reason', result.reason as string | undefined) }
  }
  return { kind: 'rejected', ...optional('reason', result.reason as string | undefined) }
}

export { teamMemory }

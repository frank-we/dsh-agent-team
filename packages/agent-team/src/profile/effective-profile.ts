import type {
  AgentTeamAgentProfileConfig,
  AgentTeamEffectiveProfile,
  AgentTeamEffectiveProfileInput,
  AgentTeamEffectiveProfileNarrowingRecord,
  AgentTeamProfileAllowList,
  AgentTeamProfileNarrowing,
  AgentTeamProfilePermissionAxis,
  AgentTeamProfilePermissionValue,
} from '../types/effective-profile.ts'

const PERMISSION_AXES: readonly AgentTeamProfilePermissionAxis[] = ['shell', 'fileWrite', 'network']

const LAYERS = ['task', 'project', 'host'] as const

type LayerName = (typeof LAYERS)[number]

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asSet = (values: readonly string[]): readonly string[] => [...new Set(values)].sort()

const intersect = (left: readonly string[], right: readonly string[]): readonly string[] => {
  const keep = new Set(right)
  return asSet(left.filter(value => keep.has(value)))
}

const narrowAllowList = (
  current: AgentTeamProfileAllowList,
  layer: { readonly allow?: readonly string[] } | undefined,
  field: string,
  by: LayerName,
  records: AgentTeamEffectiveProfileNarrowingRecord[],
): AgentTeamProfileAllowList => {
  const allow = layer?.allow
  if (allow === undefined) return current
  const narrowed = current.kind === 'unrestricted' ? asSet(allow) : intersect(current.allow, allow)
  records.push({
    field,
    by,
    detail: current.kind === 'unrestricted'
      ? `allow ${narrowed.length} of ${asSet(allow).length}`
      : `${current.allow.length} -> ${narrowed.length}`,
  })
  return Object.freeze({ kind: 'limited' as const, allow: Object.freeze(narrowed) })
}

const narrowPermission = (
  current: AgentTeamProfilePermissionValue,
  value: unknown,
  axis: AgentTeamProfilePermissionAxis,
  by: LayerName,
  records: AgentTeamEffectiveProfileNarrowingRecord[],
): AgentTeamProfilePermissionValue | 'unsourced-widening' | 'policy-conflict' | 'invalid-config' => {
  if (value === undefined) return current
  if (value === 'revoked') {
    records.push({ field: `permissions.${axis}`, by, detail: 'revoked' })
    return Object.freeze({ kind: 'set' as const, value: 'revoked' as const })
  }
  if (value === 'granted') return 'unsourced-widening'
  if (Array.isArray(value)) {
    const grants = value.includes('granted')
    const revokes = value.includes('revoked')
    if (grants && revokes) return 'policy-conflict'
    if (grants) return 'unsourced-widening'
  }
  return 'invalid-config'
}

const validateLayer = (layer: AgentTeamProfileNarrowing): 'invalid-config' | undefined => {
  for (const field of ['tools', 'skills'] as const) {
    const entry = (layer as Record<string, unknown>)[field]
    if (entry === undefined) continue
    if (!isRecord(entry)) return 'invalid-config'
    const allow = entry['allow']
    if (allow === undefined) continue
    if (!Array.isArray(allow) || allow.some(name => typeof name !== 'string')) return 'invalid-config'
  }
  const permissions = (layer as Record<string, unknown>)['permissions']
  if (permissions !== undefined && !isRecord(permissions)) return 'invalid-config'
  return undefined
}

const freezeCopy = <T>(value: T): T => {
  if (typeof value !== 'object' || value === null) return value
  const copy = Array.isArray(value)
    ? value.map(entry => freezeCopy(entry))
    : Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, nested]) => [key, freezeCopy(nested)]))
  return Object.freeze(copy) as T
}

const normalizeAllowList = (list: AgentTeamProfileAllowList): AgentTeamProfileAllowList =>
  list.kind === 'limited' ? Object.freeze({ kind: 'limited' as const, allow: Object.freeze(asSet(list.allow)) }) : list

export function resolveEffectiveProfile(input: AgentTeamEffectiveProfileInput): AgentTeamEffectiveProfile {
  const revision = input.revision as unknown
  if (!isRecord(revision) || typeof revision['revisionId'] !== 'string' || revision['revisionId'] === ''
    || !isRecord(revision['config'])) {
    return { kind: 'rejected', reason: 'invalid-config' }
  }
  const policies = input.policies as unknown
  if (!isRecord(policies) || !isRecord(policies['host'])) return { kind: 'rejected', reason: 'invalid-config' }

  const records: AgentTeamEffectiveProfileNarrowingRecord[] = []
  const { config } = input.revision

  let tools = config.tools
  let skills = config.skills
  const permissions = { ...config.permissions }

  for (const by of LAYERS) {
    const layer = input.policies[by]
    if (layer === undefined) continue
    const invalid = validateLayer(layer)
    if (invalid !== undefined) return { kind: 'rejected', reason: invalid }

    tools = narrowAllowList(tools, layer.tools, 'tools', by, records)
    skills = narrowAllowList(skills, layer.skills, 'skills', by, records)

    for (const axis of PERMISSION_AXES) {
      const next = narrowPermission(permissions[axis], layer.permissions?.[axis], axis, by, records)
      if (next === 'unsourced-widening' || next === 'policy-conflict' || next === 'invalid-config') {
        return { kind: 'rejected', reason: next }
      }
      permissions[axis] = next
    }
  }

  const resolved = freezeCopy({
    ...config,
    tools: normalizeAllowList(tools),
    skills: normalizeAllowList(skills),
    permissions: { ...permissions },
  })

  return Object.freeze({
    kind: 'resolved' as const,
    revisionId: input.revision.revisionId,
    config: resolved as AgentTeamAgentProfileConfig,
    narrowing: Object.freeze(records.map(record => Object.freeze(record))),
  })
}

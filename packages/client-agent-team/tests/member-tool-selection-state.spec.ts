/**
 * Member tool-catalog state expression against the real declaration: which production copy key a Host row class
 * resolves to, and that the key is landed in both locales.
 *
 * The seam asserted here is the **selection**, never a sentence this test wrote itself: the expected values are the
 * frozen vocabulary's own names, and the copy is read from the dictionary the page renders.
 */
import { describe, expect, it } from 'vitest'
import type {
  AgentTeamToolCatalogOption,
  AgentTeamToolIncompatibilityCode,
} from '@contexera/dsh-agent-team/types'
import { toolRowKey } from '../src/client/member-tool-selection-state.ts'
import { en, zh } from '../src/client/locales.ts'

/** One `incompatible` row carrying `code`; the observed source is the same for every code so only the code varies. */
const incompatible = (code: AgentTeamToolIncompatibilityCode): AgentTeamToolCatalogOption => ({
  kind: 'incompatible',
  name: 'timer_agent',
  description: '定时任务',
  observedSource: { kind: 'global', pluginEntryId: 'entry-timer' },
  reason: { code, detail: 'two candidates, one name' },
})

/** Every code the frozen vocabulary declares today; a widened union that nobody wires fails the count below. */
const codes: readonly AgentTeamToolIncompatibilityCode[] = [
  'not-tool-only',
  'provider-consumer-required',
  'duplicate-name',
  // The Host half of this delivery widens the union with this member; `as never` keeps this fixture compiling on a
  // tree that predates the widening, exactly as the model-target state spec does for a code a build does not know.
  'definition-conflict' as never,
  'required-service-missing',
  'generation-coexistence-unsafe',
]

describe('tool catalog row copy keys', () => {
  it('gives every incompatibility code its own key, landed in both locales', () => {
    const keys = codes.map(code => toolRowKey(incompatible(code)))
    // Pairwise distinct: two codes sharing a key would render one code's sentence for the other.
    expect(new Set(keys).size).toBe(codes.length)
    for (const key of keys) {
      expect(zh[key].length).toBeGreaterThan(0)
      expect(en[key].length).toBeGreaterThan(0)
      expect(zh[key]).not.toBe(en[key])
    }
  })

  it('never lets "the directory cannot tell two same-named candidates apart" read as "the name is taken"', () => {
    // The two codes answer two different questions; a user who reads the taken-name sentence goes looking for the
    // other tool supposedly holding the name, which is not what happened.
    expect(toolRowKey(incompatible('definition-conflict' as never))).toBe('toolIncompatibleDefinitionConflict')
    expect(toolRowKey(incompatible('duplicate-name'))).toBe('toolIncompatibleDuplicateName')
    expect(zh.toolIncompatibleDefinitionConflict).not.toBe(zh.toolIncompatibleDuplicateName)
    expect(en.toolIncompatibleDefinitionConflict).not.toBe(en.toolIncompatibleDuplicateName)
    // Each sentence states its own cause: the taken-name sentence claims a name clash, and the new one must not.
    expect(zh.toolIncompatibleDuplicateName).toContain('重名')
    expect(zh.toolIncompatibleDefinitionConflict).not.toContain('重名')
    expect(en.toolIncompatibleDuplicateName).toContain('Shares its name')
    expect(en.toolIncompatibleDefinitionConflict).not.toContain('Shares its name')
    // Both keep the Host's own detail as diagnostics, so the row never swallows what the Host said.
    expect(zh.toolIncompatibleDefinitionConflict).toContain('{detail}')
    expect(en.toolIncompatibleDefinitionConflict).toContain('{detail}')
  })
})

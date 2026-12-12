import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'
import { AGENT_TEAM_TOOL_NAMES } from '../src/member-runtime.ts'

/**
 * The maintained documents are the only place a reader learns how private memory
 * is written, and `check:docs` cannot read them for meaning: it validates the pair
 * structure, links, anchors, and block ceilings, not whether the prose still
 * describes the shipped behavior. These cells are that missing half — they read the
 * shipped text and fail when it drifts back to an older contract.
 *
 * They read the repository's own `docs/`, so they run with no Host, no boot, and no
 * fixture: the whole file is a few file reads.
 */
const doc = (name: string): Promise<string> =>
  readFile(new URL(`../../../docs/${name}`, import.meta.url), 'utf8')

describe('maintained documents match the shipped memory contract', () => {
  it('D1: memory-and-context states the controlled write path, not free file access', async () => {
    const text = await doc('team-collaboration/memory-and-context.md')
    // The retired contract: a Member edited canonical memory with a file tool.
    expect(text).not.toContain('normal filesystem tools')
    expect(text).not.toContain('no special channel')
    // The shipped path, named the way the tool schema names it.
    expect(text).toContain('team_memory')
    expect(text).toContain('`action: read` with `filePath` returns the current `revision`')
    expect(text).toContain('`action: commit` writes new `content` against that `revision` as `baseVersion`')
    expect(text).toContain('`action: checkout`')
    expect(text).toContain('`action: publish` with that `copyRef`')
    // The two outcomes a Member has to act on differently.
    expect(text).toContain('A `conflict` means the file moved')
    expect(text).toContain('A `failed` result means the effect is unknown')
    // Reading stays ordinary and skills/ is outside the rule: a blanket "the whole
    // private space is locked" would be the same error facing the other way.
    expect(text).toContain('Reading with ordinary tools is unaffected')
    expect(text).toContain('`skills/` is outside this rule')
  })

  it('D2: the tool count is nine everywhere it is stated, and the ninth tool is placed where it lives', async () => {
    const tools = await doc('architecture/tools-and-preset.md')
    // Count, name list, and the position of the ninth definition. The position half
    // is the one a count check cannot see: a reader following the old sentence looks
    // for team_memory in index.ts and does not find it.
    expect(tools).toContain('The nine Team tools')
    expect(tools).toContain('The nine tools are registered in `packages/tool-agent-team/src/index.ts`')
    expect(tools).toContain('defined in `memory.ts` beside it')
    // No stale count survives anywhere in the pair.
    expect(tools).not.toContain('seven Team tools')
    expect(tools).not.toContain('The eight tools')
    // The Chinese half drifted separately once already (English said eight, Chinese
    // said seven), so the count is asserted on both sides of the pair.
    const toolsZh = await doc('architecture/tools-and-preset.zh.md')
    expect(toolsZh).toContain('九个 Team 工具')
    expect(toolsZh).not.toContain('七个 Team')
    // tools.md carries the protocol per tool and states the count in its title. The
    // section half is asserted with the title: a title that says nine over a body that
    // documents eight is exactly the mismatch a count check cannot see.
    const protocol = await doc('team-collaboration/tools.md')
    expect(protocol).toContain('# Nine-tool protocol')
    expect(protocol).toContain('## `team_memory`')
    expect(protocol).toContain('`checkout`')
    expect(protocol).toContain('`copyRef`')
    const protocolZh = await doc('team-collaboration/tools.zh.md')
    expect(protocolZh).toContain('# 九工具协议')
    expect(protocolZh).toContain('## `team_memory`')
  })

  /**
   * The four cells below cover the class `check:docs` cannot see and D1–D3 did not read: the package
   * READMEs and the two documentation indexes state the tool count in prose. A count is a claim about
   * code, so the last cell reads it against `AGENT_TEAM_TOOL_NAMES` itself.
   */
  it('M12-1: the English package READMEs state nine tools and place the ninth in memory.ts', async () => {
    const host = await readFile(new URL('../README.md', import.meta.url), 'utf8')
    const tools = await readFile(new URL('../../tool-agent-team/README.md', import.meta.url), 'utf8')
    // Three separate sentences state the count in the Host README; a partial edit would leave one behind.
    expect(host).not.toContain('seven Team tools')
    expect(host).not.toContain('registers the seven tools')
    expect(host.match(/nine Team tools/g)?.length, 'M12-1: both fixed-policy sentences say nine').toBe(2)
    expect(host).toContain('registers the nine tools')
    // The position half: a reader following "index.ts registers the nine" would look for team_memory there.
    expect(tools).not.toContain('seven tools')
    expect(tools).toContain('registers the nine tools')
    expect(tools).toContain('`team_memory` alone is defined in `memory.ts` beside it')
  })

  it('M12-2: the Chinese package READMEs say the same, in the same places', async () => {
    const host = await readFile(new URL('../README.zh.md', import.meta.url), 'utf8')
    const tools = await readFile(new URL('../../tool-agent-team/README.zh.md', import.meta.url), 'utf8')
    expect(host).not.toContain('七个工具')
    expect(host).not.toContain('七个 Team tools')
    expect(host.match(/九个 Team tools/g)?.length, 'M12-2: both fixed-policy sentences say nine').toBe(2)
    expect(host).toContain('注册九个工具')
    expect(tools).not.toContain('注册七个工具')
    expect(tools).toContain('注册九个工具')
    expect(tools).toContain('只有 `team_memory` 定义在旁边的 `memory.ts`')
  })

  it('M12-3: both documentation indexes and the Chinese preset page agree on nine', async () => {
    // Every place that states the count, counted rather than searched: the index page states it twice, so a
    // `toContain` would still pass after one of the two lost its number. "Not wrong" includes "not said",
    // and "said somewhere" includes "said once where it used to say it twice".
    const stated = { 'README.md': 2, 'architecture/README.md': 1, 'team-collaboration/README.md': 1 } as const
    for (const [name, expected] of Object.entries(stated)) {
      const text = await doc(name)
      expect(text, `M12-3: ${name} still says eight`).not.toMatch(/\b(seven|eight) model-facing tools\b/)
      expect(text.match(/nine model-facing tools/g)?.length, `M12-3: ${name} states nine in every sentence that carries the count`)
        .toBe(expected)
    }
    const statedZh = { 'README.zh.md': 2, 'architecture/README.zh.md': 1, 'team-collaboration/README.zh.md': 1 } as const
    for (const [name, expected] of Object.entries(statedZh)) {
      const text = await doc(name)
      expect(text, `M12-3: ${name} still says seven`).not.toContain('七个 model-facing')
      expect(text.match(/九个 model-facing/g)?.length, `M12-3: ${name} states nine in every sentence that carries the count`)
        .toBe(expected)
    }
    // The Chinese preset page drifted on its own once already; it carries the count and the position.
    const presetZh = await doc('architecture/tools-and-preset.zh.md')
    expect(presetZh).not.toContain('七个 model-facing tools')
    expect(presetZh).toContain('九个 model-facing tools')
    expect(presetZh).toContain('只有 `team_memory` 定义在旁边的 `memory.ts`')
  })

  it('M12-4: the stated count equals the tools the Host fixes, so prose cannot drift from code', async () => {
    // The one number every cell above repeats: read from the implementation, never typed twice.
    expect(AGENT_TEAM_TOOL_NAMES.length, 'M12-4: the fixed list carries nine names').toBe(9)
    expect(AGENT_TEAM_TOOL_NAMES).toContain('team_memory')
  })

  it('D3: host-authority splits the ownership and does not claim the unshipped scene', async () => {
    const text = await doc('architecture/host-authority.md')
    // Plugin owns the files and their lifetime; Host owns qualification and lifecycle.
    expect(text).toContain('private-memory sub-plugin owns the file instance')
    expect(text).toContain('the Host owns qualification and lifecycle')
    expect(text).toContain('no ledger in the plugin, no file version in the Host')
    // The unshipped half stays unshipped in prose: claiming it would be the document
    // promising more than the code delivers.
    expect(text).toContain('Working-copy sharing across addresses is not part of this slice')
    expect(text).not.toContain('Cross-Workspace memory sharing')
  })
})

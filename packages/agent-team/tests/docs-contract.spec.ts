import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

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

  it('D3: host-authority splits the ownership and does not claim the unshipped scene', async () => {
    const text = await doc('architecture/host-authority.md')
    // Plugin owns the files and their lifetime; Host owns qualification and lifecycle.
    expect(text).toContain('private-memory sub-plugin owns the file instance')
    expect(text).toContain('the Host owns qualification and lifecycle')
    expect(text).toContain('no ledger in the plugin, no file version in the Host')
    // The unshipped half stays unshipped in prose: claiming it would be the document
    // promising more than the code delivers.
    expect(text).toContain('Cross-Workspace memory sharing is not part of this slice')
  })
})

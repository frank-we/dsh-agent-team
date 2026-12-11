// @vitest-environment jsdom
/**
 * The edit-Agent dialog's one-column shape, held by a committed structure check instead of a one-off browser probe:
 * the fields lead, then the management, tool and personal-Profile areas follow in the same column, and the model keeps
 * its effort beside it. Any later edit that quietly splits the form back into two panes must fail here rather than in a
 * manual inspection.
 *
 * Class assertions read the same CSS module the component binds, so a hashed name stays self-consistent and no literal
 * class is written down. Only structure is asserted: computed sizes belong to the browser lane.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, within } from '@testing-library/react'
import { usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { runtimeWithTeam } from './harness.tsx'
import { zh } from '../src/client/locales.ts'
import createCss from '../src/client/create.module.css'

usePinnedBrowserLanguages('zh-CN')
afterEach(cleanup)

type Bench = Awaited<ReturnType<typeof runtimeWithTeam>>

async function openEditor(b: Bench): Promise<HTMLElement> {
  await b.view.findByText('builder')
  fireEvent.click(b.view.getByRole('button', { name: 'builder 的操作' }))
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: '编辑 Agent' }))
  return await b.view.findByRole('dialog', { name: '编辑 Agent' }) as HTMLElement
}

describe('edit-Agent dialog structure', () => {
  it('keeps one column whose fields lead and whose tool and Profile areas follow', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)

    const form = dialog.querySelector('form') as HTMLFormElement
    expect(form).toBeTruthy()
    expect(form.className).toBe(createCss.editorGrid)

    // One pane holds the whole form: nothing the fields qualify sits in a second column beside them.
    const panes = Array.from(form.children).filter(child => child.className === createCss.editorPane)
    expect(panes).toHaveLength(1)
    expect(form.children).toHaveLength(1)
    const pane = panes[0] as HTMLElement

    // The model and its effort are one row of that column, and the row is a field the human reads left to right.
    const row = pane.querySelector('[data-model-row]') as HTMLElement | null
    expect(row).not.toBeNull()
    const modelTrigger = within(row!).getByRole('button', { name: zh.memberModel })
    expect(modelTrigger.getAttribute('aria-haspopup')).toBe('menu')
    // Following the Host default exposes no effort list; a catalog model that carries efforts puts the second field
    // on this same row rather than under it.
    fireEvent.click(modelTrigger)
    fireEvent.click(await b.view.findByRole('menuitem', { name: 'DeepSeek Chat' }))
    expect(within(row!).getByRole('button', { name: zh.reasoningEffort })).toBeTruthy()

    // What used to live in the right column now follows the pair, inside the same pane.
    const profile = pane.querySelector('[data-team-profile-authoring]')
    expect(profile).not.toBeNull()
    expect(modelTrigger.compareDocumentPosition(profile!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const tools = document.querySelectorAll('[data-team-tool-selection]')
    expect(tools).toHaveLength(1)
    const toolArea = tools[0] as HTMLElement
    expect(pane.contains(toolArea)).toBe(true)
    expect(modelTrigger.compareDocumentPosition(toolArea) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(toolArea.compareDocumentPosition(profile!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

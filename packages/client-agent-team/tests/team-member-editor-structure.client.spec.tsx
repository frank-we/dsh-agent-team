// @vitest-environment jsdom
/**
 * The edit-Agent dialog's two-column shape, held by a committed structure check instead of a one-off browser
 * probe: the shared catalog and the tool area were split into panes, and any later edit that quietly folds the
 * form back to a single column or drops the model picker must fail here rather than in a manual inspection.
 *
 * Class assertions read the same CSS module the component binds, so a hashed name stays self-consistent and no
 * literal class is written down. Only structure is asserted: computed sizes belong to the browser lane.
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
  it('keeps the editor grid with exactly two panes, the model picker in the first one', async () => {
    const b = await runtimeWithTeam({ mode: 'team', workspaceId: 'w1' })
    const dialog = await openEditor(b)

    const form = dialog.querySelector('form') as HTMLFormElement
    expect(form).toBeTruthy()
    // The form is the grid: going back to the shared form layout leaves the panes below stacked in one column.
    expect(form.className).toBe(createCss.editorGrid)

    const panes = Array.from(form.children).filter(child => child.className === createCss.editorPane)
    expect(panes).toHaveLength(2)
    // Two panes and nothing else under the grid, so neither pane can be replaced by an inline block later.
    expect(form.children).toHaveLength(2)

    const [leftPane, rightPane] = panes as [HTMLElement, HTMLElement]
    // The model picker is the left pane's own field, addressed by the name its trigger exposes.
    const modelTrigger = await within(leftPane).findByRole('button', { name: zh.memberModel })
    expect(modelTrigger.getAttribute('aria-haspopup')).toBe('menu')
    // ...and it is a left-pane field, not a copy the human finds on both sides.
    expect(within(rightPane).queryByRole('button', { name: zh.memberModel })).toBeNull()
  })
})
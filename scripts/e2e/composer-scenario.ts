// The real editor lays out the recalled message and the real upload returns its preview.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const composerScenario: Scenario = {
  name: 'send a trailing image and move Up within a recalled paragraph',
  run: async (page) => {
    await newTask(page)
    const editor = page.getByRole('textbox', { name: 'Message', exact: true })
    const text =
      'A sentence long enough to wrap across the composer. '.repeat(5) + 'E2E_DELIVERY:wrap'

    // An older turn must exist for the second Up to be able to replace the paragraph.
    await send(page, 'An earlier turn E2E_DELIVERY:earlier')
    await page.getByText('ACK E2E_DELIVERY:earlier', { exact: true }).waitFor()
    await send(page, text)
    await page.getByText('ACK E2E_DELIVERY:wrap', { exact: true }).waitFor()
    await editor.press('ArrowUp')
    assert.equal(await editor.innerText(), text)
    const caretTop = () =>
      editor.evaluate((el) => {
        const selection = window.getSelection()
        const caret = selection?.getRangeAt(0)

        if (!caret || !el.contains(caret.startContainer)) throw new Error('Missing composer caret')
        const prefix = document.createRange()

        prefix.selectNodeContents(el)
        prefix.setEnd(caret.startContainer, caret.startOffset)

        return caret.getClientRects()[0]?.top ?? Array.from(prefix.getClientRects()).at(-1)?.top
      })
    const bottom = await caretTop()

    await editor.press('ArrowUp')
    assert.equal(await editor.innerText(), text)
    const above = await caretTop()

    assert.ok(above !== undefined && bottom !== undefined && above < bottom, 'Up moves the caret')
    const caption = 'Describe this image E2E_DELIVERY:trailing'
    const image = resolve(import.meta.dirname, '../../apps/ios/tests/fixtures/media/wide.png')

    await editor.fill(caption)
    await editor.evaluate((el) => window.getSelection()?.collapse(el, el.childNodes.length))
    await editor.evaluate((el, encoded) => {
      const data = new DataTransfer()
      const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))

      data.items.add(new File([bytes], 'sample.png', { type: 'image/png' }))
      el.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      )
    }, readFileSync(image).toString('base64'))
    await editor.locator('[data-media-ref="image"]').waitFor()
    await editor.press('Enter')
    await page.getByText('ACK E2E_DELIVERY:trailing', { exact: true }).waitFor()
    const bubble = page.locator('.user-message-bubble').filter({ hasText: caption })

    // The sent `[Image #1]` reads as a chip, with its own thumbnail of the image.
    assert.equal((await bubble.innerText()).replace(/\s+/g, ' ').trim(), caption + ' Image 1')
    await until('the image tile and its chip thumbnail to load', async () =>
      bubble
        .locator('..')
        .locator('img')
        .evaluateAll(
          (images) =>
            images.length === 2 &&
            images.every((image) => image instanceof HTMLImageElement && image.naturalWidth > 0),
        ),
    )
    assert.equal(await editor.innerText(), '')
  },
}

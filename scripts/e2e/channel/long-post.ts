// A log pasted into a Bot chat shows only as a "Pasted text" chip, so its length is out of sight.
// Whatever the composer takes is posted, and the Bot reads it whole: this one is over the 1 MiB
// the runtime takes in one prompt, so the wake names it and the Bot reads it with channel_read.
import assert from 'node:assert/strict'

import { openBotChat } from '../channel-quotes.ts'
import { artifacts } from '../processes.ts'
import { transcriptPost } from '../ui.ts'

import type { Scenario } from '../ui.ts'

const MARKER = 'E2E_DELIVERY:long-post'
const LINES = 20_000

export default {
  name: 'a long pasted log is posted in a Bot chat and the Bot reads it whole',
  run: async (page) => {
    await openBotChat(page)
    const editor = page.getByRole('textbox', { name: 'Message' })
    const lines = Array.from(
      { length: LINES },
      (_, index) => `worker ${String(index)} finished its sample job without any errors`,
    )
    const log = [...lines, MARKER].join('\n')

    assert.ok(log.length > 1024 * 1024)
    await editor.click()
    await page.keyboard.type('Why is this slow? ')
    await editor.evaluate((element, text) => {
      const clipboardData = new DataTransfer()

      clipboardData.setData('text/plain', text)
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
      )
    }, log)
    await page
      .getByText(/^Pasted text/)
      .last()
      .waitFor()
    await page.keyboard.press('Enter')
    await transcriptPost(page, `POSTED ${MARKER}`).waitFor({ timeout: 90_000 })
    assert.equal(await page.getByText('Could not send the message').count(), 0)
    await page.screenshot({ path: `${artifacts}/long-post.png` })
  },
} satisfies Scenario

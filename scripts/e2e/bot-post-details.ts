// #6058: a Bot's name and face in its post each open its details.
import { details } from './bot-details-narrow.ts'
import { artifacts } from './processes.ts'
import { setBotDetails } from './ui.ts'

import type { Page } from 'playwright-core'

/** Opens the details from the Bot's name, then its face, in the post holding `text`, in light. */
export async function openDetailsFromPost(page: Page, bot: string, text: string) {
  const post = page.locator('.group\\/post:visible', { has: page.getByText(text, { exact: true }) })

  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })
  for (const [button, which] of [
    [post.getByRole('button', { name: bot, exact: true }), 'name'],
    [post.locator('button[tabindex="-1"]'), 'face'],
  ] as const) {
    await setBotDetails(page, false)
    await button.click()
    await details(page).getByText(bot, { exact: true }).first().waitFor()
    await page.waitForTimeout(600)
    await page.screenshot({ path: `${artifacts}/bot-chat-bot-details-${which}.png` })
  }
  await setBotDetails(page, false)
}

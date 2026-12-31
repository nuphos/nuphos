import { hostname } from 'node:os'

import { runtimeLists, runtimeRows } from './runtime-list.ts'

import type { Locator, Page } from 'playwright-core'

/** Opens the details of this computer's own Codex, once they offer `button`: other computers list one too. */
export async function openCodexCard(page: Page, name: string | RegExp, button: string) {
  const lists = runtimeLists(page)
  const card = page.getByRole('complementary', { name: /Codex/ }).filter({ hasText: hostname() })
  const offered = (): Locator => card.getByRole('button', { name: button, exact: true })

  let clicked = ''

  await lists.first().waitFor()
  // The list re-renders while the computers load, so a row can be gone or covered mid-click: try again.
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    for (let at = (await lists.count()) - 1; at >= 0; at--) {
      const opened = await runtimeRows(page, lists.nth(at), name)
        .then(async (rows) => {
          if ((await rows.count()) === 0) return false
          await rows.first().click({ timeout: 5_000 })

          return true
        })
        .catch((error: Error) => {
          clicked = ` (last click: ${error.message.split('\n')[0]})`

          return false
        })

      if (
        opened &&
        (await offered()
          .waitFor({ timeout: 3_000 })
          .then(
            () => true,
            () => false,
          ))
      )
        return card
    }
  }
  throw new Error(`No Codex details offer ${button}${clicked}`)
}

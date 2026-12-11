import type { Locator, Page } from 'playwright-core'

/** Opens the Codex details that offer `button`: which tile is this computer's depends on the order. */
export async function openCodexCard(page: Page, tile: string | RegExp, button: string) {
  const tiles = page.getByRole('button', { name: tile })
  const card = page.getByRole('complementary', { name: /Codex/ })
  const offered = (): Locator => card.getByRole('button', { name: button, exact: true })

  let clicked = ''

  await tiles.first().waitFor()
  // Repro for #6579: leave a tile's details open before trying the tiles, and close them with Escape.
  await tiles.first().click()
  await page.keyboard.press('Escape')
  // The list re-renders while the computers load, so a tile can be gone or covered mid-click: try again.
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    for (let at = (await tiles.count()) - 1; at >= 0; at--) {
      await tiles
        .nth(at)
        .click({ timeout: 5_000 })
        .catch((error: Error) => {
          clicked = ` (last click: ${error.message.split('\n')[0]})`
        })
      if (
        await offered()
          .waitFor({ timeout: 3_000 })
          .then(
            () => true,
            () => false,
          )
      )
        return card
      await page.keyboard.press('Escape')
    }
  }
  throw new Error(`No Codex details offer ${button}${clicked}`)
}

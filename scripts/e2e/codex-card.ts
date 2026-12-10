import type { Locator, Page } from 'playwright-core'

/**
 * Opens the Codex details that offer `button`: the computers the fixtures join have a Codex of
 * their own, and which one is this computer's depends on how the page orders them.
 */
export async function openCodexCard(page: Page, tile: string | RegExp, button: string) {
  const tiles = page.getByRole('button', { name: tile })
  const card = page.getByRole('complementary', { name: /Codex/ })
  const offered = (): Locator => card.getByRole('button', { name: button, exact: true })

  for (let at = (await tiles.count()) - 1; at >= 0; at--) {
    await tiles.nth(at).click()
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
  throw new Error(`No Codex details offer ${button}`)
}

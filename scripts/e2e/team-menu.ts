// The Team section of the avatar menu: the current team, and the list that opens from it.
import type { Page } from 'playwright-core'

export const avatarMenu = (page: Page) => page.getByTestId('avatar-menu')

/** The current team's row in the open avatar menu: the one menu item that opens a list. */
const teamRow = (page: Page) => page.locator('[role="menuitem"][aria-haspopup="menu"]').first()

/** Opens the avatar menu and the team list from the current team's row. */
export async function openTeamList(page: Page) {
  await avatarMenu(page).click()
  await teamRow(page).hover()
}

/** The current team: its icon's initials, then its name. Leaves the menu closed. */
export async function currentTeam(page: Page) {
  await avatarMenu(page).click()

  const row = teamRow(page)
  const text = String(await row.textContent()).trim()

  await page.keyboard.press('Escape')

  return text
}

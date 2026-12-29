// A computer's submenu that closed while the pointer rested on its row opens again for a pointer
// that moves on that row or clicks it, without leaving the row first.
import { artifacts } from './processes.ts'
import { newTask } from './ui.ts'

import type { Scenario } from './ui.ts'

export const submenuReopenScenario: Scenario = {
  name: 'a runtime submenu that closed under the pointer opens again from the same row',
  run: async (page) => {
    await newTask(page)
    await page.getByRole('button', { name: /^Runtime:/ }).click()
    const row = page
      .getByRole('menu')
      .getByRole('menuitem')
      .filter({ hasText: 'E2E fixture agent' })
      .and(page.locator('[aria-haspopup="menu"]'))
      .first()
    const submenu = page.locator('[role="menu"][data-nested][data-open]')
    const opens = () =>
      submenu.waitFor({ timeout: 3_000 }).then(
        () => true,
        () => false,
      )

    await row.hover()
    await submenu.waitFor()
    await page.keyboard.press('Escape')
    await submenu.waitFor({ state: 'hidden' })
    await row.waitFor()

    const box = await row.boundingBox()

    if (!box) throw new Error('the row has no box')

    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3, { steps: 10 })
    const moved = await opens()

    await page.screenshot({ path: `${artifacts}/submenu-reopen-1-moved.png` })
    if (!moved) await row.click()
    const clicked = moved || (await opens())

    console.log(`submenu reopen: moved=${String(moved)} clicked=${String(clicked)}`)
    await page.screenshot({ path: `${artifacts}/submenu-reopen-2-clicked.png` })
    if (!moved || !clicked) {
      throw new Error(`the submenu did not reopen: moved=${String(moved)} clicked=${String(clicked)}`)
    }
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
  },
}

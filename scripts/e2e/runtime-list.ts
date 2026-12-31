// A computer card's "N runtimes" button on the Computers page, and the list it opens.
import { until } from './processes.ts'

import type { Locator, Page } from 'playwright-core'

/** The runtimes button of every card in `scope`. */
export const runtimeLists = (scope: Page | Locator) => scope.locator('button.desk-runtimes')

/** Opens the list behind one card's button and returns its rows named `name`; without any, it is closed again. */
export async function runtimeRows(page: Page, list: Locator, name: string | RegExp) {
  const menu = page.getByRole('menu')

  await list.click({ timeout: 5_000 })
  await menu.waitFor({ timeout: 5_000 })
  const rows = menu.getByRole('menuitem', { name, exact: true })

  if ((await rows.count()) === 0) {
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
  }

  return rows
}

/** Finds the runtime on whichever computer lists it and leaves that list open. */
export async function findRuntime(page: Page, name: string | RegExp) {
  const lists = runtimeLists(page)
  let found: Locator | undefined

  // The list re-renders while the computers load, so a button can be gone mid-click: try again.
  await until(`a computer to list ${String(name)}`, async () => {
    for (let at = 0; at < (await lists.count()); at++) {
      const rows = await runtimeRows(page, lists.nth(at), name)

      if ((await rows.count()) > 0) {
        found = rows.first()

        return true
      }
    }

    return false
  })

  return found!
}

/** Opens a runtime's details from its computer's card. */
export const openRuntime = async (page: Page, name: string | RegExp) =>
  (await findRuntime(page, name)).click()

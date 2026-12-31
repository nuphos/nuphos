// #7289: what every row of the runtime menu has to keep, whatever its name, badge and usage are.
import { check } from './channel/runtime-usage-rows.ts'

import type { Locator } from 'playwright-core'

/** Every row's usage ends inside the menu's padding, and the menu has nothing to scroll sideways.
 *  Call it once the menu has settled: its opening scale changes what is measured. */
export async function checkFit(submenu: Locator, when: string) {
  const drawn = await submenu.evaluate((root) => {
    const { paddingRight } = getComputedStyle(root)
    const left = root.getBoundingClientRect().left + root.clientLeft

    return {
      contentRight: left + root.clientWidth - Number.parseFloat(paddingRight),
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      rows: [...root.querySelectorAll('[role="menuitem"]')].map((row) => ({
        text: row.textContent ?? '',
        // A row with no usage is measured itself.
        right: (row.querySelector('[role="img"]') ?? row).getBoundingClientRect().right,
      })),
    }
  })

  console.log(`#7289 fit, ${when}: ${JSON.stringify(drawn)}`)
  check(
    `${when}: every row's usage ends inside the menu`,
    drawn.rows.length > 0 && drawn.rows.every((row) => row.right <= drawn.contentRight + 0.5),
    drawn,
  )
  check(`${when}: the menu does not scroll sideways`, drawn.scrollWidth <= drawn.clientWidth, drawn)
}

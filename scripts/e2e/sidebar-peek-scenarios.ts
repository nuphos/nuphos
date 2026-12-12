// A sidebar hidden with its own toggle stays hidden under the pointer (#6517): it slid away from
// under the pointer, which used to count as hovering it and float it straight back.
import { artifacts, until } from './processes.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const shot = async (page: Page, name: string) => {
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })
  await page.screenshot({ path: `${artifacts}/${name}.png` })
}

export const sidebarPeekScenarios: Scenario[] = [
  {
    name: 'a sidebar hidden with the pointer over it stays hidden, and peeks again from the left edge once the pointer has left',
    run: async (page) => {
      const aside = page.locator('aside.sidebar-surface')
      // Only a sidebar that is showing, docked or floating, is a focus region.
      const showing = async () => (await aside.getAttribute('data-focus-region')) === 'sidebar'
      const hidden = (when: string) =>
        until(`the sidebar to be hidden ${when}`, async () => !(await showing()), 10_000)
      const peeks = (when: string) => until(`the sidebar to peek ${when}`, showing, 10_000)
      const width = (await aside.boundingBox())?.width ?? 0

      // Stepwise, as a hand moves: one jump does not always leave the sidebar's edge on the way.
      const away = () => page.mouse.move(width + 200, 300, { steps: 8 })

      if (!width) throw new Error('The sidebar has no width')
      await shot(page, 'sidebar-peek-0-shown-light')
      // The toggle sits inside the sidebar, so the pointer stays over it as it slides away.
      await aside.getByRole('button', { name: 'Hide sidebar' }).click()
      await hidden('after its toggle was clicked')
      // Past the slide (340ms) and a beat more: a sidebar that would float back has done so.
      await page.waitForTimeout(1200)
      await hidden('with the pointer still over where it was')
      await shot(page, 'sidebar-peek-1-hidden-light')
      // Moving inside the old width is no hover on a sidebar that has gone.
      await page.mouse.move(width / 2, 300)
      await page.waitForTimeout(400)
      await hidden('with the pointer moving inside its old width')
      // Out past the old width, then back to the left edge: the peek works again.
      await away()
      await page.mouse.move(2, 300, { steps: 4 })
      await peeks('from the left edge')
      await page.waitForTimeout(600)
      await shot(page, 'sidebar-peek-2-peeking-light')
      await away()
      await hidden('once the pointer left it')
      // Hidden again with the pointer over its toggle; the pointer leaves the window, and comes
      // back at the left edge, where nothing has crossed the old width in between.
      await page.mouse.move(2, 300)
      await peeks('from the left edge again')
      await aside.getByRole('button', { name: 'Show sidebar' }).click()
      await away()
      await aside.getByRole('button', { name: 'Hide sidebar' }).click()
      await hidden('after its toggle was clicked again')
      await page.evaluate(() =>
        document.documentElement.dispatchEvent(new MouseEvent('mouseleave')),
      )
      await page.mouse.move(2, 300)
      await peeks('after the pointer left the window and came back at the left edge')
      // Docked again for the scenarios after this one.
      await aside.getByRole('button', { name: 'Show sidebar' }).click()
      await away()
      await until('the sidebar to be docked', showing, 10_000)
    },
  },
]

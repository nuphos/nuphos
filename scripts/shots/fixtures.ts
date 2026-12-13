// What a shot test gets: `app`, the Desktop window in its project's locale and theme with the
// clock stopped at DOCS_SHOTS_NOW, and `shot`, which saves one element of it as a PNG named
// after the test for scripts/docs-shots.sh to encode.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { test as base } from '@playwright/test'

import { NOW } from './sets.ts'
import { readApp } from './setup.ts'

import type { Locale, Theme } from './sets.ts'
import type { CDPSession, Locator, Page } from 'playwright-core'

const OUT = process.env.DOCS_SHOTS_OUT ?? join(process.cwd(), 'target/docs-shots-png')
const VIEWPORT = { width: 1440, height: 900 }

type Meta = { set: string; locale: Locale; theme: Theme; scale: number }

export type ShotOptions = {
  /** CSS pixels of the page kept around the element. */
  pad?: number
  /** Elements whose text changes between runs: their text, and their children's, is hidden,
   *  their box kept. */
  blank?: Locator[]
  /** Cover the page behind the element, so its padding shows the window's background only. */
  alone?: boolean
  /** Elements left out of the shot altogether, such as one whose live figures change. */
  hide?: Locator[]
}
export type Shot = (target: Locator, options?: ShotOptions) => Promise<void>

/** The window at a fixed size and scale, in UTC and without motion, for the worker's project. */
async function fixWindow(page: Page, cdp: CDPSession, { theme, scale }: Meta) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    ...VIEWPORT,
    deviceScaleFactor: scale,
    mobile: false,
  })
  await cdp.send('Emulation.setTimezoneOverride', { timezoneId: 'UTC' })
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
}

/** Runs in the page. Reduced motion leaves CSS transitions running, such as a hover fading out
 *  or a row turning selected: jumps every one that ends to its end, as waiting for them hung. */
function settle() {
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().endTime === Infinity) continue
    try {
      animation.finish()
    } catch {
      // A transition that can't end, such as one at zero speed, is left as it is.
    }
  }
}

export const test = base.extend<{ app: Page; shot: Shot }, { window: Page }>({
  window: [
    async ({ playwright }, use) => {
      const { cdp: url, vitePort } = readApp()
      const browser = await playwright.chromium.connectOverCDP(url)
      const page = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().includes(`:${String(vitePort)}`))

      if (!page) throw new Error('The app window is not open')
      await use(page)
    },
    { scope: 'worker' },
  ],

  app: async ({ window: page }, use, testInfo) => {
    const meta = testInfo.project.metadata as Meta
    const { locale, theme, scale } = meta

    // The locale is read once as the renderer loads, so set both, then reload.
    await page.clock.setFixedTime(NOW)
    await page.evaluate(
      ([l, t]) => {
        localStorage.setItem('nuphos.locale', l)
        localStorage.setItem('atlas.theme', t)
      },
      [locale, theme],
    )
    await page.reload({ waitUntil: 'load' })
    const now = await page.evaluate(() => Date.now())

    if (now !== NOW.getTime())
      throw new Error(
        `The window's clock reads ${new Date(now).toISOString()}, not ${NOW.toISOString()}`,
      )
    // A reload drops the emulated metrics, and detaching the session that set them would too.
    const cdp = await page.context().newCDPSession(page)

    await fixWindow(page, cdp, meta)
    const dpr = await page.evaluate(() => window.devicePixelRatio)

    if (dpr !== scale)
      throw new Error(`The window's device scale is ${String(dpr)}, not ${String(scale)}`)
    // The renderer paints the signed-in shell a few seconds after load.
    await page.getByRole('button', { name: 'Search', exact: true }).waitFor({ timeout: 60_000 })
    await use(page)
    await cdp.detach().catch(() => {})
  },

  shot: async ({ app: page }, use, testInfo) => {
    const { set, locale, theme, scale } = testInfo.project.metadata as Meta

    await use(async (target, { pad = 24, blank = [], alone = false, hide = [] } = {}) => {
      await target.waitFor()
      await page.evaluate(() => document.fonts.ready)
      for (const element of hide)
        await element.evaluate((node) => {
          node.style.display = 'none'
        })
      for (const element of blank)
        await element.evaluate((node) => {
          for (const each of [node, ...node.querySelectorAll<HTMLElement>('*')])
            each.style.color = 'transparent'
        })
      // The element's top layer, the dialog's overlay say, gets the window's background and
      // loses what else it holds, such as a dimming backdrop, and the page behind it is hidden.
      if (alone)
        await target.evaluate((node) => {
          const layer = node.closest<HTMLElement>('body > *')
          const background = [document.body, document.documentElement]
            .map((element) => getComputedStyle(element).backgroundColor)
            .find((color) => color !== 'rgba(0, 0, 0, 0)')

          if (!layer || !background)
            throw new Error('The element has no layer or the window no background')
          layer.style.background = background
          layer.style.backdropFilter = 'none'
          for (const other of document.body.children)
            if (other !== layer && other instanceof HTMLElement) other.style.visibility = 'hidden'
          for (const element of layer.querySelectorAll<HTMLElement>('*'))
            if (!element.contains(node) && !node.contains(element))
              element.style.visibility = 'hidden'
        })
      await page.evaluate(settle)
      const box = await target.boundingBox()

      if (!box) throw new Error('The element to shoot has no box')
      const x = Math.max(0, Math.floor(box.x - pad))
      const y = Math.max(0, Math.floor(box.y - pad))
      const clip = {
        x,
        y,
        width: Math.min(VIEWPORT.width, Math.ceil(box.x + box.width + pad)) - x,
        height: Math.min(VIEWPORT.height, Math.ceil(box.y + box.height + pad)) - y,
      }
      const path = join(OUT, set, locale, theme, `${testInfo.title}.png`)

      // A clipped shot comes out at one pixel per CSS pixel even at the emulated device scale,
      // in Playwright's screenshot and Chromium's alike, so ask Chromium to scale the clip.
      const cdp = await page.context().newCDPSession(page)
      const { data } = (await cdp.send('Page.captureScreenshot', {
        format: 'png',
        clip: { ...clip, scale },
      })) as { data: string }

      await cdp.detach()

      const png = Buffer.from(data, 'base64')
      const width = png.readUInt32BE(16)

      if (width !== clip.width * scale)
        throw new Error(`The shot is ${String(width)}px wide, not ${String(clip.width * scale)}`)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, png)
    })
  },
})

export { expect } from '@playwright/test'

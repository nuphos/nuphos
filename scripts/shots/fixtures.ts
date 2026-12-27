// What a shot test gets: `app`, the Desktop window in its project's locale and theme with the
// clock stopped at DOCS_SHOTS_NOW, and `shot`, which saves one element of it as a PNG named
// after the test for scripts/docs-shots.sh to encode.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { test as base } from '@playwright/test'

import { t } from './i18n.ts'
import { NOW } from './sets.ts'
import { readApp } from './setup.ts'

import type { Locale, Theme } from './sets.ts'
import type { CDPSession, Locator, Page } from 'playwright-core'

const OUT = process.env.DOCS_SHOTS_OUT ?? join(process.cwd(), 'target/docs-shots-png')
const VIEWPORT = { width: 1440, height: 1000 }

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
  /** Elements shot along with it, such as the menu it opened beside it, kept by `alone` too. */
  with?: Locator[]
  /** Leave the pointer where the test put it, on what it hovers on purpose. */
  hover?: boolean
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

/** Runs in the page. Resolves true once nothing in it has changed for `quiet` ms, as script-driven
 *  motion (a greeting's words rising in) and timers (a computer turning open) leave it alone,
 *  or false after `limit` ms, if something keeps changing. */
async function still({ quiet, limit }: { quiet: number; limit: number }) {
  return new Promise<boolean>((resolve) => {
    const timers = { quiet: 0, limit: 0 }
    const observer = new MutationObserver(() => {
      window.clearTimeout(timers.quiet)
      timers.quiet = window.setTimeout(() => end(true), quiet)
    })
    const end = (calm: boolean) => {
      observer.disconnect()
      window.clearTimeout(timers.quiet)
      window.clearTimeout(timers.limit)
      resolve(calm)
    }

    observer.observe(document.body, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    })
    timers.quiet = window.setTimeout(() => end(true), quiet)
    timers.limit = window.setTimeout(() => end(false), limit)
  })
}

/** Runs in the page. Resolves after two frames, by when Chromium has drawn what came before. */
async function frames() {
  for (const _ of [1, 2])
    await new Promise((resolve) => {
      requestAnimationFrame(resolve)
    })
}

type Box = { x: number; y: number; width: number; height: number }

/** The smallest box that holds all of `boxes`. */
function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x))
  const y = Math.min(...boxes.map((box) => box.y))
  const right = Math.max(...boxes.map((box) => box.x + box.width))
  const bottom = Math.max(...boxes.map((box) => box.y + box.height))

  return { x, y, width: right - x, height: bottom - y }
}

/** The window's `clip` at its scale, which Playwright's clipped screenshot drops, as a PNG shot
 *  until two in a row agree, as Chromium may still be redrawing what the last steps changed. */
async function capture(page: Page, clip: Box & { scale: number }, title: string) {
  const cdp = await page.context().newCDPSession(page)
  const once = async () => {
    const { data } = (await cdp.send('Page.captureScreenshot', { format: 'png', clip })) as {
      data: string
    }

    return Buffer.from(data, 'base64')
  }
  let png = await once()

  for (let tries = 1; ; tries++) {
    await page.evaluate(frames)
    await page.evaluate(settle)
    const again = await once()

    if (again.equals(png)) break
    png = again
    if (tries === 5) {
      console.warn(`${title}: the window kept redrawing; shot as it was`)
      break
    }
  }
  await cdp.detach()

  return png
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

    // Storage is read once as the renderer loads, so set it, then reload. It starts as it was once
    // signed in, whatever the shot before left in it, such as the chat it opened or bot details.
    await page.clock.setFixedTime(NOW)
    const cdp = await page.context().newCDPSession(page)

    // Before the reload too, so the renderer lays the page out and draws its text at the set's
    // scale from the first frame, rather than at the window's own and then again.
    await fixWindow(page, cdp, meta)
    await page.evaluate(
      ({ storage, l, t }) => {
        localStorage.clear()
        for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value)
        localStorage.setItem('nuphos.locale', l)
        localStorage.setItem('atlas.theme', t)
      },
      { storage: readApp().storage, l: locale, t: theme },
    )
    await page.reload({ waitUntil: 'load' })
    const now = await page.evaluate(() => Date.now())

    if (now !== NOW.getTime())
      throw new Error(
        `The window's clock reads ${new Date(now).toISOString()}, not ${NOW.toISOString()}`,
      )
    // And again after it, should the reload have dropped them. Detaching the session would.
    await fixWindow(page, cdp, meta)
    const dpr = await page.evaluate(() => window.devicePixelRatio)

    if (dpr !== scale)
      throw new Error(`The window's device scale is ${String(dpr)}, not ${String(scale)}`)
    // The renderer paints the signed-in shell a few seconds after load.
    await page.getByRole('button', { name: t('Search'), exact: true }).waitFor({ timeout: 60_000 })
    await use(page)
    await cdp.detach().catch(() => {})
  },

  shot: async ({ app: page }, use, testInfo) => {
    const { set, locale, theme, scale } = testInfo.project.metadata as Meta

    await use(async (target, options = {}) => {
      const {
        pad = 24,
        blank = [],
        alone = false,
        hide = [],
        with: also = [],
        hover = false,
      } = options

      // Off what the last click or the page under it left hovered, which Chromium updates late.
      if (!hover) await page.mouse.move(0, 0)
      await target.waitFor()
      await page.evaluate(() => document.fonts.ready)
      if (!(await page.evaluate(still, { quiet: 500, limit: 5000 })))
        console.warn(`${testInfo.title}: the window kept changing; shot as it was`)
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
      const kept = await Promise.all(also.map(async (each) => each.elementHandle()))

      if (alone)
        await target.evaluate((node, others) => {
          const shown = [node, ...others]
          const layers = new Set(others.map((other) => other.closest('body > *')))
          const layer = node.closest<HTMLElement>('body > *')
          const background = [document.body, document.documentElement]
            .map((element) => getComputedStyle(element).backgroundColor)
            .find((color) => color !== 'rgba(0, 0, 0, 0)')

          if (!layer || !background)
            throw new Error('The element has no layer or the window no background')
          layer.style.background = background
          layer.style.backdropFilter = 'none'
          for (const other of document.body.children)
            if (other !== layer && !layers.has(other) && other instanceof HTMLElement)
              other.style.visibility = 'hidden'
          for (const element of layer.querySelectorAll<HTMLElement>('*'))
            if (!shown.some((each) => element.contains(each) || each.contains(element)))
              element.style.visibility = 'hidden'
        }, kept)
      // Chromium's capture draws a blinking caret, so the shot would catch it or not.
      await page.addStyleTag({ content: '* { caret-color: transparent !important; }' })
      await page.evaluate(settle)
      const boxes = await Promise.all([target, ...also].map(async (each) => each.boundingBox()))

      if (boxes.some((each) => !each)) throw new Error('An element to shoot has no box')
      const box = union(boxes.filter((each) => each !== null))
      const x = Math.max(0, Math.floor(box.x - pad))
      const y = Math.max(0, Math.floor(box.y - pad))
      const clip = {
        x,
        y,
        width: Math.min(VIEWPORT.width, Math.ceil(box.x + box.width + pad)) - x,
        height: Math.min(VIEWPORT.height, Math.ceil(box.y + box.height + pad)) - y,
      }
      const path = join(OUT, set, locale, theme, `${testInfo.title}.png`)

      const png = await capture(page, { ...clip, scale }, testInfo.title)

      const width = png.readUInt32BE(16)

      if (width !== clip.width * scale)
        throw new Error(`The shot is ${String(width)}px wide, not ${String(clip.width * scale)}`)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, png)
    })
  },
})

export { expect } from '@playwright/test'

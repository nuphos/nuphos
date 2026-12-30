// #6248: the composer chip and Bot details show a runtime's 5-hour and weekly usage on a line
// each. A made-up computer reports six agents' usage to the real backend and Desktop.
import { openBotChat } from '../channel-quotes.ts'
import { computerWithUsage, pickRuntime } from '../channel-helpers.ts'
import { artifacts } from '../processes.ts'
import { newTask, openModelChip, pickAgent, pickInRow, setBotDetails } from '../ui.ts'
import { agents, claude } from '../usage-fixtures.ts'

import type { Locator, Page } from 'playwright-core'
import type { Scenario } from '../ui.ts'

const COMPUTER = 'Studio Mac'

export function check(name: string, ok: boolean, detail: unknown) {
  if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}`)
}

const light = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })

/** How a menu's group label is drawn: its colour, size, weight, letter spacing and case. */
export const labelStyle = (label: Locator) =>
  label.evaluate((el) => {
    const { color, fontSize, fontWeight, letterSpacing, textTransform } = getComputedStyle(el)

    return [color, fontSize, fontWeight, letterSpacing, textTransform].join(' ')
  })

/** The same for the model picker's first group of models, on the fixture agent, which has some. */
export async function modelLabelStyle(page: Page) {
  await pickAgent(page, 'E2E fixture agent')
  await openModelChip(page)
  const menu = page.getByRole('menu')
  const group = menu.getByRole('group').filter({ has: page.getByRole('menuitemcheckbox') })
  const style = await labelStyle(group.first().locator(':scope > :first-child'))

  await page.keyboard.press('Escape')
  await menu.first().waitFor({ state: 'hidden', timeout: 5_000 })

  return style
}

const scenario: Scenario = {
  name: 'the chip and Bot details show the 5-hour and weekly usage on a line each',
  run: async (page, stack) => {
    await light(page)
    const forget = await computerWithUsage(stack, COMPUTER, undefined, undefined, claude, agents)

    try {
      // Bot details: the Runtime section.
      await openBotChat(page)
      await pickRuntime(page, COMPUTER, /^Claude Code/)
      await setBotDetails(page, true)
      const details = page.getByRole('complementary', { name: 'Bot details' })

      // The gauges follow the usage poll: wait for the second window's, not for a while.
      const gauges = details.getByRole('progressbar', { name: 'Usage remaining' })

      await gauges.nth(1).waitFor({ timeout: 30_000 })
      const bars = await gauges.count()

      const gauge = await details
        .getByRole('progressbar', { name: 'Usage remaining' })
        .first()
        .boundingBox()

      check(
        'Bot details: one gauge per window, each with a width',
        bars === 2 && (gauge?.width ?? 0) > 20,
        { bars, gauge },
      )
      await details.screenshot({ path: `${artifacts}/usage-rows-bot-details-light.png` })
      await setBotDetails(page, false)
      // The Bot goes back to the fixture runtime, as the scenarios after this one need it to answer.
      await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)

      // The runtime menu: the computer's submenu.
      await newTask(page)
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      const row = page
        .getByRole('menu')
        .getByRole('menuitem')
        .filter({ hasText: COMPUTER })
        .and(page.locator('[aria-haspopup="menu"]'))
        .first()

      await row.hover()
      const submenu = page.locator('[role="menu"][data-nested][data-open]').last()

      await submenu.getByText('Claude Code').first().waitFor({ timeout: 30_000 })
      await submenu.getByText('Grok').first().waitFor({ timeout: 30_000 })
      await page.waitForTimeout(800)
      const text = (await submenu.textContent()) ?? ''
      const box = await submenu.boundingBox()

      check('the Opus window stays out of the lines', !/12%/u.test(text), text)
      check('the submenu is 368 wide', Math.round(box?.width ?? 0) === 368, box)
      await page.screenshot({ path: `${artifacts}/usage-rows-menu-light.png` })

      await pickInRow(page, COMPUTER, /^Claude Code/)

      // The composer chip.
      const composer = page.locator('.composer-surface:visible').last()
      const week = composer.getByText('Week', { exact: true })
      const session = composer.getByText('5h', { exact: true })

      await week.waitFor({ timeout: 30_000 })
      await page.mouse.move(0, 0)
      // The fixture runtime lists no models, so the model chip's label is set to a real-length one.
      const layout = await composer.evaluate((root) => {
        const chip = root.querySelector('[data-model-chip]')
        const label = [...(chip?.querySelectorAll('span') ?? [])].find(
          (el) => el.children.length === 0 && el.textContent === 'Model settings',
        )

        if (label) label.textContent = 'Sonnet 4.6 · High'

        const gauge = [...root.querySelectorAll('[role="progressbar"]')].find(
          (el) => el.clientWidth > 0,
        )
        const usage = gauge?.parentElement?.closest('span.shrink-0')
        const runtime = root.querySelector('button[aria-label^="Runtime:"]')
        const rect = (el: Element | null | undefined) => el?.getBoundingClientRect()
        const [button, mine, model, bounds] = [runtime, usage, chip, root].map(rect)

        return {
          composer: Math.round(bounds?.width ?? 0),
          font: getComputedStyle(root).fontFamily,
          // The usage chip lives inside the Runtime button.
          usageWhole:
            usage instanceof HTMLElement &&
            usage.scrollWidth <= usage.clientWidth &&
            !!mine &&
            !!button &&
            mine.left >= button.left &&
            mine.right <= button.right + 0.5,
          apart: !!button && !!model && button.right <= model.left + 0.5,
          inside:
            !!bounds &&
            !!button &&
            !!model &&
            button.left >= bounds.left &&
            model.right <= bounds.right + 0.5,
          edges: [bounds, button, mine, model].map(
            (box) => `${Math.round(box?.left ?? 0)}-${Math.round(box?.right ?? 0)}`,
          ),
        }
      })
      const chipGauge = await composer.getByRole('progressbar').first().boundingBox()

      check('hero: only the tightest window shows', !(await session.isVisible()), null)
      check('hero: the gauge keeps 40px', (chipGauge?.width ?? 0) >= 40, chipGauge)
      // A long runtime name may truncate on a fallback font: only the chip must stay whole and
      // the Runtime button and the model chip must stay apart inside the composer.
      check(
        'hero: the usage chip is whole and the controls neither overlap nor leave the composer',
        layout.usageWhole && layout.apart && layout.inside,
        layout,
      )
      await page.screenshot({ path: `${artifacts}/usage-rows-chip-hero-light.png` })

      // With a short runtime name the strict check holds on both fonts: the chip must not eat
      // the name or the model at a normal width.
      const cut = await composer.evaluate((root) => {
        const name = root.querySelector('button[aria-label^="Runtime:"] span.truncate')

        if (name) name.textContent = 'Claude Code'

        return [
          root.querySelector('[data-model-chip]'),
          name,
          ...root.querySelectorAll('[data-model-chip] span'),
        ]
          .filter((el) => el instanceof HTMLElement)
          .map((el) => el.scrollWidth > el.clientWidth)
      })

      check(
        'hero: with a short runtime name, nothing is cut',
        cut.length >= 3 && !cut.some(Boolean),
        cut,
      )
      await composer.getByRole('progressbar').first().hover()
      await page.getByText(/Opus/u).first().waitFor({ timeout: 10_000 })
      await page.screenshot({ path: `${artifacts}/usage-rows-chip-tooltip-light.png` })
      await page.mouse.move(0, 0)

      const cdp = await page.context().newCDPSession(page)
      const height = await page.evaluate(() => window.innerHeight)

      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 600,
        height,
        deviceScaleFactor: 0,
        mobile: false,
      })
      check(
        'a narrow chip keeps only the tighter weekly window',
        !(await session.isVisible()) && (await week.isVisible()),
        null,
      )
      await page.waitForTimeout(300)
      await page.screenshot({ path: `${artifacts}/usage-rows-chip-narrow-light.png` })
      await cdp.send('Emulation.clearDeviceMetricsOverride')

      // A used-up window, in red with when it resets.
      await pickRuntime(page, COMPUTER, /^Codex/)
      await composer.getByText(/^0%$/u).waitFor({ timeout: 30_000 })
      await page.mouse.move(0, 0)
      check(
        'used up: the weekly line shows when it resets',
        /Week.*0%\s*\d+[dh]/u.test((await composer.textContent()) ?? ''),
        await composer.textContent(),
      )
      await page.screenshot({ path: `${artifacts}/usage-rows-chip-exhausted-light.png` })

      // Quota per model: the tightest window, with its model.
      await pickRuntime(page, COMPUTER, /^Antigravity/)
      await composer.getByText(/Claude & GPT/u).waitFor({ timeout: 30_000 })
      await page.mouse.move(0, 0)
      await page.screenshot({ path: `${artifacts}/usage-rows-chip-per-model-light.png` })
    } finally {
      forget()
    }
  },
}

export default scenario

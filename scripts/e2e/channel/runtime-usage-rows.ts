// #6248: the runtime menu, the composer chip and Bot details show a runtime's 5-hour and weekly
// usage on a line each. A made-up computer reports six agents' usage to the real backend and Desktop.
import { openBotChat } from '../channel-quotes.ts'
import { computerWithUsage, pickRuntime } from '../channel-helpers.ts'
import { artifacts } from '../processes.ts'
import { newTask, pickInRow, setBotDetails } from '../ui.ts'

import type { Page } from 'playwright-core'
import type { Scenario } from '../ui.ts'

const COMPUTER = 'Studio Mac'
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
const ready = { cli: { installed: true, loggedIn: true }, usageAt: new Date().toISOString() }

function check(name: string, ok: boolean, detail: unknown) {
  if (!ok) throw new Error(`${name}: ${JSON.stringify(detail)}`)
}

const codexWindow = (used: number, seconds: number, resetHours: number) => ({
  used_percent: used,
  limit_window_seconds: seconds,
  reset_after_seconds: resetHours * 3600,
})
const agents = {
  codex: {
    ...ready,
    usage: {
      plan_type: 'plus',
      rate_limit: {
        primary_window: codexWindow(38, 18_000, 1.2),
        secondary_window: codexWindow(100, 604_800, 53),
      },
    },
  },
  dsh: {
    ...ready,
    usage: {
      usage: {
        rolling: { percent: 10, resetsAt: inHours(3.1) },
        weekly: { percent: 25, resetsAt: inHours(101) },
      },
    },
  },
  // Quota per model group: Gemini has room, Claude & GPT is used up (a reset time, no fraction).
  antigravity: {
    ...ready,
    usage: {
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              buckets: [
                { id: 'gemini-5h', remaining_fraction: 0.87, reset_time: inHours(3.5) },
                { id: 'gemini-weekly', remaining_fraction: 0.85, reset_time: inHours(101) },
              ],
            },
            { buckets: [{ id: '3p-5h', reset_time: inHours(2.2) }] },
          ],
        },
      },
    },
  },
  grok: {
    ...ready,
    usage: {
      config: { creditUsagePercent: 45, currentPeriod: { type: 'USAGE_PERIOD_TYPE_MONTHLY' } },
    },
  },
}
const claude = {
  five_hour: { utilization: 0, resets_at: inHours(4.8) },
  seven_day: { utilization: 82, resets_at: inHours(53) },
  seven_day_opus: { utilization: 88, resets_at: inHours(101) },
}

const light = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })

const scenario: Scenario = {
  name: 'the runtime menu, chip and Bot details show the 5-hour and weekly usage on a line each',
  run: async (page, stack) => {
    await light(page)
    const forget = await computerWithUsage(stack, COMPUTER, undefined, undefined, claude, agents)

    try {
      // Bot details: the Runtime section.
      await openBotChat(page)
      await pickRuntime(page, COMPUTER, /^Claude Code/)
      await setBotDetails(page, true)
      const details = page.getByRole('complementary', { name: 'Bot details' })

      await page.waitForTimeout(500)
      const bars = await details.getByRole('progressbar', { name: 'Usage remaining' }).count()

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
      await pickRuntime(page, 'E2E fixture agent', /^E2E fixture agent.*Claude Code/)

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

      check('Claude Code: 5h 100%, Week 18%', /5h.*100%.*Week.*18%/u.test(text), text)
      check('Codex: 5h 62%, Week 0%', /5h.*62%.*Week.*0%/u.test(text), text)
      check('OpenCode Go: Roll 90%, Week 75%', /Roll.*90%.*Week.*75%/u.test(text), text)
      check(
        'Antigravity: its tightest 5h and Week windows, named by model',
        /5h Claude & GPT.*0%.*Week Gemini.*85%/u.test(text),
        text,
      )
      check('Grok: Month 55%', /Month.*55%/u.test(text), text)
      check('the Opus window stays out of the lines', !/12%/u.test(text), text)
      const menuGauge = await submenu.getByRole('progressbar').first().boundingBox()

      check('the menu gauges have a width', (menuGauge?.width ?? 0) > 20, menuGauge)
      const aligned = await submenu.evaluate((root) => {
        const edge = root.getBoundingClientRect().right
        const bars = [...root.querySelectorAll('[role="progressbar"]')].map((el) =>
          el.getBoundingClientRect(),
        )
        const resets = [...root.querySelectorAll('svg.lucide-rotate-cw')].map(
          (el) => el.parentElement?.getBoundingClientRect().right ?? 0,
        )

        return {
          sameGauge: bars.every(
            (r) =>
              Math.round(r.left) === Math.round(bars[0].left) &&
              Math.round(r.width) === Math.round(bars[0].width),
          ),
          resetsInside: resets.every((right) => right <= edge),
        }
      })

      check(
        'every runtime shares one gauge column and no reset overflows',
        aligned.sameGauge && aligned.resetsInside,
        aligned,
      )
      check('a scoped runtime widens the submenu to 336', Math.round(box?.width ?? 0) === 336, box)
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

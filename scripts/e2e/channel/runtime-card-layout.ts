// The Runtime card in Bot details, with a runtime that reports usage: its gauges stay inside the
// card whatever the width, language and reset text, and the Runtime row and its usage are one
// button, hovered and pressed together, apart from the Model row below.
import { computerWithUsage, pickRuntime } from '../channel-helpers.ts'
import { openBotChat } from '../channel-quotes.ts'
import { artifacts } from '../processes.ts'
import { setBotDetails } from '../ui.ts'
import { agents, claude } from '../usage-fixtures.ts'

import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

const COMPUTER = 'Studio Mac'
const NARROW = { width: 820, height: 760, deviceScaleFactor: 0, mobile: false }
const TRANSPARENT = 'rgba(0, 0, 0, 0)'

const theme = (page: Page, name: 'light' | 'dark') =>
  page.evaluate((next) => {
    document.documentElement.classList.remove('dark', 'light')
    document.documentElement.classList.add(next)
  }, name)

/** The panel is a complementary landmark in every language, so no name is matched. */
const panel = (page: Page) =>
  page
    .getByRole('complementary')
    .filter({ has: page.getByRole('progressbar') })
    .last()

// Every state is shot and measured before the scenario fails, so one run shows all that is off.
const problems: string[] = []

function check(name: string, ok: boolean, detail: unknown) {
  if (!ok) problems.push(`${name}: ${JSON.stringify(detail)}`)
}

/** What the card shows at the current width and language. */
async function checkCard(page: Page, state: string, unscoped: boolean) {
  const details = panel(page)
  // The Runtime row is the card's first button, whether or not the gauges are inside it.
  const trigger = details
    .locator('section')
    .filter({ has: page.getByRole('progressbar') })
    .locator('button')
    .first()
  const gauges = details.getByRole('progressbar')

  await trigger.waitFor()

  check(`${state}: one gauge per window`, (await gauges.count()) === 2, await gauges.count())
  const layout = await trigger.evaluate((button) => {
    const card = button.closest('section')
    const cardRight = card?.getBoundingClientRect().right ?? 0
    const bounds = button.getBoundingClientRect()
    const shown = (el: Element) => el.getClientRects().length > 0
    const parts = [...(card?.querySelectorAll('*') ?? [])].filter(shown)
    const footer = card?.querySelector('[role="progressbar"]')?.closest('.grid')
    const model = [...(card?.querySelectorAll('button') ?? [])].find((other) => other !== button)

    return {
      cardRight: Math.round(cardRight),
      stickingOut: parts
        .filter((el) => el.getBoundingClientRect().right > cardRight + 0.5)
        .map((el) => el.textContent?.trim().slice(0, 20) || el.tagName),
      cutOff: [...(footer?.querySelectorAll('*') ?? [])]
        .filter((el) => el.children.length === 0 && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent?.trim()),
      gauges: [...(card?.querySelectorAll('[role="progressbar"]') ?? [])].map((el) => {
        const box = el.getBoundingClientRect()

        return { top: box.top, bottom: box.bottom, width: Math.round(box.width) }
      }),
      button: { top: bounds.top, bottom: bounds.bottom },
      modelTop: model?.getBoundingClientRect().top ?? null,
    }
  })

  check(`${state}: nothing leaves the card`, !layout.stickingOut.length, layout)
  check(`${state}: no text is cut off`, !layout.cutOff.length, layout)
  check(
    `${state}: each gauge keeps a width (past its 24px floor when the names are short) and sits inside the button`,
    layout.gauges.every(
      (g) =>
        g.width >= (unscoped ? 25 : 24) &&
        g.top >= layout.button.top &&
        g.bottom <= layout.button.bottom,
    ),
    layout,
  )
  check(
    `${state}: the Model row starts below the button`,
    layout.modelTop !== null && layout.modelTop >= layout.button.bottom - 0.5,
    layout,
  )

  // One hover covers the row and its usage: the pointer on a gauge lights the whole button, and
  // on the Model row below it does not. A floating panel closes once the pointer leaves it, so
  // the pointer rests on the Model row.
  const model = trigger.locator('xpath=following::button[1]')

  for (const name of ['light', 'dark'] as const) {
    await theme(page, name)
    await model.hover()
    await page.waitForTimeout(250)
    const underModel = await trigger.evaluate((b) => getComputedStyle(b).backgroundColor)

    check(
      `${state} ${name}: the Model row leaves the button unlit`,
      underModel === TRANSPARENT,
      underModel,
    )
    await details.screenshot({ path: `${artifacts}/runtime-card-${state}-${name}.png` })
    await gauges.first().hover()
    await page.waitForTimeout(250)
    const onGauge = await trigger.evaluate((b) => getComputedStyle(b).backgroundColor)

    check(`${state} ${name}: a gauge lights the whole button`, onGauge !== TRANSPARENT, onGauge)
    await details.screenshot({ path: `${artifacts}/runtime-card-${state}-${name}-hover.png` })
  }
  // A keyboard user tabs onto the button, and its focus ring covers both rows.
  // The focus goes to the Model row and back, so it stays in the panel, which a floating panel
  // closes once focus leaves it.
  await trigger.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  const focus = await trigger.evaluate((b) => ({
    focused: document.activeElement === b && b.matches(':focus-visible'),
    ring: getComputedStyle(b).boxShadow !== 'none' || getComputedStyle(b).outlineStyle !== 'none',
    description: document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent,
  }))

  check(`${state}: Tab reaches the button, with a ring`, focus.focused && focus.ring, focus)
  check(`${state}: the button is described by its usage`, Boolean(focus.description?.trim()), focus)
  await details.screenshot({ path: `${artifacts}/runtime-card-${state}-focus.png` })
  await model.hover()
}

const scenario: Scenario = {
  name: 'the Runtime card keeps its usage inside one hover area, in every width and language',
  run: async (page, stack) => {
    problems.length = 0
    const forget = await computerWithUsage(stack, COMPUTER, undefined, undefined, claude, agents)
    const cdp = await page.context().newCDPSession(page)

    try {
      await openBotChat(page)
      // Claude Code reports a 5h and a Week window; Antigravity names its windows by model, the
      // longest labels a card shows.
      for (const [runtime, unscoped] of [
        [/^Claude Code/, true],
        [/^Antigravity/, false],
      ] as const) {
        const tag = unscoped ? 'unscoped' : 'scoped'

        await pickRuntime(page, COMPUTER, runtime)
        await setBotDetails(page, true)
        await panel(page).getByRole('progressbar').first().waitFor({ timeout: 30_000 })
        await checkCard(page, `${tag}-wide-en`, unscoped)

        await cdp.send('Emulation.setDeviceMetricsOverride', NARROW)
        await page.locator('[data-summary-toggle]:visible').first().click()
        await checkCard(page, `${tag}-narrow-en`, unscoped)
        await cdp.send('Emulation.clearDeviceMetricsOverride')
      }

      await pickRuntime(page, COMPUTER, /^Claude Code/)
      for (const locale of ['zh-CN', 'zh-TW']) {
        await page.evaluate((next) => localStorage.setItem('nuphos.locale', next), locale)
        await page.reload()
        await page.locator('[data-summary-toggle]:visible').first().waitFor()
        if ((await page.locator('[data-summary-toggle][aria-expanded="true"]').count()) === 0)
          await page.locator('[data-summary-toggle]:visible').first().click()
        await checkCard(page, `unscoped-wide-${locale}`, true)

        await cdp.send('Emulation.setDeviceMetricsOverride', NARROW)
        await page.locator('[data-summary-toggle]:visible').first().click()
        await checkCard(page, `unscoped-narrow-${locale}`, true)
        await cdp.send('Emulation.clearDeviceMetricsOverride')
      }
    } finally {
      await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => {})
      await page.evaluate(() => localStorage.setItem('nuphos.locale', 'en'))
      await page.reload()
      forget()
    }
    // The Bot goes back to the fixture runtime, as the scenarios after this one need it to answer.
    await setBotDetails(page, true)
    await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)
    if (problems.length)
      throw new Error(`${String(problems.length)} checks failed:\n${problems.join('\n')}`)
  },
}

export default scenario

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
// Wide enough to dock the panel beside the transcript even when a browser pane is open, so only
// the narrow states float it.
const WIDE = { width: 2000, height: 900, deviceScaleFactor: 0, mobile: false }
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

/** Opens the panel unless it is, with the pointer in it: a floating one closes once it is left. */
async function showPanel(page: Page) {
  const toggle = page.locator('[data-summary-toggle]:visible').first()

  for (let attempt = 0; ; attempt++) {
    await toggle.hover()
    await page.waitForTimeout(500)
    if (!(await panel(page).isVisible())) await toggle.click()
    await panel(page).waitFor()
    // Near its bottom edge: the toggle's tooltip covers its top.
    const box = await panel(page).boundingBox()
    const height = await page.evaluate(() => window.innerHeight)

    if (box) await page.mouse.move(box.x + 8, Math.min(box.y + box.height, height) - 8)
    await page.waitForTimeout(600)
    if (await panel(page).isVisible()) return
    if (attempt === 2) throw new Error('the details panel kept closing')
  }
}

// Every state is shot and measured before the scenario fails, so one run shows all that is off.
const problems: string[] = []

function check(name: string, ok: boolean, detail: unknown) {
  if (!ok) problems.push(`${name}: ${JSON.stringify(detail)}`)
}

/** What the card shows at the current width and language. */
async function checkCard(page: Page, state: string, unscoped: boolean) {
  await showPanel(page)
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

  // An earlier state's keyboard focus can outlive a resize, and a focused button is lit too.
  await trigger.evaluate((b) => b.blur())

  for (const name of ['light', 'dark'] as const) {
    await theme(page, name)
    await showPanel(page)
    await model.hover()
    await page.waitForTimeout(250)
    const underModel = await trigger.evaluate((b) => getComputedStyle(b).backgroundColor)

    check(
      `${state} ${name}: the Model row leaves the button unlit`,
      underModel === TRANSPARENT,
      underModel,
    )
    // The page is shot, not the panel: an element shot resizes the page to the panel for a moment,
    // which leaves the pointer outside a floating panel and closes it (#6793).
    await page.screenshot({ path: `${artifacts}/runtime-card-${state}-${name}.png` })
    await gauges.first().hover()
    await page.waitForTimeout(250)
    const onGauge = await trigger.evaluate((b) => getComputedStyle(b).backgroundColor)

    check(`${state} ${name}: a gauge lights the whole button`, onGauge !== TRANSPARENT, onGauge)
    await page.screenshot({ path: `${artifacts}/runtime-card-${state}-${name}-hover.png` })
  }
  // A keyboard user's focus ring covers both rows. A key press puts the page in keyboard mode, where
  // a focus shows its ring. The pointer leaves the gauge for the Model row first: a floating panel
  // closes once the pointer rests on what the gauge opens, its tooltip, outside the panel.
  await showPanel(page)
  await model.hover()
  await page.keyboard.press('Shift')
  await trigger.focus()
  const focus = await trigger.evaluate((b) => ({
    focused: document.activeElement === b && b.matches(':focus-visible'),
    ring: getComputedStyle(b).boxShadow !== 'none' || getComputedStyle(b).outlineStyle !== 'none',
    description: document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent,
  }))

  check(`${state}: the focused button shows a ring`, focus.focused && focus.ring, focus)
  check(`${state}: the button is described by its usage`, Boolean(focus.description?.trim()), focus)
  await page.screenshot({ path: `${artifacts}/runtime-card-${state}-focus.png` })
}

const scenario: Scenario = {
  name: 'the Runtime card keeps its usage inside one hover area, in every width and language',
  run: async (page, stack) => {
    problems.length = 0
    const forget = await computerWithUsage(stack, COMPUTER, undefined, undefined, claude, agents)
    const cdp = await page.context().newCDPSession(page)

    try {
      await cdp.send('Emulation.setDeviceMetricsOverride', WIDE)
      await openBotChat(page)
      // A floating panel closes once the pointer leaves it, so each hover below reopens it first.
      // The Browser tab an earlier scenario leaves open is closed as well.
      for (const tab of await page.getByRole('button', { name: /^Close tab Browser/ }).all()) {
        await tab.dispatchEvent('click')
      }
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
        await checkCard(page, `${tag}-narrow-en`, unscoped)
        await cdp.send('Emulation.setDeviceMetricsOverride', WIDE)
        // The resize can close a floating panel, and the next runtime is picked inside it.
        await showPanel(page)
      }

      await pickRuntime(page, COMPUTER, /^Claude Code/)
      for (const locale of ['zh-CN', 'zh-TW']) {
        await page.evaluate((next) => localStorage.setItem('nuphos.locale', next), locale)
        await page.reload()
        await checkCard(page, `unscoped-wide-${locale}`, true)

        await cdp.send('Emulation.setDeviceMetricsOverride', NARROW)
        await checkCard(page, `unscoped-narrow-${locale}`, true)
        await cdp.send('Emulation.setDeviceMetricsOverride', WIDE)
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

// What a person does in the app that most scenarios repeat.
import { until } from './processes.ts'

import type { Desktop } from './desktop.ts'
import type { Stack } from './stack.ts'
import type { Locator, Page } from 'playwright-core'

export type Scenario = {
  name: string
  /** `desktop` is given by the main scenarios (chain.ts) alone. */
  run: (page: Page, stack: Stack, desktop?: Desktop) => Promise<void>
  /** A backend failure this scenario alone is known to cause. */
  expected?: RegExp
}

// Sizes the page as a smaller window until `restore`. Not `page.setViewportSize`: the app is
// attached over CDP without a viewport, so Playwright has none to go back to (#6874).
export async function sizeWindow(page: Page) {
  const cdp = await page.context().newCDPSession(page)

  return {
    to: (width: number, height: number) =>
      cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 0,
        mobile: false,
      }),
    restore: async () => {
      await cdp.send('Emulation.clearDeviceMetricsOverride')
      await cdp.detach()
    },
  }
}

/** A post in the open chat's transcript. A sidebar row can preview the same words. */
export const transcriptPost = (page: Page, text: string) =>
  page.getByRole('paragraph').filter({ hasText: new RegExp(`^${text}$`) })

/** Types into the conversation composer and sends. */
export async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).click()
  await page.keyboard.type(text)
  await page.keyboard.press('Enter')
}

/** Moves the open conversation to `label`'s Claude Code runtime. */
export async function pickAgent(page: Page, label: string, provider = 'Claude Code') {
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(page, label, new RegExp(`^${provider}`))
}

/** Hovers a computer's row, then takes the runtime by key without pressing its action chips. */
export async function pickInRow(page: Page, row: string, item: RegExp) {
  // Offline rows have no submenu until their computer comes back.
  const trigger = page
    .getByRole('menu')
    .getByRole('menuitem')
    .filter({ hasText: row })
    .and(page.locator('[aria-haspopup="menu"]'))
    .first()

  const runtime = page
    .locator('[role="menu"][data-nested][data-open]')
    .getByRole('menuitem', { name: item })
    .last()
    .and(page.locator(':not([data-disabled]):not([aria-disabled="true"])'))

  // The menu opens upward, so a computer that joins while it is open slides another row under
  // the pointer and opens that row's submenu instead: hover again until the menu takes the key.
  await until(`${row}'s runtime to take the key`, async () => {
    // A submenu the pointer opened shields the rest of the menu from the pointer, and hover()
    // waits for the row rather than moving the pointer. Moving onto the row anyway closes that
    // submenu and lifts the shield, while the pointer stays on the menu (#5902).
    await trigger.hover({ force: true })
    await trigger.hover()
    await runtime.press('Enter', { timeout: 2_000 })
    await page.getByRole('menu').first().waitFor({ state: 'hidden', timeout: 2_000 })

    return true
  })
}

/** Activates `item` in an open menu by key: a pointer that jumps onto a submenu lands on the
 *  row's hover guard and closes it. Waits for the menu's own word that the item can be taken,
 *  since a runtime is disabled while a move is in flight. */
export async function pickInSubmenu(page: Page, item: Locator) {
  await until(
    'the menu item to take a key',
    async () => (await item.getAttribute('data-disabled')) === null,
  )
  await item.focus()
  await page.keyboard.press('Enter')
}

/** The Bot chat's name button, which opens and closes the Bot's details. */
export function botDetailsToggle(page: Page) {
  return page.getByRole('button', { name: 'Bot details', exact: true })
}

/** Opens or closes the Bot chat's details. They can change between the look and the press: a
 *  floating panel closes once the pointer leaves it, a post naming the Bot opens it (#6675). */
export async function setBotDetails(page: Page, open: boolean) {
  const toggle = botDetailsToggle(page)

  await until(`Bot details to be ${open ? 'open' : 'closed'}`, async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== String(open)) await toggle.click()
    await page
      .locator(`[data-summary-toggle][aria-expanded="${String(open)}"]:visible`)
      .waitFor({ timeout: 2_000 })

    return true
  })
}

/** Opens the composer's model chip. The menu opens a frame after the press, and a press while
 *  the last one still animates out is lost, so wait for it and press again if it stays shut (#6656). */
export async function openModelChip(page: Page) {
  const chip = page.locator('[data-model-chip]:visible').last()

  await until('the model menu to open', async () => {
    if ((await chip.getAttribute('aria-expanded')) !== 'true') await chip.click()
    await page
      .locator('[data-model-chip][aria-expanded="true"]:visible')
      .waitFor({ timeout: 2_000 })

    return true
  })
}

/** The Runtime field of Edit Bot > General, which moves a Bot just as its details' Runtime row
 *  does. Opens the dialog unless it is already open and returns the field. Moving takes effect at
 *  once, without Save, so `closeEditBot` closes it afterwards. */
export async function botRuntimeField(page: Page, name: RegExp) {
  const dialog = page.getByRole('dialog')

  if (!(await dialog.isVisible())) {
    await setBotDetails(page, true)
    await page
      .getByRole('complementary', { name: 'Bot details' })
      .getByRole('button', { name: 'Edit Bot' })
      .click()
    await dialog.waitFor()
  }

  return dialog.getByRole('button', { name })
}

/** Closes Edit Bot without saving, if it is open. */
export async function closeEditBot(page: Page) {
  const dialog = page.getByRole('dialog')

  if (!(await dialog.isVisible())) return
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
}

/** The runtime or model control: a Bot chat's is a row of its details, a Task's a composer chip. */
export async function settingButton(page: Page, name: RegExp) {
  if (!(await botDetailsToggle(page).isVisible())) return page.getByRole('button', { name })
  await setBotDetails(page, true)

  return page.getByRole('complementary', { name: 'Bot details' }).getByRole('button', { name })
}

/** In a narrow pane the panel floats under the name, start-aligned with it, as the Task summary floats. */
export async function checkBotDetailsFloating(page: Page) {
  // It scales in from the name; measure where it lands.
  await page.waitForTimeout(500)
  const toggle = await botDetailsToggle(page).boundingBox()
  const panel = await page.getByRole('complementary', { name: 'Bot details' }).boundingBox()

  if (!toggle || !panel) throw new Error('The name or the floating details are not on screen')
  if (Math.abs(panel.x - toggle.x) > 1 || panel.y < toggle.y + toggle.height)
    throw new Error(
      `The details float at ${JSON.stringify(panel)}, not under ${JSON.stringify(toggle)}`,
    )
}

/** Opens the Bot's Task from its chat's details. Close them on the way back to the chat. */
export async function openBotTask(page: Page) {
  await setBotDetails(page, true)
  await page
    .getByRole('complementary', { name: 'Bot details' })
    .getByRole('button', { name: 'Task', exact: true })
    .click()
}

export async function newTask(page: Page) {
  await page.getByRole('tab', { name: 'Tasks' }).click()
  await page.getByRole('button', { name: 'New task', exact: true }).click()
  // Until the Bot chat left behind is gone, its details' controls show beside the new Task's.
  await page.getByRole('complementary', { name: 'Bot details' }).waitFor({ state: 'hidden' })
}

/** Opens a sidebar row by its title: a long title's text box runs on under the row's menu. */
export async function openRow(page: Page, title: string) {
  await page.locator('[data-sidebar-row]').filter({ hasText: title }).first().click()
}

/** The team's Computers page, through ⌘K. */
export async function openComputers(page: Page) {
  await page
    .getByRole('button', { name: /^Search/ })
    .first()
    .click()
  // fill waits for the field: the dialog opens a frame after the click, and keys typed before
  // that are lost (#4394).
  await page.getByRole('combobox', { name: 'Search Bots and tasks' }).fill('Computers')
  await page.getByRole('option', { name: 'Computers' }).first().click()
}

/** Leaves Settings from a runtime's open details: Escape closes them, and again leaves. */
export async function escapeRuntimeSettings(page: Page) {
  await page.keyboard.press('Escape')
  await page.locator('aside.t-agent-panel:not([inert])').waitFor({ state: 'detached' })
  await page.keyboard.press('Escape')
  await page.getByText('Back to app', { exact: true }).waitFor({ state: 'detached' })
}

/** The number on the sidebar's Inbox tab, 0 without one. */
export const inboxBadge = async (page: Page) =>
  Number((await page.locator('.sidebar-page-tab:has(#sidebar-inbox-tab)').innerText()).trim() || 0)

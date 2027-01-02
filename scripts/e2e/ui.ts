// What a person does in the app that most scenarios repeat.
import { until } from './processes.ts'
import { avatarMenu } from './team-menu.ts'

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
  // A blocked composer drops Enter silently, as when the chat still calls a restarted host offline.
  await page.locator('button[aria-label^="Send ("]:visible').first().waitFor({ state: 'hidden' })
  await page.keyboard.press('Enter')
}

/** Moves the open conversation to `label`'s Claude Code runtime. */
export async function pickAgent(page: Page, label: string, provider = 'Claude Code') {
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(page, label, new RegExp(`^${provider}`))
}

/** Opens a computer's row and takes the runtime, all by key, without pressing its action chips. */
export async function pickInRow(page: Page, row: string, item: RegExp) {
  // Offline rows have no submenu until their computer comes back.
  const trigger = page
    .getByRole('menu')
    .getByRole('menuitem')
    .filter({ hasText: row })
    .and(page.locator('[aria-haspopup="menu"]'))
    .first()

  // Only this row's submenu: a row that slid under the pointer opens its own on hover.
  const runtime = async () =>
    page
      .locator(`[role="menu"][data-open][aria-labelledby="${await trigger.getAttribute('id')}"]`)
      .getByRole('menuitem', { name: item })
      .last()
      .and(page.locator(':not([data-disabled]):not([aria-disabled="true"])'))

  // Keys only: the menu opens upward, so a computer that joins while it is open slides another
  // row under the pointer (#5902), and hovering a row the pointer already rests on does not
  // open its submenu again.
  let pressed = false

  await until(`${row}'s runtime to take the key`, async () => {
    // A menu the pick already closed has no row left to press.
    if (!pressed || (await page.getByRole('menu').first().isVisible())) {
      await trigger.press('ArrowRight', { timeout: 2_000 })
      const choice = await runtime()

      await choice.waitFor({ timeout: 2_000 })
      // Set first: Enter can take the pick and its step still time out.
      pressed = true
      await choice.press('Enter', { timeout: 2_000 })
    }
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

// History's shortcuts: ⌘[ / ⌘] on macOS, Alt+← / Alt+→ elsewhere.
export const BACK_KEY = process.platform === 'darwin' ? 'Meta+BracketLeft' : 'Alt+ArrowLeft'
export const FORWARD_KEY = process.platform === 'darwin' ? 'Meta+BracketRight' : 'Alt+ArrowRight'

/** The sidebar header's "+" on the Tasks page, then "New task". */
export async function pickNewTask(page: Page) {
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('menuitem', { name: /^New task/ }).click()
}

/** Stats sits in the avatar menu. */
export async function openStats(page: Page) {
  await avatarMenu(page).click()
  await page.getByRole('menuitem', { name: 'Stats', exact: true }).click()
}

export async function newTask(page: Page) {
  await page.getByRole('tab', { name: 'Tasks' }).click()
  await pickNewTask(page)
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

/** Waits for the failure, then for Desktop to stop sending the turn again: it shows the sentence
 *  while retries are still going, and their errors would fail the next scenario. */
export async function turnFailed(page: Page, sentence: string) {
  await page.getByText(sentence).filter({ visible: true }).first().waitFor({ timeout: 120_000 })
  await until(
    'the failed turn to end',
    async () =>
      (await page.locator('button[title="Stop"]').filter({ visible: true }).count()) === 0,
  )
}

/** Opens Add account on `computer` and picks the runtime; Continue is left to the caller. */
export async function addAccount(page: Page, computer: string, runtime: string) {
  await page.getByRole('button', { name: `Add account on ${computer}`, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add account' })

  if (runtime !== 'Claude Code' && runtime !== 'Codex')
    await dialog.getByRole('button', { name: 'More runtimes' }).click()
  await dialog.getByRole('button', { name: new RegExp(`^${runtime}`) }).click()
}

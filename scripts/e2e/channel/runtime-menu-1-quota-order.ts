// #7289: the runtime menu runs each runtime on one line by the share left in its tightest window,
// ends the list with the used-up ones in their own group and keeps the selected one first.
import { computerWithUsage } from '../channel-helpers.ts'
import { artifacts } from '../processes.ts'
import { newTask, pickInRow } from '../ui.ts'
import { agents, claude } from '../usage-fixtures.ts'

import { check } from './runtime-usage-rows.ts'

import type { Scenario } from '../ui.ts'
import type { Locator, Page } from 'playwright-core'

const COMPUTER = 'Menu Mac'

export const theme = (page: Page, mode: 'light' | 'dark') =>
  page.evaluate((next) => {
    document.documentElement.classList.remove(next === 'light' ? 'dark' : 'light')
    document.documentElement.classList.add(next)
  }, mode)

/** Shoot a menu once its running transitions finish (spinners never do), 2 s at most; log any left. */
export async function settled(page: Page) {
  const left = await page.evaluate(async () => {
    const moving = document
      .getAnimations()
      .filter(
        (motion) =>
          motion.playState === 'running' && motion.effect?.getTiming().iterations !== Infinity,
      )
    const cap = new Promise((resolve) => setTimeout(resolve, 2_000))

    await Promise.race([Promise.allSettled(moving.map((motion) => motion.finished)), cap])

    return moving
      .filter((motion) => motion.playState === 'running')
      .map((motion) => ({
        name:
          (motion as CSSAnimation).animationName ?? (motion as CSSTransition).transitionProperty,
        playState: motion.playState,
        target: String((motion.effect as KeyframeEffect | null)?.target?.className ?? '').slice(
          0,
          80,
        ),
      }))
  })

  if (left.length > 0)
    console.log(`#7289 settled: 2 s cap hit, still running ${JSON.stringify(left)}`)
}

/** Each row of the computer's submenu as it reads, top to bottom, with its laid-out height, which
 *  the menu's opening scale does not change. */
const menuRows = (submenu: Locator) =>
  submenu.evaluate((root) =>
    [...root.querySelectorAll('[role="menuitem"]')].map((el) => ({
      text: el.textContent ?? '',
      height: (el as HTMLElement).offsetHeight,
    })),
  )

/** The used-up group in the computer's submenu: its label and its rows. */
const usedUpGroup = (submenu: Locator) =>
  submenu.evaluate((root) => {
    const group = [...root.querySelectorAll('[role="group"]')].find((el) =>
      el.textContent?.startsWith('Temporarily out of quota'),
    )
    const rows = [...(group?.querySelectorAll('[role="menuitem"]') ?? [])]
    const label = group?.firstElementChild
    const style = label ? getComputedStyle(label) : undefined

    return {
      label: label?.textContent ?? '',
      // As the model picker's group labels draw it: 12px, 400, 0.6px, not upper case.
      style: style && [style.fontSize, style.fontWeight, style.letterSpacing, style.textTransform],
      rows: rows.map((el) => el.textContent ?? ''),
      // Every reset stays inside the menu.
      inside: rows.every((row) =>
        [...row.querySelectorAll('svg.lucide-rotate-cw')].every(
          (el) =>
            (el.parentElement?.getBoundingClientRect().right ?? 0) <=
            root.getBoundingClientRect().right,
        ),
      ),
    }
  })

/** Opens the composer's runtime menu on the computer's submenu, once its rows are in. */
export async function openSubmenu(page: Page, computer = COMPUTER) {
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await page
    .getByRole('menu')
    .getByRole('menuitem')
    .filter({ hasText: computer })
    .and(page.locator('[aria-haspopup="menu"]'))
    .first()
    .hover()
  const submenu = page.locator('[role="menu"][data-nested][data-open]').last()

  await submenu.getByText('Claude Code').first().waitFor({ timeout: 30_000 })
  await submenu.getByText('Grok').first().waitFor({ timeout: 30_000 })

  return submenu
}

/** Escape closes one level: the runtime submenu, then the composer's menu. */
export async function closeMenus(page: Page) {
  for (let i = 0; i < 2 && (await page.getByRole('menu').first().isVisible()); i++)
    await page.keyboard.press('Escape')
  await page.getByRole('menu').first().waitFor({ state: 'hidden', timeout: 5_000 })
}

type Row = { text: string; height: number }

const indexOf = (rows: Row[], name: RegExp) => rows.findIndex((row) => name.test(row.text))
const textOf = (rows: Row[], name: RegExp) => rows[indexOf(rows, name)]?.text ?? ''

/** Left in each row's tightest window: DeepSeek Harness 75%, Grok Build 55%, Claude Code 18%. */
function checkOrder(rows: Row[]) {
  const at = (name: RegExp) => indexOf(rows, name)

  check(
    'the runtimes run by the share left in their tightest window',
    at(/Week.*75%/u) === 0 && at(/^Grok/u) === 1 && at(/^Claude Code/u) === 2,
    rows,
  )
  const first = rows[0]?.text ?? ''
  const claudeCode = textOf(rows, /^Claude Code/u)

  check(
    'each row shows its tightest window only',
    /Week.*75%/u.test(first) &&
      !/Roll|90%/u.test(first) &&
      /Week.*18%/u.test(claudeCode) &&
      !/5h|100%/u.test(claudeCode),
    rows,
  )
  const runtimes = rows.filter((row) => /%/u.test(row.text))

  check(
    'each runtime takes one line',
    runtimes.every((row) => row.height < 40),
    runtimes,
  )
}

/** Codex and Antigravity, used up, end the list in one group with their resets. */
async function checkUsedUp(submenu: Locator, rows: Row[]) {
  const usedUp = await usedUpGroup(submenu)
  const at = (name: RegExp) => indexOf(rows, name)
  const listedLast = Math.max(at(/Week.*75%/u), at(/^Grok/u), at(/^Claude Code/u))

  check(
    'Codex and Antigravity, used up, end the same list in one group',
    /^Temporarily out of quota \(2\)$/u.test(usedUp.label) &&
      usedUp.rows.length === 2 &&
      at(/^Codex/u) > listedLast &&
      at(/^Antigravity/u) > listedLast,
    { usedUp, rows },
  )
  check(
    'the group holds Codex and Antigravity at 0% with their resets',
    usedUp.rows.some((text) => /^Codex.*Week.*0%\s*\d+[dh]/u.test(text)) &&
      usedUp.rows.some((text) => /^Antigravity.*Claude & GPT.*0%\s*\d+[dh]/u.test(text)),
    usedUp.rows,
  )
  check('no reset overflows the menu', usedUp.inside, usedUp.rows)
  console.log(`#7289 group label style: ${JSON.stringify(usedUp.style)}`)
  check(
    "the group label is drawn like the model picker's",
    usedUp.style?.join(' ') === '12px 400 0.6px none',
    usedUp.style,
  )
}

/** Two levels only, side by side: the runtime menu never opens a third over the first. */
async function checkLevels(page: Page, submenu: Locator) {
  const box = await submenu.boundingBox()
  const levels = await page.locator('[role="menu"][data-open]').count()
  const top = await page.locator('[role="menu"][data-open]:not([data-nested])').boundingBox()
  const apart =
    top !== null &&
    box !== null &&
    (box.x >= top.x + top.width - 1 || box.x + box.width <= top.x + 1)

  check('the runtime menu opens two levels, side by side', levels === 2 && apart, {
    levels,
    top,
    box,
  })
}

/** The menu in light and dark, once it has settled. */
async function shootThemes(page: Page) {
  await settled(page)
  await page.screenshot({ path: `${artifacts}/runtime-menu-light.png` })
  await theme(page, 'dark')
  await settled(page)
  await page.screenshot({ path: `${artifacts}/runtime-menu-dark.png` })
  await theme(page, 'light')
}

/** Details show in place: a hovered row keeps its height. */
async function checkHover(page: Page, submenu: Locator, rows: Row[]) {
  const claudeRow = submenu.getByRole('menuitem', { name: /^Claude Code/ })

  await claudeRow.hover()
  await settled(page)
  const hovered = {
    before: rows[indexOf(rows, /^Claude Code/u)]?.height,
    during: await claudeRow.evaluate((el) => (el as HTMLElement).offsetHeight),
    highlighted: (await claudeRow.getAttribute('data-highlighted')) !== null,
  }

  check(
    'hovering Claude Code keeps its row height',
    hovered.highlighted && hovered.before === hovered.during,
    hovered,
  )
}

/** The selected runtime stays first and listed, used up or not; the group keeps the rest. */
async function checkSelected(page: Page, rows: Row[]) {
  await pickInRow(page, COMPUTER, /^Codex/)
  const submenu = await openSubmenu(page)
  const picked = await menuRows(submenu)
  const rest = await usedUpGroup(submenu)
  const grouped = rows[indexOf(rows, /^Codex/u)]

  check(
    'selected Codex stays first, with its reset, and the group holds one',
    /Codex.*Week.*0%\s*\d+[dh]/u.test(picked[0]?.text ?? '') &&
      /^Temporarily out of quota \(1\)$/u.test(rest.label) &&
      rest.rows.length === 1 &&
      /^Antigravity/u.test(rest.rows[0] ?? ''),
    { picked, rest },
  )
  check(
    'selected Codex keeps the height it had in the group',
    picked[0]?.height === grouped?.height,
    {
      selected: picked[0],
      grouped,
    },
  )
  await settled(page)
  await page.screenshot({ path: `${artifacts}/runtime-menu-selected-light.png` })
  await closeMenus(page)
}

const scenario: Scenario = {
  name: 'the runtime menu runs runtimes by usage left and groups the used-up ones last',
  run: async (page, stack) => {
    await theme(page, 'light')
    const forget = await computerWithUsage(stack, COMPUTER, undefined, undefined, claude, agents)

    try {
      await newTask(page)
      const submenu = await openSubmenu(page)

      await page.waitForTimeout(800)
      const rows = await menuRows(submenu)

      checkOrder(rows)
      await checkUsedUp(submenu, rows)
      await checkLevels(page, submenu)
      await shootThemes(page)
      await checkHover(page, submenu, rows)
      await checkSelected(page, rows)
    } finally {
      forget()
    }
  },
}

export default scenario

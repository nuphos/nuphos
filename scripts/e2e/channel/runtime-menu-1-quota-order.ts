// #7289: the runtime menu runs each runtime on one line by the share left in its tightest window,
// ends the list with the used-up ones in their own group. Picking one moves its check and no row.
// #9373: Antigravity meters two model families apart, so it goes by the one with the most left.
import { computerWithUsage } from '../channel-helpers.ts'
import { artifacts } from '../processes.ts'
import { checkFit } from '../runtime-menu-fit.ts'
import { newTask, pickInRow } from '../ui.ts'
import { agents, claude } from '../usage-fixtures.ts'

import { check, labelStyle, modelLabelStyle } from './runtime-usage-rows.ts'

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

/** Each row of the computer's submenu as it reads, top to bottom, with its check and its laid-out
 *  height, which the menu's opening scale does not change. */
const menuRows = (submenu: Locator) =>
  submenu.evaluate((root) =>
    [...root.querySelectorAll('[role="menuitem"]')].map((el) => ({
      name: el.querySelector('.truncate')?.textContent ?? '',
      text: el.textContent ?? '',
      height: (el as HTMLElement).offsetHeight,
      checked: el.querySelector('svg.lucide-check') !== null,
    })),
  )

/** The used-up group in the computer's submenu: its label and its rows. */
const usedUpGroup = (submenu: Locator) =>
  submenu.evaluate((root) => {
    const group = [...root.querySelectorAll('[role="group"]')].find((el) =>
      el.textContent?.startsWith('Out of quota'),
    )
    const rows = [...(group?.querySelectorAll('[role="menuitem"]') ?? [])]
    const label = group?.firstElementChild

    return {
      label: label?.textContent ?? '',
      rows: rows.map((el) => el.textContent ?? ''),
    }
  })

/** What a row used up reads after its name: when it resets, and nothing else. */
const RESET = String.raw`(\d+d( \d+h)?|\d+h( \d+m)?|\d+m)$`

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

type Row = { name: string; text: string; height: number; checked: boolean }

const indexOf = (rows: Row[], name: RegExp) => rows.findIndex((row) => name.test(row.text))
const textOf = (rows: Row[], name: RegExp) => rows[indexOf(rows, name)]?.text ?? ''

/** Left in each row's tightest window: Antigravity's Gemini 85% (its Claude & GPT is used up),
 *  DeepSeek Harness 75%, Grok Build 55%, Claude Code 18%. */
function checkOrder(rows: Row[]) {
  const at = (name: RegExp) => indexOf(rows, name)

  check(
    'the runtimes run by the share left in their tightest window',
    at(/^Antigravity/u) === 0 &&
      at(/Week.*75%/u) === 1 &&
      at(/^Grok/u) === 2 &&
      at(/^Claude Code/u) === 3,
    rows,
  )
  const antigravity = textOf(rows, /^Antigravity/u)
  const harness = textOf(rows, /Week.*75%/u)
  const claudeCode = textOf(rows, /^Claude Code/u)

  check(
    'each row shows its tightest window only',
    /Week Gemini.*85%/u.test(antigravity) &&
      !/5h|87%|Claude/u.test(antigravity) &&
      harness !== '' &&
      !/Roll|90%/u.test(harness) &&
      /Week.*18%/u.test(claudeCode) &&
      !/5h|100%/u.test(claudeCode),
    rows,
  )
  const runtimes = rows.filter((row) => /%|^Codex/u.test(row.text))

  check(
    'each runtime takes one line',
    runtimes.length === 5 && runtimes.every((row) => row.height < 40),
    runtimes,
  )
}

/** The shares end on one line, whatever their digits, and no row draws a gauge. */
async function checkShares(submenu: Locator) {
  const drawn = await submenu.evaluate((root) => ({
    gauges: root.querySelectorAll('[role="menuitem"] [role="progressbar"]').length,
    right: [...root.querySelectorAll('[role="menuitem"] span')]
      .filter((el) => el.children.length === 0 && /^\d+%$/u.test(el.textContent ?? ''))
      .map((el) => Math.round(el.getBoundingClientRect().right)),
  }))

  check(
    'the shares line up on the right, with no gauge',
    drawn.gauges === 0 && drawn.right.length === 4 && new Set(drawn.right).size === 1,
    drawn,
  )
}

/** Codex, used up, ends the list in its own group with its reset. */
async function checkUsedUp(submenu: Locator, rows: Row[], modelLabel: string, when: string) {
  const usedUp = await usedUpGroup(submenu)
  const at = (name: RegExp) => indexOf(rows, name)
  const listedLast = Math.max(at(/Week.*75%/u), at(/^Grok/u), at(/^Claude Code/u))

  check(
    'Codex, the only one used up, ends the same list in its own group',
    usedUp.label === 'Out of quota' && usedUp.rows.length === 1 && at(/^Codex/u) > listedLast,
    { usedUp, rows },
  )
  check(
    'the group holds Codex with its reset only',
    usedUp.rows.every((text) => new RegExp(`^Codex${RESET}`, 'u').test(text)),
    usedUp.rows,
  )
  await checkFit(submenu, when)
  const label = await labelStyle(submenu.getByText('Out of quota', { exact: true }))

  console.log(`#7289 group label: ${label}; the model picker's: ${modelLabel}`)
  check("the group label is drawn like the model picker's", label === modelLabel, {
    label,
    modelLabel,
  })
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

/** A hovered row keeps its height, and every window's figures open beside it, by key too. */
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
  await page.getByText(/^Weekly · Opus: 12% left/u).waitFor({ timeout: 5_000 })
  await settled(page)
  await page.screenshot({ path: `${artifacts}/runtime-menu-tooltip-light.png` })
  await page.keyboard.press('ArrowDown')
  await page.getByText(/^Weekly: 0% left/u).waitFor({ timeout: 5_000 })
  await page.getByText(/^Weekly · Opus: 12% left/u).waitFor({ state: 'hidden', timeout: 5_000 })
}

/** Picking a runtime, used up or with usage left, moves its check and leaves every row in place. */
async function checkSelected(page: Page, rows: Row[], modelLabel: string) {
  const placed = (all: Row[]) => JSON.stringify(all.map(({ name, height }) => [name, height]))

  for (const name of ['Codex', 'Grok Build']) {
    await pickInRow(page, COMPUTER, new RegExp(`^${name}`))
    const submenu = await openSubmenu(page)

    await settled(page)
    const picked = await menuRows(submenu)

    check(`selecting ${name} moves no row`, placed(picked) === placed(rows), { rows, picked })
    check(
      `${name} alone is checked`,
      picked.every((row) => row.checked === (row.name === name)),
      picked,
    )
    await checkShares(submenu)
    await checkUsedUp(submenu, picked, modelLabel, `${name} selected`)
    if (name === 'Codex')
      await page.screenshot({ path: `${artifacts}/runtime-menu-selected-light.png` })
  }
  await closeMenus(page)
}

const scenario: Scenario = {
  name: 'the runtime menu runs runtimes by usage left and groups the used-up ones last',
  run: async (page, stack) => {
    await theme(page, 'light')
    const forget = await computerWithUsage(stack, COMPUTER, undefined, undefined, claude, agents)

    try {
      await newTask(page)
      const modelLabel = await modelLabelStyle(page)
      const submenu = await openSubmenu(page)

      await page.waitForTimeout(800)
      await settled(page)
      const rows = await menuRows(submenu)

      checkOrder(rows)
      await checkShares(submenu)
      await checkUsedUp(submenu, rows, modelLabel, 'as opened')
      await checkLevels(page, submenu)
      await shootThemes(page)
      await checkHover(page, submenu, rows)
      await checkSelected(page, rows, modelLabel)
    } finally {
      forget()
    }
  },
}

export default scenario

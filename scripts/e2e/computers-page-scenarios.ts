// The Computers page's own toolbar: what its search searches.
import { join } from 'node:path'

import { join as joinTeam } from './agent-sign-in-scenarios.ts'
import { client } from './binding-access-scenarios.ts'
import { laptopOnline } from './laptop-fixture.ts'
import { artifacts, until } from './processes.ts'
import { openComputers, sizeWindow } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Locator, Page } from 'playwright-core'

/** Whether the input's placeholder is drawn whole, measured in its own font. */
const placeholderFits = (input: Locator) =>
  input.evaluate((element) => {
    const box = element as HTMLInputElement
    const style = getComputedStyle(box)
    const context = document.createElement('canvas').getContext('2d')!

    context.font = style.font
    const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)

    return context.measureText(box.placeholder).width <= room
  })

// Seven made-up agents; with the Box's own Claude Code that is eight. One is signed out, so
// the card says that something needs attention.
const SEVEN = ['codex', 'grok', 'claude-code', 'opencode', 'hermes', 'cursor', 'pi'].map(
  (provider, i) => ({
    provider,
    label: `E2E runtime ${String(i + 1)}`,
    signedOut: provider === 'grok',
  }),
)

/** A computer's card on the shelf, once its panel has opened and faded in. */
async function deskCard(page: Page, label: string) {
  const card = page.locator('.desk-shelf-row > li').filter({ hasText: label })

  await card.locator('.desk-art.is-open .desk-side').waitFor({ timeout: 30_000 })
  await card.scrollIntoViewIfNeeded()
  await page.waitForTimeout(1_500)

  return card
}

/** Whether the card's panel stays within the art. */
const deskFit = (card: Locator) =>
  card.evaluate((element) => {
    const art = element.querySelector('.desk-art')!.getBoundingClientRect()
    const side = element.querySelector('.desk-side')!.getBoundingClientRect()

    return {
      height: Math.round(side.height),
      inside: side.top >= art.top && side.bottom <= art.bottom,
      note: element.querySelector('.desk-side .desk-agents .desk-note')?.textContent ?? '',
    }
  })

/** Checks the card's one button names all eight runtimes, then opens the last one from it. */
async function listOpens(page: Page, label: string, shot: string) {
  const card = await deskCard(page, label)
  const fit = await deskFit(card)

  if (!fit.inside) throw new Error(`${label}'s panel (${String(fit.height)} px) leaves its art`)
  await page.screenshot({ path: join(artifacts, `${shot}.png`) })
  const list = card.getByRole('button', {
    name: `8 runtimes · ${label} · Needs attention`,
    exact: true,
  })

  await list.click()
  const rows = page.getByRole('menu').getByRole('menuitem')

  await until('the runtimes to be listed', async () => (await rows.count()) > 0)
  if ((await rows.count()) !== 8)
    throw new Error(`The menu lists ${String(await rows.count())} runtimes, not 8`)
  // The menu fades in; the picture is taken once it has.
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(artifacts, `${shot}-menu.png`) })
  const last = SEVEN.at(-1)!.label

  await rows.filter({ hasText: last }).click()
  const details = page.getByRole('complementary', { name: new RegExp(last, 'u') })

  await details.waitFor()
  await page.screenshot({ path: join(artifacts, `${shot}-details.png`) })
  await details.getByRole('button', { name: 'Close', exact: true }).click()
  // The menu row is gone by now; the button that opened the menu has focus again.
  await until("focus to return to the computer's runtimes button", () =>
    list.evaluate((button) => button === document.activeElement),
  )

  return fit
}

export const computersPageScenarios: Scenario[] = [
  {
    // #5774: past five agents the card's panel rose out of the art and the shelf cut off its readings.
    name: 'a computer with many runtimes keeps its panel in the art, and one button lists them all by name',
    run: async (page, stack) => {
      const owner = client(stack.apiUrl, stack.token)
      const teammate = await joinTeam(stack, owner, 'box-owner')
      const offline = [
        await laptopOnline(stack, {
          box: 'E2E Box seven',
          diskPercent: 46,
          agentInstances: true,
          instances: SEVEN,
        }),
        await laptopOnline(stack, {
          box: { label: 'E2E Box shared', ownerId: teammate.id },
          diskPercent: 46,
          agentInstances: true,
          instances: SEVEN,
        }),
      ]

      try {
        await openComputers(page)
        await listOpens(page, 'E2E Box seven', 'computers-seven-runtimes')
        // A teammate's: since #7535 whoever it is shared with adds agents too, so + shows as well.
        const shared = await listOpens(page, 'E2E Box shared', 'computers-seven-shared')

        if (shared.note)
          throw new Error(
            `The shared Box says ${JSON.stringify(shared.note)} instead of offering +`,
          )
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        for (const goOffline of offline) goOffline()
      }
    },
  },
  {
    // #7735: the card's Details button opens every runtime of the computer, grouped by CLI.
    name: 'a computer card opens a detail dialog that lists its runtimes',
    run: async (page, stack) => {
      const goOffline = await laptopOnline(stack, {
        box: 'Build Box',
        diskPercent: 46,
        agentInstances: true,
        instances: SEVEN,
      })

      try {
        await openComputers(page)
        const card = await deskCard(page, 'Build Box')

        await card.getByRole('button', { name: 'Details', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Build Box' })

        await dialog.waitFor()
        await dialog.getByText('E2E runtime 7', { exact: true }).waitFor()
        await page.waitForTimeout(1_000)
        for (const scheme of ['light', 'dark'] as const) {
          await page.emulateMedia({ colorScheme: scheme })
          await page.waitForTimeout(500)
          await page.screenshot({ path: join(artifacts, `computer-details-${scheme}.png`) })
        }
        await page.emulateMedia({ colorScheme: null })
        await dialog.getByRole('button', { name: /^Close/u }).click()
        await dialog.waitFor({ state: 'hidden' })
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        goOffline()
      }
    },
  },
  {
    // #3786: "2 items" beside the search counted the runtimes below the fold, not the computers.
    name: 'the Computers page search says it searches runtimes, whole at any width, and finds one',
    run: async (page) => {
      await openComputers(page)
      const search = page.getByRole('textbox', { name: 'Search runtimes' })
      const runtimes = page.getByRole('region', { name: 'Runtimes' })
      const rows = runtimes.getByRole('button')
      const height = await page.evaluate(() => window.innerHeight)

      await search.waitFor()
      if ((await search.getAttribute('placeholder')) !== 'Runtimes')
        throw new Error('The search does not say what it searches')
      await until('a runtime to be listed', async () => (await rows.count()) > 0)
      // The cards fade in; the picture is taken once they have.
      await page.waitForTimeout(1_500)
      await page.screenshot({ path: join(artifacts, 'computers-toolbar.png') })
      if (!(await placeholderFits(search))) throw new Error('The search placeholder is cut off')
      // The app's narrowest window.
      const resize = await sizeWindow(page)

      await resize.to(900, height)
      try {
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(artifacts, 'computers-toolbar-900.png') })
        if (!(await placeholderFits(search)))
          throw new Error('The search placeholder is cut off at 900 px')
      } finally {
        await resize.restore()
      }
      const name = (await rows.first().locator('.font-medium').innerText()).trim()

      await search.fill(name)
      await rows.first().scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'computers-search-runtimes.png') })
      if (!(await rows.first().innerText()).includes(name))
        throw new Error(`Searching for ${name} did not list it`)
      await search.fill('')
      await page.getByText('Back to app', { exact: true }).click()
    },
  },
]

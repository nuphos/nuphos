// Throwaway evidence for #5858, not for merge: the Inbox after a switch of team stays in the team
// switched to, and a tab beside the old team's page does not drag the window back.
import { api } from './dashboard-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const OTHER = 'Dock Team'
const QUESTION = 'Which marker should the fixture use?'

const switcher = (page: Page) =>
  page.getByRole('button', { name: new RegExp(`^\\S*\\s*(?:E2E|${OTHER})$`) }).first()
const team = async (page: Page) => String(await switcher(page).textContent()).trim()
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${artifacts}/i5858-${name}.png` })

async function switchTo(page: Page, name: string) {
  await until(`${name} to be in the team menu`, async () => {
    await switcher(page).click()
    await page.getByRole('menuitem', { name: 'Switch team' }).click()
    const item = page.getByRole('menuitem', { name: new RegExp(`^\\S*\\s*${name}$`) })

    // The submenu renders a frame after the click.
    const shown = await item
      .first()
      .waitFor({ timeout: 3000 })
      .then(() => true)
      .catch(() => false)

    if (shown) return item.first().click().then(() => true)
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')

    return false
  })
  await until(`the app to show ${name}`, async () =>
    name === 'E2E' ? !(await team(page)).includes(OTHER) : (await team(page)).includes(name),
  )
}

/** Opens the workspace panel beside the page, with a new tab in it. */
async function newDockTab(page: Page) {
  await page.getByRole('button', { name: 'Open workspace panel' }).click()
  await page.getByRole('button', { name: 'Close workspace panel' }).waitFor()
  // The panel may open on a tab of its own; a second one makes sure the old team holds one there.
  await page
    .getByRole('button', { name: 'New tab', exact: true })
    .first()
    .click({ timeout: 5000 })
    .catch(() => console.log('#5858: no New tab button in the panel'))
  await page.waitForTimeout(1000)
}

async function mustStayIn(page: Page, name: string, when: string) {
  // #5186: the window flipped back a moment after the click.
  await page.waitForTimeout(2000)
  const now = await team(page)

  if (name === 'E2E' ? now.includes(OTHER) : !now.includes(name)) {
    await shot(page, `failed-${when.replace(/\W+/g, '-')}`)
    throw new Error(`${when}, the app showed "${now}", not ${name}`)
  }
}

export const inboxTeamSwitch5858: Scenario[] = [
  {
    name: '#5858: a question waits in E2E; a second team without one exists',
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Ask me E2E_ASK E2E_DELIVERY:i5858')
      await page.getByText('ACK E2E_DELIVERY:i5858').waitFor()
      const made = await api(stack, stack.token)('POST', '/teams', { name: OTHER })

      if (made.status >= 300) throw new Error(`POST /teams gave ${String(made.status)}`)
    },
  },
  {
    name: '#5858: in the other team, the Inbox with a tab open beside it',
    run: async (page) => {
      await switchTo(page, OTHER)
      await page.getByRole('tab', { name: 'Inbox' }).click()
      await newDockTab(page)
      await shot(page, '1-other-team-inbox-and-dock-tab')
      await page.getByRole('tab', { name: 'Inbox' }).click()
      await mustStayIn(page, OTHER, 'Back on the Inbox')
    },
  },
  {
    name: '#5858: after switching to E2E, its Inbox and question stay in E2E',
    run: async (page) => {
      await switchTo(page, 'E2E')
      await shot(page, '3-switched-to-e2e')
      await page.getByRole('tab', { name: 'Inbox' }).click()
      await mustStayIn(page, 'E2E', 'After opening the Inbox')
      await page.getByText(QUESTION).first().waitFor()
      await shot(page, '4-e2e-inbox')
      await page.getByText(QUESTION).first().click()
      await mustStayIn(page, 'E2E', 'After opening the question')
      await shot(page, '5-e2e-question-open')
    },
  },
]

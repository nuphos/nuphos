// #7818: Instructions is one Settings entry with a Team / Personal switch, like Skills and
// Memories. The My preferences link opens it on Personal.
import { join } from 'node:path'

import { artifacts } from './processes.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from '@playwright/test'

async function add(stack: Stack, scope: 'team' | 'personal', title: string) {
  const response = await fetch(`${stack.apiUrl}/teams/${stack.teamId}/instructions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ scope, title, content: 'Keep answers short.' }),
  })

  if (!response.ok) throw new Error(`creating ${title} answered ${String(response.status)}`)
}

const switcher = (page: Page) => page.getByRole('button', { name: /^\S*\s*E2E$/ }).first()
const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function backToApp(page: Page) {
  await page.getByText('Back to app', { exact: true }).click()
  await switcher(page).waitFor()
}

export const instructionsSettingsScenarios: Scenario[] = [
  {
    name: 'Settings has one Instructions entry with a Team / Personal switch, and My preferences opens Personal',
    run: async (page, stack) => {
      await add(stack, 'team', 'Team tone rule')
      await add(stack, 'personal', 'My own rule')

      await switcher(page).click()
      await page.getByRole('menuitem', { name: 'Team settings' }).click()
      const nav = page.getByRole('navigation')

      await nav.getByText('Instructions', { exact: true }).click()
      await page.getByText('Team tone rule').waitFor()
      if (await page.getByText('My own rule').count())
        throw new Error('Team tab shows a personal rule')
      if (await nav.getByText('Personal instructions').count())
        throw new Error('Personal instructions is still its own Settings entry')
      await page.screenshot({ path: join(artifacts, 'instructions-settings-team.png') })

      await tab(page, 'Personal').click()
      await page.getByText('My own rule').waitFor()
      if (await page.getByText('Team tone rule').count())
        throw new Error('Personal tab shows a team rule')
      await backToApp(page)

      await switcher(page).click()
      await page.getByRole('menuitem', { name: 'My preferences' }).click()
      await page.getByText('My own rule').waitFor()
      if (await page.getByText('Team tone rule').count())
        throw new Error('My preferences did not open Personal')
      await page.screenshot({ path: join(artifacts, 'instructions-settings-personal.png') })

      // Another section and back: Instructions opens on Team again.
      await nav.getByText('Skills', { exact: true }).click()
      await nav.getByText('Instructions', { exact: true }).click()
      await page.getByText('Team tone rule').waitFor()
      await backToApp(page)
    },
  },
]

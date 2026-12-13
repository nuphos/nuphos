// Ways around the window that the shots of every file share.
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

export async function openTeamSettings(app: Page, section: string) {
  await app.getByRole('button', { name: new RegExp(scene.team) }).click()
  await app.getByRole('menuitem', { name: /Team settings/ }).click()
  await app.getByRole('button', { name: section, exact: true }).click()
}

export async function openComputers(app: Page) {
  await app.getByRole('button', { name: new RegExp(scene.team) }).click()
  await app.getByRole('menuitem', { name: /Computers/ }).click()
}

export const computer = (app: Page, label: string) =>
  app
    .getByRole('list', { name: 'Computers' })
    .getByRole('listitem')
    .filter({
      has: app.getByRole('button', { name: label, exact: true }),
    })

/** The conversation open in the window, from its header to its composer. */
export const conversation = (app: Page) =>
  app.getByRole('main').filter({ has: app.getByRole('textbox', { name: 'Message' }) })

export async function openChat(app: Page, tab: 'Bots' | 'Tasks', title: string) {
  await app.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
  await app.locator('[data-sidebar-row]').filter({ hasText: title }).first().click()
}

export async function openConnectors(app: Page) {
  await app.getByRole('complementary').first().getByRole('button', { name: 'Connectors' }).click()

  return app.getByRole('dialog')
}

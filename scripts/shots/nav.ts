// Ways around the window that the shots of every file share.
import { start, t } from './i18n.ts'
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

export async function openTeamSettings(app: Page, section: string) {
  await app.getByRole('button', { name: new RegExp(scene.team) }).click()
  await app.getByRole('menuitem', { name: t('Team settings') }).click()
  await app.getByRole('button', { name: t(section), exact: true }).click()
}

export async function openComputers(app: Page) {
  await app.getByRole('button', { name: new RegExp(scene.team) }).click()
  await app.getByRole('menuitem', { name: start('Computers & runtimes') }).click()
}

export const computer = (app: Page, label: string) =>
  app
    .getByRole('list', { name: t('Computers') })
    .getByRole('listitem')
    .filter({
      has: app.getByRole('button', { name: label, exact: true }),
    })

/** The conversation open in the window, from its header to its composer, whose label is English in
 * every locale, as the app finds the box by it. */
export const conversation = (app: Page) =>
  app.getByRole('main').filter({ has: app.getByRole('textbox', { name: 'Message' }) })

export async function openChat(app: Page, tab: 'Bots' | 'Tasks', title: string) {
  await app.getByRole('tab', { name: start(tab) }).click()
  await app.locator('[data-sidebar-row]').filter({ hasText: title }).first().click()
}

export async function openConnectors(app: Page) {
  await app
    .getByRole('complementary')
    .first()
    .getByRole('button', { name: t('Connectors') })
    .click()

  return app.getByRole('dialog')
}

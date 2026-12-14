// The docs site's shots of running a team: members, computers and connectors. Like docs.ts, one
// test per shot, titled with its id, and none of them saves what it fills in.
import { expect, test } from './fixtures.ts'
import { has, start, t } from './i18n.ts'
import { computer, openComputers, openConnectors, openTeamSettings } from './nav.ts'
import { slack } from './seed-slack.ts'
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

const [ben] = scene.members

async function openManageConnections(app: Page, tab: 'My connections' | 'Shared with the team') {
  const dialog = await openConnectors(app)

  await dialog.getByRole('button', { name: t('Manage connections') }).click()
  await dialog.getByRole('button', { name: t(tab) }).click()

  return dialog
}

// docs: team/members-and-roles, changing a teammate's role.
test('members-role-menu', async ({ app, shot }) => {
  await openTeamSettings(app, 'Members')
  const table = app.getByRole('table')

  await table.getByRole('row').filter({ hasText: ben.name }).getByRole('button').click()
  const menu = app.getByRole('menu')

  await expect(
    menu.getByRole('menuitem', {
      name: t('Make {role}', { role: t('Administrator') }),
    }),
  ).toBeVisible()
  // The day each member joined is the day of the run.
  const joined = await table.locator('tbody tr td:nth-child(4)').all()

  await shot(table, { alone: true, blank: joined, with: [menu] })
})

// docs: runtimes/computers, the team's computers: a laptop, a server and a Box.
test('computers-overview', async ({ app, shot }) => {
  await openComputers(app)
  await expect(computer(app, scene.box.label).getByRole('status')).toHaveText(has(t('Running')))
  // This computer's card shows its live CPU, memory and disk.
  await shot(app.getByRole('main'), { pad: 0, hide: [computer(app, scene.thisComputer)] })
})

// docs: runtimes/cloud-computer, renting a Box from Nuphos.
test('box-create', async ({ app, shot }) => {
  await openComputers(app)
  await app.getByRole('button', { name: t('Add computer') }).click()
  await app.getByRole('button', { name: start('Rent a computer from Nuphos') }).click()
  const dialog = app.getByRole('dialog', { name: t('Rent a computer from Nuphos') })

  await dialog.getByRole('textbox', { name: t('Name') }).fill('Design Box')
  await dialog.getByRole('textbox', { name: t('Name') }).blur()
  await expect(dialog.getByRole('radio', { name: start('Small') })).toBeChecked()
  await shot(dialog, { alone: true })
})

// docs: connectors/overview, every connector by category.
test('connectors-dialog', async ({ app, shot }) => {
  const dialog = await openConnectors(app)

  await expect(dialog.getByRole('heading', { name: t('Connectors') })).toBeVisible()
  await shot(dialog, { alone: true })
})

// docs: connectors/overview, choosing who can use a team connector.
test('connector-access', async ({ app, shot }) => {
  await (
    await openConnectors(app)
  )
    .getByRole('button', { name: t('Add {name}', { name: 'Linear' }) })
    .click()
  await app.getByRole('button', { name: t('Add a connector') }).click()
  const dialog = app.getByRole('dialog', { name: t('Connect {name}', { name: 'Linear' }) })

  await expect(
    dialog.getByRole('button', { name: t('Authorize {name}', { name: 'Linear' }) }),
  ).toBeVisible()
  await shot(dialog, { alone: true })
})

// docs: connectors/overview, the accounts connected as oneself.
test('personal-accounts-list', async ({ app, shot }) => {
  const dialog = await openManageConnections(app, 'My connections')

  await expect(dialog.getByRole('button', { name: start('Open {name}') })).toHaveCount(3)
  await shot(dialog, { alone: true })
})

// docs: connectors/slack, choosing the Bot that answers in a Slack channel.
test('slack-channel-bot-pick', async ({ app, shot }) => {
  const dialog = await openManageConnections(app, 'Shared with the team')

  await dialog.getByRole('button', { name: /^SLACK Slack/ }).click()
  const channels = dialog
    .locator('div')
    .filter({ has: app.getByText(t('Connected channels')) })
    .filter({ has: app.getByRole('combobox') })
    .last()

  await expect(channels.getByText(`#${slack.channels.CDOCSLAUNCH}`)).toBeVisible()
  await channels
    .getByRole('combobox', { name: t('Bot for this channel') })
    .first()
    .click()
  const options = app.getByRole('listbox')

  await expect(options.getByRole('option')).toHaveCount(2)
  await shot(channels, { alone: true, with: [options] })
})

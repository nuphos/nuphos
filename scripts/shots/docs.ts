// The shots of the docs site (apps/docs/images/shots), one test per shot, titled with its id.
import { pickInRow } from '../e2e/ui.ts'

import { expect, test } from './fixtures.ts'
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

const [ben, chen] = scene.members

async function openTeamSettings(app: Page, section: string) {
  await app.getByRole('button', { name: new RegExp(scene.team) }).click()
  await app.getByRole('menuitem', { name: /Team settings/ }).click()
  await app.getByRole('button', { name: section, exact: true }).click()
}

async function openComputers(app: Page) {
  await app.getByRole('button', { name: new RegExp(scene.team) }).click()
  await app.getByRole('menuitem', { name: /Computers/ }).click()
}

const computer = (app: Page, label: string) =>
  app
    .getByRole('list', { name: 'Computers' })
    .getByRole('listitem')
    .filter({
      has: app.getByRole('button', { name: label, exact: true }),
    })

/** The conversation open in the window, from its header to its composer. */
const conversation = (app: Page) =>
  app.getByRole('main').filter({ has: app.getByRole('textbox', { name: 'Message' }) })

async function openChat(app: Page, tab: 'Bots' | 'Tasks', title: string) {
  await app.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
  await app.locator('[data-sidebar-row]').filter({ hasText: title }).first().click()
}

// docs: team/members-and-roles, inviting a teammate as an Editor.
test('members-invite-roles', async ({ app, shot }) => {
  await openTeamSettings(app, 'Members')
  await app.getByRole('button', { name: 'Invite', exact: true }).click()
  const dialog = app.getByRole('dialog', { name: 'Invite member' })

  await dialog.getByRole('textbox', { name: 'Email' }).fill('dana@example.com')
  await dialog.getByRole('textbox', { name: 'Email' }).blur()
  await expect(dialog.getByRole('radio', { name: /^Editor/ })).toBeChecked()
  await shot(dialog, { alone: true })
})

// docs: team/members-and-roles, the team's members and their roles.
test('members-list', async ({ app, shot }) => {
  await openTeamSettings(app, 'Members')
  const table = app.getByRole('table')

  await expect(table.getByRole('row')).toHaveCount(1 + 1 + scene.members.length)
  // The day each member joined is the day of the run.
  const joined = await table.locator('tbody tr td:nth-child(4)').all()

  expect(joined).toHaveLength(1 + scene.members.length)
  await shot(table, { pad: 0, blank: joined })
})

// docs: team/share-a-computer, letting one teammate use a computer.
test('computer-sharing', async ({ app, shot }) => {
  await openComputers(app)
  await computer(app, scene.server.label).getByRole('button', { name: 'Share' }).click()
  const dialog = app.getByRole('dialog', { name: `Share ${scene.server.label}` })

  await dialog.getByRole('combobox', { name: `Access for ${ben.name}` }).click()
  await app.getByRole('option', { name: 'Use', exact: true }).click()
  await expect(app.getByRole('listbox')).toHaveCount(0)
  await expect(dialog.getByRole('combobox', { name: `Access for ${ben.name}` })).toHaveText(/Use/)
  await expect(dialog.getByRole('combobox', { name: `Access for ${chen.name}` })).toHaveText(
    /No access/,
  )
  await shot(dialog, { alone: true })
})

// docs: team/group-chats, starting a group chat with teammates and a Bot.
test('channel-new', async ({ app, shot }) => {
  await app.getByRole('tab', { name: /^Bots/ }).click()
  await app.getByRole('button', { name: 'New', exact: true }).first().click()
  await app.getByRole('menuitem', { name: 'New Group Chat' }).click()
  const dialog = app.getByRole('dialog', { name: 'New Group Chat' })

  await dialog.getByRole('textbox', { name: 'Group chat name' }).fill('pricing-launch')
  for (const name of [/^BO Ben$/, new RegExp(`^${scene.bots.online}$`)])
    await dialog.getByRole('button', { name }).click()
  await dialog.getByRole('textbox', { name: 'Group chat name' }).blur()
  // Off the last pick, which would read as hovered.
  await app.mouse.move(0, 0)
  await expect(dialog.getByRole('button', { name: 'Create' })).toBeEnabled()
  await shot(dialog, { alone: true })
})

// docs: team/group-chats, a project's chat with its people and Bots.
test('channel-project', async ({ app, shot }) => {
  await openChat(app, 'Bots', scene.channel)
  const chat = conversation(app)

  await expect(chat.getByText(/^Sure\. It has four sections/)).toBeVisible()
  await shot(chat, { pad: 0 })
})

// docs: troubleshooting/bot-not-responding, a Bot whose computer is offline.
test('bot-offline', async ({ app, shot }) => {
  await openChat(app, 'Bots', scene.bots.offline)
  const status = app.getByRole('status').filter({ hasText: `${scene.laptop.label} is offline` })
  const composer = app.getByRole('textbox', { name: 'Message' })

  await expect(conversation(app).getByRole('status')).toHaveText(/is offline/)
  // The innermost box that holds both the composer and the notice, which rises above it.
  await shot(
    conversation(app).locator('div').filter({ has: status }).filter({ has: composer }).last(),
    {
      pad: 48,
    },
  )
})

// docs: troubleshooting/runtime-offline, a computer that went offline.
test('runtime-offline', async ({ app, shot }) => {
  await openComputers(app)
  await expect(computer(app, scene.laptop.label).getByRole('status')).toHaveText('Offline')
  // This computer's card shows its live CPU, memory and disk.
  await shot(app.getByRole('region', { name: 'Computers' }), {
    hide: [computer(app, scene.thisComputer)],
  })
})

// docs: runtimes/usage-and-fallback, the runtime a runtime falls back to.
test('runtime-fallback-card', async ({ app, shot }) => {
  await openComputers(app)
  await computer(app, scene.server.label)
    .getByRole('button', { name: 'Open Codex details' })
    .click()
  const details = app.getByRole('region', { name: `Codex in ${scene.server.label}` })

  await expect(details.getByRole('button', { name: /^Runtime:/ })).toHaveText(
    `Claude Code in ${scene.server.label}`,
  )
  await shot(details, { pad: 0 })
})

// docs: runtimes/usage-and-fallback, choosing a fallback from a turn that ran out of usage.
test('runtime-fallback-dialog', async ({ app, shot }) => {
  await openChat(app, 'Tasks', scene.task)
  await app.getByRole('button', { name: 'Set up fallback' }).first().click()
  const dialog = app.getByRole('dialog', { name: 'Set up fallback' })

  await dialog.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(app, scene.server.label, /^Codex/)
  await expect(app.getByRole('menu')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: /^Runtime:/ })).toHaveText(
    new RegExp(`Codex in ${scene.server.label}`),
  )
  await shot(dialog, { alone: true })
})

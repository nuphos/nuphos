// The docs site's shots of everyday work: Bots, Tasks and the Inbox. Like docs.ts, one test per
// shot, titled with its id, and none of them saves what it fills in.
import { expect, test } from './fixtures.ts'
import { start, t } from './i18n.ts'
import { conversation, openChat } from './nav.ts'
import { everyday } from './seed-everyday.ts'
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

const bot = scene.bots.online
const [ben] = scene.members

async function openBotDetails(app: Page) {
  await openChat(app, 'Bots', bot)
  const details = app.getByRole('button', { name: t('Bot details') })

  // A click before the chat has measured its width does not open them, so click until it has.
  await expect(async () => {
    if ((await details.getAttribute('aria-expanded')) !== 'true') await details.click()
    await expect(app.getByRole('button', { name: t('Edit Bot') })).toBeVisible({ timeout: 1000 })
  }).toPass()
}

async function openQuestion(app: Page) {
  await app.getByRole('tab', { name: start('Inbox') }).click()
  await app.getByRole('button', { name: everyday.question.question }).click()
  const card = app.getByRole('main').getByRole('article').first()

  await expect(card.getByRole('heading', { name: everyday.question.question })).toBeVisible()

  return card
}

// docs: get-started/tour, the sidebar with Bots, Tasks and the Inbox.
test('sidebar-overview', async ({ app, shot }) => {
  // The open chat's row reads as selected, so open one rather than leave it to when the app picks one.
  await openChat(app, 'Bots', bot)
  const sidebar = app.getByRole('complementary').first()

  await expect(conversation(app).getByText(everyday.question.question).first()).toBeVisible()
  await expect(
    sidebar.getByRole('button', { name: `${bot} ${t('Needs your input')}` }),
  ).toBeVisible()
  await shot(sidebar, { pad: 0 })
})

// docs: bots/create-a-bot, naming a new Bot and picking its avatar.
test('bot-create', async ({ app, shot }) => {
  await app.getByRole('tab', { name: start('Bots') }).click()
  await app
    .getByRole('button', { name: t('New'), exact: true })
    .first()
    .click()
  await app.getByRole('menuitem', { name: t('New Bot') }).click()
  const dialog = app.getByRole('dialog', { name: t('New Bot') })

  await dialog.getByRole('textbox', { name: t('Bot name') }).fill('Research helper')
  // The faces are in their own dialog, opened from the avatar.
  await dialog.getByRole('button', { name: t('Change avatar') }).click()
  const faces = app.getByRole('dialog', { name: t('Change avatar') })

  await faces.getByRole('radio', { name: 'Frida' }).click()
  await expect(faces.getByRole('radio', { name: 'Frida' })).toBeChecked()
  await faces.getByRole('button', { name: t('Done') }).click()
  await expect(faces).toBeHidden()
  await shot(dialog, { alone: true })
})

// docs: bots/where-it-runs, choosing the computer and agent a Bot runs on.
test('bot-runtime-picker', async ({ app, shot }) => {
  await openBotDetails(app)
  const runtime = app.getByRole('button', { name: start('Runtime: {label}') })

  await runtime.click()
  await app.getByRole('menuitem', { name: new RegExp(`^${scene.server.label}`) }).hover()
  const menus = app.getByRole('menu')

  await expect(menus).toHaveCount(2)
  await shot(runtime, { alone: true, with: [menus.first(), menus.last()], hover: true })
})

// docs: bots/chat-with-a-bot, a direct chat with a Bot that asks before it acts.
test('bot-dm', async ({ app, shot }) => {
  await openChat(app, 'Bots', bot)
  const chat = conversation(app)

  await expect(chat.getByText(everyday.question.question).first()).toBeVisible()
  await shot(chat, { pad: 0 })
})

// docs: bots/share-a-bot, making a Bot public to the team.
test('bot-public-toggle', async ({ app, shot }) => {
  await openBotDetails(app)
  await app.getByRole('button', { name: t('Edit Bot') }).click()
  const dialog = app.getByRole('dialog', { name: t('Edit Bot') })

  await dialog.getByRole('checkbox', { name: start('Public') }).check()
  // Public's description can sit below the panel's fold, and check() scrolls
  // only as far as the checkbox, so the panel is scrolled to its end to show all of it.
  await dialog.getByRole('tabpanel').evaluate((panel) => {
    panel.scrollTop = panel.scrollHeight
  })
  await shot(dialog, { alone: true })
})

// docs: tasks/start-a-task, a new Task with its first message typed in.
test('task-new', async ({ app, shot }) => {
  await app.getByRole('tab', { name: start('Tasks') }).click()
  await app.getByRole('button', { name: t('New'), exact: true }).click()
  await app.getByRole('menuitem', { name: start('New task') }).click()
  const main = app.getByRole('main').filter({ has: app.getByRole('textbox', { name: 'Message' }) })
  const composer = main.getByRole('textbox', { name: 'Message' })

  // The empty composer suggests a prompt picked at random.
  await composer.fill('Summarize what the team shipped this week.')
  await expect(composer).toHaveText('Summarize what the team shipped this week.')
  await shot(main, { pad: 0 })
})

// docs: tasks/share-a-task, the people a Task is shared with.
test('task-share', async ({ app, shot }) => {
  await openChat(app, 'Tasks', scene.task)
  await app.getByRole('button', { name: new RegExp(`${t('Add people')}$`) }).click()
  const dialog = app.getByRole('dialog', {
    name: t('Add people'),
    exact: true,
  })

  await expect(dialog.getByText(ben.name).first()).toBeVisible()
  // Its link holds the team's id, which is new each run.
  await shot(dialog, { alone: true, blank: [dialog.getByText(/\/agent\//)] })
})

// docs: inbox/answer-a-question, a Bot's question waiting in the Inbox.
test('inbox-decision', async ({ app, shot }) => {
  await shot(await openQuestion(app))
})

// docs: inbox/answer-a-question, putting a question off until later.
test('inbox-snooze-menu', async ({ app, shot }) => {
  const card = await openQuestion(app)

  await card.getByRole('button', { name: t('Snooze') }).click()
  const menu = app.getByRole('menu', { name: t('Snooze') })

  await expect(menu.getByRole('menuitem')).toHaveCount(3)
  await shot(card, { with: [menu] })
})

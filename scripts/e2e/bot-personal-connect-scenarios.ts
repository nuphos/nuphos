// #5712: a Bot chat's Connect card for the member's own Gmail picks up the account once it is
// connected, while the chat stays open and after switching away and back, with no reload.
import { agentLog } from './agent-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { inDatabase } from './personal-credential-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const BOT = 'E2E Bot'
const QUESTION = 'Connect your gmail so the fixture can read support@ mail'
const LOGIN = 'e2e-bot-gmail@example.com'

const card = (page: Page) => page.locator(`[data-decision-question="${QUESTION}"]:visible`).last()
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true })

async function openChat(page: Page) {
  await page.getByRole('tab', { name: /^Bots/ }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: BOT }).first().click()
  await page.locator(`[aria-placeholder="Message ${BOT}"]`).waitFor()
}

async function shoot(page: Page, name: string) {
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })
  await page.waitForTimeout(300)
  await page.screenshot({ path: `${artifacts}/${name}-light.png` })
}

/** What the sign-in's deep link leaves behind: the grant stored, and the app told. */
function connect(page: Page, stack: Stack, userId: string) {
  inDatabase(
    stack,
    `await db.collection('personal_credentials').insertOne({
      userId: process.argv[2], provider: 'gmail', providerUserId: 'e2e-bot-gmail',
      login: process.argv[4], teamId: process.argv[3], encryptedRefreshToken: null,
      accessTokenExpiresAt: null, createdAt: new Date(), updatedAt: new Date(),
    })`,
    userId,
    stack.teamId,
    LOGIN,
  )

  return page.evaluate(() => window.dispatchEvent(new Event('personal-credentials:changed')))
}

function disconnect(stack: Stack) {
  inDatabase(
    stack,
    `await db.collection('personal_credentials').deleteMany({ login: process.argv[2] })`,
    LOGIN,
  )
}

export const botPersonalConnectScenarios: Scenario[] = [
  {
    name: "a Bot chat's Connect card offers your Gmail once it is connected, with no reload",
    run: async (page, stack) => {
      const owner = client(stack.apiUrl, stack.token)
      const me = (await owner('GET', '/auth/me')).body as { user?: { id: string }; id?: string }
      const userId = me.user?.id ?? me.id ?? ''

      try {
        await openChat(page)
        await send(page, 'Read the support mail E2E_ASK_PERSONAL:gmail E2E_DELIVERY:bot-gmail')
        await until('the Bot to ask for Gmail', async () =>
          agentLog(stack).some((entry) => entry.event === 'asked-personal'),
        )
        await button(page, 'Connect').waitFor()
        await shoot(page, 'bot-gmail-not-connected')

        // Connected while the person is elsewhere in the app, then back to the chat.
        await page.getByRole('tab', { name: 'Tasks' }).click()
        await connect(page, stack, userId)
        await openChat(page)
        await button(page, 'Use in task').waitFor()
        await shoot(page, 'bot-gmail-use-after-tab-switch')

        // Connected while the chat stays open.
        disconnect(stack)
        await page.evaluate(() => window.dispatchEvent(new Event('personal-credentials:changed')))
        await button(page, 'Connect').waitFor()
        await connect(page, stack, userId)
        await button(page, 'Use in task').waitFor()
        await shoot(page, 'bot-gmail-use-in-open-chat')
        must(
          (await page.getByText('Not connected', { exact: true }).count()) === 0,
          'no Not connected',
        )
      } finally {
        disconnect(stack)
      }
    },
  },
  {
    // #5969: naming the chat made it a group, which hid the Bot's open question cards.
    name: "a Bot's open Connect card stays in its owner's chat once the chat is named",
    run: async (page, stack) => {
      // Questions go to the Bot's one open chat with its owner, so the Bot has no other for now.
      const others = `await db.collection('agent_conversations').updateMany(
        { kind: 'channel', title: 'E2E offline group', archivedAt: { $exists: false } },
        { $set: { archivedAt: new Date(), e2eHidden: true } },
      )`
      const restore = `await db.collection('agent_conversations').updateMany(
        { e2eHidden: true },
        { $unset: { archivedAt: '', e2eHidden: '' } },
      )
      await db.collection('agent_conversations').updateMany(
        { kind: 'channel', title: 'Support triage' },
        { $unset: { title: '' } },
      )`

      try {
        inDatabase(stack, others)
        inDatabase(
          stack,
          `const bot = await db.collection('agent_conversations').findOne({ title: process.argv[2], kind: { $ne: 'channel' } })
          await db.collection('agent_conversations').updateOne(
            { kind: 'channel', agentSessionIds: [bot.sessionId], archivedAt: { $exists: false } },
            { $set: { title: 'Support triage' } },
          )`,
          BOT,
        )
        await page.getByRole('tab', { name: 'Tasks' }).click()
        await page.getByRole('tab', { name: /^Bots/ }).click()
        await page
          .locator('[data-sidebar-row]')
          .filter({ hasText: 'Support triage' })
          .first()
          .click()
        // The card is there whichever state its account is in; the last scenario left Gmail unlinked.
        await card(page).waitFor()
        await page.evaluate(() => window.dispatchEvent(new Event('personal-credentials:changed')))
        await button(page, 'Connect').waitFor()
        await shoot(page, 'bot-gmail-named-chat')
      } finally {
        inDatabase(stack, restore)
      }
    },
  },
]

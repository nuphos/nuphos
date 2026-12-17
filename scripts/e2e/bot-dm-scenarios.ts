// A chat between two Bots (#7440): out of the Chats list and the unread badge until a person joins.
import { botNamed, conversationOf, storeConversation, updateBot } from './bot-access-db.ts'
import { artifacts, until } from './processes.ts'
import { setBotDetails } from './ui.ts'

import type { Scenario } from './ui.ts'

const title = 'E2E Bot DM'
const dmId = 'e2e-bot-dm'

export const botDmScenarios: Scenario[] = [
  {
    name: 'a chat between two Bots is not listed or counted until a person joins it',
    run: async (_page, stack) => {
      const bot = botNamed(stack, 'E2E Bot')
      const owner = bot && conversationOf(stack, bot.sessionId)

      if (!bot || !owner) throw new Error('The E2E Bot is not stored yet')
      const get = async <T>(path: string): Promise<T> => {
        const response = await fetch(`${stack.apiUrl}${path}`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })

        if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`)

        return (await response.json()) as T
      }
      const listed = async () =>
        (
          await get<{ conversations: { sessionId: string }[] }>(
            `/agent/conversations?teamId=${stack.teamId}&kind=channel&limit=200`,
          )
        ).conversations.some((row) => row.sessionId === dmId)
      const badge = async () =>
        (await get<{ count: number }>(`/agent/unread-count?teamId=${stack.teamId}`)).count
      const before = await badge()

      // As the Bots open it: two Bots, only the owner in it, with the owner still a watcher and a
      // message the owner has not read, the way a Phase 1 chat was stored.
      storeConversation(stack, dmId, {
        userId: owner.userId,
        teamId: owner.teamId,
        kind: 'channel',
        title,
        botToBot: true,
        agentSessionIds: [bot.sessionId, 'e2e-other-bot'],
        participantIds: [owner.userId],
        watcherIds: [owner.userId],
        activitySeq: 3,
        readSeq: 0,
      })
      try {
        if (await listed()) throw new Error('A chat between two Bots is listed in Chats')
        if ((await badge()) !== before) throw new Error('A chat between two Bots moved the badge')
        updateBot(stack, dmId, { $addToSet: { participantIds: 'e2e-teammate' } })
        await until('the chat to be listed once a person joins', listed)
        await until(
          'the badge to count the joined chat',
          async () => (await badge()) === before + 1,
        )
      } finally {
        storeConversation(stack, dmId, null)
      }
    },
  },
  {
    // The owner reads a Bot DM of their own Bot on its page and writes in it to steer both Bots.
    name: 'an owner steers their Bots’ chat from the Bot page',
    run: async (page, stack) => {
      const bot = botNamed(stack, 'E2E Bot')
      const owner = bot && conversationOf(stack, bot.sessionId)
      const id = 'e2e-bot-dm-steer'
      const peer = 'e2e-steer-peer'

      if (!bot || !owner) throw new Error('The E2E Bot is not stored yet')
      // The page names a Bot by its record, so the other Bot of the pair needs one.
      storeConversation(stack, peer, {
        userId: owner.userId,
        teamId: owner.teamId,
        title: 'E2E Peer Bot',
      })
      storeConversation(stack, id, {
        userId: owner.userId,
        teamId: owner.teamId,
        kind: 'channel',
        title: 'E2E steer',
        botToBot: true,
        agentSessionIds: [bot.sessionId, peer],
        participantIds: [owner.userId],
      })
      await setBotDetails(page, true)
      await page
        .getByRole('complementary', { name: 'Bot details' })
        .getByText(/E2E Bot & /)
        .first()
        .click()
      const composer = page.getByRole('dialog').getByLabel('Message')

      await composer.fill('Please agree on one plan.')
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      await page.waitForTimeout(600)
      await page.screenshot({ path: `${artifacts}/bot-dm-steer-light.png` })
      await page.getByRole('dialog').getByRole('button', { name: 'Send' }).click()
      await page.getByRole('dialog').getByText('Please agree on one plan.').waitFor()
      // Posting woke both Bots, and their turns end after this scenario. The records stay, so those
      // turns find their chat; the dialog closes, so it stops reading it.
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'detached' })
    },
  },
]

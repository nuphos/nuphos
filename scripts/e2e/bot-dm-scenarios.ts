// A chat between two Bots (#7440, #7543): out of the Chats list and the unread badge until a
// person joins, and Members shows only the two Bots rather than listing the record owner.
import { randomUUID } from 'node:crypto'

import { agentLog } from './agent-log.ts'
import {
  botNamed,
  conversationOf,
  storeConversation,
  storeMessages,
  updateBot,
} from './bot-access-db.ts'
import { artifacts, until } from './processes.ts'

import type { Scenario } from './ui.ts'

// Not "E2E Bot …": later scenarios pick the Bot's row by that text, and the app can still list this
// chat after it is deleted below (#8001).
const title = 'Two Bots chat'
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
    name: 'opening a Bot DM shows only its two Bots in Members, not the owner',
    run: async (page, stack, desktop) => {
      if (!desktop) throw new Error('Desktop handle is required to open the Bot DM')
      const bot = botNamed(stack, 'E2E Bot')
      const owner = bot && conversationOf(stack, bot.sessionId)

      if (!bot || !owner) throw new Error('The E2E Bot is not stored yet')
      const peerBotId = randomUUID()
      const chatId = randomUUID()
      const now = new Date().toISOString()

      storeConversation(stack, peerBotId, {
        userId: owner.userId,
        teamId: owner.teamId,
        title: 'E2E Peer Bot',
        avatar: '07-ada',
        firstMessage: '',
        messageCount: 0,
      })
      storeConversation(stack, chatId, {
        userId: owner.userId,
        teamId: owner.teamId,
        kind: 'channel',
        title: 'E2E Bot & E2E Peer Bot',
        botToBot: true,
        agentSessionIds: [bot.sessionId, peerBotId],
        participantIds: [],
        watcherIds: [],
        firstMessage: '',
        messageCount: 2,
      })
      storeMessages(stack, chatId, [
        {
          userId: owner.userId,
          index: 0,
          messageId: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: 'Could you verify the staging build checklist?' }],
          metadata: {
            version: 1,
            source: 'agent.thread',
            sender: { type: 'agent', id: bot.sessionId, displayName: 'E2E Bot' },
            sentAt: now,
          },
        },
        {
          userId: owner.userId,
          index: 1,
          messageId: randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text: 'All staging checks are green.' }],
          metadata: {
            version: 1,
            source: 'agent.thread',
            sender: { type: 'agent', id: peerBotId, displayName: 'E2E Peer Bot' },
            sentAt: now,
          },
        },
      ])

      const close = page.getByRole('button', { name: /^Close tab/ })
      const tabsBefore = new Set(
        await close.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
      )

      try {
        const res = await fetch(
          `${stack.apiUrl}/agent/conversations/${chatId}/participants?teamId=${stack.teamId}`,
          { headers: { authorization: `Bearer ${stack.token}` } },
        )

        if (!res.ok) throw new Error(`participants answered ${String(res.status)}`)
        const access = (await res.json()) as { participants: unknown[] }

        if (access.participants.length !== 0)
          throw new Error(
            `expected 0 human participants, got ${String(access.participants.length)}`,
          )

        await desktop.openDeepLink(`nuphos://open?path=/teams/${stack.teamId}/agent/${chatId}`)
        const membersButton = page.locator('button[title="Members"]').first()

        await membersButton.waitFor({ timeout: 15_000 })
        await page.getByText('All staging checks are green.').waitFor({ timeout: 15_000 })
        await membersButton.click()
        const popup = page
          .locator('.t-dropdown.is-open')
          .filter({ hasText: 'In this chat' })
          .first()

        await popup.waitFor({ timeout: 10_000 })
        await popup.getByText('E2E Bot', { exact: true }).waitFor()
        await popup.getByText('E2E Peer Bot', { exact: true }).waitFor()
        if ((await popup.getByText('(you)').count()) !== 0)
          throw new Error('Bot DM Members popover listed the record owner')
        if ((await popup.getByText('Owner', { exact: true }).count()) !== 0)
          throw new Error('Bot DM Members popover showed an Owner badge')

        await page.emulateMedia({ colorScheme: 'light' })
        await page.screenshot({ path: `${artifacts}/bot-dm-members-light.png` })
        await page.emulateMedia({ colorScheme: null })
        await page.keyboard.press('Escape')
      } finally {
        const openedTab = (
          await close.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
        ).find((label) => label && !tabsBefore.has(label))

        if (openedTab) await page.getByRole('button', { name: openedTab }).click()
        await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
        await page.locator('button[title="Members"]').waitFor({ state: 'hidden', timeout: 10_000 })
        // Archive the peer Bot and leave the Bot DM stored: a Bot DM is already absent from Chats
        // and unread counts, and leaving it stored prevents late background refetches from 404ing.
        await fetch(`${stack.apiUrl}/agent/conversations/${peerBotId}/archive`, {
          method: 'PATCH',
          headers: {
            authorization: `Bearer ${stack.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ teamId: stack.teamId, archived: true }),
        })
      }
    },
  },
  {
    name: 'a Bot is refused messaging another Bot by its thread and posts in their Bot DM instead',
    run: async (page, stack) => {
      const bot = botNamed(stack, 'E2E Bot')
      const owner = bot && conversationOf(stack, bot.sessionId)

      if (!owner) throw new Error('The E2E Bot is not stored yet')
      const peerBotId = randomUUID()

      storeConversation(stack, peerBotId, {
        userId: owner.userId,
        teamId: owner.teamId,
        title: 'E2E Reviewer',
        avatar: '07-ada',
        firstMessage: '',
        messageCount: 0,
      })
      // One E2E_CALL per line, in one message; its answer is that of the newest such call.
      const call = async (name: string, args: object) => {
        const calls = () =>
          agentLog(stack).filter((entry) => entry.event === 'called' && entry.name === name)
        const before = calls().length

        await page
          .getByRole('textbox', { name: 'Message' })
          .fill(`E2E_CALL ${name} ${JSON.stringify({ label: 'Reach the reviewer', ...args })}`)
        await page.keyboard.press('Enter')
        await until(`${name} to answer`, async () => calls().length > before || undefined)

        return JSON.stringify(calls().at(-1)?.result)
      }

      const refused = await call('send_message_to_thread', {
        threadId: peerBotId,
        prompt: 'Please review the release.',
      })

      if (!refused.includes('"isError":true') || !refused.includes('channel_post'))
        throw new Error(`A send to another Bot was not refused: ${refused}`)
      const opened = await call('channel_create', {
        name: 'E2E Bot & E2E Reviewer',
        agents: [peerBotId],
      })
      const channelId = /channelId[\\":\s]+([\w-]+)/.exec(opened)?.[1]

      if (!channelId) throw new Error(`channel_create named no chat: ${opened}`)
      const posted = await call('channel_post', { channelId, text: 'Please review the release.' })

      if (posted.includes('"isError":true')) throw new Error(`The post was refused: ${posted}`)
      // Archived, so later scenarios do not meet a second Bot.
      updateBot(stack, peerBotId, { $set: { archivedAt: new Date().toISOString() } })
    },
  },
]

// Scenarios about a Bot row's unread dot, in the chat of the Bot an earlier scenario created.
import { rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { agentEvents, agentLog } from './agent-log.ts'
import { updateBot } from './bot-access-db.ts'
import { openDetailsFromPost } from './bot-post-details.ts'
import { botSubtaskModelScenarios } from './bot-subtask-model-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send, transcriptPost } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const shot = async (page: Page, name: string) => {
  await page.evaluate(() => {
    document.documentElement.classList.remove('dark')
    document.documentElement.classList.add('light')
  })
  await page.screenshot({ path: `${artifacts}/${name}.png` })
}

export const botUnreadScenarios: Scenario[] = [
  {
    // #3329: a reply in a Bot's sub-Task put a second dot on the Bot's row.
    name: "a Bot row's only dot is the Bot's own unread message, never its sub-Task's",
    run: async (page, stack) => {
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail
      const bots = page.getByRole('tabpanel', { name: 'Bots' })
      // The Bot's chat row and its sub-Task rows; a teammate's group chat may be unread too.
      const dots = bots
        .locator('[data-sidebar-row]')
        .filter({ hasText: /E2E Bot|E2E bot kid/ })
        .locator('[aria-label="Unread reply"]')
      const get = async <T>(path: string): Promise<T> => {
        const response = await fetch(`${stack.apiUrl}${path}`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })

        if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`)

        return (await response.json()) as T
      }

      type Row = {
        sessionId: string
        title?: string
        unread?: boolean
      }
      const rows = async () =>
        (
          await get<{ conversations: Row[] }>(
            `/agent/conversations?teamId=${stack.teamId}&limit=200`,
          )
        ).conversations
      const badge = async () =>
        (await get<{ count: number }>(`/agent/unread-count?teamId=${stack.teamId}`)).count

      if (!channelId) throw new Error('The Bot has not answered in its chat yet')
      // Unread elsewhere may change meanwhile (the Bot's own session); the badge follows only that.
      const others = async (skip?: string) =>
        (await rows()).filter((row) => row.unread && row.sessionId !== skip).length

      await page.waitForTimeout(2_000)
      const badgeBefore = await badge()
      const othersBefore = await others()

      await page.getByRole('tab', { name: 'Bots' }).click()
      await bots.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      // Read in place: the Bot's own post here is read, its sub-Task's reply is not.
      // On the same agent: the runtime scenarios expect the second one unused.
      await send(page, 'Hand this off E2E_SUBTASK E2E_DELIVERY:bot-handoff')
      await transcriptPost(page, 'POSTED E2E_DELIVERY:bot-handoff').waitFor()
      await openDetailsFromPost(page, 'E2E Bot', 'POSTED E2E_DELIVERY:bot-handoff')
      await until('the sub-Task to reply', async () =>
        agentEvents(stack).includes('finish E2E_DELIVERY:bot-kid'),
      )
      await newTask(page)
      await page.getByRole('tab', { name: 'Bots' }).click()
      // Long enough for the list to bring the sub-Task's reply.
      await page.waitForTimeout(5_000)
      await shot(page, 'bot-unread-subtask-light')
      if ((await dots.count()) !== 0)
        throw new Error(`A sub-Task's reply put ${String(await dots.count())} dots on Bots`)
      // A Bot's sub-Task is listed only under the Bot; its unread flag and the badge are the server's.
      const kid = (await rows()).find((row) => row.title === 'E2E bot kid')

      if (!kid) throw new Error('The Bot started no sub-Task')
      if (kid.unread) throw new Error("The Bot's sub-Task is unread")
      const raised = (await badge()) - badgeBefore - ((await others(kid.sessionId)) - othersBefore)

      if (raised !== 0) throw new Error(`The sub-Task's reply moved the badge by ${String(raised)}`)

      // Now the Bot's own message, unread, with the sub-Task's reply still under it. The Bots
      // tab reopened the Bot's chat, which would read it at once; another chat leaves it unread.
      const side = await fetch(`${stack.apiUrl}/agent/channels`, {
        method: 'POST',
        headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ teamId: stack.teamId, title: 'E2E side chat', group: true }),
      })

      if (!side.ok) throw new Error(`Creating a chat failed: ${String(side.status)}`)
      await bots.getByText('E2E side chat').first().click()
      const response = await fetch(
        `${stack.apiUrl}/agent/conversations/${channelId}/channel-messages`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ teamId: stack.teamId, text: 'Any news? E2E_DELIVERY:bot-own' }),
        },
      )

      if (!response.ok) throw new Error(`Posting failed: ${String(response.status)}`)
      await until('the Bot to reply in its chat', async () => (await dots.count()) > 0)
      await page.waitForTimeout(2_000)
      await shot(page, 'bot-unread-own-light')
      if ((await dots.count()) !== 1)
        throw new Error(`A Bot with its own unread shows ${String(await dots.count())} dots`)
      // Back in the Bot's chat, where the channel scenarios carry on.
      await bots.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
    },
  },
  {
    // #5681: a pinned Bot says its unread post in a bubble over its face; reading clears it.
    name: 'a pinned Bot says its unread reply in a bubble, gone once its chat is read',
    run: async (page, stack) => {
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail
      const bots = page.getByRole('tabpanel', { name: 'Bots' })
      const pins = page.locator('[data-bot-pin-zone]')
      const face = pins.getByRole('button', { name: 'E2E Bot', exact: true })
      // The bubble is portaled to the body, outside the pin zone.
      const bubble = page.locator('[data-pin-bubble]').getByText('POSTED E2E_DELIVERY:pin-bubble')

      if (!channelId) throw new Error('The Bot has not answered in its chat yet')
      await page.getByRole('tab', { name: 'Bots' }).click()
      await bots
        .locator('[data-sidebar-row]')
        .filter({ hasText: 'E2E Bot' })
        .first()
        .click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Pin Bot' }).click()
      await face.waitFor()
      // Away from the Bot's chat, so its reply stays unread.
      await bots.getByText('E2E side chat').first().click()
      const response = await fetch(
        `${stack.apiUrl}/agent/conversations/${channelId}/channel-messages`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ teamId: stack.teamId, text: 'Any news? E2E_DELIVERY:pin-bubble' }),
        },
      )

      if (!response.ok) throw new Error(`Posting failed: ${String(response.status)}`)
      await until('the reply to show over the pinned face', async () => bubble.isVisible())
      await shot(page, 'pin-bubble-unread-light')
      await face.click()
      await transcriptPost(page, 'POSTED E2E_DELIVERY:pin-bubble').waitFor()
      await until('the bubble to clear once read', async () => (await bubble.count()) === 0)
      await shot(page, 'pin-bubble-read-light')
      // Unpinned again, in the Bot's chat, for the scenarios after this one.
      await face.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Unpin Bot' }).click()
      await face.waitFor({ state: 'detached' })
    },
  },
  {
    // A pinned Bot waiting on a question said the person's own newest message in its bubble.
    // The question is the Inbox's: once its chat is read, the face says nothing though it still waits.
    name: "a waiting pinned Bot says only its unread reply, never the person's own message",
    run: async (page, stack) => {
      const bots = page.getByRole('tabpanel', { name: 'Bots' })
      const pins = page.locator('[data-bot-pin-zone]')
      const face = pins.getByRole('button', { name: 'E2E Bot', exact: true })
      const bubbles = page.locator('[data-pin-bubble]')
      const own = 'My own words E2E_DELIVERY:hold-pin-own'
      const release = join(dirname(stack.acpLog), 'release')
      const count = (event: string) => agentEvents(stack).filter((entry) => entry === event).length
      const asked = agentLog(stack).filter((entry) => entry.event === 'asked').length
      const answered = count('finish E2E_DELIVERY:answered')

      await bots
        .locator('[data-sidebar-row]')
        .filter({ hasText: 'E2E Bot' })
        .first()
        .click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Pin Bot' }).click()
      await face.click()
      // The Bot asks and leaves its question open.
      await send(page, 'Which one? E2E_ASK_CREDENTIAL E2E_DELIVERY:pin-asked')
      await transcriptPost(page, 'POSTED E2E_DELIVERY:pin-asked').waitFor()
      await until(
        'the question to be asked',
        async () => agentLog(stack).filter((entry) => entry.event === 'asked').length > asked,
      )
      // The person writes again; the Bot is still on it, so their words are the newest.
      rmSync(release, { force: true })
      await send(page, own)
      await transcriptPost(page, own).waitFor()
      await bots.getByText('E2E side chat').first().click()
      // The Bot is still on it, so its bubble shows the typing dots; the face wears no dot.
      await bubbles.locator('[role=status][aria-label="Thinking…"]').waitFor()
      await page.waitForTimeout(2_000)
      if ((await bubbles.getByText(own).count()) !== 0)
        throw new Error("The pinned face says the person's own message")
      if ((await pins.locator('[aria-label="Needs your input"]').count()) !== 0)
        throw new Error('The pinned face shows a dot')
      await shot(page, 'pin-waiting-own-post-light')
      // Once the Bot replies, its reply is the newest and the bubble says it.
      writeFileSync(release, '')
      await until('the held turn to finish', async () =>
        agentEvents(stack).includes('finish E2E_DELIVERY:hold-pin-own'),
      )
      rmSync(release, { force: true })
      await bubbles.getByText('POSTED E2E_DELIVERY:hold-pin-own').waitFor()
      await shot(page, 'pin-waiting-bot-reply-light')
      // Read, with its question still open: the bubble goes, as for any read chat.
      await face.click()
      await transcriptPost(page, 'POSTED E2E_DELIVERY:hold-pin-own').waitFor()
      await until(
        'the bubble to clear once read, its question still open',
        async () => (await bubbles.getByText('POSTED E2E_DELIVERY:hold-pin-own').count()) === 0,
      )
      await shot(page, 'pin-waiting-read-light')
      // Answered, unpinned, and back in the Bot's chat for the scenarios after this one.
      await page.getByRole('button', { name: 'E2E_DELIVERY:answered' }).last().click()
      await until(
        'the answer to reach the Bot',
        async () => count('finish E2E_DELIVERY:answered') > answered,
      )
      await face.click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Unpin Bot' }).click()
      await face.waitFor({ state: 'detached' })
    },
  },
  {
    // #5730: a Bot with no chat is listed by its own session, unread; opening it opens a chat.
    name: 'opening a Bot with no chat leaves nothing unread behind, in the list or on the server',
    run: async (page, stack) => {
      const call = async <T>(method: string, path: string, body?: object): Promise<T> => {
        const response = await fetch(stack.apiUrl + path, {
          method,
          headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify({ teamId: stack.teamId, ...body }) } : {}),
        })

        if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

        return (await response.json()) as T
      }
      const bot = await call<{ sessionId: string }>('POST', '/agent/bots', {
        title: 'Quiet Bot',
        avatar: '07-ada',
        agentRuntime: 'claude-code',
      })

      // A turn it ran on its own, by a Trigger say: no route makes one without an agent.
      updateBot(stack, bot.sessionId, { $set: { activitySeq: 1 } })
      const bots = page.getByRole('tabpanel', { name: 'Bots' })
      const row = bots.locator('[data-sidebar-row]').filter({ hasText: 'Quiet Bot' })
      const dot = row.locator('[aria-label="Unread reply"]')
      const serverUnread = async () =>
        (
          await call<{ unread?: boolean }>(
            'GET',
            `/agent/conversations/${bot.sessionId}?teamId=${stack.teamId}&tail=1`,
          )
        ).unread

      await page.getByRole('tab', { name: 'Bots' }).click()
      await until('the Bot to list unread', async () => (await dot.count()) > 0)
      await shot(page, 'unchatted-bot-unread-light')
      await row.first().click()
      await page.locator('[aria-placeholder="Message Quiet Bot"]').waitFor()
      // Back to the E2E Bot's chat, where the scenarios after this one carry on.
      await bots.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      let listed = -1
      let unread: boolean | undefined

      await until(
        'Quiet Bot to read as read, in the list and on the server',
        async () => {
          listed = await dot.count()
          unread = await serverUnread()

          return listed === 0 && !unread
        },
        20_000,
      ).finally(async () => {
        console.log(
          `Quiet Bot after opening: ${String(listed)} dots, server unread ${String(unread)}`,
        )
        await shot(page, 'unchatted-bot-opened-light')
        await call('PATCH', `/agent/conversations/${bot.sessionId}/archive`, { archived: true })
      })
    },
  },
  // Then, in the same Bot's chat, the model its sub-Task names.
  ...botSubtaskModelScenarios,
]

// A working Bot with no chat yet: no spinner, no greyed name, no typing dots (#3321, #3522).
import { agentEvents } from './agent-log.ts'
import { loadingFree } from './channel-helpers.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

type Listed = { sessionId: string; title?: string; firstMessage?: string }

export const call = async (stack: Stack, method: string, path: string) => {
  const response = await fetch(`${stack.apiUrl}${path}?teamId=${stack.teamId}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}` },
  })

  if (!response.ok) throw new Error(`${path} answered ${String(response.status)}`)

  return (await response.json()) as { conversations?: Listed[] }
}

/** Ends the Bot's held turn: a chat has no Stop of its own, its Task's composer does. */
export async function cancelBotTurn(stack: Stack, title: string) {
  const listed = (await call(stack, 'GET', '/agent/conversations')).conversations ?? []
  const bot = listed.find((conversation) => conversation.title === title)

  if (!bot) throw new Error(`${title} is not listed`)
  await call(stack, 'POST', `/agent/conversations/${bot.sessionId}/cancel-runtime`)
}

export const botWorkingDotsScenarios: Scenario[] = [
  {
    // #3321: a working Bot with no chat showed a spinner, one with a chat the work dots.
    name: 'a working Bot with no chat shows its latest message, with no loading state',
    run: async (page, stack) => {
      const api = (method: string, path: string) => call(stack, method, path)

      await newTask(page)
      await send(page, 'Keep working E2E_HOLD E2E_DELIVERY:solo-bot')
      await until('the held turn to start', async () =>
        agentEvents(stack).includes('start E2E_DELIVERY:solo-bot'),
      )
      const listed = (await api('GET', '/agent/conversations')).conversations ?? []
      const solo = listed.find((c) => c.firstMessage?.includes('solo-bot'))

      if (!solo) throw new Error('The held Task is not listed')
      await api('POST', `/agent/conversations/${solo.sessionId}/bot`)
      await page.getByRole('tab', { name: 'Bots' }).click()
      const rows = page.locator('[data-sidebar-row]')
      const row = rows.filter({ hasText: 'E2E_DELIVERY:solo-bot' })

      await row.getByText('E2E_DELIVERY:solo-bot', { exact: false }).last().waitFor()
      await page.waitForTimeout(1_000)
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      await page.screenshot({ path: `${artifacts}/bot-without-chat-working-light.png` })
      if (agentEvents(stack).includes('cancelled E2E_DELIVERY:solo-bot'))
        throw new Error('The held turn ended before the working row was checked')
      await loadingFree(row, 'While the Bot without a chat works')
      // It has no chat to type in, so no dots stand in for its latest message.
      if ((await row.locator('.t-typing-dot').count()) > 0)
        throw new Error('The working Bot without a chat shows typing dots')
      await api('POST', `/agent/conversations/${solo.sessionId}/cancel-runtime`)
      await until('the held turn to stop', async () =>
        agentEvents(stack).includes('cancelled E2E_DELIVERY:solo-bot'),
      )
      // Back in the Bot chat, for the scenarios that follow.
      await rows.filter({ hasText: 'E2E Bot' }).first().click()
      await page.locator('[data-post-id]:visible').first().waitFor()
    },
  },
  {
    // #5087: the dots said only that the Bot was working. A call that describes
    // itself says what it is doing, in the Bot's own words, in their place.
    name: 'a working Bot says what it is doing, in its own words, under the chat',
    run: async (page, stack) => {
      const first = 'Reading the release notes for the Northwind demo'
      const long =
        'Comparing those release notes against the changelog, so the weekly summary names every change the demo project shipped'
      const bubble = page.locator('[role="status"].t-panel-slide:visible').first()
      const dots = async () => bubble.locator('.t-typing-dot').count()
      const shot = async (name: string) => {
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await page.screenshot({ path: `${artifacts}/bot-typing-${name}-light.png` })
        await bubble.screenshot({ path: `${artifacts}/bot-typing-${name}-bubble-light.png` })
      }

      await send(
        page,
        `Summarise the release E2E_HOLD E2E_STEP:${first}| E2E_STEP:${long}| E2E_PLAIN_STEP E2E_DELIVERY:bot-words`,
      )
      await until('the held turn to start', async () =>
        agentEvents(stack).includes('start E2E_DELIVERY:bot-words'),
      )
      // Nothing said yet: the dots stand, as they always did.
      await bubble.locator('.t-typing-dot').first().waitFor()
      await shot('dots')
      // The call says what it is for, and those words take the dots' place.
      await bubble.getByText(first).waitFor()
      if ((await dots()) > 0) throw new Error('The dots stayed beside the words the Bot said')
      await shot('words')
      // A longer one follows, cut to the single line the bubble keeps.
      await bubble.getByText(long).waitFor()
      await shot('words-long')
      // Both calls are over and nothing else runs: the last words stand rather than
      // flashing the dots back between two steps.
      await page.waitForTimeout(3_000)
      await bubble.getByText(long).waitFor()
      if ((await dots()) > 0) throw new Error('The dots came back between two steps')
      // A step the runtime does not describe is work of its own: the words it does
      // not cover give way to the dots rather than standing for it.
      await bubble.locator('.t-typing-dot').first().waitFor()
      await shot('plain-step')
      if (await bubble.getByText(long).isVisible())
        throw new Error('The bubble kept the last words through an undescribed step')
      await cancelBotTurn(stack, 'E2E Bot')
      await until('the held turn to stop', async () =>
        agentEvents(stack).includes('cancelled E2E_DELIVERY:bot-words'),
      )
      // The turn is over: the bubble closes, and the next one starts from the dots.
      await page.getByRole('status', { name: 'E2E Bot is thinking' }).waitFor({ state: 'hidden' })
    },
  },
]

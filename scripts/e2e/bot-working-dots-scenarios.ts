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
    // #5087: the dots say that the Bot works. What it is doing is a hover away:
    // a call that describes itself puts its own words on them.
    name: 'a working Bot says what it is doing when its dots are hovered',
    run: async (page, stack) => {
      const first = 'Reading the release notes for the Northwind demo'
      const long =
        'Comparing those release notes against the changelog, so the weekly summary names every change the demo project shipped'
      const bubble = page.locator('[role="status"].t-panel-slide:visible').first()
      const dots = bubble.locator('.t-typing-dot')
      const hovered = bubble.locator('[title]')
      const says = async () =>
        (await hovered.count()) > 0 ? ((await hovered.first().getAttribute('title')) ?? '') : ''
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
      // Nothing said yet: the dots stand, and have nothing to say on a hover.
      await dots.first().waitFor()
      if (await says()) throw new Error('The bubble spoke before the Bot said anything')
      await shot('dots')
      // The call says what it is for, and the dots carry those words for a hover.
      await until("the call's words to reach the bubble", async () => (await says()) === first)
      if ((await dots.count()) !== 3) throw new Error('The words took the place of the dots')
      await bubble.hover()
      await shot('words')
      // A longer one follows, whole: the hover is not cut to a line of chat.
      await until('the next step to take its place', async () => (await says()) === long)
      if ((await dots.count()) !== 3) throw new Error('The dots left while the Bot worked')
      // A step the runtime does not describe says nothing rather than standing
      // in with the last words.
      await until('an undescribed step to leave the dots alone', async () => !(await says()))
      await shot('plain-step')
      await cancelBotTurn(stack, 'E2E Bot')
      await until('the held turn to stop', async () =>
        agentEvents(stack).includes('cancelled E2E_DELIVERY:bot-words'),
      )
      // The turn is over: the bubble closes, and the next one starts from the dots.
      await page.getByRole('status', { name: 'E2E Bot is thinking' }).waitFor({ state: 'hidden' })
    },
  },
]

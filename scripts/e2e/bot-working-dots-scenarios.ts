// A working Bot with no chat yet: no spinner, no greyed name, no typing dots (#3321, #3522),
// and, in a chat, the line that says what it is doing (#5087).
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
    // #5087: the chat says what the Bot is doing, in the words the call that is
    // running put on itself, and holds them while a call that describes none runs.
    name: 'a working Bot says in the chat what it is doing',
    run: async (page, stack) => {
      const first = 'Reading the release notes for the Northwind demo'
      const long =
        'Comparing those release notes against the changelog, so the weekly summary names every change the demo project shipped'
      const line = page.locator('[role="status"].t-panel-slide:visible').first()
      const says = async () => ((await line.count()) > 0 ? (await line.innerText()).trim() : '')
      // Shot the moment the line is read, with nothing in between: the line closes
      // as soon as the turn stops typing, so the theme is set once, before the turn.
      const shot = async (name: string) => {
        // It opens after a beat and fades in, so its words are readable before it
        // is: shot once it is all the way there.
        await until(
          `the ${name} line to finish opening`,
          async () => (await line.evaluate((node) => getComputedStyle(node).opacity)) === '1',
        )
        await line.screenshot({ path: `${artifacts}/bot-typing-${name}-line-light.png` })
        await page.screenshot({ path: `${artifacts}/bot-typing-${name}-light.png` })
      }

      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      await send(
        page,
        // The second call comes as Antigravity sends it, its words one level down (#7409).
        `Summarise the release E2E_HOLD E2E_STEP:${first}| E2E_LAZY_STEP:${long}| E2E_PLAIN_STEP E2E_DELIVERY:bot-words`,
      )
      await until('the held turn to start', async () =>
        agentEvents(stack).includes('start E2E_DELIVERY:bot-words'),
      )
      const startedAt = Date.now()

      // Nothing said yet: the line says that much and no more.
      await until('the line to open', async () => (await says()) === 'Thinking…')
      await shot('thinking')
      // The call says what it is for, and the chat says it in those words.
      await until("the call's words to reach the chat", async () => (await says()) === first)
      await shot('words')
      // A longer one follows, wrapped under the face rather than cut.
      await until('the next step to take its place', async () => (await says()) === long)
      await shot('long')
      // Last comes a call that describes nothing (34 s in). The line is not
      // dropped back to thinking for it: the last words stand.
      await page.waitForTimeout(Math.max(0, 40_000 - (Date.now() - startedAt)))
      if ((await says()) !== long)
        throw new Error('An undescribed step took the words off the line')
      await shot('held')
      await cancelBotTurn(stack, 'E2E Bot')
      await until('the held turn to stop', async () =>
        agentEvents(stack).includes('cancelled E2E_DELIVERY:bot-words'),
      )
      // The turn is over: the line closes, and the next one opens on its own words.
      await page.getByRole('status', { name: 'E2E Bot is thinking' }).waitFor({ state: 'hidden' })
    },
  },
]

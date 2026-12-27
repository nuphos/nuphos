// Grok Build's spent free allowance: a 429 that is out of usage, not a passing throttle (#8355).
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { agentEvents, agentLog } from './agent-log.ts'
import { artifacts, until } from './processes.ts'
import { client, taskWith } from './trigger-scenarios.ts'
import { newTask, pickAgent, send } from './ui.ts'

import type { Scenario } from './ui.ts'

export const grokFreeUsageScenarios: Scenario[] = [
  {
    name: 'Grok’s spent free allowance says when usage resets, live and after a reload',
    run: async (page) => {
      const sentence = page
        .getByText(/provider account has no usage left .*rolling 24-hour window/)
        .filter({ visible: true })
        .first()
      const checkNoRaw = async (when: string) => {
        const raw = await page.getByText(/status 429|free-usage-exhausted|-32003/).count()

        if (raw > 0) throw new Error(`The chat shows the raw error ${raw} times ${when}`)
      }

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Free usage spent E2E_GROK_FREE_USAGE E2E_DELIVERY:grok-free')
      await sentence.waitFor()
      await checkNoRaw('live')
      await page.screenshot({ path: `${artifacts}/grok-free-usage.png` })
      await page.reload()
      await sentence.waitFor()
      await checkNoRaw('after a reload')
      await page.screenshot({ path: `${artifacts}/grok-free-usage-reloaded.png` })
    },
  },
  {
    name: 'Grok’s spent free allowance holds the queued message instead of failing it',
    run: async (page, stack) => {
      const release = join(artifacts, 'release')

      rmSync(release, { force: true })
      try {
        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
        await send(page, 'Work until released E2E_WAIT_RELEASE E2E_DELIVERY:grok-ahead')
        await until('the agent to start the turn ahead', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:grok-ahead'),
        )
        await send(page, 'Free usage spent E2E_GROK_FREE_USAGE E2E_DELIVERY:grok-held')
        await page.getByText('Runs after the turn ahead').waitFor()
        writeFileSync(release, '')
        await until('the queued message to be refused for usage', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:grok-held'),
        )
        await page.getByText(/^Out of usage\. These run when usage resets/).waitFor()
        // A few quick tries, then the queue waits.
        await new Promise((resolve) => setTimeout(resolve, 10_000))
        await page.screenshot({ path: `${artifacts}/grok-free-held-queue.png` })
        const tries = agentLog(stack).filter(
          (entry) => entry.event === 'start' && entry.marker === 'E2E_DELIVERY:grok-held',
        ).length

        console.log(`Spent free allowance: ${String(tries)} tries on the agent`)
        if (tries > 4) throw new Error('The queue kept trying an agent out of usage')
        const sessionId = await taskWith(stack, 'E2E_DELIVERY:grok-ahead')
        const { messages } = await client(stack)<{ messages: unknown[] }>(
          'GET',
          `/agent/conversations/${sessionId}?teamId=${stack.teamId}`,
        )

        if (/grok-held|turn-interrupted/.test(JSON.stringify(messages)))
          throw new Error('A message held for a spent allowance was recorded as failed')
        if (await page.getByText('Request failed').isVisible())
          throw new Error('A message held for a spent allowance shows as a failed request')
        await page.getByRole('button', { name: 'Take back' }).click()
      } finally {
        rmSync(release, { force: true })
      }
    },
  },
]

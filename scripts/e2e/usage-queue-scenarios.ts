// An agent out of usage keeps the queue it cannot run, rather than failing it message by message.
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { agentEvents, agentLog } from './agent-log.ts'
import { artifacts, until } from './processes.ts'
import { client, createTrigger, taskWith } from './trigger-scenarios.ts'
import { newTask, pickAgent, send } from './ui.ts'

import type { Trigger } from './trigger-scenarios.ts'
import type { Scenario } from './ui.ts'

export const usageQueueScenarios: Scenario[] = [
  {
    // #4163: an agent out of usage failed the Task's queued messages one by one, dropping them all.
    name: 'an agent out of usage keeps the queued fires, and they run once the Task moves to another agent',
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Home of the waiting fires E2E_DELIVERY:usage-home')
      await page.getByText('ACK E2E_DELIVERY:usage-home').waitFor()
      const sessionId = await taskWith(stack, 'E2E_DELIVERY:usage-home')
      const api = client(stack)
      const markers = ['usage-1', 'usage-2', 'usage-3'].map((m) => `E2E_DELIVERY:${m}`)
      const triggers: Trigger[] = []

      for (const marker of markers)
        triggers.push(
          await createTrigger(stack, sessionId, marker, `Report E2E_USAGE_LIMIT ${marker}`),
        )
      for (const trigger of triggers)
        await api('POST', `/agent/triggers/${trigger.id}/test-fire?teamId=${stack.teamId}`)
      const turns = (agent: string, event: string) =>
        agentLog(stack).filter(
          (entry) =>
            entry.agent === agent &&
            entry.event === event &&
            markers.some((marker) => entry.markers?.includes(marker) ?? entry.marker === marker),
        )

      // The first agent is out of usage: a few quick tries, then the queue waits it out.
      await until(
        'the first agent to refuse three tries',
        async () => turns('first', 'start').length >= 3,
      )
      await new Promise((resolve) => setTimeout(resolve, 6_000))
      const detail = () =>
        api<{ messages: unknown[] }>(
          'GET',
          `/agent/conversations/${sessionId}?teamId=${stack.teamId}`,
        )
      const before = JSON.stringify((await detail()).messages)

      console.log(
        `Out of usage: ${String(turns('first', 'start').length)} tries on the first agent`,
      )
      if (turns('first', 'start').length > 4)
        throw new Error('The queue kept trying an agent out of usage')
      // Waiting fires show as queued; none may be recorded as a failed turn.
      if (/turn-interrupted|usage limit/.test(before))
        throw new Error('A fire refused for usage was recorded as failed instead of kept waiting')
      // #5355: the fires came from a Trigger, not this person, and the Task still says why it waits.
      await page.getByText(/^Out of usage\. These run when usage resets/).waitFor()
      await page.screenshot({ path: `${artifacts}/usage-held-fires.png` })

      // Moved to an agent with usage left: every fire runs there.
      const { runtimes } = await api<{ runtimes: { id: string; label: string }[] }>(
        'GET',
        `/teams/${stack.teamId}/agent-runtimes`,
      )
      const second = runtimes.find((runtime) => runtime.label.endsWith(' in E2E second agent'))?.id

      if (!second) throw new Error('E2E second agent is not listed')
      await api('POST', `/agent/conversations/${sessionId}/runtime`, {
        runtimeId: second,
        teamId: stack.teamId,
      })
      await until('every fire to run on the second agent', async () => {
        const ran = turns('second', 'start').flatMap((entry) => entry.markers ?? [])

        return markers.every((marker) => ran.includes(marker))
      })
      await until('the fires to be answered', async () => {
        const after = JSON.stringify((await detail()).messages)

        return after.includes('ACK E2E_DELIVERY:usage-') && turns('second', 'finish').length > 0
      })
      for (const trigger of triggers) {
        const now = await api<Trigger>(
          'GET',
          `/agent/triggers/${trigger.id}?teamId=${stack.teamId}`,
        )

        if (!now.enabled || now.executionAuthorizationError)
          throw new Error(`Out of usage paused the Trigger: ${JSON.stringify(now)}`)
      }
    },
  },
  {
    // #4573: a message the usage limit held still said it ran after the turn ahead.
    name: 'a message the usage limit holds says so in the queue strip',
    run: async (page, stack) => {
      const release = join(artifacts, 'release')

      rmSync(release, { force: true })
      try {
        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
        await send(page, 'Work until released E2E_WAIT_RELEASE E2E_DELIVERY:usage-ahead')
        await until('the agent to start the turn ahead', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:usage-ahead'),
        )
        await send(page, 'Out of usage E2E_USAGE_LIMIT E2E_DELIVERY:usage-held')
        await page.getByText('Runs after the turn ahead').waitFor()
        // The turn ahead ends by itself, so the server runs the queued message and keeps it.
        writeFileSync(release, '')
        await until('the queued message to be refused for usage', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:usage-held'),
        )
        await page.getByText(/^Out of usage\. These run when usage resets/).waitFor()
        await page.screenshot({ path: `${artifacts}/usage-held-queue.png` })
        if (await page.getByText('Runs after the turn ahead').isVisible())
          throw new Error('A queue held by the usage limit says it runs after the turn ahead')
        // #4816: the refused try is not a sent message with a failed answer; it only waits. The
        // server tries it a few times first, and a read during a try sees it (#6685).
        const sessionId = await taskWith(stack, 'E2E_DELIVERY:usage-ahead')

        await until(
          'the transcript to leave out a message the usage limit holds',
          async () => {
            const { messages } = await client(stack)<{ messages: unknown[] }>(
              'GET',
              `/agent/conversations/${sessionId}?teamId=${stack.teamId}`,
            )

            return !JSON.stringify(messages).includes('E2E_DELIVERY:usage-held')
          },
          15_000,
        )
        if (await page.getByText('Request failed').isVisible())
          throw new Error('A message the usage limit holds shows as a failed request')
        // #4830: nothing runs ahead of a held message, so there is nothing to stop. The
        // server's own tries of the held message run briefly, so Stop may still show for one.
        await page
          .locator('button[title="Stop"]')
          .waitFor({ state: 'hidden', timeout: 15_000 })
          .catch(() => {
            throw new Error('The composer offers Stop while only a held message waits')
          })
        // Taken back, it stops waiting for an agent that is out of usage.
        await page.getByRole('button', { name: 'Take back' }).click()
        // #5430: nor does the refused launch show as a failed request once nothing holds it.
        await new Promise((resolve) => setTimeout(resolve, 6_000))
        if (await page.getByText('Request failed').isVisible())
          throw new Error('A queued message taken back after a refusal shows as a failed request')
      } finally {
        rmSync(release, { force: true })
      }
    },
  },
  {
    // A spent provider key (OpenRouter's "Key limit exceeded") is out of usage, so the queue holds it.
    name: 'a spent provider key holds the queued message instead of failing it',
    run: async (page, stack) => {
      const release = join(artifacts, 'release')

      rmSync(release, { force: true })
      try {
        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
        await send(page, 'Work until released E2E_WAIT_RELEASE E2E_DELIVERY:key-ahead')
        await until('the agent to start the turn ahead', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:key-ahead'),
        )
        await send(page, 'Spent key E2E_KEY_LIMIT E2E_DELIVERY:key-held')
        await page.getByText('Runs after the turn ahead').waitFor()
        writeFileSync(release, '')
        await until('the queued message to be refused for the key limit', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:key-held'),
        )
        await page.getByText(/^Out of usage\. These run when usage resets/).waitFor()
        await page.screenshot({ path: `${artifacts}/key-limit-held-queue.png` })
        if (await page.getByText('Request failed').isVisible())
          throw new Error('A message refused for a spent key shows as a failed request')
        await page.getByRole('button', { name: 'Take back' }).click()
      } finally {
        rmSync(release, { force: true })
      }
    },
  },
  {
    // #8355: Grok's spent free allowance is a 429, which read as a passing throttle.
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
  {
    // A disabled provider key (403) is a sign-in to repair: the turn fails once and is not retried.
    name: 'a disabled provider key tells the person to sign in again and is not retried',
    // A refused sign-in is logged as an error by design.
    expected: /Authorization failed/,
    run: async (page, stack) => {
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Disabled key E2E_KEY_DISABLED E2E_DELIVERY:key-disabled')
      await page.getByText(/sign-in is no longer valid/).waitFor()
      await page.screenshot({ path: `${artifacts}/key-disabled-sign-in.png` })
      await new Promise((resolve) => setTimeout(resolve, 8_000))
      const tries = agentLog(stack).filter(
        (entry) => entry.event === 'start' && entry.marker === 'E2E_DELIVERY:key-disabled',
      ).length

      console.log(`Disabled key: ${String(tries)} try on the agent`)
      if (tries !== 1) throw new Error(`A disabled key was tried ${String(tries)} times`)
    },
  },
  {
    // #4873: a usage limit that stopped automatic compaction failed the turn instead of holding it.
    name: 'a usage limit that stops automatic compaction holds the queue until usage resets',
    run: async (page, stack) => {
      const release = join(artifacts, 'release')

      rmSync(release, { force: true })
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Work until released E2E_WAIT_RELEASE E2E_DELIVERY:compact-ahead')
      await until('the agent to start the turn ahead', async () =>
        agentEvents(stack).includes('start E2E_DELIVERY:compact-ahead'),
      )
      await send(page, 'Compact first E2E_COMPACTION_LIMIT E2E_DELIVERY:compact-held')
      await page.getByText('Runs after the turn ahead').waitFor()
      writeFileSync(release, '')
      await until('the agent to be refused while compacting', async () =>
        agentEvents(stack).includes('start E2E_DELIVERY:compact-held'),
      )
      rmSync(release, { force: true })
      await page.getByText(/^Out of usage\. These run when usage resets/).waitFor()
      await send(page, 'Then this E2E_DELIVERY:compact-next')
      await new Promise((resolve) => setTimeout(resolve, 8_000))
      await page.screenshot({ path: `${artifacts}/usage-compaction-held.png` })
      if (agentEvents(stack).includes('start E2E_DELIVERY:compact-next'))
        throw new Error('The turn queued behind a usage limit ran before usage reset')
      const sessionId = await taskWith(stack, 'E2E_DELIVERY:compact-ahead')
      const { messages } = await client(stack)<{ messages: unknown[] }>(
        'GET',
        `/agent/conversations/${sessionId}?teamId=${stack.teamId}`,
      )

      if (/compact-held|turn-interrupted/.test(JSON.stringify(messages)))
        throw new Error('A turn the usage limit stopped while compacting was recorded as failed')
      if (await page.getByText('Request failed').isVisible())
        throw new Error('A turn the usage limit stopped while compacting shows as a failed request')
      const takeBack = page.getByRole('button', { name: 'Take back' })

      // From the back: taking the held message back first would let the next one start. Wait
      // for each to leave the strip, or the next click lands on it again and gets a 404.
      for (let left = await takeBack.count(); left > 0; left--) {
        await takeBack.last().click()
        await until('the message to leave the queue', async () => (await takeBack.count()) < left)
      }
    },
  },
]

// Scenarios about the threads a Task starts: the cards it shows for them and the model they start on.
import { agentEvents, agentLog, delegatedTurn } from './agent-log.ts'
import { listedConversations } from './channel-helpers.ts'
import { artifacts, until } from './processes.ts'
import { newTask, openModelChip, pickAgent, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

/** A thread card's line under its title (verb, agent, status), empty while the card is missing. */
async function cardLine(page: Page, verb: 'Started' | 'Messaged') {
  return await page
    .locator('span.flex', { has: page.getByText(verb, { exact: true }) })
    .last()
    .innerText({ timeout: 2_000 })
    .catch(() => '')
}

export const threadScenarios: Scenario[] = [
  {
    // #2950: a message to a moved thread showed the agent the thread had started on.
    name: 'a thread moved to another agent shows each message on the agent it ran on',
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Start and move a thread E2E_HOP E2E_DELIVERY:hop')
      await until('the moved thread to answer on its new agent', async () =>
        delegatedTurn(stack, 'E2E_DELIVERY:hop-again'),
      )
      await page.getByText('ACK E2E_DELIVERY:hop', { exact: true }).waitFor()
      // Each card names the agent its own message ran on, whichever the Task started on.
      const ran = (marker: string) =>
        delegatedTurn(stack, marker)?.agent === 'second' ? 'E2E second agent' : 'E2E fixture agent'
      const before = ran('E2E_DELIVERY:hop-child')
      const after = ran('E2E_DELIVERY:hop-again')
      const hopped = agentLog(stack).find((entry) => entry.event === 'hopped')?.detail

      if (before === after)
        throw new Error(`The thread did not move off ${before} (${hopped ?? ''})`)
      await until(
        'both thread cards to name an agent',
        async () =>
          (await cardLine(page, 'Started')).includes('E2E') &&
          (await cardLine(page, 'Messaged')).includes('E2E'),
      )

      // The thread reports neither of its two messages, so after each reminder the parent is told
      // (#7411). Both turns end before this scenario does, or the second lands on the next
      // scenario's restarted agent (#7737).
      const parent = agentLog(stack).find((entry) => entry.marker === 'E2E_DELIVERY:hop')?.sessionId

      await until(
        'the parent to hear about both unreported messages',
        async () =>
          agentLog(stack).filter(
            (entry) =>
              entry.sessionId === parent &&
              entry.marker === 'E2E_DELIVERY:missing' &&
              entry.event === 'finish',
          ).length === 2,
      )
      const started = await cardLine(page, 'Started')
      const messaged = await cardLine(page, 'Messaged')

      if (!started.includes(before) || !messaged.includes(after)) {
        throw new Error(
          `Expected ${before}, then ${after}: "${started}", "${messaged}" (${hopped ?? ''})`,
        )
      }
    },
  },
  {
    // #2577: a thread started with no model picked begins on its parent's. The parent here
    // is a top-level Task; a Bot takes the same create_thread path.
    name: "a thread started with no model picked starts on its parent's model",
    run: async (page, stack) => {
      // The parent picks an effort while its agent offers effort levels; the thread's session
      // then has none, as a model without effort levels does. The rest still carries over.
      const stopOffering = await stack.offerDefaultStandIn()
      const parent = () =>
        agentLog(stack).find((entry) => entry.marker === 'E2E_DELIVERY:inherit-parent')?.sessionId
      const took = (detail: string) =>
        agentLog(stack).some(
          (entry) =>
            entry.event === 'setting' && entry.sessionId === parent() && entry.detail === detail,
        )

      try {
        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
        await send(page, 'Before the pick E2E_DELIVERY:inherit-parent')
        await page.getByText('ACK E2E_DELIVERY:inherit-parent').waitFor()
        await openModelChip(page)
        await page.getByRole('menuitemcheckbox', { name: /fixture-small/ }).click()
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: /^Model settings: fixture-small/ }).waitFor()
        await openModelChip(page)
        await page.getByRole('slider').press('End')
        await page.waitForTimeout(500)

        // The latest Task may have left fast mode on.
        if (await page.getByRole('button', { name: 'Turn off fast mode' }).isVisible()) {
          await page.getByRole('button', { name: 'Turn off fast mode' }).click()
        }

        await page.getByRole('button', { name: 'Turn on fast mode' }).click()
        await page.keyboard.press('Escape')
        // Picked right after a reply, before the Desktop hears the runtime is idle, they wait
        // for the next reply; the message below must not overtake them.
        await until("the parent's session to take the picks", async () =>
          ['model=fixture-small', 'fast=on'].every(took),
        )
        await send(page, 'Start a thread E2E_INHERIT E2E_DELIVERY:inherit')
        await until('the thread with no pick to finish', async () =>
          delegatedTurn(stack, 'E2E_DELIVERY:inherit-child'),
        )
        const turn = delegatedTurn(stack, 'E2E_DELIVERY:inherit-child')
        const session = agentLog(stack).find(
          (entry) => entry.event === 'session' && entry.sessionId === turn?.sessionId,
        )

        if (session?.defaults?.model !== 'fixture-small' || session.defaults.fast !== 'on') {
          throw new Error(
            `The thread's session was not created on its parent's model and fast mode: ${JSON.stringify(session)}`,
          )
        }
        // The thread never reports, so after its reminder the parent is told (#7411). That turn
        // ends before anything is restarted under it, or the pick below waits for a reply.
        await until('the parent to hear the thread did not report', async () =>
          agentLog(stack).some(
            (entry) =>
              entry.sessionId === parent() &&
              entry.marker === 'E2E_DELIVERY:missing' &&
              entry.event === 'finish',
          ),
        )
        // Fast mode goes back off, as later scenarios expect.
        await openModelChip(page)
        await page.getByRole('button', { name: 'Turn off fast mode' }).click()
        await page.keyboard.press('Escape')
        // The same wait: the next scenario's message must not overtake this pick either (#4394).
        await until("the parent's session to turn fast mode off", async () => took('fast=off'))
      } finally {
        await stopOffering()
      }
    },
  },
  {
    // #3503: update_task on itself changes only the next turn; the reply making the pick keeps its model.
    name: 'a Task picks its own model with update_task, and its next turn runs on it',
    run: async (page, stack) => {
      const turn = (marker: string) =>
        agentLog(stack).find((entry) => entry.event === 'start' && entry.marker === marker)

      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
      await send(page, 'Pick your own model E2E_DELIVERY:self-start')
      await page.getByText('ACK E2E_DELIVERY:self-start').waitFor()
      const task = (await listedConversations(stack)).find((row) =>
        row.title?.includes('Pick your own model'),
      )
      // Pick whichever model the Task is not on.
      const before = turn('E2E_DELIVERY:self-start')?.model
      const pick = before === 'fixture-small' ? 'fixture' : 'fixture-small'
      const args = JSON.stringify({ label: 'Change model', taskId: task?.sessionId, model: pick })

      await send(page, `Switch E2E_CALL update_task ${args} E2E_DELIVERY:self-pick`)
      await until('the picking turn to finish', async () =>
        agentEvents(stack).includes('finish E2E_DELIVERY:self-pick'),
      )
      const log = agentLog(stack)
      const picking = turn('E2E_DELIVERY:self-pick')
      const called = log.find((entry) => entry.event === 'called' && entry.name === 'update_task')
      const during = log
        .slice(log.indexOf(picking!))
        .filter((entry) => entry.event === 'setting' && entry.sessionId === picking?.sessionId)

      if (!JSON.stringify(called?.result).includes('next_turn'))
        throw new Error(`update_task did not take the pick: ${JSON.stringify(called)}`)
      if (picking?.model !== before)
        throw new Error(
          `The picking reply did not run on ${String(before)}: ${JSON.stringify(picking)}`,
        )
      if (during.length > 0)
        throw new Error(`The reply making the pick changed model: ${JSON.stringify(during)}`)
      await send(page, 'And now? E2E_DELIVERY:self-next')
      await page.getByText('ACK E2E_DELIVERY:self-next').waitFor()
      const next = turn('E2E_DELIVERY:self-next')

      if (next?.model !== pick)
        throw new Error(`The next turn did not run on ${pick}: ${JSON.stringify(next)}`)
      await page.screenshot({ path: `${artifacts}/task-own-model.png` })
    },
  },
]

export const threadModeScenario: Scenario = {
  // #2577: a Task under another has no permission mode of its own. The parent here is a
  // plain Task in Full Access, not a Bot.
  name: "a Task's thread runs in the Task's permission mode, follows a change and cannot set its own",
  run: async (page, stack) => {
    const has = (event: string) => agentEvents(stack).includes(event)

    await newTask(page)
    await send(page, 'Start a thread E2E_THREAD E2E_DELIVERY:parent')
    await page.getByText('ACK E2E_DELIVERY:parent').waitFor()
    if (!has('thread-mode-refused E2E_DELIVERY:parent')) {
      throw new Error(`The thread was given a mode of its own: ${agentEvents(stack).join(', ')}`)
    }
    // Full Access above it: the thread's command is allowed without asking anyone.
    await until('the thread to run its command', async () =>
      has('permission-allow E2E_DELIVERY:thread'),
    )
    await page.getByRole('button', { name: 'Authorization mode' }).click()
    await page.getByRole('menuitem', { name: /^Auto Mode/ }).click()
    await send(page, 'Message the thread E2E_POKE E2E_DELIVERY:poke')
    await page.getByText('ACK E2E_DELIVERY:poke').waitFor()
    await until('the thread to ask for its command', async () =>
      has('permission-asked E2E_DELIVERY:thread-again'),
    )
    // Auto Mode above it now: the same command waits for a person instead.
    await page.waitForTimeout(5_000)
    if (has('permission-allow E2E_DELIVERY:thread-again')) {
      throw new Error('The thread kept Full Access after its parent moved to Auto Mode')
    }
    // A later agent host restart would fail a turn still waiting for a person.
    await page.getByText('E2E thread', { exact: true }).click()
    await page.getByRole('button', { name: /^Deny/ }).click()
    await until('the thread to finish', async () => has('finish E2E_DELIVERY:thread-again'))
    // #4602: finished, read and no longer open, the thread stays under its Task past the
    // session list's 10 s poll, and the Task's fold hides it and brings it back.
    await newTask(page)
    const tasks = page.getByRole('tabpanel', { name: 'Tasks' })
    const thread = tasks.locator('[data-sidebar-row]').filter({ hasText: 'E2E thread' }).first()
    const light = () =>
      page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })

    await page.waitForTimeout(12_000)
    if (!(await thread.isVisible())) throw new Error('The finished thread left the Tasks list')
    await light()
    await thread.scrollIntoViewIfNeeded()
    await tasks.screenshot({ path: `${artifacts}/task-finished-thread-light.png` })
    // Its siblings have no children, so the nearest fold control above it is its Task's.
    await thread
      .locator('xpath=preceding::*[@aria-label="Hide sub-tasks"][1]')
      .dispatchEvent('click')
    await thread.waitFor({ state: 'detached' })
    const show = tasks.locator('[aria-label="Show sub-tasks"]')

    await light()
    await show.first().scrollIntoViewIfNeeded()
    await tasks.screenshot({ path: `${artifacts}/task-finished-thread-folded-light.png` })

    if ((await show.count()) !== 1) throw new Error('Another Task in the list is folded too')
    await show.dispatchEvent('click')
    await thread.waitFor()
  },
}

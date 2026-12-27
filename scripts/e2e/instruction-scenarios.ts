// #4427: a turn's origin no longer decides what it may do; a live turn is what an Instruction
// write needs, whatever woke it.
import { agentLog } from './agent-log.ts'
import { artifacts, until } from './processes.ts'
import { createWebhook, deliver, taskWith } from './trigger-scenarios.ts'
import { newTask, openRow, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const authed = (stack: Stack) => ({
  authorization: `Bearer ${stack.token}`,
  'content-type': 'application/json',
})

/** What the fixture agent held for a turn: the rule a standing-instructions update in it names. */
const turnUpdate = (stack: Stack, marker: string) =>
  agentLog(stack).find((entry) => entry.event === 'start' && entry.marker === marker)?.update

/** Opens Settings > Instructions from the app's search, as a person does. */
async function openInstructions(page: Page) {
  await page
    .getByRole('button', { name: /^Search/ })
    .first()
    .click()
  await page.keyboard.type('Team settings')
  await page.getByRole('option', { name: 'Team settings' }).first().click()
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('Instructions')
  await page.keyboard.press('Enter')
  await page.getByText('Standing guidance every new Bot and task').waitFor()
}

const instructionSwitchScenario: Scenario = {
  name: 'turning the team Instructions off in Settings keeps them saved and stops the next turn getting them',
  run: async (page, stack) => {
    const base = `${stack.apiUrl}/teams/${stack.teamId}/instructions`
    const created = await fetch(base, {
      method: 'POST',
      headers: authed(stack),
      body: JSON.stringify({
        scope: 'team',
        title: 'Scope switch rule',
        content: 'Answer by the rule E2E_RULE:gamma.',
      }),
    })

    if (created.status !== 201) throw new Error(`The rule was not saved: ${created.status}`)
    const { id } = (await created.json()) as { id: string }
    const listing = async () =>
      (await (await fetch(base, { headers: authed(stack) })).json()) as {
        team: { id: string }[]
        off: { team: boolean }
      }
    const turn = async (marker: string) => {
      await send(page, `Which rule do you follow? E2E_DELIVERY:${marker}`)
      await until(`the turn ${marker} to finish`, async () =>
        agentLog(stack).some(
          (entry) => entry.event === 'finish' && entry.marker === `E2E_DELIVERY:${marker}`,
        ),
      )
    }

    try {
      await newTask(page)
      await turn('scope-a')
      const started = agentLog(stack).find(
        (entry) => entry.event === 'start' && entry.marker === 'E2E_DELIVERY:scope-a',
      )
      const opened = agentLog(stack).find(
        (entry) => entry.sessionId === started?.sessionId && entry.event === 'session',
      )

      if (opened?.rule !== 'gamma')
        throw new Error(`A new Task opened with ${String(opened?.rule)}, not the team rule`)

      // Off in Settings, as an administrator.
      await openInstructions(page)
      await page.getByRole('switch', { name: 'Turn off team Instructions' }).click()
      await page.getByRole('switch', { name: 'Turn on team Instructions' }).waitFor()
      await page.screenshot({ path: `${artifacts}/instructions-team-off.png` })
      const off = await listing()

      if (!off.off.team || !off.team.some((row) => row.id === id))
        throw new Error(`The listing after turning off: ${JSON.stringify(off)}`)
      // Away and back: the backend, not the page, says it is still off.
      await page.getByRole('button', { name: 'Back to app' }).click()
      await openInstructions(page)
      await page.getByRole('switch', { name: 'Turn on team Instructions' }).waitFor()
      await page.getByRole('button', { name: 'Back to app' }).click()

      await openRow(page, 'E2E_DELIVERY:scope-a')
      await turn('scope-b')
      if (turnUpdate(stack, 'E2E_DELIVERY:scope-b') !== 'none')
        throw new Error(
          `The turn after turning off carried ${String(turnUpdate(stack, 'E2E_DELIVERY:scope-b'))}`,
        )

      // On again: the next turn gets the rule back.
      await openInstructions(page)
      await page.getByRole('switch', { name: 'Turn on team Instructions' }).click()
      await page.getByRole('switch', { name: 'Turn off team Instructions' }).waitFor()
      await page.screenshot({ path: `${artifacts}/instructions-team-on.png` })
      await page.getByRole('button', { name: 'Back to app' }).click()
      await openRow(page, 'E2E_DELIVERY:scope-a')
      await turn('scope-c')
      if (turnUpdate(stack, 'E2E_DELIVERY:scope-c') !== 'gamma')
        throw new Error(
          `The turn after turning on carried ${String(turnUpdate(stack, 'E2E_DELIVERY:scope-c'))}`,
        )
    } finally {
      await fetch(`${base}/scopes/team`, {
        method: 'PUT',
        headers: authed(stack),
        body: JSON.stringify({ enabled: true }),
      })
      await fetch(`${base}/${id}`, { method: 'DELETE', headers: authed(stack) })
    }
  },
}

export const instructionScenarios: Scenario[] = [
  {
    name: 'a webhook-woken turn writes an Instruction, and the same write after the turn is refused',
    // The write after the turn is meant to be refused.
    expected: /"status":403,"error_code":"instructions_active_turn_required"/u,
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Home of the instruction E2E_DELIVERY:instruction-home')
      await page.getByText('ACK E2E_DELIVERY:instruction-home').waitFor()
      const sessionId = await taskWith(stack, 'E2E_DELIVERY:instruction-home')
      const hook = await createWebhook(stack, sessionId, 'Instruction alerts')
      const alert = await deliver(stack, hook, {
        state: 'firing',
        hold: 'E2E_INSTRUCTION',
        id: 'instruction-alert',
      })

      if (alert.status !== 200 || !alert.body.ok)
        throw new Error(`The alert was not accepted: ${JSON.stringify(alert)}`)
      const writes = () =>
        agentLog(stack).filter(
          (entry) => entry.event === 'instruction' && entry.sessionId && entry.name,
        )

      await until('the write after the turn', async () =>
        writes().some((entry) => entry.name === 'idle') ? true : undefined,
      )
      const [live, idle] = ['live', 'idle'].map(
        (name) =>
          writes().find((entry) => entry.name === name)?.result as {
            status: number
            id?: string
            code?: string
          },
      )

      console.log(`Instruction writes: ${JSON.stringify({ live, idle })}`)
      if (live?.status !== 201 || !live.id)
        throw new Error(`The webhook-woken turn could not write: ${JSON.stringify(live)}`)
      if (idle?.status !== 403 || idle.code !== 'instructions_active_turn_required')
        throw new Error(`The write after the turn was not refused: ${JSON.stringify(idle)}`)
      // Later scenarios' prompts would carry it.
      await fetch(`${stack.apiUrl}/teams/${stack.teamId}/instructions/${live.id}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${stack.token}` },
      })
    },
  },
  instructionSwitchScenario,
]

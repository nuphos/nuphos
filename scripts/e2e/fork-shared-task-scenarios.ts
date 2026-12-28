// Forking a teammate's Task: the fork is yours, so it runs on your agent and not on theirs.
import { joinTeam } from './dashboard-scenarios.ts'
import { listed, rest, rowOf } from './leave-helpers.ts'
import { artifacts, until } from './processes.ts'
import { invite, laptopOnline, myId, onLaptop, sharedTask } from './shared-task-helpers.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const TASK = 'E2E shared Task to fork'
const LAPTOP = 'e2e-fork-task-laptop'
const RUNTIMES = /\/agent-runtimes(\?|$)/

async function forkOpenTask(page: Page) {
  await page.getByRole('tab', { name: 'Tasks' }).click()
  await rowOf(page, TASK).click({ timeout: 30_000 })
  await page.getByRole('button', { name: 'More actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Fork task' }).click()
}

export const forkSharedTaskScenarios: Scenario[] = [
  {
    name: "a fork of a teammate's Task runs on your own agent, and is not made without one",
    run: async (page, stack) => {
      const owner = await joinTeam(stack, 'fork-task-owner')
      const me = await myId(stack)
      const goOffline = await laptopOnline(stack, owner.token, LAPTOP)
      const mine = () => listed(stack, stack.token, 'mine')

      try {
        const sessionId = await sharedTask(stack, owner.token, TASK)

        onLaptop(stack, sessionId, owner.id, LAPTOP)
        await invite(stack, owner.token, sessionId, me)
        const before = await mine()

        // Someone with no computer or agent of their own.
        await page.route(RUNTIMES, (route) => route.fulfill({ json: { runtimes: [] } }))
        await page.reload()
        await forkOpenTask(page)
        await page.getByText('Could not fork', { exact: true }).waitFor()
        await page
          .getByText('Connect a runtime in Settings → Computers to get started.')
          .first()
          .waitFor()
        await page.screenshot({ path: `${artifacts}/fork-shared-task-no-agent.png` })
        if ((await mine()).length !== before.length)
          throw new Error('A fork was made with no agent to run it')

        await page.unroute(RUNTIMES)
        await page.reload()
        await forkOpenTask(page)
        let fork: string | undefined

        await until('the fork to be stored', async () => {
          fork = (await mine()).find((id) => !before.includes(id))

          return fork !== undefined
        })
        await page.screenshot({ path: `${artifacts}/fork-shared-task.png` })
        const stored = await rest(stack, stack.token)<{ runtimeId?: string }>(
          'GET',
          `/agent/conversations/${fork}?teamId=${stack.teamId}`,
        )

        if (!stored.runtimeId?.startsWith(`local_${me}_`))
          throw new Error(`The fork is not on my own agent: ${String(stored.runtimeId)}`)
      } finally {
        await page.unroute(RUNTIMES)
        goOffline()
      }
    },
  },
]

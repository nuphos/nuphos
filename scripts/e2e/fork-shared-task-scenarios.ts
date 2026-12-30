// Forking a teammate's Task: the fork is yours, so it runs on your agent and not on theirs,
// in the mode your own new Tasks start in.
import { joinTeam } from './dashboard-scenarios.ts'
import { listed, rest, rowOf } from './leave-helpers.ts'
import { artifacts, until } from './processes.ts'
import {
  inDatabase,
  invite,
  laptopOnline,
  myId,
  onLaptop,
  sharedTask,
} from './shared-task-helpers.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const TASK = 'E2E shared Task to fork'
const LAPTOP = 'e2e-fork-task-laptop'
const ELSEWHERE = 'e2e-fork-another-team'

// Leaves the person with no computer in this team, or gives theirs back. The app lists runtimes
// from its main process, past any page route, so the backend must list none: a computer of
// another team is not theirs to run on here.
function computersElsewhere(stack: Stack, userId: string, elsewhere: boolean) {
  inDatabase(
    stack.mongoUri,
    elsewhere
      ? `await db.collection('agent_devices').updateMany(
          { userId: process.argv[2], box: { $exists: false } },
          { $set: { box: { provider: 'k8s', teamId: process.argv[3], createdBy: process.argv[2] } } })`
      : `await db.collection('agent_devices').updateMany(
          { userId: process.argv[2], 'box.teamId': process.argv[3] },
          { $unset: { box: '' } })`,
    userId,
    ELSEWHERE,
  )
}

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
        computersElsewhere(stack, me, true)
        await page.reload()
        await forkOpenTask(page)
        // A toast is on the page twice: here, and in a hidden copy for screen readers.
        const toasts = page.getByRole('region', { name: 'Notifications' })

        await toasts.getByText('Could not fork', { exact: true }).waitFor()
        await toasts
          .getByText('Connect a runtime in Settings → Computers to get started.')
          .waitFor()
        await page.screenshot({ path: `${artifacts}/fork-shared-task-no-agent.png` })
        if ((await mine()).length !== before.length)
          throw new Error('A fork was made with no agent to run it')

        computersElsewhere(stack, me, false)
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
        await until('the fork to start in Full Access, as my own new Tasks do', async () => {
          const mode = await rest(stack, stack.token)<{ bypass: boolean }>(
            'GET',
            `/agent/auto-mode/bypass?sessionId=${fork}`,
          )

          return mode.bypass
        })
      } finally {
        computersElsewhere(stack, me, false)
        goOffline()
      }
    },
  },
]

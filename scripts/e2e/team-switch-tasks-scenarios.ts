// #4505: the sidebar's Tasks tab after a switch of workspace, in the app against the real backend.
import { agentEvents } from './agent-log.ts'
import { api, memberId } from './members.ts'
import { artifacts, until } from './processes.ts'
import { currentTeam, openTeamList } from './team-menu.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const team = currentTeam

/** Switches back to E2E, whose Tasks tab reopens its last Task, which must keep the app in E2E. */
async function backToTasks(page: Page, shot: string) {
  await openTeamList(page)
  await page.getByRole('menuitem', { name: /^\S*\s*E2E$/ }).click()
  await until('the app to show E2E', async () => !(await team(page)).includes('Other team'))
  await page.getByRole('tab', { name: 'Tasks' }).click()
  // The switch back came about 100 ms after the click.
  await page.waitForTimeout(2000)
  await page.screenshot({ path: `${artifacts}/${shot}.png` })
  if ((await team(page)).includes('Other team'))
    throw new Error('The Tasks tab took the app back to "Other team E2E"')
}

export const teamSwitchTasksScenarios: Scenario[] = [
  {
    // Someone else's team, joined here, whose page the last Task in E2E opens.
    name: "a link in a Task opens another team's page",
    expected: /"path":"\/agent\/conversations\/[\w-]+","status":404/,
    run: async (page, stack) => {
      const anonymous = api(stack, '')
      const email = `e2e-other-team-${String(Date.now())}@example.com`

      await anonymous('POST', '/auth/email/request-code', { email })
      await until('the sign-in code to be logged', async () => stack.signInCode(email))
      const signedIn = await anonymous('POST', '/auth/email/verify-code', {
        email,
        code: stack.signInCode(email),
      })
      const admin = api(stack, String(signedIn.body.token))
      const made = await admin('POST', '/teams', { name: 'Other team E2E' })
      const teamId = String((made.body as { team?: { id: string } }).team?.id)
      const invited = await admin('POST', `/teams/${teamId}/invitations`, {
        inviteeEmail: stack.email,
      })

      await api(stack, stack.token)(
        'POST',
        `/invitations/${String(invited.body.invitation?.id)}/accept`,
      )
      // Throws unless the invitation took.
      await memberId(stack, String(signedIn.body.token), teamId, stack.email)
      await newTask(page)
      await send(
        page,
        `Open https://nuphos.ai/teams/${teamId}/architecture E2E_DELIVERY:other-team`,
      )
      await until('the agent to read the link', async () =>
        agentEvents(stack).includes('finish E2E_DELIVERY:other-team'),
      )
      await page
        .getByRole('link', { name: /\/architecture$/ })
        .first()
        .click()
      // The app learned its teams before joining this one, as a member's would.
      await page.getByRole('button', { name: 'Reload teams' }).click()
      await until('the app to show Other team E2E', async () =>
        (await team(page)).includes('Other team'),
      )
    },
  },
  {
    name: 'the Tasks tab stays in the workspace switched back to',
    expected: /"path":"\/agent\/conversations\/[\w-]+","status":404/,
    run: async (page) => backToTasks(page, 'tasks-tab-after-switch'),
  },
  {
    // #4558: a link that opens the app in another team, as a web page's does, from that Task.
    name: 'a link into another team leaves the open Task to its own team',
    expected: /"path":"\/agent\/conversations\/[\w-]+","status":404/,
    run: async (page, stack, desktop) => {
      if (!desktop) throw new Error('This scenario opens a link in the app chain.ts started')
      const { body } = await api(stack, stack.token)('GET', '/teams')
      const { teams } = body as unknown as { teams: { id: string; name: string }[] }
      const other = teams.find((candidate) => candidate.name === 'Other team E2E')

      await desktop.openDeepLink(`nuphos://open?path=/teams/${String(other?.id)}`)
      await until('the app to show Other team E2E', async () =>
        (await team(page)).includes('Other team'),
      )
      await backToTasks(page, 'tasks-tab-after-team-link')
    },
  },
]

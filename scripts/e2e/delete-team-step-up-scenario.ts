// #5817: Desktop asks for a step-up code from inside the Delete team confirm, which stays open
// until the delete settles. The prompt opened under that dialog, out of reach, and the app froze.
import { backendLog } from './backend-log.ts'
import { must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { REFUSALS, signIn, signedInAgo, turnOnMfa } from './step-up-scenarios.ts'
import { avatarMenu, currentTeam } from './team-menu.ts'

import type { Scenario } from './ui.ts'

// The app's follow of the deleted team's changes, refused once when it asks again.
const FOLLOW_REFUSED = /"path":"\/teams\/[0-9a-f]{24}\/agent-changes","status":403/

export const deleteTeamStepUpScenario: Scenario = {
  name: 'Desktop asks for a code over the Delete team confirm, and the team is deleted after it',
  expected: new RegExp(`${REFUSALS.source}|${FOLLOW_REFUSED.source}`),
  run: async (page, stack, desktop) => {
    if (!desktop) throw new Error('This scenario switches teams in the app chain.ts started')
    const as = await signIn(stack, stack.email)
    const created = await as('POST', '/teams', { name: 'E2E delete me' })
    const teamId = (created.body as { team: { id: string } }).team.id
    const reload = page.getByRole('button', { name: 'Reload teams' })

    await desktop.openDeepLink(`nuphos://open?path=/teams/${teamId}`)
    // The app has not listed the new team yet: it says so and offers to reload.
    await avatarMenu(page).or(reload).first().waitFor()
    if (await reload.isVisible()) await reload.click()
    await until('the app to show the new team', async () =>
      /E2E delete me$/.test(await currentTeam(page)),
    )
    const authenticator = await turnOnMfa(as)

    signedInAgo(stack.mongoUri, stack.email, 11)
    await page
      .getByRole('button', { name: /^Search/ })
      .first()
      .click()
    await page.getByRole('combobox', { name: 'Search Bots and tasks' }).fill('Team settings')
    await page.getByRole('option', { name: 'Team settings' }).first().click()
    const remove = page.getByRole('button', { name: 'Delete', exact: true })

    await remove.scrollIntoViewIfNeeded()
    await remove.click()
    const confirm = page.getByRole('alertdialog', { name: 'Delete team' })

    await confirm.getByRole('button', { name: 'Delete team' }).click()
    const prompt = page.getByRole('dialog', { name: 'Confirm it’s you' })

    await prompt.waitFor()
    must(await confirm.isVisible(), 'the confirm dialog to stay open under the prompt')
    await page.waitForTimeout(500)
    await page.screenshot({ path: `${artifacts}/step-up-over-delete-team.png` })
    // What a click at the middle of the code field lands on: the field, not the confirm's backdrop.
    const field = prompt.locator('input[placeholder="000000"]')
    const hit = await field.evaluate((el) => {
      const box = el.getBoundingClientRect()
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)

      return at === el ? 'the field' : (at?.outerHTML.slice(0, 120) ?? 'nothing')
    })

    must(hit === 'the field', `the code field to take the click, got ${hit}`)
    // A click checks the field is the topmost element there; the sixth digit submits the code.
    await field.click()
    await field.fill(await authenticator.code())
    await prompt.waitFor({ state: 'detached' })
    await confirm.waitFor({ state: 'detached' })
    await until('the team to be deleted', async () => {
      const teams = (await as('GET', '/teams')).body as { teams: { id: string }[] }

      return !teams.teams.some((team) => team.id === teamId)
    })
    await page.screenshot({ path: `${artifacts}/step-up-delete-team-done.png` })
    // The backend ends the team's change stream, and the app stops following it once refused,
    // rather than asking again into the scenarios after this one.
    await until('the app to stop following the deleted team', async () =>
      backendLog().some((line) => line.includes(`/teams/${teamId}/agent-changes","status":403`)),
    )

    const off = await as('POST', '/auth/mfa/disable', { code: await authenticator.code() })

    must(off.status === 204, `two-factor authentication off, got ${off.text}`)
    // Back in E2E, where the scenarios after this one expect the app.
    await desktop.openDeepLink(`nuphos://open?path=/teams/${stack.teamId}`)
    await page
      .getByRole('button', { name: /^\S*\s*E2E$/ })
      .first()
      .waitFor()
  },
}

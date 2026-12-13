// #6839: the members screens say what each role can and can't do, from one capability table.
import { client, must } from './binding-access-scenarios.ts'
import { joinTeam } from './dashboard-scenarios.ts'
import { artifacts } from './processes.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const CREDENTIALS = 'Use the team’s cloud, Kubernetes and Git credentials'
const MEMBERS = 'Invite people, change roles and remove members'
const EDITOR = 'Edits the team’s shared work and uses its credentials'
const VIEWER = 'Sees the team’s work, chats with Bots and runs read-only database queries'
const QUERIES = 'Run read-only queries on the team’s databases'

/** Team settings › Members, through ⌘K. */
async function openMembers(page: Page) {
  await page
    .getByRole('button', { name: /^Search/ })
    .first()
    .click()
  await page.getByRole('combobox', { name: 'Search Bots and tasks' }).fill('Team settings')
  await page.getByRole('option', { name: 'Team settings' }).first().click()
  await page.getByRole('searchbox', { name: 'Search settings' }).fill('Members')
  await page.keyboard.press('Enter')
  await page.getByText('Invite teammates and review team access', { exact: true }).waitFor()
}

export const teamRoleScenarios: Scenario[] = [
  {
    name: 'the members screens say what each role can and can’t do, and a role change says it again',
    run: async (page, stack) => {
      const owner = client(stack.apiUrl, stack.token)
      const teammate = await joinTeam(stack, 'roles')

      try {
        const editor = await owner('PATCH', `/teams/${stack.teamId}/members/${teammate.id}`, {
          role: 'EDITOR',
        })

        must(editor.status === 200, `the teammate to become Editor, got ${String(editor.status)}`)
        await openMembers(page)

        // The Invite window lists what the chosen role can and can't do.
        await page.getByRole('button', { name: 'Invite', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Invite member' })
        const cant = dialog.getByText('Can’t', { exact: true })
        const item = (text: string) => dialog.getByRole('listitem').filter({ hasText: text })

        // At the usual window size the dialog scrolls once the list is in; one shot shows that,
        // the rest use a taller window so each role's whole list is on screen.
        await dialog.getByRole('radio', { name: /^Viewer/ }).check()
        await shootBothThemes(page, 'invite-viewer-scrolled')
        const size = page.viewportSize()

        if (size) await page.setViewportSize({ width: size.width, height: 1400 })
        try {
          for (const [role, cantShown] of [
            ['Viewer', true],
            ['Editor', true],
            ['Administrator', false],
          ] as const) {
            await dialog.getByRole('radio', { name: new RegExp(`^${role}`) }).check()
            await dialog.getByText('Can', { exact: true }).waitFor()
            if ((await cant.count()) !== (cantShown ? 1 : 0))
              throw new Error(`${role}: the Can’t list is ${cantShown ? 'missing' : 'shown'}`)
            if ((await dialog.getByRole('listitem').count()) < 13)
              throw new Error(`${role}: the lists leave out part of the capability table`)
            await shootBothThemes(page, `invite-${role.toLowerCase()}`)
          }
        } finally {
          if (size) await page.setViewportSize(size)
        }
        // Where Viewer and Editor part, and where Editor and Administrator part. A Viewer can
        // query the team's databases but not use its cloud, Kubernetes or Git credentials.
        await dialog.getByRole('radio', { name: /^Viewer/ }).check()
        await item(QUERIES).locator('.text-status-success').waitFor()
        await item(CREDENTIALS).locator('.text-tertiary').first().waitFor()
        await dialog.getByRole('radio', { name: /^Editor/ }).check()
        await item(CREDENTIALS).locator('.text-status-success').waitFor()
        await item(MEMBERS).locator('.text-tertiary').first().waitFor()
        await dialog.getByRole('button', { name: 'Cancel' }).click()

        // The teammate's role badge says what an Editor does.
        const row = page.getByRole('row').filter({ hasText: teammate.email })

        await row.getByText('Editor', { exact: true }).hover()
        await page.getByText(EDITOR).first().waitFor()
        await shootBothThemes(page, 'tooltip-editor')

        // Making them a Viewer asks first, and says what a Viewer can't do.
        await row.click({ button: 'right' })
        await page.getByRole('menuitem', { name: 'Make Viewer' }).click()
        const confirm = page.getByRole('alertdialog')

        await confirm
          .getByText(
            /to Viewer\? Sees the team’s work, chats with Bots and runs read-only database queries/,
          )
          .waitFor()
        await shootBothThemes(page, 'change-to-viewer')
        await confirm.getByRole('button', { name: 'Confirm' }).click()
        await row.getByText('Viewer', { exact: true }).waitFor()
        const members = await owner('GET', `/teams/${stack.teamId}/members`)
        const role = (members.body as { members?: { id: string; role: string }[] }).members?.find(
          (member) => member.id === teammate.id,
        )?.role

        must(role === 'VIEWER', `the server to have the teammate as Viewer, got ${String(role)}`)
        await row.getByText('Viewer', { exact: true }).hover()
        await page.getByText(VIEWER).first().waitFor()
        await shootBothThemes(page, 'tooltip-viewer')
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        await owner('DELETE', `/teams/${stack.teamId}/members/${teammate.id}`)
      }
    },
  },
]

/** For review: the screen in light and then dark, with animations off. */
async function shootBothThemes(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.screenshot({
      path: `${artifacts}/team-role-${name}-${colorScheme}.png`,
      animations: 'disabled',
    })
  }
  await page.emulateMedia({ colorScheme: null })
}

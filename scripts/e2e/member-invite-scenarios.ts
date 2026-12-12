// A group chat's member, not its owner, brings a teammate in; removing people stays the owner's.
import { joinTeam } from './dashboard-scenarios.ts'
import { rest, rowOf } from './leave-helpers.ts'
import { artifacts, until } from './processes.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const GROUP = 'E2E group chat a member invites into'

export const memberInviteScenarios: Scenario[] = [
  {
    name: "a member of a teammate's group chat invites another teammate, and the owner alone removes",
    // The member's refused removal is the point of the last step.
    expected: /"method":"DELETE".*\/participants\//,
    run: async (page, stack) => {
      const owner = await joinTeam(stack, 'chat-owner')
      const newcomer = await joinTeam(stack, 'chat-newcomer')
      const as = rest(stack, owner.token)
      const me = await rest(stack, stack.token)<{ id?: string; user?: { id: string } }>(
        'GET',
        '/auth/me',
      )
      const myId = me.user?.id ?? me.id ?? ''
      const chat = await as<{ sessionId: string }>('POST', '/agent/channels', {
        teamId: stack.teamId,
        title: GROUP,
        group: true,
      })
      const people = async () =>
        (
          await as<{ participants: { id: string }[] }>(
            'GET',
            `/agent/conversations/${chat.sessionId}/participants?teamId=${stack.teamId}`,
          )
        ).participants.map((person) => person.id)

      await as('POST', `/agent/conversations/${chat.sessionId}/participants`, {
        teamId: stack.teamId,
        userIds: [myId],
      })
      await page.reload()
      await page.getByRole('tab', { name: 'Bots' }).click()
      await rowOf(page, GROUP).click()
      await page.locator('button[title="Share with a teammate"]').first().click()
      const search = page.getByLabel('Search teammates')

      await search.waitFor()
      if ((await page.getByText('Only the owner can change who has access.').count()) > 0)
        throw new Error('A member of a group chat was told only the owner invites')
      await search.fill(newcomer.email)
      await page.locator('.t-share-in button[aria-pressed]').first().click()
      await shootBothThemes(page, 'picked')
      await page.getByRole('button', { name: 'Add 1 person' }).click()
      await until('the invited teammate to be in the chat', async () =>
        (await people()).includes(newcomer.id),
      )
      await shootBothThemes(page, 'added')
      // A member's own Bots and invites only: another person's removal is the owner's.
      const ownerRemoval = await rest(stack, stack.token)(
        'DELETE',
        `/agent/conversations/${chat.sessionId}/participants/${newcomer.id}?teamId=${stack.teamId}`,
      ).then(
        () => 'allowed',
        (error: unknown) => (error instanceof Error ? error.message : ''),
      )

      if (!ownerRemoval.includes('answered 40'))
        throw new Error(`A member removed: ${ownerRemoval}`)
    },
  },
]

async function shootBothThemes(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.screenshot({ path: `${artifacts}/member-invite-${name}-${colorScheme}.png` })
  }
  await page.emulateMedia({ colorScheme: null })
}

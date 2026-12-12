// Scenarios about a conversation whose computer is offline, almost out of disk, or out of date.
import { join } from 'node:path'

import { joinTeam } from './dashboard-scenarios.ts'
import { diskScenarios } from './disk-scenarios.ts'
import { LAPTOP, RESTORE_FAILED, laptopOnline } from './laptop-fixture.ts'
import { OUTDATED_LINE, backOnFixture } from './outdated-turn-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Scenario } from './ui.ts'

const MATE_LAPTOP = 'E2E teammate laptop'

export const offlineScenarios: Scenario[] = [
  {
    // #3167: the banner said the computer was offline and offered only Retry.
    name: 'a conversation whose computer went offline offers another runtime, and moving sends again',
    run: async (page, stack) => {
      const goOffline = await laptopOnline(stack)

      await newTask(page)
      await send(page, 'Before the laptop E2E_DELIVERY:before-offline')
      await page.getByText('ACK E2E_DELIVERY:before-offline').waitFor()
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      await pickInRow(page, LAPTOP, /Claude Code/)
      await page
        .getByText(`moved this task from Claude Code in E2E fixture agent to`)
        .filter({ visible: true })
        .waitFor()
      goOffline()
      const banner = page.getByRole('status').filter({ hasText: `${LAPTOP} is offline.` })

      await banner.waitFor()
      await page.screenshot({ path: join(artifacts, 'offline-banner.png') })
      await banner.getByRole('button', { name: 'Switch runtime' }).click()
      await pickInRow(page, 'E2E fixture agent', /^Claude Code/)
      await until('the banner to leave', async () => (await banner.count()) === 0)
      await send(page, 'After the laptop E2E_DELIVERY:after-offline')
      await page.getByText('ACK E2E_DELIVERY:after-offline').waitFor()
    },
  },
  ...diskScenarios,
  {
    // #3182: a computer on a Nuphos too old to run a conversation failed without saying why.
    // #4672: an outdated Desktop is older than 0.133.2, whose restart can leave the update
    // uninstalled, so the banner says to quit it by hand and offers no Update.
    name: 'a conversation on a computer whose Nuphos is out of date says so, and how to update it',
    // The turn there fails on purpose.
    expected: new RegExp(RESTORE_FAILED),
    run: async (page, stack) => {
      const goOffline = await laptopOnline(stack, {
        // #5081: 0.127.0 to 0.133.1 start an update while idle but hang on the quit that
        // installs it, so they are out of date too.
        client: 'nuphos-desktop/0.132.0',
        app: { version: '0.132.0', update: { version: '0.137.0', ready: true } },
        restoreFails: true,
      })

      try {
        await newTask(page)
        await send(page, 'On the fixture E2E_DELIVERY:before-outdated')
        await page.getByText('ACK E2E_DELIVERY:before-outdated').waitFor()
        await page.getByRole('button', { name: /^Runtime:/ }).click()
        await pickInRow(page, LAPTOP, /Claude Code/)
        await page
          .getByText(`moved this task from Claude Code in E2E fixture agent to`)
          .filter({ visible: true })
          .waitFor()
        const banner = page
          .getByRole('status')
          .filter({ hasText: `Nuphos on ${LAPTOP} is out of date. Bots and tasks on it may fail.` })

        await banner.waitFor()
        await page.screenshot({ path: join(artifacts, 'outdated-banner.png') })
        // #3562: a turn that fails there says why, also where no banner shows (Slack, channels).
        await send(page, 'On the old laptop')
        await page.getByText(OUTDATED_LINE).waitFor()
        await page.screenshot({ path: join(artifacts, 'outdated-turn-error.png') })
        await banner
          .getByText('Quit Nuphos fully on it (⌘Q on a Mac) and reopen it.', { exact: false })
          .waitFor()
        if (await banner.getByRole('button', { name: 'Update' }).count())
          throw new Error('The banner offered an Update that restarts a Desktop older than 0.133.2')
        await backOnFixture(page, 'after-outdated')
        await openComputers(page)
        await page.getByText('Nuphos on this computer is out of date').waitFor()
        await page
          .getByText('Quit Nuphos fully on it (⌘Q on a Mac) and reopen it.', { exact: false })
          .first()
          .waitFor()
        await page.screenshot({ path: join(artifacts, 'outdated-computer-card.png') })
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        goOffline()
      }
    },
  },
  {
    // #3446: someone who can only use the computer cannot free space on it, so they get no
    // banner; the runtime picker's disk meter says who can.
    name: "a teammate's computer whose disk is almost full says who can free space, without a banner",
    run: async (page, stack) => {
      const teammate = await joinTeam(stack, 'disk-owner')
      const me = (await (
        await fetch(`${stack.apiUrl}/auth/me`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })
      ).json()) as { id: string }
      const owner = { token: teammate.token, deviceId: 'e2e-teammate-laptop', label: MATE_LAPTOP }
      const goOffline = await laptopOnline(stack, { diskPercent: 93, owner })
      // Who may use the teammate's computer: just this person, then no one again, so it does
      // not linger in this person's runtime picker for the scenarios after this one.
      const share = (userIds: string[]) =>
        fetch(`${stack.apiUrl}/agent/devices/${owner.deviceId}/share?teamId=${stack.teamId}`, {
          method: 'PUT',
          headers: {
            authorization: `Bearer ${teammate.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            level: userIds.length > 0 ? 'full' : 'off',
            everyone: false,
            userIds,
            managerIds: [],
          }),
        })

      try {
        const shared = await share([me.id])

        if (!shared.ok) throw new Error(`Sharing the teammate's laptop answered ${shared.status}`)
        await newTask(page)
        await send(page, 'On the fixture E2E_DELIVERY:before-shared-disk')
        await page.getByText('ACK E2E_DELIVERY:before-shared-disk').waitFor()
        await page.getByRole('button', { name: /^Runtime:/ }).click()
        const disk = page.getByRole('menu').getByRole('meter', { name: 'DISK usage' })
        // The teammate joined after this app loaded its members, so it may name them, or fall
        // back to "the computer's owner" as the picker's "Shared by a teammate" line does.
        const whoCanFree = new RegExp(
          `^${MATE_LAPTOP}’s disk is almost full \\(93%\\)\\. Ask (?:${teammate.email.replace(/[.+]/g, '\\$&')}|the computer’s owner) to free space\\.$`,
          'u',
        )

        await until('the disk meter to say who can free space', async () => {
          const seen = await Promise.all(
            (await disk.all()).map(
              async (meter) => (await meter.getAttribute('title')) ?? '(no title)',
            ),
          )

          if (!seen.some((title) => whoCanFree.test(title)))
            throw new Error(`The disk meters' titles were ${JSON.stringify(seen)}`)

          return true
        })
        await page.screenshot({ path: join(artifacts, 'disk-shared-meter.png') })
        await pickInRow(page, MATE_LAPTOP, /Claude Code/)
        // A teammate's computer asks first: its owner can see the work.
        await page.getByRole('button', { name: 'Move', exact: true }).click()
        await page
          .getByText(`moved this task from Claude Code in E2E fixture agent to`)
          .filter({ visible: true })
          .waitFor()
        // The device list is read once the runtime is picked; give it time to say anything.
        await page.waitForTimeout(3_000)
        const banners = await page
          .getByRole('status')
          .filter({ hasText: `${MATE_LAPTOP}’s disk is almost full` })
          .count()

        if (banners > 0) throw new Error('Someone who cannot free space was shown the disk banner')
        await page.screenshot({ path: join(artifacts, 'disk-shared-no-banner.png') })
      } finally {
        await share([]).catch(() => null)
        goOffline()
      }
    },
  },
]

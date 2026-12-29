// A group chat with a teammate's Bot, set up by that teammate through the API and read in the app.
import { joinTeam } from './dashboard-scenarios.ts'
import { details } from './bot-details-narrow.ts'
import { artifacts } from './processes.ts'
import { startMemberComputer } from './second-computer.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const COMPUTER = 'Quarterly release build computer of the Acme team'

async function setTheme(page: Page, theme: string) {
  await page.evaluate((next) => {
    document.documentElement.classList.remove('dark', 'light')
    document.documentElement.classList.add(next)
  }, theme)
  await page.waitForTimeout(300)
}

const runtimeRow = (page: Page) =>
  details(page).locator(`div[title="Runtime"]`, { hasText: COMPUTER })

/** The read-only Runtime row of a teammate's Bot: the whole label, and the value inside the row. */
async function runtimeRowFits(page: Page) {
  const size = await runtimeRow(page).evaluate((element) => {
    const label = element.querySelector('span.truncate')!

    return {
      width: label.clientWidth,
      full: label.scrollWidth,
      past: element.lastElementChild!.getBoundingClientRect().right,
      edge: element.getBoundingClientRect().right,
    }
  })

  if (size.width === 0 || size.full > size.width || size.past > size.edge + 1)
    throw new Error(`The Runtime row is squeezed: ${JSON.stringify(size)}`)
}

export const teammateBotScenarios: Scenario[] = [
  {
    // #3243: a teammate's Bot posted with its runtime mark, as the viewer's lists never held its face.
    name: "a teammate's Bot posts in a group chat with its own face",
    run: async (page, stack) => {
      const teammate = await joinTeam(stack, 'teammate')
      const third = await joinTeam(stack, 'third')

      // #8965: a long name, which must not squeeze the label of the Bot's Runtime row.
      await startMemberComputer(stack, teammate, COMPUTER)
      const call = async <T>(token: string, path: string, body: unknown): Promise<T> => {
        const response = await fetch(`${stack.apiUrl}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ teamId: stack.teamId, ...(body as object) }),
        })

        if (!response.ok)
          throw new Error(`${path} answered ${String(response.status)}: ${await response.text()}`)

        return (await response.json().catch(() => ({}))) as T
      }
      const me = (await (
        await fetch(`${stack.apiUrl}/auth/me`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })
      ).json()) as { id: string }
      const bot = await call<{ sessionId: string }>(teammate.token, '/agent/bots', {
        title: 'Scribe',
        avatar: '07-ada',
      })
      const chat = await call<{ sessionId: string }>(teammate.token, '/agent/channels', {
        title: 'Scribe room',
        group: true,
      })

      await call(teammate.token, `/agent/conversations/${chat.sessionId}/participants`, {
        userIds: [me.id, third.id],
      })
      await call(teammate.token, `/agent/conversations/${chat.sessionId}/agents`, {
        sessionId: bot.sessionId,
      })
      await call(teammate.token, `/agent/conversations/${chat.sessionId}/channel-messages`, {
        text: 'Minutes, please E2E_DELIVERY:teammate-bot',
      })
      await call(stack.token, `/agent/conversations/${chat.sessionId}/channel-messages`, {
        text: 'My own message E2E_BUBBLE:own',
      })
      await page.getByRole('tab', { name: 'Bots' }).click()
      const row = page.locator('aside [data-sidebar-row]', { hasText: 'Scribe room' }).first()

      // #3428: the cluster's rings are cut out, so they match the row at rest, hovered and selected.
      await row.locator('[data-chat-face]').nth(2).waitFor({ timeout: 30_000 })
      await page.mouse.move(700, 450)
      await page.waitForTimeout(400)
      await row.screenshot({ path: `${artifacts}/group-row-rest.png` })
      await row.hover()
      await page.waitForTimeout(400)
      await row.screenshot({ path: `${artifacts}/group-row-hover.png` })
      await row.click()
      const post = page.locator('.group\\/post:visible', {
        has: page.getByText('POSTED E2E_DELIVERY:teammate-bot', { exact: true }),
      })

      await post.waitFor({ timeout: 60_000 })
      // #4189: compare the viewer, the human teammate, and the Bot in the real Desktop.
      const teammatePost = page.locator('.group\\/post:visible', {
        has: page.getByText('Minutes, please E2E_DELIVERY:teammate-bot', { exact: true }),
      })
      const ownPost = page.locator('.group\\/post:visible', {
        has: page.getByText('My own message E2E_BUBBLE:own', { exact: true }),
      })

      await teammatePost.waitFor()
      await ownPost.waitFor()
      const botFill = await post.locator('.bg-state-selected').count()
      const teammateFill = await teammatePost.locator('.bg-state-selected').count()
      const ownFill = await ownPost.locator('.bg-state-selected').count()

      await page.screenshot({ path: `${artifacts}/group-chat-bubbles-4189.png` })

      if (botFill !== 1 || teammateFill !== 1 || ownFill !== 0)
        throw new Error(`Bubble fills: bot=${botFill}, teammate=${teammateFill}, own=${ownFill}`)
      // The face, not only the runtime mark.
      await post.locator('img[src*="bot-faces/07-ada"]').first().waitFor({ timeout: 10_000 })
      // #3428: its sidebar row wears the design system's cluster of three: the Bot, then both teammates.
      const discs = await row
        .locator('[data-chat-face]')
        .evaluateAll((faces) => faces.map((face) => face.getBoundingClientRect().width))

      if (discs.join() !== '24,18,14')
        throw new Error(`The group's sidebar faces are ${discs.join()}`)
      await page.mouse.move(700, 450)
      await page.waitForTimeout(400)
      await row.screenshot({ path: `${artifacts}/group-row-selected.png` })
      await page.screenshot({ path: `${artifacts}/teammate-bot-post.png` })
      // #6253: the @ menu offers the group's Bot, which is the teammate's and not in the viewer's own chats.
      const composer = page.getByRole('textbox', { name: 'Message' })

      await composer.click()
      await page.keyboard.type('@Scr')
      // Long enough for the menu to have filled in; the shot is of what it shows.
      await page.waitForTimeout(2_000)
      await page.screenshot({ path: `${artifacts}/group-mention-menu-6253.png` })
      await page
        .getByRole('listbox')
        .getByText('Scribe', { exact: true })
        .waitFor({ timeout: 5_000 })
      await page.keyboard.press('Escape')
      await page.keyboard.press('ControlOrMeta+A')
      await page.keyboard.press('Backspace')
      // #3298: a teammate's Bot's permission mode and model are its owner's to change; its
      // composer offers neither, and its details show them read-only (#4766).
      const offered = await page
        .locator('.composer-surface:visible')
        .getByRole('button', { name: /^(Authorization mode|Model settings)/ })
        .count()

      if (offered > 0) throw new Error(`A teammate's Bot offers ${String(offered)} of its settings`)
      // #6058: the Bot's name and its face in a post each open its details, wide and narrow.
      const name = post.getByRole('button', { name: 'Scribe', exact: true })
      const face = post.locator('button[tabindex="-1"]')
      const opens = async (button: typeof name, shot: string, runtime = false) => {
        await button.click()
        await details(page)
          .getByText('Scribe', { exact: true })
          .first()
          .waitFor({ timeout: 10_000 })
        // The listing that names the Bot's computer is polled.
        if (runtime) await runtimeRow(page).waitFor({ timeout: 60_000 })
        await page.waitForTimeout(600)
        for (const theme of ['light', 'dark']) {
          await setTheme(page, theme)
          await page.screenshot({
            path: `${artifacts}/group-chat-bot-details-${shot}-${theme}.png`,
          })
        }
        if (runtime) await runtimeRowFits(page)
        // Esc closes from inside the panel, where the keyboard focus has to be.
        await details(page).evaluate((panel) => {
          panel.tabIndex = -1
          panel.focus()
        })
        await page.keyboard.press('Escape')
        await details(page).waitFor({ state: 'detached' })
      }

      await opens(name, 'name')
      await opens(face, 'face')
      const cdp = await page.context().newCDPSession(page)

      try {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 820,
          height: 760,
          deviceScaleFactor: 0,
          mobile: false,
        })
        // Narrow, the first click shows the details as a popover; it saves no open choice.
        await opens(name, 'narrow')
      } finally {
        await cdp.send('Emulation.clearDeviceMetricsOverride')
        await cdp.detach()
      }
      // #8965: a teammate reads the Runtime row of a Bot shared with them.
      await call(teammate.token, `/agent/conversations/${bot.sessionId}/participants`, {
        userIds: [me.id],
      })
      await opens(name, 'shared', true)
    },
  },
]

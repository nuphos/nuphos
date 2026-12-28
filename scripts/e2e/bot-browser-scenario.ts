// #7013: a Bot answering its chat opens its browser tab in that chat's dock, and show brings it
// up there rather than on the Bot's Task page. The person closing it still wakes the Bot.
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { agentLog } from './agent-log.ts'
import { appDeviceId } from './backend-log.ts'
import { artifacts, until } from './processes.ts'
import { send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { AddressInfo } from 'node:net'
import type { Page } from 'playwright-core'

const BOT = 'E2E Bot'

/** The Bot chat's composer: only a chat has one named for the Bot, its Task page does not. */
const chatComposer = (page: Page) => page.locator(`[aria-placeholder="Message ${BOT}"]`)

async function shoot(page: Page, name: string) {
  const wasDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))

  for (const theme of ['light', 'dark']) {
    await page.evaluate((dark) => {
      document.documentElement.classList.toggle('dark', dark)
      document.documentElement.classList.toggle('light', !dark)
    }, theme === 'dark')
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(artifacts, `${name}-${theme}.png`) })
  }
  await page.evaluate((dark) => {
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.classList.toggle('light', !dark)
  }, wasDark)
}

export const botBrowserScenario: Scenario = {
  name: "a Bot's browser tab comes on screen in its chat's dock, and closing it wakes the Bot",
  run: async (page, stack) => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<title>E2E Bot site</title><h1>Sign in</h1>')
    })
    const answers: string[] = []
    let step = 0
    const browse = async (args: Record<string, unknown>) => {
      const before = agentLog(stack).length

      await send(
        page,
        `Browse E2E_CALL local_browser ${JSON.stringify({ label: 'Sign in', device: appDeviceId(stack), ...args })} E2E_DELIVERY:bot-browser-${String(++step)}`,
      )
      const call = () =>
        agentLog(stack)
          .slice(before)
          .find((entry) => entry.event === 'called' && entry.name === 'local_browser')

      // A Bot posts its answer before it makes the call, so wait for the call itself. Nuphos
      // asks before each browser call, and the owner approves it from the Bot chat.
      await until(`the Bot's ${String(args.action)} call`, async () => {
        const shown = page.getByRole('button', { name: 'Approve once', exact: true }).filter({
          visible: true,
        })

        if ((await shown.count()) > 0) await shown.first().click()

        return call()
      })
      const { sessionId, result } = call() ?? {}
      const answer = JSON.stringify(result)

      answers.push(`${JSON.stringify(args)}\n-> ${answer}`)
      writeFileSync(join(artifacts, 'bot-browser.txt'), answers.join('\n\n'))
      if (answer.includes('isError')) throw new Error(`${String(args.action)} failed: ${answer}`)

      return { session: sessionId ?? '', answer }
    }

    await page.getByRole('tab', { name: /^Bots/ }).click()
    await page.locator('[data-sidebar-row]').filter({ hasText: BOT }).first().click()
    await chatComposer(page).waitFor()
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    try {
      const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/sign-in`
      const dockTab = page.locator(`button[data-page-path$="${encodeURIComponent(url)}"]`)
      const opened = await browse({ action: 'open', url })
      const tab = Number(/tab\W+(\d+)/.exec(opened.answer)?.[1])

      if (!tab) throw new Error(`open answered without a tab: ${opened.answer}`)
      await browse({ action: 'show', tab })
      // Still in the Bot chat, with the tab up in its dock.
      await dockTab.waitFor()
      await chatComposer(page).waitFor()
      await shoot(page, 'bot-browser-shown')

      const beforeClose = agentLog(stack).length

      await dockTab.hover()
      await dockTab
        .locator('..')
        .getByRole('button', { name: /^Close tab/ })
        .click()
      // A turn the person never sent, with no delivery marker, in the Bot that opened the tab.
      await until('the Bot to wake after the person closed its tab', async () =>
        agentLog(stack)
          .slice(beforeClose)
          .some(
            (entry) =>
              entry.event === 'start' &&
              entry.sessionId === opened.session &&
              !entry.markers?.length,
          ),
      )
      await chatComposer(page).waitFor()
    } finally {
      server.close()
    }
  },
}

// #4230 and #5664: an agent's browser tab is a dock tab of the Nuphos window. show brings it and
// its sign-in popup on screen without a window of its own, and the person switching away from it
// or closing it hands the browser back, so the conversation wakes on its own to carry on.
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { agentLog } from './agent-log.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { AddressInfo } from 'node:net'

export const browserHandBackScenarios: Scenario[] = [
  {
    name: 'an agent tab and its sign-in popup come on screen in the dock; leaving or closing it wakes the agent',
    run: async (page, stack) => {
      const server = createServer((request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html' })
        // A fictional site whose sign-in runs in a popup, as OAuth does.
        response.end(
          request.url === '/oauth'
            ? '<title>E2E OAuth</title><button onclick="opener.postMessage(\'signed-in\', \'*\'); close()">Allow</button>'
            : `<title>E2E site ${request.url ?? ''}</title><h1 id="state">Signed out</h1>` +
                '<button onclick="open(\'/oauth\', \'oauth\', \'width=480,height=600\')">Sign in</button>' +
                '<script>onmessage = () => { state.textContent = "Signed in" }</script>',
        )
      })
      const answers: string[] = []
      let step = 0
      const browse = async (args: Record<string, unknown>) => {
        const marker = `hand-back-${String(++step)}`
        const before = agentLog(stack).length

        await send(
          page,
          `Browse E2E_CALL local_browser ${JSON.stringify({ label: 'Sign in', ...args })} E2E_DELIVERY:${marker}`,
        )
        await page.getByText(`ACK E2E_DELIVERY:${marker}`).waitFor()
        const call = agentLog(stack)
          .slice(before)
          .find((entry) => entry.event === 'called')
        const answer = JSON.stringify(call?.result)

        answers.push(`${JSON.stringify(args)}\n-> ${answer}`)
        writeFileSync(join(artifacts, 'browser-hand-back.txt'), answers.join('\n\n'))
        if (answer.includes('isError')) throw new Error(`${String(args.action)} failed: ${answer}`)

        return { session: call?.sessionId ?? '', answer }
      }
      const tabOf = (answer: string) => {
        const tab = Number(/tab\W+(\d+)/.exec(answer)?.[1])

        if (!tab) throw new Error(`open answered without a tab: ${answer}`)

        return tab
      }
      // A turn the person never sent: no delivery marker in its prompt.
      const woke = (from: number, session: string) =>
        agentLog(stack)
          .slice(from)
          .some(
            (entry) =>
              entry.event === 'start' && entry.sessionId === session && !entry.markers?.length,
          )
      const browser = page.context().browser()

      if (!browser) throw new Error('the app is not attached over CDP')
      const cdp = await browser.newBrowserCDPSession()
      // The app's windows. Playwright lists a dock tab's webview as a page too, so ask Chromium.
      const windows = async () =>
        (await cdp.send('Target.getTargets')).targetInfos.filter(({ type }) => type === 'page')
          .length
      const dockTab = (url: string) =>
        page.locator(`button[data-page-path$="${encodeURIComponent(url)}"]`)

      await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
      try {
        const site = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
        const first = `${site}/first`
        const second = `${site}/second`

        await newTask(page)
        const before = await windows()
        const tab = tabOf((await browse({ action: 'open', url: first })).answer)

        if ((await windows()) !== before) throw new Error('open made a window of its own')
        const popupOpened = page.context().waitForEvent('page')

        await browse({ action: 'eval', tab, script: 'document.querySelector("button").click(); 1' })
        const popup = await popupOpened

        await popup.waitForLoadState()
        if ((await popup.evaluate(() => document.visibilityState)) !== 'hidden')
          throw new Error('a popup of a tab the person is not looking at came on screen')

        const shown = await browse({ action: 'show', tab })

        if ((await windows()) !== before + 1) throw new Error('show made a window of its own')
        await dockTab(first).waitFor()
        await until('the sign-in popup to come on screen with its tab', async () =>
          (await popup.evaluate(() => document.visibilityState)) === 'visible',
        )
        await page.screenshot({ path: join(artifacts, 'browser-hand-back-shown.png') })
        // The person signs in; the popup closes itself and the page reads the result.
        await popup.getByRole('button', { name: 'Allow' }).click()
        const signedIn = await browse({
          action: 'eval',
          tab,
          script: 'document.getElementById("state").textContent',
        })

        if (!signedIn.answer.includes('Signed in')) throw new Error('the sign-in did not finish')

        // Switching to another tab leaves the shown one: the agent wakes.
        const other = tabOf((await browse({ action: 'open', url: second })).answer)
        const beforeSwitch = agentLog(stack).length

        await dockTab(second).click()
        await until('the agent to wake after the person switched away', async () =>
          woke(beforeSwitch, shown.session),
        )

        // Closing a shown tab wakes it too.
        await browse({ action: 'show', tab: other })
        const beforeClose = agentLog(stack).length

        await dockTab(second).hover()
        await dockTab(second)
          .locator('..')
          .getByRole('button', { name: /^Close tab/ })
          .click()
        await until('the agent to wake after the person closed the tab', async () =>
          woke(beforeClose, shown.session),
        )
        await page.screenshot({ path: join(artifacts, 'browser-hand-back-woken.png') })
      } finally {
        server.close()
      }
    },
  },
]

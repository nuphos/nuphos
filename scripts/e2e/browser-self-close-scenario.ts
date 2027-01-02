// #9646: a page in the built-in browser that closes itself takes its dock tab with it, so the
// tab is not restored, and its URL not loaded again, the next time the app starts.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { artifacts } from './processes.ts'
import { openRow, send, transcriptPost } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { AddressInfo } from 'node:net'

export const browserSelfCloseScenario: Scenario = {
  name: 'a page in the built-in browser that closes itself closes its tab for good',
  run: async (page) => {
    let loads = 0
    const server = createServer((request, response) => {
      if (request.url === '/compose') loads += 1
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<title>E2E compose</title><button onclick="window.close()">Send</button>')
    })

    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    try {
      const host = `127.0.0.1:${String((server.address() as AddressInfo).port)}`
      const tab = (path: string) => {
        const address = encodeURIComponent(`${host}/${path}`)

        return page.locator(`button[data-page-path$="${address}"]`)
      }
      const openChat = async () => {
        await page.getByRole('tab', { name: /^Bots/ }).click()
        await openRow(page, 'E2E Bot')
      }

      await openChat()
      await send(page, `Look at http://${host}/keep http://${host}/compose E2E_DELIVERY:self-close`)
      await transcriptPost(page, 'POSTED E2E_DELIVERY:self-close').waitFor()
      for (const path of ['keep', 'compose']) {
        await page
          .locator('a:visible')
          .filter({ hasText: `${host}/${path}` })
          .last()
          .click()
        await tab(path).waitFor()
        await page.locator('button[aria-label="Reload page"]:visible:enabled').waitFor()
      }
      // The page is another document, so its button is pressed from inside it.
      await page.locator('webview:visible').evaluate((view) => {
        void (view as unknown as { executeJavaScript: (js: string) => Promise<unknown> })
          .executeJavaScript(`document.querySelector('button').click()`)
          .catch(() => {})
      })
      await tab('compose').waitFor({ state: 'detached' })
      const loadsBefore = loads

      // A reload restores the saved tabs, as a start of the app does.
      await page.reload()
      await openChat()
      await tab('keep').waitFor()
      assert.equal(await tab('compose').count(), 0)
      assert.equal(loads, loadsBefore)
      await page.screenshot({ path: join(artifacts, 'browser-self-close.png') })
    } finally {
      server.close()
    }
  },
}

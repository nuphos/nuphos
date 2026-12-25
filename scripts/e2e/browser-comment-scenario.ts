// #8073: a comment left on a page in the built-in browser reaches the composer of the Bot chat
// it was opened from, with its screenshot.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join } from 'node:path'

import { expect } from '@playwright/test'

import { artifacts, until } from './processes.ts'
import { openBotTask, openRow, send, transcriptPost } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { AddressInfo } from 'node:net'

export const browserCommentScenario: Scenario = {
  name: "a comment on a page in the built-in browser lands in the open Bot chat's composer",
  run: async (page) => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html' })
      response.end('<title>E2E shop</title><button style="margin:40px">Buy now</button>')
    })

    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening))
    try {
      const url = `127.0.0.1:${String((server.address() as AddressInfo).port)}/shop`
      const composer = page.locator('[aria-placeholder="Message E2E Bot"]')

      await page.getByRole('tab', { name: /^Bots/ }).click()
      await openRow(page, 'E2E Bot')
      await send(page, `Look at http://${url} E2E_DELIVERY:browser-comment`)
      await transcriptPost(page, 'POSTED E2E_DELIVERY:browser-comment').waitFor()
      // The link opens in the chat's dock.
      await page.locator('a:visible').filter({ hasText: url }).last().click()
      await page.locator('button[aria-label="Comment on the page"]:visible:enabled').click()

      const note = page.locator('textarea:focus')

      // The page is another document, so the element is clicked from inside it.
      const pick = () =>
        until('comment mode to pick the button', async () => {
          await page.locator('webview:visible').evaluate((view) =>
            (view as unknown as { executeJavaScript: (js: string) => Promise<unknown> })
              .executeJavaScript(`document.querySelector('button')
              .dispatchEvent(new MouseEvent('click', { bubbles: true }))`),
          )

          return (await note.count()) > 0
        })

      await pick()
      await note.fill('Rename this button')
      await page.keyboard.press('Enter')
      await composer.filter({ hasText: 'Rename this button' }).waitFor()
      await page.getByRole('img', { name: /browser-comment-1/ }).waitFor()
      await page.screenshot({ path: join(artifacts, 'browser-comment-bot-chat.png') })

      // With a Bot Task open over the chat, the composer on screen is the Task's.
      await openBotTask(page)
      const task = page.locator('.t-bot-task-mode:visible')

      // The Task composer takes focus once the Task has loaded, which would take it from the comment box.
      await expect(task.locator('[contenteditable="true"]:focus')).toHaveCount(1, {
        timeout: 60_000,
      })
      await pick()
      await note.fill('Check the price too')
      await page.keyboard.press('Enter')
      await task
        .locator('[contenteditable="true"]')
        .filter({ hasText: 'Check the price' })
        .waitFor()
      await page.screenshot({ path: join(artifacts, 'browser-comment-bot-task.png') })
      await task.getByRole('button', { name: 'Back to chat' }).click()
      await task.waitFor({ state: 'hidden' })
      assert.doesNotMatch((await composer.textContent()) ?? '', /Check the price/)
    } finally {
      server.close()
    }
  },
}

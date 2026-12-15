// #6530: a web address written as inline code opens like any link, in the built-in browser, not
// Files. Plain code and a link whose label is code are as they were.
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { agentLog } from '../agent-log.ts'
import { openBotChat, store } from '../channel-quotes.ts'
import { artifacts, until } from '../processes.ts'

import type { Scenario } from '../ui.ts'

const ADDRESS = 'https://example.com/docs/setup'
const TEXT = `\`${ADDRESS}\` has the commands. Run \`npm install\` first, or read [\`the guide\`](https://example.com/docs/guide).`

export default {
  name: 'a web address in inline code opens in the built-in browser',
  run: async (page, stack) => {
    const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

    if (!channelId) throw new Error('The Bot has not answered in its chat yet')
    store(
      stack,
      channelId,
      'e2e-code-link',
      {
        version: 1,
        source: 'nuphos',
        sender: { type: 'user', id: 'e2e-mei', displayName: 'Mei Chen' },
      },
      TEXT,
    )
    await page.reload()
    await openBotChat(page)
    const link = page.getByRole('link', { name: ADDRESS, exact: true }).last()

    await link.waitFor()
    const codes = await page
      .locator('code')
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((node) => [node.textContent, node.closest('a')?.getAttribute('href') ?? null]),
        ),
      )

    assert.equal(codes[ADDRESS], ADDRESS)
    assert.equal(codes['npm install'], null)
    assert.equal(codes['the guide'], 'https://example.com/docs/guide')
    const themed = await page.evaluate(() => document.documentElement.className)

    await page.evaluate(() => {
      document.documentElement.classList.remove('dark')
      document.documentElement.classList.add('light')
    })
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(artifacts, 'code-link-post-light.png') })

    const close = page.getByRole('button', { name: /^Close tab/ })
    const before = new Set(
      await close.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
    )

    await link.click()
    const address = page.getByRole('textbox', { name: 'Search or enter URL' })

    await until(
      'the code link to open in the built-in browser',
      async () => (await address.count()) > 0 && (await address.last().inputValue()) === ADDRESS,
    )
    assert.equal(await page.getByText("You can't open this file here").count(), 0)
    assert.equal(await page.getByText("Can't reach the computer").count(), 0)
    await page.screenshot({ path: join(artifacts, 'code-link-opened-light.png') })
    const opened = (
      await close.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
    ).find((label) => !before.has(label))

    if (opened) {
      const closeOpened = page.getByRole('button', { name: opened, exact: true })

      await closeOpened.locator('..').hover()
      await closeOpened.click()
    }
    await page.evaluate((name) => {
      document.documentElement.className = name
    }, themed)
    await openBotChat(page)
  },
} satisfies Scenario

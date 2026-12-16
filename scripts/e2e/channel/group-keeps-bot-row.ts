// #7359: adding a Bot without a 1:1 chat to a group chat must keep the Bot's own
// row visible in the Bots list so the owner can still open a 1:1 chat with it.
import assert from 'node:assert/strict'

import { openBotChat } from '../channel-quotes.ts'
import { artifacts } from '../processes.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'

async function callApi<T>(stack: Stack, method: string, path: string, body?: object) {
  const response = await fetch(`${stack.apiUrl}${path}?teamId=${stack.teamId}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify({ teamId: stack.teamId, ...body }) } : {}),
  })

  return { status: response.status, body: (await response.json().catch(() => null)) as T }
}

export default {
  name: 'a Bot without a 1:1 chat stays in Bots after being added to a group chat (#7359)',
  run: async (page, stack) => {
    const bot = await callApi<{ sessionId: string }>(stack, 'POST', '/agent/bots', {
      title: 'E2E Group Helper',
      avatar: '07-ada',
    })

    assert.equal(bot.status, 201)
    const botId = bot.body.sessionId
    let groupId: string | undefined

    try {
      await page.getByRole('tab', { name: /^Bots/ }).click()
      const botRow = page
        .locator('[data-sidebar-row]')
        .filter({ hasText: 'E2E Group Helper' })
        .first()

      await botRow.waitFor({ timeout: 15_000 })

      const created = await callApi<{ sessionId: string }>(stack, 'POST', '/agent/channels', {
        title: 'E2E Group 7359',
        group: true,
      })

      assert.equal(created.status, 201)
      groupId = created.body.sessionId
      const added = await callApi(stack, 'POST', `/agent/conversations/${groupId}/agents`, {
        sessionId: botId,
      })

      assert.equal(added.status, 200)

      const groupRow = page
        .locator('[data-sidebar-row]')
        .filter({ hasText: 'E2E Group 7359' })
        .first()

      await groupRow.waitFor({ timeout: 15_000 })
      // Both the group chat and the Bot's own row remain listed side by side.
      await botRow.waitFor({ state: 'visible', timeout: 5_000 })
      await page.screenshot({ path: `${artifacts}/group-keeps-bot-row.png` })

      // Clicking the Bot's row opens its 1:1 chat on demand.
      await botRow.click()
      await page
        .locator('[aria-placeholder="Message E2E Group Helper"]')
        .waitFor({ timeout: 15_000 })
    } finally {
      if (groupId)
        await callApi(stack, 'PATCH', `/agent/conversations/${groupId}/archive`, { archived: true })
      await callApi(stack, 'PATCH', `/agent/conversations/${botId}/archive`, { archived: true })
      await openBotChat(page)
    }
  },
} satisfies Scenario

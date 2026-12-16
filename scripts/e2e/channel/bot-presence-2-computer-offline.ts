// #3308: a Bot on a computer reads offline with why while the computer is away, online once back.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { botPresence, computerWithUsage, isBotRow, pickRuntime } from '../channel-helpers.ts'
import { joinTeam } from '../dashboard-scenarios.ts'
import { rest } from '../leave-helpers.ts'
import { until } from '../processes.ts'

import type { ListedConversation } from '../channel-helpers.ts'
import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'

type Presence = { state: string; message?: string; action?: string }

/** A GET as `token` asking for Traditional Chinese, as a phone set to it does (#7214). */
async function inChinese<T>(stack: Stack, token: string, path: string) {
  const response = await fetch(`${stack.apiUrl}${path}`, {
    headers: { authorization: `Bearer ${token}`, 'accept-language': 'zh-TW,zh;q=0.9,en;q=0.8' },
  })

  if (!response.ok) throw new Error(`GET ${path} answered ${String(response.status)}`)

  return (await response.json()) as T
}

/** A teammate who does not own the Bot sees why in their language, with nothing to fix. */
async function seenInChinese(stack: Stack) {
  const list = `/agent/conversations?teamId=${stack.teamId}`
  const { conversations } = await inChinese<{
    conversations: (ListedConversation & { presence?: Presence })[]
  }>(stack, stack.token, list)
  const bot = conversations.find((row) => row.title === 'E2E Bot' && isBotRow(row))
  const zh = '這個 Bot 所在的電腦已休眠或中斷連線。'

  assert.deepEqual([bot?.presence?.message, bot?.presence?.action], [zh, 'switch_runtime'])
  const teammate = await joinTeam(stack, 'presence-viewer')
  const owner = rest(stack, stack.token)
  const group = await owner<{ sessionId: string }>('POST', '/agent/channels', {
    teamId: stack.teamId,
    title: 'E2E presence in Chinese',
    group: true,
  })

  await owner('POST', `/agent/conversations/${group.sessionId}/agents`, {
    teamId: stack.teamId,
    sessionId: bot?.sessionId,
  })
  await owner('POST', `/agent/conversations/${group.sessionId}/participants`, {
    teamId: stack.teamId,
    userIds: [teammate.id],
  })
  const path = `/agent/conversations/${group.sessionId}/agents?teamId=${stack.teamId}`
  const { agents } = await inChinese<{ agents: { presence?: Presence }[] }>(
    stack,
    teammate.token,
    path,
  )

  assert.deepEqual(agents[0]?.presence, {
    state: 'offline',
    reason: 'computer_offline',
    message: zh,
    action: 'none',
  })
}

export default {
  name: 'a Bot on a computer that goes offline reads offline with why, then online once back',
  run: async (page, stack) => {
    const computer = 'E2E presence computer'
    const deviceId = randomUUID()
    const is = (label: string, want: unknown) =>
      until(`the Bot's presence to be ${label}`, async () => {
        assert.deepEqual(await botPresence(stack), want)

        return true
      })
    let disconnect = await computerWithUsage(stack, computer, deviceId)

    try {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await pickRuntime(page, computer, /^Claude Code/)
      await is('online', { state: 'online' })
      disconnect(false)
      // The backend words it, and offers its owner the fix (#7214).
      await is('offline', {
        state: 'offline',
        reason: 'computer_offline',
        message: 'The computer this Bot runs on is asleep or disconnected.',
        action: 'switch_runtime',
      })
      await seenInChinese(stack)
      disconnect = await computerWithUsage(stack, computer, deviceId)
      await is('online again', { state: 'online' })
      await pickRuntime(page, 'E2E fixture agent', /^Claude Code/)
    } finally {
      disconnect()
    }
  },
} satisfies Scenario

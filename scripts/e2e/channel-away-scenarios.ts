// A Bot whose agent host goes away while a person posts in its chat (#3260).
import { agentLog } from './agent-log.ts'
import { inDatabase } from './agent-sign-in-scenarios.ts'
import { artifacts, until } from './processes.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Locator, Page } from 'playwright-core'

/** Posts `text` in the Bot's chat as the person, as the composer does. */
function poster(stack: Stack) {
  const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

  if (!channelId) throw new Error('The Bot has not answered in its chat yet')

  return async (text: string) => {
    const response = await fetch(
      `${stack.apiUrl}/agent/conversations/${channelId}/channel-messages`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ teamId: stack.teamId, text }),
      },
    )

    if (!response.ok) throw new Error(`Posting failed: ${String(response.status)}`)
  }
}

/** Waits up to `ms` for `locator` to show, then pictures the chat either way; whether it showed. */
async function shown(page: Page, locator: Locator, ms: number, shot: string) {
  const showed = await locator.waitFor({ timeout: ms }).then(
    () => true,
    () => false,
  )

  await page.screenshot({ path: `${artifacts}/${shot}` })

  return showed
}

export const channelAwayScenarios: Scenario[] = [
  {
    // #3260: a post while the Bot's agent host was down was lost without a word, and stayed
    // lost once the host was back, until someone posted again.
    name: 'a post while the Bot’s agent host is down says it could not reply, and it answers once back',
    run: async (page, stack) => {
      const post = poster(stack)
      const failed = page.getByText(/couldn’t reply/)
      let line = false

      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await page.locator('[data-post-id]:visible').first().waitFor()
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      const before = await failed.count()

      // The scenario before moved the chat's runtime and back. A turn opens the Bot's session on
      // its host again, so the host going away cuts a live session (no session: #3284).
      await post('Before it goes E2E_DELIVERY:awake')
      await page
        .getByText('POSTED E2E_DELIVERY:awake', { exact: true })
        .filter({ visible: true })
        .first()
        .waitFor()

      await stack.restartAgentHost(async () => {
        await post('While it is away E2E_DELIVERY:away')
        // A reconnecting runtime gets a minute before the post counts as undelivered.
        line = await shown(page, failed.nth(before), 150_000, 'bot-away-line-light.png')
      })
      const answered = await shown(
        page,
        // The Bot's row in the sidebar shows the same post as its preview.
        page.getByText('POSTED E2E_DELIVERY:away', { exact: true }).first(),
        150_000,
        'bot-away-answered-light.png',
      )

      if (!line) throw new Error('Nothing in the chat said the Bot could not reply')
      if (!answered) throw new Error('The Bot did not answer the post once its host was back')
    },
  },
  {
    // #3284: away longer than its session's reattach window, nothing woke the Bot once back.
    // A runtime that stayed away stacked a couldn't-reply line per post (#3332 and after): the
    // chat keeps one, the latest, until the Bot replies.
    name: 'a Bot away for two posts shows one couldn’t-reply line, gone once it answers',
    run: async (page, stack) => {
      const post = poster(stack)
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail ?? ''
      // When each of the Bot's couldn't-reply lines in the chat was written.
      const lines = (): string[] =>
        JSON.parse(
          inDatabase(
            stack.mongoUri,
            `const row = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
            console.log(JSON.stringify((row?.timelineEvents ?? []).filter((e) => e.kind === 'agent_reply_failed').map((e) => e.at)))`,
            channelId,
          ),
        )
      const failed = page.getByText(/couldn’t reply/)

      await post('Before it goes long E2E_DELIVERY:awake-long')
      await page
        .getByText('POSTED E2E_DELIVERY:awake-long', { exact: true })
        .filter({ visible: true })
        .first()
        .waitFor()
      // A line written after `since`, once its wake has waited out the grace.
      const failsAfter = (since: string, what: string) =>
        until(what, async () => lines().some((at) => at > since), 150_000)

      await stack.restartAgentHost(async () => {
        const start = new Date().toISOString()

        await post('While it is away E2E_DELIVERY:away-long')
        await failsAfter(start, 'the first post’s couldn’t-reply line')
        // A post after that failure is a new wake, so it fails again once its own wait is
        // over. Past every reattach attempt (about 108 s) by then, so only the Bot's next
        // connection can wake it.
        const first = lines().at(-1)!
        // The row is keyed by the failure's time, so the second one mounts a new node in its
        // place. `failsAfter` returns on the database alone, before that, so wait for this
        // node to go rather than scroll the one it leaves behind.
        const stale = (await failed.last().elementHandle())!

        await post('Still away E2E_DELIVERY:away-long-2')
        await failsAfter(first, 'the second post’s couldn’t-reply line')
        await page.waitForFunction((node) => !node.isConnected, stale)
        await failed.last().scrollIntoViewIfNeeded()
        await page.waitForTimeout(1_000)
        await page.screenshot({ path: `${artifacts}/bot-away-two-posts-light.png` })
        if (lines().length !== 1 || (await failed.count()) !== 1)
          throw new Error(
            `Expected 1 couldn’t-reply line, got ${String(lines().length)} (${String(await failed.count())} shown)`,
          )
      })
      const answered = await shown(
        page,
        page.getByText('POSTED E2E_DELIVERY:away-long-2', { exact: true }).first(),
        150_000,
        'bot-away-long-answered-light.png',
      )

      if (!answered)
        throw new Error('The Bot did not answer the missed posts once its host was back')
      // It replied, so nothing says it could not.
      await until('the line to go', async () => lines().length === 0, 30_000)
      await failed.first().waitFor({ state: 'detached', timeout: 30_000 })
    },
  },
  {
    // #5401: moving the Bot off its down host left the missed post unanswered until Retry.
    name: 'a Bot moved off its down host answers the post it could not, without Retry',
    run: async (page, stack) => {
      const post = poster(stack)
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail ?? ''
      const botId = inDatabase(
        stack.mongoUri,
        `const row = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
        console.log(row?.agentSessionIds?.[0] ?? '')`,
        channelId,
      )
      const api = async (method: string, path: string, body?: unknown) => {
        const response = await fetch(`${stack.apiUrl}${path}`, {
          method,
          headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })

        if (!response.ok) throw new Error(`${method} ${path} failed: ${String(response.status)}`)

        return response.json() as Promise<{ runtimes: { id: string; label: string }[] }>
      }
      const { runtimes } = await api('GET', `/teams/${stack.teamId}/agent-runtimes`)
      const runtime = (label: string) => runtimes.find((entry) => entry.label === label)?.id ?? ''
      // As the app's Switch runtime does.
      const move = (label: string) =>
        api('POST', `/agent/conversations/${botId}/runtime`, {
          runtimeId: runtime(label),
          teamId: stack.teamId,
        })
      const failed = page.getByText(/couldn’t reply/)
      let answered = false

      await stack.restartAgentHost(async () => {
        await post('While it is away E2E_DELIVERY:away-moved')
        if (!(await shown(page, failed.first(), 150_000, 'bot-moved-line-light.png')))
          throw new Error('Nothing in the chat said the Bot could not reply')
        await move('E2E second agent')
        // Its host is still down, so only the move can have woken it. On the other agent it
        // reads the chat's history, so the fixture may add who asked (` from=…`).
        answered = await shown(
          page,
          page.getByText('POSTED E2E_DELIVERY:away-moved').first(),
          60_000,
          'bot-moved-answered-light.png',
        )
      })
      // Back on the fixture agent, for the scenarios that follow.
      await move('E2E fixture agent')
      if (!answered) throw new Error('The moved Bot did not answer the post it could not')
      await failed.first().waitFor({ state: 'detached', timeout: 30_000 })
    },
  },
]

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

/** When each of the Bot's couldn't-reply records in its chat was written. */
function failures(stack: Stack, channelId: string): string[] {
  return JSON.parse(
    inDatabase(
      stack.mongoUri,
      `const row = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
      console.log(JSON.stringify((row?.timelineEvents ?? []).filter((e) => e.kind === 'agent_reply_failed').map((e) => e.at)))`,
      channelId,
    ),
  )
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
    name: 'a post while the Bot’s agent host is down is recorded as unanswered, and answered once back',
    run: async (page, stack) => {
      const post = poster(stack)
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail ?? ''

      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await page.locator('[data-post-id]:visible').first().waitFor()
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })

      // The scenario before moved the chat's runtime and back. A turn opens the Bot's session on
      // its host again, so the host going away cuts a live session (no session: #3284).
      await post('Before it goes E2E_DELIVERY:awake')
      await page
        .getByText('POSTED E2E_DELIVERY:awake', { exact: true })
        .filter({ visible: true })
        .first()
        .waitFor()

      await stack.restartAgentHost(async () => {
        const since = new Date().toISOString()

        await post('While it is away E2E_DELIVERY:away')
        // A reconnecting runtime gets a grace (20 s here) before the post counts as undelivered.
        await until(
          'the post’s couldn’t-reply record',
          async () => failures(stack, channelId).some((at) => at > since),
          150_000,
        )
        await page.screenshot({ path: `${artifacts}/bot-away-line-light.png` })
      })
      const answered = await shown(
        page,
        // The Bot's row in the sidebar shows the same post as its preview.
        page.getByText('POSTED E2E_DELIVERY:away', { exact: true }).first(),
        150_000,
        'bot-away-answered-light.png',
      )

      if (!answered) throw new Error('The Bot did not answer the post once its host was back')
    },
  },
  {
    // #3284: away longer than its session's reattach window, nothing woke the Bot once back.
    // A runtime that stayed away stacked a couldn't-reply record per post (#3332 and after): the
    // chat keeps one, the latest, until the Bot replies.
    name: 'a Bot away for two posts keeps one couldn’t-reply record, gone once it answers',
    run: async (page, stack) => {
      const post = poster(stack)
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail ?? ''
      const lines = () => failures(stack, channelId)

      await post('Before it goes long E2E_DELIVERY:awake-long')
      await page
        .getByText('POSTED E2E_DELIVERY:awake-long', { exact: true })
        .filter({ visible: true })
        .first()
        .waitFor()
      // A record written after `since`, once its wake has waited out the grace.
      const failsAfter = (since: string, what: string) =>
        until(what, async () => lines().some((at) => at > since), 150_000)

      await stack.restartAgentHost(async () => {
        const start = new Date().toISOString()

        await post('While it is away E2E_DELIVERY:away-long')
        await failsAfter(start, 'the first post’s couldn’t-reply record')
        // A post after that failure is a new wake, so it fails again once its own wait is
        // over. Past every reattach attempt (33 s here, see backend-env.ts) by then, so only
        // the Bot's next connection can wake it.
        const first = lines().at(-1)!

        await post('Still away E2E_DELIVERY:away-long-2')
        await failsAfter(first, 'the second post’s couldn’t-reply record')
        await page.screenshot({ path: `${artifacts}/bot-away-two-posts-light.png` })
        if (lines().length !== 1)
          throw new Error(`Expected 1 couldn’t-reply record, got ${String(lines().length)}`)
      })
      const answered = await shown(
        page,
        // Its session is past reattaching, so it reads the chat's history on a new one, and the
        // fixture may add who asked (` from=…`).
        page.getByText('POSTED E2E_DELIVERY:away-long-2').first(),
        150_000,
        'bot-away-long-answered-light.png',
      )

      if (!answered)
        throw new Error('The Bot did not answer the missed posts once its host was back')
      // It replied, so nothing records that it could not.
      await until('the record to go', async () => lines().length === 0, 30_000)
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
      const runtime = (label: string) =>
        runtimes.find((entry) => entry.label === label || entry.label.endsWith(` in ${label}`))
          ?.id ?? ''
      // As the app's Switch runtime does.
      const move = (label: string) =>
        api('POST', `/agent/conversations/${botId}/runtime`, {
          runtimeId: runtime(label),
          teamId: stack.teamId,
        })
      let answered = false

      await stack.restartAgentHost(async () => {
        await post('While it is away E2E_DELIVERY:away-moved')
        await until(
          'the post’s couldn’t-reply record',
          async () => failures(stack, channelId).length > 0,
          150_000,
        )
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
      await until('the record to go', async () => failures(stack, channelId).length === 0, 30_000)
    },
  },
  {
    // #6296: a conversation too long for its model fails every turn and leaves the post unread,
    // so each reconnect of its host woke the Bot to fail again, without end.
    name: 'a Bot too long for its model is not woken again by its host reconnecting',
    run: async (page, stack) => {
      const post = poster(stack)
      const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail ?? ''
      const causes = () =>
        JSON.parse(
          inDatabase(
            stack.mongoUri,
            `const row = await db.collection('agent_conversations').findOne({ sessionId: process.argv[2] })
            console.log(JSON.stringify((row?.timelineEvents ?? []).filter((e) => e.kind === 'agent_reply_failed').map((e) => e.cause ?? null)))`,
            channelId,
          ),
        ) as (string | null)[]

      // A Task report chain from the scenarios before runs on for seconds, and the restart below
      // must not cut it (#9753).
      await until('the earlier turns to end', async () => {
        const seen = agentLog(stack).length

        await new Promise((settle) => setTimeout(settle, 5_000))

        return agentLog(stack).length === seen
      })
      const since = new Date().toISOString()

      await post('Summarize everything E2E_TOO_LONG')
      await until(
        'the post’s couldn’t-reply record',
        async () => failures(stack, channelId).some((at) => at > since),
        60_000,
      )
      const failed = failures(stack, channelId)

      await stack.restartAgentHost()
      // Long enough for the reconnect's wake to fail again, as it did before #6296.
      await new Promise((settle) => setTimeout(settle, 60_000))
      await page.screenshot({ path: `${artifacts}/bot-too-long-reconnected-light.png` })
      const after = failures(stack, channelId)

      if (JSON.stringify(after) !== JSON.stringify(failed))
        throw new Error(`The reconnect woke the Bot again: ${JSON.stringify([failed, after])}`)
      if (JSON.stringify(causes()) !== '["context_too_long"]')
        throw new Error(`Expected one too-long record, got ${JSON.stringify(causes())}`)
      // The person starts over, as told: the post is read and its record gone, for what follows.
      inDatabase(
        stack.mongoUri,
        `const id = process.argv[2]
        const row = await db.collection('agent_conversations').findOne({ sessionId: id })
        const bot = row.agentSessionIds[0]
        await db.collection('agent_conversations').updateOne(
          { sessionId: id },
          {
            $set: { ['agentReadIndex.' + bot]: row.messageCount - 1 },
            $pull: { timelineEvents: { kind: 'agent_reply_failed', agentId: bot } },
          },
        )`,
        channelId,
      )
    },
  },
]

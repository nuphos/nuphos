// #3542: the reply bar cut the Bot chat off along a hard line at its top. Runs in the Bot chat the
// scenarios before left open.
import { agentLog } from '../agent-log.ts'
import { artifacts, until } from '../processes.ts'
import { transcriptPost } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

const TALL = 'every line of this note wraps, so the post is several lines tall. '.repeat(5)

/** The chat in front, its posts by text, the reply bar and the composer, in viewport pixels. */
const layout = (page: Page, post: string) =>
  page.evaluate((post) => {
    const front = (el: Element) => !el.closest('[inert]') && (el as HTMLElement).offsetParent
    const scroller = [
      ...document.querySelectorAll<HTMLElement>('.header-edge .overflow-y-auto.selectable'),
    ].find(front)!
    const target = [...scroller.querySelectorAll('.group\\/post')].findLast((el) =>
      el.textContent?.includes(post),
    )
    const bar = [...document.querySelectorAll('[aria-label="Cancel reply"]')]
      .find(front)
      ?.closest('[data-composer-overlay]')
    const composer = [...document.querySelectorAll('.composer-surface')].find(front)!
    const box = (el: Element | null | undefined) => {
      const rect = el?.getBoundingClientRect()

      return rect && { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right }
    }

    return {
      fromBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      // The line stays in the DOM, folded away, once the turn ends: only an open one counts.
      working: scroller.querySelector('[role="status"][data-open="true"]') !== null,
      scroller: box(scroller)!,
      post: box(target)!,
      bar: box(bar),
      composer: box(composer)!,
    }
  }, post)

/** Whether the chat draws every question the server holds open for its Bot. */
async function questionsDrawn(page: Page, stack: Stack, channelId: string) {
  const read = async <T>(path: string) => {
    const response = await fetch(`${stack.apiUrl}${path}`, {
      headers: { authorization: `Bearer ${stack.token}` },
    })

    if (!response.ok) throw new Error(`Reading ${path} failed: ${String(response.status)}`)

    return (await response.json()) as T
  }
  const chat = await read<{ questionsBotId?: string; agentSessionIds?: string[] }>(
    `/agent/conversations/${channelId}?teamId=${stack.teamId}`,
  )
  // As the app picks it: the Bot the chat names, else its only agent.
  const bot = chat.questionsBotId ?? chat.agentSessionIds?.[0]

  if (!bot) throw new Error('The chat has no Bot whose questions it shows')
  const listing = await read<{
    conversations: { sessionId: string; inputRequests?: { status: string }[] }[]
  }>(`/agent/conversations?teamId=${stack.teamId}&pendingDecision=true`)
  const open = listing.conversations
    .filter((conversation) => conversation.sessionId === bot)
    .flatMap((conversation) => conversation.inputRequests ?? [])
    .filter((request) => request.status === 'open')

  return (await page.locator('[data-open-question]').count()) >= open.length
}

async function reply(page: Page, post: string) {
  const row = page.locator('.group\\/post:visible', { hasText: post }).last()

  await row.hover()
  await row.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel reply' }).waitFor()
}

/** Whole pixels: a subpixel layout rounds either way. */
const near = (a: number, b: number) => Math.abs(a - b) <= 1

const scenario: Scenario = {
  name: 'opening a reply leaves the chat whole above the reply bar, at its bottom or scrolled up',
  run: async (page, stack) => {
    const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail

    if (!channelId) throw new Error('The Bot has not answered in its chat yet')
    for (let n = 1; n <= 8; n++) {
      // The newest post carries a marker, which the Bot's answer names once it has read it.
      const text = `Reply bar ${String(n)}: ${TALL}${n === 8 ? ' E2E_DELIVERY:reply-bar' : ''}`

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
    // Each post wakes the Bot, and it may take more than one turn to read them all: a post that
    // lands after its last read starts another. Once it has answered the newest, nothing is left
    // to wake it, so wait for that answer rather than the first wake (#4576).
    await transcriptPost(page, 'POSTED E2E_DELIVERY:reply-bar').waitFor()
    // The app reads open questions on a poll, so one asked turns ago can still be on its way.
    // Landing while Reply is clicked, it covers the button and the retry scrolls the chat up.
    await until('every open question to be drawn', () =>
      questionsDrawn(page, stack, String(channelId)),
    )
    // Settled at the bottom: the Bot done, the newest post stays put between two looks.
    let last = -1

    await until('the chat to settle', async () => {
      const { fromBottom, post, working } = await layout(page, 'Reply bar 8:')
      const still = post.bottom === last && fromBottom <= 1 && !working

      last = post.bottom

      return still
    })

    // At the bottom: the chat stays there, its newest post whole above the bar.
    await reply(page, 'Reply bar 8:')
    const bottom = await layout(page, 'Reply bar 8:')
    const bar = bottom.bar

    await page.screenshot({ path: `${artifacts}/reply-bar-at-bottom.png` })
    if (!bar) throw new Error('No reply bar')
    if (bottom.fromBottom > 1 || bottom.post.bottom > bar.top)
      throw new Error(`Replying at the bottom hid the newest post: ${JSON.stringify(bottom)}`)
    // The reply sits just above the composer, inset 16px on each side like the status banner.
    if (
      !near(bar.bottom, bottom.composer.top) ||
      !near(bar.left - bottom.composer.left, 16) ||
      !near(bottom.composer.right - bar.right, 16)
    )
      throw new Error(`The reply bar moved: ${JSON.stringify(bottom)}`)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Cancel reply' }).waitFor({ state: 'hidden' })

    // Scrolled up, a post's end just above the composer: the bar floats over the chat,
    // which runs on under it to the composer, with no edge at the bar's top.
    await page.evaluate(() => {
      const scroller = [
        ...document.querySelectorAll<HTMLElement>('.header-edge .overflow-y-auto.selectable'),
      ].find((el) => !el.closest('[inert]') && el.offsetParent)!
      const post = [...scroller.querySelectorAll('.group\\/post')].findLast((el) =>
        el.textContent?.includes('Reply bar 5:'),
      )!

      scroller.scrollTop +=
        post.getBoundingClientRect().bottom - (scroller.getBoundingClientRect().bottom - 4)
    })
    await page.waitForTimeout(300)
    const before = await layout(page, 'Reply bar 5:')

    // Far enough up that the chat no longer follows its bottom (AUTO_SCROLL_BOTTOM_THRESHOLD).
    if (before.fromBottom <= 48) throw new Error(`Not scrolled up: ${JSON.stringify(before)}`)
    await reply(page, 'Reply bar 5:')
    const open = await layout(page, 'Reply bar 5:')

    await page.screenshot({ path: `${artifacts}/reply-bar-scrolled-up.png` })
    if (!open.bar || !near(open.scroller.bottom, open.composer.top))
      throw new Error(`The chat ends at the reply bar: ${JSON.stringify({ before, open })}`)
    if (!near(open.post.bottom, before.post.bottom))
      throw new Error(`Opening the reply moved the chat: ${JSON.stringify({ before, open })}`)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Cancel reply' }).waitFor({ state: 'hidden' })
    const closed = await layout(page, 'Reply bar 5:')

    if (!near(closed.post.bottom, before.post.bottom))
      throw new Error(`Closing the reply moved the chat: ${JSON.stringify({ before, closed })}`)
  },
}

export default scenario

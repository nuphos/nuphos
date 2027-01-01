// #3542: the reply bar cut the Bot chat off along a hard line at its top. #7286: the post a reply
// answers is now one line inside the composer, so the chat still ends at the composer. Runs in the
// Bot chat the scenarios before left open.
import { agentLog } from '../agent-log.ts'
import { artifacts, until } from '../processes.ts'
import { transcriptPost } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'
import type { Page } from 'playwright-core'

const TALL = 'every line of this note wraps, so the post is several lines tall. '.repeat(5)
/** The newest of the eight posts, and one far enough up the chat to scroll back to. */
const NEWEST = 'Reply bar 8:'
const EARLIER = 'Reply bar 5:'

/** The chat in front, its posts by text, the reply row and the composer, in viewport pixels. */
const layout = (page: Page, post: string) =>
  page.evaluate((post) => {
    const front = (el: Element) => !el.closest('[inert]') && (el as HTMLElement).offsetParent
    const scroller = [
      ...document.querySelectorAll<HTMLElement>('.header-edge .overflow-y-auto.selectable'),
    ].find(front)!
    const target = [...scroller.querySelectorAll('.group\\/post')].findLast((el) =>
      el.textContent?.includes(post),
    )
    const composer = [...document.querySelectorAll('.composer-surface')].find(front)!
    const quote = composer.querySelector<HTMLElement>('button[aria-label^="Replying to "]')
    const editor = composer.querySelector('[contenteditable="true"]')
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
      bar: box(quote?.parentElement),
      composer: box(composer)!,
      editor: box(editor)!,
      quote: quote && { label: quote.ariaLabel, title: quote.title, text: quote.textContent },
      flashing:
        target?.closest('.cell-flash') !== null || target?.querySelector('.cell-flash') !== null,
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

/** Scrolls the chat in front to its bottom, or until the post's end sits just above it. */
const scrollChat = (page: Page, post?: string) =>
  page.evaluate((post) => {
    const scroller = [
      ...document.querySelectorAll<HTMLElement>('.header-edge .overflow-y-auto.selectable'),
    ].find((el) => !el.closest('[inert]') && el.offsetParent)!

    if (post === undefined) {
      scroller.scrollTop = scroller.scrollHeight

      return
    }
    const target = [...scroller.querySelectorAll('.group\\/post')].findLast((el) =>
      el.textContent?.includes(post),
    )!

    scroller.scrollTop +=
      target.getBoundingClientRect().bottom - (scroller.getBoundingClientRect().bottom - 4)
  }, post)

async function reply(page: Page, post: string) {
  const row = page.locator('.group\\/post:visible', { hasText: post }).last()

  await row.hover()
  await row.getByRole('button', { name: 'Reply', exact: true }).click()
  await page.getByRole('button', { name: 'Cancel reply' }).waitFor()
}

async function cancel(page: Page) {
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Cancel reply' }).waitFor({ state: 'hidden' })
}

/** Whole pixels: a subpixel layout rounds either way. */
const near = (a: number, b: number) => Math.abs(a - b) <= 1

/** Eight tall posts in the Bot chat, then the chat settled at its bottom with the Bot done. */
async function fillChat(page: Page, stack: Stack) {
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
    const { fromBottom, post, working } = await layout(page, NEWEST)
    const still = post.bottom === last && fromBottom <= 1 && !working

    last = post.bottom

    return still
  })
}

type Layout = Awaited<ReturnType<typeof layout>>

/** It names the author, one line of the post, and the quote the reply keeps for its tooltip: the
 *  post's opening, since a reply keeps only the start of a long post. */
function checkQuote(quote: Layout['quote']) {
  if (
    !quote?.label?.startsWith('Replying to ') ||
    !quote.text?.includes(NEWEST) ||
    !quote.title.startsWith(`${NEWEST} ${TALL}`.slice(0, 80))
  )
    throw new Error(`The reply row does not quote the post: ${JSON.stringify(quote)}`)
}

/** At the bottom: the chat stays there, its newest post whole above the composer. */
async function checkAtBottom(page: Page) {
  await reply(page, NEWEST)
  const bottom = await layout(page, NEWEST)
  const bar = bottom.bar

  await page.screenshot({ path: `${artifacts}/reply-bar-at-bottom.png` })
  if (!bar) throw new Error('No reply row')
  if (bottom.fromBottom > 1 || bottom.post.bottom > bottom.composer.top + 1)
    throw new Error(`Replying at the bottom hid the newest post: ${JSON.stringify(bottom)}`)
  // One line inside the composer, above the text, so the chat ends at the composer's own edge.
  if (
    !near(bottom.scroller.bottom, bottom.composer.top) ||
    bar.top < bottom.composer.top ||
    bar.bottom > bottom.editor.top + 1 ||
    !near(bar.bottom - bar.top, 24)
  )
    throw new Error(`The reply row is not one line in the composer: ${JSON.stringify(bottom)}`)
  checkQuote(bottom.quote)
  await cancel(page)
}

/** Scrolled up, a post's end just above the composer: opening the reply keeps that end as far
 *  above the composer, which grows by the row, and the chat still runs on to the composer, with
 *  no edge of its own above it. */
async function checkScrolledUp(page: Page) {
  await scrollChat(page, EARLIER)
  await page.waitForTimeout(300)
  const before = await layout(page, EARLIER)

  // Far enough up that the chat no longer follows its bottom (AUTO_SCROLL_BOTTOM_THRESHOLD).
  if (before.fromBottom <= 48) throw new Error(`Not scrolled up: ${JSON.stringify(before)}`)
  await reply(page, EARLIER)
  const open = await layout(page, EARLIER)

  await page.screenshot({ path: `${artifacts}/reply-bar-scrolled-up.png` })
  if (!open.bar || !near(open.scroller.bottom, open.composer.top))
    throw new Error(`The chat does not end at the composer: ${JSON.stringify({ before, open })}`)
  if (!near(open.composer.top - open.post.bottom, before.composer.top - before.post.bottom))
    throw new Error(`Opening the reply moved the chat: ${JSON.stringify({ before, open })}`)
  await cancel(page)
  const closed = await layout(page, EARLIER)

  if (!near(closed.post.bottom, before.post.bottom))
    throw new Error(`Closing the reply moved the chat: ${JSON.stringify({ before, closed })}`)
}

/** From the bottom, the row goes back to the post it answers and flashes it, even when the chat
 *  changes size as the jump starts (#9458). */
async function checkJump(page: Page) {
  await reply(page, EARLIER)
  await scrollChat(page)
  await page.waitForTimeout(300)
  // A line added under the posts on the jump's first scroll, as a late image or a new post would.
  await page.evaluate(() => {
    const scroller = [
      ...document.querySelectorAll<HTMLElement>('.header-edge .overflow-y-auto.selectable'),
    ].find((el) => !el.closest('[inert]') && el.offsetParent)!
    const line = Object.assign(document.createElement('div'), {
      id: 'jump-line',
      style: 'height:1px',
    })

    scroller.addEventListener('scroll', () => scroller.firstElementChild!.append(line), {
      once: true,
    })
  })
  await page.getByRole('button', { name: /^Replying to / }).click()
  await until('the replied post to come back into view, flashing', async () => {
    const { post, scroller, flashing } = await layout(page, EARLIER)

    return flashing && post.bottom > scroller.top && post.top < scroller.bottom
  })
  await page.screenshot({ path: `${artifacts}/reply-bar-jump.png` })
  await page.locator('#jump-line').evaluate((line) => line.remove())
  await cancel(page)
}

const scenario: Scenario = {
  name: 'the reply row sits in the composer and leaves the chat whole, at its bottom or scrolled up',
  run: async (page, stack) => {
    await fillChat(page, stack)
    await checkAtBottom(page)
    await checkScrolledUp(page)
    await checkJump(page)
  },
}

export default scenario

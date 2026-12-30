// #6012: two Tasks asking for the same screen of a computer list one card in the Inbox, and
// answering it answers both Tasks. The computer is a stand-in speaking the Mac host's protocol.
import { writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { agentLog } from './agent-log.ts'
import { client, must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { fixtureBundle, startSecondComputer } from './second-computer.ts'
import { inboxBadge, newTask, openComputers, pickAgent, pickInRow, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const LABEL = 'E2E Loft'
const ASKS = [
  { marker: 'E2E_DELIVERY:same-screen-a', question: 'Sign in to the example mail' },
  { marker: 'E2E_DELIVERY:same-screen-b', question: 'Sign in to the example calendar' },
]
const HOST = join(artifacts, 'fake-mac-screen-host-same-screen')
const HOST_LOG = join(artifacts, 'fake-mac-screen-host-same-screen.log')

type Listed = {
  conversations: { sessionId: string; inputRequests?: { id: string; question: string }[] }[]
}

/** Opens a Task on the computer, on the Claude Code set up there. */
async function taskOn(page: Page) {
  await newTask(page)
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(page, LABEL, /^Claude Code/)
}

export const computerCardSameScreenScenario: Scenario = {
  name: 'two Tasks asking for the same screen list one card, and answering it answers both',
  // The card's view may ask before the computer reports the screen it just opened.
  expected: /\/runtime-desktop\/[^"]+","status":404/u,
  run: async (page, stack) => {
    writeFileSync(
      HOST,
      `#!/bin/sh\nexec node ${JSON.stringify(resolve(import.meta.dirname, 'fake-mac-screen-host.mjs'))} "$@"\n`,
      { mode: 0o755 },
    )
    const computer = await startSecondComputer(stack, LABEL, {
      runtimeDir: fixtureBundle(stack, 'computer-card-same-screen'),
      env: { NUPHOS_E2E_MAC_SCREEN_HOST: HOST, NUPHOS_E2E_MAC_SCREEN_LOG: HOST_LOG },
    })
    const owner = client(stack.apiUrl, stack.token)
    // Desktop reads the list with `includeOnboarding`, which leaves the merging to it.
    const listed = async (query = '') =>
      (
        (
          await owner(
            'GET',
            `/agent/conversations?teamId=${stack.teamId}&pendingDecision=true${query}`,
          )
        ).body as Listed
      ).conversations.flatMap((row) =>
        (row.inputRequests ?? [])
          .filter((request) => ASKS.some(({ question }) => question === request.question))
          .map((request) => ({ sessionId: row.sessionId, ...request })),
      )

    try {
      await openComputers(page)
      await page.getByRole('button', { name: `New runtime on ${LABEL}` }).click()
      await page.getByRole('menuitem', { name: 'Claude Code', exact: true }).click()
      await page.getByRole('button', { name: 'Continue' }).click()
      await page
        .getByRole('button', { name: /^Claude account with subscription/u })
        .click({ timeout: 60_000 })
      const code = page.getByPlaceholder('Paste code')

      await code.waitFor({ timeout: 60_000 })
      await code.fill('e2e-code#e2e-state')
      await page.keyboard.press('Enter')
      await page.getByText(`Claude Code is ready on ${LABEL}`).waitFor({ timeout: 60_000 })
      await page.getByRole('button', { name: 'Done', exact: true }).click()
      await page.getByText('Back to app', { exact: true }).click()

      const waitingBefore = await inboxBadge(page)

      for (const { marker, question } of ASKS) {
        await taskOn(page)
        const call = { label: 'Ask', category: 'computer', question, body: 'Only you can sign in.' }

        await send(page, `Ask it E2E_CALL request_user_decision ${JSON.stringify(call)} ${marker}`)
        await page.getByText(`ACK ${marker}`).waitFor({ timeout: 60_000 })
      }
      await until('the Inbox to list a card', async () => (await listed()).length > 0)
      // Both cards are open, but the Inbox lists the oldest of the screen only.
      await page.waitForTimeout(2_000)
      const cards = await listed()

      must(cards.length === 1, `one card for the screen, got ${JSON.stringify(cards)}`)
      must(cards[0]!.question === ASKS[0]!.question, 'the oldest card to be the one listed')
      const both = await listed('&includeOnboarding=true')

      must(both.length === 2, `both cards to be open, got ${JSON.stringify(both)}`)
      const row = (id: string) => page.locator(`[data-inbox-question="${id}"]`)
      const newer = both.find((card) => card.id !== cards[0]!.id)!

      await page.getByRole('tab', { name: 'Inbox' }).click()
      await row(cards[0]!.id).waitFor()
      must((await row(newer.id).count()) === 0, 'one row in the sidebar Inbox for the screen')
      await until(
        'the Inbox count to add one for the screen',
        async () => (await inboxBadge(page)) === waitingBefore + 1,
      )
      await page.screenshot({ path: `${artifacts}/same-screen-inbox-one-row.png` })

      const answered = await owner(
        'POST',
        `/agent/conversations/${cards[0]!.sessionId}/decisions/${cards[0]!.id}/answer?teamId=${stack.teamId}`,
        { choices: ['Skip'] },
      )

      must(answered.status === 200, `the answer to be taken, got ${answered.text}`)
      const sessions = ASKS.map(
        ({ marker }) =>
          agentLog(stack).find((entry) => entry.marker === marker && entry.event === 'start')
            ?.sessionId,
      )

      await until('both Tasks to be told their question was answered', async () =>
        sessions.every((id) =>
          agentLog(stack).some((entry) => entry.sessionId === id && entry.answered),
        ),
      )
      must(
        (await listed('&includeOnboarding=true')).length === 0,
        'no card to be left in the Inbox',
      )
      await row(cards[0]!.id).waitFor({ state: 'detached' })
      must((await row(newer.id).count()) === 0, 'the newer card not to take its place')
      await until(
        'the Inbox count to be what it was',
        async () => (await inboxBadge(page)) === waitingBefore,
      )
      await page.getByRole('tab', { name: /^Tasks/ }).click()

      // A new Task starts on the agent picked last. Pick the fixture again before this
      // computer stops, so later scenarios do not start on an offline computer.
      await newTask(page)
      await pickAgent(page, 'E2E fixture agent')
    } finally {
      await computer.stop()
    }
  },
}

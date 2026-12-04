// #4977: an agent asks for its computer with a `computer` card. The card shows that computer's
// desktop live, Take over hands the person its input, and I'm done hands it back and answers the
// card. The computer is a stand-in speaking the Mac host's protocol (fake-mac-screen-host.mjs).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { heldMisfit } from './computer-card-fit.ts'
import { artifacts, until } from './processes.ts'
import { startSecondComputer } from './second-computer.ts'
import { fixtureBundle } from './tunnel-scenarios.ts'
import {
  newTask,
  openComputers,
  pickAgent,
  pickInRow,
  send,
  settingButton,
  transcriptPost,
} from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const LABEL = 'E2E Studio'
const QUESTION = 'Sign in to the example dashboard'
const WITHDRAWN_LABEL = 'E2E Den'
const WITHDRAWN_QUESTION = 'Sign in to the example billing page'
const WITHDRAWN_NEXT = 'Sign in to the example billing page again'
const HOST = join(artifacts, 'fake-mac-screen-host-card')
const HOST_LOG = join(artifacts, 'fake-mac-screen-host-card.log')

/** The desktop's canvas in the card, once it shows the stand-in's colour bars. */
async function painted(page: Page, shown = QUESTION) {
  return page.evaluate((question) => {
    // The question is also marked where it is not on screen, so look in every copy.
    const canvas = [
      ...document.querySelectorAll(`[data-decision-question="${question}"] canvas`),
    ].find((each) => each instanceof HTMLCanvasElement && each.width === 1280 && each.clientWidth)

    if (!(canvas instanceof HTMLCanvasElement)) return false
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
    const colours = new Set<string>()

    for (let i = 0; i < pixels.length; i += 4 * 997)
      colours.add(`${String(pixels[i])},${String(pixels[i + 1])},${String(pixels[i + 2])}`)

    return colours.size >= 6
  }, shown)
}

const pointers = () =>
  existsSync(HOST_LOG) ? (readFileSync(HOST_LOG, 'utf8').match(/ pointer /gu)?.length ?? 0) : 0

/** Adds the fixture agent as Claude Code on the computer, then opens a Task there. */
async function newTaskOn(page: Page, label: string) {
  await openComputers(page)
  await page.getByRole('button', { name: `New runtime on ${label}` }).click()
  await page.getByRole('menuitem', { name: 'Claude Code', exact: true }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  // Claude Code offers its account, an API key or a Vault token first.
  await page
    .getByRole('button', { name: /^Claude account with subscription/u })
    .click({ timeout: 60_000 })
  const code = page.getByPlaceholder('Paste code')

  await code.waitFor({ timeout: 60_000 })
  await code.fill('e2e-code#e2e-state')
  await page.keyboard.press('Enter')
  await page.getByText(`Claude Code is ready on ${label}`).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByText('Back to app', { exact: true }).click()
  await newTask(page)
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(page, label, /^Claude Code/)
}

export const computerCardScenarios: Scenario[] = [
  {
    name: 'a computer card its agent withdrew says why it offers nothing to do, and releases its desktop',
    // The second Task's card may ask before the computer reports the screen it just opened. The
    // first may show as open until the withdrawal reaches it, and then closes its stream (#5809).
    expected: /\/runtime-desktop\/[^"]+","status":(?:404|499,"error_code":"client_closed")/u,
    run: async (page, stack) => {
      writeFileSync(
        HOST,
        `#!/bin/sh\nexec node ${JSON.stringify(resolve(import.meta.dirname, 'fake-mac-screen-host.mjs'))} "$@"\n`,
        { mode: 0o755 },
      )
      const computer = await startSecondComputer(stack, WITHDRAWN_LABEL, {
        runtimeDir: fixtureBundle(stack, 'computer-card-withdrawn'),
        env: { NUPHOS_E2E_MAC_SCREEN_HOST: HOST, NUPHOS_E2E_MAC_SCREEN_LOG: HOST_LOG },
      })

      try {
        await newTaskOn(page, WITHDRAWN_LABEL)
        const call = {
          label: 'Ask',
          category: 'computer',
          question: WITHDRAWN_QUESTION,
          body: 'The site wants a sign-in only you can do.',
        }

        // Asked and withdrawn in one turn, the call kept as a step as a real runtime keeps it.
        await send(
          page,
          `Ask it E2E_SHOWN E2E_CALL request_user_decision ${JSON.stringify(call)} E2E_RECHECK E2E_DELIVERY:computer-withdrawn`,
        )
        await page.getByText('ACK E2E_DELIVERY:computer-withdrawn').waitFor({ timeout: 60_000 })
        const card = page.locator(`[data-decision-question="${WITHDRAWN_QUESTION}"]:visible`)

        await card.getByText(`Computer · ${WITHDRAWN_LABEL}`).waitFor()
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await card
          .getByText('This question is no longer open. It was answered elsewhere or withdrawn.')
          .waitFor()
        await card.screenshot({ path: join(artifacts, 'computer-card-withdrawn.png') })
        await page.screenshot({ path: join(artifacts, 'computer-card-withdrawn-chat.png') })
        const offered = await card.getByRole('button', { name: /Take over|I.m done|Skip/u }).count()

        if (offered) throw new Error(`A withdrawn computer card offers ${String(offered)} buttons`)
        const screens = await card.locator('canvas, [role="status"]').count()

        if (screens)
          throw new Error(`A withdrawn computer card shows ${String(screens)} desktop views`)
        // Nothing to watch: no screen, and no request for one while the card stays on screen.
        const asked = await page.waitForRequest(/\/runtime-desktop\//u, { timeout: 5000 }).then(
          () => true,
          () => false,
        )

        if (asked) throw new Error('A withdrawn computer card still asks for the screen')

        // A second Task's open card on the same computer still gets its first frame.
        const next = { ...call, question: WITHDRAWN_NEXT }

        await newTask(page)
        await page.getByRole('button', { name: /^Runtime:/ }).click()
        await pickInRow(page, WITHDRAWN_LABEL, /^Claude Code/)
        await send(
          page,
          `Ask again E2E_CALL request_user_decision ${JSON.stringify(next)} E2E_DELIVERY:computer-next`,
        )
        await page.getByText('ACK E2E_DELIVERY:computer-next').waitFor({ timeout: 60_000 })
        await until('the second Task’s card to show the desktop', () =>
          painted(page, WITHDRAWN_NEXT),
        )
        await page.screenshot({ path: join(artifacts, 'computer-card-withdrawn-next-live.png') })

        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
      } finally {
        await computer.stop()
      }
    },
  },
  {
    name: 'a computer card shows its desktop live, Take over hands the person its input, and I’m done hands it back and answers',
    // The card's view may ask before the computer reports the screen it just opened.
    expected: /\/runtime-desktop\/[^"]+","status":404/u,
    run: async (page, stack) => {
      writeFileSync(
        HOST,
        `#!/bin/sh\nexec node ${JSON.stringify(resolve(import.meta.dirname, 'fake-mac-screen-host.mjs'))} "$@"\n`,
        { mode: 0o755 },
      )
      const computer = await startSecondComputer(stack, LABEL, {
        runtimeDir: fixtureBundle(stack, 'computer-card'),
        env: { NUPHOS_E2E_MAC_SCREEN_HOST: HOST, NUPHOS_E2E_MAC_SCREEN_LOG: HOST_LOG },
      })

      try {
        await newTaskOn(page, LABEL)
        const call = {
          label: 'Ask',
          category: 'computer',
          question: QUESTION,
          body: 'The site wants a sign-in only you can do.',
        }

        await send(
          page,
          `Ask it E2E_CALL request_user_decision ${JSON.stringify(call)} E2E_DELIVERY:computer-card`,
        )
        await page.getByText('ACK E2E_DELIVERY:computer-card').waitFor({ timeout: 60_000 })
        const card = page.locator(`[data-decision-question="${QUESTION}"]:visible`)

        // Live, never a stored picture: the card's own canvas paints from the computer.
        await until('the card to show the desktop live', () => painted(page))
        await card.getByText('Live', { exact: true }).waitFor()
        await card.screenshot({ path: join(artifacts, 'computer-card-1-live.png') })

        // Take over: the desktop fills the chat pane, and the person's pointer reaches it.
        await card.getByRole('button', { name: 'Take over' }).click()
        await page.getByText('You’re in control').waitFor()
        const before = pointers()
        const box = await card.locator('canvas').boundingBox()

        if (!box) throw new Error('The held desktop has no canvas on screen')
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.move(box.x + box.width / 3, box.y + box.height / 3)
        await until('a pointer event to reach the computer', async () => pointers() > before)
        await page.screenshot({ path: join(artifacts, 'computer-card-2-in-control.png') })
        const chatMisfit = await heldMisfit(card.last())

        if (chatMisfit) throw new Error(`Take over in a chat does not fill its view: ${chatMisfit}`)

        // #5828: another view in front hands the desktop back. The chat stays mounted out of
        // sight, and a desktop held there would leave the agent paused with nothing on screen.
        await page.getByRole('tab', { name: 'Inbox' }).click()
        await until(
          'the hidden chat to hand the desktop back',
          async () => (await page.getByText('You’re in control').count()) === 0,
        )

        // #5827: Take over from the Inbox fills the Inbox's view, not the whole window.
        await page.locator('[data-inbox-question]', { hasText: QUESTION }).first().click()
        const inboxCard = page.locator(`[data-decision-question="${QUESTION}"]:visible`).last()

        await until('the card in the Inbox to go live', () =>
          inboxCard.getByRole('button', { name: 'Take over' }).isEnabled(),
        )
        await inboxCard.getByRole('button', { name: 'Take over' }).click()
        await page.getByText('You’re in control').filter({ visible: true }).waitFor()
        const inboxMisfit = await heldMisfit(inboxCard)

        await page.screenshot({ path: join(artifacts, 'computer-card-3-inbox-in-control.png') })
        if (inboxMisfit)
          throw new Error(`Take over in the Inbox does not fill its view: ${inboxMisfit}`)

        // I'm done, under the held desktop: it is handed back and the question answered. The
        // fixture agent's call is no transcript part, so the card leaves with the open question
        // and the answer's row, back in the chat, says it was handed back.
        await page
          .getByRole('button', { name: 'I’m done' })
          .filter({ visible: true })
          .first()
          .click()
        await page.getByRole('tab', { name: 'Tasks' }).click()
        await page.getByText(/I.m done \(handed back after \S+\)/u).waitFor({ timeout: 30_000 })
        if ((await page.getByText('You’re in control').count()) > 0)
          throw new Error('The desktop is still held after I’m done')

        // #5557: in a Bot chat, Take over fills that chat's pane too, not the whole window, where
        // the transcript's faded edge cut it off.
        // With no Bot yet the Bots page offers New Bot; once there is one, it sits in the + menu.
        await page.getByRole('tab', { name: 'Bots' }).click()
        const firstBot = page.getByRole('button', { name: 'New Bot', exact: true })
        const add = page.getByRole('button', { name: 'New', exact: true })

        await until(
          'New Bot to be offered',
          async () => (await firstBot.isVisible()) || add.isVisible(),
        )
        if (await firstBot.isVisible()) await firstBot.click()
        else {
          await add.click()
          await page.getByRole('menuitem', { name: 'New Bot' }).click()
        }
        await page.getByRole('textbox', { name: 'Bot name' }).fill('E2E Card Bot')
        await page.getByRole('button', { name: 'Create', exact: true }).click()
        await transcriptPost(page, 'POSTED E2E_DELIVERY:missing').waitFor({ timeout: 60_000 })
        await (await settingButton(page, /^Runtime/u)).click()
        await pickInRow(page, LABEL, /^Claude Code/u)
        await send(
          page,
          `Ask it E2E_CALL request_user_decision ${JSON.stringify(call)} E2E_DELIVERY:bot-computer-card`,
        )
        const botCard = page.locator(`[data-decision-question="${QUESTION}"]:visible`).last()

        await until('the card in the Bot chat to go live', () =>
          botCard.getByRole('button', { name: 'Take over' }).isEnabled(),
        )
        await botCard.getByRole('button', { name: 'Take over' }).click()
        await page.getByText('You’re in control').waitFor()
        const misfit = await heldMisfit(botCard)

        await page.screenshot({ path: join(artifacts, 'computer-card-4-bot-in-control.png') })
        if (misfit) throw new Error(`Take over in a Bot chat does not fill its pane: ${misfit}`)
        await page.getByRole('button', { name: 'I’m done' }).first().click()
        // A Bot chat also renders a hidden copy of the answer, so wait for the one on screen.
        await page
          .getByText(/I.m done \(handed back after \S+\)/u)
          .filter({ visible: true })
          .first()
          .waitFor({ timeout: 30_000 })

        // A new Task starts on the agent picked last. Pick the fixture again before this
        // computer stops, so later scenarios do not start on an offline computer.
        await newTask(page)
        await pickAgent(page, 'E2E fixture agent')
      } finally {
        await computer.stop()
      }
    },
  },
]

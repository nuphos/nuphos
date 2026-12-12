// #6764: a question card in a chat asks for an optional reason before it is dismissed, as the
// Inbox's does, and the agent that asked is told it. Through the real app, backend and agent.
import { agentEvents } from './agent-log.ts'
import { must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const field = (page: Page) => page.getByRole('textbox', { name: 'Reason (optional)' }).last()

/** Checks the reason field's limit and shows the page in both themes. */
async function checkReason(page: Page, shot: string) {
  const wasDark = await page.evaluate(() => document.documentElement.classList.contains('dark'))

  must(
    (await field(page).getAttribute('maxlength')) === '1000',
    'the reason to be limited to 1,000 characters',
  )
  for (const theme of ['light', 'dark']) {
    await page.evaluate((name) => {
      document.documentElement.classList.toggle('dark', name === 'dark')
      document.documentElement.classList.toggle('light', name === 'light')
    }, theme)
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${artifacts}/${shot}-${theme}.png` })
  }
  await page.evaluate((dark) => {
    document.documentElement.classList.toggle('dark', dark)
    document.documentElement.classList.toggle('light', !dark)
  }, wasDark)
}

/** Clicks the Dismiss that opens the reason field. */
async function openReason(page: Page, shot: string) {
  await page.getByRole('button', { name: 'Dismiss', exact: true }).last().click()
  await field(page).waitFor()
  await checkReason(page, shot)
}

const dismissedWith = (stack: Parameters<typeof agentEvents>[0], marker: string) =>
  agentEvents(stack).filter((event) => event === `dismissed ${marker}`).length

export const chatDismissScenarios: Scenario[] = [
  {
    name: "dismiss a question's card in a Task chat with a reason, and the agent is told why",
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Ask me E2E_ASK E2E_DELIVERY:chat-reason')
      await page.getByText('ACK E2E_DELIVERY:chat-reason').waitFor()
      await openReason(page, 'chat-card-reason')
      // Esc puts the field away without dismissing.
      await field(page).press('Escape')
      await field(page).waitFor({ state: 'detached' })
      must(dismissedWith(stack, 'E2E_DELIVERY:chat-reason') === 0, 'Esc to leave the question open')
      await openReason(page, 'chat-card-reason-again')
      await field(page).fill('E2E_DELIVERY:chat-reason-typed')
      await page.keyboard.press('Enter')
      await until('the agent to be told why', async () =>
        agentEvents(stack).includes('dismissed E2E_DELIVERY:chat-reason-typed'),
      )
    },
  },
  {
    // The prompt names no marker when there is no reason, so the fixture logs it as missing.
    name: 'dismiss a question in a Task chat with no reason, and the agent is told none',
    run: async (page, stack) => {
      const before = dismissedWith(stack, 'E2E_DELIVERY:missing')

      await newTask(page)
      await send(page, 'Ask me E2E_ASK E2E_DELIVERY:chat-empty')
      await page.getByText('ACK E2E_DELIVERY:chat-empty').waitFor()
      await openReason(page, 'chat-card-empty')
      await field(page).fill('   ')
      await page.keyboard.press('Enter')
      await until(
        'the agent to be told, with no reason',
        async () => dismissedWith(stack, 'E2E_DELIVERY:missing') > before,
      )
    },
  },
  {
    name: "dismiss a secret request's card in a Task chat with a reason, and the agent is told why",
    run: async (page, stack) => {
      await newTask(page)
      await send(page, 'Ask me E2E_ASK_SECRET E2E_DELIVERY:chat-secret')
      await page.getByText('ACK E2E_DELIVERY:chat-secret').waitFor()
      await page.getByRole('button', { name: 'Send securely' }).last().waitFor()
      await openReason(page, 'chat-secret-reason')
      await field(page).fill('E2E_DELIVERY:chat-secret-typed')
      await page.keyboard.press('Enter')
      await until('the agent to be told why the secret is not coming', async () =>
        agentEvents(stack).includes('dismissed E2E_DELIVERY:chat-secret-typed'),
      )
    },
  },
]

// In the E2E Bot's chat, where its Gmail Connect card has no Dismiss of its own.
async function dismissFromLink(page: Page, marker: string) {
  await page.getByRole('tab', { name: /^Bots/ }).click()
  await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
  await page.locator('[aria-placeholder="Message E2E Bot"]').waitFor()
  await send(page, `Read the support mail E2E_ASK_PERSONAL:gmail E2E_DELIVERY:${marker}`)
  const link = page.getByRole('button', { name: 'Dismiss question' }).last()

  await link.waitFor()
  await link.click()
  await field(page).waitFor()
  await checkReason(page, `bot-chat-${marker}`)
}

export const botChatDismissScenarios: Scenario[] = [
  {
    name: "dismiss a Bot chat's Connect card with a reason from its link, and the Bot is told why",
    run: async (page, stack) => {
      await dismissFromLink(page, 'bot-link')
      await field(page).fill('E2E_DELIVERY:bot-link-typed')
      await page.keyboard.press('Enter')
      await until('the Bot to be told why', async () =>
        agentEvents(stack).includes('dismissed E2E_DELIVERY:bot-link-typed'),
      )
    },
  },
  {
    name: "dismiss a Bot chat's Connect card from its link with no reason, and the Bot is told none",
    run: async (page, stack) => {
      const before = dismissedWith(stack, 'E2E_DELIVERY:missing')

      await dismissFromLink(page, 'bot-empty')
      await page.keyboard.press('Enter')
      await until(
        'the Bot to be told, with no reason',
        async () => dismissedWith(stack, 'E2E_DELIVERY:missing') > before,
      )
    },
  },
]

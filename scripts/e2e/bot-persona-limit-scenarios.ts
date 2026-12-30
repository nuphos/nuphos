// #7603: in Bot details, a personality that would push the instructions past the limit is
// disabled with its excess, and becomes available once the instructions are shortened.
import { join } from 'node:path'

import { artifacts } from './processes.ts'
import { setBotDetails } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

async function call<T>(stack: Stack, method: string, path: string, body: object): Promise<T> {
  const response = await fetch(stack.apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ teamId: stack.teamId, ...body }),
  })

  if (!response.ok) throw new Error(`${method} ${path} answered ${String(response.status)}`)

  return (await response.json()) as T
}

export const botPersonaLimitScenarios: Scenario[] = [
  {
    name: 'Bot details disable a personality that would exceed the instructions limit, and frees it once they are shorter',
    run: async (page, stack) => {
      const bot = await call<{ sessionId: string }>(stack, 'POST', '/agent/bots', {
        title: 'Long Rules Bot',
        avatar: '07-ada',
        agentRuntime: 'claude-code',
      })

      // About 6,000 characters: Concise still fits, Cheeky does not.
      await call(stack, 'PATCH', `/agent/conversations/${bot.sessionId}/instructions`, {
        instructions: 'Keep every answer short. '.repeat(240),
      })
      await page.getByRole('tab', { name: /^Bots/ }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'Long Rules Bot' }).first().click()
      await page.locator('[aria-placeholder="Message Long Rules Bot"]').waitFor()
      await setBotDetails(page, true)
      const panel = page.getByRole('complementary', { name: 'Bot details' })
      const instructions = panel.getByRole('textbox', { name: 'Instructions' })
      const options = async () => {
        await panel.getByRole('combobox', { name: 'Personality' }).click()
        await page.getByRole('option', { name: /Concise/ }).waitFor()
      }
      const cheeky = page.getByRole('option', { name: /Cheeky/ })

      await options()
      await cheeky.getByText(/characters over the limit/).waitFor()
      if ((await cheeky.getAttribute('aria-disabled')) !== 'true')
        throw new Error('Cheeky should be disabled')
      if (
        (await page.getByRole('option', { name: /Concise/ }).getAttribute('aria-disabled')) ===
        'true'
      )
        throw new Error('Concise should stay available')
      await page.evaluate(() => document.documentElement.classList.replace('dark', 'light'))
      await page.screenshot({ path: join(artifacts, 'bot-persona-limit-disabled.png') })
      await page.keyboard.press('Escape')

      const rewrite = (next: string) =>
        call(stack, 'PATCH', `/agent/conversations/${bot.sessionId}/instructions`, {
          instructions: next,
        })

      // A write from elsewhere reaches the open panel with the next listing.
      await rewrite('Rewritten elsewhere.')
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Instructions"]')
            ?.value === 'Rewritten elsewhere.',
      )
      await instructions.fill('Keep every answer short.')
      // Once edited, a later write does not replace the text; the list polls every 10 s.
      await rewrite('Rewritten again.')
      await page.waitForTimeout(12_000)
      if ((await instructions.inputValue()) !== 'Keep every answer short.')
        throw new Error("A newer listing replaced the owner's edit")
      // Leaving the box saves it, and the styles are read again for the shorter text.
      await instructions.blur()
      await options()
      await cheeky.waitFor()
      if ((await cheeky.getAttribute('aria-disabled')) === 'true')
        throw new Error('Cheeky should be available after shortening')
      await page.screenshot({ path: join(artifacts, 'bot-persona-limit-enabled.png') })
      await page.keyboard.press('Escape')
    },
  },
]

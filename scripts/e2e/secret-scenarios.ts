// #3474: a secret request's card in a chat could only be answered with the secret.
import { agentEvents } from './agent-log.ts'
import { must } from './binding-access-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { newTask, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Locator, Page } from 'playwright-core'

type VaultApi = {
  vaultStatus: () => Promise<{ thisDeviceId: string | null }>
  vaultEnroll: () => Promise<unknown>
  vaultItems: () => Promise<{ name: string; deviceIds: string[] }[]>
  vaultGet: (name: string) => Promise<string>
  vaultSet: (
    name: string,
    value: string,
    deviceIds: string[],
    updatedAt: string | null,
  ) => Promise<void>
  vaultDelete: (name: string) => Promise<void>
  vaultRemoveDevice: (deviceId: string) => Promise<void>
}

/** Asks for the fixture's secret in a new Task, and types a fictional value into its card. */
async function secretCard(page: Page, marker: string, value: string) {
  await newTask(page)
  await send(page, `Ask me E2E_ASK_SECRET E2E_DELIVERY:${marker}`)
  await page.getByText(`ACK E2E_DELIVERY:${marker}`).waitFor()
  const card = page.locator('[data-tool-call-id]:visible').filter({ hasText: 'E2E_API_KEY' }).last()

  await card.getByLabel('E2E_API_KEY').fill(value)

  return card
}

const sendButton = (card: Locator) => card.getByRole('button', { name: 'Send securely' })

export const secretScenarios: Scenario[] = [
  {
    // The Inbox's Dismiss for a secret is in inbox-scenarios.ts; this is the card in the chat.
    name: 'a secret request is dismissed on its card in the chat, and the agent gets no value',
    run: async (page, stack) => {
      const dismissals = () =>
        agentEvents(stack).filter((event) => event.startsWith('dismissed')).length

      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      await newTask(page)
      await send(page, 'Ask me E2E_ASK_SECRET E2E_DELIVERY:secret-chat')
      await page.getByText('ACK E2E_DELIVERY:secret-chat').waitFor()
      const card = page
        .locator('[data-tool-call-id]:visible')
        .filter({ hasText: 'E2E_API_KEY' })
        .last()
      const dismiss = card.getByRole('button', { name: 'Dismiss', exact: true })

      await dismiss.waitFor()
      await card.screenshot({ path: `${artifacts}/secret-card-dismiss.png` })
      const before = dismissals()

      await dismiss.click()
      // #6764: the reason is optional; Enter dismisses without one.
      await page.keyboard.press('Enter')
      await page
        .getByText(/was dismissed by .*: no answer is coming/)
        .last()
        .waitFor()
      await until(
        'the agent to be told the secret is not coming',
        async () => dismissals() === before + 1,
      )
      await page.screenshot({ path: `${artifacts}/secret-card-dismissed.png` })
    },
  },
  {
    // #9665: a secret typed into the card had to be typed again to keep it in the Vault.
    name: 'a secret typed into its card is also saved to the Vault, only when ticked',
    // The name taken on purpose below.
    expected: /"path":"\/vault\/items\/E2E_API_KEY","status":409,"error_code":"vault_item_changed"/,
    run: async (page) => {
      const value = 'fictional-e2e-value'
      const keep = 'Also save to my Vault'
      const items = () =>
        page.evaluate(() => (window as unknown as { api: VaultApi }).api.vaultItems())
      const theme = (name: 'light' | 'dark') =>
        page.evaluate((next) => {
          document.documentElement.classList.remove('light', 'dark')
          document.documentElement.classList.add(next)
        }, name)
      const card = await secretCard(page, 'secret-vault', value)
      const submit = sendButton(card)

      // This computer is not in the vault: the card says so, and sending still works unticked.
      await theme('light')
      await card.getByText(keep).click()
      await card.getByText(/Add this computer to your vault in Settings/).waitFor()
      must(await submit.isDisabled(), 'a ticked card to wait for the vault')
      await card.screenshot({ path: `${artifacts}/secret-vault-not-added.png` })
      await card.getByText(keep).click()
      must(await submit.isEnabled(), 'an unticked card to send without the vault')

      await page.evaluate(() => (window as unknown as { api: VaultApi }).api.vaultEnroll())
      await page.reload()
      const added = await secretCard(page, 'secret-vault-added', value)

      await added.getByText(keep).click()
      await added.getByLabel('Vault item name').waitFor()
      for (const name of ['dark', 'light'] as const) {
        await theme(name)
        await added.screenshot({
          path: `${artifacts}/secret-vault-${name}.png`,
          animations: 'disabled',
        })
      }

      // Another app takes the name first, so the save fails: the card says where the value is.
      await until('the ticked card can be sent', () => sendButton(added).isEnabled())
      await page.evaluate(async () => {
        const { api } = window as unknown as { api: VaultApi }
        const { thisDeviceId } = await api.vaultStatus()

        await api.vaultSet('E2E_API_KEY', 'fictional-e2e-earlier', [thisDeviceId ?? ''], null)
      })
      await sendButton(added).click()
      await added.getByText(/could not be saved to your Vault/).waitFor()
      await added.getByText(/already has an item with this name/).waitFor()
      await added.screenshot({ path: `${artifacts}/secret-vault-failed.png` })
      must(
        (await page.getByText('Saved on the runtime').count()) === 0,
        'the card to stay open when the Vault refuses',
      )
      await added.getByLabel('Vault item name').fill('E2E_API_KEY_CARD')
      await sendButton(added).click()
      await page.getByText('Saved on the runtime and in your Vault.').last().waitFor()
      await page.screenshot({ path: `${artifacts}/secret-vault-saved.png` })
      const saved = await page.evaluate(async () => {
        const { api } = window as unknown as { api: VaultApi }

        return {
          items: await api.vaultItems(),
          value: await api.vaultGet('E2E_API_KEY_CARD'),
          earlier: await api.vaultGet('E2E_API_KEY'),
          device: (await api.vaultStatus()).thisDeviceId,
        }
      })

      must(saved.value === value, 'the Vault to hold the value typed into the card')
      must(saved.earlier === 'fictional-e2e-earlier', 'the item already there to be kept')
      must(
        JSON.stringify(saved.items.find(({ name }) => name === 'E2E_API_KEY_CARD')?.deviceIds) ===
          JSON.stringify([saved.device]),
        'one new item only this computer can read',
      )
      must(
        !(await page.locator('body').innerText()).includes(value),
        'the value to appear nowhere in the conversation',
      )

      // A second ask: the name is taken, and left unticked nothing more is saved.
      const again = await secretCard(page, 'secret-vault-taken', 'fictional-e2e-second')

      await again.getByText(keep).click()
      await again.getByText(/already has an item with this name/).waitFor()
      must(await sendButton(again).isDisabled(), 'a taken name to be changed first')
      await again.screenshot({ path: `${artifacts}/secret-vault-taken.png` })
      await again.getByText(keep).click()
      await sendButton(again).click()
      await page.getByText('Saved on the runtime.').last().waitFor()
      must((await items()).length === 2, 'an unticked secret to stay out of the Vault')

      // Leaves the account without a vault, as the scenarios after this one expect.
      await page.evaluate(async () => {
        const { api } = window as unknown as { api: VaultApi }
        const { thisDeviceId } = await api.vaultStatus()

        await api.vaultDelete('E2E_API_KEY')
        await api.vaultDelete('E2E_API_KEY_CARD')
        if (thisDeviceId) await api.vaultRemoveDevice(thisDeviceId)
      })
    },
  },
  {
    // #4029: a credential question with options had no Other…, only its options.
    name: 'a credential question with options is answered in words with Other…',
    run: async (page) => {
      await page.evaluate(() => {
        document.documentElement.classList.remove('dark')
        document.documentElement.classList.add('light')
      })
      await newTask(page)
      await send(page, 'Ask me E2E_ASK_CREDENTIAL E2E_DELIVERY:credential-ask')
      await page.getByText('ACK E2E_DELIVERY:credential-ask').waitFor()
      await page.getByRole('button', { name: 'Other…' }).last().click()
      await page.getByLabel('Your answer').last().fill('E2E_DELIVERY:credential-words')
      await page.screenshot({ path: `${artifacts}/credential-question-other.png` })
      await page.keyboard.press('Enter')
      await page.getByText('ACK E2E_DELIVERY:credential-words').waitFor()
    },
  },
]

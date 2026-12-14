// Who the Desktop is signed in as, for the first-run shots (docs-first-run.ts): no one, the
// newcomer who gets the onboarding (seed-guests.ts), or the owner. `desk` signs the owner back
// in after each of them, as every other shot starts signed in as the owner.
import { signInCode, until } from '../e2e/processes.ts'

import { test as base } from './fixtures.ts'
import { t } from './i18n.ts'
import { guests } from './seed-guests.ts'
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

type Account = { key: string; active: boolean; userInfo?: { email?: string } }

/** As much of the Desktop's preload API (window.api) as the shots use. */
type Desktop = {
  authListAccounts: () => Account[]
  authSwitchAccount: (key: string) => void
  authSignOutAllAccounts: () => void
  authEmailRequestCode: (email: string) => void
  authEmailVerifyCode: (email: string, code: string) => void
  authSetAIConsent: (accepted: boolean) => void
}

export class Desk {
  constructor(
    readonly page: Page,
    private readonly scale: number,
  ) {}

  /** Signed out of every account, on the sign-in screen as a first launch shows it. */
  async signOut() {
    await this.reloadsWith(async () => this.call('authSignOutAllAccounts'))
    await this.page.locator('input[type=email]').waitFor()
  }

  /** On the sign-in screen: asks for a code for `email`, up to the screen that takes it. */
  async requestCode(email: string) {
    const used = signInCode(email)

    await this.page.locator('input[type=email]').fill(email)
    await this.page.locator('input[type=email]').press('Enter')
    await until('a new sign-in code', async () => signInCode(email) !== used)
    await this.page.getByText(email, { exact: true }).waitFor()
  }

  /** Enters the code the backend logged for `email`; the sixth digit submits it. */
  async enterCode(email: string) {
    await this.page
      .locator('input[placeholder="000000"]')
      .first()
      .fill(signInCode(email) ?? '')
  }

  /** Signed in as the newcomer, who has agreed to the AI notice or not, in the onboarding. */
  async asNewcomer({ agreed }: { agreed: boolean }) {
    const { email } = guests.newcomer
    const account = await this.account(email)

    if (account) {
      await this.reloadsWith(async () => this.call('authSwitchAccount', account.key))
    } else {
      // Signing in to one more account, as Add account does, switches the window to it.
      const used = signInCode(email)

      await this.call('authEmailRequestCode', email)
      await until('a new sign-in code', async () => signInCode(email) !== used)
      await this.reloadsWith(async () =>
        this.call('authEmailVerifyCode', email, signInCode(email) ?? ''),
      )
    }
    // The answer is the account's, kept by the backend, so each shot says which it needs.
    await this.call('authSetAIConsent', agreed)
    await this.page.reload({ waitUntil: 'load' })
    await this.checkScale()
  }

  /** Signed in as the owner again, from wherever the test left the window. */
  async asOwner() {
    const { email } = scene.owner
    const account = await this.account(email)

    if (account && !account.active)
      await this.reloadsWith(async () => this.call('authSwitchAccount', account.key))
    if (!account) {
      // Signed out, perhaps halfway through signing in as someone else.
      await this.page.reload({ waitUntil: 'load' })
      await this.requestCode(email)
      await this.enterCode(email)
    }
    await this.page.getByRole('button', { name: t('Search'), exact: true }).waitFor()
  }

  private async account(email: string) {
    const accounts = await this.call('authListAccounts')

    return accounts.find((each) => each.userInfo?.email === email)
  }

  /** Calls `method` of the Desktop's preload API in the window. */
  private async call<K extends keyof Desktop>(method: K, ...args: Parameters<Desktop[K]>) {
    const result = await this.page.evaluate(
      async ({ name, params }) => {
        const api = (window as unknown as { api: Record<string, (...each: unknown[]) => unknown> })
          .api

        return api[name]?.(...params)
      },
      { name: method, params: args as unknown[] },
    )

    return result as ReturnType<Desktop[K]>
  }

  /** Runs an account change, after which the main process reloads the window as the new one. */
  private async reloadsWith(change: () => Promise<unknown>) {
    const loaded = this.page.waitForEvent('load', { timeout: 60_000 })

    await change().catch((error: unknown) => {
      // The reload may end the call that started it before it answers.
      if (!String(error).includes('Execution context was destroyed')) throw error
    })
    await loaded
    await this.checkScale()
  }

  /** The window's scale outlives a reload; this fails the shot should it ever not. */
  private async checkScale() {
    const dpr = await this.page.evaluate(() => window.devicePixelRatio)

    if (dpr !== this.scale)
      throw new Error(`The window's device scale is ${String(dpr)}, not ${String(this.scale)}`)
  }
}

export const test = base.extend<{ desk: Desk }>({
  desk: async ({ app }, use, testInfo) => {
    const desk = new Desk(app, (testInfo.project.metadata as { scale: number }).scale)

    await use(desk)
    await desk.asOwner()
  },
})

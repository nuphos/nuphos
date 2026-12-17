// `node --experimental-strip-types scripts/e2e/run-onboarding-locate.ts`: on the onboarding
// runtime step, a Claude Code that is not on PATH is located by hand. A file that is not the
// command shows the error toast; the right one moves the card to Ready.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { startDesktop } from './desktop.ts'
import { artifacts, stopAll } from './processes.ts'
import { startStack } from './stack.ts'

import type { Desktop } from './desktop.ts'
import type { Page } from 'playwright-core'

let desktop: Desktop | undefined
let failed = false

/** What the person sees at this step, once anything fading in has settled. */
async function shot(page: Page, name: string) {
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${artifacts}/onboarding-locate-${name}.png` })
}

/** A `claude` outside PATH that is signed in. */
const CLAUDE = `#!/usr/bin/env node
const args = process.argv.slice(2)

if (args.includes('--version')) console.log('2.1.326 (Claude Code)')
else if (args.includes('status'))
  console.log(args.includes('--json') ? JSON.stringify({ loggedIn: true }) : 'Logged in')
`

async function signIn(page: Page, stack: Awaited<ReturnType<typeof startStack>>) {
  const email = `e2e-locate-${String(Date.now())}@example.com`

  await page.evaluate(() => localStorage.setItem('nuphos.locale', 'en'))
  await page.reload()
  await page.locator('input[type=email]').fill(email)
  await page.getByRole('button', { name: 'Continue with email' }).click()
  await page.getByText('Enter the 6-digit code').waitFor()
  await page.locator('input[placeholder="000000"]').fill(stack.signInCode(email) ?? '')
  await page.getByRole('button', { name: 'Agree and continue' }).click()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByText('Your Bots work with runtimes', { exact: true }).waitFor()
}

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack()
  const elsewhere = join(artifacts, 'elsewhere')
  const claude = join(elsewhere, 'claude')
  const notACommand = join(elsewhere, 'notes.txt')

  mkdirSync(elsewhere, { recursive: true })
  writeFileSync(claude, CLAUDE)
  chmodSync(claude, 0o755)
  writeFileSync(notACommand, 'not a command\n')

  // The first run picks a file that is not the command, the second the real one.
  for (const [pick, right] of [
    [notACommand, false],
    [claude, true],
  ] as const) {
    desktop = await startDesktop(stack.apiUrl, {
      name: right ? 'desktop-right' : 'desktop',
      env: { NUPHOS_E2E_PICK_FILE: pick },
    })
    const { page } = desktop

    page.setDefaultTimeout(30_000)
    await signIn(page, stack)
    await page.evaluate(() => (window as unknown as { onboardingSetup: () => void }).onboardingSetup())
    await page.getByText(/Connect runtimes on this (Mac|computer)/).waitFor()

    const card = page
      .locator('div.rounded-xl')
      .filter({ has: page.getByText('Claude Code', { exact: true }) })
      .last()

    await card.getByRole('button', { name: /^Locate/ }).waitFor()
    await card.getByRole('button', { name: 'Install Claude Code' }).waitFor()
    await card.getByRole('button', { name: 'Check again' }).waitFor()
    if (!right) {
      await shot(page, '1-not-installed')
      await card.getByRole('button', { name: /^Locate/ }).click()
      await page.getByText('Could not use that file').first().waitFor()
      await shot(page, '2-wrong-file')
      console.log('PASS a file that is not the command shows the error')
    } else {
      await card.getByRole('button', { name: /^Locate/ }).click()
      await card.getByRole('button', { name: 'Sign in' }).waitFor({ timeout: 60_000 })
      await card.getByText('Not installed').waitFor({ state: 'detached' })
      await shot(page, '3-found')
      console.log('PASS the located command is found and Claude Code leaves Not installed')
    }
    await desktop.close(false)
    desktop = undefined
  }
} catch (error) {
  failed = true
  console.error(error)
  if (desktop) await desktop.page.screenshot({ path: `${artifacts}/onboarding-locate-failed.png` })
  console.error(`FAIL: logs and the last screenshot are in ${artifacts}`)
} finally {
  await desktop?.close(failed)
  await stopAll()
}
process.exit(failed ? 1 : 0)

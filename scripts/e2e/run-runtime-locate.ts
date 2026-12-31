// `node --experimental-strip-types scripts/e2e/run-runtime-locate.ts`: on the Runtimes page, an
// Antigravity that is not on PATH is located by hand, and while its sign-in check gives no answer
// the row says so and offers Check again.
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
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
  await page.screenshot({ path: `${artifacts}/runtime-locate-${name}.png` })
}

const group = (page: Page, title: string) => page.getByRole('list', { name: title, exact: true })

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({ boxes: true, freeBox: true })
  const elsewhere = join(artifacts, 'elsewhere')
  const agy = join(elsewhere, 'agy')

  mkdirSync(elsewhere, { recursive: true })
  copyFileSync(join(import.meta.dirname, 'fixture-agy-locate.mjs'), agy)
  chmodSync(agy, 0o755)

  desktop = await startDesktop(stack.apiUrl, { env: { NUPHOS_E2E_PICK_FILE: agy } })
  const { page } = desktop
  const email = `e2e-locate-${String(Date.now())}@example.com`

  page.setDefaultTimeout(30_000)
  await page.evaluate(() => localStorage.setItem('nuphos.locale', 'en'))
  await page.reload()
  await page.locator('input[type=email]').fill(email)
  await page.getByRole('button', { name: 'Continue with email' }).click()
  await page.getByText('Enter the 6-digit code').waitFor()
  await page.locator('input[placeholder="000000"]').fill(stack.signInCode(email) ?? '')
  await page.getByRole('button', { name: 'Agree and continue' }).click()
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByText('Your Bots work with runtimes', { exact: true }).waitFor()

  // Antigravity is not on PATH or where its installer puts it, so it is offered with Locate.
  const missing = group(page, 'Not installed')
  const row = (list: ReturnType<typeof group>) =>
    list.getByRole('listitem').filter({ hasText: 'Antigravity' })

  await row(missing).getByRole('button', { name: 'Locate…' }).waitFor()
  await shot(page, '1-not-installed')

  // The picked file runs, so the row moves to Installed; its sign-in check gave no answer.
  await row(missing).getByRole('button', { name: 'Locate…' }).click()
  const installed = group(page, 'Installed')

  await row(installed).getByText('Could not tell if it is signed in').waitFor({ timeout: 60_000 })
  await shot(page, '2-unknown')

  // Once it can tell, Check again moves it to Ready.
  writeFileSync(join(elsewhere, 'signed-in'), '')
  await row(installed).getByRole('button', { name: 'Check again' }).click()
  await row(group(page, 'Ready to use')).waitFor({ timeout: 60_000 })
  await shot(page, '3-ready')
  console.log('PASS Antigravity is located by hand and checked again')
} catch (error) {
  failed = true
  console.error(error)
  if (desktop) await desktop.page.screenshot({ path: `${artifacts}/runtime-locate-failed.png` })
  console.error(`FAIL: logs and the last screenshot are in ${artifacts}`)
} finally {
  await desktop?.close(failed)
  await stopAll()
}
process.exit(failed ? 1 : 0)

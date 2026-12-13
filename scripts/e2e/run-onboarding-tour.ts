// `node --experimental-strip-types scripts/e2e/run-onboarding-tour.ts`: a new account walks the first-run
// tour: installs Claude Code from the Runtimes page (fixture-install.sh, no vendor download), signs
// it in, and starts its first Bot on it, with OpenCode on the free computer offered beside it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

import { startDesktop } from './desktop.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { DESKTOP_DIR } from './second-computer.ts'
import { startStack } from './stack.ts'

import type { Desktop } from './desktop.ts'
import type { Page } from 'playwright-core'

const CLAUDE = 'Claude Code'
let desktop: Desktop | undefined
let failed = false

/** What the person sees at this step, once anything fading in has settled. */
async function shot(page: Page, name: string) {
  await page.waitForTimeout(600)
  await page.screenshot({ path: `${artifacts}/onboarding-tour-${name}.png` })
}

/** The Install buttons and rows of the group headed `title`. */
const group = (page: Page, title: string) => page.getByRole('list', { name: title, exact: true })

try {
  console.log(`Artifacts: ${artifacts}`)
  // A free computer is on offer, so the tour claims it; no instabox machine ever starts here.
  const stack = await startStack({ boxes: true, freeBox: true })

  desktop = await startDesktop(stack.apiUrl)
  const { page } = desktop
  const email = `e2e-tour-${String(Date.now())}@example.com`

  page.setDefaultTimeout(30_000)
  await page.evaluate(() => localStorage.setItem('nuphos.locale', 'en'))
  await page.reload()
  await page.locator('input[type=email]').fill(email)
  await page.getByRole('button', { name: 'Continue with email' }).click()
  await page.getByText('Enter the 6-digit code').waitFor()
  await page.locator('input[placeholder="000000"]').fill(stack.signInCode(email) ?? '')
  await page.getByRole('button', { name: 'Agree and continue' }).click()

  // Page 1, then the Runtimes page: no agent CLI is on this computer's PATH.
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await page.getByText('Your Bots work with runtimes', { exact: true }).waitFor()
  const missing = group(page, 'Not installed')

  await missing.waitFor()
  const claude = missing.getByRole('listitem').filter({ hasText: CLAUDE })

  await claude.getByRole('button', { name: 'Install', exact: true }).waitFor()
  assert.equal(await group(page, 'Ready to use').count(), 0)
  await shot(page, '1-runtimes-not-installed')

  // Install runs the installer through the app's own IPC; the row moves to "sign in needed".
  await claude.getByRole('button', { name: 'Install', exact: true }).click()
  await claude.getByRole('button', { name: 'Installing…' }).waitFor()
  await shot(page, '2-installing')
  const needsSignIn = group(page, 'Installed, sign in needed')

  await needsSignIn.getByRole('listitem').filter({ hasText: CLAUDE }).waitFor({
    timeout: 90_000,
  })
  assert.equal(
    await missing.getByRole('listitem').filter({ hasText: CLAUDE }).count(),
    0,
    'an installed runtime to leave the Not installed group',
  )
  await shot(page, '3-installed-sign-in-needed')

  // Sign in as the person does: Claude's authorize page is never opened, its code is typed in.
  await needsSignIn
    .getByRole('listitem')
    .filter({ hasText: CLAUDE })
    .getByRole('button', { name: 'Sign in' })
    .click()
  // Claude Code offers its account, an API key or a Vault token first.
  await page
    .getByRole('button', { name: /^Claude account with subscription/u })
    .click({ timeout: 60_000 })
  const code = page.getByPlaceholder('Paste code')

  await code.waitFor({ timeout: 60_000 })
  await code.fill('e2e-code#e2e-state')
  await page.keyboard.press('Enter')
  await group(page, 'Ready to use')
    .getByRole('listitem')
    .filter({ hasText: CLAUDE })
    .waitFor({ timeout: 60_000 })
  await shot(page, '4-ready')

  // Next: the free computer, claimed; the Bot switch; tools; notifications; the first Bot.
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByRole('button', { name: 'Claim computer' }).click()
  const botName = page.getByRole('textbox', { name: 'Bot name' })

  for (let step = 0; step < 6 && !(await botName.isVisible()); step++) {
    const forward = page
      .getByRole('button', { name: /^(Next|Continue|Skip)$/u })
      .filter({ visible: true })
      .first()

    await forward.waitFor({ timeout: 20_000 }).catch(() => null)
    if (await botName.isVisible()) break
    await forward.click()
    await page.waitForTimeout(400)
  }
  await botName.waitFor()

  // This computer's runtime first, then OpenCode on the free computer, named "Computer 1".
  const picker = page.getByRole('button', { name: /^Runtime: / })

  await picker.waitFor()
  assert.equal(await picker.getAttribute('aria-label'), `Runtime: ${CLAUDE}`)
  await picker.click()
  await page.getByRole('menuitem', { name: CLAUDE, exact: true }).waitFor()
  await page.getByRole('menuitem', { name: 'OpenCode', exact: true }).waitFor()
  await page.getByText('Computer 1', { exact: true }).waitFor()
  await shot(page, '5-first-bot-runtime-menu')
  // Picking OpenCode (Computer 1) changes the chip; picking Claude Code returns to this computer.
  await page.getByRole('menuitem', { name: 'OpenCode', exact: true }).click()
  assert.equal(await picker.getAttribute('aria-label'), 'Runtime: OpenCode')
  await picker.click()
  await page.getByRole('menuitem', { name: CLAUDE, exact: true }).click()
  assert.equal(await picker.getAttribute('aria-label'), `Runtime: ${CLAUDE}`)

  await botName.fill('Tour Bot')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('button', { name: 'New Bot', exact: true }).waitFor({ timeout: 90_000 })

  // The Bot was started on this computer's Claude Code, not the free computer.
  const pinned = (): { agentRuntime?: string; runtimeId?: string } | undefined => {
    const out = execFileSync(
      'bun',
      [
        '-e',
        `const { MongoClient } = await import('mongodb')
const m = await new MongoClient(process.argv[1]).connect()
const row = await m.db('nuphos_e2e').collection('agent_conversations').findOne({ title: 'Tour Bot' })
console.log(JSON.stringify(row ? { agentRuntime: row.agentRuntime, runtimeId: row.runtimeId } : null))
await m.close()`,
        stack.mongoUri,
      ],
      { cwd: join(DESKTOP_DIR, '..', 'backend'), encoding: 'utf8' },
    )

    return (JSON.parse(out.trim().split('\n').at(-1) ?? 'null') ?? undefined) as
      { agentRuntime?: string; runtimeId?: string } | undefined
  }

  await until('the first Bot to be saved', async () => pinned() !== undefined)
  assert.equal(pinned()?.agentRuntime, 'claude-code')
  assert.ok(!String(pinned()?.runtimeId).endsWith('_opencode'), 'the Bot not to run on the Box')
  await shot(page, '6-team-with-first-bot')
  console.log('PASS the tour installs Claude Code, signs it in, and starts the first Bot on it')
} catch (error) {
  failed = true
  console.error(error)
  if (desktop) await desktop.page.screenshot({ path: `${artifacts}/onboarding-tour-failed.png` })
  console.error(`FAIL: logs and the last screenshot are in ${artifacts}`)
} finally {
  await desktop?.close(failed)
  await stopAll()
}
process.exit(failed ? 1 : 0)

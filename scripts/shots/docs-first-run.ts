// The first-run shots: the sign-in screen, and the onboarding a newcomer in no team yet walks
// through. Each test signs the Desktop in as whom it needs (accounts.ts). The onboarding's page
// on a Mac's remote-control grants shows only on macOS, so it is no shot here.
import { test } from './accounts.ts'
import { expect } from './fixtures.ts'
import { start, t } from './i18n.ts'
import { guests } from './seed-guests.ts'
import { scene } from './seed.ts'

import type { Page } from 'playwright-core'

/** The sign-in screen's link to the backend in use, whose port changes every run. Found by its
 *  text, as the steps after the first make it inert, which takes it out of the roles. */
const server = (page: Page) => page.locator('button', { hasText: start('Server: {host} · Change') })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name: t(name), exact: true })

/** From the onboarding's first page to its runtimes page. */
async function toRuntimes(page: Page) {
  await button(page, 'Continue').click()
  await page.getByRole('heading', { name: t('Your Bots work with runtimes') }).waitFor()
}

/** Claims the Box and waits for the demo of a Bot moving to it to end, played with motion if
 *  asked. Only the demo is: with motion, every page's fades start late enough to hold up a test. */
async function claimBox(page: Page, { motion = false } = {}) {
  await toRuntimes(page)
  await button(page, 'Next').click()
  if (motion) await page.emulateMedia({ reducedMotion: 'no-preference' })
  await pressFaded(page, 'Claim computer')
  await page.getByRole('heading', { name: t('Your Bots have their own computers') }).waitFor()
  // Next fades in once the demo has played.
  await pressFaded(page, 'Next', { trial: true })
}

/** Presses a button that may wait on a fade. With motion, fades can be set to start a minute or
 *  more late, so each is played to its end until the button takes the press. */
async function pressFaded(page: Page, name: string, { trial = false } = {}) {
  await expect(async () => {
    await page.evaluate(endFades)
    await button(page, name).click({ trial, timeout: 500 })
  }).toPass()
}

/** Runs in the page: jumps every animation that ends to its end. */
function endFades() {
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().endTime === Infinity) continue
    try {
      animation.finish()
    } catch {
      // One at zero speed can't end, and is left as it is.
    }
  }
}

/** Holds the LED of the computer the Bot works on, which breathes for as long as the page shows,
 *  at the start of its breath, so every capture of the page draws it alike. */
async function holdLed(page: Page) {
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().endTime !== Infinity) continue
      animation.pause()
      animation.currentTime = 0
    }
  })
}

/** On to the page that names the first Bot, with its first face picked rather than a random one. */
async function toFirstBot(page: Page) {
  await claimBox(page)
  await button(page, 'Next').click()
  await button(page, 'Skip').click()
  await button(page, 'Later').click()
  await page.locator('button[aria-pressed]').first().click()
}

test('sign-in-options', async ({ desk, shot }) => {
  await desk.signOut()
  await expect(button(desk.page, 'Continue with email')).toBeVisible()
  await shot(desk.page.locator('body'), { pad: 0, hide: [server(desk.page)] })
})

test('sign-in-email', async ({ desk, shot }) => {
  await desk.signOut()
  await desk.requestCode(scene.owner.email)
  await expect(button(desk.page, 'Verify code')).toBeVisible()
  await shot(desk.page.locator('body'), { pad: 0, hide: [server(desk.page)] })
  // Signed in as the owner, as the next shot starts; `desk` would ask for a code again mid-way.
  await desk.enterCode(scene.owner.email)
  await expect(button(desk.page, 'Search')).toBeVisible({ timeout: 60_000 })
})

test('sign-in-mfa', async ({ desk, shot }) => {
  await desk.signOut()
  await desk.requestCode(guests.guarded.email)
  await desk.enterCode(guests.guarded.email)
  await expect(
    desk.page.getByText(t('Enter the 6-digit code from your authenticator app.')),
  ).toBeVisible({ timeout: 30_000 })
  await shot(desk.page.locator('body'), { pad: 0, hide: [server(desk.page)] })
})

test('onboarding-ai-consent', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: false })
  await expect(desk.page.getByRole('heading', { name: t('Before you use AI agents') })).toBeVisible(
    {
      timeout: 30_000,
    },
  )
  await shot(desk.page.locator('body'), { pad: 0 })
})

test('onboarding-runtimes', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: true })
  await toRuntimes(desk.page)
  await expect(desk.page.getByText(t('This computer'), { exact: true })).toBeVisible()
  // The list fills in as this computer's check of each runtime comes back.
  await expect(desk.page.getByText(t('Checking installation and sign-in…'))).toHaveCount(0)
  await shot(desk.page.locator('body'), { pad: 0 })
})

test('onboarding-box-gift', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: true })
  await toRuntimes(desk.page)
  await button(desk.page, 'Next').click()
  await expect(desk.page.getByRole('dialog')).toBeVisible()
  await shot(desk.page.locator('body'), { pad: 0 })
})

test('onboarding-claim-computer', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: true })
  // With reduced motion, which the shots run with, the page means to put the Bot straight over
  // the Box, but at times leaves her over this computer. With motion she slides there, 275px along.
  await claimBox(desk.page, { motion: true })
  const bot = desk.page.getByText('Frida', { exact: true })

  await expect
    .poll(() =>
      bot.evaluate((name) => getComputedStyle(name.parentElement!.parentElement!).transform),
    )
    .toBe('matrix(1, 0, 0, 1, 275, 0)')
  await expect(button(desk.page, 'Next')).toBeEnabled()
  await holdLed(desk.page)
  await shot(desk.page.locator('body'), { pad: 0 })
})

test('onboarding-notifications', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: true })
  await claimBox(desk.page)
  await button(desk.page, 'Next').click()
  await button(desk.page, 'Skip').click()
  await expect(
    desk.page.getByRole('heading', { name: t('Know when your Bot needs you') }),
  ).toBeVisible()
  await shot(desk.page.locator('body'), { pad: 0 })
})

test('onboarding-first-bot', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: true })
  await toFirstBot(desk.page)
  await expect(desk.page.getByRole('textbox', { name: t('Bot name') })).toBeVisible()
  // The row of faces scrolls a little wider than the page's column, and Create sits at the
  // window's bottom edge, so both are shot along with it.
  const faces = desk.page.locator('.tour-layout .t-scroll-fade-x')

  await shot(desk.page.locator('.tour-layout'), { with: [faces, button(desk.page, 'Create')] })
})

test('onboarding-team', async ({ desk, shot }) => {
  await desk.asNewcomer({ agreed: true })
  await toFirstBot(desk.page)
  await expect(desk.page.getByRole('heading', { name: t('Name your first Bot') })).toBeVisible()
  await shot(desk.page.locator('body'), { pad: 0 })
})

// `bun run e2e:avatar`: a Bot photo uploaded with Change avatar shows in the sidebar (#7453).
// Its own stack: building avatar URLs on the API origin also offers Boxes, which the chains keep off.
import { resolve } from 'node:path'

import { client, must } from './binding-access-scenarios.ts'
import { startDesktop } from './desktop.ts'
import { artifacts, stopAll, until } from './processes.ts'
import { signInScenarios } from './sign-in-scenarios.ts'
import { startStack } from './stack.ts'
import { setBotDetails } from './ui.ts'

import type { Desktop } from './desktop.ts'
import type { Page } from 'playwright-core'

const PHOTO = resolve(import.meta.dirname, '../../apps/ios/tests/fixtures/media/wide.png')

/** For review: the window in light and then dark, back to the system theme after. */
async function shootBothThemes(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await page.screenshot({ path: `${artifacts}/avatar-${name}-${colorScheme}.png` })
  }
  await page.emulateMedia({ colorScheme: null })
}

let desktop: Desktop | undefined
let failed = false

try {
  console.log(`Artifacts: ${artifacts}`)
  const stack = await startStack({ publicOrigin: true })

  desktop = await startDesktop(stack.apiUrl)
  desktop.page.setDefaultTimeout(30_000)
  const { page } = desktop

  for (const step of signInScenarios) await step.run(page, stack)
  const api = client(stack.apiUrl, stack.token)
  const created = await api('POST', '/agent/bots', {
    teamId: stack.teamId,
    title: 'Pip',
    avatar: '07-ada',
  })

  must(created.status === 201, `the Bot to be created, got ${created.text}`)
  const bot = (created.body as { sessionId: string }).sessionId

  await page.getByRole('tab', { name: 'Bots' }).click()
  const row = page
    .locator('aside [data-sidebar-row]')
    .filter({ has: page.getByText('Pip', { exact: true }) })
    .first()

  await row.waitFor({ timeout: 30_000 })
  await row.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Change avatar' }).click()
  const dialog = page.getByRole('dialog', { name: 'Change avatar' })

  await dialog.locator('input[type="file"]').setInputFiles(PHOTO)
  await page.getByRole('button', { name: 'Save photo' }).click()
  await dialog.waitFor({ state: 'hidden' })
  let photo = ''

  await until('the server to hold the uploaded photo', async () => {
    const bots = await api('GET', `/agent/conversations?teamId=${stack.teamId}&bots=true`)
    const saved = (
      bots.body as { conversations: { sessionId: string; avatar?: string }[] }
    ).conversations.find((conversation) => conversation.sessionId === bot)

    photo = saved?.avatar ?? ''

    return photo.includes('/avatars/')
  })
  // Desktop trusts an uploaded avatar only from the origin it talks to.
  must(
    new URL(photo).origin === new URL(stack.apiUrl).origin,
    `the photo on ${stack.apiUrl}, got ${photo}`,
  )
  // Not trusted, the row keeps the Bot's character instead.
  await row.locator('img[src*="/avatars/"]').waitFor({ timeout: 10_000 })
  await page.mouse.move(600, 400)
  await shootBothThemes(page, 'uploaded-sidebar')
  console.log('PASS an uploaded Bot photo shows in the sidebar')
  await page.reload()
  await page.getByRole('tab', { name: 'Bots' }).click()
  await row.locator('img[src*="/avatars/"]').waitFor()
  await row.click()
  await setBotDetails(page, true)
  await page
    .getByRole('complementary', { name: 'Bot details' })
    .getByRole('button', { name: 'Change avatar' })
    .locator('img[src*="/avatars/"]')
    .waitFor()
  console.log('PASS the photo is still there after a reload')
} catch (error) {
  failed = true
  console.error(error)
  if (desktop) await desktop.page.screenshot({ path: `${artifacts}/avatar-failed.png` })
  console.error(`FAIL: logs and the last screenshot are in ${artifacts}`)
} finally {
  await desktop?.close(failed)
  await stopAll()
}
process.exit(failed ? 1 : 0)

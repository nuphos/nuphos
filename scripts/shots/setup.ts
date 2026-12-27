// Playwright's global setup: one stack, one seeded team and one signed-in Desktop for the whole
// run, which every project's worker reaches over CDP (fixtures.ts). Its return value tears them down.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { startDesktop } from '../e2e/desktop.ts'
import { artifacts, stopAll, until } from '../e2e/processes.ts'

import { seedGuests } from './seed-guests.ts'
import { call, signIn } from './api.ts'
import { nameThisComputer, scene, seed } from './seed.ts'
import { NOW } from './sets.ts'
import { startShotsStack } from './stack.ts'

const STATE = join(artifacts, 'shots-app.json')

/** `storage` is the window's local storage once signed in, which every shot starts from. */
export type AppState = {
  cdp: string
  vitePort: number
  teamId: string
  storage: Record<string, string>
}

export function readApp(): AppState {
  return JSON.parse(readFileSync(STATE, 'utf8')) as AppState
}

export default async function setup() {
  console.log(`Artifacts: ${artifacts}`)
  // A setup that throws gets no teardown, so it stops what it started itself.
  try {
    return await start()
  } catch (error) {
    await stopAll()
    throw error
  }
}

async function start() {
  const stack = await startShotsStack()
  const { teamId, ownerToken, stop } = await seed(stack, NOW)

  await seedGuests(stack)
  const ownerId = (await call<{ id: string }>(stack, 'GET', '/auth/me', ownerToken)).id

  // Two more signed-in devices for the owner.
  for (let n = 0; n < 2; n++) await signIn(stack, scene.owner)
  const shellEnv = Object.fromEntries(
    ['ELECTRON_OVERRIDE_DIST_PATH', 'FONTCONFIG_FILE', 'FONTCONFIG_PATH'].flatMap((key) =>
      process.env[key] ? [[key, process.env[key]]] : [],
    ),
  )
  const desktop = await startDesktop(stack.apiUrl, {
    env: { TZ: 'UTC', LANG: 'en_US.UTF-8', ...shellEnv },
  })
  const { page } = desktop
  const email = scene.owner.email
  // The seed signed in with a code already; wait for the one this sign-in asks for.
  const used = stack.signInCode(email)

  page.setDefaultTimeout(60_000)
  await page.evaluate(() => localStorage.setItem('nuphos.locale', 'en'))
  await page.reload()
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=email]').press('Enter')
  await until('a new sign-in code', async () => stack.signInCode(email) !== used)
  // Entering the sixth digit submits the form.
  await page.locator('input[placeholder="000000"]').fill(stack.signInCode(email) ?? '')
  await page.locator('input[placeholder="000000"]').waitFor({ state: 'detached' })
  await nameThisComputer(stack, ownerToken)
  await page.getByRole('button', { name: 'Search', exact: true }).waitFor()
  const storage = await page.evaluate(() => ({ ...localStorage }))

  writeFileSync(
    STATE,
    JSON.stringify({ cdp: desktop.cdp, vitePort: desktop.vitePort, teamId, storage, mongoUri: stack.mongoUri, ownerId }),
  )

  return async () => {
    stop()
    await desktop.stop()
    await stopAll()
    rmSync(desktop.profile, { recursive: true, force: true })
  }
}

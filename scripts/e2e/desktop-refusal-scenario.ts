// A computer's screen the backend refuses to stream says why at once and dials no more, while a
// dropped one still reconnects (#7003), also through the 404 while its computer comes back. The host is a stand-in for the Mac's (fake-mac-screen-host.mjs).
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { backendLines, backendLog } from './backend-log.ts'
import { openDesktop, shown } from './desktop-screen-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { startSecondComputer } from './second-computer.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const LABEL = 'E2E refusing screen'
const NOT_AVAILABLE = 'This desktop isn’t available to you right now.'
const NO_SCREEN = 'The computer couldn’t open its screen.'

/** The statuses the backend answered the screen's streams with since `from`. */
const streamStatuses = (from: number) =>
  backendLog(from).flatMap(
    (line) => /\/runtime-desktop\/runtime\/[^"]+\/\d+","status":(\d+)/u.exec(line)?.[1] ?? [],
  )

/** Shown at once, and still shown with nothing dialled once the viewer's backoff has passed. */
async function stopsWith(page: Page, message: string, refused: string, from: number) {
  const status = (text: string) => page.getByRole('status').filter({ hasText: text })

  await until(`the tab to say "${message}"`, () => status(message).isVisible(), 20_000)
  await page.screenshot({ path: join(artifacts, `desktop-screen-refused-${refused}.png`) })
  assert.equal(streamStatuses(from).at(-1), refused)
  const dialled = streamStatuses(from).length

  await page.waitForTimeout(20_000)
  assert.equal(streamStatuses(from).length, dialled, 'a refused stream is not dialled again')
  assert.ok(await status(message).isVisible())
  assert.ok(!(await status('Reconnecting').isVisible()))
}

async function refusedOnReconnect(page: Page, stack: Stack) {
  const host = join(artifacts, 'fake-mac-screen-host-refusing')
  const hostLog = join(artifacts, 'fake-mac-screen-host-refusing.log')
  const refuse = join(artifacts, 'fake-mac-screen-host-refusing.off')

  // Once `refuse` exists, it fails as mac-screen-host.swift does without Screen Recording.
  writeFileSync(
    host,
    [
      '#!/bin/sh',
      `if [ -e ${JSON.stringify(refuse)} ]; then echo 'mac-screen-host: Screen Recording is not allowed for Nuphos yet.' >&2; exit 1; fi`,
      `exec node ${JSON.stringify(resolve(import.meta.dirname, 'fake-mac-screen-host.mjs'))} "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 },
  )
  const computer = await startSecondComputer(stack, LABEL, {
    env: { NUPHOS_E2E_MAC_SCREEN_HOST: host, NUPHOS_E2E_MAC_SCREEN_LOG: hostLog },
  })
  const pool = join(computer.home, '.nuphos-agent', 'desktops')
  const starts = () => [...readFileSync(hostLog, 'utf8').matchAll(/^(\d+) listening$/gmu)]
  const killHost = () => process.kill(Number(starts().at(-1)![1]))

  try {
    await openDesktop(page, LABEL)
    await shown(page, 'the screen to paint before its host dies')

    // A dropped stream is no refusal: the view reconnects and the host starts again.
    let from = backendLines()

    killHost()
    await until('the host to start again', async () => starts().length === 2)
    await shown(page, 'the screen to paint again after a drop')
    assert.deepEqual(streamStatuses(from), ['200'])

    // The computer drops: until it is back the backend does not find the desktop (404), and
    // the view keeps reconnecting instead of saying it is not available.
    from = backendLines()
    await computer.stop()
    await until('a reconnect to be answered 404', async () => streamStatuses(from).includes('404'))
    assert.ok(!(await page.getByRole('status').filter({ hasText: NOT_AVAILABLE }).isVisible()))
    await page.screenshot({
      path: join(artifacts, 'desktop-screen-computer-back-reconnecting.png'),
    })
    await computer.start()
    await shown(page, 'the screen to paint again once its computer is back')
    await page.screenshot({ path: join(artifacts, 'desktop-screen-computer-back.png') })
    assert.equal(streamStatuses(from).at(-1), '200')
    assert.ok(!(await page.getByRole('status').filter({ hasText: NOT_AVAILABLE }).isVisible()))

    // Back after its record lapsed (mac-screen.ts IDLE_MS), the host can no longer start: 409.
    from = backendLines()
    writeFileSync(refuse, '')
    killHost()
    for (const name of readdirSync(pool)) if (name.endsWith('.session')) rmSync(join(pool, name))
    await stopsWith(page, NO_SCREEN, '409', from)

    // Try again once the computer is gone: 404.
    await computer.stop()
    from = backendLines()
    await page
      .getByRole('status')
      .filter({ hasText: NO_SCREEN })
      .getByRole('button', { name: 'Try again' })
      .click()
    await stopsWith(page, NOT_AVAILABLE, '404', from)
    await page.getByRole('button', { name: /^Close tab Desktop/u }).click()
  } finally {
    await computer.stop()
  }
}

export const desktopRefusalScenario: Scenario = {
  name: 'a screen the backend refuses says why at once instead of reconnecting; a dropped one reconnects, also while its computer comes back',
  expected: /\/runtime-desktop\/runtime\/[^"]+","status":(?:404|409)/u,
  run: refusedOnReconnect,
}

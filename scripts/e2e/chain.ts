// Each file under chains/ is one ordered list run as a serial block on one stack and one Desktop
// app (#5893). A scenario picks up where the one before it left the app, so one that needs
// something made earlier stays after its maker in the same chain.
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, test } from '@playwright/test'

import { backendFailures, backendLines } from './backend-log.ts'
import { startDesktop } from './desktop.ts'
import { artifacts, stopAll } from './processes.ts'
import { startStack } from './stack.ts'

import type { Desktop } from './desktop.ts'
import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'

// The stack builds and starts the backend and OpenAB; the Desktop app compiles on first start.
const START_MS = 15 * 60_000

/** A scenario picks up where the one before it left the app, so a failure skips the rest. */
export function chain(name: string, scenarios: Scenario[]) {
  test.describe.serial(name, () => {
    let stack: Stack
    let desktop: Desktop | undefined
    let failed = false
    // The window's size as the app opened, which every scenario leaves it at.
    let size: number[]

    test.beforeAll(async () => {
      test.setTimeout(START_MS)
      // The stack keeps its database, logs and screenshots in artifacts, which a second chain
      // would reuse: MongoDB reopens a replica set that names the first chain's port.
      const marker = join(artifacts, 'chain')

      if (existsSync(marker)) throw new Error(`Run one chain per artifacts dir: ${artifacts}`)
      writeFileSync(marker, name)
      console.log(`Artifacts: ${artifacts}`)
      stack = await startStack()
      desktop = await startDesktop(stack.apiUrl)
      desktop.page.setDefaultTimeout(30_000)
      size = await desktop.page.evaluate(() => [window.innerWidth, window.innerHeight])
    })

    test.afterAll(async () => {
      test.setTimeout(START_MS)
      await desktop?.close(failed)
      await stopAll()
      if (desktop) rmSync(desktop.profile, { recursive: true, force: true })
    })

    // From the result rather than a catch: a scenario that times out never reaches one.
    test.afterEach(() => {
      const info = test.info()

      if (info.status !== info.expectedStatus) failed = true
    })

    for (const [index, scenario] of scenarios.entries())
      test(scenario.name, async () => {
        const app = desktop!

        await app.traceNextScenario()
        const from = backendLines()

        await scenario.run(app.page, stack, app)
        const failures = backendFailures(from, scenario.expected)

        await app.page.screenshot({ path: `${artifacts}/${String(index + 1)}.png` })
        expect(failures, `"${scenario.name}" made the backend fail`).toEqual([])
        // A size left behind stays for the rest of the chain, under every later scenario (#6874).
        expect(
          await app.page.evaluate(() => [window.innerWidth, window.innerHeight]),
          `"${scenario.name}" left the window at another size`,
        ).toEqual(size)
      })
  })
}

// Scenarios about keeping a computer's Nuphos current from its card (#3521): the switch for
// updating by itself, which the computer keeps and which waits for a turn (#5543), and Update on
// a Box, which its host installs at once.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { agentEvents } from './agent-log.ts'
import { backendLines, backendLog } from './backend-log.ts'
import { forgetComputer } from './computer-scenarios.ts'
import { LAPTOP, laptopOnline } from './laptop-fixture.ts'
import { artifacts, until } from './processes.ts'
import { fixtureBundle, startSecondComputer } from './second-computer.ts'
import { newTaskOn } from './tunnel-scenarios.ts'
import { openComputers, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const SWITCH = 'Install updates automatically'
const SELF_UPDATING = 'E2E self-updating computer'
const STAGED_BOX = 'E2E Box with an update staged'
const RESTARTED = 'E2E self-updating mini'
const TURN_RELEASE = join(artifacts, 'self-update-release')

/** Opens the card's Settings…, whose switch shows what the card says as it opens. */
async function settingsSwitch(page: Page, label: string) {
  await page.getByRole('button', { name: `Manage ${label}` }).click()
  await page.getByRole('menuitem', { name: 'Settings…' }).click()
  await page.getByRole('switch', { name: SWITCH }).waitFor()
}

export const computerUpdateScenarios: Scenario[] = [
  {
    // #5082: Desktop before 0.137.0 does not know Cursor and refused it as an invalid instance.
    name: 'adding an agent a computer is too old for says to update it, and asks the computer nothing',
    // The backend refuses the addition on purpose.
    expected: /"status":409,"error_code":"runtime_outdated"/u,
    run: async (page, stack) => {
      const heard: string[] = []
      const goOffline = await laptopOnline(stack, {
        client: 'nuphos-desktop/0.136.0',
        app: { version: '0.136.0' },
        agentInstances: true,
        heard,
      })

      try {
        await openComputers(page)
        await page.getByRole('button', { name: `New runtime on ${LAPTOP}` }).click()
        await page.getByRole('menuitem', { name: /^Cursor/ }).click()
        await page.getByRole('button', { name: 'Continue' }).click()
        await page
          .getByRole('region', { name: 'Notifications' })
          .getByText(
            'Nuphos on this computer is too old to add Cursor. Update it there, then try again.',
          )
          .waitFor()
        await page.screenshot({ path: join(artifacts, 'add-cursor-too-old.png') })
        if (heard.some((message) => message.includes('create') && message.includes('cursor')))
          throw new Error('The computer was asked to add Cursor')
        await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        goOffline()
      }
    },
  },
  {
    // The switch is the computer's: its host keeps it in auto-update.json, and the card shows
    // what the computer reports, not what the dialog last sent.
    name: "a computer's switch for updating by itself is kept on the computer",
    run: async (page, stack) => {
      // As the service runs it (agent.rs): only a host that updates itself has the switch.
      // A version past the e2e release (cli-release-stub.ts) never installs one.
      const computer = await startSecondComputer(stack, SELF_UPDATING, {
        env: { NUPHOS_CLI_VERSION: '999.0.0', NUPHOS_CLI_EXE: '/bin/false' },
      })
      const file = join(computer.home, '.nuphos-agent', 'auto-update.json')
      const kept = () =>
        existsSync(file)
          ? (JSON.parse(readFileSync(file, 'utf8')) as { enabled?: unknown }).enabled
          : undefined

      try {
        for (const enabled of [false, true]) {
          await openComputers(page)
          const toggle = page.getByRole('switch', { name: SWITCH })

          // The dialog reads the card once, as it opens, and the computer's report of the last
          // change takes a few seconds to reach the card: reopened until it shows that report.
          await until(`the switch to show ${String(!enabled)}`, async () => {
            await settingsSwitch(page, SELF_UPDATING)
            if ((await toggle.getAttribute('aria-checked')) === String(!enabled)) return true
            await page.getByRole('button', { name: 'Done' }).click()
            await toggle.waitFor({ state: 'detached' })

            return false
          })
          await toggle.click()
          await until(`auto-update.json on the computer to say ${String(enabled)}`, async () => {
            return kept() === enabled
          })
          if (!enabled)
            await page.screenshot({ path: join(artifacts, 'computer-auto-update-off.png') })
          await page.getByRole('button', { name: 'Done' }).click()
          await page.getByText('Back to app', { exact: true }).click()
        }
      } finally {
        await computer.stop()
        forgetComputer(stack.mongoUri, computer.deviceId)
      }
    },
  },
  {
    // A Box is updated as every computer is, by its host: Update on its card, once confirmed, asks
    // the host to restart into the release it staged (`method: 'update'`).
    name: 'Update on a Box asks its host to restart into the release it staged, once confirmed',
    // The fixture host answers nothing: Update, and the card's own requests, time out once heard,
    // or end as it leaves.
    expected: /agent_instance_timeout|error_code":"runtime_offline"/u,
    run: async (page, stack) => {
      const heard: string[] = []
      // A request rides in a stream frame's `d`, as JSON of its own.
      const asked = () =>
        heard.some((message) => {
          const { d } = JSON.parse(message) as { d?: string }

          return d?.includes('"method":"update"') === true
        })
      // The release is the one the e2e backend calls newest (cli-release-stub.ts).
      const goOffline = await laptopOnline(stack, {
        box: STAGED_BOX,
        app: { version: '0.0.1', update: { version: '99.0.0', ready: true } },
        // Update is asked on the stream a host that adds agents takes requests on.
        agentInstances: true,
        opens: true,
        heard,
      })

      try {
        await openComputers(page)
        await page.getByRole('button', { name: `Manage ${STAGED_BOX}` }).click()
        const update = page.getByRole('menuitem', { name: 'Update to v99.0.0' })

        await update.waitFor()
        await update.click()
        const confirm = page.getByRole('alertdialog')

        await confirm.getByText(`Update ${STAGED_BOX}?`).waitFor()
        if (asked()) throw new Error('The host was asked to update before Update was confirmed')
        await page.screenshot({ path: join(artifacts, 'box-update-confirm.png') })
        await confirm.getByRole('button', { name: 'Update and restart' }).click()
        await until('the host to be asked to update', async () => asked())
        await page.getByText('Back to app', { exact: true }).click()
      } finally {
        goOffline()
      }
    },
  },
  {
    // #5543: a backend restart moved the turn to a new tunnel stream, so the host no longer saw it, and
    // its own update stopped the agent mid-turn. Its CLI is older than the e2e release
    // (cli-release-stub.ts); its `nuphos update` only notes when it started.
    name: 'a computer updating itself waits for a turn that outlives a backend restart',
    run: async (page, stack) => {
      const started = join(artifacts, 'self-update-started')
      const update = join(artifacts, 'self-update.sh')
      const at = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '')

      writeFileSync(update, `#!/bin/sh\ndate -u +%FT%T.%3NZ > ${JSON.stringify(started)}\n`)
      chmodSync(update, 0o755)
      const computer = await startSecondComputer(stack, RESTARTED, {
        runtimeDir: fixtureBundle(stack, 'self-update', TURN_RELEASE),
        env: {
          NUPHOS_CLI_VERSION: '0.0.1',
          NUPHOS_CLI_EXE: update,
          NUPHOS_AUTO_UPDATE_CHECK_SECONDS: '5',
        },
        // Off until the turn runs, so it does not update before there is one.
        prepare: (_home, agentHome) => {
          writeFileSync(join(agentHome, 'auto-update.json'), '{"enabled":false}')
        },
      })
      const switchOn = () =>
        writeFileSync(join(computer.home, '.nuphos-agent', 'auto-update.json'), '{"enabled":true}')

      try {
        await newTaskOn(page, RESTARTED)
        await send(page, 'A long turn E2E_WAIT_RELEASE E2E_DELIVERY:self-update-during')
        await until('the long turn to start on the computer', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:self-update-during'),
        )
        const from = backendLines()

        await stack.restartBackend()
        await until('the computer to dial the restarted backend', async () =>
          backendLog(from).some(
            (line) =>
              line.includes(`"device_id":"${computer.deviceId}"`) && line.includes('tunnel_opened'),
          ),
        )
        switchOn()
        // Three checks at least, each finding the turn still running.
        await new Promise((resolve) => setTimeout(resolve, 20_000))
        await page.screenshot({ path: join(artifacts, 'self-update-waits-light.png') })
        if (at(started)) throw new Error(`It updated mid-turn, at ${at(started)}`)

        const ended = new Date().toISOString()

        writeFileSync(TURN_RELEASE, '')
        // Without Redis this stack cannot carry the reply across the restart, but the agent ends.
        await until('the long turn to end on the computer', async () =>
          agentEvents(stack).includes('finish E2E_DELIVERY:self-update-during'),
        )
        await until('the update to start once the turn ended', async () => Boolean(at(started)))
        if (at(started) < ended)
          throw new Error(`The update started at ${at(started)}, before the turn ended at ${ended}`)
        await page.screenshot({ path: join(artifacts, 'self-update-after-light.png') })
      } finally {
        await computer.stop()
        forgetComputer(stack.mongoUri, computer.deviceId)
      }
    },
  },
]

// A real `nuphos agent` host whose Claude Code runtime runs the fixture agent, so its turns go
// through its tunnel: one whose path goes silent mid-turn and redials (#3366), one whose path is
// reset as a turn starts (#3648), one updated from its card mid-turn, which restarts at once, and
// one updating itself, which waits for a turn that outlived a backend restart (#5543).
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { agentEvents } from './agent-log.ts'
import { backendLines, backendLog } from './backend-log.ts'
import { forgetComputer } from './computer-scenarios.ts'
import { artifacts, until } from './processes.ts'
import { DESKTOP_DIR, startSecondComputer } from './second-computer.ts'
import { proxyTo } from './tcp-proxy.ts'
import { newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const LABEL = 'E2E patchy mini'
const RESET = 'E2E reset mini'
const UPDATED = 'E2E office mini'
const CLONED = 'E2E cloned mini'
const SELF_UPDATING = 'E2E self-updating mini'
const SELF_UPDATE_RELEASE = join(artifacts, 'self-update-release')
const UPDATE_RELEASE = join(artifacts, 'update-release')
const RELEASE = join(artifacts, 'tunnel-release')

/** The app's local-runtime bundle with the fixture agent as Claude Code; E2E_WAIT_RELEASE waits for `release`. */
export function fixtureBundle(stack: Stack, name = 'tunnel', release = RELEASE): string {
  const real = join(DESKTOP_DIR, 'build', 'local-runtime', 'linux-x64')
  const root = join(artifacts, `${name}-bundle`)
  const neverFile = join(artifacts, `${name}-never`)
  const adapter = join(root, 'adapters', 'claude-code')
  const manifest = JSON.parse(readFileSync(join(real, 'manifest.json'), 'utf8')) as {
    adapters: Record<string, { version: string }>
  }

  // Copies, not links: the bundle's scripts run only when started by their own path.
  cpSync(real, root, {
    recursive: true,
    filter: (source) => !source.startsWith(join(real, 'adapters')) || source === real,
  })
  mkdirSync(adapter, { recursive: true })
  cpSync(
    join(real, 'adapters', 'claude-code', 'mcp-http-bridge.mjs'),
    join(adapter, 'mcp-http-bridge.mjs'),
  )
  // OpenAB passes the adapter only the runtime's own environment, so the fixture's is set here.
  writeFileSync(
    join(adapter, 'agent.mjs'),
    [
      `process.env.E2E_ACP_LOG = ${JSON.stringify(stack.acpLog)}`,
      `process.env.E2E_AGENT = ${JSON.stringify(name)}`,
      `process.env.E2E_RELEASE = ${JSON.stringify(release)}`,
      `process.env.E2E_HOLD_OPENING = ${JSON.stringify(neverFile)}`,
      `await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'acp-fixture.mjs')).href)})`,
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(root, 'manifest.json'),
    JSON.stringify({
      ...manifest,
      adapters: {
        'claude-code': { entry: 'agent.mjs', version: manifest.adapters['claude-code']?.version },
      },
    }),
  )

  return root
}

/** Adds Claude Code to `label` as a person does (the installer is the fixture's), and starts a Task there. */
export async function newTaskOn(page: Page, label: string) {
  await openComputers(page)
  await page.getByRole('button', { name: `New runtime on ${label}` }).click()
  await page.getByRole('menuitem', { name: 'Claude Code', exact: true }).click()
  await page.getByRole('button', { name: 'Continue' }).click()
  // Claude Code offers its account, an API key or a Vault token first.
  await page
    .getByRole('button', { name: /^Claude account with subscription/u })
    .click({ timeout: 60_000 })
  const code = page.getByPlaceholder('Paste code')

  await code.waitFor({ timeout: 60_000 })
  await code.fill('e2e-code#e2e-state')
  await page.keyboard.press('Enter')
  await page.getByText(`Claude Code is ready on ${label}`).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByText('Back to app', { exact: true }).click()

  await newTask(page)
  // The computer's row opens its runtimes, named by agent alone.
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(page, label, /^Claude Code/)
}

/** Lines the backend logged about this computer since `from`. */
const about = (deviceId: string, from: number) =>
  backendLog(from).filter((line) => line.includes(`"device_id":"${deviceId}"`))

export const tunnelScenarios: Scenario[] = [
  {
    // #3366: Yuanlin's Mac mini. Each redial failed every turn in flight with no_presence.
    name: 'a computer whose network goes silent mid-turn redials, and the turn ends there',
    run: async (page, stack) => {
      const proxy = await proxyTo(Number(new URL(stack.apiUrl).port))
      const computer = await startSecondComputer(stack, LABEL, {
        apiUrl: proxy.url,
        runtimeDir: fixtureBundle(stack),
      })

      try {
        await newTaskOn(page, LABEL)
        await send(page, 'Over its tunnel E2E_DELIVERY:tunnel-before')
        await page.getByText('ACK E2E_DELIVERY:tunnel-before').waitFor({ timeout: 60_000 })

        await send(page, 'Across a redial E2E_WAIT_RELEASE E2E_DELIVERY:tunnel-during')
        await until('the turn to start on the computer', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:tunnel-during'),
        )
        const from = backendLines()

        // Nothing the backend sends reaches the computer now, so after its idle timeout it gives
        // the socket up and dials again, which the proxy passes.
        proxy.silenceOpenConnections()
        await until(
          'the computer to give up its silent tunnel and take the computer over',
          async () => {
            const lines = about(computer.deviceId, from)

            return (
              lines.some((line) => line.includes('"reason":"idle"') && line.includes('desktop')) &&
              lines.some((line) => line.includes('"code":4000'))
            )
          },
        )
        writeFileSync(RELEASE, '')
        await page.getByText('ACK E2E_DELIVERY:tunnel-during').waitFor({ timeout: 60_000 })

        const lines = about(computer.deviceId, from)
        const opened = lines.findIndex((line) => line.includes('tunnel_opened'))
        const takenOver = lines.findIndex((line) => line.includes('"code":4000'))

        // The new tunnel came up while the old one still held the computer, then took it over.
        if (opened < 0 || takenOver < opened)
          throw new Error(`The redial did not take the old tunnel over:\n${lines.join('\n')}`)
        const failed = lines.filter((line) => line.includes('agent.local_runtime.stream_failed'))

        if (failed.length > 0)
          throw new Error(`A stream failed across the redial:\n${failed.join('\n')}`)
      } finally {
        await computer.stop()
        proxy.close()
        // Gone again, so a later Task's "Select all" finds only the computers it did before.
        forgetComputer(stack.mongoUri, computer.deviceId)
      }
    },
  },
  {
    // #3648: a reset between the computer and the edge. The computer redials at once, but the
    // backend still holds its old tunnel, so a turn sent before the new one takes over is opened
    // on a tunnel that reaches nothing, and the takeover used to fail it as offline.
    name: 'a turn sent while a reset tunnel redials runs on the new tunnel',
    run: async (page, stack) => {
      const proxy = await proxyTo(Number(new URL(stack.apiUrl).port))
      const computer = await startSecondComputer(stack, RESET, {
        apiUrl: proxy.url,
        runtimeDir: fixtureBundle(stack, 'reset'),
      })

      try {
        await newTaskOn(page, RESET)
        const from = backendLines()
        // The redial is held a few seconds, longer than in production, so the turn lands inside it.
        const release = proxy.holdNewConnections()

        proxy.resetOpenConnections()
        await send(page, 'Across a reset E2E_DELIVERY:tunnel-reset')
        await new Promise((resolve) => setTimeout(resolve, 3_000))
        release()
        await page.getByText('ACK E2E_DELIVERY:tunnel-reset').waitFor({ timeout: 60_000 })

        const lines = about(computer.deviceId, from)
        const opened = lines.findIndex((line) => line.includes('tunnel_opened'))
        const takenOver = lines.findIndex((line) => line.includes('"code":4000'))

        // The backend never heard the reset: the new tunnel took the old one over.
        if (opened < 0 || takenOver < opened)
          throw new Error(`The redial did not take the old tunnel over:\n${lines.join('\n')}`)
        const failed = lines.filter((line) => line.includes('agent.local_runtime.stream_failed'))

        if (failed.length > 0)
          throw new Error(`A stream failed across the reset:\n${failed.join('\n')}`)
      } finally {
        await computer.stop()
        proxy.close()
        forgetComputer(stack.mongoUri, computer.deviceId)
      }
    },
  },
  {
    // #4844: two `nuphos agent` services with one identity, as on a cloned machine, took the
    // computer from each other forever, as the one taken over exited 0, which systemd restarts.
    name: 'a computer taken over by another with its identity stops for good',
    run: async (_page, stack) => {
      const computer = await startSecondComputer(stack, CLONED)

      try {
        const from = backendLines()
        const tunnel = `${stack.apiUrl.replace(/^http/, 'ws')}/agent/devices/${computer.deviceId}/runtime-tunnel`
        const other = new WebSocket(tunnel, {
          headers: { authorization: `Bearer ${stack.token}` },
        } as unknown as string[])

        await new Promise((opened, failed) => {
          other.addEventListener('open', opened)
          other.addEventListener('error', failed)
        })
        // It takes the computer once it speaks, as a host does on connecting.
        other.send(JSON.stringify({ t: 'status', status: { agents: {} } }))
        await until('the other connection to take the computer', async () =>
          about(computer.deviceId, from).some((line) => line.includes('"code":4000')),
        )
        await until('the computer to stop', async () => computer.exitCode() !== null)
        other.close()
        // 78 is the status its systemd unit is not restarted after.
        if (computer.exitCode() !== 78)
          throw new Error(`It exited ${String(computer.exitCode())}, which its service restarts`)
      } finally {
        await computer.stop()
        forgetComputer(stack.mongoUri, computer.deviceId)
      }
    },
  },
  {
    // Yuanlin's Mac mini: Update waited for its running Tasks, so it never started.
    name: 'Update on another computer restarts it at once, and the turn running there ends',
    run: async (page, stack) => {
      const computer = await startSecondComputer(stack, UPDATED, {
        runtimeDir: fixtureBundle(stack, 'update', UPDATE_RELEASE),
        stagedUpdate: '9.9.9',
      })

      try {
        await newTaskOn(page, UPDATED)
        await send(page, 'Before the update E2E_DELIVERY:update-before')
        await page.getByText('ACK E2E_DELIVERY:update-before').waitFor({ timeout: 60_000 })

        await send(page, 'A long turn E2E_WAIT_RELEASE E2E_DELIVERY:update-during')
        await until('the long turn to start on the computer', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:update-during'),
        )

        await openComputers(page)
        const card = page.getByRole('listitem').filter({ hasText: UPDATED })

        await card.getByRole('button', { name: 'Update available' }).click()
        const dialog = page.getByRole('alertdialog')

        await dialog.getByText(`Update ${UPDATED}?`).waitFor()
        await page.screenshot({ path: join(artifacts, 'computer-update-confirm.png') })
        await dialog.getByRole('button', { name: 'Update and restart' }).click()
        // It used to answer "An agent is working on this computer" and leave the turn running.
        await until('the computer to restart into its update', async () => computer.restarts() > 0)
        await page.getByText(`${UPDATED} is back`).waitFor({ timeout: 120_000 })
        // Back as soon as it reported in again, though it restarted between two readings.
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await card.screenshot({ path: join(artifacts, 'computer-update-back-light.png') })
        await page.getByText('Back to app', { exact: true }).click()

        // The turn the restart ended stops running and says it was cut off; the Task carries on.
        await until(
          'the Task to stop running',
          async () => (await page.locator('button[title="Stop"]:visible').count()) === 0,
          120_000,
        )
        await page.getByText(/This message was cut off/).waitFor({ timeout: 60_000 })
        await page.screenshot({ path: join(artifacts, 'computer-update-task-after.png') })
        // The next turn carries the cut-off message along, so its wait must not hold it.
        writeFileSync(UPDATE_RELEASE, '')
        await send(page, 'After the update E2E_DELIVERY:update-after')
        await page.getByText('ACK E2E_DELIVERY:update-after').waitFor({ timeout: 60_000 })
      } finally {
        await computer.stop()
        // Gone again, so a later Task's "Select all" finds only the computers it did before.
        forgetComputer(stack.mongoUri, computer.deviceId)
      }
    },
  },
  {
    // #5543: a backend restart moved the turn to a new tunnel stream, so the host no longer saw
    // it, and its own update stopped the agent mid-turn. Its CLI is older than the e2e release
    // (cli-release-stub.ts); its `nuphos update` only notes when it started.
    name: 'a computer updating itself waits for a turn that outlives a backend restart',
    run: async (page, stack) => {
      const started = join(artifacts, 'self-update-started')
      const update = join(artifacts, 'self-update.sh')
      const at = (file: string) => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '')

      writeFileSync(update, `#!/bin/sh\ndate -u +%FT%T.%3NZ > ${JSON.stringify(started)}\n`)
      chmodSync(update, 0o755)
      const computer = await startSecondComputer(stack, SELF_UPDATING, {
        runtimeDir: fixtureBundle(stack, 'self-update', SELF_UPDATE_RELEASE),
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
        await newTaskOn(page, SELF_UPDATING)
        await send(page, 'A long turn E2E_WAIT_RELEASE E2E_DELIVERY:self-update-during')
        await until('the long turn to start on the computer', async () =>
          agentEvents(stack).includes('start E2E_DELIVERY:self-update-during'),
        )
        const from = backendLines()

        await stack.restartBackend()
        await until('the computer to dial the restarted backend', async () =>
          about(computer.deviceId, from).some((line) => line.includes('tunnel_opened')),
        )
        switchOn()
        // Three checks at least, each finding the turn still running.
        await new Promise((resolve) => setTimeout(resolve, 20_000))
        await page.screenshot({ path: join(artifacts, 'self-update-waits-light.png') })
        if (at(started)) throw new Error(`It updated mid-turn, at ${at(started)}`)

        const ended = new Date().toISOString()

        writeFileSync(SELF_UPDATE_RELEASE, '')
        await page.getByText('ACK E2E_DELIVERY:self-update-during').waitFor({ timeout: 60_000 })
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

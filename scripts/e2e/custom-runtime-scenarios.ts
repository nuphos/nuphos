// #6404: a program of the owner's own that speaks ACP, set in this computer's Settings…, runs a
// Task as the "Custom ACP" runtime. The program is a fictional stand-in with no model behind it.
// #9173: when it fails a turn, its owner reads its own error.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { backendLines, backendLog } from './backend-log.ts'
import { must } from './binding-access-scenarios.ts'
import { artifacts, home, until } from './processes.ts'
import { findRuntime } from './runtime-list.ts'
import { signIn } from './step-up-scenarios.ts'
import { newTask, openComputers, pickInRow, send, turnFailed } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const REPLY = 'Hello from the custom runtime.'
const FAILURE = 'turn failed: Provider is not configured: acme-cloud'

const PROGRAM = `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const out = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
let turn

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)

  if (id === undefined) return
  if (method === 'initialize') out({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  else if (method === 'session/new') out({ id, result: { sessionId: 'custom-1' } })
  else if (method === 'session/prompt' && line.includes('Fail this turn')) {
    out({ id, error: { code: -32603, message: ${JSON.stringify(FAILURE)} } })
  } else if (method === 'session/prompt') {
    const toolCall = { toolCallId: 'build', title: 'make build', kind: 'execute' }
    const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }]

    turn = id
    out({ id: 'ask', method: 'session/request_permission', params: { sessionId: 'custom-1', toolCall, options } })
  } else if (id === 'ask') {
    if (result.outcome.optionId !== 'yes') return
    out({
      method: 'session/update',
      params: {
        sessionId: 'custom-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(REPLY)} } },
      },
    })
    out({ id: turn, result: { stopReason: 'end_turn' } })
  } else out({ id, result: {} })
})
`

const dir = join(home, 'custom-runtime-e2e')
const program = join(dir, 'echo-acp.js')
const SWITCH = 'Allow adding from your other devices'

/** Waits until the team lists this computer's custom runtime, or no longer does. */
const customListed = (page: Page, stack: Stack, listed: boolean) =>
  until(`the custom runtime to be ${listed ? 'listed' : 'gone'}`, () =>
    page.evaluate(
      async ({ teamId, listed }) =>
        (await window.api.atlasListRuntimeInstances(teamId)).some(
          (instance) => instance.provider === 'custom',
        ) === listed,
      { teamId: stack.teamId, listed },
    ),
  )

const openCustomAcp = async (page: Page) => {
  await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
  await page.getByRole('menuitem', { name: 'Custom ACP' }).click()
}

/** Runs `add` with a new task's composer open, and returns once it has read the models of the
 *  program added back: removing it under that read is refused 409. */
async function addAndAwaitModelRead(page: Page, add: () => Promise<void>) {
  await newTask(page)
  const picked = page.getByRole('button', { name: /^Runtime: .*Echo from my phone/ })

  await page.getByRole('button', { name: /^Runtime: / }).waitFor()
  await picked.waitFor({ state: 'hidden' })
  const mark = backendLines()

  await add()
  await picked.waitFor()
  await until('the composer to read its models', async () =>
    backendLog(mark).some((line) => /_custom\/model-config","status":(200|304)/.test(line)),
  )
}

export const customRuntimeScenarios: Scenario[] = [
  {
    name: 'a program set from the New runtime menu is saved and listed as the custom runtime',
    run: async (page, stack) => {
      mkdirSync(dir, { recursive: true })
      writeFileSync(program, PROGRAM, { mode: 0o755 })
      await openComputers(page)
      await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
      await page.getByRole('menuitem', { name: 'Custom ACP' }).waitFor()
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-0-menu.png') })
      await page.getByRole('menuitem', { name: 'Custom ACP' }).click()
      await page.getByRole('button', { name: 'What to enter in each field' }).waitFor()
      await page.getByLabel('Command (absolute path)').fill(program)
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-1-form.png') })
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByText('Custom ACP saved').first().waitFor()
      await findRuntime(page, /^Custom ACP/)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-2-saved.png') })
      await page.getByText('Back to app', { exact: true }).click()
      await customListed(page, stack, true)
    },
  },
  {
    name: 'a Task on the custom runtime runs the program, and its tool without asking in Full Access',
    run: async (page) => {
      await newTask(page)
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      await pickInRow(page, hostname(), /Custom ACP/)
      await page.getByText('Full Access').filter({ visible: true }).first().waitFor()
      await send(page, 'Say hello, custom runtime')
      await page.getByText(REPLY).filter({ visible: true }).first().waitFor({ timeout: 120_000 })
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-3-turn.png') })
    },
  },
  {
    name: 'a turn the program fails shows its own error and where its sign-in goes',
    // The program refuses the turn on purpose.
    expected:
      /"event":"agent\.chat\.(request\.error|run\.error_frame_appended)".*Provider is not configured: acme-cloud/,
    run: async (page) => {
      await newTask(page)
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      await pickInRow(page, hostname(), /Custom ACP/)
      await send(page, 'Fail this turn')
      await turnFailed(page, FAILURE)
      await page.getByText('its own HOME').filter({ visible: true }).first().waitFor()
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-4-failed.png') })
    },
  },
  {
    name: 'clearing the program takes the custom runtime away',
    run: async (page, stack) => {
      await page.evaluate(() => window.api.localRuntimeSetCustomAgent(null))
      rmSync(dir, { recursive: true, force: true })
      await customListed(page, stack, false)
    },
  },
  {
    name: 'a program is added from another device only once this computer allows it, and only one',
    // The refusals are on purpose.
    expected: /"path":"\/agent\/devices\/[^"/]+\/agents\/custom","status":409/,
    run: async (page, stack) => {
      // A session of its own: earlier scenarios change the app's.
      const call = await signIn(stack, stack.email)
      const { deviceId } = await page.evaluate(() => window.api.localRuntimeRefresh())
      const add = (command = program) =>
        call('PUT', `/agent/devices/${deviceId}/agents/custom`, {
          teamId: stack.teamId,
          label: 'Echo from my phone',
          command,
          args: ['--acp'],
          env: { E2E_KEY: 'fictional-value' },
        })
      const refused = async (code: string, command?: string) => {
        const { status, text } = await add(command)

        must(status === 409 && text.includes(code), `409 ${code}, not ${String(status)} ${text}`)
        must(!text.includes(dir) && !text.includes('fictional-value'), 'no program in the answer')
      }

      mkdirSync(dir, { recursive: true })
      writeFileSync(program, PROGRAM, { mode: 0o755 })
      await refused('custom_agent_remote_disabled')

      await openComputers(page)
      await openCustomAcp(page)
      await page.getByRole('switch', { name: SWITCH }).click()
      await page.getByRole('switch', { name: SWITCH, checked: true }).waitFor()
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-5-allowed.png') })
      await page.getByRole('button', { name: 'Cancel', exact: true }).click()
      await until('the computer to say it allows one', async () =>
        (await call('GET', '/agent/devices')).text.includes('"customAgentRemote":true'),
      )

      await refused('agent_instance_failed', join(dir, 'missing'))
      const added = await add()

      must(added.status === 201, `201, not ${String(added.status)} ${added.text}`)
      await refused('agent_instance_failed')
      await findRuntime(page, /^Echo from my phone/)
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-6-added.png') })
      await page.keyboard.press('Escape')
      await page.getByText('Back to app', { exact: true }).click()

      await newTask(page)
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      await pickInRow(page, hostname(), /Echo from my phone/)
      await send(page, 'Say hello, runtime from my phone')
      await page.getByText(REPLY).filter({ visible: true }).first().waitFor({ timeout: 120_000 })
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-7-turn.png') })

      // Removing it takes the saved program too, so another can be added.
      await page.evaluate(() => window.api.localRuntimeSetCustomAgent(null))
      await customListed(page, stack, false)
      await addAndAwaitModelRead(page, async () => {
        must((await add()).status === 201, 'a program to be added after the last was removed')
      })
      await page.evaluate(() => window.api.localRuntimeAllowRemoteCustomAgent(false))
      await page.evaluate(() => window.api.localRuntimeSetCustomAgent(null))
      await customListed(page, stack, false)
      rmSync(dir, { recursive: true, force: true })
    },
  },
]

// #6404: a program of the owner's own that speaks ACP, set in this computer's Settings…, runs a
// Task as the "Custom ACP" runtime. The program is a fictional stand-in with no model behind it.
// #9173: when it fails a turn, its owner reads its own error.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { artifacts, home, until } from './processes.ts'
import { findRuntime } from './runtime-list.ts'
import { newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Scenario } from './ui.ts'

const REPLY = 'Hello from the custom runtime.'
const FAILURE = 'turn failed: Provider is not configured: acme-cloud'

const PROGRAM = `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const out = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)

  if (id === undefined) return
  if (method === 'initialize') out({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  else if (method === 'session/new') out({ id, result: { sessionId: 'custom-1' } })
  else if (method === 'session/prompt' && line.includes('Fail this turn')) {
    out({ id, error: { code: -32603, message: ${JSON.stringify(FAILURE)} } })
  } else if (method === 'session/prompt') {
    out({
      method: 'session/update',
      params: {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ${JSON.stringify(REPLY)} } },
      },
    })
    out({ id, result: { stopReason: 'end_turn' } })
  } else out({ id, result: {} })
})
`

const dir = join(home, 'custom-runtime-e2e')
const program = join(dir, 'echo-acp.js')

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
      await until('the custom runtime to be listed', () =>
        page.evaluate(
          async (teamId) =>
            (await window.api.atlasListRuntimeInstances(teamId)).some(
              (instance) => instance.provider === 'custom',
            ),
          stack.teamId,
        ),
      )
    },
  },
  {
    name: 'a Task on the custom runtime runs the program',
    run: async (page) => {
      await newTask(page)
      await page.getByRole('button', { name: /^Runtime:/ }).click()
      await pickInRow(page, hostname(), /Custom ACP/)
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
      await page.getByText(FAILURE).filter({ visible: true }).first().waitFor({ timeout: 120_000 })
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
      await until('the custom runtime to be gone', () =>
        page.evaluate(
          async (teamId) =>
            !(await window.api.atlasListRuntimeInstances(teamId)).some(
              (instance) => instance.provider === 'custom',
            ),
          stack.teamId,
        ),
      )
    },
  },
]

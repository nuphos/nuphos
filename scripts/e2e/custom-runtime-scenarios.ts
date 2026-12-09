// #6404: a program of the owner's own that speaks ACP, set in this computer's Settings…, runs a
// Task as the "Custom runtime" runtime. The program is a fictional stand-in with no model behind it.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { artifacts, home, until } from './processes.ts'
import { newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Scenario } from './ui.ts'

const REPLY = 'Hello from the custom runtime.'

const PROGRAM = `#!/usr/bin/env node
const { createInterface } = require('node:readline')
const out = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line)

  if (id === undefined) return
  if (method === 'initialize') out({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  else if (method === 'session/new') out({ id, result: { sessionId: 'custom-1' } })
  else if (method === 'session/prompt') {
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
    name: 'a program set in Settings… is saved and listed as the custom runtime',
    run: async (page, stack) => {
      mkdirSync(dir, { recursive: true })
      writeFileSync(program, PROGRAM, { mode: 0o755 })
      await openComputers(page)
      await page.getByRole('button', { name: `Manage ${hostname()}` }).click()
      await page.getByRole('menuitem', { name: 'Settings…' }).click()
      await page
        .getByText('Run any ACP-compatible program as a runtime on this computer.')
        .waitFor()
      await page.getByRole('button', { name: 'Set up', exact: true }).click()
      await page.getByLabel('Command (absolute path)').fill(program)
      // The form runs below the dialog's fold.
      await page.getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded()
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-1-form.png') })
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await page.getByText('Custom runtime saved').first().waitFor()
      await page.getByText(program, { exact: true }).waitFor()
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-2-saved.png') })
      await page.getByRole('button', { name: 'Done' }).click()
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
      await pickInRow(page, hostname(), /Custom runtime/)
      await send(page, 'Say hello, custom runtime')
      await page.getByText(REPLY).filter({ visible: true }).first().waitFor({ timeout: 120_000 })
      await page.waitForTimeout(500)
      await page.screenshot({ path: join(artifacts, 'custom-runtime-3-turn.png') })
    },
  },
  {
    name: 'clearing the program and forgetting the custom agent takes the custom runtime away',
    run: async (page, stack) => {
      await page.evaluate(() => window.api.localRuntimeSetCustomAgent(null))
      rmSync(dir, { recursive: true, force: true })
      // Clearing the program leaves the computer's custom agent listed, so forget it too.
      await page.evaluate(async (teamId) => {
        const { deviceId } = await window.api.localRuntimeRefresh()

        if (!deviceId) throw new Error('This computer has no device id yet')
        await window.api.boxRemoveAgent(deviceId, teamId, 'custom')
      }, stack.teamId)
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

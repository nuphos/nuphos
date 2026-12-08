// #6331: a computer reporting more than 200 models lost its whole list and the picker kept
// saying it was waiting. Sends 417 models and opens the model menu: on a fixed head they are
// listed; on the parent the waiting text shows. Either way a screenshot is taken.
import { randomUUID } from 'node:crypto'

import { pickRuntime } from '../channel-helpers.ts'
import { artifacts } from '../processes.ts'
import { settingButton } from '../ui.ts'

import type { Scenario } from '../ui.ts'

export default {
  name: 'a computer that reports 417 models lists them all in the model menu',
  run: async (page, stack) => {
    const computer = 'E2E 417 models computer'
    const deviceId = randomUUID()
    const auth = { authorization: `Bearer ${stack.token}` }
    await fetch(`${stack.apiUrl}/agent/devices`, {
      method: 'PUT',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, label: computer, platform: 'darwin', allowLocalExec: true }),
    })
    const host = new WebSocket(
      `${stack.apiUrl.replace(/^http/, 'ws')}/agent/devices/${deviceId}/runtime-tunnel`,
      { headers: auth } as unknown as string[],
    )
    host.addEventListener('message', (event) => {
      if (String(event.data).includes('"ping"')) host.send(JSON.stringify({ t: 'pong' }))
    })
    await new Promise((opened, failed) => {
      host.addEventListener('open', opened)
      host.addEventListener('error', failed)
    })
    const models = Array.from({ length: 417 }, (_, i) => ({
      id: `openrouter/vendor-${i}/model-${i}`,
      name: `Model ${i}`,
    }))
    host.send(
      JSON.stringify({
        t: 'status',
        status: {
          agents: {
            'claude-code': {
              cli: { installed: true, loggedIn: true },
              models: { models, defaultModel: models[0]?.id, controls: {} },
            },
          },
        },
      }),
    )

    try {
      await page.getByRole('tab', { name: 'Bots' }).click()
      await page.locator('[data-sidebar-row]').filter({ hasText: 'E2E Bot' }).first().click()
      await pickRuntime(page, computer, /^Claude Code/)
      await (await settingButton(page, /^Model settings/)).click()
      const listed = page.getByText('Model 416', { exact: true })
      const waiting = page.getByText('Waiting for this computer to report its models…', {
        exact: false,
      })
      // Scroll or search the menu to Model 416 here if the list is virtualised.
      const shown = await Promise.race([
        listed.waitFor().then(() => 'listed'),
        waiting.waitFor().then(() => 'waiting'),
      ])
      await page.screenshot({ path: `${artifacts}/model-catalog-417-${shown}.png` })
      if (shown !== 'listed') throw new Error('The model menu is still waiting for the models')
      await page.keyboard.press('Escape')
      await pickRuntime(page, 'E2E fixture agent', /^E2E fixture agent.*Claude Code/)
    } finally {
      host.close()
      await fetch(`${stack.apiUrl}/agent/devices/${deviceId}`, { method: 'DELETE', headers: auth })
    }
  },
} satisfies Scenario

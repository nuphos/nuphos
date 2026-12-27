// #4103: Codex speaks only the OpenAI Responses API, so a custom provider that does not serve
// `<base URL>/responses` is refused when it is saved, with the reason in plain words.
// #6574: Antigravity on the Gemini API, or a gateway serving it, runs a turn with its own key.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'

import { openCodexCard } from './codex-card.ts'
import { artifacts, home, until } from './processes.ts'
import { newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { AddressInfo } from 'node:net'
import type { Page } from 'playwright-core'

/** This computer's own agent, linked and listed. */
async function adopt(page: Page, teamId: string, provider: 'codex' | 'antigravity') {
  const { deviceId } = await page.evaluate(() => window.api.localRuntimeRefresh())

  // Installed after the first start, it is listed once linked with its own sign-in (#6501).
  await page.evaluate((provider) => window.api.localRuntimeAdopt(provider), provider)
  await until(`this computer’s ${provider} runtime to be listed`, () =>
    page.evaluate(
      async ({ teamId, deviceId, provider }) =>
        (await window.api.atlasListRuntimeInstances(teamId)).some(
          (instance) => instance.provider === provider && instance.local?.deviceId === deviceId,
        ),
      { teamId, deviceId, provider },
    ),
  )

  return deviceId
}

/** Takes the page's screenshot in the light theme and in the dark one. */
export async function shots(page: Page, name: string) {
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => {
      document.documentElement.classList.remove('light', 'dark')
      document.documentElement.classList.add(theme)
    }, theme)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(artifacts, `${name}-${theme}.png`) })
  }
}

export const customProviderScenarios: Scenario[] = [
  {
    name: 'a Codex custom provider without the Responses API is refused at save, with the reason',
    run: async (page, stack) => {
      const asked: string[] = []
      // A chat-completions provider: `/v1/responses` refuses an empty body, as a provider that
      // serves the Responses API does, and a pasted endpoint gets a 404 under it.
      const provider = createServer((req, res) => {
        asked.push(req.url ?? '')
        res.writeHead(req.url === '/v1/responses' ? 400 : 404).end('{"detail":"Not Found"}')
      })

      await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
      const base = `http://127.0.0.1:${String((provider.address() as AddressInfo).port)}/v1`

      // This computer's own Codex, signed in: its runtime is what holds the custom provider.
      const bin = join(home, '.local', 'bin')
      const codex = join(bin, 'codex')

      mkdirSync(bin, { recursive: true })
      writeFileSync(
        codex,
        `#!/usr/bin/env node
const args = process.argv.slice(2)
if (args.includes('--version')) console.log('codex-cli 0.167.0')
else if (args[0] === 'login' && args[1] === 'status') console.log('Logged in using ChatGPT')
`,
        { mode: 0o755, flag: 'wx' },
      )
      let deviceId: string | undefined

      try {
        deviceId = await adopt(page, stack.teamId, 'codex')
        // Its custom provider is at the top of the runtime's details.
        await openComputers(page)
        const card = await openCodexCard(page, 'Open Codex details', 'Set up')
        const save = async (baseUrl: string) => {
          await card.getByLabel('Base URL').fill(baseUrl)
          await card.getByLabel('API key').fill('sk-e2e-provider')
          // Codex takes several model IDs, each in its own model catalog entry (#5214).
          await card.getByLabel('Model IDs').fill('model-a\nmodel-b')
          await card.getByRole('button', { name: 'Save', exact: true }).click()
        }

        await card.getByRole('button', { name: 'Set up', exact: true }).click()
        await save(`${base}/chat/completions`)
        // The toast, and the alert that reads it out.
        await page
          .getByText(/Codex needs the OpenAI Responses API, which this URL doesn’t serve/u)
          .first()
          .waitFor()
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(artifacts, 'custom-provider-1-refused.png') })
        if ((await page.getByText(/Error invoking remote method/u).count()) > 0)
          throw new Error('The refusal shows the IPC wrapper')

        // The base URL itself passes the check and is saved; a dev build keeps its key in memory.
        await save(base)
        await page.getByText('Custom provider saved').first().waitFor()
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(artifacts, 'custom-provider-2-base-url.png') })
        if (asked.join(' ') !== '/v1/chat/completions/responses /v1/responses')
          throw new Error(`The provider was asked ${asked.join(', ')}`)
        await card.getByRole('button', { name: 'Remove', exact: true }).click()
        await card.getByRole('button', { name: 'Set up', exact: true }).waitFor()
        // Escape closes the details and leaves Settings.
        await page.keyboard.press('Escape')
        await page.getByText('Back to app', { exact: true }).waitFor({ state: 'detached' })
      } finally {
        provider.close()
        await page
          .evaluate(
            ({ teamId, deviceId }) => window.api.boxRemoveAgent(deviceId, teamId, 'codex'),
            { teamId: stack.teamId, deviceId: deviceId ?? '' },
          )
          .catch(() => {})
        rmSync(codex, { force: true })
        await page.evaluate(() => window.api.localRuntimeRefresh())
      }
    },
  },
  {
    name: 'Antigravity on a Gemini API gateway runs a turn, its key only in the environment',
    // The app's model read can cross the cleanup's removal of the runtime (#8269).
    expected: /_antigravity\/model-config","status":404,"error_code":"runtime_not_found"/u,
    run: async (page, stack) => {
      const seen: { url: string; key?: string }[] = []
      // The Gemini API: a wrong key is a 400, and a turn streams its reply as server-sent events.
      const gateway = createServer((req, res) => {
        const key = req.headers['x-goog-api-key'] as string | undefined

        seen.push({ url: req.url ?? '', key })
        if (req.url === '/moved/v1beta/models')
          return res.writeHead(302, { location: '/gemini/v1beta/models' }).end()
        // The same gateway under another name, so a request it should not get is seen.
        if (req.url === '/away/v1beta/models')
          return res
            .writeHead(302, { location: `${base}/v1beta/models`.replace('127.0.0.1', 'localhost') })
            .end()
        if (key !== 'gm-e2e-fictional') return res.writeHead(400).end()
        if (req.url === '/gemini/v1beta/models') return res.writeHead(200).end('{"models":[]}')
        if (!/^\/gemini\/v1beta\/models\/[\w.-]+:streamGenerateContent\b/u.test(req.url ?? ''))
          return res.writeHead(404).end()
        const parts = [{ text: 'Hello from the Gemini gateway.' }]

        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.end(
          `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }] })}\r\n\r\n`,
        )
      })

      await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve))
      const base = `http://127.0.0.1:${String((gateway.address() as AddressInfo).port)}/gemini`
      const agy = join(home, '.local', 'bin', 'agy')
      let deviceId: string | undefined

      mkdirSync(dirname(agy), { recursive: true })
      copyFileSync(join(import.meta.dirname, 'fixture-agy.mjs'), agy)
      chmodSync(agy, 0o755)
      try {
        deviceId = await adopt(page, stack.teamId, 'antigravity')
        await openComputers(page)
        const computer = (
          (await page
            .getByRole('button', { name: `New runtime on ${hostname()}` })
            .getAttribute('aria-label')) ?? ''
        ).replace('New runtime on ', '')

        await page.getByRole('button', { name: 'Open Antigravity details' }).first().click()
        const card = page.getByRole('complementary', { name: /Antigravity/ })

        await card.getByRole('button', { name: 'Set up', exact: true }).click()
        // It runs Antigravity's own Gemini models, so it takes no model IDs.
        if ((await card.getByLabel('Model IDs').count()) > 0)
          throw new Error('Antigravity asks for model IDs')
        await card.getByLabel('Base URL').fill(base)
        await card.getByLabel('API key').fill('gm-e2e-wrong')
        await card.getByRole('button', { name: 'Test connection' }).click()
        await card.getByText('The provider turned down this key.').waitFor()
        await card.getByLabel('API key').fill('gm-e2e-fictional')
        await card.getByRole('button', { name: 'Test connection' }).click()
        await card.getByText('Key accepted').waitFor()
        await shots(page, 'antigravity-provider-1-tested')
        // A redirect is followed within the host; one to another host is reported, not asked.
        const testUrl = async (path: string, says: string) => {
          const asked = seen.length

          await card.getByLabel('Base URL').fill(base.replace(/gemini$/u, path))
          await card.getByRole('button', { name: 'Test connection' }).click()
          await card.getByText(says).waitFor()

          return seen.slice(asked).map(({ url }) => url)
        }
        const followed = await testUrl('moved', 'Key accepted')
        const refused = await testUrl('away', 'This URL redirects to another address.')

        await shots(page, 'antigravity-provider-1-redirect')
        if (followed.length !== 2 || refused.length !== 1)
          throw new Error(`The gateway was asked ${JSON.stringify([followed, refused])}`)
        await card.getByLabel('Base URL').fill(base)
        await card.getByRole('button', { name: 'Save', exact: true }).click()
        await page.getByText('Custom provider saved').first().waitFor()
        await shots(page, 'antigravity-provider-2-saved')

        // agy reads the switch from its settings.json, and the key and URL from its launch.
        const { workspace } = await page.evaluate(() => window.api.localRuntimeGetState())
        const settings = join(
          dirname(workspace ?? ''),
          'antigravity-home',
          '.gemini',
          'antigravity-cli',
          'settings.json',
        )
        const read = () => readFileSync(settings, 'utf8')

        if (JSON.stringify(JSON.parse(read())) !== '{"modelProvider":"gemini"}')
          throw new Error(`Antigravity's settings.json: ${read()}`)
        // Escape closes the details and leaves Settings.
        await page.keyboard.press('Escape')
        await page.getByText('Back to app', { exact: true }).waitFor({ state: 'detached' })

        await newTask(page)
        await page.getByRole('button', { name: /^Runtime:/ }).click()
        await pickInRow(page, computer, /Antigravity/u)
        await send(page, 'Say hello, Antigravity')
        await page
          .getByText('Hello from the Gemini gateway.')
          .filter({ visible: true })
          .first()
          .waitFor({ timeout: 180_000 })
        await shots(page, 'antigravity-provider-3-turn')
        if (!seen.some(({ url }) => url.includes(':streamGenerateContent')))
          throw new Error(`The gateway was asked ${JSON.stringify(seen.map(({ url }) => url))}`)

        // Removed, Antigravity is back on its Google sign-in.
        await openComputers(page)
        await page.getByRole('button', { name: 'Open Antigravity details' }).first().click()
        await card.getByRole('button', { name: 'Remove', exact: true }).click()
        await card.getByRole('button', { name: 'Set up', exact: true }).waitFor()
        await until('the switch to the Gemini API to go', async () => read().trim() === '{}')
        await page.keyboard.press('Escape')
        await page.getByText('Back to app', { exact: true }).waitFor({ state: 'detached' })
      } finally {
        gateway.close()
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await page
          .evaluate(
            ({ teamId, deviceId }) => window.api.boxRemoveAgent(deviceId, teamId, 'antigravity'),
            { teamId: stack.teamId, deviceId: deviceId ?? '' },
          )
          .catch(() => {})
        rmSync(agy, { force: true })
        await page.evaluate(() => window.api.localRuntimeRefresh())
      }
    },
  },
]

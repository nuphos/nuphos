// #5183: this computer's Codex signs in with an API key through New runtime, a turned-down key
// says so, and its custom provider is tested before it is saved, with each answer in the form.
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { hostname } from 'node:os'
import { join } from 'node:path'

import { openCodexCard } from './codex-card.ts'
import { artifacts, home, until } from './processes.ts'
import { escapeRuntimeSettings, openComputers } from './ui.ts'

import type { Scenario } from './ui.ts'
import type { AddressInfo } from 'node:net'
import type { Page } from 'playwright-core'

// A Codex CLI that signs in with any key but one with "revoked" in it, and keeps the key where
// `CODEX_HOME` says, as the real one does with `cli_auth_credentials_store="file"`.
const CODEX = `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), os = require('os')
const args = process.argv.slice(2)
const auth = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'auth.json')
if (args.includes('--version')) console.log('codex-cli 0.167.0')
else if (args.includes('--device-auth')) {
  // The account sign-in waits here; a key sent meanwhile replaces it.
  console.log('https://auth.openai.com/codex/device\\nEnter this one-time code\\n  E2E0-CODE1')
  setInterval(() => {}, 1000)
} else if (args.includes('--with-api-key')) {
  const key = fs.readFileSync(0, 'utf8').trim()
  if (key.includes('revoked')) {
    console.error('Error: 401 Unauthorized: Incorrect API key provided')
    process.exit(1)
  }
  fs.mkdirSync(path.dirname(auth), { recursive: true })
  fs.writeFileSync(auth, JSON.stringify({ OPENAI_API_KEY: key }))
} else if (args.includes('status')) {
  if (fs.existsSync(auth)) console.log('Logged in using an API key')
  else {
    console.error('Not logged in')
    process.exit(1)
  }
}
`

const shot = (page: Page, name: string) =>
  page.waitForTimeout(400).then(() => page.screenshot({ path: join(artifacts, `${name}.png`) }))

/** The app's own folder for this account, where it keeps the saved custom providers. */
function userDir(userId: string): string {
  const config = join(home, '.config')
  const found = readdirSync(config)
    .map((name) => join(config, name, 'local-runtime', 'users', userId))
    .find((dir) => existsSync(dir))

  if (!found) throw new Error(`No local-runtime folder for ${userId} under ${config}`)

  return found
}

export const runtimeSettingsScenarios: Scenario[] = [
  {
    name: 'Codex signs in with an API key through New runtime, and its custom provider is tested first',
    run: async (page, stack) => {
      // Answers as a Responses API does: 401 for a turned-down key, 400 for an empty body.
      const provider = createServer((req, res) => {
        let status = req.url === '/v1/responses' ? 400 : 404

        if (req.headers.authorization?.includes('wrong')) status = 401
        res.writeHead(status).end('{"detail":"e2e"}')
      })

      await new Promise<void>((resolve) => provider.listen(0, '127.0.0.1', resolve))
      const base = `http://127.0.0.1:${String((provider.address() as AddressInfo).port)}/v1`
      // A port nothing answers on: one that was free a moment ago.
      const closed = createServer()

      await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
      const silent = `http://127.0.0.1:${String((closed.address() as AddressInfo).port)}/v1`

      closed.close()
      const bin = join(home, '.local', 'bin')
      const codex = join(bin, 'codex')
      // The computer's own Codex login, which its agent links to.
      const login = join(home, '.codex', 'auth.json')
      let saved: string | undefined
      let deviceId: string | undefined

      mkdirSync(bin, { recursive: true })
      writeFileSync(codex, CODEX, { mode: 0o755, flag: 'wx' })
      mkdirSync(join(home, '.codex'), { recursive: true })
      writeFileSync(login, '{"OPENAI_API_KEY":"sk-e2e-own"}', { flag: 'wx' })
      try {
        const { userId, ...state } = await page.evaluate(() => window.api.localRuntimeRefresh())

        deviceId = state.deviceId
        // Linked with the computer's own sign-in (#6501), which then lapses.
        await page.evaluate(() => window.api.localRuntimeAdopt('codex'))
        rmSync(login)
        await page.evaluate(() => window.api.localRuntimeRefresh())
        await until('this computer’s Codex runtime to be listed', () =>
          page.evaluate(
            async ({ teamId, deviceId }) =>
              (await window.api.atlasListRuntimeInstances(teamId)).some(
                (instance) =>
                  instance.provider === 'codex' && instance.local?.deviceId === deviceId,
              ),
            { teamId: stack.teamId, deviceId },
          ),
        )
        await openComputers(page)
        // Signed out, it is not listed: New runtime signs it in.
        await page.getByRole('button', { name: `New runtime on ${hostname()}` }).click()
        await page.getByRole('menuitem', { name: 'Sign in to Codex' }).click()

        // Account or key: the key one, a turned-down key first.
        const dialog = page.getByRole('dialog', { name: 'Sign in with ChatGPT' })

        await dialog.getByRole('button', { name: /^API key/u }).click({ timeout: 60_000 })
        const key = dialog.getByLabel('OpenAI API key')
        const signIn = async (value: string) => {
          await key.fill(value)
          await dialog.getByRole('button', { name: 'Sign in', exact: true }).click()
        }

        await shot(page, 'runtime-settings-1-key')
        await signIn('sk-e2e-revoked-0000000000000000')
        await dialog.getByText(/didn’t accept this key/u).waitFor()
        await shot(page, 'runtime-settings-2-key-rejected')
        await dialog.getByRole('button', { name: 'Enter another key' }).click()
        await signIn('sk-e2e-accepted-000000000000000')
        await dialog.waitFor({ state: 'detached', timeout: 60_000 })
        // Signed in, it is listed again.
        const card = await openCodexCard(page, /^Codex\b/u, 'Set up')

        await shot(page, 'runtime-settings-3-key-accepted')

        // The custom provider: the URL rule as it is typed.
        await card.getByRole('button', { name: 'Set up', exact: true }).click()
        const url = card.getByLabel('Base URL')

        await url.fill('http://gateway.example')
        await card.getByText('The base URL must use https://, or http:// to localhost.').waitFor()
        await shot(page, 'runtime-settings-4-url-rule')
        await card.getByLabel('API key', { exact: true }).fill('sk-e2e-wrong-provider')
        const test = async (baseUrl: string, answer: string | RegExp) => {
          await url.fill(baseUrl)
          await card.getByRole('button', { name: 'Test connection' }).click()
          await card.getByText(answer).first().waitFor({ timeout: 20_000 })
        }

        await test(base, 'The provider turned down this key.')
        await shot(page, 'runtime-settings-5-test-key')
        await card.getByLabel('API key', { exact: true }).fill('sk-e2e-provider')
        await test(new URL('/chat-only', base).href, /Codex needs the OpenAI Responses API/u)
        await shot(page, 'runtime-settings-6-test-api')
        await test(silent, /Couldn’t reach/u)
        await card.getByRole('button', { name: 'Save anyway' }).waitFor()
        await shot(page, 'runtime-settings-7-test-unreachable')
        await test(base, 'Key accepted')
        await shot(page, 'runtime-settings-8-test-passed')
        // Saved; a dev build keeps the key in memory. It is never shown again, only replaced.
        saved = join(userDir(userId ?? ''), 'custom-providers.json')
        await card.getByRole('button', { name: 'Save', exact: true }).click()
        await card.getByRole('button', { name: 'Edit', exact: true }).waitFor()
        await shot(page, 'runtime-settings-9-saved')
        await card.getByRole('button', { name: 'Edit', exact: true }).click()
        await card.getByText('•••• saved').waitFor()
        await shot(page, 'runtime-settings-10-key-saved')
        await card.getByRole('button', { name: 'Replace' }).click()
        await card.getByLabel('API key', { exact: true }).waitFor()
        await shot(page, 'runtime-settings-11-replace')
        await card.getByRole('button', { name: 'Cancel', exact: true }).click()
        await escapeRuntimeSettings(page)
      } finally {
        provider.close()
        if (saved) rmSync(saved, { force: true })
        await page.evaluate(() => window.api.localRuntimeApplyApiKey('codex', null)).catch(() => {})
        await page
          .evaluate(
            ({ teamId, deviceId }) => window.api.boxRemoveAgent(deviceId, teamId, 'codex'),
            { teamId: stack.teamId, deviceId: deviceId ?? '' },
          )
          .catch(() => {})
        rmSync(login, { force: true })
        rmSync(codex, { force: true })
        await page.evaluate(() => window.api.localRuntimeRefresh())
      }
    },
  },
]

// A Codex on Azure OpenAI and a Claude Code on a gateway, each added on this computer with a
// provider of its own, run a real turn on a loopback stub; removing one deletes its own. Every key
// is fictional, and a dev build keeps it in memory.
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'

import { AZURE_STAND_IN_PORT, anthropicStub, azureStub } from './agent-provider-stubs.ts'
import { artifacts, home, until } from './processes.ts'
import { openRuntime } from './runtime-list.ts'
import { agentOnline, startSecondComputer } from './second-computer.ts'
import { escapeRuntimeSettings, newTask, openComputers, pickInRow, send } from './ui.ts'

import type { Request } from './agent-provider-stubs.ts'
import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

/** A vendor's CLI from npm where the computer with home `root` looks for it; whatever was there comes back after. */
export async function install(bin: string, pkg: string, root = home): Promise<() => void> {
  const link = join(root, '.local', 'bin', bin)
  const aside = `${link}.e2e-aside`
  const dir = mkdtempSync(join(tmpdir(), `nuphos-e2e-${bin}-`))

  // Not the sync call: the stack's stubs run in this process and must keep answering meanwhile.
  await promisify(execFile)('npm', ['install', '--no-audit', '--no-fund', pkg], { cwd: dir })
  mkdirSync(dirname(link), { recursive: true })
  if (existsSync(link)) renameSync(link, aside)
  symlinkSync(join(dir, 'node_modules', '.bin', bin), link)

  return () => {
    rmSync(link, { force: true })
    if (existsSync(aside)) renameSync(aside, link)
    rmSync(dir, { recursive: true, force: true })
  }
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(artifacts, `agent-provider-${name}.png`) })
}

/** Adds `agent` named `label` on `computer`, its provider filled in by `fill`. */
async function add(
  page: Page,
  agent: string,
  label: string,
  fill: () => Promise<void>,
  computer = hostname(),
) {
  await openComputers(page)
  await page.getByRole('button', { name: `New runtime on ${computer}` }).click()
  await page.getByRole('menuitem', { name: agent, exact: true }).click()
  await page.getByLabel('Runtime name').fill(label)
  await fill()
  await page.getByRole('button', { name: 'Continue' }).click()
  // Saved with its runtime, it has no sign-in to go through.
  await page.getByText(/ is ready on /).waitFor({ timeout: 60_000 })
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByText('Back to app', { exact: true }).click()
}

async function turn(page: Page, computer: string, label: string, reply: string) {
  await newTask(page)
  await page.getByRole('button', { name: /^Runtime:/ }).click()
  await pickInRow(page, computer, new RegExp(label))
  await send(page, `Say hello, ${label}`)
  // An earlier Task's same reply stays in the page, hidden.
  await page.getByText(reply).filter({ visible: true }).first().waitFor({ timeout: 180_000 })
}

/** An added runtime's provider in its details, opened for editing and never saved. */
async function details(page: Page, label: string, name: string) {
  await openComputers(page)
  await openRuntime(page, label)
  const card = page.getByRole('complementary', { name: new RegExp(label) })

  await card.getByRole('button', { name: 'Edit', exact: true }).click()
  await card.getByText('•••• saved').waitFor()
  await shot(page, name)
  await card.getByRole('button', { name: 'Cancel', exact: true }).click()
  await escapeRuntimeSettings(page)
}

/** What a phone asks the backend about the provider of one of this computer's agents. */
async function phone(stack: Stack, method: string, path: string, body?: object) {
  const query = body ? '' : `?teamId=${stack.teamId}`
  const response = await fetch(`${stack.apiUrl}/agent/devices${path}${query}`, {
    method,
    headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
    ...(body && { body: JSON.stringify({ teamId: stack.teamId, ...body }) }),
  })

  return `${String(response.status)} ${await response.text()}`
}

/** The provider of `instanceId` moved from `from` to `to`, tested first, all from a phone. */
async function moveFromPhone(stack: Stack, instanceId: string, from: string, to: string) {
  const listed = JSON.parse((await phone(stack, 'GET', '')).slice(4)) as {
    devices: { deviceId: string; customProviders?: string[] }[]
  }
  const device = listed.devices.find((one) => one.customProviders?.includes('claude-code'))

  if (!device) throw new Error(`No computer takes a custom provider: ${JSON.stringify(listed)}`)
  const path = `/${device.deviceId}/agents/${instanceId}/custom-provider`
  const provider = { baseUrl: to, models: ['claude-e2e-model'] }
  const apiKey = 'e2e-fictional-key'
  const expect = async (answer: Promise<string>, expected: RegExp) => {
    const got = await answer

    if (!expected.test(got) || got.includes(apiKey))
      throw new Error(`Expected ${String(expected)}, got ${got}`)
  }

  await expect(phone(stack, 'GET', path), new RegExp(`^200 .*"${from}".*"hasKey":true`, 'u'))
  await expect(phone(stack, 'POST', `${path}/check`, { ...provider, apiKey }), /"reached":true/u)
  // The saved key belongs to the first gateway, so another one is never sent it.
  await expect(phone(stack, 'PUT', path, provider), /^409 .*custom_provider_key_required/u)
  await expect(phone(stack, 'PUT', path, { ...provider, apiKey }), /^200 /u)
  await expect(phone(stack, 'GET', path), new RegExp(`^200 .*"${to}".*"hasKey":true`, 'u'))

  return async () => {
    await expect(phone(stack, 'DELETE', path), /^204 /u)
    await expect(phone(stack, 'GET', path), /^200 .*"provider":null/u)
  }
}

const turns = (seen: Request[], path: RegExp) =>
  seen.filter((request) => request.method === 'POST' && path.test(request.url))

export const agentProviderScenarios: Scenario[] = [
  {
    name: 'a Codex on Azure OpenAI and a Claude Code on a gateway each run a turn, one moves from a phone, and removing one deletes its own',
    // Moving to another gateway without its key is refused on purpose.
    expected: /"error_code":"custom_provider_key_required"/u,
    run: async (page, stack) => {
      const azure = await azureStub(AZURE_STAND_IN_PORT, 'Hello from Azure.')
      const gateway = await anthropicStub('Hello from the gateway.')
      const second = await anthropicStub('Hello from the second gateway.')
      const uninstall: (() => void)[] = []
      const added: string[] = []
      const remove = (instanceId: string) =>
        page.evaluate(
          async ({ teamId, instanceId }) => {
            const { deviceId } = await window.api.localRuntimeGetState()

            await window.api.boxRemoveAgent(deviceId ?? '', teamId, instanceId)
          },
          { teamId: stack.teamId, instanceId },
        )

      // A computer's signed-out agent is signed in before another is added (newAgentAction); a
      // provider of its own stands in for this one's sign-in.
      const signIn = (on: boolean) =>
        page.evaluate(
          async ({ on, gateway }) => {
            const key = 'e2e-fictional-key'

            await window.api.localRuntimeSetCustomProvider(
              'codex',
              on
                ? {
                    type: 'azure',
                    baseUrl: 'https://acme-default.openai.azure.com',
                    apiKey: key,
                    models: ['gpt-4o-prod'],
                  }
                : null,
            )
            await window.api.localRuntimeSetCustomProvider(
              'claude-code',
              on ? { baseUrl: gateway, apiKey: key, models: ['claude-e2e-model'] } : null,
            )
          },
          { on, gateway: gateway.url },
        )

      try {
        uninstall.push(await install('codex', '@openai/codex@0.172.0'))
        uninstall.push(await install('claude', '@anthropic-ai/claude-code@2.1.332'))
        await page.evaluate(() => {
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await page.evaluate(() => window.api.localRuntimeRefresh())
        await signIn(true)
        await openComputers(page)
        const computer = (
          (await page
            .getByRole('button', { name: `New runtime on ${hostname()}` })
            .getAttribute('aria-label')) ?? ''
        ).replace('New runtime on ', '')

        await page.keyboard.press('Escape')
        await add(page, 'Codex', 'Acme Azure', async () => {
          await page.getByRole('combobox', { name: 'Provider' }).click()
          await shot(page, '1-codex-providers')
          await page.getByRole('option', { name: 'Azure OpenAI' }).click()
          await page.getByLabel('Resource name').fill('acme-openai')
          await page.getByLabel('API key').fill('e2e-fictional-key')
          await page.getByLabel('Deployment names').fill('gpt-4o-prod')
          await shot(page, '2-codex-azure')
        })
        await add(page, 'Claude Code', 'Acme gateway', async () => {
          await page.getByRole('combobox', { name: 'Provider' }).click()
          await shot(page, '3-claude-providers')
          await page.getByRole('option', { name: 'Custom endpoint' }).click()
          await page.getByLabel('Base URL').fill(gateway.url)
          await page.getByLabel('API key').fill('e2e-fictional-key')
          await page.getByLabel('Model IDs').fill('claude-e2e-model')
          await shot(page, '4-claude-custom')
        })
        const { instances = [], instanceProviders = {} } = await page.evaluate(() =>
          window.api.localRuntimeGetState(),
        )
        const [codex, claude] = ['Acme Azure', 'Acme gateway'].map(
          (label) => instances.find((instance) => instance.label === label)?.instanceId ?? '',
        )

        added.push(codex, claude)
        if (!instanceProviders[codex] || !instanceProviders[claude])
          throw new Error(`Both providers: ${JSON.stringify(instanceProviders)}`)

        await turn(page, computer, 'Acme Azure', 'Hello from Azure.')
        await turn(page, computer, 'Acme gateway', 'Hello from the gateway.')
        await shot(page, '5-turn')
        await details(page, 'Acme Azure', '6-codex-details')
        await details(page, 'Acme gateway', '7-claude-details')
        // Azure's v1 API: no api-version, the key as a bearer token, the deployment as the model.
        const codexTurns = turns(azure.seen, /^\/openai\/v1\/responses$/u)
        const claudeTurns = turns(gateway.seen, /^\/v1\/messages(\?|$)/u)

        if (
          codexTurns.length === 0 ||
          codexTurns.some((request) => !request.bearer || request.model !== 'gpt-4o-prod') ||
          claudeTurns.length === 0 ||
          claudeTurns.some((request) => !request.bearer || request.model !== 'claude-e2e-model')
        )
          throw new Error(`Asked ${JSON.stringify({ azure: azure.seen, gateway: gateway.seen })}`)

        // The workspace is <data dir>/users/<user>/workspace; each added runtime is under
        // instances. Codex reads its key from the launch, never from config.toml.
        const workspace =
          (await page.evaluate(() => window.api.localRuntimeGetState())).workspace ?? ''
        const instanceDir = (id: string) =>
          join(dirname(dirname(dirname(workspace))), 'instances', id)
        // Read that one file: Codex adds and removes scratch directories in its home as it runs,
        // so walking the whole instance can find one already gone.
        const config = readFileSync(
          join(instanceDir(codex), 'users', basename(dirname(workspace)), 'codex-home/config.toml'),
          'utf8',
        )

        if (!config.includes('name = "Azure"') || config.includes('e2e-fictional-key'))
          throw new Error(`Codex's config.toml: ${config}`)

        await remove(codex)
        added.shift()
        await until('the removed runtime’s directory and provider to go', async () => {
          const state = await page.evaluate(() => window.api.localRuntimeGetState())

          return (
            !existsSync(instanceDir(codex)) &&
            !state.instanceProviders?.[codex] &&
            Boolean(state.instanceProviders?.[claude])
          )
        })
        // The one left still runs on its own provider.
        const before = claudeTurns.length

        await turn(page, computer, 'Acme gateway', 'Hello from the gateway.')
        if (turns(gateway.seen, /^\/v1\/messages(\?|$)/u).length === before)
          throw new Error('Claude Code did not ask its gateway after Codex went')

        const removeFromPhone = await moveFromPhone(stack, claude, gateway.url, second.url)

        await turn(page, computer, 'Acme gateway', 'Hello from the second gateway.')
        await shot(page, '8-moved-from-phone')
        await removeFromPhone()
        if (
          (await page.evaluate(() => window.api.localRuntimeGetState())).instanceProviders?.[claude]
        )
          throw new Error('The computer kept the provider a phone removed')
      } finally {
        for (const instanceId of added) await remove(instanceId).catch(() => {})
        await signIn(false).catch(() => {})
        azure.server.close()
        gateway.server.close()
        second.server.close()
        for (const undo of uninstall) undo()
        await page.evaluate(() => window.api.localRuntimeRefresh())
      }
    },
  },
  {
    // `nuphos agent`, as a Box or a server runs it: no window of its own to set a provider in.
    name: 'a Claude Code added on another computer from here runs on a gateway of its own, also after that computer restarts, until it is removed from here',
    run: async (page, stack) => {
      const computer = 'E2E gateway server'
      const label = 'Acme server'
      const gateway = await anthropicStub('Hello from the server’s gateway.')
      const host = await startSecondComputer(stack, computer)
      const keys = join(host.home, '.nuphos-agent', 'provider-keys.json')
      let uninstall = () => {}

      try {
        uninstall = await install('claude', '@anthropic-ai/claude-code@2.1.332', host.home)
        await add(
          page,
          'Claude Code',
          label,
          async () => {
            await page.getByRole('combobox', { name: 'Provider' }).click()
            await page.getByRole('option', { name: 'Custom endpoint' }).click()
            await page.getByLabel('Base URL').fill(gateway.url)
            await page.getByLabel('API key').fill('e2e-fictional-key')
            await page.getByLabel('Model IDs').fill('claude-e2e-model')
            // Tested from that computer, which has no agent yet.
            await page.getByRole('button', { name: 'Test connection' }).click()
            await page.getByText(/^Reached 127\.0\.0\.1/u).waitFor()
            await shot(page, '9-server-new')
          },
          computer,
        )
        await turn(page, computer, label, 'Hello from the server’s gateway.')
        if ((statSync(keys).mode & 0o777) !== 0o600)
          throw new Error('Another account on the computer can read the keys')

        await host.stop()
        await host.start()
        await agentOnline(stack, stack.token, host.deviceId)
        const before = turns(gateway.seen, /^\/v1\/messages(\?|$)/u).length

        await turn(page, computer, label, 'Hello from the server’s gateway.')
        const asked = turns(gateway.seen, /^\/v1\/messages(\?|$)/u)

        if (asked.length === before || asked.some((request) => !request.bearer))
          throw new Error(`Asked after the restart: ${JSON.stringify(asked)}`)

        await openComputers(page)
        await openRuntime(page, label)
        const card = page.getByRole('complementary', { name: new RegExp(label) })

        await card.getByText(/^127\.0\.0\.1:\d+ · claude-e2e-model$/u).waitFor()
        await shot(page, '10-server-details')
        await card.getByRole('button', { name: 'Remove', exact: true }).click()
        await card.getByRole('button', { name: 'Set up', exact: true }).waitFor()
        await shot(page, '11-server-removed')
        if (readFileSync(keys, 'utf8').includes('e2e-fictional-key'))
          throw new Error('The computer kept the key of a removed provider')
        await escapeRuntimeSettings(page)
      } finally {
        await host.stop()
        gateway.server.close()
        uninstall()
      }
    },
  },
]

// Scenarios about connecting a provider from the Connectors dialog.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'

import { renameMcpServer } from './bot-access-db.ts'
import { googleMeetScenarios } from './google-meet-scenarios.ts'
import { managedConnectorScenarios } from './managed-connector-scenarios.ts'
import { artifacts, until } from './processes.ts'

import type { Scenario } from './ui.ts'

// What Cloudflare's authorize endpoint sends back, before any sign-in, for a
// scope the OAuth client is not registered for.
const REJECTION =
  "The requested scope is invalid, unknown, or malformed. The OAuth 2.0 Client is not allowed to request scope 'dns-firewall.read'."

export const connectorScenarios: Scenario[] = [
  {
    // #3848: Connect used to leave the dialog for Settings without starting authorization.
    name: 'a personal Connect starts authorization without leaving the current route',
    run: async (page) => {
      const fixture = await page.evaluateHandle(async (modulePath) => {
        const { api } = await import(modulePath)
        const originalStart = api.atlasStartPersonalCredential
        const originalOpen = api.appOpenExternal
        const started: string[] = []
        const opened: string[] = []
        const authorizeUrl = 'https://github.com/login/oauth/authorize?client_id=e2e&state=e2e'

        api.atlasStartPersonalCredential = async (provider: string) => {
          started.push(provider)

          return { authorizeUrl }
        }
        api.appOpenExternal = async (url: string) => {
          opened.push(url)
        }

        return {
          started,
          opened,
          authorizeUrl,
          restore: () => {
            api.atlasStartPersonalCredential = originalStart
            api.appOpenExternal = originalOpen
          },
        }
      }, '/src/api.ts')

      try {
        await page.getByRole('button', { name: 'Connectors' }).click()
        const dialog = page.getByRole('dialog', { name: 'Connectors', exact: true })
        const route = page.url()

        await dialog.getByRole('button', { name: 'Add GitHub', exact: true }).click()
        const service = page.getByRole('dialog', { name: 'GitHub', exact: true })

        await service.getByRole('button', { name: 'Connect', exact: true }).click()
        await until('the personal OAuth URL to open', async () =>
          fixture.evaluate((state) => state.opened.length > 0),
        )
        const evidence = await fixture.evaluate((state) => ({
          providerRequests: state.started,
          openedUrls: state.opened,
          expectedUrl: state.authorizeUrl,
        }))

        assert.deepEqual(evidence.providerRequests, ['github'])
        assert.deepEqual(evidence.openedUrls, [evidence.expectedUrl])
        assert.equal(page.url(), route)
        await service.waitFor({ state: 'visible' })
        assert.equal(
          await page.getByRole('heading', { name: 'Personal Credentials', exact: true }).count(),
          0,
        )
        writeFileSync(
          `${artifacts}/personal-connect-start.json`,
          JSON.stringify({ ...evidence, routeBefore: route, routeAfter: page.url() }, null, 2),
        )
        await page.screenshot({ path: `${artifacts}/personal-connect-start.png` })
        await service.getByLabel('Close modal').click()
      } finally {
        await fixture.evaluate((state) => state.restore())
        await fixture.dispose()
      }
    },
  },
  {
    // #2918: Cloudflare's rejection reached only the nuphos:// deep link; when the app did
    // not receive it, the dialog waited ten minutes and people retried.
    name: 'Cloudflare rejecting the authorization shows its reason in the app',
    run: async (page, stack) => {
      await page.getByRole('button', { name: 'Connectors' }).click()
      await page.getByLabel('Add Cloudflare').click()
      const connect = page.getByRole('button', { name: 'Connect with Cloudflare' })

      await connect.waitFor()
      // A new connection is private to whoever connects it; the dialog asks no share choice.
      assert.equal(await page.getByText('Who can use it').count(), 0)
      assert.equal(await page.getByRole('button', { name: 'All members', exact: true }).count(), 0)
      await page.screenshot({ path: `${artifacts}/cloudflare-connect.png` })
      await connect.click()
      await page.getByText('Waiting for browser authorization…').waitFor()
      assert.equal(stack.cloudflareShare() ?? undefined, undefined)
      await page.screenshot({ path: `${artifacts}/cloudflare-waiting.png` })
      // Cloudflare's redirect, answered in place of it. No deep link reaches the app.
      const query = new URLSearchParams({
        state: stack.cloudflareState(),
        error: 'invalid_scope',
        error_description: REJECTION,
      })
      const response = await fetch(`${stack.apiUrl}/cloudflare-app/setup?${query.toString()}`)

      if (!response.ok) throw new Error(`The callback answered ${String(response.status)}`)
      const toasts = page.getByRole('region', { name: 'Notifications' })

      await toasts.getByText(/not allowed to request scope 'dns-firewall\.read'/).waitFor()
      await page.screenshot({ path: `${artifacts}/cloudflare-rejected.png` })
      // Error toasts stay until dismissed; this one would cover the next scenario's dialogs.
      await toasts.getByLabel('Dismiss', { exact: true }).click()
      await page.keyboard.press('Escape')
      await page.getByRole('dialog', { name: 'Connect Cloudflare' }).waitFor({ state: 'detached' })
      // Leave Connectors closed for the next scenario.
      const connectors = page.getByRole('dialog', { name: 'Connectors' })

      await connectors.getByLabel('Close modal').click()
      await connectors.waitFor({ state: 'detached' })
    },
  },
  {
    // #6697: custom MCP servers are added, edited and deleted in Connectors, not Team Settings.
    name: 'a custom MCP server is added, edited and deleted from Connectors',
    // The refused name and URL below.
    expected: /"error_code":"validation_error"/,
    run: async (page, stack) => {
      const servers = async () => {
        const response = await fetch(`${stack.apiUrl}/teams/${stack.teamId}/mcp-servers`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })

        return ((await response.json()) as { mcpServers: { url: string }[] }).mcpServers
      }

      await page.getByRole('button', { name: 'Connectors', exact: true }).click()
      const connectors = page.getByRole('dialog', { name: 'Connectors', exact: true })

      await connectors.getByRole('button', { name: 'Add Custom MCP server', exact: true }).click()
      const created = page.getByRole('dialog', { name: 'New MCP server' })

      const name = created.getByRole('textbox').first()
      const save = created.getByRole('button', { name: 'Save', exact: true })

      // A name the backend refuses is flagged at its field before anything is sent.
      await name.fill('MCP Portal')
      assert.equal(await name.getAttribute('aria-invalid'), 'true')
      assert.equal(await save.isDisabled(), true)
      await page.screenshot({ path: `${artifacts}/custom-mcp-name.png` })
      // So is one that reads like Nuphos's own servers, which the backend refuses too.
      await name.fill('nuphos_tools')
      await created.getByText('This name is reserved by Nuphos.').waitFor()
      assert.equal(await save.isDisabled(), true)
      await page.screenshot({ path: `${artifacts}/custom-mcp-name-reserved.png` })
      const refused = await fetch(`${stack.apiUrl}/teams/${stack.teamId}/mcp-servers`, {
        method: 'POST',
        headers: { authorization: `Bearer ${stack.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'nuphos_tools', url: 'https://mcp.example.com/e2e' }),
      })

      assert.equal(refused.status, 400)
      // What only the backend checks is named in its refusal.
      await name.fill('e2e-tools')
      await created.getByRole('textbox').nth(1).fill('https://mcp.example.com/e2e?key=1')
      await save.click()
      const toasts = page.getByRole('region', { name: 'Notifications' })
      // Static headers are tried right after saving, and nothing answers at this address.
      const keepAsIs = async (name: string) => {
        const check = page.getByRole('dialog', { name, exact: true })

        await check.getByRole('button', { name: 'Keep as is', exact: true }).click()
        await check.waitFor({ state: 'detached' })
      }

      await toasts.getByText(/url: URL must not contain a query or fragment/).waitFor()
      await page.screenshot({ path: `${artifacts}/custom-mcp-url-refused.png` })
      await toasts.getByLabel('Dismiss', { exact: true }).click()
      await created.getByRole('textbox').nth(1).fill('https://mcp.example.com/e2e')
      await save.click()
      await keepAsIs('e2e-tools')
      await until('the MCP server to be saved', async () => (await servers()).length === 1)

      // One saved before its name was reserved can still be edited under it.
      renameMcpServer(stack, 'nuphos-tools_x')
      await page.reload()
      await page.getByRole('button', { name: 'Connectors', exact: true }).click()
      await connectors.getByRole('button', { name: 'Open Custom MCP server', exact: true }).click()
      // The connector's own page replaces the list.
      await page.getByRole('button', { name: 'Edit', exact: true }).click()
      const edited = page.getByRole('dialog', { name: 'Edit MCP server' })

      assert.equal(await edited.getByRole('textbox').first().inputValue(), 'nuphos-tools_x')
      await edited.getByRole('textbox').nth(1).fill('https://mcp.example.com/e2e-v2')
      await edited.getByRole('button', { name: 'Save', exact: true }).click()
      await keepAsIs('nuphos-tools_x')
      await until('the MCP server URL to change', async () =>
        (await servers()).some((server) => server.url === 'https://mcp.example.com/e2e-v2'),
      )
      await page.screenshot({ path: `${artifacts}/custom-mcp-connector.png` })

      await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
      await page
        .getByRole('alertdialog', { name: 'Disconnect nuphos-tools_x?' })
        .getByRole('button', { name: 'Disconnect', exact: true })
        .click()
      await until('the MCP server to be deleted', async () => (await servers()).length === 0)
      await page
        .getByRole('alertdialog', { name: 'Disconnect nuphos-tools_x?' })
        .waitFor({ state: 'detached' })
      // The dialog is named after the detail it still shows, not Connectors.
      const open = page.getByRole('dialog').filter({ has: page.getByLabel('Close modal') })

      await open.getByLabel('Close modal').click()
      await open.waitFor({ state: 'detached' })

      // Team Settings no longer lists them.
      await page
        .getByRole('button', { name: /^Search/ })
        .first()
        .click()
      await page.keyboard.type('Team settings')
      await page.getByRole('option', { name: 'Team settings' }).first().click()
      await page.getByRole('searchbox', { name: 'Search settings' }).waitFor()
      assert.equal(await page.getByText('MCP servers', { exact: true }).count(), 0)
      await page.getByRole('button', { name: 'Back to app' }).click()
    },
  },
  ...managedConnectorScenarios,
  ...googleMeetScenarios,
]

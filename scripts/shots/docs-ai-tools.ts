// Temporary: the review screenshots of Devices & AI tools. Not part of any pull request.
import { avatarMenu } from '../e2e/team-menu.ts'

import { inDb } from './api.ts'
import { expect, test } from './fixtures.ts'
import { start, t } from './i18n.ts'
import { NOW } from './sets.ts'
import { readApp } from './setup.ts'

import type { ShotsStack } from './stack.ts'
import type { Page } from 'playwright-core'

test.beforeEach(() => test.setTimeout(60_000))

type Tool = { name: string; host: string; connected: string | null; used: string; bad?: boolean }

const ago = (days: number, hours = 0) =>
  new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toISOString()
const tools: Tool[] = [
  { name: 'Claude Code', host: 'localhost', connected: ago(12), used: ago(0, 2) },
  { name: 'ChatGPT', host: 'chatgpt.example.com', connected: ago(30), used: ago(1) },
  { name: 'Cursor', host: 'localhost', connected: null, used: ago(9) },
]
const same: Tool[] = [
  { name: 'Claude Code', host: 'localhost', connected: ago(3, 1), used: ago(0, 1) },
  { name: 'Claude Code', host: 'localhost', connected: ago(3, 4), used: ago(2) },
  { name: 'Claude Code', host: 'localhost', connected: ago(20), used: ago(5) },
]

function put(rows: Tool[]) {
  const { mongoUri } = readApp() as unknown as ShotsStack

  inDb(
    { mongoUri } as ShotsStack,
    `
    const { userId } = args
    await db.collection('mcp_oauth_connections').deleteMany({ userId })
    await db.collection('mcp_oauth_clients').deleteMany({ _id: /^shot-/ })
    for (const [n, row] of args.rows.entries()) {
      const _id = 'shot-' + n
      await db.collection('mcp_oauth_clients').insertOne({ _id, clientName: row.name, redirectUris: ['https://' + row.host + '/callback'], createdAt: new Date() })
      await db.collection('mcp_oauth_connections').insertOne({
        _id: userId + ':' + _id, userId, clientId: _id, grantId: 'grant-' + n,
        connectedAt: row.connected && new Date(row.connected), lastUsedAt: row.bad ? 'broken' : new Date(row.used),
        redirectHost: row.host, endedAt: null, reopenedAt: null, expiresAt: new Date('2027-06-01T00:00:00Z'),
      })
    }`,
    { userId: (readApp() as unknown as { ownerId: string }).ownerId, rows },
  )
}

async function open(app: Page) {
  await avatarMenu(app).click()
  await app.getByRole('menuitem', { name: start('Settings') }).click()
  await app.getByRole('button', { name: t('Devices & AI tools'), exact: true }).click()
  await expect(app.getByRole('heading', { name: t('Connected AI tools') })).toBeVisible()
}

test('ai-tools-list', async ({ app, shot }) => {
  put(tools)
  await open(app)
  await expect(app.getByText('ChatGPT', { exact: true })).toBeVisible()
  await shot(app.locator('body'), { pad: 0 })
})

test('ai-tools-same-name', async ({ app, shot }) => {
  put(same)
  await open(app)
  await expect(app.getByText('Claude Code', { exact: true })).toHaveCount(3)
  await shot(app.locator('body'), { pad: 0 })
})

test('ai-tools-confirm', async ({ app, shot }) => {
  put(tools)
  await open(app)
  await app.getByRole('button', { name: t('Disconnect'), exact: true }).first().click()
  await expect(app.getByRole('alertdialog')).toBeVisible()
  await shot(app.locator('body'), { pad: 0 })
})

test('ai-tools-sign-out-others', async ({ app, shot }) => {
  put(tools)
  await open(app)
  await app.getByRole('button', { name: t('Sign out all other devices') }).click()
  await expect(app.getByRole('alertdialog')).toBeVisible()
  await shot(app.locator('body'), { pad: 0 })
})

test('ai-tools-empty', async ({ app, shot }) => {
  put([])
  await open(app)
  await expect(app.getByText(t('No connected AI tools'))).toBeVisible()
  await shot(app.locator('body'), { pad: 0 })
})

test('ai-tools-error', async ({ app, shot }) => {
  put([{ ...tools[0]!, bad: true }])
  await open(app)
  await expect(app.getByText(t('Couldn’t load your connected AI tools.'))).toBeVisible({ timeout: 60_000 })
  await shot(app.locator('body'), { pad: 0 })
})

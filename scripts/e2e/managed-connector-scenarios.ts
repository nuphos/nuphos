// Managed connector (Monid) end-to-end verification against a real backend (#7258).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import { until } from './processes.ts'
import { E2E_JWT_SECRET } from './slack-stub.ts'
import { newTask, send } from './ui.ts'

import type { Stack } from './stack.ts'
import type { Scenario } from './ui.ts'
import type { Page } from 'playwright-core'

const BACKEND_DIR = resolve(import.meta.dirname, '../../apps/backend')

function inDatabase(stack: Stack, script: string, ...args: string[]): string {
  const run = `
    import { MongoClient, ObjectId } from 'mongodb'
    const client = await new MongoClient(process.argv[1]).connect()
    const db = client.db('nuphos_e2e')
    ${script}
    await client.close()`

  return execFileSync('bun', ['-e', run, stack.mongoUri, ...args], {
    cwd: BACKEND_DIR,
    timeout: 10_000,
  })
    .toString()
    .trim()
}

function mintConversationToken(stack: Stack, userId: string, sessionId: string): string {
  const run = `
    import { mintPreviewMcpToken } from './src/lib/claude-code-preview/mcp-token.ts'
    const token = await mintPreviewMcpToken({
      userId: process.argv[1],
      sessionId: process.argv[2],
      teamId: process.argv[3],
      apiOrigin: process.argv[4],
    })
    console.log('TOKEN:' + token)`
  const out = execFileSync('bun', ['-e', run, userId, sessionId, stack.teamId, stack.apiUrl], {
    cwd: BACKEND_DIR,
    env: { ...process.env, MONGODB_URI: stack.mongoUri, NUPHOS_JWT_SECRET: E2E_JWT_SECRET },
    timeout: 10_000,
  })
    .toString()
    .trim()
  const line = out.split('\n').find((entry) => entry.startsWith('TOKEN:'))

  assert.ok(line, `expected minted token in output, got: ${out}`)

  return line.slice('TOKEN:'.length)
}

async function showCredentialRows(page: Page) {
  const toggleAll = page.getByRole('menu').getByRole('switch')

  await toggleAll.waitFor()
  if ((await toggleAll.getAttribute('aria-checked')) === 'true') await toggleAll.click()
}

async function fetchMonidUsage(
  stack: Stack,
  token: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(`${stack.apiUrl}/teams/${stack.teamId}/monid/usage`, {
    headers: { authorization: `Bearer ${token}` },
  })
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>

  return { status: response.status, body }
}

export const managedConnectorScenarios: Scenario[] = [
  {
    name: 'Monid managed connector appears in Connectors, detail view, and enforces picker toggling',
    expected:
      /"path":"\/teams\/[^"]+\/monid\/usage","status":403|"error_code":"conversation_api_forbidden"/,
    run: async (page, stack) => {
      const period = new Date().toISOString().slice(0, 7)
      const spendId = `${stack.teamId}:${period}`

      try {
        inDatabase(
          stack,
          `await db.collection('teams').updateOne(
            { _id: new ObjectId(process.argv[2]) },
            { $set: { monidMonthlyIncludedUsd: 5 } },
          )
          await db.collection('monid_spend').updateOne(
            { _id: process.argv[3] },
            {
              $set: {
                teamId: process.argv[2],
                period: process.argv[4],
                spentMicroUsd: 420000,
                heldMicroUsd: 0,
                expiresAt: new Date(Date.now() + 86400_000),
              },
            },
            { upsert: true },
          )`,
          stack.teamId,
          spendId,
          period,
        )

        // Options loaded at boot predate the seeded budget.
        await page.reload()

        // 1. Search "monid" in Connectors catalog and open detail page.
        await page.getByRole('button', { name: 'Connectors', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Connectors', exact: true })

        await dialog.getByRole('combobox').fill('monid')
        await dialog.getByText('Docs & knowledge', { exact: true }).waitFor()
        await dialog.getByText('No API key needed · $0.42 of $5.00 used').waitFor()
        await page.getByRole('option', { name: /Monid/ }).click()

        await page.getByText('$0.42 of $5.00 used', { exact: true }).waitFor()
        await page.getByText('$4.58', { exact: true }).waitFor()
        await page.getByText('Read-only · no API key needed', { exact: true }).waitFor()
        assert.equal(await page.getByRole('button', { name: 'Disconnect', exact: true }).count(), 0)
        await page.keyboard.press('Escape')
        await page
          .getByRole('dialog', { name: 'Monid', exact: true })
          .waitFor({ state: 'detached' })

        // 2. Start a conversation and verify real server-side enforcement when toggling Monid in picker.
        const meRes = await fetch(`${stack.apiUrl}/auth/me`, {
          headers: { authorization: `Bearer ${stack.token}` },
        })
        const meBody = (await meRes.json()) as { user?: { id: string }; id?: string }
        const userId = meBody.user?.id ?? meBody.id ?? ''

        assert.ok(userId, 'signed-in user id from /auth/me')
        await newTask(page)
        await send(page, 'E2E_DELIVERY:monid-picker-enforcement')
        await page.getByText('ACK E2E_DELIVERY:monid-picker-enforcement').waitFor()
        let sessionId = ''

        await until('conversation with Monid selection to be saved', async () => {
          sessionId = inDatabase(
            stack,
            `const row = await db.collection('agent_conversations')
              .find({ teamId: process.argv[2], userId: process.argv[3] })
              .sort({ updatedAt: -1 })
              .limit(1)
              .next()
            console.log(row?.sessionId ?? '')`,
            stack.teamId,
            userId,
          )

          return Boolean(sessionId)
        })

        const convToken = mintConversationToken(stack, userId, sessionId)
        const beforeUntick = await fetchMonidUsage(stack, convToken)

        assert.equal(beforeUntick.status, 200)
        assert.equal(beforeUntick.body.includedUsd, 5)
        assert.equal(beforeUntick.body.spentUsd, 0.42)

        // Untick Monid in the conversation's credential picker and verify 403 conversation_api_forbidden.
        await page.getByRole('button', { name: 'Credentials', exact: true }).last().click()
        await showCredentialRows(page)
        const monidRow = page.getByRole('menuitemcheckbox', { name: /Monid/ })

        await monidRow.waitFor()
        await monidRow.click()
        await until('Monid route to return 403 after unticking', async () => {
          const res = await fetchMonidUsage(stack, convToken)
          const error = res.body.error as { code?: string } | undefined

          return res.status === 403 && error?.code === 'conversation_api_forbidden'
        })

        // Re-tick Monid and verify 200 OK returns.
        if (!(await monidRow.isVisible())) {
          await page.getByRole('button', { name: 'Credentials', exact: true }).last().click()
        }
        await monidRow.click()
        await until('Monid route to return 200 after re-ticking', async () => {
          const res = await fetchMonidUsage(stack, convToken)

          return res.status === 200
        })
        await page.keyboard.press('Escape')
      } finally {
        inDatabase(
          stack,
          `await db.collection('teams').updateOne(
            { _id: new ObjectId(process.argv[2]) },
            { $unset: { monidMonthlyIncludedUsd: '' } },
          )
          await db.collection('monid_spend').deleteOne({ _id: process.argv[3] })`,
          stack.teamId,
          spendId,
        )
      }
    },
  },
  {
    name: 'Monid own API key connects via Nuphos Vault, appears in picker, and disconnects cleanly',
    run: async (page, stack) => {
      const meRes = await fetch(`${stack.apiUrl}/auth/me`, {
        headers: { authorization: `Bearer ${stack.token}` },
      })
      const meBody = (await meRes.json()) as { user?: { id: string }; id?: string }
      const userId = meBody.user?.id ?? meBody.id ?? ''
      const fakeKey = 'monid_e2e_synthetic_vault_key_98765'

      assert.ok(userId, 'signed-in user id from /auth/me')
      try {
        await page.getByRole('button', { name: 'Connectors', exact: true }).click()
        const dialog = page.getByRole('dialog', { name: 'Connectors', exact: true })

        await dialog.getByRole('combobox').fill('monid')
        await page.getByRole('option', { name: /Monid/ }).click()

        await page.getByRole('button', { name: 'Connect API key' }).first().click()
        const bindDialog = page.getByRole('dialog', { name: 'Connect Monid API key', exact: true })

        await bindDialog.waitFor()
        const enrollBtn = bindDialog.getByRole('button', { name: 'Add this computer to Vault' })
        const labelInput = bindDialog.getByPlaceholder('e.g. Acme Monid')

        await enrollBtn.or(labelInput).waitFor()
        if (await enrollBtn.isVisible()) {
          await enrollBtn.click()
        }
        await labelInput.waitFor()
        await labelInput.fill('Acme Monid')
        await bindDialog.getByPlaceholder('Paste your Monid API key').fill(fakeKey)
        await bindDialog.getByRole('button', { name: 'Connect', exact: true }).click()
        await bindDialog.waitFor({ state: 'detached' })

        await page.getByText('Acme Monid', { exact: true }).waitFor()
        await page.getByText('Vault · monid-acme-monid', { exact: true }).waitFor()

        // Verify MongoDB stores only ciphertext in vault_items and only a Vault reference on the team.
        const dbCheck = inDatabase(
          stack,
          `const teamDoc = await db.collection('team_byos_bindings').findOne({ _id: new ObjectId(process.argv[2]) })
          const vaultDoc = await db.collection('vault_items').findOne({ userId: process.argv[3], name: 'monid-acme-monid' })
          console.log(JSON.stringify({ teamDoc, vaultDoc }))`,
          stack.teamId,
          userId,
        )

        assert.ok(!dbCheck.includes(fakeKey), 'raw Monid API key must never appear in MongoDB')
        const parsed = JSON.parse(dbCheck) as {
          teamDoc?: { monidIntegrations?: { label: string; vaultItemName: string }[] }
          vaultDoc?: { ciphertext?: string }
        }

        assert.equal(parsed.teamDoc?.monidIntegrations?.[0]?.label, 'Acme Monid')
        assert.equal(parsed.teamDoc?.monidIntegrations?.[0]?.vaultItemName, 'monid-acme-monid')
        assert.ok(parsed.vaultDoc?.ciphertext, 'vault_items must hold encrypted ciphertext')

        // Close Connectors and verify Vault-backed Monid appears in the conversation Credentials picker.
        await page.keyboard.press('Escape')
        await page
          .getByRole('dialog', { name: 'Monid', exact: true })
          .waitFor({ state: 'detached' })
        await page.getByRole('button', { name: 'Credentials', exact: true }).last().click()
        await showCredentialRows(page)
        await page.getByRole('menuitemcheckbox', { name: /Acme Monid · Vault/ }).waitFor()
        await page.keyboard.press('Escape')

        // Re-open Monid detail and disconnect; Vault item remains untouched.
        await page.getByRole('button', { name: 'Connectors', exact: true }).click()
        await dialog.getByRole('combobox').fill('monid')
        await page.getByRole('option', { name: /Monid/ }).click()
        await page.getByRole('button', { name: 'Disconnect', exact: true }).click()
        await page
          .getByRole('alertdialog')
          .getByRole('button', { name: 'Disconnect', exact: true })
          .click()
        await page.getByText('No personal or team Monid API key connected yet.').waitFor()
        await page.keyboard.press('Escape')
        await page
          .getByRole('dialog', { name: 'Monid', exact: true })
          .waitFor({ state: 'detached' })
      } finally {
        inDatabase(
          stack,
          `await db.collection('team_byos_bindings').updateOne(
            { _id: new ObjectId(process.argv[2]) },
            { $pull: { monidIntegrations: { vaultItemName: 'monid-acme-monid' } } },
          )
          await db.collection('vault_items').deleteOne({ userId: process.argv[3], name: 'monid-acme-monid' })`,
          stack.teamId,
          userId,
        )
      }
    },
  },
]

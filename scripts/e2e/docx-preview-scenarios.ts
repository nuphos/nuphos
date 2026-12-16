import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import { largeDocxBytes } from '../../apps/desktop/test-fixtures/docx-preview/document.mjs'

import { rest } from './leave-helpers.ts'
import { artifacts } from './processes.ts'

import type { Scenario } from './ui.ts'

export const docxPreviewScenarios: Scenario[] = [
  {
    name: 'a >750 KiB DOCX transfer opens in the dock with inert markup and embedded PNG',
    run: async (page, stack) => {
      const api = rest(stack, stack.token)
      const sessionId = randomUUID()
      const title = 'DOCX preview review'

      await api('PUT', `/agent/conversations/${sessionId}/transcript`, {
        teamId: stack.teamId,
        title,
        agentRuntime: 'claude-code',
        import: true,
        messages: [
          {
            id: randomUUID(),
            role: 'user',
            parts: [{ type: 'text', text: 'Create a fictional operations brief.' }],
          },
          {
            id: randomUUID(),
            role: 'assistant',
            parts: [{ type: 'text', text: 'Here is the fictional operations brief.' }],
          },
        ],
      })
      const transfers = `/agent-sessions/${sessionId}/teams/${stack.teamId}/file-transfers`
      const bytes = largeDocxBytes()

      assert.ok(bytes.length > 750 * 1024, `expected >750 KiB docx, got ${String(bytes.length)}`)
      const group = await api<{ groupId: string; files: { uploadUrl: string }[] }>(
        'POST',
        transfers,
        {
          direction: 'download',
          files: [
            {
              fileName: 'briefing.docx',
              size: bytes.length,
              contentType:
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            },
          ],
        },
      )
      const uploaded = await fetch(group.files[0]!.uploadUrl, { method: 'PUT', body: bytes })

      assert.equal(uploaded.ok, true)
      await api('POST', `${transfers}/${group.groupId}/finalize`, {})
      const resolved = await api<{ files: { downloadUrl: string }[] }>(
        'GET',
        `${transfers}/${group.groupId}/download`,
      )
      const stored = await fetch(resolved.files[0]!.downloadUrl)

      assert.deepEqual(new Uint8Array(await stored.arrayBuffer()), bytes)
      await page.reload()
      await page.getByRole('tab', { name: /^Tasks/ }).click()
      await page.getByText(title, { exact: true }).first().click()
      await page.getByRole('button', { name: 'Preview briefing.docx', exact: true }).click()
      await page
        .getByRole('heading', { name: 'Northstar Q4 Operations Brief', exact: true })
        .waitFor()
      await page
        .getByRole('cell', { name: '<script>globalThis.docxExecuted=true</script>', exact: true })
        .waitFor()
      await page.locator('img[alt="Fictional regional throughput bar chart"]').waitFor()
      assert.equal(
        await page.evaluate(() => (window as unknown as { docxExecuted?: boolean }).docxExecuted),
        undefined,
      )
      const prevTheme = await page.evaluate(() => ({
        cls: document.documentElement.className,
        stored: localStorage.getItem('theme'),
      }))

      try {
        await page.evaluate(() => {
          localStorage.setItem('theme', 'light')
          document.documentElement.classList.remove('dark')
          document.documentElement.classList.add('light')
        })
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${artifacts}/docx-dock-light.png` })

        await page.evaluate(() => {
          localStorage.setItem('theme', 'dark')
          document.documentElement.classList.remove('light')
          document.documentElement.classList.add('dark')
        })
        await page.waitForTimeout(400)
        await page.screenshot({ path: `${artifacts}/docx-dock-dark.png` })
      } finally {
        await page.evaluate(({ cls, stored }) => {
          document.documentElement.className = cls
          if (stored === null) localStorage.removeItem('theme')
          else localStorage.setItem('theme', stored)
        }, prevTheme)
      }
      console.log('PASS: real >750 KiB DOCX transfer PUT/finalize/GET, Electron dock preview')
    },
  },
]

// #9662: ⌘F in a chat looks through its whole history, past the posts the app has loaded, and
// goes to a post from there. A group chat of its own: the same view as a Bot's chat.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

import { client } from '../binding-access-scenarios.ts'
import { openBotChat } from '../channel-quotes.ts'
import { artifacts } from '../processes.ts'
import { openRow } from '../ui.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'

const TITLE = 'E2E Search 9662'
const POSTS = 1_200

/** Posts written straight to the database: sending this many one by one takes minutes. */
function fill(stack: Stack, sessionId: string) {
  const script = `
    import { MongoClient } from 'mongodb'
    const [uri, sessionId, posts] = process.argv.slice(1)
    const client = await new MongoClient(uri).connect()
    const db = client.db('nuphos_e2e')
    const { userId } = await db.collection('agent_conversations').findOne({ sessionId })
    const start = Date.now() - Number(posts) * 60_000
    await db.collection('agent_messages').insertMany(
      Array.from({ length: Number(posts) }, (_, index) => {
        const at = new Date(start + index * 60_000)
        const text = index === 2 ? 'The venue is the Harbour Hall.' : 'Update ' + index
        return {
          sessionId, userId, messageId: 'search-' + index, index, role: 'user',
          parts: [{ type: 'text', text }],
          metadata: {
            version: 1, source: 'nuphos', sentAt: at.toISOString(),
            sender: { type: 'user', id: 'e2e-search-mate', displayName: 'Avery Stone' },
          },
          createdAt: at, updatedAt: at,
        }
      }),
    )
    await db.collection('agent_conversations').updateOne({ sessionId }, {
      $set: { messageCount: Number(posts), transcriptUpdatedAt: new Date(), lastActiveAt: new Date() },
    })
    await client.close()`

  execFileSync('bun', ['-e', script, stack.mongoUri, sessionId, String(POSTS)], {
    cwd: resolve(import.meta.dirname, '../../../apps/backend'),
    timeout: 20_000,
  })
}

export default {
  name: 'a search in a chat finds its first posts and goes to one (#9662)',
  run: async (page, stack) => {
    const api = client(stack.apiUrl, stack.token)
    const { teamId } = stack
    const made = await api('POST', '/agent/channels', { teamId, title: TITLE, group: true })
    const { sessionId } = made.body as { sessionId: string }

    try {
      fill(stack, sessionId)
      await page.getByRole('tab', { name: /^Bots/ }).click()
      await openRow(page, TITLE)
      const newest = page.locator(`[data-post-id="search-${String(POSTS - 1)}"]`)
      const wanted = page.locator('[data-post-id="search-2"]')

      await newest.waitFor()
      assert.equal(await wanted.count(), 0, 'the first posts are not loaded')

      await page.keyboard.press('ControlOrMeta+f')
      await page.getByRole('combobox', { name: 'Find in conversation' }).fill('harbour hall')
      await page.getByRole('option').filter({ hasText: 'Harbour Hall' }).waitFor()
      await page.keyboard.press('Enter')
      await wanted.waitFor()
      await page.waitForFunction(() => {
        const box = document.querySelector('[data-post-id="search-2"]')?.getBoundingClientRect()

        return box && box.top > 0 && box.bottom < window.innerHeight
      })
      await page.screenshot({ path: `${artifacts}/search-chat.png` })
      await page.keyboard.press('Escape')
      await page
        .getByRole('combobox', { name: 'Find in conversation' })
        .waitFor({ state: 'hidden' })
    } finally {
      await api('PATCH', `/agent/conversations/${sessionId}/archive`, { teamId, archived: true })
      await openBotChat(page)
    }
  },
} satisfies Scenario

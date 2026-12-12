// #6602: the Nuphos objects a Bot's post names show live, as cards under it and chips in its
// text, read through resolve; one the viewer cannot see says so. A chip that wraps starts its
// line flush, with no gap before it.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'

import { agentLog } from '../agent-log.ts'
import { listedConversations } from '../channel-helpers.ts'
import { openBotChat } from '../channel-quotes.ts'
import { artifacts } from '../processes.ts'

import type { Stack } from '../stack.ts'
import type { Scenario } from '../ui.ts'

/** Stores the objects and the Bot's posts naming them, as channel_post with refs leaves them. */
function seed(stack: Stack, channelId: string, botId: string) {
  const script = `
    import { MongoClient, ObjectId } from 'mongodb'
    const [uri, channelId, botId] = process.argv.slice(1)
    const client = await new MongoClient(uri).connect()
    const db = client.db('nuphos_e2e')
    const channel = await db.collection('agent_conversations').findOne({ sessionId: channelId })
    const viewer = { userId: channel.userId, teamId: channel.teamId }
    const now = new Date()
    const day = (days, hour) => new Date(new Date(now).setDate(now.getDate() + days)).setHours(hour, 0, 0, 0)
    const task = 'e2e-refs-task'
    const ask = (id, question) => ({ id, category: 'approval', question, askedAt: now, status: 'open' })
    await db.collection('agent_conversations').insertOne({
      ...viewer, sessionId: task, title: 'Clean up launch analytics', messageCount: 0,
      createdAt: now, lastActiveAt: now, generalAccess: 'none', agentRuntime: 'claude-code',
      inputRequests: [ask('e2e-ask-publish', 'Publish the changelog with it?'), ask('e2e-ask-events', 'Drop the unused launch events?')],
    })
    const [done, wording, overdue, draft, digest, paused] = Array.from({ length: 6 }, () => new ObjectId())
    const todo = (_id, title, doneAt) => ({ _id, ...viewer, taskId: task, title, createdAt: now, ...(doneAt ? { doneAt } : {}) })
    await db.collection('agent_todos').insertMany([
      todo(done, 'Launch notes', now), todo(wording, 'Review wording'),
      todo(overdue, 'Send the beta invite list'), todo(draft, 'Draft launch announcement', now),
    ])
    const alarm = (id, dueAt) => ({ ...viewer, sessionId: task, dedupeKey: 'todo-' + id.toHexString(), dueAt: new Date(dueAt) })
    await db.collection('agent_reminders').insertMany([alarm(wording, day(6, 10)), alarm(overdue, day(-2, 9))])
    const trigger = (_id, name, cronExpression, enabled) => ({
      _id, ...viewer, targetSessionId: botId, name, triggerType: 'cron', cronExpression,
      timeZone: 'UTC', enabled, createdAt: now,
    })
    await db.collection('agent_triggers').insertMany([
      trigger(digest, 'Weekly launch digest', '0 16 * * 5', true),
      trigger(paused, 'Nightly metrics export', '0 2 * * *', false),
    ])
    const ref = (kind, id) => ({ type: 'entity-ref', kind, id: typeof id === 'string' ? id : id.toHexString() })
    const link = (title, kind, id) => '[' + title + '](nuphos://' + kind + '/' + (typeof id === 'string' ? id : id.toHexString()) + ')'
    const posts = [
      ['e2e-refs-inline', 'Done. I closed ' + link('Launch notes', 'todo', done) + ' and added ' + link('Review wording', 'todo', wording) + ' to your list. ' + link('Send the beta invite list', 'todo', overdue) + ' is past due, and ' + link('Clean up launch analytics', 'thread', task) + ' is waiting on one answer from you.', []],
      ['e2e-refs-decision', 'One question before I publish. It is waiting in your Inbox.', [ref('decision', 'e2e-ask-publish')]],
      ['e2e-refs-group', 'Wrapped up. Here is what changed:', [ref('todo', draft), ref('todo', wording), ref('trigger', digest)]],
      ['e2e-refs-task', 'I handed the analytics cleanup to a Task.', [ref('thread', task)]],
      ['e2e-refs-more', 'Everything from the launch week, in one place:', [ref('todo', done), ref('todo', overdue), ref('trigger', paused), ref('decision', 'e2e-ask-events'), ref('thread', botId)]],
      ['e2e-refs-gone', 'The old checklist this pointed to is gone.', [ref('todo', new ObjectId())]],
    ]
    const bot = await db.collection('agent_conversations').findOne({ sessionId: botId })
    const sender = { type: 'agent', id: botId, displayName: bot.title, agentRuntime: bot.agentRuntime }
    await db.collection('agent_messages').insertMany(posts.map(([messageId, text, refs], n) => ({
      sessionId: channelId, userId: channel.userId, messageId, index: channel.messageCount + n,
      role: 'user', parts: [{ type: 'text', text }, ...refs],
      metadata: { version: 1, sender, source: 'agent.thread', sourceSessionId: botId, sentAt: now.toISOString() },
      createdAt: now, updatedAt: now,
    })))
    await db.collection('agent_conversations').updateOne({ sessionId: channelId }, {
      $set: { messageCount: channel.messageCount + posts.length, transcriptUpdatedAt: now, lastActiveAt: now },
      $max: { ['agentReadIndex.' + botId]: channel.messageCount + posts.length },
    })
    await client.close()`

  execFileSync('bun', ['-e', script, stack.mongoUri, channelId, botId], {
    cwd: resolve(import.meta.dirname, '../../../apps/backend'),
    timeout: 20_000,
  })
}

export default {
  name: "a Bot's post shows the objects it names as live cards and chips",
  run: async (page, stack) => {
    const channelId = agentLog(stack).find((entry) => entry.event === 'channel')?.detail
    const bot = (await listedConversations(stack)).find(
      (row) => row.title === 'E2E Bot' && row.kind !== 'channel',
    )

    if (!channelId || !bot?.sessionId) throw new Error('The Bot has not answered in its chat yet')
    seed(stack, channelId, bot.sessionId)
    await page.reload()
    await openBotChat(page)
    const themed = await page.evaluate(() => document.documentElement.className)

    const post = (id: string) => page.locator(`[data-post-id="${id}"]`)
    // Each view in the light theme and the dark one.
    const inBoth = async (name: string, shot: (path: string) => Promise<unknown>) => {
      for (const theme of ['light', 'dark']) {
        await page.evaluate((dark) => {
          document.documentElement.classList.toggle('dark', dark)
          document.documentElement.classList.toggle('light', !dark)
        }, theme === 'dark')
        await page.waitForTimeout(300)
        await shot(join(artifacts, `entity-refs-${name}-${theme}.png`))
      }
    }
    const shoot = async (id: string, name: string) => {
      // Clear of the banners along the bottom, and of the pointer's hover.
      await post(id).evaluate((node) => node.scrollIntoView({ block: 'center' }))
      await page.mouse.move(0, 0)
      await inBoth(name, (path) => post(id).screenshot({ path }))
    }
    const inline = post('e2e-refs-inline')

    // Each link is a chip with the object's title as it is now.
    for (const name of [
      'Launch notes',
      'Review wording',
      'Send the beta invite list',
      'Clean up launch analytics',
    ])
      await inline.getByRole('button', { name, exact: true }).waitFor()
    // The narrowest width at which a chip starts a line: it starts where the text does.
    const gap = await inline
      .locator('p')
      .first()
      .evaluate((text) => {
        const { left, top } = text.getBoundingClientRect()
        const start = left + parseFloat(getComputedStyle(text).paddingLeft)

        for (let width = text.clientWidth; width > 200; width -= 2) {
          text.style.width = `${String(width)}px`
          const wrapped = [...text.querySelectorAll('button')]
            .map((chip) => chip.getBoundingClientRect())
            .find((chip) => chip.top > top + 4 && chip.left - start < 8)

          if (wrapped) return wrapped.left - start
        }

        return null
      })

    assert.notEqual(gap, null, 'no width at which a chip starts a line')
    assert.ok(Math.abs(gap!) < 0.5, `a chip that starts a line sits ${String(gap)}px in`)
    await shoot('e2e-refs-inline', 'inline-wrapped')

    await post('e2e-refs-decision')
      .getByRole('button', { name: /Publish the changelog with it\?/ })
      .waitFor()
    await shoot('e2e-refs-decision', 'decision')
    const group = post('e2e-refs-group')

    for (const name of [/Draft launch announcement/, /Review wording/, /Weekly launch digest/])
      await group.getByRole('button', { name }).waitFor()
    await shoot('e2e-refs-group', 'group')
    await post('e2e-refs-task')
      .getByRole('button', { name: /Clean up launch analytics/ })
      .waitFor()
    await shoot('e2e-refs-task', 'task')

    // Three show; a row opens the rest.
    const more = post('e2e-refs-more')

    await more.getByRole('button', { name: '+2 more' }).waitFor()
    await more.getByRole('button', { name: /Nightly metrics export/ }).waitFor()
    assert.equal(
      await more.getByRole('button', { name: /Drop the unused launch events/ }).count(),
      0,
    )
    await shoot('e2e-refs-more', 'more')
    await more.getByRole('button', { name: '+2 more' }).click()
    const list = page.getByRole('dialog')

    await list.getByRole('button', { name: /E2E Bot/ }).waitFor()
    // Past its opening fade.
    await page.waitForTimeout(500)
    assert.equal(
      await list.getByRole('button', { name: /Drop the unused launch events\?/ }).count(),
      1,
    )
    await inBoth('more-list', (path) => page.screenshot({ path }))
    await page.keyboard.press('Escape')
    await list.waitFor({ state: 'hidden' })

    // One the viewer cannot see names nothing about it.
    await post('e2e-refs-gone').getByText('Item unavailable').waitFor()
    await shoot('e2e-refs-gone', 'unavailable')
    await page.evaluate((name) => {
      document.documentElement.className = name
    }, themed)
  },
} satisfies Scenario

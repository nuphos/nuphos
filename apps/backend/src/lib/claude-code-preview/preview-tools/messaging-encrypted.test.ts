// In an end-to-end encrypted team an agent's messaging tools take only text its computer sealed
// (nuphos/nuphos#7259): plaintext is refused before anything is stored or sent.
import { afterAll, expect, spyOn, test } from 'bun:test'
import { ObjectId } from 'mongodb'

import * as agentDb from '@/lib/agent/db'
import * as taskReports from '@/lib/agent/task-reports'
import * as threadBridge from '@/lib/agent/thread-bridge'
import { createCoordinationTools } from '@/lib/agent/tools-coordination'
import { createArtifactTool } from '@/lib/agent/tools-skilled/artifact-tool'
import { createChartTool } from '@/lib/agent/tools-skilled/chart-tool'
import { useDb } from '@/lib/test/doubles/db'

import { toolModuleFromAiSdkTools } from './ai-sdk-adapter'
import { channelInstructionsToolModule } from './channel-instructions'
import { channelToolModule } from './channels'
import { threadToolModule } from './threads'

import type { PreviewToolContext } from '../preview-tool-context'
import type { EncryptionState } from '@/lib/identity/encryption'
import type { z } from 'zod'

const TEAM = new ObjectId().toHexString()
const ID = '00000000-0000-4000-8000-000000000000'
const SEALED = `e2e1.1.${'A'.repeat(59)}`
let state: EncryptionState = 'off'

useDb({
  db: () => ({ collection: () => ({ findOne: async () => ({ encryption: { state } }) }) }),
})
// Past the check, each tool goes on to send; that is all these tests need to see.
const spies = [
  spyOn(threadBridge, 'createAgentThread'),
  spyOn(threadBridge, 'sendAgentThreadMessage'),
  spyOn(taskReports, 'reportTask'),
  spyOn(agentDb, 'getConversationBySessionId'),
].map((spy) => spy.mockRejectedValue(new Error('went on')))

afterAll(() => {
  for (const spy of spies) spy.mockRestore()
})

const ctx = { userId: 'owner', teamId: TEAM, sessionId: 'source', locale: 'en' }
const report = async (summary: string, data?: Record<string, unknown>) =>
  createCoordinationTools('owner', 'source', TEAM).report_task.execute?.(
    { label: 'x', report_id: 'r', status: 'ready', summary, data },
    { toolCallId: 't', messages: [] },
  )
const calls: Record<string, (text: string) => Promise<unknown>> = {
  create_thread: async (prompt) =>
    threadToolModule({ publish: async () => {} })
      .handlers(ctx as PreviewToolContext)
      .create_thread?.({ label: 'x', title: 'x', prompt }),
  send_message_to_thread: async (prompt) =>
    threadToolModule({ publish: async () => {} })
      .handlers(ctx as PreviewToolContext)
      .send_message_to_thread?.({ label: 'x', threadId: ID, prompt }),
  channel_post: async (text) =>
    channelToolModule()
      .handlers(ctx as PreviewToolContext)
      .channel_post?.({ label: 'x', channelId: ID, text }),
  channel_set_instructions: async (instructions) =>
    channelInstructionsToolModule()
      .handlers(ctx as PreviewToolContext)
      .channel_set_instructions?.({ label: 'x', channelId: ID, messageId: 'm', instructions }),
  report_task: async (summary) => report(summary),
}
const settled = async (call: Promise<unknown>) =>
  call.then(JSON.stringify, (error: Error) => error.message)
const outcome = async (name: string, text: string) => settled(calls[name]!(text))

test.each(Object.keys(calls))('%s refuses plaintext in an encrypted team only', async (name) => {
  for (const encrypted of ['enabling', 'on'] as const) {
    state = encrypted
    expect(await outcome(name, 'the result')).toContain('end-to-end encrypted')
    expect(await outcome(name, SEALED)).toContain('went on')
  }
  state = 'off'
  expect(await outcome(name, 'the result')).toContain('went on')
})

test('the longest text a tool takes fits once its computer has sealed it', async () => {
  // Salt, nonce and tag, then three bytes a character, in base64url.
  const sealed = (length: number) => `e2e1.1.${'A'.repeat(Math.ceil(((44 + 3 * length) * 4) / 3))}`
  const summary = createCoordinationTools('owner', 'source', TEAM).report_task
    .inputSchema as z.ZodObject<{ summary: z.ZodString }>
  const fits = async (name: string, text: string) =>
    name === 'report_task'
      ? summary.shape.summary.safeParse(text).success
      : (await outcome(name, text)).includes('went on')

  const limits: Record<string, number> = { channel_post: 20_000, channel_set_instructions: 8000 }

  for (const name of Object.keys(calls)) {
    const max = limits[name] ?? 3000

    state = 'on'
    expect([name, await fits(name, sealed(max))]).toEqual([name, true])
    expect([name, await fits(name, sealed(max + 100))]).toEqual([name, false])
    state = 'off'
    expect([name, await fits(name, '語'.repeat(max))]).toEqual([name, true])
    expect([name, await fits(name, 'x'.repeat(max + 1))]).toEqual([name, false])
  }
})

test('report_task takes no data in an encrypted team, as nothing seals it', async () => {
  state = 'on'
  expect(await settled(report(SEALED, { result: 'the result' }))).toContain('end-to-end encrypted')
  state = 'off'
  expect(await settled(report('the result', { result: 'the result' }))).toContain('went on')
})

test('channel_post takes no card in an encrypted team, as nothing seals it', async () => {
  const post = () =>
    settled(
      channelToolModule().handlers(ctx as PreviewToolContext).channel_post!({
        label: 'x',
        channelId: ID,
        text: SEALED,
        decision: { category: 'preference', question: 'Which one?', body: 'the details' },
      }),
    )

  state = 'on'
  expect(await post()).toContain('end-to-end encrypted')
  state = 'off'
  expect(await post()).toContain('went on')
})

test('a chart and an artifact are taken in an encrypted team as their shape, by their sealed title', async () => {
  const { handlers } = toolModuleFromAiSdkTools(
    {
      render_chart: createChartTool(TEAM),
      render_artifact: createArtifactTool({ teamId: TEAM, sessionId: 's' }, async () => null),
    },
    { publish: async () => {} },
  )
  const { render_chart, render_artifact } = handlers(ctx as PreviewToolContext)
  // As the agent's computer sends them (apps/desktop/electron/vault/tool-text.ts).
  const chart = async (title: string, more = {}) =>
    render_chart!({
      label: 'x',
      type: 'bar',
      title,
      xKey: 'column 1',
      series: [{ key: 'column 2', label: '----' }],
      data: [{ 'column 1': '---', 'column 2': 0 }],
      ...more,
    })
  const artifact = async (title: string) =>
    render_artifact!({ label: 'x', artifactId: 'a', title, kind: 'html', content: '-----' })
  const name = `sealed-for:name:${SEALED}`

  for (const show of [chart, artifact]) {
    state = 'on'
    expect(JSON.stringify(await show('Runway'))).toContain('end-to-end encrypted')
    expect((await show(name)).isError).toBeUndefined()
    state = 'off'
    expect((await show('Runway')).isError).toBeUndefined()
  }
  // Its card is drawn from the call, so the answer repeats none of it.
  expect((await chart('Runway')).structuredContent).toEqual({ shown: 'The chart is in the chat.' })
  expect((await chart('Runway', { data: [{ 'column 2': 0 }] })).isError).toBe(true)
  expect((await chart('R'.repeat(121))).isError).toBe(true)
})

import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'

import { buildAtlasError } from '../../../electron/atlas/error.ts'

import { MAX_WAIT_MS, createChannelAskNuphos } from './channelAskNuphos.ts'

import type { AgentInputRequest, AgentPersistedMessage } from '../../api/agent-types.ts'
import type { ChannelLink } from './channelAskNuphos.ts'
import type { FunctionResponse } from './protocol.ts'

const ASK = { id: 'f1', name: 'ask_nuphos', args: { request: 'Check the deploy status' } }

const userPost = (id: string, text: string): AgentPersistedMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
  metadata: {
    version: 1,
    sender: { type: 'user', id: 'user-1', displayName: 'Ada' },
    source: 'nuphos',
    sentAt: '2026-12-15T10:00:00Z',
  },
})

const botPost = (id: string, text: string, replyToId?: string): AgentPersistedMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
  metadata: {
    version: 1,
    sender: { type: 'agent', id: 'bot-1', displayName: 'Ops helper' },
    source: 'agent.thread',
    sentAt: '2026-12-15T10:00:05Z',
    ...(replyToId ? { replyTo: { id: replyToId, authorName: 'Ada', text: 'Quoted' } } : {}),
  },
})

function setup() {
  let changeListener: (() => void) | undefined
  const messages: AgentPersistedMessage[] = []
  const posted: { messageId: string; text: string }[] = []
  let questions: AgentInputRequest[] = []
  let working = false
  let offline = false
  let postError: Error | undefined
  let unsubscribed = false
  const responses: FunctionResponse[] = []
  let ids = 0

  const link: ChannelLink = {
    botId: 'bot-1',
    post: (messageId, text) => {
      if (postError) return Promise.reject(postError)
      posted.push({ messageId, text })
      messages.push(userPost(messageId, text))

      return Promise.resolve()
    },
    readMessages: () => Promise.resolve([...messages]),
    onChange: (listener) => {
      changeListener = listener

      return () => {
        unsubscribed = true
      }
    },
    openQuestions: () => Promise.resolve(questions),
    isBotWorking: () => working,
    isBotOffline: () => Promise.resolve(offline),
  }

  const bridge = createChannelAskNuphos(
    link,
    (response) => responses.push(response),
    () => `m${String(++ids)}`,
  )

  return {
    messages,
    posted,
    responses,
    bridge,
    notify: () => changeListener?.(),
    setQuestions: (next: AgentInputRequest[]) => {
      questions = next
    },
    setWorking: (next: boolean) => {
      working = next
    },
    setOffline: (next: boolean) => {
      offline = next
    },
    setPostError: (error: Error) => {
      postError = error
    },
    isUnsubscribed: () => unsubscribed,
  }
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve))
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setInterval', 'Date'] })
})

afterEach(() => {
  mock.timers.reset()
})

test('posts to the 1:1 Bot chat and answers with the Bot reply spoken cleanly', async () => {
  const ctx = setup()

  ctx.messages.push(botPost('old', 'Earlier reply before this call.'))
  ctx.bridge.ask([ASK])
  await settle()
  assert.deepEqual(ctx.posted, [{ messageId: 'm1', text: 'Check the deploy status' }])
  assert.deepEqual(ctx.responses, [])

  // System records are ignored; only the Bot's own reply resolves it.
  ctx.messages.push({
    id: 'sys-1',
    role: 'user',
    parts: [{ type: 'text', text: 'Recorded answer' }],
    metadata: {
      version: 1,
      sender: { type: 'agent', id: 'nuphos:decision', displayName: 'Nuphos' },
      source: 'nuphos',
      sentAt: '2026-12-15T10:00:02Z',
    },
  })
  ctx.notify()
  await settle()
  assert.deepEqual(ctx.responses, [])

  ctx.messages.push(botPost('r1', '**Staging** is green.\n```sh\nkubectl get pods\n```'))
  ctx.notify()
  await settle()
  assert.deepEqual(ctx.responses, [
    {
      id: 'f1',
      name: 'ask_nuphos',
      response: {
        result: 'Staging is green. (code in the chat)',
        details: 'The full answer is in the chat.',
      },
      scheduling: 'WHEN_IDLE',
    },
  ])
  ctx.bridge.close()
})

test('waits for the Bot turn to end so an interim post is not spoken as the final answer', async () => {
  const ctx = setup()

  ctx.setWorking(true)
  ctx.bridge.ask([ASK])
  await settle()

  // Interim acknowledgement while the Bot is still working does not settle the request.
  ctx.messages.push(botPost('r-interim', 'On it, checking staging now.'))
  ctx.notify()
  await settle()
  assert.deepEqual(ctx.responses, [])

  // Final answer arrives and the Bot turn completes: speaks the final reply.
  ctx.messages.push(botPost('r-final', 'All 12 pods are healthy.'))
  ctx.setWorking(false)
  ctx.notify()
  await settle()
  assert.deepEqual(ctx.responses, [
    {
      id: 'f1',
      name: 'ask_nuphos',
      response: {
        result: 'All 12 pods are healthy.',
        details: 'The full answer is in the chat.',
      },
      scheduling: 'WHEN_IDLE',
    },
  ])
  ctx.bridge.close()
})

test('ignores a Bot post that explicitly quotes a different message', async () => {
  const ctx = setup()

  ctx.messages.push(userPost('typed-1', 'Unrelated typed message'))
  ctx.bridge.ask([ASK])
  await settle()

  ctx.messages.push(botPost('r-other', 'Answer to typed message.', 'typed-1'))
  ctx.notify()
  await settle()
  assert.deepEqual(ctx.responses, [])

  ctx.messages.push(botPost('r-voice', 'Deploy is healthy.', 'm1'))
  ctx.notify()
  await settle()
  assert.equal(ctx.responses[0]?.response.result, 'Deploy is healthy.')
  ctx.bridge.close()
})

test('surfaces a new open question for the Bot while waiting for its final reply', async () => {
  const ctx = setup()

  // Pre-existing open question from before the request is not re-announced.
  ctx.setQuestions([
    {
      id: 'q-old',
      category: 'question',
      question: 'Old question?',
      askedAt: '2026-12-15T09:00:00Z',
      status: 'open',
    },
  ])
  ctx.bridge.ask([ASK])
  await settle()
  assert.deepEqual(ctx.responses, [])

  ctx.setQuestions([
    {
      id: 'q-old',
      category: 'question',
      question: 'Old question?',
      askedAt: '2026-12-15T09:00:00Z',
      status: 'open',
    },
    {
      id: 'q-new',
      category: 'approval',
      question: 'Restart the staging service?',
      options: ['Restart', 'Cancel'],
      askedAt: '2026-12-15T10:00:03Z',
      status: 'open',
    },
  ])
  ctx.notify()
  await settle()
  assert.deepEqual(ctx.responses, [
    {
      id: 'f1',
      name: 'ask_nuphos',
      response: {
        needs_input: 'Restart the staging service?',
        options: ['Restart', 'Cancel'],
        details: 'The question is waiting in the chat.',
      },
      scheduling: 'WHEN_IDLE',
      willContinue: true,
    },
  ])

  ctx.messages.push(botPost('r1', 'Restarted and healthy.'))
  ctx.notify()
  await settle()
  assert.equal(ctx.responses.length, 2)
  assert.deepEqual(ctx.responses[1]?.response, {
    result: 'Restarted and healthy.',
    details: 'The full answer is in the chat.',
  })
  ctx.bridge.close()
})

test('handles back-to-back requests answered together', async () => {
  const ctx = setup()

  ctx.bridge.ask([ASK, { id: 'f2', name: 'ask_nuphos', args: { request: 'Also check logs' } }])
  await settle()
  ctx.messages.push(botPost('r1', 'Deploy is healthy and logs are clean.'))
  ctx.notify()
  await settle()
  assert.deepEqual(
    ctx.responses.map(({ id, response }) => [id, response.result]),
    [
      ['f1', 'Deploy is healthy and logs are clean.'],
      ['f2', 'Covered in the reply just posted.'],
    ],
  )
  ctx.bridge.close()
})

test('bounds runs that scroll past the recent tail or time out waiting', async () => {
  const scrolled = setup()

  scrolled.bridge.ask([ASK])
  await settle()
  // Once seen in the tail, if m1 scrolls off the 50-message window, the run settles cleanly.
  scrolled.messages.length = 0
  scrolled.notify()
  await settle()
  assert.match(String(scrolled.responses[0]?.response.error), /scrolled past/)
  scrolled.bridge.close()

  const timedOut = setup()

  timedOut.bridge.ask([ASK])
  await settle()
  mock.timers.tick(MAX_WAIT_MS)
  await settle()
  assert.match(String(timedOut.responses[0]?.response.error), /did not reply in time/)
  timedOut.bridge.close()
})

test('a post error tells the reason without the path, email or key in it', async () => {
  // What the error says, and what the voice model is told of it. All values are invented.
  const cases = [
    [
      'cannot read /Users/jane.doe/plan.txt for jane.doe@example.com, token=made-up-value',
      'cannot read [redacted_path] for [redacted_email], token=[redacted]',
    ],
    ['The channel did not answer in 30 seconds', 'The channel did not answer in 30 seconds'],
  ]

  for (const [raw, told] of cases) {
    const { responses, bridge, setPostError } = setup()

    setPostError(new Error(raw, { cause: new Error(raw) }))
    bridge.ask([ASK])
    await settle()
    // The whole response the call hands to the voice model.
    assert.deepEqual(responses, [
      { id: 'f1', name: 'ask_nuphos', response: { error: told }, scheduling: 'WHEN_IDLE' },
    ])
  }
})

test('a post the backend or the network refused tells only the reason', async () => {
  // As Electron hands a rejected `ipcRenderer.invoke` to the renderer.
  const wrapped = (error: Error) =>
    new Error(`Error invoking remote method 'agent:postChannelMessage': ${String(error)}`)
  const details = { requestId: 'req-1', attempt: 'made-up-detail' }
  const cases: [Error, string][] = [
    [buildAtlasError('This Bot is paused.', 'bot_paused', details), 'This Bot is paused.'],
    [new TypeError('fetch failed'), 'fetch failed'],
  ]

  for (const [error, told] of cases) {
    const { bridge, responses, setPostError } = setup()

    setPostError(wrapped(error))
    bridge.ask([ASK])
    await settle()
    assert.deepEqual(responses, [
      { id: 'f1', name: 'ask_nuphos', response: { error: told }, scheduling: 'WHEN_IDLE' },
    ])
    bridge.close()
  }

  const secret = setup()

  secret.setPostError(wrapped(buildAtlasError('Refused for ada@example.com', 'refused', details)))
  secret.bridge.ask([ASK])
  await settle()
  const told = JSON.stringify(secret.responses)

  assert.match(told, /Refused for /)
  assert.doesNotMatch(told, /ada@example\.com|made-up-detail|ATLAS_API_ERROR/)
  secret.bridge.close()
})

test('reports post errors, offline Bots, unknown requests, and honours cancel/close', async () => {
  const failing = setup()

  failing.setPostError(new Error('Permission denied'))
  failing.bridge.ask([
    { id: 'bad', name: 'other_tool', args: {} },
    { id: 'empty', name: 'ask_nuphos', args: { request: '  ' } },
    ASK,
  ])
  await settle()
  assert.deepEqual(
    failing.responses.map(({ id, response }) => [id, response.error]),
    [
      ['bad', 'Unknown request.'],
      ['empty', 'Unknown request.'],
      ['f1', 'Permission denied'],
    ],
  )
  failing.bridge.close()

  const off = setup()

  off.bridge.ask([ASK])
  await settle()
  off.setOffline(true)
  mock.timers.tick(3_000)
  await settle()
  assert.equal(off.responses[0]?.response.error, 'The Bot is offline and could not reply.')
  off.bridge.close()

  const cancelled = setup()

  cancelled.bridge.ask([ASK])
  await settle()
  cancelled.bridge.cancel(['f1'])
  cancelled.messages.push(botPost('r1', 'Done.'))
  cancelled.notify()
  await settle()
  assert.deepEqual(cancelled.responses, [])
  cancelled.bridge.close()
  assert.equal(cancelled.isUnsubscribed(), true)
})

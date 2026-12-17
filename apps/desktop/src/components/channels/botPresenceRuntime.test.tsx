import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { memberPresenceNote } from '../agent/presenceReason'

import { failedReplyNotice, offlineMembers, offlineNotice } from './botPresenceRuntime'

import type { ChannelAgent } from '../../api/agent-types'

type Offline = Extract<NonNullable<ChannelAgent['presence']>, { state: 'offline' }>

const noop = () => null
const bot = (title: string, presence: ChannelAgent['presence'], ownerId = 'o'): ChannelAgent => ({
  sessionId: title.toLowerCase(),
  title,
  ownerId,
  ...(presence ? { presence } : {}),
})
const out = (
  reason: Offline['reason'],
  message?: string,
  action?: Offline['action'],
): ChannelAgent['presence'] => ({
  state: 'offline',
  reason,
  ...(message ? { message } : {}),
  ...(action ? { action } : {}),
})

test('a group chat reports a member Bot that cannot reply for any reason, not only an offline computer', () => {
  const reasons = [
    'owner_removed',
    'runtime_deleted',
    'runtime_disabled',
    'computer_offline',
    'sign_in_required',
    'usage_limit',
  ] as const

  for (const reason of reasons) {
    const notice = offlineNotice([bot('Scribe', out(reason))])

    assert.ok(notice?.text.startsWith('Scribe: '), `${reason}: ${notice?.text}`)
  }
  assert.equal(offlineNotice([bot('Atlas', { state: 'busy' })]), undefined)
  assert.deepEqual(
    offlineMembers([bot('Atlas', { state: 'online' }), bot('Atlas2', undefined)]).length,
    0,
  )
})

test("a member Bot's notice is the backend's one sentence, with no fix when none is offered", () => {
  const notice = offlineNotice(
    [bot('Scribe', out('computer_offline', 'The Bot’s computer is offline.', 'none'))],
    noop,
  )

  assert.equal(notice?.text, 'Scribe: The Bot’s computer is offline.')
  assert.equal(notice?.kind, 'offline')
  assert.equal(notice?.action, null)
})

test("the fix the backend offers opens the Bot's details", () => {
  const opened: string[] = []
  const notice = offlineNotice(
    [bot('Scribe', out('sign_in_required', 'Signed out.', 'sign_in'), 'me')],
    (id) => opened.push(id),
  )

  assert.equal(notice?.kind, 'signIn')
  assert.equal(notice?.action?.label, 'Sign in again')
  notice?.action?.run()
  assert.deepEqual(opened, ['scribe'])

  const gone = offlineNotice(
    [bot('Scribe', out('runtime_deleted', 'Deleted.', 'switch_runtime'), 'me')],
    noop,
  )

  assert.equal(gone?.action?.label, 'Switch runtime')
  assert.equal(gone?.text, 'Scribe: Deleted.')
})

test('an older backend offers no fix, and its Bot still gets a sentence', () => {
  const notice = offlineNotice([bot('Scribe', out('sign_in_required'), 'me')], noop)

  assert.equal(notice?.text, 'Scribe: This Bot can’t reply right now.')
  assert.equal(notice?.action, null)
})

test('several Bots that cannot reply are all named with their state', () => {
  const notice = offlineNotice(
    [
      bot('Atlas', { state: 'online' }),
      bot('Scribe', out('computer_offline')),
      bot('Quill', out('usage_limit')),
    ],
    noop,
  )

  assert.equal(notice?.text, 'Scribe (Offline) and Quill (Out of usage) can’t reply right now.')
  assert.equal(notice?.action, null)
})

test('the composer and the Share card say the same sentence', () => {
  const agents = [bot('Scribe', out('computer_offline', 'The Bot’s computer is offline.'))]

  assert.equal(offlineNotice(agents, noop)?.text, 'Scribe: The Bot’s computer is offline.')
  assert.equal(memberPresenceNote(agents)({ id: 'scribe' }), 'The Bot’s computer is offline.')
})

// #7045: a Bot's own chat said nothing when its reply failed; only the sidebar's mark did.
const failed = (message: string | undefined, extra: object = {}) => ({
  schemaVersion: 2,
  state: 'idle' as const,
  phase: 'failed',
  label: 'Request failed',
  lastOutcome: { result: null, error: message === undefined ? null : { message } },
  ...extra,
})

const said = (message?: string) => failedReplyNotice(failed(message), false)?.text

test("a Bot's own chat names why its last reply failed, never in the provider's words", () => {
  const cases: [string | undefined, string][] = [
    [
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}',
      'The conversation is too long for the model',
    ],
    ['Conversation history too large to compact', 'The conversation is too long for the model'],
    ['API Error: Unable to connect to API (ECONNRESET)', 'Couldn’t reach the model provider'],
    [
      'litellm.BadRequestError: Invalid model name passed in model=gpt-9 at https://llm.internal/v1',
      'The model isn’t available',
    ],
    ['spawn /usr/local/bin/claude ENOENT', 'The runtime couldn’t start'],
    ["Internal error: You've hit your 5-hour limit · resets 3pm", 'Usage limit reached'],
    // As production relayed them: OpenCode's free tier, Codex's workspace and an OpenRouter balance.
    [
      'Internal error: The model provider refused the request: Free usage exceeded, subscribe to Go',
      'Usage limit reached',
    ],
    [
      '**Internal Error** (code: -32603)\nInternal error\n> Your workspace is out of credits. Add credits to continue.',
      'Usage limit reached',
    ],
    [
      'Internal error: This request requires more credits, or fewer max_tokens. You requested up to 32000 tokens, but can only afford 1000.',
      'Usage limit reached',
    ],
    // DeepSeek Harness failing a turn on a spent DeepSeek balance; the request id is a stand-in.
    [
      '**Internal Error** (code: -32603)\nInternal error: turn failed: Insufficient Balance (request_id: 00000000-0000-4000-8000-000000000000)',
      'Usage limit reached',
    ],
    [
      '**Internal Error** (code: -32603) Internal error > unexpected status 401 Unauthorized: Incorrect API key provided: sk-inval***-key., url: https://api.openai.com/v1/responses',
      'The API key or sign-in was rejected',
    ],
    ['Authentication required', 'The API key or sign-in was rejected'],
    // Anything else is not guessed at, and its text stays out of the chat.
    ['upstream request req_123 failed at https://proxy.internal', 'Something went wrong'],
    ['model gpt-x: tool use not supported', 'Something went wrong'],
    [undefined, 'Something went wrong'],
  ]

  for (const [message, reason] of cases)
    assert.equal(said(message), `Couldn’t reply: ${reason}`, message)
  assert.equal(failedReplyNotice(failed('x'), false)?.kind, 'failed')
})

test("the Bot's owner can switch its runtime from the notice, unless the chat is too long", () => {
  let opened = 0
  const notice = failedReplyNotice(failed('Authentication required'), true, () => opened++)

  assert.equal(notice?.action?.label, 'Switch runtime')
  notice?.action?.run()
  assert.equal(opened, 1)
  assert.equal(failedReplyNotice(failed('Authentication required'), false, noop)?.action, null)
  assert.equal(failedReplyNotice(failed('prompt is too long'), true, noop)?.action, null)
})

test('a resting, working or unreachable Bot gets no failure notice', () => {
  assert.equal(failedReplyNotice(undefined, true), undefined)
  assert.equal(failedReplyNotice(failed('x', { phase: 'idle' }), true), undefined)
  assert.equal(
    failedReplyNotice(failed('x', { state: 'active', phase: 'thinking' }), true),
    undefined,
  )
  assert.equal(failedReplyNotice(failed('x', { state: 'disconnected' }), true), undefined)
  assert.equal(failedReplyNotice(failed('x', { state: 'unsupported' }), true), undefined)
})

import assert from 'node:assert/strict'

import { test } from 'bun:test'

import { failedReplyNotice } from './botPresenceRuntime'

const noop = () => null
const instance = (id: string) => ({ id, status: 'active' }) as never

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
    [
      'Session too large to compact - context exceeds model limit even after stripping media',
      'The conversation is too long for the model',
    ],
    ['API Error: Unable to connect to API (ECONNRESET)', 'Couldn’t reach the model provider'],
    [
      'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)',
      'Couldn’t reach the model provider',
    ],
    [
      '**Internal Error** (code: -32603)\nInternal error: Cannot connect to API: ECONNRESET: The socket connection was closed unexpectedly.\n> {"errorName":"APIError","service":"session"}',
      'Couldn’t reach the model provider',
    ],
    ['Internal error: workspace routing discovery timed out', 'Couldn’t reach the model provider'],
    [
      'Internal error: turn failed: DeepSeek Messages transport failed',
      'Couldn’t reach the model provider',
    ],
    [
      '**Internal Error** (code: -32603)\nInternal error\n> workspace routing discovery failed',
      'Codex couldn’t check the ChatGPT account',
    ],
    [
      'litellm.BadRequestError: Invalid model name passed in model=gpt-9 at https://llm.internal/v1',
      'The model isn’t available',
    ],
    // As the backend's plain-failure.ts reads them (#7846): a region block, MiniMax and CC Switch.
    [
      'Internal error: This model is not available in your country\n> {"errorName":"APIError","service":"session"}',
      'The model isn’t available',
    ],
    [
      "Internal error: invalid params, code: 2013, msg: invalid params, unknown model 'example-model' (2013)",
      'The model isn’t available',
    ],
    [
      "Internal error: Model example-model isn't included in OpenCode Go. See the models it includes at https://opencode.ai/console/go.",
      'The model isn’t available',
    ],
    ['spawn /usr/local/bin/claude ENOENT', 'The runtime couldn’t start'],
    [
      "**Server Error** (code: -32003)\nRate limited\n> API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model example-model for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 700000/600000. Upgrade to a Grok subscription for higher limits: https://grok.com/supergrok",
      'Usage limit reached',
    ],
    [
      '**Agent Output**\nError: Standalone server exited before reporting readiness\n    at <anonymous> (B:/~BUN/root/chunk-6ba1690c.js:2:1020)',
      'The runtime couldn’t start',
    ],
    ["Internal error: You've hit your 5-hour limit · resets 3pm", 'Usage limit reached'],
    [
      'Internal error: API Error: 400 You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.',
      'Usage limit reached',
    ],
    ['Internal error: Credit balance is too low', 'Usage limit reached'],
    [
      'Internal error: API Error: 400 You have reached your specified workspace API usage limits.',
      'Usage limit reached',
    ],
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
    [
      "Internal error: Prompt tokens limit exceeded: 42000 > 12000. To increase, visit https://openrouter.ai/workspaces/example-workspace/keys/0123456789abcdef and adjust the key's total limit",
      'Usage limit reached',
    ],
    [
      'Internal error: The model provider refused the request: Prompt tokens limit exceeded: 42000 > 12000.',
      'Usage limit reached',
    ],
    // DeepSeek Harness failing a turn on a spent DeepSeek balance; the request id is a stand-in.
    [
      '**Internal Error** (code: -32603)\nInternal error: turn failed: Insufficient Balance (request_id: 00000000-0000-4000-8000-000000000000)',
      'Usage limit reached',
    ],
    [
      '**Internal Error** (code: -32603) Internal error > unexpected status 401 Unauthorized: Incorrect API key provided: sk-inval***-key., url: https://api.openai.com/v1/responses',
      'Its sign-in is no longer valid. Sign it in again, ask its owner to, or switch to another runtime.',
    ],
    [
      'Authentication required',
      'Its sign-in is no longer valid. Sign it in again, ask its owner to, or switch to another runtime.',
    ],
    // DeepSeek Harness with no API key for the provider route it was set to use.
    [
      '**Internal Error** (code: -32603)\nInternal error: turn failed: llm-deepseek: no API key for provider route "deepseek-official"; store DEEPSEEK_API_KEY through the credentials service (the web Models page writes it), or export DEEPSEEK_API_KEY in the launching environment',
      'Its sign-in is no longer valid. Sign it in again, ask its owner to, or switch to another runtime.',
    ],
    // Claude Code signed in with a Claude subscription it can no longer use.
    [
      '**Internal Error** (code: -32603)\nInternal error: Claude Code can\'t use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)\n> {"errorKind":"oauth_org_not_allowed"}',
      'The Claude plan has ended or has a payment past due',
    ],
    // Anything else is not guessed at, and its text stays out of the chat.
    ['upstream request req_123 failed at https://proxy.internal', 'Something went wrong'],
    ['model gpt-x: tool use not supported', 'Something went wrong'],
    [undefined, 'Something went wrong'],
  ]

  for (const [message, reason] of cases)
    assert.equal(said(message), `Couldn’t reply: ${reason}`, message)
  assert.equal(failedReplyNotice(failed('x'), false)?.kind, 'failed')
})

test("the Bot's owner picks another runtime from the notice, also when the chat is too long", () => {
  let opened = 0
  const here = { id: 'a', provider: 'codex' as const, label: 'A' }
  const runtime = {
    value: here,
    options: [instance('a'), instance('b')],
    onSelect: noop,
    onSettings: () => {
      opened++
    },
  }
  const notice = (message: string, owned = true, control: typeof runtime = runtime) =>
    failedReplyNotice(failed(message), owned, control)

  assert.equal(notice('Authentication required')?.pickRuntime, true)
  assert.equal(notice('Authentication required', false)?.pickRuntime, undefined)
  assert.equal(notice('prompt is too long')?.pickRuntime, true)
  // Nothing to move to: the button leads to where one is added.
  const alone = notice('Authentication required', true, { ...runtime, options: [instance('a')] })

  assert.equal(alone?.pickRuntime, undefined)
  assert.equal(alone?.action?.label, 'Manage computers and runtimes')
  alone?.action?.run()
  assert.equal(opened, 1)
  // A runtime that is enabled but offline or signed out is nothing to move to either.
  for (const local of [{ online: false }, { signedIn: false }]) {
    const other = { id: 'b', status: 'active', local } as never

    assert.equal(
      notice('Authentication required', true, { ...runtime, options: [instance('a'), other] })
        ?.pickRuntime,
      undefined,
    )
  }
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

// A custom agent's program is the owner's own: only its words say what to fix.
test("the owner of a Bot on a custom agent sees the program's error and where its sign-in goes", () => {
  const said = 'turn failed: Provider is not configured: acme-cloud'
  const state = {
    ...failed(said),
    lastOutcome: { error: { message: `**Internal Error** (code: -32603)\n${said}`, said } },
  } as never
  const runtime = (provider: string) => ({ value: { id: 'a', provider, label: 'A' } }) as never
  const custom =
    'Couldn’t reply: turn failed: Provider is not configured: acme-cloud\nEach conversation gives a Custom ACP program its own HOME. To reuse its sign-in or settings, point it to its config folder in the runtime’s Environment.'
  const hidden = 'Couldn’t reply: Something went wrong'

  assert.equal(failedReplyNotice(state, true, runtime('custom'))?.text, custom)
  assert.equal(failedReplyNotice(state, false, runtime('custom'))?.text, hidden)
  assert.equal(failedReplyNotice(state, true, runtime('claude-code'))?.text, hidden)
  // No `said`: a failure Nuphos explains itself, such as a full disk.
  assert.equal(failedReplyNotice(failed(said), true, runtime('custom'))?.text, hidden)
})

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

mock.module('../client-version.ts', {
  namedExports: { CLIENT_VERSION_HEADER: 'x-test', CLIENT_VERSION_VALUE: 'test' },
})

const { handleChatHttpFailure } = await import('./chat-http-failure.ts')
const { createChatStreamState } = await import('./chat-shared.ts')
const { agentHttpProductEvent, agentReauthenticationEvent, formatAgentSseError } =
  await import('./stream-errors.ts')

test('legacy subscription failures never open a payment flow', () => {
  assert.deepEqual(
    agentHttpProductEvent({
      code: 'subscription_required',
      message: 'Agent runs need a paid plan.',
      requestId: 'request-that-must-not-reach-the-card',
      status: 402,
      statusText: 'Payment Required',
    }),
    null,
  )
})

test('a plan refusal reaches the person as its own sentence, not as diagnostics', async () => {
  const refusal =
    "This computer needs 2 vCPU, and your team's running computers already use 4 of the 4 in its plan. Pause a computer or choose a bigger plan."
  const emitted: unknown[] = []
  const result = await handleChatHttpFailure(
    {
      streamId: 'stream-1',
      sessionId: 'session-1',
      explicitResume: false,
      signal: new AbortController().signal,
      state: createChatStreamState(0),
      emit: (event) => emitted.push(event),
      noteFirstFrame: () => {},
    },
    new Response(
      JSON.stringify({ error: { code: 'box_vcpu_limit', message: refusal, requestId: 'req-1' } }),
      { status: 402, statusText: 'Payment Required' },
    ),
    false,
  )

  assert.equal(result, 'stop')
  // How a send to a paused Box the team's vCPU limit cannot resume reads, and nothing else.
  assert.deepEqual(emitted, [{ type: 'error', error: refusal }])
})

test('any other payment failure keeps its diagnostics', async () => {
  const emitted: { type: string; error: string }[] = []

  await handleChatHttpFailure(
    {
      streamId: 'stream-2',
      sessionId: 'session-2',
      explicitResume: false,
      signal: new AbortController().signal,
      state: createChatStreamState(0),
      emit: (event) => emitted.push(event as { type: string; error: string }),
      noteFirstFrame: () => {},
    },
    new Response(
      JSON.stringify({
        error: {
          code: 'subscription_required',
          message: 'Agent runs need a paid plan.',
          requestId: 'req-2',
        },
      }),
      { status: 402, statusText: 'Payment Required' },
    ),
    false,
  )

  // Only the vCPU limit's refusal is a sentence we can stand behind as the whole answer.
  assert.match(
    emitted[0]?.error ?? '',
    /^Agent chat request failed with subscription_required \(HTTP 402 Payment Required\)\./u,
  )
  assert.match(emitted[0]?.error ?? '', /requestId=req-2/u)
})

test('missing Claude Code setup becomes an actionable product event', () => {
  assert.deepEqual(
    agentHttpProductEvent({
      code: 'claude_code_setup_required',
      message: 'Bind a Claude Code OAuth token in Settings → Agent.',
      requestId: 'request-that-must-not-reach-the-card',
      status: 409,
      statusText: 'Conflict',
    }),
    {
      type: 'agent-setup-required',
      message: 'Bind a Claude Code OAuth token in Settings → Agent.',
    },
  )
})

test('conversation_busy becomes a product event instead of a stream failure', () => {
  assert.deepEqual(
    agentHttpProductEvent({
      code: 'conversation_busy',
      message: 'The agent is currently replying in the linked Slack thread.',
      status: 409,
      statusText: 'Conflict',
    }),
    {
      type: 'conversation-busy',
      message: 'The agent is currently replying in the linked Slack thread.',
    },
  )
})

test('runtime_not_accepting_message waits for the agent instead of surfacing HTTP 409', () => {
  assert.deepEqual(
    agentHttpProductEvent({
      code: 'runtime_not_accepting_message',
      message: 'Reading session settings',
      status: 409,
      statusText: 'Conflict',
    }),
    { type: 'runtime-not-ready', message: 'Reading session settings' },
  )
})

test('ACP connection failure keeps its request id in the renderer error event', () => {
  const formatted = formatAgentSseError(
    {
      type: 'error',
      errorText: 'Failed to connect to OpenAB ACP endpoint',
      requestId: 'f82dc1c3061aaa0c44abb824ae3e26bd',
    },
    {
      phase: 'sse_error_frame',
      streamId: 'stream-1',
      sessionId: 'session-1',
    },
  )

  assert.match(formatted, /^Agent stream failed\.\nFailed to connect to OpenAB ACP endpoint/m)
  assert.match(formatted, /requestId=f82dc1c3061aaa0c44abb824ae3e26bd/)
  assert.match(formatted, /context=phase=sse_error_frame streamId=stream-1 sessionId=session-1/)
})

test('missing Codex setup uses the same setup card with Codex-specific guidance', () => {
  const message = 'Run codex login, then bind auth.json in Settings → Agent.'

  assert.deepEqual(agentHttpProductEvent({ code: 'codex_setup_required', message, status: 409 }), {
    type: 'agent-setup-required',
    message,
  })
})

test('recognizes terminal refresh-token failures inside generic ACP errors', () => {
  for (const detail of [
    'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.',
    'Your refresh token has expired. Please log in again.',
    'Your refresh token has already been used to generate a new access token.',
  ]) {
    const event = agentReauthenticationEvent({
      errorCode: '-32603',
      errorText: `**Internal Error** (code: -32603) Internal error > ${detail}`,
    })

    assert.equal(event?.type, 'agent-setup-required')
    assert.equal(event && 'reason' in event ? event.reason : undefined, 'reauthentication')
    assert.match(event?.message ?? '', /sign in again/)
  }
  for (const code of ['refresh_token_revoked', 'refresh_token_expired', 'refresh_token_reused']) {
    assert.equal(agentReauthenticationEvent({ code })?.type, 'agent-setup-required')
  }
})

test('a signed-out agent runtime opens the sign-in card instead of a stream failure', () => {
  const event = agentReauthenticationEvent({
    errorCode: 'runtime_auth_required',
    errorText:
      'This agent’s sign-in is no longer valid, so it could not start the turn. Sign it in again, ask its owner to, or switch to another runtime, then resend your message.',
  })

  assert.equal(event?.type, 'agent-setup-required')
  assert.equal(event && 'reason' in event ? event.reason : undefined, 'reauthentication')
  assert.match(event?.message ?? '', /sign in again/)
})

test('a lapsed Claude plan keeps the backend sentence naming where to renew it', () => {
  const errorText =
    'This agent’s Claude plan has ended or has a payment past due, so it could not start the turn. Renew it at https://claude.ai/settings/billing, sign it in with another account, or switch to another runtime, then resend your message.'

  assert.deepEqual(
    agentReauthenticationEvent({
      errorCode: 'runtime_auth_required',
      errorText,
      renewUrl: 'https://claude.ai/settings/billing',
    }),
    {
      type: 'agent-setup-required',
      reason: 'reauthentication',
      message: errorText,
      renewUrl: 'https://claude.ai/settings/billing',
    },
  )
})

test('keeps transient failures and ordinary unauthorized errors out of runtime reauthentication', () => {
  for (const errorText of [
    '**Internal Error** (code: -32603) Internal error',
    'Could not refresh token: fetch failed',
    'Token refresh failed: service unavailable',
    'Access token expired',
    'Unauthorized',
  ]) {
    assert.equal(agentReauthenticationEvent({ errorText }), null)
  }
})

test('a revoked token in a gateway response stops before consuming any retry budget', async () => {
  const emitted: unknown[] = []
  const state = createChatStreamState(0)
  const result = await handleChatHttpFailure(
    {
      streamId: 'stream-1',
      sessionId: 'session-1',
      explicitResume: false,
      signal: new AbortController().signal,
      state,
      emit: (event) => emitted.push(event),
      noteFirstFrame: () => {},
    },
    new Response(JSON.stringify({ error: { message: 'Your refresh token was revoked.' } }), {
      status: 502,
    }),
    false,
  )

  assert.equal(result, 'stop')
  assert.equal(state.initialGatewayRetryAttempts, 0)
  assert.equal(emitted.length, 1)
  assert.equal((emitted[0] as { type: string }).type, 'agent-setup-required')
})

function resumeAfterReconnect(state: ReturnType<typeof createChatStreamState>, response: Response) {
  return handleChatHttpFailure(
    {
      streamId: 'stream-1',
      sessionId: 'session-1',
      explicitResume: false,
      signal: new AbortController().signal,
      state,
      emit: () => {},
      noteFirstFrame: () => {},
    },
    response,
    true,
  )
}

const conversationNotFound = () =>
  new Response(
    JSON.stringify({ error: { code: 'not_found', message: 'Conversation not found' } }),
    {
      status: 404,
    },
  )

test('a reconnect that finds no stored conversation sends the turn again as a fresh start', async () => {
  const state = createChatStreamState(0)

  state.reconnectAttempts = 1

  assert.equal(await resumeAfterReconnect(state, conversationNotFound()), 'retry')
  assert.equal(state.forceFreshStart, true)
  assert.equal(state.reconnectAttempts, 0)
})

test('a fresh start that still finds no conversation surfaces the error', async () => {
  const state = createChatStreamState(0)

  state.reconnectAttempts = 1
  await resumeAfterReconnect(state, conversationNotFound())
  state.reconnectAttempts = 1

  assert.equal(await resumeAfterReconnect(state, conversationNotFound()), 'stop')
})

const outOfSync = (details?: unknown) =>
  new Response(
    JSON.stringify({
      error: { code: 'transcript_out_of_sync', message: 'out of sync', details },
    }),
    { status: 409 },
  )

test('an out-of-sync tail rebases onto the stored count once, then surfaces the error', async () => {
  const state = createChatStreamState(0)

  assert.equal(await resumeAfterReconnect(state, outOfSync({ storedMessageCount: 7 })), 'retry')
  assert.equal(state.rebaseBaseIndex, 7)
  assert.equal(await resumeAfterReconnect(state, outOfSync({ storedMessageCount: 7 })), 'stop')
})

test('an older backend that omits the count (no conversation) gets the tail on an empty prefix', async () => {
  const state = createChatStreamState(0)

  assert.equal(await resumeAfterReconnect(state, outOfSync()), 'retry')
  assert.equal(state.rebaseBaseIndex, 0)
  assert.equal(await resumeAfterReconnect(state, outOfSync()), 'stop')
})

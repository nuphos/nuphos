// A turn another session or an event started fails in Error Tracking only when
// something broke. An offline computer, a provider usage limit or a missing
// sign-in is the agent's own state, which the app already names (#3018).
import { beforeEach, expect, test } from 'bun:test'

import { AppError } from '@/lib/errors'
import { usePosthog } from '@/lib/test/doubles/posthog'

const captured: unknown[] = []
const capturedProperties: unknown[] = []

usePosthog({
  captureException: (error, options) => {
    captured.push(error)
    capturedProperties.push(options.properties)
  },
})

const { recordTriggerRunFailure } = await import('./trigger-run-observability')
const { RuntimeStateProbeError } = await import('@/lib/claude-code-preview/turn-diagnostics')
const { OpenAbRpcError } = await import('@/lib/claude-code-preview/openab-acp-errors')
const { CodexTurnFailedError } = await import('@/lib/claude-code-preview/codex-turn-failure')

const trace = {
  requestId: 'r-1',
  userId: 'u-1',
  sessionId: 's-1',
  teamId: 't-1',
  streamId: 'st-1',
  route: 'agent.thread',
  method: 'POST',
}
const notice = (text: string) =>
  new OpenAbRpcError(`**Internal Error** (code: -32603)\nInternal error: ${text}`, -32603)
const offline = () =>
  new AppError(409, 'runtime_offline', 'The computer running this agent is offline.')

beforeEach(() => {
  captured.length = 0
  capturedProperties.length = 0
})

test('a reported failure names the host release, and omits it when unknown', () => {
  recordTriggerRunFailure(new Error('read ECONNRESET'), trace, 'agent.resource', {
    host: { app: 'cli', version: '0.41.7' },
  })
  recordTriggerRunFailure(new Error('read ECONNRESET'), trace, 'agent.resource')

  expect(capturedProperties[0]).toMatchObject({ host_app: 'cli', host_version: '0.41.7' })
  expect(capturedProperties[1]).not.toHaveProperty('host_app')
  expect(capturedProperties[1]).not.toHaveProperty('host_version')
})

test('an offline computer is not reported, directly or behind the state probe', async () => {
  recordTriggerRunFailure(offline(), trace, 'agent.thread')
  recordTriggerRunFailure(await RuntimeStateProbeError.from(offline()), trace, 'agent.thread')

  expect(captured).toHaveLength(0)
})

test('a provider usage limit or a missing sign-in is not reported', () => {
  recordTriggerRunFailure(
    notice("You've hit your weekly limit · resets 4pm (UTC)"),
    trace,
    'agent.thread',
  )
  recordTriggerRunFailure(
    notice('Failed to authenticate: OAuth session expired'),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    new OpenAbRpcError('**Server Error** (code: -32000)\nAuthentication required', -32000),
    trace,
    'agent.thread',
  )

  expect(captured).toHaveLength(0)
})

test('a Codex usage limit is not reported', () => {
  recordTriggerRunFailure(
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nInternal error\n> You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:12 PM.',
      -32603,
      { code: -32603, message: 'Internal error' },
    ),
    trace,
    'agent.thread',
  )

  expect(captured).toHaveLength(0)
})

test('a usage limit the queue waits out is a warning, not a failed turn', () => {
  // #4164: a channel's wake out of usage logged an error, and an error line, on every try.
  const limit = () => notice("You've hit your session limit · resets 4pm (UTC)")

  expect(
    recordTriggerRunFailure(limit(), trace, 'agent.resource', {}, { waitsOutUsage: true }),
  ).toBe(false)
  // Sent once, it is a failed turn that says so.
  expect(recordTriggerRunFailure(limit(), trace, 'agent.resource')).toBe(true)
  expect(captured).toHaveLength(0)
})

test('a provider that throttled the turn is not reported, in each form a runtime relays it', () => {
  // Each provider words its 429 its own way; none is a fault of ours.
  recordTriggerRunFailure(
    notice(
      'The model provider refused the request: 429: {"code":"insufficient_quota","message":"Example AI: usage exceeds frequency limit, your usage will reset at 2026-12-19 14:19:16 UTC+8.","param":null,"type":"rate_limit_error"}',
    ),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    notice(
      'turn failed: 429: {"type":"GoUsageLimitError","message":"OpenCode Go usage limit reached (monthly, resets in 9h 3m)."}',
    ),
    trace,
    'agent.thread',
  )
  recordTriggerRunFailure(
    notice(
      'turn failed: 429: {"message":"you (example_user) have reached your weekly usage limit, upgrade for higher limits: https://ollama.com/upgrade","type":"api_error","param":null,"code":null}',
    ),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    notice(
      'API Error: Request rejected (429) · OpenCode Go: OpenCode Go usage limit reached (5-hour, resets in 29m).\n> {"errorKind":"rate_limit"}',
    ),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    new OpenAbRpcError(
      "**Server Error** (code: -32003)\nRate limited\n> API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model example-model for now.",
      -32003,
    ),
    trace,
    'agent.thread',
  )

  expect(captured).toHaveLength(0)
})

test('a provider subscription that has ended is not reported', () => {
  recordTriggerRunFailure(
    notice(
      'The OpenCode Go subscription for this API key\'s workspace has ended. An owner or admin can get it back at https://opencode.ai/console.\n> {"errorName":"provider.go-access","service":"session","status":403}',
    ),
    trace,
    'agent.resource',
  )

  expect(captured).toHaveLength(0)
})

test('any other refusal the provider sent is not reported, whatever its wording', () => {
  // Each form as a runtime relayed it in production, with the provider's own text anonymised.
  const refusals = [
    notice(
      'The model provider refused the request: 403: {"message":"You have used your one-time free allowance. To keep using the API, buy a pass: https://example.com/dashboard#billing","type":"permission_error","code":"free_allowance_exhausted","billing_url":"https://example.com/dashboard#billing"}',
    ),
    notice(
      'The model provider refused the request: 503: {"message":"The service is busy right now. Please try again in a moment.","type":"server_error","code":"upstream_busy","retry_after_s":20}',
    ),
    notice(
      'The model provider refused the request: The service is busy right now. Please try again in a moment.',
    ),
    notice(
      'you (example_user) have reached your weekly usage limit, upgrade for higher limits: https://ollama.com/upgrade or add usage credits: https://ollama.com/settings (ref: 00000000-0000-0000-0000-000000000000)\n> {"errorName":"APIError","service":"session"}',
    ),
    notice(
      'you (example_user) have reached your session usage limit, upgrade for higher limits: https://ollama.com/upgrade or add usage credits: https://ollama.com/settings (ref: 00000000-0000-0000-0000-000000000000)\n> {"errorName":"APIError","service":"session"}',
    ),
    notice(
      'The monthly spend cap on this API key has 0.03 USD left, which does not cover this request\'s prompt (0.85 USD) and one output token. Shorten the prompt, or raise the cap.\n> {"errorName":"provider.quota","service":"session"}',
    ),
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nInternal error\n> API error: 403 OpenCode Go: This model is not available in your country (HTTP 403, RegionError) · model not changed',
      -32603,
    ),
  ]

  for (const refusal of refusals) recordTriggerRunFailure(refusal, trace, 'agent.resource')

  expect(captured).toHaveLength(0)
})

test("the same words from the backend's own error, not the runtime's, are still reported", () => {
  recordTriggerRunFailure(
    new Error('The model provider refused the request: 403: forbidden'),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nInternal error: Resource not found',
      -32603,
    ),
    trace,
    'agent.thread',
  )
  // A 400 usually means the request we built was malformed, and our shim's prefix alone says nothing about the cause.
  for (const fault of [
    'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"messages.1: tool_use ids were found without tool_result blocks immediately after"}}',
    'The model provider refused the request: fetch failed',
    'The model provider refused the request: The model failed mid-stream.',
  ])
    recordTriggerRunFailure(notice(fault), trace, 'agent.thread')

  expect(captured).toHaveLength(5)
})

test('a busy runtime is not reported: the message waits and runs after the turn ahead', () => {
  // The runtime names what it is busy with; the refusal carries that label.
  for (const label of ['Running tools…', 'Responding…', 'Reading or updating session settings…'])
    recordTriggerRunFailure(
      new AppError(409, 'runtime_not_accepting_message', label),
      trace,
      'agent.resource',
    )

  expect(captured).toHaveLength(0)
})

test("the user's own setup is not reported: a conversation too long, or a model the endpoint lacks", () => {
  recordTriggerRunFailure(
    notice(
      '{"message":"OpenCode Go: Upstream request failed: [400003] Input tokens exceed the model context limit.","type":"api_error","code":"context_length_exceeded"}',
    ),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    notice(
      "API Error: 400 400: {'error': 'anthropic_messages: Invalid model name passed in model=claude-opus-5-5. Call `/v1/models` to view available models for your key.'}",
    ),
    trace,
    'agent.thread',
  )
  // A model the provider does not serve in the user's country, or does not serve at all, as logged in production.
  recordTriggerRunFailure(
    notice(
      'This model is not available in your country\n> {"errorName":"APIError","service":"session"}',
    ),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    new CodexTurnFailedError(
      "invalid params, code: 2013, msg: invalid params, unknown model 'gpt-6.3-astra' (2013)",
    ),
    trace,
    'agent.resource',
  )
  recordTriggerRunFailure(
    new CodexTurnFailedError(
      '{"error":{"message":"CC Switch local proxy failed while handling Codex endpoint /responses. Provider: OpenCode Go; model: gpt-6.3-astra; upstream_status: HTTP 400; cause: Model gpt-6.3-astra isn\'t included in OpenCode Go. See the models it includes at https://opencode.ai/console/go.","type":"server_error","code":"cc_switch_upstream_error"}}',
    ),
    trace,
    'agent.resource',
  )

  expect(captured).toHaveLength(0)
})

test('a probe that times out, and any other failure, are still reported', async () => {
  const timeout = await RuntimeStateProbeError.from(new Error('OpenAB ACP initialize timed out'))

  recordTriggerRunFailure(timeout, trace, 'agent.thread')
  recordTriggerRunFailure(new Error('Resource not found'), trace, 'agent.resource')

  expect(captured).toHaveLength(2)
})

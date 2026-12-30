import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isAccountGone, isConversationUnavailable, parseAtlasError } from './api/errors.ts'
import { decideErrorToast, isNetworkError, isSessionRejected } from './api.ts'

// Run with: pnpm test  (node --experimental-strip-types --test; Node >= 22.6)

// These are transient connectivity failures — a failed background refresh must
// NEVER pop a toast for them. If someone edits isNetworkError and drops one of
// these phrasings, CI goes red here instead of the user seeing a stray toast
// (which has now happened enough times to warrant a lock).
const NETWORK_ERRORS = [
  'fetch failed',
  'Failed to fetch',
  'NetworkError when attempting to fetch resource',
  'getaddrinfo ENOTFOUND api.nuphos.ai',
  'connect ECONNREFUSED 127.0.0.1:443',
  'read ECONNRESET',
  'connect ETIMEDOUT 52.9.93.56:443',
  'getaddrinfo EAI_AGAIN api.nuphos.ai',
  'The operation was aborted',
  'This operation was aborted due to timeout',
  'Socket timed out',
  // undici fetch timeouts — a family whose messages
  // ("connect timeout error") contain none of the substrings above; they are
  // caught by the "timeout error" phrase.
  'Connect Timeout Error (attempted addresses: 52.9.93.56:443, timeout: 10000ms)',
  'Headers Timeout Error',
  'Body Timeout Error',
  // Chromium's network stack, which main-process fetch uses (net.fetch).
  "Error invoking remote method 'fileTransfer:upload': Error: net::ERR_CONNECTION_REFUSED",
  'net::ERR_INTERNET_DISCONNECTED',
  // The real-world shape from the report: an Electron IPC-wrapped connect timeout.
  "Error invoking remote method 'atlas:getMonitoringOverview': Error: Nuphos backend " +
    '/teams/abc/monitoring/overview Connect Timeout Error (attempted addresses: ' +
    '52.9.93.56:443, 52.52.27.1:443, timeout: 10000ms)',
  // Node TLS handshake interrupted mid-connect.
  'Client network socket disconnected before secure TLS connection was established',
  "Error invoking remote method 'atlas:listTeamConnectors': Error: Nuphos backend " +
    '/teams/abc/connectors: Client network socket disconnected before secure TLS ' +
    'connection was established',
  'socket hang up',
  "Error invoking remote method 'atlas:listTeamConnectors': Error: Nuphos backend request " +
    'failed: other side closed (trace 1bb8abcb…)',
]

// Genuine application/server errors — these SHOULD still surface a toast.
const NON_NETWORK_ERRORS = [
  'subscription_required',
  'Team not found',
  'Forbidden',
  'Internal Server Error',
  'Invalid team id',
  'Something went wrong',
  // App-level timeouts that are NOT connectivity failures must still toast.
  // The classifier keys on the "timeout error" phrase, not a bare "timeout",
  // so these stay non-network.
  'Idle session timeout',
  'Query exceeded statement timeout of 30s',
]

test('isNetworkError classifies transient connectivity failures as network errors', () => {
  for (const msg of NETWORK_ERRORS) {
    assert.equal(isNetworkError(new Error(msg)), true, `expected network error: ${msg}`)
  }
})

test('isNetworkError does not swallow genuine application errors', () => {
  for (const msg of NON_NETWORK_ERRORS) {
    assert.equal(isNetworkError(new Error(msg)), false, `expected NOT network error: ${msg}`)
  }
})

test('isNetworkError accepts non-Error inputs', () => {
  assert.equal(isNetworkError('Connect Timeout Error'), true)
  assert.equal(isNetworkError('plain business error'), false)
})

const ipc = (error: string) => `Error invoking remote method 'atlas:call': ${error}`

test('an error without a backend payload reads without Electron’s wrapper', () => {
  for (const [raw, message] of [
    [ipc('Error: HTTP 502'), 'HTTP 502'],
    [ipc('HTTP 502'), 'HTTP 502'],
    ['Error: HTTP 502', 'HTTP 502'],
    ['HTTP 502', 'HTTP 502'],
    // Only a plain `Error:` goes: retryRead tells a timeout by its name.
    [ipc('TimeoutError: The request took too long'), 'TimeoutError: The request took too long'],
    [ipc('AccountChangedError: switched'), 'AccountChangedError: switched'],
    // The words are only dropped in front.
    [ipc('Error: Upload failed. Error: disk full'), 'Upload failed. Error: disk full'],
    // Nothing would be left to read.
    [ipc('Error: '), ipc('Error: ')],
  ]) {
    assert.deepEqual(parseAtlasError(new Error(raw)), { message }, raw)
    assert.deepEqual(parseAtlasError(raw), { message }, raw)
  }
})

test('a backend payload is returned as it was sent', () => {
  const payload = { message: 'Error: Not allowed here', code: 'forbidden', details: { a: 1 } }

  assert.deepEqual(parseAtlasError(new Error(sentinel(payload))), payload)
  assert.deepEqual(parseAtlasError(new Error(ipc(`Error: ${sentinel(payload)}`))), payload)
})

test('a wrapped error without a code still shows no toast', () => {
  for (const error of ['Error: HTTP 502', 'TimeoutError: The request took too long'])
    assert.deepEqual(decideErrorToast(new Error(ipc(error))), {
      action: 'suppress',
      reason: 'unexpected_error',
    })
})

// --- decideErrorToast: the whitelist gate behind toast.apiError -------------
// Toasting is opt-in: only errors the backend deliberately produced (structured
// {code, message} recovered from the atlas sentinel) may show. Everything else
// is suppressed regardless of phrasing — the blacklist above no longer guards
// toasts, so a brand-new transport phrasing can never leak into a toast again.

const sentinel = (payload: Record<string, unknown>) =>
  `__ATLAS_API_ERROR__${JSON.stringify(payload)}`

test('decideErrorToast shows backend-authored business errors', () => {
  for (const e of [
    new Error(sentinel({ message: 'Team not found', code: 'team_not_found' })),
    new Error(sentinel({ message: 'Invalid input', code: 'validation_error', details: {} })),
    // Backend 500s still show: the backend responded, and the message is
    // authored by our own error handler — never transport garbage.
    new Error(sentinel({ message: 'Internal server error', code: 'internal_error' })),
    // Electron IPC wraps the message; the sentinel is embedded mid-string.
    new Error(
      `Error invoking remote method 'atlas:createTeam': Error: ${sentinel({
        message: 'Team not found',
        code: 'team_not_found',
      })}`,
    ),
  ]) {
    const decision = decideErrorToast(e)

    assert.equal(decision.action, 'show', `expected show: ${(e as Error).message}`)
  }
  const shown = decideErrorToast(
    new Error(sentinel({ message: 'Team not found', code: 'team_not_found' })),
  )

  assert.deepEqual(shown, { action: 'show', description: 'Team not found' })
})

const invalidInput = (payload: Record<string, unknown>) =>
  decideErrorToast(new Error(sentinel({ message: 'Invalid input', ...payload })))

test('decideErrorToast names the fields a validation_error refused', () => {
  const details = {
    formErrors: [],
    fieldErrors: {
      url: ['localhost / .local hosts are not allowed'],
      headers: ['Invalid header name', 'Invalid header name', 'Duplicate header'],
    },
  }

  assert.deepEqual(invalidInput({ code: 'validation_error', details }), {
    action: 'show',
    description:
      'Invalid input (url: localhost / .local hosts are not allowed; headers: Invalid header name, Duplicate header)',
  })
  // Nothing to name, or another error's `details`: the message stands alone.
  for (const payload of [
    { code: 'validation_error', details: {} },
    { code: 'conflict', details },
  ]) {
    assert.deepEqual(invalidInput(payload), { action: 'show', description: 'Invalid input' })
  }
})

test('decideErrorToast surfaces subscription_required (the agent 402 must be visible)', () => {
  const decision = decideErrorToast(
    new Error(sentinel({ message: 'Agent runs need a paid plan.', code: 'subscription_required' })),
  )

  assert.deepEqual(decision, { action: 'show', description: 'Agent runs need a paid plan.' })
})

// A router 404 clears the whitelist (the backend authored it) but means the app
// is calling a route this backend doesn't have — a deployment-skew diagnostic,
// never something the user can act on. It reached a real user as
// "Failed to load resource / Route GET /teams/<id>/missing-resource not found".
test('decideErrorToast suppresses router 404s but not missing-record 404s', () => {
  for (const payload of [
    {
      message: 'Route GET /teams/64b5f1c2e4b0a1d2c3e4f5a6/missing-resource not found',
      code: 'route_not_found',
    },
    // Backends released before the route_not_found code.
    { message: 'Route POST /teams/abc/agent/conversations not found', code: 'not_found' },
  ]) {
    assert.deepEqual(
      decideErrorToast(new Error(sentinel(payload))),
      { action: 'suppress', reason: 'unexpected_error' },
      `expected suppress: ${payload.message}`,
    )
  }
  // Handler-raised 404s share the legacy code and must still reach the user.
  for (const message of ['Conversation not found', 'Memory not found', 'Trigger not found']) {
    assert.deepEqual(decideErrorToast(new Error(sentinel({ message, code: 'not_found' }))), {
      action: 'show',
      description: message,
    })
  }
})

test('decideErrorToast suppresses everything without a structured backend code', () => {
  for (const msg of [
    ...NETWORK_ERRORS,
    'Not signed in',
    'HTTP 502',
    '<html>502 Bad Gateway</html>',
    'Internal Server Error',
    'Something went wrong',
  ]) {
    const decision = decideErrorToast(new Error(msg))

    assert.deepEqual(
      decision,
      { action: 'suppress', reason: 'unexpected_error' },
      `expected suppress: ${msg}`,
    )
  }
})

test('decideErrorToast accepts non-Error inputs', () => {
  assert.equal(decideErrorToast('fetch failed').action, 'suppress')
  assert.equal(decideErrorToast(sentinel({ message: 'Nope', code: 'forbidden' })).action, 'show')
})

// The shape the atlas IPC bridge gives a backend error in the renderer.
const backendError = (code: string, message: string) =>
  new Error(
    `Error invoking remote method 'atlas:call': Error: __ATLAS_API_ERROR__${JSON.stringify({ code, message })}`,
  )

test('isConversationUnavailable is true for a private or deleted chat, or a refused read', () => {
  assert.equal(isConversationUnavailable(backendError('not_found', 'Conversation not found')), true)
  assert.equal(
    isConversationUnavailable(backendError('forbidden', 'You are not a member of this team')),
    true,
  )
})

test('isConversationUnavailable is false for version skew and retryable failures', () => {
  assert.equal(
    isConversationUnavailable(
      backendError('not_found', 'Route GET /agent/conversations/abc not found'),
    ),
    false,
  )
  assert.equal(
    isConversationUnavailable(backendError('route_not_found', 'Route GET /x not found')),
    false,
  )
  assert.equal(isConversationUnavailable(new TypeError('fetch failed')), false)
  assert.equal(isConversationUnavailable(backendError('internal_error', 'Server error')), false)
  assert.equal(isConversationUnavailable(backendError('rate_limited', 'Slow down')), false)
})

test('isSessionRejected is true only for a refused session, never for a denied request', () => {
  assert.equal(
    isSessionRejected(
      new Error(sentinel({ message: 'Invalid or expired token', code: 'unauthorized' })),
    ),
    true,
  )
  assert.equal(
    isSessionRejected(
      new Error(sentinel({ message: 'You are not a member of this team', code: 'forbidden' })),
    ),
    false,
  )
  assert.equal(isSessionRejected(new Error('fetch failed')), false)
})

test('onSessionRejected signs out once per registration and skips other errors', async () => {
  const { api, onSessionRejected } = await import('./api.ts')
  const rejected = new Error(
    sentinel({ message: 'Invalid or expired token', code: 'unauthorized' }),
  )
  const forbidden = new Error(sentinel({ message: 'Nope', code: 'forbidden' }))
  let next: Error = rejected

  ;(globalThis as { window?: unknown }).window = {
    api: { atlasListTeams: () => Promise.reject(next) },
  }
  const call = () => api.atlasListTeams().catch(() => undefined)
  let calls = 0

  // No handler registered (signed out): a rejected session is simply ignored.
  await call()

  onSessionRejected(() => calls++)
  next = forbidden
  await call()
  assert.equal(calls, 0)

  next = rejected
  await call()
  await call()
  assert.equal(calls, 1, 'a burst of rejected calls signs out only once')

  // Signing in again registers a fresh handler.
  onSessionRejected(() => calls++)
  await call()
  assert.equal(calls, 2)
  onSessionRejected(null)
})

test('isAccountGone matches a request that outlived its account, and nothing else', () => {
  assert.equal(
    isAccountGone(
      new Error(
        "Error invoking remote method 'agent:listConversations': AccountChangedError: The account changed. Try again.",
      ),
    ),
    true,
  )
  assert.equal(
    isAccountGone(
      new Error("Error invoking remote method 'atlas:listRuntimeQuotas': Error: Not signed in"),
    ),
    true,
  )
  assert.equal(isAccountGone(new Error('Not signed in; run `nuphos login`')), false)
  assert.equal(isAccountGone(new Error('Conversation not found')), false)
})

test('a deleted Trigger is not reported: its card shows it as removed', async () => {
  const { api } = await import('./api.ts')
  const { setFrontendErrorReporter } = await import('./lib/frontendErrorReporter.ts')
  const notFound = new Error(sentinel({ message: 'Trigger not found', code: 'not_found' }))
  const reported: string[] = []

  setFrontendErrorReporter((report) => reported.push(String(report.apiOperation)))
  ;(globalThis as { window?: unknown }).window = {
    api: {
      agentGetTrigger: () => Promise.reject(notFound),
      agentGetConversation: () => Promise.reject(notFound),
    },
  }
  await api.agentGetTrigger('t-1').catch(() => undefined)
  await api.agentGetConversation('c-1').catch(() => undefined)

  assert.deepEqual(reported, ['agentGetConversation'])
})

test("a pull request the team's GitHub App cannot read is not reported: its chip only links to it", async () => {
  const { api } = await import('./api.ts')
  const { setFrontendErrorReporter } = await import('./lib/frontendErrorReporter.ts')
  const forbidden = new Error(sentinel({ message: 'No access', code: 'pull_forbidden' }))
  const missing = new Error(sentinel({ message: 'Not found', code: 'pull_not_found' }))
  const reported: string[] = []

  setFrontendErrorReporter((report) => reported.push(String(report.apiOperation)))
  ;(globalThis as { window?: unknown }).window = {
    api: {
      atlasGetGithubPull: () => Promise.reject(forbidden),
      agentGetConversation: () =>
        Promise.reject(new Error(sentinel({ message: 'Boom', code: 'internal_error' }))),
    },
  }
  await api.atlasGetGithubPull('team', 1, 'o', 'r', 1).catch(() => undefined)
  ;(globalThis as { window: { api: Record<string, unknown> } }).window.api.atlasGetGithubPull =
    () => Promise.reject(missing)
  await api.atlasGetGithubPull('team', 1, 'o', 'r', 2).catch(() => undefined)
  await api.agentGetConversation('c-1').catch(() => undefined)

  assert.deepEqual(reported, ['agentGetConversation'])
})

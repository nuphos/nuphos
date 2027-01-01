import { expect, test } from 'bun:test'

import { failureLine } from '@/lib/agent/waiting-answers'
import { CodexTurnFailedError } from '@/lib/claude-code-preview/codex-turn-failure'
import { OpenAbRpcError } from '@/lib/claude-code-preview/openab-acp-errors'
import {
  classifyPreviewInterruption,
  turnInterruptedPart,
} from '@/lib/claude-code-preview/preview-transcript'

import { agentStreamErrorFrame, formatAgentStreamError } from './errors'

test('the ACP sign-out refusal reaches clients as a named product state', () => {
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError('**Server Error** (code: -32000)\nAuthentication required', -32000),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_auth_required')
  // The gateway's markdown wrapper is a dead end for the user: it names no
  // runtime, no account, and no action.
  expect(frame.errorText).not.toContain('-32000')
  expect(frame.errorText).toContain('Sign it in again, ask its owner to')
})

/** Claude Code's refusal for a Claude subscription it can no longer use, as production logged it. */
const lapsedPlanFrame = (renewAt: string) =>
  agentStreamErrorFrame(
    new OpenAbRpcError(
      `**Internal Error** (code: -32603)\nInternal error: Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at ${renewAt} (if you just paid, try again shortly)\n> {"errorKind":"oauth_org_not_allowed"}`,
      -32603,
    ),
    undefined,
  )

test('a Claude plan that has lapsed says where to renew it, not to sign in again', () => {
  const frame = lapsedPlanFrame('https://claude.ai/settings/billing')

  expect(frame.errorCode).toBe('runtime_auth_required')
  expect(frame.renewUrl).toBe('https://claude.ai/settings/billing')
  expect(frame.errorText).toBe(
    'This agent’s Claude plan has ended or has a payment past due, so it could not start the turn. Renew it at https://claude.ai/settings/billing, sign it in with another account, or switch to another runtime, then resend your message.',
  )
  // Only an https link from the notice is passed on.
  // eslint-disable-next-line sonarjs/no-clear-text-protocols -- fixture URL, never requested
  expect(lapsedPlanFrame('http://claude.ai/settings/billing').renewUrl).toBeUndefined()
})

test('a provider out of usage reaches clients as a named product state', () => {
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nInternal error\n> API error (status 402 Payment Required): Grok Build usage balance exhausted requestId=2e987add-d6e3-4193-905b-34c86d87bb62',
      -32603,
    ),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_usage_exhausted')
  expect(frame.errorText).toBe(
    'This agent’s provider account has no usage left (Grok Build usage balance exhausted). Add credits or wait for its allowance to reset, or switch to another agent, then resend your message.',
  )
})

test('Grok’s spent free allowance is out of usage, not a passing throttle', () => {
  const error = new OpenAbRpcError(
    "**Server Error** (code: -32003)\nRate limited\n> API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model example-model for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 700000/600000. Upgrade to a Grok subscription for higher limits: https://grok.com/supergrok",
    -32003,
  )
  const frame = agentStreamErrorFrame(error, undefined)

  expect(frame.errorCode).toBe('runtime_usage_exhausted')
  expect(frame.errorText).toBe(
    "This agent’s provider account has no usage left (You've used all the included free usage for model example-model for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 700000/600000. Upgrade to a Grok subscription for higher limits: https://grok.com/supergrok). Add credits or wait for its allowance to reset, or switch to another agent, then resend your message.",
  )
  expect(classifyPreviewInterruption(error, false)).toEqual({
    reason: 'error',
    message: frame.errorText as string,
    cause: 'usage_limit',
  })
})

test('a Claude usage limit reaches clients as its own notice', () => {
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError(
      "**Internal Error** (code: -32603)\nInternal error: You've hit your session limit · resets 4:20am (UTC)\n\n_The agent did not return any error details. Please check the agent's own logs for more information._",
      -32603,
    ),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_usage_exhausted')
  expect(frame.errorText).toBe("You've hit your session limit · resets 4:20am (UTC)")
})

test('a Codex usage limit reaches clients as its own notice', () => {
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nInternal error\n> You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:12 PM.',
      -32603,
      { code: -32603, message: 'Internal error' },
    ),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_usage_exhausted')
  expect(frame.errorText).toBe(
    'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:12 PM.',
  )
})

test('other ACP refusals keep their diagnostics and stay uncoded', () => {
  const frame = agentStreamErrorFrame(new OpenAbRpcError('Runtime is busy', -32005), undefined)

  expect(frame.errorCode).toBeUndefined()
  expect(frame.errorText).toBe('Runtime is busy')
})

test('a runtime out of disk space names the fix and keeps the raw cause in details', () => {
  const raw =
    "**Internal Error** (code: -32603)\nInternal error\n> ENOSPC: no space left on device, mkdir '/home/node/x'"
  const frame = agentStreamErrorFrame(new OpenAbRpcError(raw, -32603), undefined)

  expect(frame.errorCode).toBe('runtime_disk_full')
  expect(frame.details).toMatchObject({ acp_error_code: -32603 })
  expect(frame.errorText).toContain('out of disk space')
  // Said in the app's words, and pointing at who can free the space.
  expect(frame.errorText).not.toMatch(/\bagent\b|\bsession\b/iu)
  expect(frame.errorText).toContain('Ask someone who can use that computer to free space')
  expect(frame.errorText).not.toContain('-32603')
  expect(JSON.stringify(frame.details)).toContain('ENOSPC')
})

test('an encrypted turn refused for a full disk names the same fix', () => {
  // What a computer answers when it cannot keep its notes (desktop vault/sealed-teams.ts).
  const raw =
    'End-to-end encrypted turn refused: This computer cannot save what it needs for an encrypted team (ENOSPC). Check its disk space and the permissions of its Nuphos folder.'
  const error = new OpenAbRpcError(raw, -32602)

  expect(agentStreamErrorFrame(error, undefined).errorCode).toBe('runtime_disk_full')
  expect(classifyPreviewInterruption(error, false).message).toContain('out of disk space')
})

test('a message over the runtime frame limit says how to send it instead of retrying it', () => {
  const raw = 'Frame too large: 1281329 exceeds the 1048576-byte limit for `session/prompt`'
  const frame = agentStreamErrorFrame(new OpenAbRpcError(raw, -32000), undefined)

  expect(frame.errorCode).toBe('message_too_large')
  expect(frame.details).toMatchObject({ acp_error_code: -32000 })
  expect(frame.errorText).toContain('Shorten it, or attach the text as a file')
  expect(frame.errorText).not.toContain('session/prompt')
  expect(JSON.stringify(frame.details)).toContain('1281329')
})

test('a resume frame over the limit is not blamed on the message', () => {
  const raw = 'Frame too large: 1281329 exceeds the 1048576-byte limit for `session/resume`'
  const frame = agentStreamErrorFrame(new OpenAbRpcError(raw, -32000), undefined)

  expect(frame.errorCode).toBeUndefined()
})

test('an internal error with no cause says what to try instead of the JSON-RPC wrapper', () => {
  for (const message of [
    'JSON-RPC error -32603: Internal error',
    "**Internal Error** (code: -32603)\nInternal error\n\n_The agent did not return any error details. Please check the agent's own logs for more information._",
  ]) {
    const frame = agentStreamErrorFrame(new OpenAbRpcError(message, -32603), undefined)

    expect(frame.errorCode).toBe('runtime_internal_error')
    expect(frame.errorText).toContain('failed without saying why')
  }
})

test('an internal error that names its cause keeps that cause', () => {
  const message = '**Internal Error** (code: -32603)\nInternal error\n> model not found'
  const frame = agentStreamErrorFrame(new OpenAbRpcError(message, -32603), undefined)

  expect(frame.errorCode).toBeUndefined()
  expect(frame.errorText).toBe(message)
})

test('the implementation-defined -32000 bucket alone does not mean signed out', () => {
  // JSON-RPC leaves -32000..-32099 to the implementation, so another condition
  // may land on the same number. Mislabelling it would hide its diagnostics and
  // tell the user to sign in for something a retry would have fixed.
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError('**Server Error** (code: -32000)\nSession store is unavailable', -32000),
    undefined,
  )

  expect(frame.errorCode).toBeUndefined()
  expect(frame.errorText).toContain('Session store is unavailable')
})

test('the gateway relaying the sign-out refusal as -32603 is still a sign-out', () => {
  // Observed in production: openab answers session/prompt with JSON-RPC -32603
  // and keeps the adapter's -32000 only in the message wrapper.
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError('**Server Error** (code: -32000)\nAuthentication required', -32603),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_auth_required')
  expect(frame.errorText).toContain('Sign it in again, ask its owner to')
})

test('a -32000 quoted outside the leading wrapper is not the adapter code', () => {
  // Only openab-core's `**<Label>** (code: N)\n` prefix names the adapter's
  // code; a tool or provider quoting one in its own text keeps its diagnostics.
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nMCP server github failed (code: -32000): Authentication required',
      -32603,
    ),
    undefined,
  )

  expect(frame.errorCode).toBeUndefined()
  expect(frame.errorText).toContain('MCP server github failed')
})

test('a Claude sign-in that expired reaches clients as a sign-out, not the gateway wrapper', () => {
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError(
      "**Internal Error** (code: -32603)\nInternal error: Failed to authenticate: OAuth session expired and could not be refreshed\n\n_The agent did not return any error details. Please check the agent's own logs for more information._",
      -32603,
    ),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_auth_required')
  expect(frame.errorText).toContain('Sign it in again, ask its owner to')
})

test('Claude Code asking for /login reaches clients as a sign-out', () => {
  const frame = agentStreamErrorFrame(
    new OpenAbRpcError(
      '**Internal Error** (code: -32603)\nInternal error: Invalid API key · Please run /login',
      -32603,
    ),
    undefined,
  )

  expect(frame.errorCode).toBe('runtime_auth_required')
  expect(frame.errorText).toContain('Sign it in again, ask its owner to')
})

test('a provider-failed turn keeps its own notice even when it names a disk error', () => {
  const frame = agentStreamErrorFrame(
    new CodexTurnFailedError('upstream ENOSPC while caching the response'),
    undefined,
  )

  expect(frame.errorCode).not.toBe('runtime_disk_full')
  expect(frame.errorText).toContain('upstream ENOSPC')
})

test('OpenRouter prompt-token limit reaches clients as usage exhausted without exposing workspace URLs', () => {
  const error = new OpenAbRpcError(
    "**Internal Error** (code: -32603)\nInternal error: Prompt tokens limit exceeded: 42000 > 12000. To increase, visit https://openrouter.ai/workspaces/example-workspace/keys/0123456789abcdef and adjust the key's total limit",
    -32603,
  )
  const frame = agentStreamErrorFrame(error, undefined)
  const interruption = classifyPreviewInterruption(error, false)
  const threadLine = failureLine(error)

  expect(frame.errorCode).toBe('runtime_usage_exhausted')
  expect(interruption.cause).toBe('usage_limit')
  for (const surface of [
    String(frame.errorText),
    JSON.stringify(frame.details),
    interruption.message,
    threadLine,
  ]) {
    expect(surface).not.toContain('example-workspace')
    expect(surface).not.toContain('0123456789abcdef')
    expect(surface).not.toContain('/workspaces/')
  }
  expect(frame.errorText).toContain('no usage left')
  expect(interruption.message).toContain('no usage left')
})

test('unrecognized upstream errors strip OpenRouter workspace/key management URLs across user-facing surfaces', () => {
  const error = new OpenAbRpcError(
    '**Internal Error** (code: -32603)\nInternal error: Key quota check failed. Visit https://openrouter.ai/workspaces/example-workspace/keys/0123456789abcdef to review settings (docs: https://openrouter.ai/docs/limits).',
    -32603,
  )
  const frame = agentStreamErrorFrame(error, undefined)
  const interruption = classifyPreviewInterruption(error, false)
  const part = turnInterruptedPart('run:interrupted', {
    reason: 'error',
    message:
      'Upstream failed at https://openrouter.ai/settings/keys/0123456789abcdef for this request.',
  })
  const threadLine = failureLine(error)

  expect(frame.errorCode).toBeUndefined()
  expect(formatAgentStreamError(error)).toBe(
    'Key quota check failed. Visit https://openrouter.ai to review settings (docs: https://openrouter.ai/docs/limits).',
  )
  expect(interruption.message).toBe(
    'Key quota check failed. Visit https://openrouter.ai to review settings (docs: https://openrouter.ai/docs/limits).',
  )
  expect(part.message).toBe('Upstream failed at https://openrouter.ai for this request.')
  expect(threadLine).toBe(
    'Key quota check failed. Visit https://openrouter.ai to review settings (docs: https://openrouter.ai/docs/limits).',
  )
  expect(JSON.stringify(frame.details)).not.toContain('example-workspace')
  expect(JSON.stringify(frame.details)).not.toContain('0123456789abcdef')
})

test('Nuphos tools startup failure keeps its reason in both stream errors and saved transcripts', () => {
  const notice =
    'The Nuphos tools could not start: Nuphos MCP request failed: ENOTFOUND (getaddrinfo backend.example). If this computer reaches the internet through a proxy or a TLS-inspecting gateway, give the runtime HTTPS_PROXY or NODE_EXTRA_CA_CERTS.'
  const withAdapter = new OpenAbRpcError(`**Internal Error** (code: -32603)\n${notice}`, -32603, {
    code: -32603,
    message: notice,
  })
  const legacyWrapped = new OpenAbRpcError(`**Internal Error** (code: -32603)\n${notice}`, -32603)
  const timeoutCause = new OpenAbRpcError(
    `**Internal Error** (code: -32603)\nThe Nuphos tools could not start: Nuphos MCP request failed: ETIMEDOUT (request timed out). If this computer reaches the internet through a proxy or a TLS-inspecting gateway, give the runtime HTTPS_PROXY or NODE_EXTRA_CA_CERTS.`,
    -32603,
  )

  for (const error of [
    withAdapter,
    legacyWrapped,
    new Error('Turn failed', { cause: withAdapter }),
  ]) {
    expect(classifyPreviewInterruption(error, false)).toEqual({
      reason: 'error',
      message: notice,
    })

    const frame = agentStreamErrorFrame(error, undefined)

    expect(frame.errorCode).toBe('runtime_nuphos_tools_failed')
    expect(frame.errorText).toBe(notice)
  }

  expect(classifyPreviewInterruption(timeoutCause, false)).toEqual({
    reason: 'error',
    message:
      'The Nuphos tools could not start: Nuphos MCP request failed: ETIMEDOUT (request timed out). If this computer reaches the internet through a proxy or a TLS-inspecting gateway, give the runtime HTTPS_PROXY or NODE_EXTRA_CA_CERTS.',
  })
  expect(classifyPreviewInterruption(withAdapter, true)).toEqual({
    reason: 'cancelled',
    message: 'The turn was stopped before the agent finished.',
  })
})

const VALUE = 'Zq7rT2mK9wX4pL8v'

test('the sentence a client shows for a failed turn is masked', () => {
  const error = new Error('upstream refused the request', {
    cause: new Error(`client_secret=${VALUE}`),
  })
  const { errorText } = agentStreamErrorFrame(error, undefined)

  expect(errorText).toContain('upstream refused the request')
  expect(errorText).not.toContain(VALUE)
  expect(failureLine(new Error(`request failed: token=${VALUE}`))).not.toContain(VALUE)
})

test('the stored copy of the agent’s own reason is masked too', () => {
  const error = new OpenAbRpcError(
    `**Internal Error** (code: -32603)\nInternal error: proxy refused password=${VALUE}`,
    -32603,
  )
  const part = turnInterruptedPart('id', classifyPreviewInterruption(error, false))

  expect(part.message).toContain('proxy refused')
  expect(part.message).not.toContain(VALUE)
})

test.each([
  'unexpected status 401 Unauthorized: Incorrect API key provided.',
  'max_tokens: 200000 > 64000, which is the maximum allowed number of output tokens',
  'invalid token: expired, sign in again',
  'refresh token: expired',
])('a word or a number after a secret-sounding name stays readable: %s', (sentence) => {
  const { errorText } = agentStreamErrorFrame(new Error(sentence), undefined)

  expect(errorText).toContain(sentence)
  expect(failureLine(new Error(sentence))).toContain(sentence)
})

test('a long run of letters after a colon and a space is masked', () => {
  const value = 'qzmvtkwrplxbnghdfjsycaue'

  expect(failureLine(new Error(`request failed: client_secret: ${value}`))).not.toContain(value)
})

test.each(['password=letmein', 'client_secret=482913'])(
  'a word or a number assigned with "=" is masked: %s',
  (assignment) => {
    const value = assignment.slice(assignment.indexOf('=') + 1)

    expect(failureLine(new Error(`request failed: ${assignment}`))).not.toContain(value)
  },
)

// Turns the fixture refuses, worded as OpenAB reports Claude Code's refusals.
import { existsSync, rmSync, writeFileSync } from 'node:fs'

// Codex failing its ChatGPT account lookup as the agent session opens, before any prompt
// reaches the agent: once, for the next session opened after the scenario wrote the flag.
export function refuseOpening(log) {
  const flag = `${process.env.E2E_ACP_LOG}.codex-routing-opening`

  if (!existsSync(flag)) return
  rmSync(flag)
  log({ event: 'opening-refused' })
  throw Object.assign(new Error('Internal error: workspace routing discovery failed'), {
    code: -32603,
  })
}

export function refuse(text, outOfUsage, turn) {
  // The same lookup failing after a tool ran, as it can once Codex refreshes its sign-in.
  if (text.includes('E2E_CODEX_ROUTING_AFTER_TOOL')) {
    const update = {
      sessionUpdate: 'tool_call',
      toolCallId: 'routing-after-tool',
      title: 'Run the deploy',
      status: 'completed',
    }

    turn.send({ method: 'session/update', params: { sessionId: turn.sessionId, update } })
    throw Object.assign(new Error('Internal error: workspace routing discovery timed out'), {
      code: -32603,
    })
  }
  // A session limit after the answer began, as Claude Code's adapter ends such a turn.
  if (text.includes('E2E_SESSION_LIMIT') && process.env.E2E_AGENT !== 'second') {
    const update = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'On it. ' },
    }

    turn.send({ method: 'session/update', params: { sessionId: turn.sessionId, update } })
    throw Object.assign(
      new Error('Internal error: You’ve hit your session limit · resets 11:10am (UTC)'),
      { code: -32603 },
    )
  }
  // #4873: the usage limit stopping Claude Code's automatic compaction, as production logged it.
  if (text.includes('E2E_COMPACTION_LIMIT'))
    throw Object.assign(
      new Error(
        `Internal error: Prompt is too long · automatic compaction failed: You've hit your weekly limit · resets Nov 25, 3am (UTC)\n> {"errorKind":"invalid_request"}`,
      ),
      { code: -32603 },
    )
  // #8355: Grok Build's spent free allowance, on the first agent only so the turn goes on after fallback.
  if (text.includes('E2E_GROK_FREE_USAGE') && process.env.E2E_AGENT !== 'second')
    throw Object.assign(
      new Error(
        "Rate limited\n> API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model example-model for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 700000/600000. Upgrade to a Grok subscription for higher limits: https://grok.com/supergrok",
      ),
      { code: -32003 },
    )
  // A computer's own Codex, a broken npm install: codex-acp's startup error, its CLI's stderr.
  if (
    text.includes('E2E_CODEX_BROKEN') ||
    (text.includes('The person just created you') &&
      existsSync(`${process.env.E2E_ACP_LOG}.codex-broken-onboarding`))
  )
    throw Object.assign(
      new Error(
        'Codex process has exited with code 1:\nError: spawn /Users/e2e/.npm-global/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex/codex ENOENT',
      ),
      { code: 1001 },
    )
  // A turn that cannot reach the API once; the next turn goes through.
  const once = `${process.env.E2E_ACP_LOG}.failed-once`

  if (text.includes('E2E_FAIL_ONCE') && !existsSync(once)) {
    writeFileSync(once, '')
    throw Object.assign(new Error('Internal error: API Error: Unable to connect to API (EPROTO)'), {
      code: -32603,
    })
  }
  // #4302: the provider's 429 once, before any output: the turn is refused for now, not failed.
  const limited = `${process.env.E2E_ACP_LOG}.rate-limited-once`

  if (text.includes('E2E_RATE_LIMIT_ONCE') && !existsSync(limited)) {
    writeFileSync(limited, '')
    throw Object.assign(
      new Error(
        'Internal error: API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your rate limit"}}',
      ),
      { code: -32603 },
    )
  }
  // DeepSeek Harness getting no answer from its API, as dsh-acp words it.
  if (text.includes('E2E_DSH_UNREACHABLE'))
    throw Object.assign(
      new Error('Internal error: turn failed: DeepSeek Messages transport failed'),
      {
        code: -32603,
      },
    )
  // #3160: a conversation too long for the model, on any agent, in DeepSeek's words (#6296).
  // #3401, #8354: the API unreachable, as Claude Code and OpenCode say it. E2E_KEY_*: a provider key spent or disabled; E2E_SPEND_LIMIT: an API workspace at its cap.
  // #4037: a model the endpoint lacks, on the first agent only so the turn goes on after fallback.
  const reason = text.includes('E2E_TOO_LONG')
    ? 'The total text input size exceeds 8 MB'
    : text.includes('E2E_API_UNREACHABLE')
      ? 'API Error: Unable to connect to API (EPROTO)'
      : text.includes('E2E_API_REFUSED')
        ? 'API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)'
        : text.includes('E2E_CODEX_ROUTING_TIMEOUT')
          ? 'workspace routing discovery timed out'
          : text.includes('E2E_OPENCODE_UNREACHABLE')
            ? 'Cannot connect to API: ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()'
            : text.includes('E2E_MODEL_NOT_FOUND') && process.env.E2E_AGENT !== 'second'
              ? 'API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"model: claude-e2e-retired"}}'
              : text.includes('E2E_SPEND_LIMIT')
                ? 'API Error: 400 You have reached your specified workspace API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.'
                : text.includes('E2E_KEY_LIMIT')
                  ? 'The model provider refused the request: Key limit exceeded (total limit): $1.01 of $1.00'
                  : text.includes('E2E_KEY_DISABLED')
                    ? 'The model provider refused the request: 403 Forbidden, Authorization failed'
                    : // Below the limit and key markers: a Bot's failed message stays in its next prompt.
                      text.includes('E2E_CODEX_ROUTING_FAILED')
                      ? 'workspace routing discovery failed'
                      : outOfUsage && 'You’ve hit your usage limit'

  if (reason) throw Object.assign(new Error(`Internal error: ${reason}`), { code: -32603 })
}

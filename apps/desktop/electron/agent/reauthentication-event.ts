// The sign-in card's event, for a runtime whose sign-in or Claude plan no longer works.
export type AgentSetupRequiredEvent = {
  type: 'agent-setup-required'
  message: string
  reason?: 'reauthentication'
  /** Where a lapsed Claude plan is renewed, named in `message`. */
  renewUrl?: string
}

// ACP can wrap a revoked credential in JSON-RPC -32603 (Internal Error).
// Classify the credential failure, not that generic, potentially transient code.
// `runtime_auth_required` is the backend's name for the ACP `auth_required`
// refusal (-32000): the agent runtime itself is signed out.
export function agentReauthenticationEvent(error: {
  code?: unknown
  errorCode?: unknown
  message?: unknown
  errorText?: unknown
  renewUrl?: unknown
}): AgentSetupRequiredEvent | null {
  const code = error.errorCode ?? error.code
  const message = [error.message, error.errorText]
    .filter((value): value is string => typeof value === 'string')
    .join('\n')
  const terminalCode =
    typeof code === 'string' &&
    (code === 'runtime_auth_required' || /^refresh_token_(revoked|expired|reused)$/i.test(code))
  const terminalMessage =
    /\brefresh[ _-]token\b[^.\n]{0,160}\b(revoked|expired|reused|already been used)\b/i.test(
      message,
    )

  if (!terminalCode && !terminalMessage) return null
  // A lapsed Claude plan is renewed, not signed in again: keep the backend's sentence naming where.
  if (
    typeof error.renewUrl === 'string' &&
    error.renewUrl.startsWith('https://') &&
    typeof error.errorText === 'string'
  ) {
    return {
      type: 'agent-setup-required',
      reason: 'reauthentication',
      message: error.errorText,
      renewUrl: error.renewUrl,
    }
  }

  return {
    type: 'agent-setup-required',
    reason: 'reauthentication',
    message:
      'Your runtime sign-in is no longer valid. Open the Runtimes page and sign in again for this agent’s runtime, then resend your message. For an external runtime, update its credentials on the host.',
  }
}

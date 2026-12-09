// Words that mean the member's own Google account, which `gcp` (a Google Cloud project) is not.
const OWN_GOOGLE_ACCOUNT = /\b(gmail|google\s+(drive|calendar|mail|workspace|account))\b/i

/**
 * Why a `gcp` card that talks about the member's Gmail, Drive or Calendar is refused:
 * no team binding answers it, so it would open an empty GCP picker nobody can finish.
 */
export function ownGoogleAccountProblem(input: {
  providers?: unknown
  question?: unknown
  body?: unknown
  questions?: unknown
}): string | null {
  if (!Array.isArray(input.providers) || !input.providers.includes('gcp')) return null
  if (!OWN_GOOGLE_ACCOUNT.test(JSON.stringify([input.question, input.body, input.questions]))) {
    return null
  }

  return "`gcp` is a Google Cloud project, not the member's Google account. For their own Gmail, Google Drive or Google Calendar, ask with `credentials` [{provider: 'personal', id: 'gmail' | 'google-drive' | 'google-calendar'}] and no `providers`, whether or not they have connected it yet."
}

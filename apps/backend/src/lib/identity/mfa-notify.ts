import { escapeHtml, isEmailConfigured, sendEmail } from '@/lib/email'
import { logEvent } from '@/lib/observability'

const SIGN_OUT =
  "Not you? Open Signed-in devices in your account settings and sign out the devices you don't recognize."
const SECURE = 'secure the email or social account you use to sign in'

/** What to do when the change was not yours, for each change. */
export const NOT_YOU = {
  // Signing in now asks for a code the reader doesn't have.
  on: `${SIGN_OUT} If you can't sign in, contact support first. Then ${SECURE}, and ask support to turn two-factor authentication off.`,
  off: `${SIGN_OUT} Then turn two-factor authentication on again, and ${SECURE}.`,
  // Everything is signed out already.
  reset: `Not you? Sign in, turn two-factor authentication on again, and ${SECURE}. Then tell support.`,
  // Turning it off also removes every passkey.
  passkey: `${SIGN_OUT} Then turn two-factor authentication off and on again, which removes every passkey and replaces your recovery codes, and ${SECURE}.`,
  recoveryCode: `${SIGN_OUT} Then choose New recovery codes under Two-factor authentication, and ${SECURE}.`,
}

/** Best effort, like the sign-in alert: a failed email never fails the change. */
export async function notify(
  to: string,
  subject: string,
  line: string,
  notYou: string,
): Promise<void> {
  if (!isEmailConfigured()) return

  try {
    await sendEmail({
      to,
      subject,
      text: `${line}\n\n${notYou}`,
      html: `<p>${escapeHtml(line)}</p><p style="color:#55555e">${escapeHtml(notYou)}</p>`,
    })
  } catch (err) {
    logEvent('warn', 'auth.mfa.notify_failed', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

import { Hono } from 'hono'
import { setCookie } from 'hono/cookie'

import { AppError } from '@/lib/errors'
import { getNuphosUserById } from '@/lib/identity'
import { isMfaEnabled } from '@/lib/identity/mfa'
import { createMfaChallenge, verifyMfaChallenge } from '@/lib/identity/mfa-challenge'
import { issueSession } from '@/lib/identity/start-session'
import { STYLE, escapeHtml, requireOwnPage, safeNext } from '@/routes/device-approval'
import { createRouter } from '@/routes/registry/router'

import type { NuphosUser } from '@/lib/identity/types'
import type { Context } from 'hono'

/**
 * A browser sign-in once the provider has passed. As in `startSession`, two-factor
 * authentication turns that into a challenge, and this asks for the second factor itself.
 */
export async function continueBrowserSignIn(
  c: Context,
  user: NuphosUser,
  signedInAt: Date,
  next?: string,
) {
  if (await isMfaEnabled(user.id))
    return c.html(codePage(await createMfaChallenge(user.id, false, signedInAt), next))

  return finishBrowserSignIn(c, user, signedInAt, next)
}

/** Every factor has passed: the cookie, then back to where the sign-in started. */
async function finishBrowserSignIn(
  c: Context,
  user: NuphosUser,
  signedInAt: Date,
  next: string | undefined,
  viaWebsite = false,
) {
  const session = await issueSession(c, { user, signedInAt }, viaWebsite)

  setCookie(c, '__Host-nuphos-social', session.token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  })
  if (next) return c.redirect(next)

  return c.html(
    '<!doctype html><html lang="en"><meta charset="utf-8"><title>Signed in</title><h1>Signed in to Nuphos</h1><p>You can return to your workspace.</p></html>',
  )
}

function codePage(mfaToken: string, next: string | undefined, error?: string) {
  const hidden = (name: string, value: string) =>
    `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`

  const alert = error ? `<p role="alert">${escapeHtml(error)}</p>` : ''

  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Sign in to Nuphos</title><style>${STYLE}</style><h1>Two-factor authentication</h1><p>Enter the code from your authenticator app, or a recovery code.</p>${alert}<form method="post" action="/auth/social/mfa">${hidden('mfa_token', mfaToken)}${next ? hidden('next', next) : ''}<input name="code" aria-label="Authentication code" placeholder="Authentication code" autocomplete="one-time-code" autofocus required><button>Continue</button></form><a href="${escapeHtml(next ?? '/auth/social/login')}">Sign in again</a></html>`
}

const router = createRouter('/auth/social/mfa', new Hono())

export { router as socialMfa }

router.handle('auth.social.mfa.create', async (c) => {
  requireOwnPage(c)
  const form = await c.req.parseBody()
  const next = safeNext(form.next)
  let verified: Awaited<ReturnType<typeof verifyMfaChallenge>>

  try {
    verified = await verifyMfaChallenge(form.mfa_token, form.code)
  } catch (err) {
    // A mistyped code leaves the challenge live, so the same page asks again.
    if (!(err instanceof AppError) || err.code !== 'invalid_mfa_code') throw err

    const mfaToken = typeof form.mfa_token === 'string' ? form.mfa_token : ''

    return c.html(codePage(mfaToken, next, err.message), 401)
  }
  const user = await getNuphosUserById(verified.userId)

  if (!user) throw new AppError(401, 'unauthorized', 'Account is no longer available')

  return finishBrowserSignIn(c, user, verified.signedInAt, next, verified.viaWebsite)
})
